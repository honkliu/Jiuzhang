using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using KanKan.API.Options;
using Microsoft.Extensions.Options;

namespace KanKan.API.Services.RoomCall;

/// <param name="IsAgent">The member is KanKan's AI room agent rather than a person.</param>
/// <param name="ScreenOf">The member is a shared screen; this is the id of the person sharing it.</param>
public sealed record RoomPeer(string Id, string Name, bool IsCreator, bool IsAgent = false, string? ScreenOf = null);

public static class RoomJoinErrors
{
    public const string InvalidRoom = "invalid-room";
    public const string InvalidToken = "invalid-token";
    public const string WrongToken = "wrong-token";
    public const string Full = "full";
}

public sealed record RoomJoinOutcome(string? Error, string RoomId, RoomPeer? Self, IReadOnlyList<RoomPeer> Peers)
{
    public bool Ok => Error is null;

    /// <summary>The same person's earlier screen, which this one took the place of.</summary>
    public string? ReplacedId { get; init; }
}

/// <param name="RemovedIds">The member that left, followed by its shared screen if it had one.</param>
public sealed record RoomLeaveOutcome(string RoomId, IReadOnlyList<string> RemovedIds, IReadOnlyList<string> RemainingPeerIds);

/// <summary>
/// In-memory rooms for anonymous WebRTC calls. A room exists while it has members: the first
/// member creates it and fixes its token, and the room disappears when the last member leaves.
/// Members are identified by their SignalR connection id. A shared screen is a member of its own,
/// on its own connection: it does not count towards the limit and leaves together with its owner.
/// </summary>
public sealed partial class RoomRegistry
{
    public const int MaxNameLength = 40;
    public const string DefaultName = "Guest";

    private readonly object _lock = new();
    private readonly Dictionary<string, Room> _rooms = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _roomByMember = new(StringComparer.Ordinal);
    private readonly int _maxMembers;

    public RoomRegistry(IOptions<RoomCallOptions> options)
    {
        _maxMembers = Math.Max(2, options.Value.MaxMembers);
    }

    public int MaxMembers => _maxMembers;

    [GeneratedRegex("^[a-z0-9]{5,6}$")]
    private static partial Regex RoomIdPattern();

    [GeneratedRegex("^[a-z0-9]{0,4}$")]
    private static partial Regex TokenPattern();

    public static string? NormalizeRoomId(string? roomId)
    {
        var value = (roomId ?? string.Empty).Trim().ToLowerInvariant();
        return RoomIdPattern().IsMatch(value) ? value : null;
    }

    public static string? NormalizeToken(string? token)
    {
        var value = (token ?? string.Empty).Trim().ToLowerInvariant();
        return TokenPattern().IsMatch(value) ? value : null;
    }

    public static string NormalizeName(string? name)
    {
        var value = (name ?? string.Empty).Trim();
        if (value.Length == 0) return DefaultName;
        return value.Length <= MaxNameLength ? value : value[..MaxNameLength];
    }

    /// <summary>Adds a member. A member already in a room must leave it first.</summary>
    public RoomJoinOutcome Join(string memberId, string? roomId, string? token, string? name, bool isAgent = false)
    {
        var normalizedRoom = NormalizeRoomId(roomId);
        if (normalizedRoom is null)
            return new RoomJoinOutcome(RoomJoinErrors.InvalidRoom, roomId ?? string.Empty, null, Array.Empty<RoomPeer>());

        var normalizedToken = NormalizeToken(token);
        if (normalizedToken is null)
            return new RoomJoinOutcome(RoomJoinErrors.InvalidToken, normalizedRoom, null, Array.Empty<RoomPeer>());

        lock (_lock)
        {
            if (_roomByMember.ContainsKey(memberId))
                throw new InvalidOperationException("Member must leave its current room before joining another.");

            if (_rooms.TryGetValue(normalizedRoom, out var room))
            {
                if (!string.Equals(room.Token, normalizedToken, StringComparison.Ordinal))
                    return new RoomJoinOutcome(RoomJoinErrors.WrongToken, normalizedRoom, null, Array.Empty<RoomPeer>());
                if (room.Members.Count(m => m.ScreenOf is null) >= _maxMembers)
                    return new RoomJoinOutcome(RoomJoinErrors.Full, normalizedRoom, null, Array.Empty<RoomPeer>());
            }
            else
            {
                // The agent only ever joins rooms that people are already in.
                if (isAgent)
                    return new RoomJoinOutcome(RoomJoinErrors.InvalidRoom, normalizedRoom, null, Array.Empty<RoomPeer>());
                room = new Room(normalizedToken);
                _rooms[normalizedRoom] = room;
            }

            var peers = room.Members.ToList();
            var self = new RoomPeer(memberId, NormalizeName(name), IsCreator: room.Members.Count == 0, IsAgent: isAgent);
            room.Members.Add(self);
            _roomByMember[memberId] = normalizedRoom;
            return new RoomJoinOutcome(null, normalizedRoom, self, peers);
        }
    }

