using Microsoft.AspNetCore.SignalR;
using KanKan.API.Hubs;

namespace KanKan.API.Services.Mirror;

/// <summary>
/// Broadcasts Mirror of Life events. Realtime is best-effort: failures are swallowed because every
/// view can also recover by polling, the same contract the HoMM <c>WsHub</c> uses.
/// </summary>
public sealed class MirrorWs(IHubContext<MirrorHub> hub)
{
    public static string PlaceGroup(Guid placeId) => "place:" + placeId;
    public static string UserGroup(string userId) => "user:" + userId;

    /// <summary>Presence changes, actions, visits and room messages — seen by everyone in the room.</summary>
    public Task ToPlaceAsync(Guid placeId, string type, object payload) =>
        Send(PlaceGroup(placeId), placeId, type, payload);

    /// <summary>Friend-presence dots and invites — seen only by one user.</summary>
    public Task ToUserAsync(string userId, string type, object payload) =>
        Send(UserGroup(userId), (Guid?)null, type, payload);

    /// <summary>Presence change to both the affected room and the friend who should see the marker move.</summary>
    public async Task PresenceAsync(Guid? placeId, string userId, string type, object payload)
    {
        if (placeId is { } id) await ToPlaceAsync(id, type, payload);
        await ToUserAsync(userId, type, payload);
    }

    private async Task Send(string group, Guid? placeId, string type, object payload)
    {
        try { await hub.Clients.Group(group).SendAsync("event", new { type, placeId, payload }); }
        catch { /* realtime is best-effort */ }
    }
}