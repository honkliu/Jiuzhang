using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace KanKan.API.Hubs;

/// <summary>
/// Real-time Mirror of Life events. Clients connect to /hub/mirror?placeId=...&amp; userId is taken
/// from the JWT; they join "user:{id}" always and "place:{id}" when a place is given. Events arrive
/// as a single "event" message shaped { type, placeId, payload }, like the HoMM hub.
/// </summary>
[Authorize]
public class MirrorHub : Hub
{
    public override async Task OnConnectedAsync()
    {
        var userId = Context.User?.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value;
        if (!string.IsNullOrEmpty(userId))
            await Groups.AddToGroupAsync(Context.ConnectionId, "user:" + userId);

        var placeId = Context.GetHttpContext()?.Request.Query["placeId"].ToString();
        if (Guid.TryParse(placeId, out var id))
            await Groups.AddToGroupAsync(Context.ConnectionId, "place:" + id);

        await base.OnConnectedAsync();
    }

    /// <summary>Join a room group without reconnecting (the map opens rooms without a reload).</summary>
    public Task WatchPlace(string placeId)
    {
        return Guid.TryParse(placeId, out var id)
            ? Groups.AddToGroupAsync(Context.ConnectionId, "place:" + id)
            : Task.CompletedTask;
    }

    public Task UnwatchPlace(string placeId)
    {
        return Guid.TryParse(placeId, out var id)
            ? Groups.RemoveFromGroupAsync(Context.ConnectionId, "place:" + id)
            : Task.CompletedTask;
    }
}