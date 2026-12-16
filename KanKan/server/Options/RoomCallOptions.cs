namespace KanKan.API.Options;

public sealed class RoomCallOptions
{
    public const string SectionName = "RoomCall";

    /// <summary>Calls are a full WebRTC mesh, so every member uploads one stream per peer.</summary>
    public int MaxMembers { get; init; } = 6;
}
