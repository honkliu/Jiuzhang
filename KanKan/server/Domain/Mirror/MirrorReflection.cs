namespace KanKan.API.Domain.Mirror;

/// <summary>Counters the reflection sentence is built from.</summary>
public sealed record PlaceStats(int EventCount, int VisitorCount, int DaysSinceFirstEvent, string? TopFriendName, int TopFriendCount, string? TopActionKey);

/// <summary>
/// Writes one short sentence summing up a place. Deterministic on purpose: no LLM call in the
/// request path, and the same counters always produce the same sentence. The client translates the
/// `mol.reflection.{kind}` key and interpolates the values, so nothing here needs localization.
/// </summary>
public static class MirrorReflection
{
    /// <summary>The key of the sentence the client should render, plus the values it interpolates.</summary>
    public sealed record Line(string Kind, int Count, string? Name, string? Action);

    public static Line Build(PlaceStats stats)
    {
        if (stats.EventCount == 0)
            return new Line("empty", 0, null, null);

        if (stats.TopFriendName != null && stats.TopFriendCount >= 3)
            return new Line("withFriend", stats.TopFriendCount, stats.TopFriendName, stats.TopActionKey);

        if (stats.VisitorCount >= 2)
            return new Line("gathering", stats.VisitorCount, null, stats.TopActionKey);

        if (stats.EventCount >= 12 && stats.DaysSinceFirstEvent >= 30)
            return new Line("habit", stats.EventCount, null, stats.TopActionKey);

        if (stats.EventCount >= 4)
            return new Line("regular", stats.EventCount, null, stats.TopActionKey);

        return new Line("new", stats.EventCount, null, stats.TopActionKey);
    }

    /// <summary>A flat English rendering, stored on the place and used if a client asks for text directly.</summary>
    public static string Render(PlaceStats stats)
    {
        var line = Build(stats);
        return line.Kind switch
        {
            "empty" => "A place waiting for its first moment.",
            "withFriend" => $"{line.Count} times here, often with {line.Name}.",
            "gathering" => $"{line.Count} friends have been here.",
            "habit" => $"A place you come back to — {line.Count} times since the beginning.",
            "regular" => $"{line.Count} moments recorded here.",
            _ => "One moment so far, kept here.",
        };
    }
}