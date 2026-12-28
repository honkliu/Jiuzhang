using System.Buffers;
using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;
using KanKan.API.Options;

namespace KanKan.API.Services.RoomAgent;

/// <summary>
/// Simultaneous interpretation with Hy-SimulMT (sglang-omni realtime API). Every speaker gets
/// their own model stream. Energy VAD cuts speech into sentences; the final translation of each
/// sentence is posted to the room chat. Speakers choose the language they speak with /lang;
/// the model translates zh → en and en → zh. A shared screen is a speaker too; anyone sets its
/// language with /screen.
/// </summary>
internal sealed class TranslationSkill : IRoomAgentSkill
{
    private static readonly Dictionary<string, string> LanguageNames = new() { ["zh"] = "中文", ["en"] = "英文" };

    private readonly IRoomAgentContext _room;
    private readonly SimulMTOptions _options;
    private readonly ILogger _logger;
    private readonly ConcurrentDictionary<string, Speaker> _speakers = new();
    private volatile bool _enabled = true;
    // What needs translating on a screen is usually a foreign video or meeting.
    private volatile string _screenLanguage = "en";

    public TranslationSkill(IRoomAgentContext room, SimulMTOptions options, ILogger logger)
    {
        _room = room;
        _options = options;
        _logger = logger;
    }

    public string Help =>
        "同声传译：每个人的发言会翻译后发在聊天里（中文↔英文）。\n" +
        "/lang zh 或 /lang en：设置你说的语言（默认" + LanguageNames.GetValueOrDefault(_options.DefaultLanguage, _options.DefaultLanguage) + "）。\n" +
        "/screen zh 或 /screen en：设置共享屏幕的语言（默认" + LanguageNames[_screenLanguage] + "）。\n" +
        "/translate off 或 on：暂停或继续翻译。";

    public void OnAudio(string peerId, ReadOnlySpan<short> pcm16k)
    {
        if (!_enabled) return;
        _speakers.GetOrAdd(peerId, id => new Speaker(this, id)).Write(pcm16k);
    }

    public bool OnChat(string peerId, string text)
    {
        var parts = text.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return false;
        switch (parts[0].ToLowerInvariant())
        {
            case "/lang":
            {
                var language = parts.Length > 1 ? parts[1].ToLowerInvariant() : "";
                if (!LanguageNames.ContainsKey(language))
                {
                    _room.SendTo(peerId, "用法：/lang zh 或 /lang en");
                    return true;
                }
                _speakers.GetOrAdd(peerId, id => new Speaker(this, id)).SetLanguage(language);
                _room.Broadcast($"{_room.NameOf(peerId)} 说{LanguageNames[language]}，翻译成{LanguageNames[TargetOf(language)]}。");
                return true;
            }
            case "/screen":
            {
                var language = parts.Length > 1 ? parts[1].ToLowerInvariant() : "";
                if (!LanguageNames.ContainsKey(language))
                {
                    _room.SendTo(peerId, "用法：/screen zh 或 /screen en");
                    return true;
                }
                _screenLanguage = language;
                foreach (var (id, speaker) in _speakers)
                    if (_room.IsScreen(id)) speaker.SetLanguage(language);
                _room.Broadcast($"共享屏幕说{LanguageNames[language]}，翻译成{LanguageNames[TargetOf(language)]}。");
                return true;
            }
            case "/translate":
            {
                var on = parts.Length < 2 || parts[1].Equals("on", StringComparison.OrdinalIgnoreCase);
                _enabled = on;
                _room.Broadcast(on ? "同声传译已开启。" : "同声传译已暂停。");
                return true;
            }
            default:
                return false;
        }
    }

    private static string TargetOf(string language) => language == "zh" ? "en" : "zh";

    public void OnPeerLeft(string peerId)
    {
        if (_speakers.TryRemove(peerId, out var speaker)) _ = speaker.DisposeAsync().AsTask();
    }

    public async ValueTask DisposeAsync()
    {
        foreach (var speaker in _speakers.Values) await speaker.DisposeAsync();
        _speakers.Clear();
    }

    /// <summary>One person's audio → VAD → model stream → chat.</summary>
    private sealed class Speaker : IAsyncDisposable
    {
        private const int FrameSamples = 320; // 20 ms at 16 kHz
        private const int FrameMs = 20;
        private const int PreRollFrames = 15; // speech onset that VAD only notices afterwards
        private const int SendEveryFrames = 5; // append audio to the model every 100 ms
        private const int StartFrames = 3; // voiced frames in a row that start speech
        private const double MinSpeechRms = 400;

