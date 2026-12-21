using System.Text.RegularExpressions;
using KanKan.API.Options;
using Microsoft.Extensions.Options;

namespace KanKan.API.Services.RoomCall;

/// <param name="IsAgent">The member is KanKan's AI room agent rather than a person.</param>
public sealed record RoomPeer(string Id, string Name, bool IsCreator, bool IsAgent = false);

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
}

public sealed record RoomLeaveOutcome(string RoomId, IReadOnlyList<string> RemainingPeerIds);

/// <summary>
/// In-memory rooms for anonymous WebRTC calls. A room exists while it has members: the first
/// member creates it and fixes its token, and the room disappears when the last member leaves.
/// Members are identified by their SignalR connection id.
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
                if (room.Members.Count >= _maxMembers)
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

    /// <summary>Removes a member; returns null when it was not in a room.</summary>
    public RoomLeaveOutcome? Leave(string memberId)
    {
        lock (_lock)
        {
            if (!_roomByMember.Remove(memberId, out var roomId)) return null;
            var room = _rooms[roomId];
            room.Members.RemoveAll(m => m.Id == memberId);
            if (room.Members.Count == 0) _rooms.Remove(roomId);
            return new RoomLeaveOutcome(roomId, room.Members.Select(m => m.Id).ToList());
        }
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

    /// <summary>The room a person is in and its token; null for the agent or a member in no room.</summary>
    public (string RoomId, string Token)? RoomOfPerson(string memberId)
    {
        lock (_lock)
        {
            if (!_roomByMember.TryGetValue(memberId, out var roomId)) return null;
            var room = _rooms[roomId];
            return room.Members.Any(m => m.Id == memberId && !m.IsAgent) ? (roomId, room.Token) : null;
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
    }
}
