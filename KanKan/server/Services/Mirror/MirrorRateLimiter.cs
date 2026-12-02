using System.Collections.Concurrent;

namespace KanKan.API.Services.Mirror;

/// <summary>
/// In-memory sliding-window limiter for Mirror of Life: N calls per window per key.
/// Keys are per-user and per-operation ("act:{userId}", "chat:{userId}", "place:{userId}").
/// One process instance is assumed, as with the HoMM limiter.
/// </summary>
public sealed class MirrorRateLimiter
{
    private readonly ConcurrentDictionary<string, Queue<DateTime>> _hits = new();

    public bool Allow(string key, int limit, TimeSpan window)
    {
        var now = DateTime.UtcNow;
        var q = _hits.GetOrAdd(key, _ => new Queue<DateTime>());
        lock (q)
        {
            while (q.Count > 0 && now - q.Peek() > window) q.Dequeue();
            if (q.Count >= limit) return false;
            q.Enqueue(now);
            return true;
        }
    }
}