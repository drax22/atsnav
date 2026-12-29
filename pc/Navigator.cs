using System.Text.Json;
using Pt = MapData.Pt;

// Holds the route and answers what the phone asks about the map.
class Navigator
{
    const float Scale = 19.6f;   // the game world is shrunk; distances shown to the player are about this much longer
    const float MapRadius = 2000, Within = 20_000;

    MapData? map;
    MapData.Place? stop;
    MapData.Route? route;
    Pt truck, sentAt;
    float? bearing;
    long destination, routedTo;
    DateTime routedAt;
    string routeJson = EmptyRoute, mapJson = "";

    const string EmptyRoute = "{\"type\":\"route\",\"pts\":[]}";
    public Action<string> Send = _ => { };
    public bool Ready => map is not null;
    public MapData.Route? Current => route;

    public void Use(MapData data) { map = data; routedTo = -1; sentAt = new(float.MaxValue, float.MaxValue); }

    // What a phone that has just connected needs.
    public IEnumerable<string> Snapshot() => mapJson == "" ? new[] { routeJson } : new[] { mapJson, routeJson };

    public (Pt From, long To)? DemoTrip() => map?.DemoTrip();
    public long CompanyNode(string company, string city) => map?.CompanyNode(company, city) ?? 0;

    public void Update(Pt at, float? heading, long jobDestination)
    {
        if (map is null) return;
        truck = at; bearing = heading; destination = jobDestination;
        if (Pt.Dist(at, sentAt) > 600) { sentAt = at; Send(mapJson = MapAround(at)); }

        if (stop is not null && Pt.Dist(at, stop.At) < 100) stop = null;
        var to = stop?.Node ?? destination;
        var off = route is not null && OffRoute(at);
        if (to != routedTo || off && DateTime.UtcNow - routedAt > TimeSpan.FromSeconds(3)) Reroute(to);
    }

    bool OffRoute(Pt p)
    {
        var pts = route!.Points;
        for (var i = 1; i < pts.Count; i++)
            if (MapData.DistToSegment(p, pts[i - 1], pts[i]) < 150) return false;
        return true;
    }

    void Reroute(long to)
    {
        routedTo = to;
        routedAt = DateTime.UtcNow;
        route = map!.Find(truck, bearing, to);
        routeJson = route is null ? EmptyRoute : JsonSerializer.Serialize(new
        {
            type = "route",
            pts = route.Points.SelectMany(p => new[] { MathF.Round(p.X, 1), MathF.Round(p.Y, 1) }),
            secondsPerMetre = route.Seconds / Math.Max(1, route.Metres),
            stop = stop?.Name,
        });
        Send(routeJson);
    }

    string MapAround(Pt c)
    {
        var shapes = map!.Around(c, MapRadius).ToList();
        return JsonSerializer.Serialize(new
        {
            type = "map",
            c = new[] { c.X, c.Y },
            shapes = shapes.Select(s => new { k = s.Class, p = s.P.Select(v => (int)MathF.Round(v)) }),
            pois = map.Places.Where(p => Pt.Dist(p.At, c) < MapRadius)
                .Select(p => new { id = p.Id, kind = p.Kind, x = p.At.X, y = p.At.Y, name = p.Name }),
        });
    }

    // Messages from the phone.
    public void Receive(string json, Action<string> reply)
    {
        if (map is null) return;
        try
        {
            using var doc = JsonDocument.Parse(json);
            var m = doc.RootElement;
            switch (m.GetProperty("want").GetString())
            {
                case "map":   // the user dragged the map somewhere else
                    reply(MapAround(new(m.GetProperty("x").GetSingle(), m.GetProperty("y").GetSingle())));
                    break;
                case "places":
                    var kind = m.GetProperty("kind").GetString();
                    var all = map.Places.Where(p => p.Kind == kind)
                        .Select(p => (p, metres: Pt.Dist(truck, p.At) * Scale)).OrderBy(x => x.metres).ToList();
                    var near = all.Where(x => x.metres <= Within).ToList();
                    reply(JsonSerializer.Serialize(new
                    {
                        type = "places", kind, within = near.Count > 0,   // nothing in 20 km: show the closest few instead
                        list = (near.Count > 0 ? near : all.Take(5).ToList()).Take(15)
                            .Select(x => new { id = x.p.Id, name = x.p.Name, x = x.p.At.X, y = x.p.At.Y, metres = x.metres }),
                    }));
                    break;
                case "stop":
                    var id = m.GetProperty("id").GetInt32();
                    stop = id >= 0 && id < map.Places.Count ? map.Places[id] : null;
                    Reroute(stop?.Node ?? destination);
                    break;
            }
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException or FormatException) { }
    }
}
