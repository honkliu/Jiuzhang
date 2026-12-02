using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using KanKan.API.Domain.Mirror;

namespace KanKan.API.Services.Mirror;

public sealed class MapTileOptions
{
    /// <summary>osm | amap | none. "osm" uses OpenStreetMap raster tiles and needs no key.</summary>
    public string Provider { get; set; } = "osm";
    /// <summary>Required by the OSM tile usage policy: an identifying contact.</summary>
    public string UserAgent { get; set; } = "";
    /// <summary>AMap 高德 raster/style endpoint override; empty uses the public one.</summary>
    public string? AmapStyleUrl { get; set; }
    public string AmapKey { get; set; } = "";
    /// <summary>On-disk tile cache; a dense city pan is hundreds of tiles, so this matters.</summary>
    public string? CacheDir { get; set; }
}

public sealed record MapTile(byte[] Bytes, string ContentType, int MaxAgeSeconds);

/// <summary>
/// Serves real map tiles to the browser from a server-side proxy. Two things this buys us:
/// the provider URL and any key stay out of client code, and the WGS-84 ↔ GCJ-02 decision lives in
/// exactly one place. Tiles are cached in memory and on disk; upstream failures are reported as
/// "no tile" so the map keeps drawing its markers over a plain background.
/// </summary>
public sealed class MapTileService(HttpClient http, MapTileOptions options, ILogger<MapTileService> logger)
{
    private const int TileSize = 256;
    private const long MaxMemoryBytes = 64L * 1024 * 1024;
    private static readonly TimeSpan UpstreamTimeout = TimeSpan.FromSeconds(6);

    private readonly ConcurrentDictionary<string, MapTile> _memory = new();
    private long _memoryBytes;

    public bool IsConfigured => options.Provider is "osm" or "amap" && (options.Provider != "amap" || !string.IsNullOrWhiteSpace(options.AmapKey));

    public string Provider => options.Provider;

    /// <summary>Raster tile is 256×256; the client's zoom range must sit inside the provider's.</summary>
    public static int Size => TileSize;

    public async Task<MapTile?> GetAsync(int z, int x, int y, string scheme, CancellationToken ct = default)
    {
        if (!IsConfigured || z < 0 || z > 19) return null;
        var count = 1 << Math.Max(0, z);
        if (x < 0 || y < 0 || x >= count || y >= count) return null;

        var key = $"{options.Provider}:{scheme}:{z}/{x}/{y}";
        if (_memory.TryGetValue(key, out var cached)) return cached;

        var disk = await ReadDiskAsync(key, ct);
        if (disk != null)
        {
            Remember(key, disk);
            return disk;
        }

        var fetched = await FetchAsync(z, x, y, scheme, ct);
        if (fetched == null) return null;
        Remember(key, fetched);
        await WriteDiskAsync(key, fetched, ct);
        return fetched;
    }

    private async Task<MapTile?> FetchAsync(int z, int x, int y, string scheme, CancellationToken ct)
    {
        using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        cts.CancelAfter(UpstreamTimeout);
        try
        {
            if (options.Provider == "amap")
            {
                var styleUrl = string.IsNullOrWhiteSpace(options.AmapStyleUrl)
                    ? "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8"
                    : options.AmapStyleUrl;
                // AMap serves GCJ-02 under the same tile numbering; requesting them directly keeps one
                // projection, so no per-pixel shift is needed. Keys are only used for the Web Service API.
                var host = styleUrl.Replace("{s}", (Math.Abs(x + y) % 4 + 1).ToString());
                var url = $"{host}&x={x}&y={y}&z={z}";
                using var response = await http.GetAsync(url, cts.Token);
                if (!response.IsSuccessStatusCode) return null;
                var bytes = await response.Content.ReadAsByteArrayAsync(cts.Token);
                return new MapTile(bytes, ContentTypeOf(response), 7 * 24 * 3600);
            }

            var schemeHost = scheme == "gcj" ? "https://wprd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8"
                                             : "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
            var osmUrl = scheme == "gcj"
                ? $"{schemeHost.Replace("{s}", "1")}&x={x}&y={y}&z={z}"
                : schemeHost.Replace("{x}", x.ToString()).Replace("{y}", y.ToString()).Replace("{z}", z.ToString());
            using var request = new HttpRequestMessage(HttpMethod.Get, osmUrl);
            if (scheme != "gcj")
            {
                request.Headers.TryAddWithoutValidation("User-Agent", string.IsNullOrWhiteSpace(options.UserAgent)
                    ? "KanKan-MirrorOfLife/1.0 (map tiles)"
                    : options.UserAgent);
            }
            using var osmResponse = await http.SendAsync(request, cts.Token);
            if (!osmResponse.IsSuccessStatusCode) return null;
            var osmBytes = await osmResponse.Content.ReadAsByteArrayAsync(cts.Token);
            return new MapTile(osmBytes, ContentTypeOf(osmResponse), 7 * 24 * 3600);
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Tile fetch failed for {Z}/{X}/{Y} ({Scheme})", z, x, y, scheme);
            return null;
        }
    }

    private static string ContentTypeOf(HttpResponseMessage response) =>
        response.Content.Headers.ContentType?.MediaType is { } type && type.StartsWith("image/", StringComparison.OrdinalIgnoreCase)
            ? type
            : "image/png";

    private void Remember(string key, MapTile tile)
    {
        if (_memory.TryAdd(key, tile)) Interlocked.Add(ref _memoryBytes, tile.Bytes.Length);
        if (Interlocked.Read(ref _memoryBytes) > MaxMemoryBytes)
        {
            // Coarse eviction: the cache is a speed-up, never a source of truth.
            _memory.Clear();
            Interlocked.Exchange(ref _memoryBytes, 0);
            _memory.TryAdd(key, tile);
            Interlocked.Add(ref _memoryBytes, tile.Bytes.Length);
        }
    }

    private string? DiskPath(string key)
    {
        if (string.IsNullOrWhiteSpace(options.CacheDir)) return null;
        // Same key → same file, so the hash keeps arbitrary provider strings inside the cache dir.
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)))[..32];
        return Path.Combine(options.CacheDir, hash[..2], hash + ".tile");
    }

    private async Task<MapTile?> ReadDiskAsync(string key, CancellationToken ct)
    {
        var path = DiskPath(key);
        if (path == null || !File.Exists(path)) return null;
        try
        {
            var bytes = await File.ReadAllBytesAsync(path, ct);
            return bytes.Length == 0 ? null : new MapTile(bytes, "image/png", 7 * 24 * 3600);
        }
        catch
        {
            return null;
        }
    }

    private async Task WriteDiskAsync(string key, MapTile tile, CancellationToken ct)
    {
        var path = DiskPath(key);
        if (path == null) return;
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            // Write-then-rename so a concurrent reader never sees a half-written tile.
            var temp = path + "." + Guid.NewGuid().ToString("N")[..8];
            await File.WriteAllBytesAsync(temp, tile.Bytes, ct);
            File.Move(temp, path, overwrite: true);
        }
        catch (Exception e)
        {
            logger.LogDebug(e, "Tile cache write failed");
        }
    }
}