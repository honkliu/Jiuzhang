using System.Globalization;
using System.Text.Json.Serialization;

namespace KanKan.API.Domain.Mirror;

/// <summary>One search result. Coordinates are always WGS-84, whatever the provider returned.</summary>
public sealed record PlaceSearchHit(string Name, string Address, double Lat, double Lng, string Category, string Look, int Score);

/// <summary>A place search backend. Swapping providers is a configuration change, not a code change.</summary>
public interface IPlaceSearch
{
    /// <summary>True when a provider is configured; the client hides the search box otherwise.</summary>
    bool IsConfigured { get; }

    Task<IReadOnlyList<PlaceSearchHit>> SearchAsync(string query, double? nearLat, double? nearLng, CancellationToken ct = default);
}

public sealed class PlaceSearchOptions
{
    /// <summary>none | nominatim | amap</summary>
    public string Provider { get; set; } = "nominatim";
    /// <summary>Required by Nominatim's usage policy: a contact address they can reach you at.</summary>
    public string UserAgent { get; set; } = "";
    /// <summary>AMap Web Service key (高德开放平台). Required for the amap provider.</summary>
    public string AmapKey { get; set; } = "";
    /// <summary>Optional proxy override for the tile and geocoder endpoints.</summary>
    public string? BaseUrl { get; set; }
}

/// <summary>
/// Real geocoding. Nominatim (OpenStreetMap) needs no key and is fine for a low-traffic game; AMap is
/// the practical choice for street-level coverage inside China. AMap returns GCJ-02, so its results are
/// converted back to WGS-84 before they leave this class — the rest of the app only ever sees WGS-84.
/// </summary>
public sealed class PlaceSearch(HttpClient http, PlaceSearchOptions options, ILogger<PlaceSearch> logger) : IPlaceSearch
{
    private static readonly Dictionary<string, (string Category, string Look)> Guesses = new(StringComparer.OrdinalIgnoreCase)
    {
        ["cafe"] = ("cafe", "corner_cafe"),
        ["restaurant"] = ("restaurant", "bistro"),
        ["fast_food"] = ("restaurant", "noodle_house"),
        ["bar"] = ("restaurant", "night_market"),
        ["pub"] = ("restaurant", "night_market"),
        ["bar"] = ("restaurant", "night_market"),
        ["office"] = ("office", "glass_tower"),
        ["company"] = ("office", "stone_tower"),
        ["house"] = ("home", "house"),
        ["residential"] = ("home", "apartment"),
        ["apartments"] = ("home", "apartment"),
        ["gym"] = ("gym", "gym_hall"),
        ["fitness_centre"] = ("gym", "gym_hall"),
        ["park"] = ("park", "park"),
        ["garden"] = ("park", "garden"),
        ["road"] = ("street", "street"),
        ["pedestrian"] = ("street", "alley"),
        ["mall"] = ("shop", "shopfront"),
        ["supermarket"] = ("shop", "shopfront"),
    };

    public bool IsConfigured => options.Provider switch
    {
        "nominatim" => true,
        "amap" => !string.IsNullOrWhiteSpace(options.AmapKey),
        _ => false,
    };

    public async Task<IReadOnlyList<PlaceSearchHit>> SearchAsync(string query, double? nearLat, double? nearLng, CancellationToken ct = default)
    {
        if (!IsConfigured || string.IsNullOrWhiteSpace(query)) return [];
        try
        {
            return options.Provider switch
            {
                "amap" => await AmapAsync(query, ct),
                _ => await NominatimAsync(query, nearLat, nearLng, ct),
            };
        }
        catch (Exception e)
        {
            logger.LogWarning(e, "Place search failed via {Provider}", options.Provider);
            return [];
        }
    }

    // ------------------------------------------------------------------ Nominatim
    private async Task<IReadOnlyList<PlaceSearchHit>> NominatimAsync(string query, double? nearLat, double? nearLng, CancellationToken ct)
    {
        var baseUrl = string.IsNullOrWhiteSpace(options.BaseUrl) ? "https://nominatim.openstreetmap.org" : options.BaseUrl.TrimEnd('/');
        var viewbox = nearLat is { } lat && nearLng is { } lng
            ? $"&viewbox={F(lng - 0.5)},{F(lat - 0.35)},{F(lng + 0.5)},{F(lat + 0.35)}&bounded=0"
            : "";
        var url = $"{baseUrl}/search?q={Uri.EscapeDataString(query)}&format=jsonv2&addressdetails=1&limit=10{viewbox}";

        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        // The usage policy requires an identifying agent; a generic library string gets blocked.
        request.Headers.TryAddWithoutValidation("User-Agent", string.IsNullOrWhiteSpace(options.UserAgent)
            ? "KanKan-MirrorOfLife/1.0"
            : options.UserAgent);
        request.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");

        using var response = await http.SendAsync(request, ct);
        if (!response.IsSuccessStatusCode)
        {
            logger.LogWarning("Nominatim returned {Status}", (int)response.StatusCode);
            return [];
        }

        var rows = await response.Content.ReadFromJsonAsync<List<NominatimPlace>>(ct) ?? [];
        return rows
            .Where(r => double.TryParse(r.Lat, NumberStyles.Float, CultureInfo.InvariantCulture, out _)
                        && double.TryParse(r.Lon, NumberStyles.Float, CultureInfo.InvariantCulture, out _))
            .Select((r, index) =>
            {
                var (category, look) = Guess(r);
                return new PlaceSearchHit(
                    r.Name ?? r.DisplayName ?? "Unnamed place",
                    r.DisplayName ?? "",
                    GeoCell.Round(double.Parse(r.Lat!, CultureInfo.InvariantCulture)),
                    GeoCell.Round(double.Parse(r.Lon!, CultureInfo.InvariantCulture)),
                    category, look, 100 - index);
            })
            .ToList();
    }

