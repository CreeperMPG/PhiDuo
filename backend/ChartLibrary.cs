using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;

internal sealed class ChartLibrary(string configPath, IConfiguration configuration)
{
    private readonly Dictionary<string, Task> startupIndexes = new(StringComparer.OrdinalIgnoreCase);
    private readonly object indexLock = new();
    private readonly ConcurrentDictionary<string, string> directories = new(
        configuration.GetSection("packDirectories").GetChildren()
            .Where(entry => !string.IsNullOrWhiteSpace(entry.Value))
            .ToDictionary(entry => entry.Key,
                entry => Path.GetFullPath(entry.Value!, Path.GetDirectoryName(configPath)!),
                StringComparer.OrdinalIgnoreCase),
        StringComparer.OrdinalIgnoreCase);

    public IEnumerable<KeyValuePair<string, string>> Packs => directories.OrderBy(pack => pack.Key);

    public bool TryGetDirectory(string id, out string? directory) => directories.TryGetValue(id, out directory);

    public void StartIndexing(ILogger logger)
    {
        foreach (var (id, directory) in Packs)
        {
            if (!IsPackId(id) || HasIndex(id, directory)) continue;
            startupIndexes[id] = Task.Run(() =>
            {
                try
                {
                    lock (indexLock)
                    {
                        if (!HasIndex(id, directory)) GenerateIndex(id.ToLowerInvariant(), directory);
                    }
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidDataException)
                {
                    logger.LogWarning("自动索引 {Pack} 失败（{ErrorType}）。可输入 index {Pack} 查看详情。",
                        id, error.GetType().Name, id);
                }
            });
        }
    }

    public Task WaitForStartupIndexAsync(string id, CancellationToken cancellationToken) =>
        startupIndexes.TryGetValue(id, out var task) ? task.WaitAsync(cancellationToken) : Task.CompletedTask;

    private bool HasIndex(string id, string directory)
    {
        if (GetGeneratedIndex(id) is not null) return true;
        var path = Path.Combine(directory, "index.json");
        return File.Exists(path) && (File.GetAttributes(path) & FileAttributes.ReparsePoint) == 0;
    }

    public string? GetGeneratedIndex(string id)
    {
        if (!IsPackId(id) || !directories.TryGetValue(id, out var directory)) return null;
        var path = GeneratedIndexPath(id, directory);
        return File.Exists(path) ? path : null;
    }

    public string GetManifest()
    {
        var packs = new JsonArray();
        foreach (var (id, directory) in Packs)
        {
            var directoryName = Path.GetFileName(Path.TrimEndingDirectorySeparator(directory));
            packs.Add((JsonNode)new JsonObject { ["id"] = id, ["name"] = string.IsNullOrEmpty(directoryName) ? id : directoryName });
        }
        return new JsonObject { ["formatVersion"] = 1, ["packs"] = packs }.ToJsonString();
    }

    public string Import(string id, string path)
    {
        if (!IsPackId(id)) throw new ArgumentException("曲包 ID 只接受字母、数字、连字符和下划线。");
        id = id.ToLowerInvariant();
        if (directories.ContainsKey(id)) throw new InvalidOperationException($"曲包 {id} 已存在，可使用 index {id} 更新索引。");
        var directory = Path.GetFullPath(path);
        if (!Directory.Exists(directory)) throw new DirectoryNotFoundException(directory);

        var existingIndex = Path.Combine(directory, "index.json");
        string message;
        if (File.Exists(existingIndex) && (File.GetAttributes(existingIndex) & FileAttributes.ReparsePoint) == 0)
        {
            if (JsonNode.Parse(File.ReadAllText(existingIndex))?["songs"] is not JsonObject)
                throw new InvalidDataException("现有 index.json 缺少 songs 对象。");
            message = "使用目录中的 index.json";
        }
        else
        {
            message = GenerateIndex(id, directory);
        }

        var config = File.Exists(configPath)
            ? JsonNode.Parse(File.ReadAllText(configPath))!.AsObject()
            : new JsonObject();
        var packDirectories = config["packDirectories"] as JsonObject;
        if (packDirectories is null) config["packDirectories"] = packDirectories = new JsonObject();
        packDirectories[id] = directory;
        WriteJson(configPath, config);
        directories[id] = directory;
        return $"已导入 {id}。{message}。刷新网页即可查看。";
    }

    public string Index(string id)
    {
        if (!IsPackId(id) || !directories.TryGetValue(id, out var directory))
            throw new ArgumentException($"找不到曲包 {id}。");
        lock (indexLock)
            return GenerateIndex(id.ToLowerInvariant(), directory);
    }

    private string GenerateIndex(string id, string directory)
    {
        var (index, songs, charts, skipped) = PezIndexer.Build(directory);
        if (charts == 0) throw new InvalidDataException("没有找到可索引的 PEZ，原索引保持不变。");
        var path = GeneratedIndexPath(id, directory);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        WriteJson(path, index);
        return $"索引完成，{songs} 首歌 / {charts} 张谱面，跳过 {skipped} 个损坏或不完整的 PEZ";
    }

    private static bool IsPackId(string id) =>
        id.Length is > 0 and <= 64 && id.All(c => char.IsAsciiLetterOrDigit(c) || c is '-' or '_');

    private string GeneratedIndexPath(string id, string directory)
    {
        var cacheKey = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(configPath + "\n" + directory)));
        return Path.Combine(AppContext.BaseDirectory, "chart-indexes", cacheKey, id.ToLowerInvariant() + ".json");
    }

    private static void WriteJson(string path, JsonObject data)
    {
        var staging = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllText(staging, data.ToJsonString());
            File.Move(staging, path, overwrite: true);
        }
        finally
        {
            File.Delete(staging);
        }
    }
}
