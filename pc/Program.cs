using System.IO.MemoryMappedFiles;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using QRCoder;

static class Program
{
    // STAThread is required: without it the Windows folder picker hangs the app.
    [STAThread]
    static void Main()
    {
        ApplicationConfiguration.Initialize();
        Application.Run(new MainForm());
    }
}

// Offsets come from scs-telemetry-common.hpp (plugin revision 12), checked with offsetof.
record Job(string cargo, float weight, string srcCity, string srcCompany, string dstCity, string dstCompany,
           long income, uint plannedKm, uint deadline);

record Telemetry(bool Paused, uint Revision, uint Game, uint GameMinutes, int RestMinutes,
                 float FuelCapacity, float Speed, float Fuel, float SpeedLimit)
{
    // Gameplay event flags toggle each time the event happens; amounts sit in the 4200 zone.
    public bool[] Events { get; init; } = new bool[6];   // cancelled, delivered, fined, tollgate, ferry, train
    public long[] Amounts { get; init; } = new long[6];

    public float RouteDistance { get; init; }   // metres, from the game's own GPS
    public float RouteTime { get; init; }       // game seconds
    public Job? Job { get; init; }
    public float X { get; init; }                // truck position, game metres
    public float Z { get; init; }
    public float? Heading { get; init; }         // degrees clockwise from north
    public string CompanyId { get; init; } = "";
    public string CityId { get; init; } = "";

    public const int Size = 32 * 1024;

    static string Text(byte[] b, int at) => Encoding.UTF8.GetString(b, at, 64).Split('\0')[0];

    public static Telemetry? Read()
    {
        try
        {
            using var map = MemoryMappedFile.OpenExisting(@"Local\SCSTelemetry", MemoryMappedFileRights.Read);
            using var view = map.CreateViewAccessor(0, Size, MemoryMappedFileAccess.Read);
            var b = new byte[Size];
            view.ReadArray(0, b, 0, b.Length);
            return b[0] == 0 ? null : Parse(b);   // b[0] = sdkActive
        }
        catch (FileNotFoundException) { return null; }   // game not running
    }

    static Telemetry Parse(byte[] b) => new(
        b[4] != 0,
        BitConverter.ToUInt32(b, 40),
        BitConverter.ToUInt32(b, 52),
        BitConverter.ToUInt32(b, 64),
        BitConverter.ToInt32(b, 500),
        BitConverter.ToSingle(b, 704),
        BitConverter.ToSingle(b, 948),
        BitConverter.ToSingle(b, 1000),
        BitConverter.ToSingle(b, 1068))
    {
        RouteDistance = BitConverter.ToSingle(b, 1060),
        RouteTime = BitConverter.ToSingle(b, 1064),
        Job = b[4300] == 0 ? null : new Job(   // b[4300] = onJob
            Text(b, 2620), BitConverter.ToSingle(b, 748),
            Text(b, 3004), Text(b, 3132), Text(b, 2748), Text(b, 2876),
            (long)BitConverter.ToUInt64(b, 4000), BitConverter.ToUInt32(b, 100), BitConverter.ToUInt32(b, 88)),
        X = (float)BitConverter.ToDouble(b, 2200),
        Z = (float)BitConverter.ToDouble(b, 2216),
        Heading = (float)((1 - BitConverter.ToDouble(b, 2224)) * 360 % 360),
        CityId = Text(b, 2684),
        CompanyId = Text(b, 2812),
        Events = Enumerable.Range(0, 6).Select(i => b[4302 + i] != 0).ToArray(),
        Amounts = Enumerable.Range(0, 6).Select(i => BitConverter.ToInt64(b, 4200 + i * 8)).ToArray(),
    };
}

