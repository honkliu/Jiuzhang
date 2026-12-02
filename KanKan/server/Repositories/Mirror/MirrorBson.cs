using MongoDB.Bson;
using MongoDB.Bson.Serialization;
using MongoDB.Bson.Serialization.Conventions;
using MongoDB.Bson.Serialization.Serializers;
using KanKan.API.Models.Entities.Mirror;

namespace KanKan.API.Repositories.Mirror;

/// <summary>
/// BSON mapping for the Mirror entities, registered once at startup.
///
/// The Id is mapped explicitly rather than left to a convention: the driver treats a member named
/// Id as the document key and otherwise stores it as an ObjectId, which then fails to deserialize
/// back into a Guid. That surfaced as a 500 on every read that touched a Visit.
/// </summary>
public static class MirrorBson
{
    public const string EntityNamespace = "KanKan.API.Models.Entities.Mirror";
    private static int _registered;
    private static readonly object Gate = new();

    private static readonly GuidSerializer GuidString = new(BsonType.String);
    private static readonly NullableSerializer<Guid> NullableGuidString = new(GuidString);
    private static readonly DateTimeSerializer UtcDate = new(DateTimeKind.Utc);

    public static void Register()
    {
        if (Volatile.Read(ref _registered) == 1) return;
        lock (Gate)
        {
            if (_registered == 1) return;

            var pack = new ConventionPack
            {
                new IgnoreExtraElementsConvention(true),
                new EnumRepresentationConvention(BsonType.String),
            };
            ConventionRegistry.Register("MirrorEntities", pack, t => t.Namespace == EntityNamespace);

            MapDocument<MirrorWorld>(cm =>
            {
                Id(cm, m => m.Id);
                cm.MapMember(m => m.HomeBuildingPlaceId).SetSerializer(NullableGuidString);
                cm.MapMember(m => m.PresencePlaceId).SetSerializer(NullableGuidString);
                cm.MapMember(m => m.LastCheckInPlaceId).SetSerializer(NullableGuidString);
            });

            MapDocument<Place>(cm =>
            {
                Id(cm, p => p.Id);
                cm.MapMember(p => p.DeletedAt).SetSerializer(new NullableSerializer<DateTime>(UtcDate));
                cm.MapMember(p => p.LastEventAt).SetSerializer(new NullableSerializer<DateTime>(UtcDate));
                cm.MapMember(p => p.OrbitOrder);
            });

            MapDocument<LifeEvent>(cm =>
            {
                Id(cm, e => e.Id);
                cm.MapMember(e => e.PlaceId).SetSerializer(GuidString);
            });

            MapDocument<Visit>(cm =>
            {
                Id(cm, v => v.Id);
                cm.MapMember(v => v.PlaceId).SetSerializer(GuidString);
            });

            MapDocument<PlaceMessage>(cm =>
            {
                Id(cm, m => m.Id);
                cm.MapMember(m => m.PlaceId).SetSerializer(GuidString);
            });

            Volatile.Write(ref _registered, 1);
        }
    }

    /// <summary>Maps the document key and stores nullable DateTimes as UTC so round-trips keep Kind.</summary>
    private static void Id<T>(BsonClassMap<T> cm, System.Linq.Expressions.Expression<Func<T, Guid>> member)
    {
        cm.MapIdMember(member).SetSerializer(new GuidFromAny());
    }

    /// <summary>
    /// Reads a Guid from a string (what this app writes) or from an ObjectId (what the driver wrote
    /// before the key was mapped explicitly). Documents created by the earlier mapping stay readable.
    /// </summary>
    private sealed class GuidFromAny : SerializerBase<Guid>
    {
        private static readonly GuidSerializer AsString = new(BsonType.String);

        public override Guid Deserialize(BsonDeserializationContext context, BsonDeserializationArgs args)
        {
            var type = context.Reader.GetCurrentBsonType();
            return type switch
            {
                BsonType.String => AsString.Deserialize(context, args),
                // Older writes stored the key as an ObjectId (12 bytes); pad to the 16 bytes a Guid needs.
                BsonType.ObjectId => new Guid(context.Reader.ReadObjectId().ToByteArray().Concat(new byte[4]).ToArray()),
                _ => throw new FormatException($"Cannot read a document id from BsonType {type}."),
            };
        }

        public override void Serialize(BsonSerializationContext context, BsonSerializationArgs args, Guid value)
            => AsString.Serialize(context, args, value);
    }

    private static void MapDocument<T>(Action<BsonClassMap<T>> configure)
    {
        if (BsonClassMap.IsClassMapRegistered(typeof(T))) return;
        var map = new BsonClassMap<T>(cm =>
        {
            cm.AutoMap();
            cm.SetIgnoreExtraElements(true);
            configure(cm);
        });
        BsonClassMap.RegisterClassMap(map);
    }
}

public static class MirrorCollections
{
    public const string Mirrors = "MirrorMirrors";
    public const string Places = "MirrorPlaces";
    public const string Events = "MirrorEvents";
    public const string Visits = "MirrorVisits";
    public const string Messages = "MirrorMessages";

    public static string Name(IConfiguration configuration, string name) =>
        configuration[$"MongoDB:Collections:{name}"] ?? name;
}