        private readonly TranslationSkill _skill;
        private readonly string _peerId;
        private readonly Channel<short[]> _frames = Channel.CreateBounded<short[]>(
            new BoundedChannelOptions(500) { FullMode = BoundedChannelFullMode.DropOldest, SingleReader = true });
        private readonly CancellationTokenSource _cts = new();
        private readonly Task _loop;
        private readonly short[] _partial = new short[FrameSamples];
        private int _partialCount;
        private string _language;
        private volatile bool _languageChanged;
        private ClientWebSocket? _socket;
        private Task? _receiveLoop;
        private DateTime _retryAfter = DateTime.MinValue;
        private int _socketSerial;
        private readonly ConcurrentDictionary<string, string> _liveText = new();

        public Speaker(TranslationSkill skill, string peerId)
        {
            _skill = skill;
            _peerId = peerId;
            _language = skill._room.IsScreen(peerId) ? skill._screenLanguage : skill._options.DefaultLanguage;
            _loop = Task.Run(RunAsync);
        }

        public void SetLanguage(string language)
        {
            if (_language == language) return;
            _language = language;
            _languageChanged = true;
        }

        /// <summary>Called on the media thread: regroups audio into 20 ms frames.</summary>
        public void Write(ReadOnlySpan<short> pcm)
        {
            while (pcm.Length > 0)
            {
                var take = Math.Min(pcm.Length, FrameSamples - _partialCount);
                pcm[..take].CopyTo(_partial.AsSpan(_partialCount));
                _partialCount += take;
                pcm = pcm[take..];
                if (_partialCount == FrameSamples)
                {
                    _frames.Writer.TryWrite((short[])_partial.Clone());
                    _partialCount = 0;
                }
            }
        }

        private async Task RunAsync()
        {
            var token = _cts.Token;
            var options = _skill._options;
            var preRoll = new Queue<short[]>();
            var pending = new List<short[]>();
            var noiseFloor = MinSpeechRms / 3;
            var voicedRun = 0;
            var inSpeech = false;
            var silentMs = 0;
            var segmentMs = 0;

            try
            {
                await foreach (var frame in _frames.Reader.ReadAllAsync(token))
                {
                    var rms = Rms(frame);
                    var voiced = rms > Math.Max(MinSpeechRms, noiseFloor * 3);
                    if (!voiced) noiseFloor = noiseFloor * 0.95 + rms * 0.05;

                    if (!inSpeech)
                    {
                        preRoll.Enqueue(frame);
                        if (preRoll.Count > PreRollFrames) preRoll.Dequeue();
                        voicedRun = voiced ? voicedRun + 1 : 0;
                        if (voicedRun < StartFrames) continue;

                        if (!await EnsureConnectedAsync(token))
                        {
                            voicedRun = 0;
                            continue;
                        }
                        inSpeech = true;
                        silentMs = 0;
                        segmentMs = 0;
                        pending.AddRange(preRoll);
                        preRoll.Clear();
                    }
                    else
                    {
                        pending.Add(frame);
                    }

                    segmentMs += FrameMs;
                    silentMs = voiced ? 0 : silentMs + FrameMs;
                    var endOfSpeech = silentMs >= options.EndOfSpeechMs;
                    // A video may never fall silent, so a new language or a lost connection cannot wait for it to.
                    var reconnect = _languageChanged || _socket?.State != WebSocketState.Open;
                    var cut = segmentMs >= options.MaxSegmentMs || reconnect;

                    if (pending.Count >= SendEveryFrames || endOfSpeech || cut)
                    {
                        await SendAsync(new { type = "input_audio_buffer.append", audio = Encode(pending) }, token);
                        pending.Clear();
                    }
                    if (endOfSpeech || cut)
                    {
                        await SendAsync(new { type = "input_audio_buffer.commit" }, token);
                        segmentMs = 0;
                        if (endOfSpeech || reconnect)
                        {
                            inSpeech = false;
                            voicedRun = 0;
                        }
                    }
                }
            }
            catch (OperationCanceledException)
            {
            }
            catch (Exception ex)
            {
                _skill._logger.LogWarning(ex, "Translation for {PeerId} stopped", _peerId);
            }
        }

        private async Task<bool> EnsureConnectedAsync(CancellationToken token)
        {
            if (_languageChanged)
            {
                _languageChanged = false;
                await CloseSocketAsync();
            }
            if (_socket?.State == WebSocketState.Open) return true;
            if (DateTime.UtcNow < _retryAfter) return false;

            await CloseSocketAsync();
            var options = _skill._options;
            var socket = new ClientWebSocket();
            if (!string.IsNullOrEmpty(options.ApiKey))
            {
                socket.Options.SetRequestHeader("Authorization", "Bearer " + options.ApiKey);
                // Through LiteLLM: pass events through unchanged instead of rewriting them to the GA shape.
                socket.Options.SetRequestHeader("OpenAI-Beta", "realtime=v1");
            }
            var url = options.RealtimeUrl + (options.RealtimeUrl.Contains('?') ? "&" : "?")
                + "intent=transcription&model=" + Uri.EscapeDataString(options.Model);
            try
            {
                using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
                timeout.CancelAfter(TimeSpan.FromSeconds(10));
                await socket.ConnectAsync(new Uri(url), timeout.Token);
                _socket = socket;
                await SendAsync(new
                {
                    type = "session.update",
                    session = new { language = _language, decode_interval_ms = options.DecodeIntervalMs, turn_detection = (object?)null, input_audio_format = "pcm16" },
                }, token);
                _receiveLoop = ReceiveAsync(socket, ++_socketSerial, token);
                return true;
            }
            catch (Exception ex) when (ex is not OperationCanceledException || !token.IsCancellationRequested)
            {
                _skill._logger.LogWarning(ex, "Translation: cannot reach {Url}", options.RealtimeUrl);
                socket.Dispose();
                _socket = null;
                _retryAfter = DateTime.UtcNow.AddSeconds(10);
                return false;
            }
        }

