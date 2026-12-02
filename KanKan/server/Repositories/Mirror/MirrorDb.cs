using KanKan.API.Models.Entities.Mirror;
using MongoDB.Driver;

namespace KanKan.API.Repositories.Mirror;

/// <summary>
/// Scoped unit of work for Mirror of Life. Unlike <c>HommDb</c> there is no game aggregate: each
/// collection is queried directly, and the three mutable documents (mirror, place) are replaced with
/// an optimistic <c>Version</c> check. Events, visits and messages are append-only.
/// </summary>
public sealed class MirrorDb
{
    private readonly IMongoCollection<MirrorWorld> _mirrors;
    private readonly IMongoCollection<Place> _places;
    private readonly IMongoCollection<LifeEvent> _events;
    private readonly IMongoCollection<Visit> _visits;
    private readonly IMongoCollection<PlaceMessage> _messages;

    public MirrorDb(IMongoClient client, IConfiguration configuration)
    {
        MirrorBson.Register();
        var database = client.GetDatabase(configuration["MongoDB:DatabaseName"] ?? "KanKanDB");
        _mirrors = database.GetCollection<MirrorWorld>(MirrorCollections.Name(configuration, MirrorCollections.Mirrors));
        _places = database.GetCollection<Place>(MirrorCollections.Name(configuration, MirrorCollections.Places));
        _events = database.GetCollection<LifeEvent>(MirrorCollections.Name(configuration, MirrorCollections.Events));
        _visits = database.GetCollection<Visit>(MirrorCollections.Name(configuration, MirrorCollections.Visits));
        _messages = database.GetCollection<PlaceMessage>(MirrorCollections.Name(configuration, MirrorCollections.Messages));
    }

    public IMongoCollection<MirrorWorld> Mirrors => _mirrors;
    public IMongoCollection<Place> Places => _places;
    public IMongoCollection<LifeEvent> Events => _events;
    public IMongoCollection<Visit> Visits => _visits;
    public IMongoCollection<PlaceMessage> Messages => _messages;

    // ------------------------------------------------------------------ mirror
    /// <summary>The caller's mirror, created on first use so callers never handle "no mirror yet".</summary>
    public async Task<MirrorWorld> EnsureMirrorAsync(string userId, string displayName, CancellationToken ct = default)
    {
        var existing = await _mirrors.Find(m => m.UserId == userId).FirstOrDefaultAsync(ct);
        if (existing != null) return existing;

        var created = new MirrorWorld { UserId = userId, DisplayName = displayName, Version = 1 };
        try
        {
            await _mirrors.InsertOneAsync(created, cancellationToken: ct);
            return created;
        }
        catch (MongoWriteException e) when (e.WriteError?.Category == ServerErrorCategory.DuplicateKey)
        {
            // a concurrent request created it first
            return await _mirrors.Find(m => m.UserId == userId).FirstAsync(ct);
        }
    }

    public Task<MirrorWorld?> FindMirrorAsync(string userId, CancellationToken ct = default) =>
        _mirrors.Find(m => m.UserId == userId).FirstOrDefaultAsync(ct)!;

    /// <summary>Version-checked replace. False means someone else wrote the mirror first; reload and retry.</summary>
    public async Task<bool> TryUpdateMirrorAsync(MirrorWorld mirror, CancellationToken ct = default)
    {
        var version = mirror.Version;
        mirror.Version = version + 1;
        mirror.UpdatedAt = DateTime.UtcNow;
        var result = await _mirrors.ReplaceOneAsync(
            m => m.Id == mirror.Id && m.Version == version, mirror, cancellationToken: ct);
        if (result.MatchedCount == 0)
        {
            mirror.Version = version;
            return false;
        }
        return true;
    }

    // ------------------------------------------------------------------- place
    public Task<Place?> FindPlaceAsync(Guid id, CancellationToken ct = default) =>
        _places.Find(p => p.Id == id && !p.IsDeleted).FirstOrDefaultAsync(ct)!;

    public Task<List<Place>> PlacesOfAsync(string ownerUserId, CancellationToken ct = default) =>
        _places.Find(p => p.OwnerUserId == ownerUserId && !p.IsDeleted).ToListAsync(ct);

    public Task<List<Place>> PlacesInCellAsync(IEnumerable<string> cells, CancellationToken ct = default)
    {
        var list = cells.ToList();
        return _places.Find(p => !p.IsDeleted && list.Contains(p.GeoCell)).ToListAsync(ct);
    }

    public async Task InsertPlaceAsync(Place place, CancellationToken ct = default)
    {
        place.Version = 1;
        await _places.InsertOneAsync(place, cancellationToken: ct);
    }

    public async Task<bool> TryUpdatePlaceAsync(Place place, CancellationToken ct = default)
    {
        var version = place.Version;
        place.Version = version + 1;
        place.UpdatedAt = DateTime.UtcNow;
        var result = await _places.ReplaceOneAsync(
            p => p.Id == place.Id && p.Version == version && !p.IsDeleted, place, cancellationToken: ct);
        if (result.MatchedCount == 0)
        {
            place.Version = version;
            return false;
        }
        return true;
    }

