namespace KanKan.API.Services.RoomAgent;

/// <summary>What a skill can do in the room it is running in.</summary>
public interface IRoomAgentContext
{
    string RoomId { get; }

    /// <summary>Display name of a member, or null when it is no longer in the room.</summary>
    string? NameOf(string peerId);

    /// <summary>The member is a shared screen: its sound is heard, but it cannot send commands.</summary>
    bool IsScreen(string peerId);

    /// <summary>Posts a chat message from the agent to everyone in the room.</summary>
    void Broadcast(string text);

    /// <summary>
    /// Posts or rewrites a live chat message: messages with the same key replace one another, so a
    /// sentence can grow while it is spoken. The last one for a key has <paramref name="partial"/> false.
    /// </summary>
    void BroadcastLive(string key, string text, bool partial);

    /// <summary>Posts a chat message from the agent to one member.</summary>
    void SendTo(string peerId, string text);
}

/// <summary>
/// One capability of the room agent (translation, notes, ...). The agent feeds every skill the
/// room's audio and chat; skills answer through <see cref="IRoomAgentContext"/>.
/// </summary>
public interface IRoomAgentSkill : IAsyncDisposable
{
    /// <summary>Lines for the welcome message and /help.</summary>
    string Help { get; }

    /// <summary>16 kHz mono PCM from one member, in 20 ms frames. Called on a media thread: must not block.</summary>
    void OnAudio(string peerId, ReadOnlySpan<short> pcm16k);

    /// <summary>A chat message a member sent. Returns true when the skill handled it as a command.</summary>
    bool OnChat(string peerId, string text);

    void OnPeerLeft(string peerId);
}
