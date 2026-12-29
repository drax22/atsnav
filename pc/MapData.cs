using System.Text.Json;

// The player's own ATS map, as written by the map tool. Coordinates are game metres: x = east, y = south.
class MapData
{
    public record struct Pt(float X, float Y)
    {
        public static float Dist(Pt a, Pt b) => MathF.Sqrt((a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y));
    }
    public record Shape(int Class, float[] P, float MinX, float MinY, float MaxX, float MaxY);
    public record Place(int Id, string Kind, Pt At, string Name, long Node);
    record struct Edge(long To, float Seconds, float Metres, bool Forward);
    record Node(Pt At, float Rotation) { public Edge[] Forward = []; public Edge[] Backward = []; }
    record Company(string Token, string City, long Node, Pt At);

    const float Cell = 500;
    readonly Dictionary<long, Node> nodes = new();
    readonly Dictionary<(int, int), List<long>> nodeCells = new();
    readonly Dictionary<(int, int), List<Shape>> shapeCells = new();
    readonly List<Company> companies = new();
    public List<Place> Places { get; } = new();
    public int ShapeCount { get; private set; }

    public static bool Exists(string dir) =>
        File.Exists(Path.Combine(dir, "ats.geojson")) && File.Exists(Path.Combine(dir, "usa-graph.json"));

    static (int, int) CellOf(Pt p) => ((int)MathF.Floor(p.X / Cell), (int)MathF.Floor(p.Y / Cell));
    static long Uid(JsonElement e) => Convert.ToInt64(e.GetString()!, 16);
    static float F(JsonElement e, string name) => e.GetProperty(name).GetSingle();
    static Pt At(JsonElement e) => new(F(e, "x"), F(e, "y"));
    static string Str(JsonElement e, string name) => e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString()! : "";

    // Streams a huge top-level JSON array one item at a time.
    static async Task Each(string file, Action<JsonElement> action)
    {
        await using var stream = File.OpenRead(file);
        await foreach (var item in JsonSerializer.DeserializeAsyncEnumerable<JsonElement>(stream)) action(item);
    }

    public static async Task<MapData> Load(string dir, IProgress<string> progress)
    {
        var map = new MapData();
        var parsed = Path.Combine(dir, "parsed");

        progress.Report("Loading map: routes...");
        var links = new Dictionary<long, (Edge[] F, Edge[] B)>();
        using (var stream = File.OpenRead(Path.Combine(dir, "usa-graph.json")))
        using (var doc = await JsonDocument.ParseAsync(stream))
            foreach (var entry in doc.RootElement.GetProperty("graph").EnumerateArray())
                links[Uid(entry[0])] = (Edges(entry[1].GetProperty("forward")), Edges(entry[1].GetProperty("backward")));

        progress.Report("Loading map: points...");
        await Each(Path.Combine(parsed, "usa-nodes.json"), n =>
        {
            var id = Uid(n.GetProperty("uid"));
            if (!links.TryGetValue(id, out var l)) return;
            var node = new Node(At(n), F(n, "rotation")) { Forward = l.F, Backward = l.B };
            map.nodes[id] = node;
            var cell = CellOf(node.At);
            if (!map.nodeCells.TryGetValue(cell, out var list)) map.nodeCells[cell] = list = new();
            list.Add(id);
        });

        progress.Report("Loading map: places...");
        await Each(Path.Combine(parsed, "usa-companies.json"), c =>
            map.companies.Add(new Company(Str(c, "token"), Str(c, "cityToken"), Uid(c.GetProperty("nodeUid")), At(c))));
        await Each(Path.Combine(parsed, "usa-pois.json"), p =>
        {
            var (kind, name) = Str(p, "icon") switch
            {
                "gas_ico" => ("fuel", "Gas station"),
                "service_ico" => ("service", "Service shop"),
                "garage_large_ico" => ("garage", "Garage"),
                "parking_ico" => ("sleep", "Rest area"),
                _ => Str(p, "type") == "company" ? ("company", Str(p, "label")) : ("", "")
            };
            if (kind == "") return;
            var at = At(p);
            // pumps and parking bays come as many points; one marker per site is enough
            if (map.Places.Any(q => q.Kind == kind && Pt.Dist(q.At, at) < 120)) return;
            map.Places.Add(new Place(map.Places.Count, kind, at, name, 0));
        });
        var cities = new List<(Pt At, string Name)>();
        await Each(Path.Combine(parsed, "usa-cities.json"), c => cities.Add((At(c), Str(c, "name"))));
        for (var i = 0; i < map.Places.Count; i++)
        {
            var p = map.Places[i];
            var city = p.Kind == "company" || cities.Count == 0 ? null : cities.MinBy(c => Pt.Dist(c.At, p.At)).Name;
            map.Places[i] = p with { Name = city is null ? p.Name : $"{p.Name}, {city}", Node = map.NearestNode(p.At) };
        }

        progress.Report("Loading map: roads...");
        // the file has one feature per line, so it never has to be held in memory whole
        foreach (var raw in File.ReadLines(Path.Combine(dir, "ats.geojson")))
        {
            if (!raw.StartsWith("{\"")) continue;
            using var doc = JsonDocument.Parse(raw.TrimEnd(','));
            map.AddFeature(doc.RootElement);
        }
        progress.Report($"Map ready: {map.ShapeCount:N0} road pieces, {map.Places.Count:N0} places.");
        return map;
    }