        private async Task SendAsync(object message, CancellationToken token)
        {
            var socket = _socket;
            if (socket?.State != WebSocketState.Open) return;
            try
            {
                await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(message), WebSocketMessageType.Text, true, token);
            }
            catch (WebSocketException ex)
            {
                _skill._logger.LogDebug(ex, "Translation: send failed");
            }
        }

        private async Task ReceiveAsync(ClientWebSocket socket, int serial, CancellationToken token)
        {
            var buffer = new ArrayBufferWriter<byte>();
            try
            {
                while (socket.State == WebSocketState.Open)
                {
                    buffer.Clear();
                    ValueWebSocketReceiveResult result;
                    do
                    {
                        result = await socket.ReceiveAsync(buffer.GetMemory(8192), token);
                        buffer.Advance(result.Count);
                    } while (!result.EndOfMessage);
                    if (result.MessageType == WebSocketMessageType.Close) break;
                    HandleEvent(buffer.WrittenSpan, serial);
                }
            }
            catch (Exception ex) when (ex is OperationCanceledException or WebSocketException)
            {
            }
        }

        private void HandleEvent(ReadOnlySpan<byte> json, int serial)
        {
            using var doc = JsonDocument.Parse(json.ToArray());
            var root = doc.RootElement;
            switch (root.GetProperty("type").GetString())
            {
                case "transcription.segment":
                {
                    // Each partial is the whole sentence so far; the final one replaces them with the polished sentence.
                    var final = root.TryGetProperty("is_final", out var isFinal) && isFinal.GetBoolean();
                    var segment = root.TryGetProperty("segment_id", out var id) ? id.GetRawText() : "0";
                    var key = $"{_peerId}:{serial}:{segment}";
                    var text = root.GetProperty("text").GetString()?.Trim();
                    if (string.IsNullOrEmpty(text))
                    {
                        // Nothing final to say: settle the live line on what it last showed, if anything.
                        if (final && _liveText.TryRemove(key, out var last)) _skill._room.BroadcastLive(key, last, partial: false);
                        return;
                    }
                    var name = _skill._room.NameOf(_peerId);
                    if (name is null) return;
                    var line = $"{name}：{text}";
                    if (final) _liveText.TryRemove(key, out _);
                    else _liveText[key] = line;
                    _skill._room.BroadcastLive(key, line, partial: !final);
                    break;
                }
                case "error":
                    _skill._logger.LogWarning("Translation error for {PeerId}: {Error}", _peerId, root.GetProperty("error").GetRawText());
                    break;
            }
        }

        private async Task CloseSocketAsync()
        {
            var socket = _socket;
            _socket = null;
            if (socket is null) return;
            try
            {
                if (socket.State == WebSocketState.Open)
                {
                    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                    await socket.SendAsync(JsonSerializer.SerializeToUtf8Bytes(new { type = "transcription.done" }), WebSocketMessageType.Text, true, timeout.Token);
                    await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, null, timeout.Token);
                }
            }
            catch
            {
                // The server notices the dropped socket.
            }
            socket.Dispose();
            // Sentences cut off by the close keep what they last showed.
            foreach (var key in _liveText.Keys)
                if (_liveText.TryRemove(key, out var line)) _skill._room.BroadcastLive(key, line, partial: false);
        }

        private static double Rms(short[] frame)
        {
            double sum = 0;
            foreach (var s in frame) sum += s * (double)s;
            return Math.Sqrt(sum / frame.Length);
        }

        private static string Encode(List<short[]> frames)
        {
            var bytes = new byte[frames.Count * FrameSamples * 2];
            var offset = 0;
            foreach (var frame in frames)
            {
                Buffer.BlockCopy(frame, 0, bytes, offset, FrameSamples * 2);
                offset += FrameSamples * 2;
            }
            return Convert.ToBase64String(bytes);
        }

        public async ValueTask DisposeAsync()
        {
            _frames.Writer.TryComplete();
            _cts.Cancel();
            try
            {
                await _loop;
            }
            catch
            {
                // Already logged.
            }
            await CloseSocketAsync();
            _cts.Dispose();
        }
    }
}
