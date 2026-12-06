using System.ComponentModel;
using System.Diagnostics;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateSlimBuilder(args);
builder.WebHost.UseUrls(builder.Configuration["urls"] ?? "http://0.0.0.0:19831");
builder.Logging.AddFilter("Microsoft.AspNetCore", LogLevel.Warning);
builder.Logging.AddFilter("Microsoft.Hosting.Lifetime", LogLevel.Warning);

var configPath = Path.GetFullPath(builder.Configuration["library-config"]
    ?? Path.Combine(AppContext.BaseDirectory, "chart-library.local.json"));
var libraryConfig = new ConfigurationBuilder()
    .AddJsonFile(configPath, optional: true, reloadOnChange: false)
    .Build();
var library = new ChartLibrary(configPath, libraryConfig);

var app = builder.Build();
library.StartIndexing(app.Logger);
var webRoot = Path.Combine(app.Environment.ContentRootPath, "wwwroot");
if (!Directory.Exists(webRoot)) webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
if (Directory.Exists(webRoot))
{
    var frontendFiles = new PhysicalFileProvider(webRoot);
    app.Lifetime.ApplicationStopped.Register(frontendFiles.Dispose);
    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = frontendFiles });
    app.UseStaticFiles(new StaticFileOptions { FileProvider = frontendFiles });
}
var contentTypes = new FileExtensionContentTypeProvider();
contentTypes.Mappings[".pez"] = "application/zip";
contentTypes.Mappings[".ogg"] = "audio/ogg";
contentTypes.Mappings[".opus"] = "audio/ogg";
var allowedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
{
    ".json", ".pez", ".ogg", ".opus", ".mp3", ".wav", ".m4a", ".flac", ".aac",
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"
};

foreach (var (pack, directory) in library.Packs)
{
    if (!Directory.Exists(directory))
        app.Logger.LogWarning("曲包 {Pack} 的目录不可用。可输入 list 核查配置。", pack);
}
app.MapGet("/health", () => Results.Text("OK"));
app.MapMethods("/chart/chart_packs.json", ["GET", "HEAD"], (HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-cache";
    var manifest = library.GetManifest();
    return HttpMethods.IsHead(context.Request.Method)
        ? Results.Empty
        : Results.Text(manifest, "application/json; charset=utf-8");
});
app.MapMethods("/chart/{**relativePath}", ["GET", "HEAD"], async Task<IResult> (HttpContext context) =>
{
    var relativePath = context.Request.RouteValues["relativePath"] as string ?? "";
    var segments = relativePath.Split('/');
    if (segments.Any(segment => segment.Length == 0 || segment is "." or ".."
        || segment.EndsWith('.') || segment.EndsWith(' ')
        || segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || segment.Contains((char)92) || segment.Contains(':')))
        return Results.NotFound();

    var extension = Path.GetExtension(segments[^1]);
    if (!allowedExtensions.Contains(extension)) return Results.NotFound();

    string? path = null;
    if (segments.Length > 1 && library.TryGetDirectory(segments[0], out var packDirectory))
    {
        if (segments.Length == 2 && segments[1].Equals("index.json", StringComparison.OrdinalIgnoreCase))
        {
            await library.WaitForStartupIndexAsync(segments[0], context.RequestAborted);
            path = library.GetGeneratedIndex(segments[0]);
        }
        path ??= ResolveLibraryFile(packDirectory!, segments[1..]);
    }

    if (path is null) return Results.NotFound();
    if (!contentTypes.TryGetContentType(path, out var contentType)) contentType = "application/octet-stream";
    context.Response.Headers.CacheControl = "no-cache";
    return Results.File(path, contentType, lastModified: File.GetLastWriteTimeUtc(path), enableRangeProcessing: true);
});

app.Lifetime.ApplicationStarted.Register(() =>
    _ = Task.Run(() => RunConsole(library, app.Lifetime, string.Join("、", app.Urls))));
app.Run();

