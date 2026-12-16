namespace KanKan.API.Options;

public sealed class RoomCallOptions
{
    public const string SectionName = "RoomCall";

    /// <summary>Calls are a full WebRTC mesh, so every member uploads one stream per peer.</summary>
    public int MaxMembers { get; init; } = 6;

    /// <summary>TURN relay URLs (e.g. "turn:host:3478?transport=udp") for peers that cannot connect directly. Empty disables TURN.</summary>
    public string[] TurnUrls { get; init; } = [];

    /// <summary>Secret shared with coturn (<c>use-auth-secret</c>). Each member gets its own credentials that expire.</summary>
    public string TurnSecret { get; init; } = "";

    public int TurnCredentialHours { get; init; } = 12;
}