    /// <summary>
    /// The key with which a second connection can join as this person's shared screen (see
    /// <see cref="JoinScreen"/>). Valid while the person stays in the room; null when they are in none.
    /// </summary>
    public string? ScreenKeyOf(string memberId)
    {
        lock (_lock)
        {
            if (!IsPerson(memberId, out var room)) return null;
            if (!room.ScreenKeys.TryGetValue(memberId, out var key))
                room.ScreenKeys[memberId] = key = Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
            return key;
        }
    }

    /// <summary>Adds a shared screen to its owner's room, in place of the owner's earlier screen if there is one.</summary>
    public RoomJoinOutcome JoinScreen(string memberId, string? key, string? name)
    {
        lock (_lock)
        {
            if (_roomByMember.ContainsKey(memberId))
                throw new InvalidOperationException("Member must leave its current room before joining another.");

            foreach (var (roomId, room) in _rooms)
            {
                var ownerId = room.ScreenKeys.FirstOrDefault(k => k.Value == key).Key;
                if (ownerId is null) continue;

                var replaced = room.Members.Find(m => m.ScreenOf == ownerId);
                if (replaced is not null) Remove(room, replaced.Id);
                var peers = room.Members.ToList();
                var self = new RoomPeer(memberId, NormalizeName(name), IsCreator: false, ScreenOf: ownerId);
                room.Members.Add(self);
                _roomByMember[memberId] = roomId;
                return new RoomJoinOutcome(null, roomId, self, peers) { ReplacedId = replaced?.Id };
            }
            return new RoomJoinOutcome(RoomJoinErrors.InvalidRoom, string.Empty, null, Array.Empty<RoomPeer>());
        }
    }

    /// <summary>Removes a member and its shared screen; returns null when it was not in a room.</summary>
    public RoomLeaveOutcome? Leave(string memberId)
    {
        lock (_lock)
        {
            if (!_roomByMember.TryGetValue(memberId, out var roomId)) return null;
            var room = _rooms[roomId];
            var removed = new List<string> { memberId };
            removed.AddRange(room.Members.Where(m => m.ScreenOf == memberId).Select(m => m.Id));
            foreach (var id in removed) Remove(room, id);
            if (room.Members.Count == 0) _rooms.Remove(roomId);
            return new RoomLeaveOutcome(roomId, removed, room.Members.Select(m => m.Id).ToList());
        }
    }

    private void Remove(Room room, string memberId)
    {
        _roomByMember.Remove(memberId);
        room.Members.RemoveAll(m => m.Id == memberId);
        room.ScreenKeys.Remove(memberId);
    }

    private bool IsPerson(string memberId, [NotNullWhen(true)] out Room? room)
    {
        room = _roomByMember.TryGetValue(memberId, out var roomId) ? _rooms[roomId] : null;
        return room is not null && room.Members.Any(m => m.Id == memberId && !m.IsAgent && m.ScreenOf is null);
    }

    public bool AreInSameRoom(string memberId, string otherMemberId)
    {
        if (memberId == otherMemberId) return false;
        lock (_lock)
        {
            return _roomByMember.TryGetValue(memberId, out var a)
                && _roomByMember.TryGetValue(otherMemberId, out var b)
                && a == b;
        }
    }

    /// <summary>The room a person is in and its token; null for the agent, a shared screen or a member in no room.</summary>
    public (string RoomId, string Token)? RoomOfPerson(string memberId)
    {
        lock (_lock)
        {
            return IsPerson(memberId, out var room) ? (_roomByMember[memberId], room.Token) : null;
        }
    }

    public int RoomCount
    {
        get { lock (_lock) return _rooms.Count; }
    }

    private sealed class Room(string token)
    {
        public string Token { get; } = token;
        public List<RoomPeer> Members { get; } = new();
        public Dictionary<string, string> ScreenKeys { get; } = new(StringComparer.Ordinal);
    }
}
