using System.Collections.Concurrent;
using System.Net;
using System.Text.Json;
using KanKan.API.Hubs;
using KanKan.API.Services.RoomCall;
using Microsoft.AspNetCore.Http.Connections;
using Microsoft.AspNetCore.SignalR.Client;

namespace KanKan.API.Services.RoomAgent;

/// <summary>
/// The agent in one room: a member of the room hub like any browser, with a WebRTC connection to
/// every person. It sends the offers to people already there and answers newcomers' offers.
/// Leaves on /bye, or by itself when the last person leaves.
/// </summary>
internal sealed class RoomAgentSession : IRoomAgentContext, IRoomAgentPeerEvents, IAsyncDisposable
{
    private readonly string _token;
    private readonly string _name;
    private readonly IPAddress? _bindAddress;
    private readonly ILogger _logger;
    private readonly ConcurrentDictionary<string, AgentPeer> _peers = new();
    private readonly List<IRoomAgentSkill> _skills;
    private readonly HubConnection _hub;
    private readonly Action<RoomAgentSession> _onEnded;
    private int _ended;

    public RoomAgentSession(string roomId, string token, string name, string hubUrl, string agentSecret, IPAddress? bindAddress,
        Func<IRoomAgentContext, IEnumerable<IRoomAgentSkill>> createSkills, Action<RoomAgentSession> onEnded, ILogger logger)
    {
        RoomId = roomId;
        _token = token;
        _name = name;
        _bindAddress = bindAddress;
        _onEnded = onEnded;
        _logger = logger;
        _skills = createSkills(this).ToList();

        _hub = new HubConnectionBuilder()
            .WithUrl(hubUrl, options =>
            {
                options.Headers[RoomAgentIdentity.HeaderName] = agentSecret;
                options.SkipNegotiation = true;
                options.Transports = HttpTransportType.WebSockets;
            })
            .Build();

        _hub.On<RoomPeer>("PeerJoined", peer =>
        {
            if (!peer.IsAgent) _ = AddPeerAsync(peer, sendOffer: false);
        });
        _hub.On<string>("PeerLeft", peerId => RemovePeer(peerId));
        _hub.On<string, JsonElement>("Signal", (fromId, payload) =>
        {
            if (_peers.TryGetValue(fromId, out var peer)) _ = peer.HandleSignalAsync(payload);
        });
        _hub.Closed += error =>
        {
            _ = DisposeAsync().AsTask();
            return Task.CompletedTask;
        };
    }

    public string RoomId { get; }


    /// <summary>Joins the room; returns the hub's error code, or null on success.</summary>
    public async Task<string?> StartAsync(CancellationToken cancellationToken)
    {
        await _hub.StartAsync(cancellationToken);
        var result = await _hub.InvokeAsync<RoomJoinResult>("Join", RoomId, _token, _name, cancellationToken);
        if (!result.Ok) return result.Error ?? "join-failed";

        _logger.LogInformation("Room agent joined {RoomId} with {Count} people", RoomId, result.Peers.Count);
        foreach (var peer in result.Peers.Where(p => !p.IsAgent))
            await AddPeerAsync(peer, sendOffer: true);
        return null;
    }

    public string? NameOf(string peerId) => _peers.TryGetValue(peerId, out var peer) ? peer.Name : null;

    public bool IsScreen(string peerId) => _peers.TryGetValue(peerId, out var peer) && peer.IsScreen;

    public void Broadcast(string text)
    {
        foreach (var peer in _peers.Values) peer.SendChat(text);
    }

    public void BroadcastLive(string key, string text, bool partial)
    {
        foreach (var peer in _peers.Values) peer.SendChat(text, key, partial);
    }

    public void SendTo(string peerId, string text)
    {
        if (_peers.TryGetValue(peerId, out var peer)) peer.SendChat(text);
    }

    void IRoomAgentPeerEvents.OnAudio(AgentPeer peer, ReadOnlySpan<short> pcm16k)
    {
        foreach (var skill in _skills) skill.OnAudio(peer.Id, pcm16k);
    }

    void IRoomAgentPeerEvents.OnChat(AgentPeer peer, string text)
    {
        if (text.Equals("/help", StringComparison.OrdinalIgnoreCase))
        {
            peer.SendChat(HelpText());
            return;
        }
        if (text.Equals("/bye", StringComparison.OrdinalIgnoreCase))
        {
            Broadcast($"{_name}已离开。");
            _ = DisposeAsync().AsTask();
            return;
        }
        foreach (var skill in _skills)
            if (skill.OnChat(peer.Id, text)) return;
    }

    void IRoomAgentPeerEvents.OnChatOpen(AgentPeer peer) => peer.SendChat(HelpText());

    private string HelpText() =>
        $"{_name}已加入。\n" + string.Join("\n", _skills.Select(s => s.Help)) + "\n发送 /help 查看说明，/bye 请我离开。";

    private async Task AddPeerAsync(RoomPeer info, bool sendOffer)
    {
        var peer = new AgentPeer(info.Id, info.Name, info.ScreenOf is not null, _bindAddress,
            payload => RelayAsync(info.Id, payload), this, _logger);
        if (!_peers.TryAdd(info.Id, peer))
        {
            peer.Dispose();
            return;
        }
        try
        {
            await peer.InitializeAsync();
            if (sendOffer) await peer.SendOfferAsync();
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Room agent: connecting to {PeerId} in {RoomId} failed", info.Id, RoomId);
        }
    }

    private void RemovePeer(string peerId)
    {
        if (_peers.TryRemove(peerId, out var peer))
        {
            foreach (var skill in _skills) skill.OnPeerLeft(peerId);
            peer.Dispose();
        }
        if (_peers.IsEmpty) _ = DisposeAsync().AsTask();
    }

    private async Task RelayAsync(string peerId, object payload)
    {
        if (_hub.State != HubConnectionState.Connected) return;
        try
        {
            await _hub.InvokeAsync("Relay", peerId, payload);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Room agent: relay to {PeerId} failed", peerId);
        }
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _ended, 1) == 1) return;
        _onEnded(this);
        _logger.LogInformation("Room agent left {RoomId}", RoomId);

        foreach (var skill in _skills)
        {
            try
            {
                await skill.DisposeAsync();
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "Room agent: skill cleanup failed");
            }
        }
        foreach (var peer in _peers.Values) peer.Dispose();
        _peers.Clear();

        try
        {
            if (_hub.State == HubConnectionState.Connected) await _hub.InvokeAsync("Leave").WaitAsync(TimeSpan.FromSeconds(2));
        }
        catch
        {
            // Stopping the connection drops the membership anyway.
        }
        await _hub.DisposeAsync();
    }
}
