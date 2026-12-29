using System.Diagnostics;
using System.IO.Compression;

// Turns the player's own game files into map data, using the open-source truckermudgeon/maps tools (mapkit.zip).
static class MapBuilder
{
    const string KitUrl = "https://github.com/drax22/atsnav/releases/download/test-build/mapkit.zip";
    static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AtsNav");
    static readonly string Kit = Path.Combine(Root, "mapkit");
    static readonly string Parsed = Path.Combine(Root, "map", "parsed");
    static readonly string Out = Path.Combine(Root, "map");
    public static string Folder => Out;
    public static readonly string LogFile = Path.Combine(Root, "map-build-log.txt");
    public static readonly string DoneFile = Path.Combine(Out, "done.txt");

    public static async Task Build(string atsFolder, IProgress<string> progress)
    {
        Directory.CreateDirectory(Parsed);
        File.WriteAllText(LogFile, $"ATS folder: {atsFolder}\n");
        File.Delete(DoneFile);
        await GetKit(progress);

        await Run("Step 1 of 3: reading your game files", progress, "parser.mjs", "-i", atsFolder, "-o", Parsed);
        await Run("Step 2 of 3: drawing the roads", progress, "generator.mjs", "map", "-i", Parsed, "-o", Out, "-t", "geojson");
        await Run("Step 3 of 3: working out routes", progress, "generator.mjs", "graph", "-i", Parsed, "-o", Out);

        var size = new DirectoryInfo(Out).EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length);
        var summary = $"{DateTime.Now:g}, {size / 1_000_000} MB";
        File.WriteAllText(DoneFile, summary);
        var names = new DirectoryInfo(Out).EnumerateFiles().Select(f => $"{f.Name} {f.Length}");
        File.AppendAllText(LogFile, $"Finished {summary}\n{string.Join("\n", names)}\n");
    }

    static async Task GetKit(IProgress<string> progress)
    {
        if (File.Exists(Path.Combine(Kit, "node.exe"))) return;
        progress.Report("Downloading the map tool (one time)...");
        var zip = Path.Combine(Root, "mapkit.zip");
        using (var http = new HttpClient { Timeout = TimeSpan.FromMinutes(15) })
        await using (var from = await http.GetStreamAsync(KitUrl))
        await using (var to = File.Create(zip))
            await from.CopyToAsync(to);
        if (Directory.Exists(Kit)) Directory.Delete(Kit, true);
        var temp = Kit + ".tmp";
        if (Directory.Exists(temp)) Directory.Delete(temp, true);
        ZipFile.ExtractToDirectory(zip, temp);
        Directory.Move(temp, Kit);
        File.Delete(zip);
    }

    static async Task Run(string step, IProgress<string> progress, string script, params string[] args)
    {
        progress.Report(step + "...");
        var start = new ProcessStartInfo(Path.Combine(Kit, "node.exe"))
        {
            WorkingDirectory = Kit, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
        };
        start.ArgumentList.Add("--max-old-space-size=8192");   // a full map with all DLC needs a lot of memory
        start.ArgumentList.Add(Path.Combine(Kit, "dist", script));
        foreach (var a in args) start.ArgumentList.Add(a);

        using var process = new Process { StartInfo = start };
        var gate = new object();
        var watch = Stopwatch.StartNew();
        void Log(object _, DataReceivedEventArgs e)
        {
            if (e.Data is null) return;
            lock (gate) File.AppendAllText(LogFile, e.Data + "\n");
            progress.Report($"{step} ({watch.Elapsed:m\\:ss})\n{(e.Data.Length > 60 ? e.Data[..60] : e.Data)}");
        }
        process.OutputDataReceived += Log;
        process.ErrorDataReceived += Log;
        process.Start();
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        await process.WaitForExitAsync();
        if (process.ExitCode != 0) throw new IOException($"{step} stopped with code {process.ExitCode}.");
    }
}