class MainForm : Form
{
    static readonly string SettingsFile = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "AtsNav", "ats-folder.txt");

    readonly Label folder = new() { AutoSize = true, MaximumSize = new Size(400, 0) };
    readonly Label plugin = new() { AutoSize = true, MaximumSize = new Size(400, 0) };
    readonly Label live = new() { AutoSize = true, Font = new Font("Segoe UI", 14) };
    readonly Button install = new() { Text = "Install plugin", AutoSize = true };
    readonly System.Windows.Forms.Timer timer = new() { Interval = 100 };
    readonly Button buildMap = new() { Text = "Build map from my game", AutoSize = true };
    readonly Label mapState = new() { AutoSize = true, MaximumSize = new Size(400, 0) };
    readonly CheckBox demo = new() { Text = "Demo data (test the phone without ATS)", AutoSize = true };
    readonly Label phones = new() { AutoSize = true };
    readonly PictureBox qr = new() { Size = new Size(220, 220), SizeMode = PictureBoxSizeMode.Zoom };
    readonly Server server = new(LoadToken());
    string atsFolder = "";
    bool[]? seenEvents;
    int demoTicks;

    public MainForm()
    {
        Text = "ATS Nav";
        ClientSize = new Size(440, 720);
        AutoScroll = true;
        Font = new Font("Segoe UI", 10);
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(16) };
        var browse = new Button { Text = "Browse for ATS folder", AutoSize = true };
        browse.Click += (_, _) => Browse();
        buildMap.Click += async (_, _) => await BuildMap();
        install.Click += (_, _) => InstallPlugin();
        panel.Controls.AddRange(new Control[] { browse, folder, install, plugin, buildMap, mapState, live, demo, new Label { Text = "Scan with the ATS Nav app:", AutoSize = true }, qr, phones });
        Controls.Add(panel);

        if (File.Exists(SettingsFile)) atsFolder = File.ReadAllText(SettingsFile).Trim();
        Refit();

        server.Received = (text, reply) => BeginInvoke(() => navigator.Receive(text, reply));
        server.Greeting = () => (IEnumerable<string>)Invoke(() => navigator.Snapshot().ToList());
        navigator.Send = server.Queue;
        ShowQr();
        Shown += async (_, _) => await LoadMap();
        timer.Tick += (_, _) => ShowLive();
        timer.Start();
    }

    bool building;
    readonly Navigator navigator = new();
    MapData.Route? demoRoute;
    float demoAlong;

    // The map is big, so it loads in the background.
    async Task LoadMap()
    {
        if (!MapData.Exists(MapBuilder.Folder)) return;
        var progress = new Progress<string>(text => mapState.Text = text);
        buildMap.Enabled = false;
        try
        {
            var data = await Task.Run(() => MapData.Load(MapBuilder.Folder, progress));
            navigator.Use(data);
        }
        catch (Exception e)
        {
            File.AppendAllText(MapBuilder.LogFile, "Loading the map failed: " + e + "\n");
            MessageBox.Show(this, "Could not load the map.\n\n" + e.Message + "\n\nPlease send this file:\n" + MapBuilder.LogFile, Text);
        }
        buildMap.Enabled = IsAtsFolder(atsFolder);
    }

    // With a map loaded, the demo drives along a real road.
    Telemetry DemoOnMap(Telemetry t)
    {
        if (demoRoute is null)
        {
            if (navigator.DemoTrip() is not { } trip) return t;
            navigator.Update(trip.From, null, trip.To);
            demoRoute = navigator.Current;
            demoAlong = 0;
        }
        if (demoRoute is null) return t;
        demoAlong += t.Speed * 0.1f;
        var left = demoAlong;
        var pts = demoRoute.Points;
        for (var i = 1; i < pts.Count; i++)
        {
            var length = MapData.Pt.Dist(pts[i - 1], pts[i]);
            if (left <= length && length > 0)
            {
                var f = left / length;
                return t with
                {
                    X = pts[i - 1].X + (pts[i].X - pts[i - 1].X) * f,
                    Z = pts[i - 1].Y + (pts[i].Y - pts[i - 1].Y) * f,
                    Heading = MapData.Bearing(pts[i - 1], pts[i]),
                };
            }
            left -= length;
        }
        demoRoute = null;
        return t;
    }

    async Task BuildMap()
    {
        building = true;
        Refit();
        try
        {
            await MapBuilder.Build(atsFolder, new Progress<string>(text => mapState.Text = text));
            building = false;
            Refit();
            await LoadMap();
        }
        catch (Exception e)
        {
            building = false;
            Refit();
            mapState.Text = "Map build failed.";
            MessageBox.Show(this, e.Message + "\n\nPlease send this file:\n" + MapBuilder.LogFile, Text);
        }
    }

    static bool IsAtsFolder(string dir) => File.Exists(Path.Combine(dir, "bin", "win_x64", "amtrucks.exe"));
    string PluginPath => Path.Combine(atsFolder, "bin", "win_x64", "plugins", "scs-telemetry.dll");

    void Refit()
    {
        var ok = IsAtsFolder(atsFolder);
        folder.Text = ok ? atsFolder : "No ATS folder chosen yet.";
        install.Enabled = ok;
        buildMap.Enabled = ok && !building;
        if (!building) mapState.Text = File.Exists(MapBuilder.DoneFile) ? "Map built: " + File.ReadAllText(MapBuilder.DoneFile) : "Map not built yet.";
        plugin.Text = ok && File.Exists(PluginPath) ? "Plugin installed." : "Plugin not installed.";
    }

    void Browse()
    {
        using var dialog = new FolderBrowserDialog { Description = "Pick your American Truck Simulator folder", UseDescriptionForTitle = true };
        if (dialog.ShowDialog(this) != DialogResult.OK) return;
        if (!IsAtsFolder(dialog.SelectedPath))
        {
            MessageBox.Show(this, @"That folder has no bin\win_x64\amtrucks.exe. Pick the folder named American Truck Simulator.", Text);
            return;
        }
        atsFolder = dialog.SelectedPath;
        Directory.CreateDirectory(Path.GetDirectoryName(SettingsFile)!);
        File.WriteAllText(SettingsFile, atsFolder);
        Refit();
    }

    void InstallPlugin()
    {
        try
        {
            using var dll = Assembly.GetExecutingAssembly().GetManifestResourceStream("scs-telemetry.dll")
                ?? throw new IOException("This build does not contain the plugin.");
            Directory.CreateDirectory(Path.GetDirectoryName(PluginPath)!);
            using (var file = File.Create(PluginPath)) dll.CopyTo(file);
            Refit();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            MessageBox.Show(this, "Could not install the plugin. Close ATS and try again.\n\n" + e.Message, Text);
        }
    }

    static string LoadToken()
    {
        var file = Path.Combine(Path.GetDirectoryName(SettingsFile)!, "token.txt");
        if (!File.Exists(file))
        {
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(file, Convert.ToHexString(RandomNumberGenerator.GetBytes(16)));
        }
        return File.ReadAllText(file).Trim();
    }

    void ShowQr()
    {
        try { server.Start(); }
        catch (SocketException e) { phones.Text = "Could not start the phone link: " + e.Message; return; }
        using var data = QRCodeGenerator.GenerateQrCode(server.PairingText(), QRCodeGenerator.ECCLevel.M);
        using var png = new MemoryStream(new PngByteQRCode(data).GetGraphic(8));
        qr.Image = new Bitmap(png);
    }

    // A made-up drive so the phone can be tested without the game.
    Telemetry Demo()
    {
        var s = ++demoTicks / 10;
        var fined = s / 30 % 2 == 1;
        var slept = s >= 40;   // one 10 hour sleep, 40 seconds in
        var delivered = (s + 15) / 45 % 2 == 1;
        return new Telemetry(false, 12, 2, (uint)(1440 + 480 + s + (slept ? 600 : 0)), slept ? 660 - (s - 40) % 600 : 100 - s, 570f,
            24f + 8f * MathF.Sin(demoTicks / 40f), 110f - s % 100, 29.06f)
        {
            Job = new Job("Lumber (sample)", 18000f, "Sample City", "Sample Yard", "Sample Town", "Sample Depot", 12480, 420, 4000),
            Events = new[] { false, delivered, fined, false, false, false },
            Amounts = new long[] { 0, 12480, 550, 0, 0, 0 },
        };
    }

    void ShowLive()
    {
        const float Mph = 2.236936f, Gallons = 0.264172f;
        if (!demo.Checked) (demoTicks, demoRoute) = (0, null);
        var t = demo.Checked ? Demo() : Telemetry.Read();
        if (demo.Checked && navigator.Ready) t = DemoOnMap(t!);
        phones.Text = $"Phones connected: {server.Count}";
        if (t is null || t.Revision != 12)
        {
            live.Text = t is null ? "Waiting for ATS..." : $"A different telemetry plugin is loaded (revision {t.Revision}).\nClose ATS and click Install plugin.";
            seenEvents = null;
            server.Broadcast("{\"game\":false}");
            return;
        }

        string? note = null;
        long amount = 0;
        if (seenEvents is not null)
            for (var i = 0; i < 6; i++)
                if (t.Events[i] != seenEvents[i]) { note = i == 1 ? "payment" : "deduction"; amount = t.Amounts[i]; }
        seenEvents = t.Events;

        var speed = (int)Math.Round(Math.Abs(t.Speed) * Mph);
        var limit = t.SpeedLimit > 0 ? (int)Math.Round(t.SpeedLimit * Mph) : 0;
        var fuel = t.FuelCapacity > 0 ? Math.Clamp(t.Fuel / t.FuelCapacity, 0, 1) : 0;
        var rest = Math.Max(0, t.RestMinutes);
        var time = TimeSpan.FromMinutes(t.GameMinutes);
        var day = (DayOfWeek)((time.Days + 1) % 7);   // game minute 0 is a Monday

        // the demo keeps its own destination; in the game it is the job's company
        if (navigator.Ready)
            navigator.Update(new(t.X, t.Z), t.Heading, demo.Checked
                ? navigator.DemoTrip()?.To ?? 0
                : t.Job is null ? 0 : navigator.CompanyNode(t.CompanyId, t.CityId));

        live.Text = $"{(t.Paused ? "Paused" : "Connected")}\n" +
                    $"Time: {time:hh\\:mm} {day}\n" +
                    $"Speed: {speed} mph\n" +
                    $"Limit: {(limit > 0 ? $"{limit} mph" : "none")}\n" +
                    $"Fuel: {t.Fuel * Gallons:0} gal ({fuel:P0})\n" +
                    $"Rest needed in: {rest / 60}h {rest % 60}m";

        server.Broadcast(JsonSerializer.Serialize(new { game = true, speed, limit, fuel, rest, minutes = t.GameMinutes, note, amount,
            demo = demo.Checked, realMap = navigator.Ready, x = t.X, z = t.Z, heading = t.Heading, routeDist = t.RouteDistance, routeTime = t.RouteTime, job = t.Job }));
    }
}