    static Edge[] Edges(JsonElement list) => list.EnumerateArray().Select(e => new Edge(
        Uid(e.GetProperty("nodeUid")), F(e, "duration"), F(e, "distance"), Str(e, "direction") == "forward")).ToArray();

    void AddFeature(JsonElement f)
    {
        if (!f.TryGetProperty("properties", out var props)) return;
        var type = Str(props, "type");
        if (props.TryGetProperty("hidden", out var h) && h.ValueKind == JsonValueKind.True) return;
        var geometry = f.GetProperty("geometry");
        var kind = geometry.GetProperty("type").GetString();
        if (type == "road" && kind == "LineString")
        {
            var cls = Str(props, "roadType") switch { "freeway" => 0, "divided" => 1, "train" or "tram" => -1, _ => 2 };
            if (cls >= 0) Add(cls, geometry.GetProperty("coordinates"), 6);
        }
        else if (type is "prefab" or "mapArea" && kind == "Polygon")
            Add(3, geometry.GetProperty("coordinates")[0], 2);
    }

    void Add(int cls, JsonElement coords, float minStep)
    {
        var points = new List<Pt>();
        var count = coords.GetArrayLength();
        var i = 0;
        foreach (var c in coords.EnumerateArray())
        {
            var p = Projection.ToGame(c[0].GetDouble(), c[1].GetDouble());
            if (points.Count == 0 || ++i == count - 1 || Pt.Dist(points[^1], p) >= minStep) points.Add(p);
        }
        if (points.Count < 2) return;
        var flat = new float[points.Count * 2];
        for (var k = 0; k < points.Count; k++) (flat[k * 2], flat[k * 2 + 1]) = (points[k].X, points[k].Y);
        var shape = new Shape(cls, flat, points.Min(p => p.X), points.Min(p => p.Y), points.Max(p => p.X), points.Max(p => p.Y));
        var (x0, y0) = CellOf(new(shape.MinX, shape.MinY));
        var (x1, y1) = CellOf(new(shape.MaxX, shape.MaxY));
        for (var x = x0; x <= x1; x++)
            for (var y = y0; y <= y1; y++)
            {
                if (!shapeCells.TryGetValue((x, y), out var list)) shapeCells[(x, y)] = list = new();
                list.Add(shape);
            }
        ShapeCount++;
    }

    // Roads and yards around a point.
    public IEnumerable<Shape> Around(Pt c, float radius)
    {
        var seen = new HashSet<Shape>(ReferenceEqualityComparer.Instance);
        var (x0, y0) = CellOf(new(c.X - radius, c.Y - radius));
        var (x1, y1) = CellOf(new(c.X + radius, c.Y + radius));
        for (var x = x0; x <= x1; x++)
            for (var y = y0; y <= y1; y++)
                if (shapeCells.TryGetValue((x, y), out var list))
                    foreach (var s in list)
                        if (seen.Add(s) && s.MaxX >= c.X - radius && s.MinX <= c.X + radius && s.MaxY >= c.Y - radius && s.MinY <= c.Y + radius)
                            yield return s;
    }

    IEnumerable<long> NodesNear(Pt p, int rings)
    {
        var (cx, cy) = CellOf(p);
        for (var x = cx - rings; x <= cx + rings; x++)
            for (var y = cy - rings; y <= cy + rings; y++)
                if (nodeCells.TryGetValue((x, y), out var list))
                    foreach (var id in list) yield return id;
    }

    public long NearestNode(Pt p)
    {
        for (var rings = 1; rings <= 16; rings *= 2)
        {
            var best = NodesNear(p, rings).OrderBy(id => Pt.Dist(nodes[id].At, p)).FirstOrDefault();
            if (best != 0) return best;
        }
        return 0;
    }

    public long CompanyNode(string company, string city) =>
        companies.FirstOrDefault(c => c.Token == company && c.City == city)?.Node ?? 0;

    // A company far from the first one, for the demo drive.
    public (Pt From, long To)? DemoTrip()
    {
        var usable = companies.Where(c => nodes.ContainsKey(c.Node)).ToList();
        if (usable.Count < 2) return null;
        var from = usable[0];
        var to = usable.Skip(1).OrderBy(c => MathF.Abs(Pt.Dist(c.At, from.At) - 8000)).First();
        return (nodes[from.Node].At, to.Node);
    }

