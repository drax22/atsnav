using System.IO.MemoryMappedFiles;
using System.Reflection;

ApplicationConfiguration.Initialize();
Application.Run(new MainForm());

// Offsets come from scs-telemetry-common.hpp (plugin revision 12), checked with offsetof.
record Telemetry(bool Paused, uint Revision, uint Game, uint GameMinutes, int RestMinutes,
                 float FuelCapacity, float Speed, float Fuel, float SpeedLimit)
{
    public const int Size = 32 * 1024;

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
        BitConverter.ToSingle(b, 1068));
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
    string atsFolder = "";

    public MainForm()
    {
        Text = "ATS Nav";
        ClientSize = new Size(440, 340);
        Font = new Font("Segoe UI", 10);
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.TopDown, WrapContents = false, Padding = new Padding(16) };
        var browse = new Button { Text = "Browse for ATS folder", AutoSize = true };
        browse.Click += (_, _) => Browse();
        install.Click += (_, _) => InstallPlugin();
        panel.Controls.AddRange(new Control[] { browse, folder, install, plugin, live });
        Controls.Add(panel);

        if (File.Exists(SettingsFile)) atsFolder = File.ReadAllText(SettingsFile).Trim();
        Refit();

        timer.Tick += (_, _) => ShowLive();
        timer.Start();
    }

    static bool IsAtsFolder(string dir) => File.Exists(Path.Combine(dir, "bin", "win_x64", "amtrucks.exe"));
    string PluginPath => Path.Combine(atsFolder, "bin", "win_x64", "plugins", "scs-telemetry.dll");

    void Refit()
    {
        var ok = IsAtsFolder(atsFolder);
        folder.Text = ok ? atsFolder : "No ATS folder chosen yet.";
        install.Enabled = ok;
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

    void ShowLive()
    {
        var t = Telemetry.Read();
        if (t is null) { live.Text = "Waiting for ATS..."; return; }
        if (t.Revision != 12) { live.Text = $"A different telemetry plugin is loaded (revision {t.Revision}).\nClose ATS and click Install plugin."; return; }

        const float Mph = 2.236936f, Gallons = 0.264172f;
        var time = TimeSpan.FromMinutes(t.GameMinutes);
        var day = (DayOfWeek)((time.Days + 1) % 7);   // game minute 0 is a Monday
        var limit = t.SpeedLimit > 0 ? $"{t.SpeedLimit * Mph:0} mph" : "none";
        var fuel = t.FuelCapacity > 0 ? $"{t.Fuel * Gallons:0} gal ({t.Fuel / t.FuelCapacity:P0})" : "-";
        var rest = TimeSpan.FromMinutes(Math.Max(0, t.RestMinutes));
        live.Text = $"{(t.Paused ? "Paused" : "Connected")}\n" +
                    $"Time: {time:hh\\:mm} {day}\n" +
                    $"Speed: {Math.Abs(t.Speed) * Mph:0} mph\n" +
                    $"Limit: {limit}\n" +
                    $"Fuel: {fuel}\n" +
                    $"Rest needed in: {(int)rest.TotalHours}h {rest.Minutes}m";
    }
}