    /// <summary>Soft delete: memory and chat rows stay for the retention window.</summary>
    public async Task<bool> SoftDeletePlaceAsync(Guid id, string ownerUserId, CancellationToken ct = default)
    {
        var result = await _places.UpdateOneAsync(
            p => p.Id == id && p.OwnerUserId == ownerUserId && !p.IsDeleted,
            Builders<Place>.Update
                .Set(p => p.IsDeleted, true)
                .Set(p => p.DeletedAt, DateTime.UtcNow)
                .Inc(p => p.Version, 1),
            cancellationToken: ct);
        return result.ModifiedCount > 0;
    }

    // ------------------------------------------------------------------ events
    public Task InsertEventAsync(LifeEvent lifeEvent, CancellationToken ct = default) =>
        _events.InsertOneAsync(lifeEvent, cancellationToken: ct);

    public Task<List<LifeEvent>> PlaceEventsAsync(Guid placeId, int limit, CancellationToken ct = default) =>
        _events.Find(e => e.PlaceId == placeId)
            .SortByDescending(e => e.StartedAt)
            .Limit(limit)
            .ToListAsync(ct);

    public Task<List<LifeEvent>> ActorEventsAsync(string userId, int limit, CancellationToken ct = default) =>
        _events.Find(e => e.ActorUserId == userId)
            .SortByDescending(e => e.StartedAt)
            .Limit(limit)
            .ToListAsync(ct);

    public Task<List<LifeEvent>> ActorEventsInPlacesAsync(string userId, IEnumerable<Guid> placeIds, int limit, CancellationToken ct = default)
    {
        var ids = placeIds.ToList();
        return _events.Find(e => e.ActorUserId == userId && ids.Contains(e.PlaceId))
            .SortByDescending(e => e.StartedAt)
            .Limit(limit)
            .ToListAsync(ct);
    }

    public Task<long> CountEventsAsync(Guid placeId, CancellationToken ct = default) =>
        _events.CountDocumentsAsync(e => e.PlaceId == placeId, cancellationToken: ct);

    // ------------------------------------------------------------------ visits
    /// <summary>One row per (place, visitor, UTC day); repeated visits bump the count.</summary>
    public Task<Visit> UpsertVisitAsync(Guid placeId, string visitorUserId, string visitorName, CancellationToken ct = default)
    {
        var day = DateTime.UtcNow.ToString("yyyy-MM-dd");
        var update = Builders<Visit>.Update
            .Inc(v => v.Count, 1)
            .Set(v => v.LastAt, DateTime.UtcNow)
            .Set(v => v.VisitorName, visitorName)
            .SetOnInsert(v => v.PlaceId, placeId)
            .SetOnInsert(v => v.VisitorUserId, visitorUserId)
            .SetOnInsert(v => v.Day, day);
        var options = new FindOneAndUpdateOptions<Visit>
        {
            IsUpsert = true,
            ReturnDocument = ReturnDocument.After,
        };
        return _visits.FindOneAndUpdateAsync(v => v.PlaceId == placeId && v.VisitorUserId == visitorUserId && v.Day == day, update, options, ct)!;
    }

    public Task<List<Visit>> VisitorsAsync(Guid placeId, int limit, CancellationToken ct = default) =>
        _visits.Find(v => v.PlaceId == placeId)
            .SortByDescending(v => v.LastAt)
            .Limit(limit)
            .ToListAsync(ct);

    public async Task<int> CountVisitorsAsync(Guid placeId, CancellationToken ct = default)
    {
        var visitors = await _visits.DistinctAsync(
            v => v.VisitorUserId, Builders<Visit>.Filter.Eq(v => v.PlaceId, placeId), cancellationToken: ct);
        return (await visitors.ToListAsync(ct)).Count;
    }

    // ---------------------------------------------------------------- messages
    public Task InsertMessageAsync(PlaceMessage message, CancellationToken ct = default) =>
        _messages.InsertOneAsync(message, cancellationToken: ct);

    /// <summary>The conversation two people held *inside* one place, newest first.</summary>
    public Task<List<PlaceMessage>> RoomPairAsync(Guid placeId, string a, string b, int limit, CancellationToken ct = default) =>
        _messages.Find(m => m.PlaceId == placeId
                            && ((m.SenderUserId == a && m.RecipientUserId == b) || (m.SenderUserId == b && m.RecipientUserId == a)))
            .SortByDescending(m => m.CreatedAt)
            .Limit(limit)
            .ToListAsync(ct);

    public Task<List<PlaceMessage>> RoomRecentAsync(Guid placeId, int limit, CancellationToken ct = default) =>
        _messages.Find(m => m.PlaceId == placeId)
            .SortByDescending(m => m.CreatedAt)
            .Limit(limit)
            .ToListAsync(ct);
}