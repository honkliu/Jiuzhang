using System.ComponentModel.DataAnnotations;
using KanKan.API.Domain.Mirror;

namespace KanKan.API.Models.Entities.Mirror;

/// <summary>
/// A player's mirror world: one document per KanKan user. Holds the map focal point, the home
/// building, the master presence switch and the player's current presence (one active place).
/// </summary>
public class MirrorWorld
{
    public Guid Id { get; set; } = Guid.NewGuid();
    /// <summary>KanKan user id of the mirror's owner.</summary>
    [MaxLength(64)] public string UserId { get; set; } = "";
    [MaxLength(40)] public string DisplayName { get; set; } = "";

    public Guid? HomeBuildingPlaceId { get; set; }
    public double CenterLat { get; set; }
    public double CenterLng { get; set; }

    /// <summary>Master switch: when false the player never appears on a friend's map.</summary>
    public bool ShowMeToFriends { get; set; } = true;
    public bool Onboarded { get; set; }

    // ---- presence (one active place per player) --------------------------------
    public Guid? PresencePlaceId { get; set; }
    public DateTime? PresenceSince { get; set; }
    /// <summary>Last sign of activity in the room; presence expires when this is stale.</summary>
    public DateTime? PresenceTouchedAt { get; set; }
    /// <summary>Survives leave/expiry; what a friend's map marker points at.</summary>
    public Guid? LastCheckInPlaceId { get; set; }
    public DateTime? LastCheckInAt { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    /// <summary>Optimistic concurrency token, incremented on every save.</summary>
    public long Version { get; set; }
}

/// <summary>A real-world anchor point rendered as a building in the mirror world.</summary>
public class Place
{
    public Guid Id { get; set; } = Guid.NewGuid();
    [MaxLength(64)] public string OwnerUserId { get; set; } = "";
    [MaxLength(40)] public string Name { get; set; } = "";
    /// <summary>office | home | cafe | restaurant | gym | park | street | shop | other</summary>
    [MaxLength(20)] public string Category { get; set; } = "other";
    /// <summary>Building look key, validated against <see cref="Domain.Mirror.PlaceLooks"/> for the category.</summary>
    [MaxLength(30)] public string Look { get; set; } = "house";

    public double Lat { get; set; }
    public double Lng { get; set; }
    /// <summary>Coarse geohash-like cell used for viewport queries.</summary>
    [MaxLength(24)] public string GeoCell { get; set; } = "";
    [MaxLength(200)] public string Address { get; set; } = "";

    /// <summary>public | friends | private</summary>
    [MaxLength(10)] public string Visibility { get; set; } = "friends";
    public bool IsHomeBuilding { get; set; }
    /// <summary>Position in the owner's orbit line; null = not pinned.</summary>
    public int? OrbitOrder { get; set; }
    [MaxLength(500)] public string Note { get; set; } = "";

    // ---- derived, maintained on every event -----------------------------------
    [MaxLength(240)] public string Reflection { get; set; } = "";
    public int EventCount { get; set; }
    public int VisitorCount { get; set; }
    public DateTime? LastEventAt { get; set; }

    public bool IsDeleted { get; set; }
    public DateTime? DeletedAt { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;
    public long Version { get; set; }
}

/// <summary>One played action at a place. Append-only: the place's memory is these rows.</summary>
public class LifeEvent
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid PlaceId { get; set; }
    [MaxLength(64)] public string ActorUserId { get; set; } = "";
    [MaxLength(300)] public string? ActorName { get; set; }
    [MaxLength(30)] public string ActionKey { get; set; } = "";
    [MaxLength(500)] public string Note { get; set; } = "";
    public List<string> ParticipantUserIds { get; set; } = new();
    public List<string> ParticipantNames { get; set; } = new();
    public DateTime StartedAt { get; set; } = DateTime.UtcNow;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

/// <summary>A friend's presence at a place on a day; one row per (place, visitor, day).</summary>
public class Visit
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid PlaceId { get; set; }
    [MaxLength(64)] public string VisitorUserId { get; set; } = "";
    [MaxLength(60)] public string VisitorName { get; set; } = "";
    /// <summary>UTC day, "yyyy-MM-dd".</summary>
    [MaxLength(10)] public string Day { get; set; } = "";
    public int Count { get; set; }
    public DateTime LastAt { get; set; } = DateTime.UtcNow;
}

/// <summary>A chat line spoken inside a room. Bridged to the KanKan direct chat between the two users.</summary>
public class PlaceMessage
{
    public Guid Id { get; set; } = Guid.NewGuid();
    public Guid PlaceId { get; set; }
    [MaxLength(64)] public string SenderUserId { get; set; } = "";
    [MaxLength(64)] public string RecipientUserId { get; set; } = "";
    [MaxLength(2000)] public string Body { get; set; } = "";
    /// <summary>Id of the KanKan chat the message was posted to.</summary>
    [MaxLength(64)] public string ChatId { get; set; } = "";
    /// <summary>Id of the message inside KanKan's own chat store.</summary>
    [MaxLength(64)] public string MessageId { get; set; } = "";
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}