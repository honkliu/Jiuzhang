using System.Security.Cryptography;
using System.Text;
using KanKan.API.Options;

namespace KanKan.API.Services.RoomCall;

/// <summary>Shaped like the browser's RTCIceServer.</summary>
public sealed record RoomIceServer(IReadOnlyList<string> Urls, string Username, string Credential);

/// <summary>
/// Time-limited TURN credentials in coturn's <c>use-auth-secret</c> scheme: the username is
/// "expiry-unix-seconds:member" and the password is base64(HMAC-SHA1(secret, username)).
/// The secret never leaves the server.
/// </summary>
public static class TurnCredentials
{
    public static IReadOnlyList<RoomIceServer> For(RoomCallOptions options, string memberId, DateTimeOffset now)
    {
        if (options.TurnUrls.Length == 0 || string.IsNullOrEmpty(options.TurnSecret)) return Array.Empty<RoomIceServer>();

        var expiry = now.AddHours(Math.Max(1, options.TurnCredentialHours)).ToUnixTimeSeconds();
        var username = $"{expiry}:{memberId}";
        var credential = Convert.ToBase64String(
            HMACSHA1.HashData(Encoding.UTF8.GetBytes(options.TurnSecret), Encoding.UTF8.GetBytes(username)));
        return new[] { new RoomIceServer(options.TurnUrls, username, credential) };
    }
}
