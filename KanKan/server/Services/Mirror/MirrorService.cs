using KanKan.API.Domain.Mirror;
using KanKan.API.Hubs;
using KanKan.API.Models.Entities.Mirror;
using KanKan.API.Repositories.Interfaces;
using KanKan.API.Repositories.Mirror;
using Microsoft.AspNetCore.Http;

namespace KanKan.API.Services.Mirror;

/// <summary>
/// Orchestrates Mirror of Life: mirror lifecycle, places, presence, played actions and the timeline.
/// Controllers stay thin (parse â†’ call â†’ return <see cref="IResult"/>), and every cross-user read goes
/// through <see cref="MirrorAccess"/>.
/// </summary>
public sealed class MirrorService(
    MirrorDb db,
    MirrorAccess access,
    MirrorWs ws,
    MirrorRateLimiter limiter,
    PlaceChatBridge chat,
    IPlaceSearch search,
    MapTileService tiles,
    IContactRepository contacts,
    IUserRepository users,
    ILogger<MirrorService> logger)
{
    public const int MemoryPageSize = 40;
    private const int MaxPlaceEvents = 60;
    private static readonly TimeSpan PresenceTtl = TimeSpan.FromMinutes(120);
    private static readonly TimeSpan PlacesPerViewport = TimeSpan.FromMinutes(10);

    private static IResult Error(int status, string message) => Results.Json(new { error = message }, statusCode: status);

    // ------------------------------------------------------------------ identity
    public async Task<(string UserId, string Name)> CallerAsync(HttpContext ctx)
    {
        var userId = ctx.User.FindFirst(System.Security.Claims.ClaimTypes.NameIdentifier)?.Value ?? "";
        if (string.IsNullOrEmpty(userId)) return ("", "");
        var user = await users.GetByIdAsync(userId);
        var name = user?.DisplayName;
        if (string.IsNullOrWhiteSpace(name)) name = ctx.User.FindFirst(System.Security.Claims.ClaimTypes.Name)?.Value ?? "Player";
        return (userId, name);
    }

    private async Task<MirrorWorld> WorldOfAsync(string userId, string name) => await db.EnsureMirrorAsync(userId, name);

    // --------------------------------------------------------------------- /me
    public async Task<IResult> MeAsync(HttpContext ctx)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var mirror = await WorldOfAsync(userId, name);
        await ExpireStalePresenceAsync(mirror);
        var presence = mirror.PresencePlaceId is { } pid ? await db.FindPlaceAsync(pid) : null;
        return Results.Ok(new MeDto(userId, name, mirror.Id.ToString(), mirror.Onboarded, mirror.HomeBuildingPlaceId,
            mirror.CenterLat, mirror.CenterLng, mirror.ShowMeToFriends, presence?.Id, presence?.Name));
    }

    // ---------------------------------------------------------------- onboarding
    public async Task<IResult> OnboardAsync(HttpContext ctx, OnboardReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var placeError = ValidatePlace(req.Name, req.Category, req.Lat, req.Lng, req.Address, out var cleanName, out var category, out var address);
        if (placeError != null) return Error(400, placeError);

        var mirror = await WorldOfAsync(userId, name);
        var place = new Place
        {
            OwnerUserId = userId,
            Name = cleanName!,
            Category = category,
            Look = PlaceLooks.Normalize(category, req.Look),
            Lat = GeoCell.Round(GeoCell.ClampLat(req.Lat)),
            Lng = GeoCell.Round(GeoCell.ClampLng(req.Lng)),
            Address = address,
            Visibility = PlaceVisibilities.Friends,
            IsHomeBuilding = req.IsHome,
        };
        place.GeoCell = GeoCell.Of(place.Lat, place.Lng);
        place.Reflection = MirrorReflection.Render(new PlaceStats(0, 0, 0, null, 0, null));
        await db.InsertPlaceAsync(place);

        if (req.IsHome)
        {
            foreach (var other in await db.PlacesOfAsync(userId))
            {
                if (other.Id == place.Id || !other.IsHomeBuilding) continue;
                other.IsHomeBuilding = false;
                await db.TryUpdatePlaceAsync(other);
            }
        }

        mirror.Onboarded = true;
        mirror.HomeBuildingPlaceId = req.IsHome ? place.Id : mirror.HomeBuildingPlaceId;
        mirror.CenterLat = place.Lat;
        mirror.CenterLng = place.Lng;
        mirror.PresencePlaceId = place.Id;
        mirror.PresenceSince = DateTime.UtcNow;
        mirror.PresenceTouchedAt = DateTime.UtcNow;
        mirror.LastCheckInPlaceId = place.Id;
        mirror.LastCheckInAt = DateTime.UtcNow;
        await db.TryUpdateMirrorAsync(mirror);

        await ws.ToUserAsync(userId, "mirror", new { placeId = place.Id });
        return Results.Ok(new { placeId = place.Id });
    }

    // ------------------------------------------------------------------- places
    public async Task<IResult> SearchAsync(HttpContext ctx, string? q, double? lat, double? lng)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!limiter.Allow($"search:{userId}", 20, TimeSpan.FromMinutes(1))) return Error(429, "Too many searches. Please slow down.");
        if (string.IsNullOrWhiteSpace(q)) return Results.Ok(Array.Empty<PlaceSearchHit>());
        if (!search.IsConfigured) return Results.Ok(Array.Empty<PlaceSearchHit>());
        return Results.Ok(await search.SearchAsync(q, lat, lng, ctx.RequestAborted));
    }

    public async Task<IResult> PlacesAsync(HttpContext ctx, string? scope, string? category, double? minLat, double? maxLat, double? minLng, double? maxLng)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!limiter.Allow($"places:{userId}", 60, PlacesPerViewport)) return Error(429, "Too many map requests. Please slow down.");

        var mirror = await WorldOfAsync(userId, name);
        var wanted = scope is "mine" or "friends" or "all" ? scope : "all";
        var result = new List<PlaceSummaryDto>();

        if (wanted is "mine" or "all")
        {
            var mine = await db.PlacesOfAsync(userId);
            foreach (var p in mine) result.Add(await SummarizeAsync(p, userId, mirror, isMine: true));
        }

        if (wanted is "friends" or "all")
        {
            var friendIds = await FriendIdsAsync(userId);
            if (friendIds.Count > 0)
            {
                var buddyMirrors = await FriendMirrorsAsync(friendIds);
                var visible = await VisibleFriendPlacesAsync(friendIds, minLat, maxLat, minLng, maxLng);
                foreach (var p in visible)
                {
                    if (result.Any(r => r.Id == p.Id)) continue;
                    var buddyMirror = buddyMirrors.GetValueOrDefault(p.OwnerUserId)
                                      ?? new MirrorWorld { UserId = p.OwnerUserId };
                    result.Add(await SummarizeAsync(p, userId, buddyMirror, isMine: false));
                }
            }
        }

        if (!string.IsNullOrWhiteSpace(category) && PlaceLooks.IsCategory(category))
            result = result.Where(p => p.Category == category).ToList();

        return Results.Ok(result);
    }

    public async Task<IResult> CreatePlaceAsync(HttpContext ctx, PlaceDraftReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!limiter.Allow($"place:{userId}", 20, TimeSpan.FromDays(1))) return Error(429, "You have created too many places today.");

        var placeError = ValidatePlace(req.Name, req.Category, req.Lat, req.Lng, req.Address, out var cleanName, out var category, out var address);
        if (placeError != null) return Error(400, placeError);

        var mirror = await WorldOfAsync(userId, name);
        var place = new Place
        {
            OwnerUserId = userId,
            Name = cleanName!,
            Category = category,
            Look = PlaceLooks.Normalize(category, req.Look),
            Lat = GeoCell.Round(GeoCell.ClampLat(req.Lat)),
            Lng = GeoCell.Round(GeoCell.ClampLng(req.Lng)),
            Address = address,
            Visibility = PlaceVisibilities.Normalize(req.Visibility),
            Note = (req.Note ?? "").Trim(),
        };
        place.GeoCell = GeoCell.Of(place.Lat, place.Lng);
        place.Reflection = MirrorReflection.Render(new PlaceStats(0, 0, 0, null, 0, null));
        await db.InsertPlaceAsync(place);

        await ws.ToUserAsync(userId, "placeCreated", new { placeId = place.Id });
        return Results.Ok(new { placeId = place.Id });
    }

    public async Task<IResult> UpdatePlaceAsync(HttpContext ctx, Guid id, PlaceEditReq req)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var place = await db.FindPlaceAsync(id);
        if (place == null) return Error(404, "That place no longer exists.");
        if (place.OwnerUserId != userId) return Error(403, "You can only edit your own places.");

        var placeError = ValidatePlace(
            req.Name ?? place.Name,
            req.Category ?? place.Category,
            double.IsFinite(req.Lat) ? req.Lat : place.Lat,
            double.IsFinite(req.Lng) ? req.Lng : place.Lng,
            req.Address ?? place.Address, out var cleanName, out var category, out var address);
        if (placeError != null) return Error(400, placeError);

        place.Name = cleanName!;
        place.Category = category;
        place.Look = PlaceLooks.Normalize(category, req.Look ?? place.Look);
        place.Lat = GeoCell.Round(GeoCell.ClampLat(req.Lat));
        place.Lng = GeoCell.Round(GeoCell.ClampLng(req.Lng));
        place.GeoCell = GeoCell.Of(place.Lat, place.Lng);
        place.Address = address;
        place.Visibility = PlaceVisibilities.Normalize(req.Visibility ?? place.Visibility);

        if (req.Note is not null)
        {
            var note = req.Note.Trim();
            if (note.Length > 500) return Error(400, "A note may be at most 500 characters.");
            place.Note = note;
        }
        if (req.OrbitOrder is { } order)
            place.OrbitOrder = order < 0 || order > 99 ? null : order;
        if (req.IsHomeBuilding is { } home && home != place.IsHomeBuilding)
        {
            var others = await db.PlacesOfAsync(userId);
            foreach (var other in others.Where(p => p.Id != place.Id && p.IsHomeBuilding))
            {
                other.IsHomeBuilding = false;
                await db.TryUpdatePlaceAsync(other);
            }
            place.IsHomeBuilding = home;
            if (home)
            {
                var mirror = await db.FindMirrorAsync(userId);
                if (mirror != null)
                {
                    mirror.HomeBuildingPlaceId = place.Id;
                    await db.TryUpdateMirrorAsync(mirror);
                }
            }
        }

        if (!await db.TryUpdatePlaceAsync(place)) return Error(409, "This place was just changed. Please reload.");

        await ws.ToPlaceAsync(place.Id, "placeUpdated", new { placeId = place.Id });
        return Results.NoContent();
    }

    public async Task<IResult> DeletePlaceAsync(HttpContext ctx, Guid id)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!await db.SoftDeletePlaceAsync(id, userId)) return Error(404, "That place no longer exists.");
        return Results.NoContent();
    }

    public async Task<IResult> PlaceDetailAsync(HttpContext ctx, Guid id)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place))
            return Error(404, "That place is not available to you.");

        var ownerMirror = place.OwnerUserId == userId
            ? await db.FindMirrorAsync(userId)
            : await db.FindMirrorAsync(place.OwnerUserId);
        var summary = await SummarizeAsync(place, userId, ownerMirror ?? new MirrorWorld { UserId = place.OwnerUserId }, place.OwnerUserId == userId);
        var canRead = await access.CanReadMemoryAsync(userId, place);

        var whoWasHere = new List<WhoWasHereDto>();
        var memory = new List<MemoryItemDto>();
        if (canRead)
        {
            var friendIds = (await FriendIdsAsync(userId)).ToHashSet();
            foreach (var v in await db.VisitorsAsync(place.Id, 20))
            {
                if (v.VisitorUserId == userId) continue;
                whoWasHere.Add(new WhoWasHereDto(v.VisitorUserId, v.VisitorName, v.LastAt, v.Count, friendIds.Contains(v.VisitorUserId)));
            }
            foreach (var e in await db.PlaceEventsAsync(place.Id, MemoryPageSize))
                memory.Add(ToMemory(e, userId));
            foreach (var m in await db.RoomRecentAsync(place.Id, 20))
            {
                if (!MirrorAccess.CanReadRoom(m, userId)) continue;
                memory.Add(new MemoryItemDto("chat", m.Id.ToString(), m.CreatedAt, m.SenderUserId, "",
                    null, null, Array.Empty<string>(), m.Body, true));
            }
            memory = memory.OrderByDescending(m => m.At).Take(MemoryPageSize).ToList();
        }

        return Results.Ok(new PlaceDetailDto(summary, place.OwnerUserId == userId ? place.Note : null,
            whoWasHere, memory, ActionCatalog.ForCategory(place.Category)));
    }

    public IResult Actions() => Results.Ok(ActionCatalog.All);

    // ----------------------------------------------------------------- presence
    public async Task<IResult> CheckInAsync(HttpContext ctx, Guid id)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place))
            return Error(404, "That place is not available to you.");

        var mirror = await WorldOfAsync(userId, name);
        var leftFrom = mirror.PresencePlaceId;
        mirror.PresencePlaceId = place.Id;
        mirror.PresenceSince = DateTime.UtcNow;
        mirror.PresenceTouchedAt = DateTime.UtcNow;
        mirror.LastCheckInPlaceId = place.Id;
        mirror.LastCheckInAt = DateTime.UtcNow;
        await db.TryUpdateMirrorAsync(mirror);

        await db.UpsertVisitAsync(place.Id, userId, name);

        // A marker only moves for people allowed to see the place.
        if (leftFrom is { } left && left != place.Id) await BroadcastPresenceAsync(left, userId, name, null);
        await BroadcastPresenceAsync(place.Id, userId, name, mirror);

        return Results.Ok(new PresenceDto(place.Id, place.Name, mirror.PresenceSince, userId, name));
    }

    public async Task<IResult> LeaveAsync(HttpContext ctx, Guid id)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var mirror = await db.FindMirrorAsync(userId);
        if (mirror == null || mirror.PresencePlaceId != id) return Results.NoContent();

        mirror.PresencePlaceId = null;
        mirror.PresenceSince = null;
        mirror.PresenceTouchedAt = null;
        await db.TryUpdateMirrorAsync(mirror);
        await BroadcastPresenceAsync(id, userId, name, null);
        return Results.NoContent();
    }

    // -------------------------------------------------------------------- actions
    public async Task<IResult> PlayAsync(HttpContext ctx, Guid id, ActionReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!limiter.Allow($"act:{userId}", 30, TimeSpan.FromHours(1))) return Error(429, "You have played many moments. Please take a moment.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place))
            return Error(404, "That place is not available to you.");

        var action = ActionCatalog.Find(req.ActionKey);
        if (action == null) return Error(400, "Unknown action.");
        if (!action.Categories.Contains(place.Category))
            return Error(400, "That action does not belong at this kind of place.");

        var note = (req.Note ?? "").Trim();
        if (note.Length > 500) return Error(400, "A note may be at most 500 characters.");
        if (action.RequiresNote && note.Length == 0) return Error(400, "This action needs a short note.");

        var participants = new List<string> { userId };
        var participantNames = new List<string> { name };
        var invited = (req.ParticipantUserIds ?? []).Where(u => !string.IsNullOrWhiteSpace(u) && u != userId).Distinct().ToList();
        foreach (var friendId in invited)
        {
            if (!await access.AreFriendsAsync(userId, friendId)) return Error(403, "You can only share a moment with friends.");
            var friendMirror = await db.FindMirrorAsync(friendId);
            var present = friendMirror?.PresencePlaceId == place.Id;
            if (!present) return Error(409, "That friend is not in this place right now.");
            participants.Add(friendId);
            participantNames.Add((await users.GetByIdAsync(friendId))?.DisplayName ?? "Friend");
        }

        if (participants.Count < action.MinPlayers) return Error(400, "This action needs at least one more person.");
        if (participants.Count > action.MaxPlayers) return Error(400, "Too many people for this action.");
        if (action.RequiresPartner && participants.Count < 2) return Error(400, "This action needs a partner.");

        var lifeEvent = new LifeEvent
        {
            PlaceId = place.Id,
            ActorUserId = userId,
            ActorName = name,
            ActionKey = action.Key,
            Note = note,
            ParticipantUserIds = participants,
            ParticipantNames = participantNames,
            StartedAt = DateTime.UtcNow,
        };
        await db.InsertEventAsync(lifeEvent);

        // Playing is also a sign of being here: refresh presence so it never expires mid-session.
        var mirror = await WorldOfAsync(userId, name);
        mirror.PresencePlaceId = place.Id;
        mirror.PresenceTouchedAt = DateTime.UtcNow;
        mirror.PresenceSince ??= DateTime.UtcNow;
        await db.TryUpdateMirrorAsync(mirror);

        var reflection = await RefreshPlaceStatsAsync(place);
        foreach (var participantId in participants)
        {
            if (participantId == userId) continue;
            await ws.ToUserAsync(participantId, "sharedMoment", new
            {
                placeId = place.Id, placeName = place.Name, actionKey = action.Key,
                actorName = name, eventId = lifeEvent.Id, note,
            });
        }
        await ws.ToPlaceAsync(place.Id, "action", new
        {
            eventId = lifeEvent.Id, placeId = place.Id, actionKey = action.Key,
            actorUserId = userId, actorName = name, participantNames, note,
            reflection = reflection.Line,
        });

        return Results.Ok(new { eventId = lifeEvent.Id, reflection = reflection.Line, placeReflection = reflection.Text });
    }

    private async Task<(MirrorReflection.Line Line, string Text)> RefreshPlaceStatsAsync(Place place)
    {
        var events = await db.PlaceEventsAsync(place.Id, 500);
        var visitors = await db.CountVisitorsAsync(place.Id);
        var topFriend = events
            .Where(e => e.ActorUserId != place.OwnerUserId && e.ParticipantUserIds.Contains(place.OwnerUserId))
            .GroupBy(e => e.ActorUserId)
            .OrderByDescending(g => g.Count())
            .FirstOrDefault();
        var topFriendName = topFriend == null
            ? null
            : events.First(e => e.ActorUserId == topFriend.Key).ActorName;
        var topAction = events
            .Where(e => e.ActorUserId == place.OwnerUserId)
            .GroupBy(e => e.ActionKey)
            .OrderByDescending(g => g.Count())
            .FirstOrDefault()?.Key;

        var stats = new PlaceStats(
            EventCount: events.Count(e => e.ActorUserId == place.OwnerUserId),
            VisitorCount: visitors,
            DaysSinceFirstEvent: events.Count == 0 ? 0 : (int)(DateTime.UtcNow - events.Min(e => e.StartedAt)).TotalDays,
            TopFriendName: topFriendName,
            TopFriendCount: topFriend?.Count() ?? 0,
            TopActionKey: topAction);

        place.EventCount = stats.EventCount;
        place.VisitorCount = stats.VisitorCount;
        place.LastEventAt = DateTime.UtcNow;
        place.Reflection = MirrorReflection.Render(stats);
        await db.TryUpdatePlaceAsync(place);
        return (MirrorReflection.Build(stats), place.Reflection);
    }

    // ------------------------------------------------------------------- timeline
    public async Task<IResult> TimelineAsync(HttpContext ctx, Guid? placeId, string? month, int? offset)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");

        var myPlaces = await db.PlacesOfAsync(userId);
        var mine = new Dictionary<Guid, Place>();
        foreach (var p in myPlaces) mine[p.Id] = p;

        // A friend's places contribute events I took part in there.
        var friendIds = await FriendIdsAsync(userId);
        foreach (var f in friendIds)
            foreach (var p in await db.PlacesOfAsync(f))
                mine.TryAdd(p.Id, p);

        var ids = placeId is { } one ? [one] : mine.Keys.ToList();
        var events = await db.ActorEventsInPlacesAsync(userId, ids, 1000);
        var filtered = events
            .Where(e => placeId == null || e.PlaceId == placeId)
            .Where(e => string.IsNullOrWhiteSpace(month) || e.StartedAt.ToString("yyyy-MM") == month)
            .OrderByDescending(e => e.StartedAt)
            .Skip(Math.Max(0, offset ?? 0))
            .Take(30)
            .ToList();

        var items = filtered.Select(e => new TimelineItemDto(
            e.Id, e.PlaceId, mine.TryGetValue(e.PlaceId, out var p) ? p.Name : "A place",
            mine.TryGetValue(e.PlaceId, out var p2) ? p2.Category : "other",
            e.ActionKey, string.IsNullOrWhiteSpace(e.Note) ? null : e.Note, e.StartedAt,
            e.ParticipantNames.Where(n => n != e.ActorName).ToList(),
            mine.TryGetValue(e.PlaceId, out var p3) ? p3.Reflection : null)).ToList();

        var next = events.Count > (offset ?? 0) + items.Count ? ((offset ?? 0) + items.Count).ToString() : null;
        return Results.Ok(new TimelineDto(items, next));
    }

    // -------------------------------------------------------------------- friends
    public async Task<IResult> FriendsAsync(HttpContext ctx)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        var mirror = await WorldOfAsync(userId, name);
        await ExpireStalePresenceAsync(mirror);

        var friendIds = await FriendIdsAsync(userId);
        if (friendIds.Count == 0) return Results.Ok(Array.Empty<FriendDto>());

        var buddyMirrors = await BuddyMirrorsAsync(friendIds, mirror);
        var friendUsers = (await users.GetByIdsAsync(friendIds)).ToDictionary(u => u.Id);
        var places = await PlacesForMarkersAsync(friendIds);

        var result = new List<FriendDto>();
        foreach (var friendUserId in friendIds)
        {
            friendUsers.TryGetValue(friendUserId, out var user);
            var buddy = buddyMirrors.GetValueOrDefault(friendUserId);

            // The marker points at the place the friend is standing in, else their last manual check-in.
            Place? marker = null;
            DateTime? since = null;
            if (buddy is { ShowMeToFriends: true })
            {
                if (buddy.PresencePlaceId is { } presenceId
                    && places.TryGetValue(presenceId, out var here) && here.OwnerUserId == friendUserId)
                {
                    marker = here;
                    since = buddy.PresenceSince;
                }
                else if (buddy.LastCheckInPlaceId is { } lastId
                         && places.TryGetValue(lastId, out var last) && last.OwnerUserId == friendUserId)
                {
                    marker = last;
                    since = buddy.LastCheckInAt;
                }
            }

            result.Add(new FriendDto(
                friendUserId,
                user?.DisplayName ?? "Friend",
                user?.AvatarUrl ?? "",
                ChatHub.IsUserOnline(friendUserId),
                marker?.Id, marker?.Name, marker?.Category, since,
                buddy != null));
        }
        return Results.Ok(result.OrderByDescending(f => f.AtPlaceId != null).ThenBy(f => f.Name));
    }

    public async Task<IResult> FriendMapAsync(HttpContext ctx, string friendUserId)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!await access.AreFriendsAsync(userId, friendUserId)) return Error(403, "That person has not shared their mirror with you.");

        var buddy = await db.FindMirrorAsync(friendUserId);
        if (buddy is null || !buddy.Onboarded) return Results.Ok(new FriendMapDto(friendUserId, "", []));

        var friendUser = await users.GetByIdAsync(friendUserId);
        var places = await db.PlacesOfAsync(friendUserId);
        var summaries = new List<PlaceSummaryDto>();
        foreach (var p in places)
        {
            if (p.Visibility == PlaceVisibilities.Private) continue;
            summaries.Add(await SummarizeAsync(p, userId, buddy, isMine: false));
        }
        return Results.Ok(new FriendMapDto(friendUserId, friendUser?.DisplayName ?? "Friend", summaries));
    }

    /// <summary>A nudge to a friend who is elsewhere; delivered to KanKan's notification store.</summary>
    public async Task<IResult> PingAsync(HttpContext ctx, Guid id, PingReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (string.IsNullOrWhiteSpace(req.FriendUserId) || !await access.AreFriendsAsync(userId, req.FriendUserId))
            return Error(403, "You can only invite friends.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place)) return Error(404, "That place is not available to you.");

        var trimmed = (req.Message ?? "").Trim();
        if (trimmed.Length > 200) return Error(400, "An invitation may be at most 200 characters.");
        var body = trimmed.Length == 0 ? $"I'm at {place.Name} â€” come by?" : trimmed;
        await ws.ToUserAsync(req.FriendUserId, "invite", new { placeId = place.Id, placeName = place.Name, fromName = name, body });
        logger.LogInformation("Mirror invite {PlaceId} {From} -> {To}", place.Id, userId, req.FriendUserId);
        return Results.NoContent();
    }

    // -------------------------------------------------------------------- settings
    public async Task<IResult> SettingsAsync(HttpContext ctx)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        var mirror = await WorldOfAsync(userId, name);
        return Results.Ok(new { showMeToFriends = mirror.ShowMeToFriends });
    }

    public async Task<IResult> UpdateSettingsAsync(HttpContext ctx, SettingsReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        var mirror = await WorldOfAsync(userId, name);
        mirror.ShowMeToFriends = req.ShowMeToFriends;
        await db.TryUpdateMirrorAsync(mirror);
        await ws.ToUserAsync(userId, "settings", new { showMeToFriends = mirror.ShowMeToFriends });
        return Results.NoContent();
    }

    // ----------------------------------------------------------------------- room
    public async Task<IResult> RoomAsync(HttpContext ctx, Guid id, string? with, int? limit)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (string.IsNullOrWhiteSpace(with)) return Results.Ok(Array.Empty<RoomLineDto>());
        if (!await access.AreFriendsAsync(userId, with)) return Error(403, "Room chat is only with friends.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place)) return Error(404, "That place is not available to you.");

        var lines = await db.RoomPairAsync(id, userId, with, Math.Clamp(limit ?? 50, 1, 200));
        var names = await NamesAsync((await FriendIdsAsync(userId)).Append(userId).Append(with));
        names[userId] = name;

        return Results.Ok(lines
            .OrderBy(m => m.CreatedAt)
            .Select(m => new RoomLineDto(m.Id, m.SenderUserId, names.GetValueOrDefault(m.SenderUserId, "Friend"),
                m.Body, m.CreatedAt, m.SenderUserId == userId, m.ChatId, m.MessageId))
            .ToList());
    }

    public async Task<IResult> SendRoomAsync(HttpContext ctx, Guid id, RoomChatReq req)
    {
        var (userId, name) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        if (!limiter.Allow($"chat:{userId}", 60, TimeSpan.FromMinutes(1))) return Error(429, "Slow down a little.");

        var body = (req.Body ?? "").Trim();
        if (body.Length == 0) return Error(400, "Write something first.");
        if (body.Length > 1000) return Error(400, "A message may be at most 1000 characters.");
        var with = req.WithUserId?.Trim();
        if (string.IsNullOrEmpty(with)) return Error(400, "Choose who you are talking to.");
        if (!await access.AreFriendsAsync(userId, with)) return Error(403, "Room chat is only with friends.");

        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place)) return Error(404, "That place is not available to you.");

        // Co-presence: both people must stand in this place to talk in it.
        var mine = await db.FindMirrorAsync(userId);
        var theirs = await db.FindMirrorAsync(with);
        if (mine?.PresencePlaceId != id || theirs?.PresencePlaceId != id)
            return Error(409, "You can only talk here while you are both in this place.");

        PlaceChatBridge.Posted posted;
        try { posted = await chat.SendAsync(id, userId, with, body, ctx.RequestAborted); }
        catch (Exception e)
        {
            logger.LogWarning(e, "Mirror room chat failed for {PlaceId}", id);
            return Error(502, "The message could not be sent.");
        }

        var recorded = await RecordRoomMessageAsync(id, userId, with, body, posted);
        await NudgePresenceAsync(mine);
        await NudgePresenceAsync(theirs);

        var line = new RoomLineDto(recorded.Id, userId, name, body, recorded.CreatedAt, true, posted.ChatId, posted.MessageId);
        await ws.ToPlaceAsync(id, "roomMessage", line);

        return Results.Ok(new { messageId = posted.MessageId, chatId = posted.ChatId, lineId = recorded.Id });
    }

    /// <summary>
    /// Records the room line. The KanKan message is already safely stored; if this insert fails the
    /// worst case is a line missing from the room, so the unique MessageId index is retried once.
    /// </summary>
    private async Task<PlaceMessage> RecordRoomMessageAsync(Guid placeId, string senderId, string recipientId, string body, PlaceChatBridge.Posted posted)
    {
        var row = new PlaceMessage
        {
            PlaceId = placeId,
            SenderUserId = senderId,
            RecipientUserId = recipientId,
            Body = body,
            ChatId = posted.ChatId,
            MessageId = posted.MessageId,
        };
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                await db.InsertMessageAsync(row);
                return row;
            }
            catch (Exception e) when (attempt == 0)
            {
                logger.LogWarning(e, "Room line insert failed once for message {MessageId}; retrying", posted.MessageId);
                row = new PlaceMessage
                {
                    PlaceId = placeId, SenderUserId = senderId, RecipientUserId = recipientId,
                    Body = body, ChatId = posted.ChatId, MessageId = posted.MessageId,
                };
            }
        }
    }

    // -------------------------------------------------------------------- helpers
    /// <summary>
    /// Presence expires lazily: nobody walks around leaving stale rooms on a friend's map, so a room
    /// counts as abandoned once nothing has happened in it for <see cref="PresenceTtl"/>.
    /// </summary>
    private async Task ExpireStalePresenceAsync(MirrorWorld mirror)
    {
        if (mirror.PresencePlaceId is not { } placeId) return;
        var touched = mirror.PresenceTouchedAt ?? mirror.PresenceSince;
        if (touched is { } t && DateTime.UtcNow - t < PresenceTtl) return;

        mirror.PresencePlaceId = null;
        mirror.PresenceSince = null;
        mirror.PresenceTouchedAt = null;
        await db.TryUpdateMirrorAsync(mirror);
        await BroadcastPresenceAsync(placeId, mirror.UserId, mirror.DisplayName, null);
    }

    private async Task NudgePresenceAsync(MirrorWorld? mirror)
    {
        if (mirror == null || mirror.PresencePlaceId == null) return;
        mirror.PresenceTouchedAt = DateTime.UtcNow;
        await db.TryUpdateMirrorAsync(mirror);
    }

    private async Task BroadcastPresenceAsync(Guid placeId, string userId, string userName, MirrorWorld? mirror)
    {
        var place = await db.FindPlaceAsync(placeId);
        if (place == null) return;

        var arriving = mirror != null;
        var payload = new { userId, userName, placeId, placeName = place.Name, since = mirror?.PresenceSince };

        // Anyone standing in this room sees it change (a friend may be visiting my place).
        await ws.ToPlaceAsync(placeId, arriving ? "presence" : "leave", payload);

        // The people who should see my marker move: they all can see the place and are my friends.
        foreach (var friendId in await FriendIdsAsync(userId))
        {
            if (!await access.CanEnterAsync(friendId, place)) continue;
            await ws.ToUserAsync(friendId, arriving ? "friendPresence" : "friendLeave",
                new { userId, userName, placeId, placeName = place.Name });
        }
    }

    private async Task<PlaceSummaryDto> SummarizeAsync(Place place, string viewerId, MirrorWorld ownerMirror, bool isMine)
    {
        var owner = isMine ? null : await users.GetByIdAsync(place.OwnerUserId);
        var line = MirrorReflection.Build(new PlaceStats(place.EventCount, place.VisitorCount, 0, null, 0, null));
        var here = ownerMirror.PresencePlaceId == place.Id;
        return new PlaceSummaryDto(
            place.Id, place.Name, place.Category, place.Look, place.Lat, place.Lng, place.Address,
            place.Visibility, place.IsHomeBuilding, place.OrbitOrder, isMine,
            owner?.DisplayName ?? "(you)", place.OwnerUserId,
            place.EventCount, place.VisitorCount, place.Reflection, line,
            here, here ? ownerMirror.PresenceSince : null);
    }

    private static MemoryItemDto ToMemory(LifeEvent e, string viewerId) => new(
        "event", e.Id.ToString(), e.StartedAt, e.ActorUserId, e.ActorName ?? "Someone",
        e.ActionKey, string.IsNullOrWhiteSpace(e.Note) ? null : e.Note,
        e.ParticipantNames.Where(n => n != e.ActorName).ToList(), null,
        e.ParticipantUserIds.Contains(viewerId) && e.ActorUserId != viewerId);

    private string? ValidatePlace(string? name, string? category, double lat, double lng, string? address,
        out string? cleanName, out string cleanCategory, out string cleanAddress)
    {
        cleanName = null;
        cleanCategory = PlaceVisibilities.Normalize(null);
        cleanAddress = "";

        var trimmed = (name ?? "").Trim();
        if (trimmed.Length == 0) return "Give this place a name.";
        if (trimmed.Length > 40) return "A name may be at most 40 characters.";
        if (!PlaceLooks.IsCategory(category)) return "Choose a category for this place.";
        if (!double.IsFinite(lat) || !double.IsFinite(lng)) return "Pick a point on the map.";
        if (Math.Abs(lat) > 90 || Math.Abs(lng) > 180) return "Those coordinates are off the map.";

        var addr = (address ?? "").Trim();
        if (addr.Length > 200) return "An address may be at most 200 characters.";

        cleanName = trimmed;
        cleanCategory = category!;
        cleanAddress = addr;
        return null;
    }

    /// <summary>Accepted contacts, using the contact rows of the caller only (KanKan stores both directions).</summary>
    public async Task<List<string>> FriendIdsAsync(string userId)
    {
        var rows = await contacts.GetContactsByStatusAsync(userId, "accepted");
        return rows.Select(c => c.ContactId).Distinct().ToList();
    }

    private async Task<Dictionary<string, MirrorWorld>> FriendMirrorsAsync(IEnumerable<string> friendIds)
    {
        var result = new Dictionary<string, MirrorWorld>();
        foreach (var id in friendIds)
        {
            var mirror = await db.FindMirrorAsync(id);
            if (mirror != null) result[id] = mirror;
        }
        return result;
    }

    /// <summary>Friends' mirrors, and none at all when the caller has switched presence off.</summary>
    private async Task<Dictionary<string, MirrorWorld>> BuddyMirrorsAsync(IEnumerable<string> friendIds, MirrorWorld myMirror) =>
        myMirror.ShowMeToFriends ? await FriendMirrorsAsync(friendIds) : new Dictionary<string, MirrorWorld>();

    private async Task<Dictionary<Guid, Place>> PlacesForMarkersAsync(IEnumerable<string> friendIds)
    {
        var result = new Dictionary<Guid, Place>();
        foreach (var id in friendIds)
            foreach (var p in await db.PlacesOfAsync(id))
                result[p.Id] = p;
        return result;
    }

    /// <summary>Friends' places visible in a viewport, one cell-expanded read per friend.</summary>
    private async Task<List<Place>> VisibleFriendPlacesAsync(List<string> friendIds, double? minLat, double? maxLat, double? minLng, double? maxLng)
    {
        var cells = CellsFor(minLat, maxLat, minLng, maxLng);
        var places = new List<Place>();
        foreach (var friendId in friendIds)
        {
            var mine = await db.PlacesOfAsync(friendId);
            places.AddRange(mine.Where(p =>
                p.Visibility != PlaceVisibilities.Private
                && p.OwnerUserId == friendId
                && (cells.Count == 0 || cells.Contains(p.GeoCell) || InBounds(p, minLat, maxLat, minLng, maxLng))));
        }
        return places;
    }

    private static bool InBounds(Place p, double? minLat, double? maxLat, double? minLng, double? maxLng) =>
        (minLat == null || p.Lat >= minLat) && (maxLat == null || p.Lat <= maxLat)
        && (minLng == null || p.Lng >= minLng) && (maxLng == null || p.Lng <= maxLng);

    /// <summary>Coarse cells covering a small viewport; empty means "no viewport filter".</summary>
    private static HashSet<string> CellsFor(double? minLat, double? maxLat, double? minLng, double? maxLng)
    {
        var set = new HashSet<string>();
        if (minLat == null || maxLat == null || minLng == null || maxLng == null) return set;
        var spanLat = maxLat.Value - minLat.Value;
        var spanLng = maxLng.Value - minLng.Value;
        if (spanLat <= 0 || spanLng <= 0 || spanLat > 4 || spanLng > 4) return set; // too wide to enumerate

        for (var lat = Math.Floor(minLat.Value * 100) / 100; lat <= maxLat.Value; lat += 0.01)
            for (var lng = Math.Floor(minLng.Value * 100) / 100; lng <= maxLng.Value; lng += 0.01)
                set.Add(GeoCell.Of(Math.Round(lat, 2), Math.Round(lng, 2)));
        return set;
    }

    private async Task<Dictionary<string, string>> NamesAsync(IEnumerable<string> userIds)
    {
        var ids = userIds.Where(id => !string.IsNullOrWhiteSpace(id)).Distinct().ToList();
        var found = await users.GetByIdsAsync(ids);
        return found.ToDictionary(u => u.Id, u => u.DisplayName);
    }

    // ----------------------------------------------------------------------- map
    /// <summary>
    /// What the client needs to draw a real basemap: whether tiles are configured and at what URL,
    /// and the provider's zoom range. Tiles are proxied through this server so the provider URL and
    /// any key never reach the browser.
    /// </summary>
    public IResult MapInfo() => Results.Ok(new
    {
        tiles = tiles.IsConfigured
            ? new { enabled = true, url = "/api/mirror/tiles/{z}/{x}/{y}?scheme={scheme}", size = MapTileService.Size, provider = tiles.Provider }
            : new { enabled = false, url = (string?)null, size = MapTileService.Size, provider = tiles.Provider },
        minZoom = 1,
        maxZoom = 19,
        attribution = tiles.Provider == "amap" ? "© 高德地图 AutoNavi" : "© OpenStreetMap contributors",
        search = search.IsConfigured,
    });

    // ------------------------------------------------------------------- panoramas
    /// <summary>
    /// Which painted interior a place uses. The client owns the panorama assets and falls back to a
    /// procedural interior when none exists, so the server only names the category to draw.
    /// </summary>
    public async Task<IResult> PanoramaAsync(HttpContext ctx, Guid id)
    {
        var (userId, _) = await CallerAsync(ctx);
        if (userId == "") return Error(400, "Unknown player.");
        var place = await db.FindPlaceAsync(id);
        if (place == null || !await access.CanEnterAsync(userId, place))
            return Error(404, "That place is not available to you.");
        return Results.Ok(new { category = place.Category, look = place.Look, generated = true });
    }
}