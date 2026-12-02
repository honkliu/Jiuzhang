using KanKan.API.Models.Entities.Mirror;
using MongoDB.Bson;
using MongoDB.Driver;

namespace KanKan.API.Repositories.Mirror;

/// <summary>Indexes for the Mirror collections; called from <c>MongoDbInitializer</c>.</summary>
public static class MirrorIndexes
{
    public static async Task CreateAsync(IMongoDatabase database, IConfiguration configuration, CancellationToken ct = default)
    {
        MirrorBson.Register();

        var mirrors = database.GetCollection<BsonDocument>(MirrorCollections.Name(configuration, MirrorCollections.Mirrors));
        await mirrors.Indexes.CreateManyAsync(
        [
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys.Ascending("UserId"),
                new CreateIndexOptions { Unique = true }),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys.Ascending("PresencePlaceId")),
        ], ct);

        var places = database.GetCollection<BsonDocument>(MirrorCollections.Name(configuration, MirrorCollections.Places));
        await places.Indexes.CreateManyAsync(
        [
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys.Ascending("OwnerUserId")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("OwnerUserId").Ascending("Category")),
            // viewport queries: candidates for one coarse cell that are not deleted
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("GeoCell").Ascending("IsDeleted")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("Visibility").Descending("UpdatedAt")),
        ], ct);

        var events = database.GetCollection<BsonDocument>(MirrorCollections.Name(configuration, MirrorCollections.Events));
        await events.Indexes.CreateManyAsync(
        [
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("PlaceId").Descending("StartedAt")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("ActorUserId").Descending("StartedAt")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("ParticipantUserIds").Descending("StartedAt")),
        ], ct);

        var visits = database.GetCollection<BsonDocument>(MirrorCollections.Name(configuration, MirrorCollections.Visits));
        await visits.Indexes.CreateManyAsync(
        [
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                    .Ascending("PlaceId").Ascending("VisitorUserId").Ascending("Day"),
                new CreateIndexOptions { Unique = true }),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("PlaceId").Descending("LastAt")),
        ], ct);

        var messages = database.GetCollection<BsonDocument>(MirrorCollections.Name(configuration, MirrorCollections.Messages));
        await messages.Indexes.CreateManyAsync(
        [
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("PlaceId").Descending("CreatedAt")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys
                .Ascending("SenderUserId").Ascending("RecipientUserId").Descending("CreatedAt")),
            new CreateIndexModel<BsonDocument>(Builders<BsonDocument>.IndexKeys.Ascending("MessageId"),
                new CreateIndexOptions { Unique = true, Sparse = true }),
        ], ct);
    }
}