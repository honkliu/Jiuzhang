using System.Net;
using System.Text;
using System.Text.Json;
using Concentus;
using SIPSorcery.Net;
using SIPSorceryMedia.Abstractions;

namespace KanKan.API.Services.RoomAgent;

/// <summary>
/// The agent's WebRTC connection to one member. It speaks the same signaling as the browser
/// (lib/roomCall.ts): offer/answer/ice/media payloads relayed by the hub, and the pre-agreed
/// "chat" data channel (negotiated, id 0) carrying {"type":"chat","text":...}.
/// The agent only receives: it takes the member's audio and sends nothing but chat.
/// </summary>
internal sealed class AgentPeer : IDisposable
{
    private const int MaxChatBytes = 2000 * 8;

    private readonly RTCPeerConnection _pc;
    private readonly Func<object, Task> _relay;
    private readonly IRoomAgentPeerEvents _events;
    private readonly ILogger _logger;
    private readonly SemaphoreSlim _signalLock = new(1, 1);
    private readonly List<RTCIceCandidateInit> _pendingCandidates = new();
    private readonly IOpusDecoder _decoder = OpusCodecFactory.CreateDecoder(48000, 1);
    private readonly short[] _pcm48 = new short[5760];
    private readonly short[] _pcm16 = new short[1920];
    private RTCDataChannel? _chat;
    private bool _hasRemoteDescription;
    private bool _disposed;

    public AgentPeer(string id, string name, bool isScreen, IPAddress? bindAddress, Func<object, Task> relay, IRoomAgentPeerEvents events, ILogger logger)
    {
        Id = id;
        Name = name;
        IsScreen = isScreen;
        _relay = relay;
        _events = events;
        _logger = logger;

        _pc = new RTCPeerConnection(new RTCConfiguration { X_BindAddress = bindAddress });
        _pc.addTrack(new MediaStreamTrack(
            new AudioFormat(AudioCodecsEnum.OPUS, 111, 48000, 2, "minptime=10;useinbandfec=1"), MediaStreamStatusEnum.RecvOnly));
        // Browsers always offer video; answering it inactive keeps them from sending any.
        _pc.addTrack(new MediaStreamTrack(new VideoFormat(VideoCodecsEnum.VP8, 96), MediaStreamStatusEnum.Inactive));

        _pc.onicecandidate += candidate =>
        {
            if (candidate is null || _disposed) return;
            _ = _relay(new { type = "ice", candidate = JsonSerializer.Deserialize<JsonElement>(candidate.toJSON()) });
        };
        _pc.onconnectionstatechange += state =>
            _logger.LogInformation("Room agent peer {PeerId} ({Name}): {State}", Id, Name, state);
        _pc.OnRtpPacketReceived += (_, media, packet) =>
        {
            if (media == SDPMediaTypesEnum.audio) DecodeAudio(packet.Payload);
        };
    }

    public string Id { get; }

    public string Name { get; }

    /// <summary>A shared screen: it is heard like a person but has no chat.</summary>
    public bool IsScreen { get; }

    public bool ChatOpen => _chat?.readyState == RTCDataChannelState.open;

    /// <summary>Creates the chat channel; must run before the first offer or answer.</summary>
    public async Task InitializeAsync()
    {
        var chat = await _pc.createDataChannel("chat", new RTCDataChannelInit { negotiated = true, id = 0 });
        chat.onopen += () => _events.OnChatOpen(this);
        chat.onmessage += (_, _, data) => OnChatData(data);
        _chat = chat;
    }

    public async Task SendOfferAsync()
    {
        await _signalLock.WaitAsync();
        try
        {
            var offer = _pc.createOffer(null);
            await _pc.setLocalDescription(offer);
            await _relay(new { type = "offer", sdp = offer.sdp });
            await _relay(new { type = "media", audio = false, video = false });
        }
        finally
        {
            _signalLock.Release();
        }
    }

