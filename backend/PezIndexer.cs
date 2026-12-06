using System.Globalization;
using System.IO.Compression;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

internal static class PezIndexer
{
    public static (JsonObject Index, int Songs, int Charts, int Skipped) Build(string directory)
    {
        var songs = new JsonObject();
        var charts = 0;
        var skipped = 0;
        var files = Directory.EnumerateFiles(directory, "*", new EnumerationOptions
        {
            RecurseSubdirectories = true,
            AttributesToSkip = FileAttributes.ReparsePoint | FileAttributes.Hidden | FileAttributes.System
        });
        foreach (var file in files.Where(path => Path.GetExtension(path).Equals(".pez", StringComparison.OrdinalIgnoreCase))
                     .Order(StringComparer.OrdinalIgnoreCase))
        {
            Dictionary<string, string> info;
            try
            {
                using var archive = ZipFile.OpenRead(file);
                if (!archive.Entries.Any(entry => entry.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)))
                {
                    skipped++;
                    continue;
                }
                info = ReadInfo(archive);
            }
            catch (Exception error) when (error is IOException or InvalidDataException or UnauthorizedAccessException)
            {
                skipped++;
                continue;
            }

            var relative = Path.GetRelativePath(directory, file).Replace(Path.DirectorySeparatorChar, '/')
                .Replace("%", "%25").Replace("#", "%23").Replace("?", "%3F");
            var stem = Path.GetFileNameWithoutExtension(file);
            var level = Regex.Match(info.GetValueOrDefault("level", ""), @"^(?:([A-Za-z]+)\s+)?(?:Lv\.?\s*)?([\d.]+)$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            var suffix = Regex.Match(stem, @"-(EZ|HD|IN|AT|SP|Legacy)$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            var parent = Path.GetFileName(Path.GetDirectoryName(file));
            var folderDifficulty = parent?.ToUpperInvariant() is "EZ" or "HD" or "IN" or "AT" or "SP" ? parent : null;
            var difficulty = level.Groups[1].Success ? level.Groups[1].Value
                : suffix.Success ? suffix.Groups[1].Value : folderDifficulty ?? "SP";
            var key = suffix.Success ? stem[..suffix.Index] : stem;
            var dot = key.LastIndexOf('.');
            var title = info.GetValueOrDefault("name", dot > 0 ? key[..dot] : key);
            var artist = info.GetValueOrDefault("composer", dot > 0 ? key[(dot + 1)..] : "");
            if (songs[key] is not JsonObject song)
            {
                song = new JsonObject
                {
                    ["title"] = title, ["artist"] = artist, ["illustrator"] = info.GetValueOrDefault("illustrator"),
                    ["charts"] = new JsonArray()
                };
                songs.Add(key, song);
            }
            song["charts"]!.AsArray().Add((JsonNode)new JsonObject
            {
                ["difficulty"] = difficulty.ToUpperInvariant(),
                ["level"] = double.TryParse(level.Groups[2].Value, NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture,
                    out var number) && double.IsFinite(number) ? JsonValue.Create(number) : null,
                ["file"] = relative,
                ["filetype"] = "pez",
                ["charter"] = info.GetValueOrDefault("charter")
            });
            charts++;
        }
        return (new JsonObject
        {
            ["formatVersion"] = 1, ["generatedAt"] = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(), ["songs"] = songs
        }, songs.Count, charts, skipped);
    }

    private static Dictionary<string, string> ReadInfo(ZipArchive archive)
    {
        var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var entry = archive.Entries.FirstOrDefault(file => file.Name.Equals("info.txt", StringComparison.OrdinalIgnoreCase));
        if (entry is null || entry.Length > 32 * 1024) return result;
        using var reader = new StreamReader(entry.Open());
        var buffer = new char[32 * 1024];
        var count = reader.ReadBlock(buffer, 0, buffer.Length);
        using var lines = new StringReader(new string(buffer, 0, count));
        while (lines.ReadLine() is { } line)
        {
            var colon = line.IndexOf(':');
            if (colon > 0 && !line.TrimStart().StartsWith('#'))
                result[line[..colon].Trim()] = line[(colon + 1)..].Trim();
        }
        return result;
    }
}
