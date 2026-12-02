using KanKan.API.Services.Mirror;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.ModelBinding;

namespace KanKan.API.Controllers.Mirror;

/// <summary>
/// Mirror of Life API under /api/mirror. Controllers stay thin: parse → <see cref="MirrorService"/> → IResult.
/// Every route needs the KanKan JWT; cross-user visibility is decided inside the service via MirrorAccess.
/// </summary>
[Authorize]
[ApiExplorerSettings(IgnoreApi = true)]
[Route("api/mirror")]
public class MirrorController(MirrorService mirror, MapTileService tiles) : ControllerBase
{
    // ---- map -----------------------------------------------------------------
    [HttpGet("map")]
    public IResult Map() => mirror.MapInfo();

    /// <summary>
    /// Real map tiles, proxied so the provider URL and key stay server-side. Returns 404 when no tile
    /// is available; the client then draws markers over a plain background instead of failing.
    /// No literal suffix after the last parameter: a trailing ".png" segment makes the route fail to
    /// match, which is silent — it looks identical to the handler's own 404.
    /// </summary>
    [HttpGet("tiles/{z:int}/{x:int}/{y:int}")]
    [ResponseCache(Location = ResponseCacheLocation.None, NoStore = true)]
    public async Task<IResult> Tile(int z, int x, int y, [FromQuery] string? scheme)
    {
        var tile = await tiles.GetAsync(z, x, y, scheme == "gcj" ? "gcj" : "wgs", HttpContext.RequestAborted);
        if (tile == null) return Results.NotFound();
        Response.Headers["Cache-Control"] = $"public, max-age={tile.MaxAgeSeconds}";
        return Results.File(tile.Bytes, tile.ContentType);
    }

    // ---- identity & onboarding ------------------------------------------------
    [HttpGet("me")]
    public Task<IResult> Me() => mirror.MeAsync(HttpContext);

    [HttpPost("onboard")]
    public Task<IResult> Onboard([FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] OnboardReq req) =>
        mirror.OnboardAsync(HttpContext, req);

    // ---- places ---------------------------------------------------------------
    [HttpGet("places/search")]
    public Task<IResult> Search([FromQuery] string? q, [FromQuery] double? lat, [FromQuery] double? lng) =>
        mirror.SearchAsync(HttpContext, q, lat, lng);

    [HttpGet("places")]
    public Task<IResult> Places([FromQuery] string? scope, [FromQuery] string? category,
        [FromQuery] double? minLat, [FromQuery] double? maxLat, [FromQuery] double? minLng, [FromQuery] double? maxLng) =>
        mirror.PlacesAsync(HttpContext, scope, category, minLat, maxLat, minLng, maxLng);

    [HttpPost("places")]
    public Task<IResult> CreatePlace([FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] PlaceDraftReq req) =>
        mirror.CreatePlaceAsync(HttpContext, req);

    [HttpPut("places/{id:guid}")]
    public Task<IResult> UpdatePlace(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] PlaceEditReq req) =>
        mirror.UpdatePlaceAsync(HttpContext, id, req);

    [HttpDelete("places/{id:guid}")]
    public Task<IResult> DeletePlace(Guid id) => mirror.DeletePlaceAsync(HttpContext, id);

    [HttpGet("places/{id:guid}")]
    public Task<IResult> Place(Guid id) => mirror.PlaceDetailAsync(HttpContext, id);

    [HttpGet("places/{id:guid}/panorama")]
    public Task<IResult> Panorama(Guid id) => mirror.PanoramaAsync(HttpContext, id);

    [HttpGet("actions")]
    public IResult Actions() => mirror.Actions();

    // ---- presence --------------------------------------------------------------
    [HttpPost("places/{id:guid}/checkin")]
    public Task<IResult> CheckIn(Guid id) => mirror.CheckInAsync(HttpContext, id);

    [HttpPost("places/{id:guid}/leave")]
    public Task<IResult> Leave(Guid id) => mirror.LeaveAsync(HttpContext, id);

    // ---- played actions & timeline ---------------------------------------------
    [HttpPost("places/{id:guid}/actions")]
    public Task<IResult> Play(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] ActionReq req) =>
        mirror.PlayAsync(HttpContext, id, req);

    [HttpGet("timeline")]
    public Task<IResult> Timeline([FromQuery] Guid? placeId, [FromQuery] string? month, [FromQuery] int? offset) =>
        mirror.TimelineAsync(HttpContext, placeId, month, offset);

    // ---- friends & rooms -------------------------------------------------------
    [HttpGet("friends")]
    public Task<IResult> Friends() => mirror.FriendsAsync(HttpContext);

    [HttpGet("friends/{userId}/map")]
    public Task<IResult> FriendMap(string userId) => mirror.FriendMapAsync(HttpContext, userId);

    [HttpPost("places/{id:guid}/ping")]
    public Task<IResult> Ping(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] PingReq req) =>
        mirror.PingAsync(HttpContext, id, req);

    [HttpGet("places/{id:guid}/chat")]
    public Task<IResult> Room(Guid id, [FromQuery] string? with, [FromQuery] int? limit) =>
        mirror.RoomAsync(HttpContext, id, with, limit);

    [HttpPost("places/{id:guid}/chat")]
    public Task<IResult> SendRoom(Guid id, [FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] RoomChatReq req) =>
        mirror.SendRoomAsync(HttpContext, id, req);

    // ---- settings ----------------------------------------------------------------
    [HttpGet("settings")]
    public Task<IResult> Settings() => mirror.SettingsAsync(HttpContext);

    [HttpPut("settings")]
    public Task<IResult> UpdateSettings([FromBody(EmptyBodyBehavior = EmptyBodyBehavior.Disallow)] SettingsReq req) =>
        mirror.UpdateSettingsAsync(HttpContext, req);
}