    public async Task HandleSignalAsync(JsonElement payload)
    {
        if (payload.ValueKind != JsonValueKind.Object || !payload.TryGetProperty("type", out var typeElement)) return;
        await _signalLock.WaitAsync();
        try
        {
            switch (typeElement.GetString())
            {
                case "offer":
                {
                    if (!SetRemote(RTCSdpType.offer, payload)) return;
                    var answer = _pc.createAnswer(null);
                    await _pc.setLocalDescription(answer);
                    await _relay(new { type = "answer", sdp = answer.sdp });
                    FlushCandidates();
                    await _relay(new { type = "media", audio = false, video = false });
                    break;
                }
                case "answer":
                    if (_pc.signalingState != RTCSignalingState.have_local_offer || !SetRemote(RTCSdpType.answer, payload)) return;
                    FlushCandidates();
                    break;
                case "ice":
                {
                    if (!payload.TryGetProperty("candidate", out var c) || c.ValueKind != JsonValueKind.Object) return;
                    var candidate = new RTCIceCandidateInit
                    {
                        candidate = c.TryGetProperty("candidate", out var line) ? line.GetString() : null,
                        sdpMid = c.TryGetProperty("sdpMid", out var mid) && mid.ValueKind == JsonValueKind.String ? mid.GetString() : null,
                        sdpMLineIndex = c.TryGetProperty("sdpMLineIndex", out var index) && index.ValueKind == JsonValueKind.Number ? index.GetUInt16() : (ushort)0,
                        usernameFragment = c.TryGetProperty("usernameFragment", out var ufrag) && ufrag.ValueKind == JsonValueKind.String ? ufrag.GetString() : null,
                    };
                    if (string.IsNullOrWhiteSpace(candidate.candidate)) return;
                    if (_hasRemoteDescription) AddCandidate(candidate);
                    else _pendingCandidates.Add(candidate);
                    break;
                }
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Room agent peer {PeerId}: signaling failed", Id);
        }
        finally
        {
            _signalLock.Release();
        }
    }

    public void SendChat(string text, string? key = null, bool partial = false)
    {
        var chat = _chat;
        if (chat?.readyState != RTCDataChannelState.open) return;
        try
        {
            chat.send(key is null
                ? JsonSerializer.Serialize(new { type = "chat", text })
                : JsonSerializer.Serialize(new { type = "chat", text, key, partial }));
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Room agent peer {PeerId}: chat send failed", Id);
        }
    }

    private bool SetRemote(RTCSdpType type, JsonElement payload)
    {
        var sdp = payload.TryGetProperty("sdp", out var s) ? s.GetString() : null;
        if (string.IsNullOrEmpty(sdp)) return false;
        var result = _pc.setRemoteDescription(new RTCSessionDescriptionInit { type = type, sdp = sdp });
        if (result != SetDescriptionResultEnum.OK)
        {
            _logger.LogWarning("Room agent peer {PeerId}: remote {Type} rejected: {Result}", Id, type, result);
            return false;
        }
        _hasRemoteDescription = true;
        return true;
    }

    private void FlushCandidates()
    {
        foreach (var candidate in _pendingCandidates) AddCandidate(candidate);
        _pendingCandidates.Clear();
    }

    private void AddCandidate(RTCIceCandidateInit candidate)
    {
        try
        {
            _pc.addIceCandidate(candidate);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Room agent peer {PeerId}: bad ICE candidate", Id);
        }
    }

    private void DecodeAudio(byte[] payload)
    {
        if (_disposed || payload.Length == 0) return;
        int samples;
        try
        {
            samples = _decoder.Decode(payload, _pcm48, _pcm48.Length, false);
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Room agent peer {PeerId}: Opus decode failed", Id);
            return;
        }

        // 48 kHz → 16 kHz: averaging each group of three is a crude but adequate low-pass for speech.
        var count = samples / 3;
        for (var i = 0; i < count; i++)
            _pcm16[i] = (short)((_pcm48[3 * i] + _pcm48[3 * i + 1] + _pcm48[3 * i + 2]) / 3);
        _events.OnAudio(this, _pcm16.AsSpan(0, count));
    }

    private void OnChatData(byte[] data)
    {
        if (data.Length == 0 || data.Length > MaxChatBytes) return;
        try
        {
            using var doc = JsonDocument.Parse(data);
            var root = doc.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("type", out var type) || type.GetString() != "chat"
                || !root.TryGetProperty("text", out var text) || text.ValueKind != JsonValueKind.String)
                return;
            var value = text.GetString()!.Trim();
            if (value.Length > 0) _events.OnChat(this, value);
        }
        catch (JsonException)
        {
        }
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        try
        {
            _chat?.close();
            _pc.close();
        }
        catch (Exception ex)
        {
            _logger.LogDebug(ex, "Room agent peer {PeerId}: close failed", Id);
        }
        _decoder.Dispose();
    }
}

internal interface IRoomAgentPeerEvents
{
    void OnAudio(AgentPeer peer, ReadOnlySpan<short> pcm16k);

    void OnChat(AgentPeer peer, string text);

    void OnChatOpen(AgentPeer peer);
}
