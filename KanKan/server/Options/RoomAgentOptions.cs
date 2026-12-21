namespace KanKan.API.Options;

public sealed class RoomAgentOptions
{
    public const string SectionName = "RoomAgent";

    /// <summary>Name the agent shows in the room.</summary>
    public string DisplayName { get; init; } = "AI 助手";

    /// <summary>Rooms the agent may be in at once. Every room costs a WebRTC session per member plus model streams.</summary>
    public int MaxRooms { get; init; } = 4;

    /// <summary>Hub the agent signals through. Empty means this server's own /hub/room.</summary>
    public string HubUrl { get; init; } = "";

    /// <summary>Local IP the agent's WebRTC sockets bind to. Empty binds to all interfaces.</summary>
    public string BindAddress { get; init; } = "";

    public SimulMTOptions SimulMT { get; init; } = new();
}

/// <summary>Hy-SimulMT served by sglang-omni, reached directly or through LiteLLM.</summary>
public sealed class SimulMTOptions
{
    /// <summary>e.g. "ws://host:8000/v1/realtime". Empty disables translation.</summary>
    public string RealtimeUrl { get; init; } = "";

    public string ApiKey { get; init; } = "";

    public string Model { get; init; } = "Hy-SimulMT-30B-A3B";

    /// <summary>Language people are assumed to speak until they say otherwise ("zh" or "en").</summary>
    public string DefaultLanguage { get; init; } = "zh";

    /// <summary>
    /// Silence that ends a sentence and makes the model finalize its translation. Shorter pauses
    /// stay inside the sentence, so its live line keeps growing while the speaker talks.
    /// </summary>
    public int EndOfSpeechMs { get; init; } = 1500;

    /// <summary>Long speech is cut into segments of at most this length.</summary>
    public int MaxSegmentMs { get; init; } = 20000;

    /// <summary>How often the model re-translates the sentence being spoken; each result updates the live chat line.</summary>
    public int DecodeIntervalMs { get; init; } = 200;
}
