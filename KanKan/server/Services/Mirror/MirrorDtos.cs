using KanKan.API.Domain.Mirror;

namespace KanKan.API.Services.Mirror;

// Request bodies. Nullable members are validated in the service, not by attribute routing.
public record OnboardReq(string? Name, string? Category, string? Look, double Lat, double Lng, string? Address, bool IsHome);
public record PlaceDraftReq(string? Name, string? Category, string? Look, double Lat, double Lng, string? Address, string? Visibility, string? Note);
public record PlaceEditReq(string? Name, string? Category, string? Look, double Lat, double Lng, string? Address, string? Visibility, string? Note, int? OrbitOrder, bool? IsHomeBuilding);
public record ActionReq(string? ActionKey, string? Note, List<string>? ParticipantUserIds);
public record RoomChatReq(string? WithUserId, string? Body);
public record SettingsReq(bool ShowMeToFriends);
public record PingReq(string? FriendUserId, string? Message);

// Responses.
public record MeDto(string UserId, string Name, string MirrorId, bool Onboarded, Guid? HomePlaceId, double CenterLat, double CenterLng, bool ShowMeToFriends, Guid? PresencePlaceId, string? PresencePlaceName);

public record PlaceSummaryDto(
    Guid Id, string Name, string Category, string Look, double Lat, double Lng, string Address,
    string Visibility, bool IsHomeBuilding, int? OrbitOrder, bool IsMine, string OwnerName, string? OwnerId,
    int EventCount, int VisitorCount, string Reflection, MirrorReflection.Line ReflectionLine,
    bool OwnerIsHere, DateTime? OwnerHereSince);

public record PlaceDetailDto(
    PlaceSummaryDto Place,
    string? Note,
    IReadOnlyList<WhoWasHereDto> WhoWasHere,
    IReadOnlyList<MemoryItemDto> Memory,
    IReadOnlyList<ActionDef> Actions);

public record WhoWasHereDto(string UserId, string Name, DateTime LastAt, int Count, bool IsFriend);
public record MemoryItemDto(string Kind, string Id, DateTime At, string ActorUserId, string ActorName,
    string? ActionKey, string? Note, IReadOnlyList<string> ParticipantNames, string? Body, bool MinePartner);

public record TimelineDto(IReadOnlyList<TimelineItemDto> Items, string? NextCursor);
public record TimelineItemDto(Guid EventId, Guid PlaceId, string PlaceName, string PlaceCategory, string ActionKey,
    string? Note, DateTime StartedAt, IReadOnlyList<string> ParticipantNames, string? ReflectionLine);

public record FriendDto(string UserId, string Name, string AvatarUrl, bool Online,
    Guid? AtPlaceId, string? AtPlaceName, string? AtPlaceCategory, DateTime? AtPlaceSince, bool HasMirror);

public record RoomLineDto(Guid Id, string SenderUserId, string SenderName, string Body, DateTime At, bool Mine, string ChatId, string MessageId);
public record FriendMapDto(string UserId, string Name, IReadOnlyList<PlaceSummaryDto> Places);
public record PresenceDto(Guid? PlaceId, string? PlaceName, DateTime? Since, string UserId, string UserName);