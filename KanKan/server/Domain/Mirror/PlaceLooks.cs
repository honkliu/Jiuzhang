namespace KanKan.API.Domain.Mirror;

/// <summary>Place categories and the look keys each one may use.</summary>
public static class PlaceLooks
{
    public const string Office = "office";
    public const string Home = "home";
    public const string Cafe = "cafe";
    public const string Restaurant = "restaurant";
    public const string Gym = "gym";
    public const string Park = "park";
    public const string Street = "street";
    public const string Shop = "shop";
    public const string Other = "other";

    public static readonly string[] Categories = [Office, Home, Cafe, Restaurant, Gym, Park, Street, Shop, Other];

    private static readonly Dictionary<string, string[]> Looks = new()
    {
        [Office] = ["glass_tower", "stone_tower", "garden_office", "lowrise_block"],
        [Home] = ["house", "apartment", "courtyard", "loft"],
        [Cafe] = ["awning_shop", "corner_cafe", "roastery"],
        [Restaurant] = ["bistro", "noodle_house", "night_market"],
        [Gym] = ["gym_hall", "pool_house"],
        [Park] = ["park", "garden", "square"],
        [Street] = ["street", "alley", "bridge"],
        [Shop] = ["shopfront", "market_stall"],
        [Other] = ["house"],
    };

    public static bool IsCategory(string? category) =>
        !string.IsNullOrWhiteSpace(category) && Categories.Contains(category);

    public static string DefaultLook(string category) => Looks.TryGetValue(category, out var list) ? list[0] : "house";

    /// <summary>A look that is not valid for the category falls back to the category's default.</summary>
    public static string Normalize(string category, string? look) =>
        Looks.TryGetValue(category, out var list) && look != null && list.Contains(look) ? look : DefaultLook(category);

    public static IReadOnlyList<string> All(string category) =>
        Looks.TryGetValue(category, out var list) ? list : Looks[Other];
}

/// <summary>Who may see a place.</summary>
public static class PlaceVisibilities
{
    public const string Public = "public";
    public const string Friends = "friends";
    public const string Private = "private";

    public static bool IsKnown(string? visibility) =>
        visibility is Public or Friends or Private;

    public static string Normalize(string? visibility) => IsKnown(visibility) ? visibility! : Friends;
}

/// <summary>An action the player may play at a place. Static: adding one is a server-only change.</summary>
public sealed record ActionDef(
    string Key,
    /// <summary>Untranslated label; the client maps it to `mol.action.{key}`.</summary>
    string Label,
    IReadOnlyList<string> Categories,
    int MinPlayers,
    int MaxPlayers,
    bool RequiresPartner,
    bool RequiresNote,
    int DurationMinutes,
    /// <summary>Action performed at this place when the player presses it (drives the room animation).</summary>
    string Scene);

public static class ActionCatalog
{
    private static readonly IReadOnlyList<string> Any = PlaceLooks.Categories;

    public static readonly IReadOnlyList<ActionDef> All =
    [
        new("coffee", "Coffee", [PlaceLooks.Cafe, PlaceLooks.Office, PlaceLooks.Home], 1, 3, false, false, 20, "coffee"),
        new("meeting", "Meeting", [PlaceLooks.Office], 2, 6, true, false, 45, "meeting"),
        new("lunch", "Lunch", [PlaceLooks.Restaurant, PlaceLooks.Office, PlaceLooks.Street], 1, 6, false, false, 60, "lunch"),
        new("movie", "Movie", Any, 1, 4, false, false, 120, "movie"),
        new("date", "Date", Any, 2, 2, true, false, 90, "date"),
        new("workout", "Workout", [PlaceLooks.Gym, PlaceLooks.Park], 1, 3, false, false, 45, "workout"),
        new("walk", "Walk", [PlaceLooks.Park, PlaceLooks.Street], 1, 4, false, false, 30, "walk"),
        new("shopping", "Shopping", [PlaceLooks.Shop, PlaceLooks.Street], 1, 3, false, false, 40, "shopping"),
        new("rest", "Rest", [PlaceLooks.Home], 1, 1, false, false, 0, "rest"),
        new("custom", "Something else", Any, 1, 6, false, true, 0, "custom"),
    ];

    public static ActionDef? Find(string? key) =>
        string.IsNullOrWhiteSpace(key) ? null : All.FirstOrDefault(a => a.Key == key);

    public static IReadOnlyList<ActionDef> ForCategory(string category) =>
        All.Where(a => a.Categories.Contains(category)).ToList();
}

/// <summary>How much of a place a caller may see. Ordered: Owner implies everything a Viewer gets.</summary>
public enum PlaceAccess { None = 0, Viewer = 1, Owner = 2 }

public static class GeoCell
{
    /// <summary>A ~1.1 km cell at mid latitudes; used as a coarse prefix for viewport queries.</summary>
    public static string Of(double lat, double lng) =>
        $"{Math.Round(lat, 2):0.00},{Math.Round(lng, 2):0.00}";

    public static double ClampLat(double lat) => Math.Clamp(lat, -89.9, 89.9);

    public static double ClampLng(double lng) => Math.Clamp(lng, -179.9, 179.9);

    /// <summary>Six decimals ≈ 0.11 m; enough for a building, small enough not to leak a doorway.</summary>
    public static double Round(double value) => Math.Round(value, 6);
}