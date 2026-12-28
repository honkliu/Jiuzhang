using KanKan.API.Options;
using KanKan.API.Services.RoomCall;

namespace KanKan.API.Tests.RoomCall;

public class RoomRegistryTests
{
    private static RoomRegistry CreateRegistry(int maxMembers = 6) =>
        new(Microsoft.Extensions.Options.Options.Create(new RoomCallOptions { MaxMembers = maxMembers }));

    [Theory]
    [InlineData("abc12", "abc12")]
    [InlineData(" ABC123 ", "abc123")]
    [InlineData("abcd", null)]
    [InlineData("abcdefg", null)]
    [InlineData("abc-1", null)]
    [InlineData("", null)]
    [InlineData(null, null)]
    public void NormalizeRoomId_AcceptsFiveToSixLowercaseAlphanumerics(string? input, string? expected)
    {
        Assert.Equal(expected, RoomRegistry.NormalizeRoomId(input));
    }

    [Theory]
    [InlineData(null, "")]
    [InlineData("", "")]
    [InlineData("AB12", "ab12")]
    [InlineData("12345", null)]
    [InlineData("a b", null)]
    public void NormalizeToken_AllowsUpToFourAlphanumerics(string? input, string? expected)
    {
        Assert.Equal(expected, RoomRegistry.NormalizeToken(input));
    }

    [Fact]
    public void FirstMemberCreatesRoomAndLaterMembersSeeExistingPeers()
    {
        var registry = CreateRegistry();

        var first = registry.Join("c1", "room1", "", "Alice");
        var second = registry.Join("c2", "ROOM1", null, "Bob");

        Assert.True(first.Ok);
        Assert.True(first.Self!.IsCreator);
        Assert.Empty(first.Peers);

        Assert.True(second.Ok);
        Assert.Equal("room1", second.RoomId);
        Assert.False(second.Self!.IsCreator);
        Assert.Equal(new[] { "c1" }, second.Peers.Select(p => p.Id));
        Assert.True(second.Peers[0].IsCreator);
        Assert.Equal("Alice", second.Peers[0].Name);
    }

    [Fact]
    public void TokenIsFixedByTheCreator()
    {
        var registry = CreateRegistry();
        registry.Join("c1", "room1", "x9", "Alice");

        Assert.Equal(RoomJoinErrors.WrongToken, registry.Join("c2", "room1", "", "Bob").Error);
        Assert.Equal(RoomJoinErrors.WrongToken, registry.Join("c2", "room1", "x8", "Bob").Error);
        Assert.True(registry.Join("c2", "room1", "X9", "Bob").Ok);
    }

    [Fact]
    public void RejectsInvalidInputAndFullRooms()
    {
        var registry = CreateRegistry(maxMembers: 2);

        Assert.Equal(RoomJoinErrors.InvalidRoom, registry.Join("c1", "no", "", "A").Error);
        Assert.Equal(RoomJoinErrors.InvalidToken, registry.Join("c1", "room1", "toolong", "A").Error);
        Assert.Equal(0, registry.RoomCount);

        Assert.True(registry.Join("c1", "room1", "", "A").Ok);
        Assert.True(registry.Join("c2", "room1", "", "B").Ok);
        Assert.Equal(RoomJoinErrors.Full, registry.Join("c3", "room1", "", "C").Error);
    }

    [Fact]
    public void LeavingReportsRemainingPeersAndLastLeaverRemovesRoom()
    {
        var registry = CreateRegistry();
        registry.Join("c1", "room1", "t", "A");
        registry.Join("c2", "room1", "t", "B");

        var firstLeave = registry.Leave("c1");
        Assert.Equal(new[] { "c2" }, firstLeave!.RemainingPeerIds);
        Assert.Equal(1, registry.RoomCount);

        var lastLeave = registry.Leave("c2");
        Assert.Empty(lastLeave!.RemainingPeerIds);
        Assert.Equal(0, registry.RoomCount);
        Assert.Null(registry.Leave("c2"));

        // The room id is free again, so a new creator may choose a new token.
        var reused = registry.Join("c3", "room1", "new", "C");
        Assert.True(reused.Ok);
        Assert.True(reused.Self!.IsCreator);
    }

    [Fact]
    public void ScreensDoNotTakeAPlaceAndCannotShareOrInvite()
    {
        var registry = CreateRegistry(maxMembers: 2);
        registry.Join("c1", "room1", "", "A");
        Assert.True(registry.JoinScreen("screen1", registry.ScreenKeyOf("c1"), "A's screen").Ok);

        Assert.True(registry.Join("c2", "room1", "", "B").Ok);
        Assert.Equal(RoomJoinErrors.Full, registry.Join("c3", "room1", "", "C").Error);
        Assert.True(registry.JoinScreen("screen2", registry.ScreenKeyOf("c2"), "B's screen").Ok);

        Assert.Null(registry.ScreenKeyOf("screen1"));
        Assert.Null(registry.RoomOfPerson("screen1"));
        Assert.Null(registry.ScreenKeyOf("nobody"));
        Assert.False(registry.JoinScreen("screen3", null, "x").Ok);
        Assert.False(registry.JoinScreen("screen3", "wrong", "x").Ok);

        // Stopping the share leaves its owner in the room.
        Assert.Equal(new[] { "screen1" }, registry.Leave("screen1")!.RemovedIds);
        Assert.NotNull(registry.RoomOfPerson("c1"));
    }

    [Fact]
    public void AreInSameRoomOnlyForDistinctMembersOfOneRoom()
    {
        var registry = CreateRegistry();
        registry.Join("c1", "room1", "", "A");
        registry.Join("c2", "room1", "", "B");
        registry.Join("c3", "room2", "", "C");

        Assert.True(registry.AreInSameRoom("c1", "c2"));
        Assert.False(registry.AreInSameRoom("c1", "c3"));
        Assert.False(registry.AreInSameRoom("c1", "c1"));
        Assert.False(registry.AreInSameRoom("c1", "unknown"));
    }

    [Fact]
    public void JoiningTwiceWithoutLeavingIsAProgrammingError()
    {
        var registry = CreateRegistry();
        registry.Join("c1", "room1", "", "A");
        Assert.Throws<InvalidOperationException>(() => registry.Join("c1", "room2", "", "A"));
    }

    [Fact]
    public void NamesAreTrimmedDefaultedAndCapped()
    {
        Assert.Equal(RoomRegistry.DefaultName, RoomRegistry.NormalizeName("  "));
        Assert.Equal("Bob", RoomRegistry.NormalizeName(" Bob "));
        Assert.Equal(RoomRegistry.MaxNameLength, RoomRegistry.NormalizeName(new string('x', 100)).Length);
    }
}