static void RunConsole(ChartLibrary library, IHostApplicationLifetime lifetime, string addresses)
{
    if (Console.IsInputRedirected) Console.InputEncoding = System.Text.Encoding.UTF8;
    if (Console.IsOutputRedirected) Console.OutputEncoding = System.Text.Encoding.UTF8;
    if (!Console.IsOutputRedirected)
    {
        Console.WriteLine();
        WriteConsole("""
           ____  _     _   ____
          |  _ \| |__ (_) |  _ \ _   _  ___
          | |_) | '_ \| | | | | | | | |/ _ \
          |  __/| | | | | | |_| | |_| | (_) |
          |_|   |_| |_|_| |____/ \__,_|\___/
          """, ConsoleColor.Cyan);
    }
    WriteConsole("Phi Duo 曲包管理器", ConsoleColor.White);
    Console.WriteLine($"监听 {addresses}，已配置 {library.Packs.Count()} 个曲包。");
    Console.Write("输入 ");
    WriteConsole("help", ConsoleColor.Cyan, newline: false);
    Console.WriteLine(" 查看命令。");
    Console.WriteLine();
    while (!lifetime.ApplicationStopping.IsCancellationRequested)
    {
        if (!Console.IsInputRedirected) WriteConsole("phiduo> ", ConsoleColor.Cyan, newline: false);
        var input = Console.ReadLine();
        if (input is null) return;
        var parts = input.Split((char[]?)null, 3, StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0) continue;
        try
        {
            switch (parts[0].ToLowerInvariant())
            {
                case "help":
                    WriteHelpLine("list", "查看已配置的曲包");
                    WriteHelpLine("import <ID> <目录>", "导入本地目录，缺少 index.json 时扫描 PEZ");
                    WriteHelpLine("index <ID>", "重新扫描该曲包的 PEZ 并生成索引");
                    WriteHelpLine("open", "用默认浏览器打开 Phi Duo");
                    WriteHelpLine("exit", "停止后端并退出");
                    break;
                case "list" when parts.Length == 1:
                    foreach (var (id, directory) in library.Packs)
                    {
                        WriteConsole(id, ConsoleColor.Cyan, newline: false);
                        Console.Write($"  {directory}");
                        if (Directory.Exists(directory)) Console.WriteLine();
                        else WriteConsole("（目录不存在）", ConsoleColor.Yellow);
                    }
                    if (!library.Packs.Any()) WriteConsole("曲库为空。", ConsoleColor.Yellow);
                    break;
                case "import" when parts.Length == 3:
                    WriteConsole(library.Import(parts[1], parts[2].Trim('"')), ConsoleColor.Green);
                    break;
                case "index" when parts.Length == 2:
                    WriteConsole(library.Index(parts[1]), ConsoleColor.Green);
                    break;
                case "open" when parts.Length == 1:
                    const string address = "http://localhost:19831/";
                    using (Process.Start(new ProcessStartInfo(address) { UseShellExecute = true }))
                        WriteConsole($"已请求打开 {address}", ConsoleColor.Green);
                    break;
                case "exit" when parts.Length == 1:
                    lifetime.StopApplication();
                    return;
                default:
                    WriteConsole("命令或参数不正确。输入 help 查看用法。", ConsoleColor.Yellow);
                    break;
            }
        }
        catch (Exception error) when (error is ArgumentException or IOException or UnauthorizedAccessException
            or InvalidOperationException or InvalidDataException or System.Text.Json.JsonException or Win32Exception)
        {
            WriteConsole($"操作失败：{error.Message}", ConsoleColor.Red);
        }
        Console.WriteLine();
    }
}

static void WriteHelpLine(string command, string description)
{
    WriteConsole(command.PadRight(22), ConsoleColor.Cyan, newline: false);
    Console.WriteLine(description);
}

static void WriteConsole(string text, ConsoleColor color, bool newline = true)
{
    if (Console.IsOutputRedirected)
    {
        if (newline) Console.WriteLine(text);
        else Console.Write(text);
        return;
    }
    var previousColor = Console.ForegroundColor;
    try
    {
        Console.ForegroundColor = color;
        if (newline) Console.WriteLine(text);
        else Console.Write(text);
    }
    finally
    {
        Console.ForegroundColor = previousColor;
    }
}

// Nested junctions and symlinks cannot redirect a request outside its configured pack.
static string? ResolveLibraryFile(string directory, string[] segments)
{
    if (!Directory.Exists(directory)) return null;
    var path = directory;
    foreach (var segment in segments)
    {
        path = Path.Combine(path, segment);
        if (!Path.Exists(path) || (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0)
            return null;
    }
    return File.Exists(path) ? path : null;
}