    // The next node ahead of the truck and the side of it we will arrive on.
    (long Id, bool Forward) Ahead(Pt truck, float? bearing)
    {
        (long, bool) best = (NearestNode(truck), true);
        var score = float.MaxValue;
        foreach (var id in NodesNear(truck, 1))
        {
            var a = nodes[id];
            foreach (var (edges, _) in new[] { (a.Forward, true), (a.Backward, false) })
                foreach (var e in edges)
                {
                    if (!nodes.TryGetValue(e.To, out var b)) continue;
                    var off = DistToSegment(truck, a.At, b.At);
                    if (off > 150) continue;
                    var turn = bearing is null ? 0 : MathF.Abs(((Bearing(a.At, b.At) - bearing.Value + 540) % 360) - 180);
                    var s = off + turn * 1.5f;
                    if (s < score) (best, score) = ((e.To, e.Forward), s);
                }
        }
        return best;
    }

    public static float Bearing(Pt a, Pt b) => (MathF.Atan2(b.X - a.X, a.Y - b.Y) * 180 / MathF.PI + 360) % 360;

    public static float DistToSegment(Pt p, Pt a, Pt b)
    {
        float dx = b.X - a.X, dy = b.Y - a.Y, len = dx * dx + dy * dy;
        var t = len == 0 ? 0 : Math.Clamp(((p.X - a.X) * dx + (p.Y - a.Y) * dy) / len, 0, 1);
        return Pt.Dist(p, new(a.X + t * dx, a.Y + t * dy));
    }

    public record Route(List<Pt> Points, float Metres, float Seconds);

    // Fastest route (A*). A state is a node plus the side we reached it from, so there are no U-turns.
    public Route? Find(Pt truck, float? bearing, long to)
    {
        if (to == 0 || !nodes.TryGetValue(to, out var goal)) return null;
        var start = Ahead(truck, bearing);
        if (!nodes.ContainsKey(start.Id)) return null;
        var cost = new Dictionary<(long, bool), float> { [start] = 0 };
        var from = new Dictionary<(long, bool), ((long, bool) Prev, float Metres)>();
        var open = new PriorityQueue<(long Id, bool Forward), float>();
        open.Enqueue(start, 0);
        var done = new HashSet<(long, bool)>();
        while (open.TryDequeue(out var at, out _))
        {
            if (!done.Add(at)) continue;
            if (at.Id == to)
            {
                var path = new List<long> { at.Id };
                float metres = 0;
                var seconds = cost[at];
                while (from.TryGetValue(at, out var step)) { at = step.Prev; path.Add(at.Item1); metres += step.Metres; }
                path.Reverse();
                return new Route(Curve(truck, path), metres + Pt.Dist(truck, nodes[path[0]].At), seconds);
            }
            var node = nodes[at.Id];
            foreach (var e in at.Forward ? node.Forward : node.Backward)
            {
                if (!nodes.TryGetValue(e.To, out var next)) continue;
                var key = (e.To, e.Forward);
                var c = cost[at] + e.Seconds;
                if (cost.TryGetValue(key, out var old) && old <= c) continue;
                cost[key] = c;
                from[key] = (at, e.Metres);
                open.Enqueue(key, c + Pt.Dist(next.At, goal.At) / 60);
            }
        }
        return null;
    }

    // Rounds the line through the route's nodes, using each node's road direction.
    List<Pt> Curve(Pt truck, List<long> path)
    {
        var line = new List<Pt> { truck, nodes[path[0]].At };
        for (var i = 1; i < path.Count; i++)
        {
            Node a = nodes[path[i - 1]], b = nodes[path[i]];
            var chord = Pt.Dist(a.At, b.At);
            Pt Tangent(Node n)
            {
                float x = MathF.Cos(n.Rotation), y = MathF.Sin(n.Rotation);
                var sign = x * (b.At.X - a.At.X) + y * (b.At.Y - a.At.Y) < 0 ? -1 : 1;
                return new(x * sign * chord, y * sign * chord);
            }
            if (chord is > 25 and < 1500)
            {
                Pt ta = Tangent(a), tb = Tangent(b);
                for (var s = 1; s < 6; s++)
                {
                    float t = s / 6f, t2 = t * t, t3 = t2 * t;
                    float h1 = 2 * t3 - 3 * t2 + 1, h2 = t3 - 2 * t2 + t, h3 = -2 * t3 + 3 * t2, h4 = t3 - t2;
                    line.Add(new(h1 * a.At.X + h2 * ta.X + h3 * b.At.X + h4 * tb.X, h1 * a.At.Y + h2 * ta.Y + h3 * b.At.Y + h4 * tb.Y));
                }
            }
            line.Add(b.At);
        }
        return line;
    }
}
