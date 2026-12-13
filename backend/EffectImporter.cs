using System.IO.Compression;
using System.Text.Json.Nodes;

internal static class EffectImporter
{
    private const int MaxBytes = 32 * 1024 * 1024;

    public static string Add(string argument, Action<string, ConsoleColor> report)
    {
        const string flag = "--replace ";
        bool replace = argument.StartsWith(flag, StringComparison.OrdinalIgnoreCase);
        string path = (replace ? argument[flag.Length..].TrimStart() : argument).Trim('"');
        var source = new FileInfo(path);
        if (!source.Exists) throw new FileNotFoundException("找不到指定的特效包文件。");
        if (source.Extension.Equals(".zip", StringComparison.OrdinalIgnoreCase))
            return AddArchive(source, replace, report);
        if (!source.Extension.Equals(".json", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException("请指定 JSON 或 ZIP 文件。");
        using var input = source.OpenRead();
        var name = Import(input, input.Length, replace)
            ?? throw new IOException("特效包已存在。更新请使用 effect add --replace <文件路径>。");
        return $"已导入 {name}。刷新谱面库后生效。";
    }

    private static string AddArchive(FileInfo source, bool replace, Action<string, ConsoleColor> report)
    {
        using var zip = ZipFile.OpenRead(source.FullName);
        int added = 0, skipped = 0, failed = 0;
        foreach (var entry in zip.Entries)
        {
            if (!entry.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) continue;
            try
            {
                using var input = entry.Open();
                var name = Import(input, entry.Length, replace);
                if (name is null)
                {
                    skipped++;
                    report($"已跳过 {entry.FullName}（特效包已存在）", ConsoleColor.Yellow);
                    continue;
                }
                added++;
                report($"已导入 {name}", ConsoleColor.Green);
            }
            catch (Exception ex) when (ex is IOException or InvalidDataException or ArgumentException
                or InvalidOperationException or UnauthorizedAccessException or System.Text.Json.JsonException
                or NotSupportedException or FormatException or OverflowException)
            {
                failed++;
                report($"未导入 {entry.FullName}：{ex.Message}", ConsoleColor.Yellow);
            }
        }
        if (added + skipped + failed == 0) throw new InvalidDataException("ZIP 中没有 JSON 文件。");
        return $"导入 {added}，已存在 {skipped}，无效或失败 {failed}。" +
            (added > 0 ? "刷新谱面库后生效。" : "");
    }

    private static string? Import(Stream input, long length, bool replace)
    {
        if (length is <= 0 or > MaxBytes) throw new InvalidDataException("特效包大小须在 32 MiB 以内。");
        var bytes = new byte[(int)length];
        input.ReadExactly(bytes);
        if (input.ReadByte() != -1) throw new InvalidDataException("文件长度不匹配。");
        var json = bytes.AsSpan();
        if (json.StartsWith(System.Text.Encoding.UTF8.Preamble)) json = json[3..];
        if (JsonNode.Parse(json) is not JsonObject pack ||
            pack["version"] is not JsonValue version || !version.TryGetValue<int>(out int v) || v is not (1 or 2) ||
            pack["songId"] is not JsonValue id || !id.TryGetValue<string>(out var song) ||
            string.IsNullOrWhiteSpace(song) || song != song.Trim() || song.EndsWith('.') ||
            song.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || song.Contains('\\') || song.Contains('/') ||
            pack["tracks"] is not JsonObject tracks)
            throw new InvalidDataException("需要有效的 version、songId 和 tracks。");

        if (v == 1 && (bytes.Length > 1048576 || tracks.Count == 0))
            throw new InvalidDataException("兼容包须包含轨道且不超过 1 MiB。");
        foreach (var (key, value) in tracks)
        {
            if (value is not JsonArray keys || keys.Count == 0 || (v == 1 && keys.Count > 8192))
                throw new InvalidDataException($"轨道 {key} 的关键帧数量不正确。");
            double previous = double.NegativeInfinity;
            foreach (var entry in keys)
            {
                if (entry is not JsonArray frame || frame.Count is < 2 or > 3 || (v == 2 && frame.Count != 3) ||
                    frame[0] is not JsonValue t || !t.TryGetValue<double>(out var seconds) ||
                    !double.IsFinite(seconds) || seconds <= previous ||
                    frame[1] is not JsonValue n || !n.TryGetValue<double>(out var amount) || !double.IsFinite(amount) ||
                    (v == 1 && (seconds < 0 || amount is < 0 or > 1)) ||
                    (frame.Count == 3 && (frame[2] is not JsonValue e || !e.TryGetValue<double>(out var ease) ||
                        !double.IsFinite(ease) || (v == 1 && (ease is < 0 or > 14 || ease != Math.Truncate(ease))))))
                    throw new InvalidDataException($"轨道 {key} 存在无效关键帧，请检查数值和时间顺序。");
                previous = seconds;
            }
        }
        if (v == 2)
        {
            if (pack["passes"] is not JsonArray passes || passes.Count is < 1 or > 16 ||
                pack["shaders"] is not JsonObject shaders || pack["textures"] is not JsonObject ||
                pack["bindings"] is not JsonObject || pack["settings"] is not JsonObject ||
                pack["cuts"] is not JsonArray || pack["start"] is not JsonValue start ||
                !start.TryGetValue<double>(out var time) || !double.IsFinite(time))
                throw new InvalidDataException("本地包缺少有效的通道、资源或时间轴字段。");
            foreach (var item in passes)
            {
                var name = item?.GetValue<string>() ?? "";
                var spec = pack["customPasses"]?[name];
                var shader = spec?["shader"]?.GetValue<string>() ?? name;
                int variant = spec?["variant"]?.GetValue<int>() ?? 0;
                if (name.Length == 0 || shaders[shader] is not JsonArray variants ||
                    variant < 0 || variant >= variants.Count || variants[variant] is not JsonArray pair ||
                    pair.Count != 2 || pair.Any(stage => string.IsNullOrWhiteSpace(stage?.GetValue<string>())))
                    throw new InvalidDataException($"通道 {name} 缺少着色器程序。");
            }
        }
        var root = Directory.CreateDirectory(Path.Combine(AppContext.BaseDirectory, v == 2 ? "local-effects" : "effects"));
        if (root.Attributes.HasFlag(FileAttributes.ReparsePoint))
            throw new IOException("特效目录不能是链接。");
        var target = Path.Combine(root.FullName, song + (v == 2 ? ".json" : ".effects.json"));
        // Compatibility packs may have been distributed under an abbreviated filename.
        if (v == 1)
        {
            foreach (var file in root.EnumerateFiles("*.effects.json"))
            {
                if (file.Attributes.HasFlag(FileAttributes.ReparsePoint) || file.Length > 1048576) continue;
                try
                {
                    if (JsonNode.Parse(File.ReadAllText(file.FullName)) is JsonObject old && old["songId"]?.ToString() == song)
                    {
                        target = file.FullName;
                        break;
                    }
                }
                catch (System.Text.Json.JsonException) { }
            }
        }
        if (File.Exists(target) && !replace) return null;
        string temp = Path.Combine(root.FullName, Path.GetRandomFileName());
        try
        {
            File.WriteAllBytes(temp, json);
            File.Move(temp, target, replace);
        }
        finally { File.Delete(temp); }
        return $"{song}（v{v}）";
    }
}
