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

    public RoomHub(RoomRegistry rooms, IOptions<RoomCallOptions> options, ILogger<RoomHub> logger)
    {
        _rooms = rooms;
        _options = options.Value;
        _logger = logger;
    }

    public async Task<RoomJoinResult> Join(string roomId, string? token, string? name)
    {
        await LeaveCurrentRoomAsync();

        var outcome = _rooms.Join(Context.ConnectionId, roomId, token, name);
        if (!outcome.Ok || outcome.Self is null)
            return new RoomJoinResult(false, outcome.Error, outcome.RoomId, null, false, Array.Empty<RoomPeer>(), Array.Empty<RoomIceServer>());

        if (outcome.Peers.Count > 0)
            await Clients.Clients(outcome.Peers.Select(p => p.Id).ToList()).SendAsync("PeerJoined", outcome.Self);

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
            await Clients.Clients(left.RemainingPeerIds).SendAsync("PeerLeft", Context.ConnectionId);
        _logger.LogInformation("Room {RoomId}: {MemberId} left ({Count} remaining)", left.RoomId, Context.ConnectionId, left.RemainingPeerIds.Count);
    }
}
