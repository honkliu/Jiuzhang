using System.Text.Json;
using KanKan.API.Options;
using KanKan.API.Services.RoomCall;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using Microsoft.Extensions.Options;

namespace KanKan.API.Hubs;

/// <param name="IceServers">TURN relays with this member's time-limited credentials; empty when TURN is not configured.</param>
public sealed record RoomJoinResult(
    bool Ok, string? Error, string RoomId, string? SelfId, bool IsCreator, IReadOnlyList<RoomPeer> Peers,
    IReadOnlyList<RoomIceServer> IceServers);

/// <summary>
/// Anonymous signaling for room calls (Kankan web and River). Clients agree on a room id out of
/// band, call <see cref="Join"/>, then exchange WebRTC offers, answers and ICE candidates through
/// <see cref="Relay"/>. The newcomer sends offers to every existing peer. Server → client events:
/// "PeerJoined"(peer), "PeerLeft"(peerId), "Signal"(fromPeerId, payload).
/// </summary>
[AllowAnonymous]
public sealed class RoomHub : Hub
{
    private readonly RoomRegistry _rooms;
    private readonly RoomCallOptions _options;
    private readonly ILogger<RoomHub> _logger;
    private readonly KanKan.API.Services.RoomAgent.RoomAgentIdentity _agentIdentity;
    private readonly KanKan.API.Services.RoomAgent.RoomAgentManager _agents;

    public RoomHub(RoomRegistry rooms, IOptions<RoomCallOptions> options, ILogger<RoomHub> logger,
        KanKan.API.Services.RoomAgent.RoomAgentIdentity agentIdentity, KanKan.API.Services.RoomAgent.RoomAgentManager agents)
    {
        _rooms = rooms;
        _options = options.Value;
        _logger = logger;
        _agentIdentity = agentIdentity;
        _agents = agents;
    }

    public async Task<RoomJoinResult> Join(string roomId, string? token, string? name)
    {
        await LeaveCurrentRoomAsync();

        var isAgent = _agentIdentity.IsAgent(Context.GetHttpContext());
        return await AnnounceAsync(_rooms.Join(Context.ConnectionId, roomId, token, name, isAgent));
    }

    /// <summary>
    /// Lets the caller share their screen: returns the key with which a second connection joins
    /// through <see cref="JoinScreen"/>, or null when the caller is not in a room.
    /// </summary>
    public string? ShareScreen() => _rooms.ScreenKeyOf(Context.ConnectionId);

    /// <summary>Joins the room of the key's owner as their shared screen, which the others see as one more member.</summary>
    public async Task<RoomJoinResult> JoinScreen(string key, string? name)
    {
        await LeaveCurrentRoomAsync();
        return await AnnounceAsync(_rooms.JoinScreen(Context.ConnectionId, key, name));
    }

    private async Task<RoomJoinResult> AnnounceAsync(RoomJoinOutcome outcome)
    {
        if (!outcome.Ok || outcome.Self is null)
            return new RoomJoinResult(false, outcome.Error, outcome.RoomId, null, false, Array.Empty<RoomPeer>(), Array.Empty<RoomIceServer>());

        var others = outcome.Peers.Select(p => p.Id).ToList();
        if (outcome.ReplacedId is not null)
            await Clients.Clients(others).SendAsync("PeerLeft", outcome.ReplacedId);
        if (others.Count > 0)
            await Clients.Clients(others).SendAsync("PeerJoined", outcome.Self);

        _logger.LogInformation("Room {RoomId}: {MemberId} joined ({Count} members)", outcome.RoomId, Context.ConnectionId, outcome.Peers.Count + 1);
        return new RoomJoinResult(true, null, outcome.RoomId, outcome.Self.Id, outcome.Self.IsCreator, outcome.Peers,
            TurnCredentials.For(_options, Context.ConnectionId, DateTimeOffset.UtcNow));
    }

    /// <summary>Forwards an opaque signaling payload to one peer in the caller's room.</summary>
    public Task Relay(string toPeerId, JsonElement payload)
    {
        if (string.IsNullOrEmpty(toPeerId) || !_rooms.AreInSameRoom(Context.ConnectionId, toPeerId))
            return Task.CompletedTask;
        return Clients.Client(toPeerId).SendAsync("Signal", Context.ConnectionId, payload);
    }

    public Task Leave() => LeaveCurrentRoomAsync();

    /// <summary>
    /// Brings KanKan's AI room agent into the caller's room. Returns an error code, or null once
    /// the agent has joined (or was already there); it then connects to everyone like a newcomer.
    /// </summary>
    public async Task<string?> InviteAgent()
    {
        var room = _rooms.RoomOfPerson(Context.ConnectionId);
        if (room is null) return RoomJoinErrors.InvalidRoom;
        var error = await _agents.InviteAsync(room.Value.RoomId, room.Value.Token, Context.ConnectionAborted);
        _logger.LogInformation("Room {RoomId}: {MemberId} invited the agent ({Result})", room.Value.RoomId, Context.ConnectionId, error ?? "ok");
        return error;
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        await LeaveCurrentRoomAsync();
        await base.OnDisconnectedAsync(exception);
    }

    private async Task LeaveCurrentRoomAsync()
    {
        var left = _rooms.Leave(Context.ConnectionId);
        if (left is null) return;

        if (left.RemainingPeerIds.Count > 0)
            foreach (var id in left.RemovedIds)
                await Clients.Clients(left.RemainingPeerIds).SendAsync("PeerLeft", id);
        _logger.LogInformation("Room {RoomId}: {MemberId} left ({Count} remaining)", left.RoomId, Context.ConnectionId, left.RemainingPeerIds.Count);
    }
}
