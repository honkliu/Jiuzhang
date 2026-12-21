using System.Net;
using KanKan.API.Options;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Extensions.Options;

namespace KanKan.API.Services.RoomAgent;

public static class RoomAgentErrors
{
    /// <summary>No skill is configured, so the agent would have nothing to do.</summary>
    public const string Unavailable = "agent-unavailable";

    /// <summary>The agent is already in <see cref="RoomAgentOptions.MaxRooms"/> rooms.</summary>
    public const string Busy = "agent-busy";

    public const string Failed = "agent-failed";
}

/// <summary>
/// Starts the room agent in a room when a member invites it, at most one agent per room and
/// <see cref="RoomAgentOptions.MaxRooms"/> rooms in all. The agent joins through this server's
/// own room hub, like a browser, and leaves by itself when the last person leaves.
/// </summary>
public sealed class RoomAgentManager : IAsyncDisposable
{
    private static readonly TimeSpan StartTimeout = TimeSpan.FromSeconds(15);

    private readonly RoomAgentOptions _options;
    private readonly RoomAgentIdentity _identity;
    private readonly IServer _server;
    private readonly ILoggerFactory _loggerFactory;
    private readonly ILogger _logger;
    private readonly object _lock = new();
    private readonly Dictionary<string, RoomAgentSession> _sessions = new(StringComparer.Ordinal);
    private readonly HashSet<string> _starting = new(StringComparer.Ordinal);

    public RoomAgentManager(IOptions<RoomAgentOptions> options, RoomAgentIdentity identity, IServer server, ILoggerFactory loggerFactory)
    {
        _options = options.Value;
        _identity = identity;
        _server = server;
        _loggerFactory = loggerFactory;
        _logger = loggerFactory.CreateLogger<RoomAgentManager>();
    }

    public bool Enabled => !string.IsNullOrWhiteSpace(_options.SimulMT.RealtimeUrl);

    /// <summary>Brings the agent into a room; returns an error code, or null when it is there.</summary>
    public async Task<string?> InviteAsync(string roomId, string token, CancellationToken cancellationToken)
    {
        if (!Enabled) return RoomAgentErrors.Unavailable;

        lock (_lock)
        {
            if (_sessions.ContainsKey(roomId) || _starting.Contains(roomId)) return null;
            if (_sessions.Count + _starting.Count >= Math.Max(1, _options.MaxRooms)) return RoomAgentErrors.Busy;
            _starting.Add(roomId);
        }

        RoomAgentSession? session = null;
        try
        {
            var logger = _loggerFactory.CreateLogger<RoomAgentSession>();
            session = new RoomAgentSession(roomId, token, _options.DisplayName, HubUrl(), _identity.Secret, BindAddress(),
                room => new IRoomAgentSkill[] { new TranslationSkill(room, _options.SimulMT, logger) },
                ended =>
                {
                    lock (_lock)
                    {
                        if (_sessions.TryGetValue(ended.RoomId, out var current) && current == ended) _sessions.Remove(ended.RoomId);
                    }
                },
                logger);

            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(StartTimeout);
            var error = await session.StartAsync(timeout.Token);
            if (error is not null)
            {
                _logger.LogWarning("Room agent could not join {RoomId}: {Error}", roomId, error);
                await session.DisposeAsync();
                return error;
            }

            lock (_lock) _sessions[roomId] = session;
            return null;
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Room agent could not start in {RoomId}", roomId);
            if (session is not null) await session.DisposeAsync();
            return RoomAgentErrors.Failed;
        }
        finally
        {
            lock (_lock) _starting.Remove(roomId);
        }
    }

    private string HubUrl()
    {
        if (!string.IsNullOrWhiteSpace(_options.HubUrl)) return _options.HubUrl;

        // This server's own hub: the first address Kestrel listens on, with a wildcard host made local.
        var address = _server.Features.Get<IServerAddressesFeature>()?.Addresses.FirstOrDefault()
            ?? throw new InvalidOperationException("The server has no listening address; set RoomAgent:HubUrl.");
        var uri = new UriBuilder(address.Replace("://+", "://localhost").Replace("://*", "://localhost"));
        if (uri.Host is "0.0.0.0" or "[::]" or "::") uri.Host = "localhost";
        uri.Path = "/hub/room";
        return uri.Uri.ToString();
    }

    private IPAddress? BindAddress() =>
        IPAddress.TryParse(_options.BindAddress, out var address) ? address : null;

    public async ValueTask DisposeAsync()
    {
        List<RoomAgentSession> sessions;
        lock (_lock) sessions = _sessions.Values.ToList();
        foreach (var session in sessions) await session.DisposeAsync();
    }
}
