using System.Text.Json;
using System.Threading.Channels;
using KanKan.API.Hubs;
using KanKan.API.Options;
using KanKan.API.Services.RoomAgent;
using KanKan.API.Services.RoomCall;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace KanKan.API.Tests.RoomCall;

/// <summary>Drives the real <see cref="RoomHub"/> over WebSockets on an in-memory server.</summary>
public sealed class RoomHubTests : IAsyncLifetime
{
    private static readonly TimeSpan Timeout = TimeSpan.FromSeconds(10);
    private const string TurnSecret = "test-secret";
    private static readonly string[] TurnUrls = { "turn:turn.example:3478?transport=udp" };
    private WebApplication _app = null!;
    private readonly List<RoomClient> _clients = new();

    public async Task InitializeAsync()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        builder.Logging.ClearProviders();
        builder.Services.AddSignalR();
        builder.Services.AddSingleton(Microsoft.Extensions.Options.Options.Create(
            new RoomCallOptions { MaxMembers = 3, TurnUrls = TurnUrls, TurnSecret = TurnSecret }));
        builder.Services.AddSingleton<RoomRegistry>();
        builder.Services.AddSingleton<RoomAgentIdentity>();
        builder.Services.AddSingleton<RoomAgentManager>();
        _app = builder.Build();
        _app.MapHub<RoomHub>("/hub/room");
        await _app.StartAsync();
    }

    public async Task DisposeAsync()
    {
        foreach (var client in _clients) await client.DisposeAsync();
        await _app.DisposeAsync();
    }

    private async Task<RoomClient> ConnectAsync()
    {
        var server = _app.GetTestServer();
        var connection = new HubConnectionBuilder()
            .WithUrl(new Uri(server.BaseAddress, "hub/room"), options =>
            {
                // River connects this way: WebSockets only, no negotiate request.
                options.SkipNegotiation = true;
                options.Transports = HttpTransportType.WebSockets;
                options.WebSocketFactory = async (context, token) =>
                    await server.CreateWebSocketClient().ConnectAsync(context.Uri, token);
            })
            .Build();
        var client = new RoomClient(connection);
        await connection.StartAsync();
        _clients.Add(client);
        return client;
    }

    [Fact]
    public async Task NewcomerSeesExistingPeersAndExistingPeersAreNotified()
    {
        var alice = await ConnectAsync();
        var bob = await ConnectAsync();

        var aliceJoin = await alice.JoinAsync("abc123", "", "Alice");
        Assert.True(aliceJoin.Ok);
        Assert.True(aliceJoin.IsCreator);
        Assert.Empty(aliceJoin.Peers);

        var bobJoin = await bob.JoinAsync("ABC123", null, "Bob");
        Assert.True(bobJoin.Ok);
        Assert.Equal("abc123", bobJoin.RoomId);
        Assert.False(bobJoin.IsCreator);
        var peer = Assert.Single(bobJoin.Peers);
        Assert.Equal(aliceJoin.SelfId, peer.Id);
        Assert.Equal("Alice", peer.Name);

        var joined = await alice.PeerJoined.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        Assert.Equal(bobJoin.SelfId, joined.Id);
        Assert.Equal("Bob", joined.Name);
    }

    [Fact]
    public async Task RelayDeliversPayloadOnlyToTheTargetPeerInTheSameRoom()
    {
        var alice = await ConnectAsync();
        var bob = await ConnectAsync();
        var carol = await ConnectAsync();
        var outsider = await ConnectAsync();

        var a = await alice.JoinAsync("room1", "k", "Alice");
        var b = await bob.JoinAsync("room1", "k", "Bob");
        await carol.JoinAsync("room1", "k", "Carol");
        var o = await outsider.JoinAsync("room2", "", "Mallory");

        await alice.Connection.InvokeAsync("Relay", b.SelfId, new { type = "offer", sdp = "v=0" });
        var (from, payload) = await bob.Signals.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        Assert.Equal(a.SelfId, from);
        Assert.Equal("offer", payload.GetProperty("type").GetString());
        Assert.Equal("v=0", payload.GetProperty("sdp").GetString());

        // Cross-room relays are dropped.
        await outsider.Connection.InvokeAsync("Relay", a.SelfId, new { type = "offer", sdp = "evil" });
        await alice.Connection.InvokeAsync("Relay", o.SelfId, new { type = "offer", sdp = "leak" });

        // A follow-up in-room message proves the dropped ones never arrived first.
        await bob.Connection.InvokeAsync("Relay", a.SelfId, new { type = "answer", sdp = "ok" });
        var (answerFrom, answer) = await alice.Signals.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        Assert.Equal(b.SelfId, answerFrom);
        Assert.Equal("ok", answer.GetProperty("sdp").GetString());
        Assert.False(outsider.Signals.Reader.TryRead(out _));
        Assert.False(carol.Signals.Reader.TryRead(out _));
    }

    [Fact]
    public async Task WrongTokenAndFullRoomAreRejected()
    {
        var clients = new List<RoomClient>();
        for (var i = 0; i < 5; i++) clients.Add(await ConnectAsync());

        Assert.True((await clients[0].JoinAsync("room9", "1234", "A")).Ok);
        var wrong = await clients[1].JoinAsync("room9", "9999", "B");
        Assert.False(wrong.Ok);
        Assert.Equal(RoomJoinErrors.WrongToken, wrong.Error);

        Assert.True((await clients[1].JoinAsync("room9", "1234", "B")).Ok);
        Assert.True((await clients[2].JoinAsync("room9", "1234", "C")).Ok);
        var full = await clients[3].JoinAsync("room9", "1234", "D");
        Assert.Equal(RoomJoinErrors.Full, full.Error);

        var invalid = await clients[4].JoinAsync("r!", "", "E");
        Assert.Equal(RoomJoinErrors.InvalidRoom, invalid.Error);
    }

    [Fact]
    public async Task LeaveAndDisconnectNotifyRemainingPeers()
    {
        var alice = await ConnectAsync();
        var bob = await ConnectAsync();
        var carol = await ConnectAsync();

        var a = await alice.JoinAsync("room7", "", "Alice");
        var b = await bob.JoinAsync("room7", "", "Bob");
        var c = await carol.JoinAsync("room7", "", "Carol");

        await bob.Connection.InvokeAsync("Leave");
        Assert.Equal(b.SelfId, await alice.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));
        Assert.Equal(b.SelfId, await carol.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));

        await carol.Connection.StopAsync();
        Assert.Equal(c.SelfId, await alice.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));

        // Joining again (or another room) implicitly leaves the current one.
        var rejoin = await bob.JoinAsync("room7", "", "Bob");
        Assert.Equal(new[] { a.SelfId }, rejoin.Peers.Select(p => p.Id));
        await alice.PeerJoined.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        Assert.True((await alice.JoinAsync("other1", "", "Alice")).Ok);
        Assert.Equal(a.SelfId, await bob.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));
    }

    [Fact]
    public async Task SharedScreenJoinsAsAMemberAndLeavesWithItsOwner()
    {
        var alice = await ConnectAsync();
        var bob = await ConnectAsync();
        var a = await alice.JoinAsync("room5", "k", "Alice");
        await bob.JoinAsync("room5", "k", "Bob");
        await alice.PeerJoined.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        var key = await alice.Connection.InvokeAsync<string?>("ShareScreen");

        var first = await ConnectAsync();
        var firstJoin = await first.Connection.InvokeAsync<RoomJoinResult>("JoinScreen", key, "Alice's screen");
        Assert.True(firstJoin.Ok);
        Assert.Equal("room5", firstJoin.RoomId);
        Assert.Single(firstJoin.IceServers);
        var seen = await bob.PeerJoined.Reader.ReadAsync().AsTask().WaitAsync(Timeout);
        Assert.Equal((firstJoin.SelfId, "Alice's screen", a.SelfId), (seen.Id, seen.Name, seen.ScreenOf));

        // Coming back on a new connection takes the place of the old one.
        var second = await ConnectAsync();
        var secondJoin = await second.Connection.InvokeAsync<RoomJoinResult>("JoinScreen", key, "Alice's screen");
        Assert.Equal(firstJoin.SelfId, await bob.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));
        Assert.Equal(secondJoin.SelfId, (await bob.PeerJoined.Reader.ReadAsync().AsTask().WaitAsync(Timeout)).Id);

        await alice.Connection.StopAsync();
        Assert.Equal(a.SelfId, await bob.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));
        Assert.Equal(secondJoin.SelfId, await bob.PeerLeft.Reader.ReadAsync().AsTask().WaitAsync(Timeout));
        Assert.False((await first.Connection.InvokeAsync<RoomJoinResult>("JoinScreen", key, "Alice's screen")).Ok);
    }

    [Fact]
    public async Task JoinHandsOutTurnCredentialsThatCoturnCanVerify()
    {
        var alice = await ConnectAsync();
        var bob = await ConnectAsync();
        var before = DateTimeOffset.UtcNow.ToUnixTimeSeconds();

        var a = await alice.JoinAsync("turn1", "", "Alice");
        var ice = Assert.Single(a.IceServers);
        Assert.Equal(TurnUrls, ice.Urls);
        var parts = ice.Username.Split(':');
        Assert.Equal(a.SelfId, parts[1]);
        Assert.InRange(long.Parse(parts[0]) - before, 12 * 3600 - 5, 12 * 3600 + 5);
        var expected = Convert.ToBase64String(System.Security.Cryptography.HMACSHA1.HashData(
            System.Text.Encoding.UTF8.GetBytes(TurnSecret), System.Text.Encoding.UTF8.GetBytes(ice.Username)));
        Assert.Equal(expected, ice.Credential);

        Assert.NotEqual(ice.Username, Assert.Single((await bob.JoinAsync("turn1", "", "Bob")).IceServers).Username);
        Assert.Empty((await bob.JoinAsync("turn1", "nope", "Bob")).IceServers);
    }

    [Fact]
    public void TurnIsOffWithoutUrlsOrSecret()
    {
        var now = DateTimeOffset.UtcNow;
        Assert.Empty(TurnCredentials.For(new RoomCallOptions(), "m", now));
        Assert.Empty(TurnCredentials.For(new RoomCallOptions { TurnUrls = TurnUrls }, "m", now));
        Assert.Empty(TurnCredentials.For(new RoomCallOptions { TurnSecret = TurnSecret }, "m", now));
    }

    private sealed class RoomClient : IAsyncDisposable
    {
        public HubConnection Connection { get; }
        public Channel<RoomPeer> PeerJoined { get; } = Channel.CreateUnbounded<RoomPeer>();
        public Channel<string> PeerLeft { get; } = Channel.CreateUnbounded<string>();
        public Channel<(string From, JsonElement Payload)> Signals { get; } = Channel.CreateUnbounded<(string, JsonElement)>();

        public RoomClient(HubConnection connection)
        {
            Connection = connection;
            connection.On<RoomPeer>("PeerJoined", peer => PeerJoined.Writer.TryWrite(peer));
            connection.On<string>("PeerLeft", id => PeerLeft.Writer.TryWrite(id));
            connection.On<string, JsonElement>("Signal", (from, payload) => Signals.Writer.TryWrite((from, payload)));
        }

        public Task<RoomJoinResult> JoinAsync(string roomId, string? token, string name) =>
            Connection.InvokeAsync<RoomJoinResult>("Join", roomId, token, name);

        public ValueTask DisposeAsync() => Connection.DisposeAsync();
    }
}
