using System.Security.Cryptography;
using System.Text;

namespace KanKan.API.Services.RoomAgent;

/// <summary>
/// A per-process secret the agent sends when it connects to the room hub, so the hub can mark it
/// as the agent. Nobody outside this process knows it.
/// </summary>
public sealed class RoomAgentIdentity
{
    public const string HeaderName = "X-Room-Agent";

    public string Secret { get; } = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));

    public bool IsAgent(HttpContext? context)
    {
        var value = context?.Request.Headers[HeaderName].ToString();
        return !string.IsNullOrEmpty(value)
            && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(value), Encoding.ASCII.GetBytes(Secret));
    }
}