    private static (string Category, string Look) Guess(NominatimPlace place)
    {
        if (place.Type is { } type && Guesses.TryGetValue(type, out var direct)) return direct;
        if (place.Category == "building" || place.Category == "amenity" && place.Type == "office")
            return Guesses["office"];
        return ("other", "house");
    }

    // ----------------------------------------------------------------------- AMap
    private async Task<IReadOnlyList<PlaceSearchHit>> AmapAsync(string query, CancellationToken ct)
    {
        var baseUrl = string.IsNullOrWhiteSpace(options.BaseUrl) ? "https://restapi.amap.com" : options.BaseUrl.TrimEnd('/');
        var url = $"{baseUrl}/v3/place/text?key={Uri.EscapeDataString(options.AmapKey)}&keywords={Uri.EscapeDataString(query)}&offset=10&page=1&extensions=base";

        using var response = await http.GetAsync(url, ct);
        if (!response.IsSuccessStatusCode) return [];

        var payload = await response.Content.ReadFromJsonAsync<AmapResponse>(ct);
        if (payload?.Status != "1" || payload.Pois is null) return [];

        return payload.Pois
            .Where(p => TrySplit(p.Location, out _, out _))
            .Select((p, index) =>
            {
                TrySplit(p.Location, out var gcjLng, out var gcjLat);
                var (lat, lng) = CoordConv.Gcj02ToWgs84(gcjLat, gcjLng);
                var (category, look) = GuessAmap(p.Type);
                return new PlaceSearchHit(
                    string.IsNullOrWhiteSpace(p.Name) ? "Unnamed place" : p.Name!,
                    AmapAddress(p),
                    GeoCell.Round(lat), GeoCell.Round(lng),
                    category, look, 100 - index);
            })
            .ToList();
    }

    private static string AmapAddress(AmapPoi p)
    {
        var parts = new[] { p.Pname, p.Cityname, p.Adname, p.Address }
            .Where(s => !string.IsNullOrWhiteSpace(s) && s != "[]");
        var joined = string.Join(" ", parts);
        return joined.Length > 200 ? joined[..200] : joined;
    }

    private static (string Category, string Look) GuessAmap(string? type)
    {
        if (string.IsNullOrWhiteSpace(type)) return ("other", "house");
        if (type.Contains("餐饮")) return ("restaurant", "bistro");
        if (type.Contains("咖啡")) return ("cafe", "corner_cafe");
        if (type.Contains("公司") || type.Contains("写字楼") || type.Contains("商务")) return ("office", "glass_tower");
        if (type.Contains("住宅") || type.Contains("小区")) return ("home", "apartment");
        if (type.Contains("健身") || type.Contains("体育")) return ("gym", "gym_hall");
        if (type.Contains("公园") || type.Contains("风景")) return ("park", "park");
        if (type.Contains("商店") || type.Contains("商场") || type.Contains("超市")) return ("shop", "shopfront");
        if (type.Contains("路") || type.Contains("街")) return ("street", "street");
        return ("other", "house");
    }

    private static bool TrySplit(string? location, out double lng, out double lat)
    {
        lng = lat = 0;
        if (string.IsNullOrWhiteSpace(location)) return false;
        var parts = location.Split(',');
        return parts.Length == 2
               && double.TryParse(parts[0], NumberStyles.Float, CultureInfo.InvariantCulture, out lng)
               && double.TryParse(parts[1], NumberStyles.Float, CultureInfo.InvariantCulture, out lat);
    }

    internal static string F(double v) => v.ToString("0.######", CultureInfo.InvariantCulture);

    // ------------------------------------------------------------- provider DTOs
    private sealed record NominatimPlace(
        [property: JsonPropertyName("display_name")] string? DisplayName,
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("lat")] string? Lat,
        [property: JsonPropertyName("lon")] string? Lon,
        [property: JsonPropertyName("category")] string? Category,
        [property: JsonPropertyName("type")] string? Type);

    private sealed record AmapResponse(
        [property: JsonPropertyName("status")] string? Status,
        [property: JsonPropertyName("pois")] List<AmapPoi>? Pois);

    private sealed record AmapPoi(
        [property: JsonPropertyName("name")] string? Name,
        [property: JsonPropertyName("location")] string? Location,
        [property: JsonPropertyName("type")] string? Type,
        [property: JsonPropertyName("pname")] string? Pname,
        [property: JsonPropertyName("cityname")] string? Cityname,
        [property: JsonPropertyName("adname")] string? Adname,
        [property: JsonPropertyName("address")] string? Address);
}