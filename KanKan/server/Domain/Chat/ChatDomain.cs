using System.Text.RegularExpressions;

using KanKan.API.Domain;
using KanKan.API.Models.DTOs.Chat;
using KanKan.API.Models.Entities;

using ChatEntity = KanKan.API.Models.Entities.Chat;

namespace KanKan.API.Domain.Chat;

public static class ChatDomain
{
    public const string AgentUserId = "user_ai_wa";
    public const string AgentDisplayName = "River";
    public const string AgentEmail = "wa@assistant.local";
    public const string AgentHandle = "assistant_1003";
    public const string AgentAvatarUrl = "/zodiac/assistant.png";
    public const string AgentBio = "AI assistant";

    // Mirrors the web client: "/p ..." or "@name /p ...".
    private static readonly Regex ChatCommandPattern = new(@"^\s*(@\S+\s+)?/(w|wa|h|b|i|r|p|a|e)(\s|$)", RegexOptions.Compiled);

    public static bool IsChatCommand(string text) => ChatCommandPattern.IsMatch(text);

    public static User CreateAgentUser(DateTime? timestamp = null)
    {
        var now = timestamp ?? DateTime.UtcNow;
        var user = new User
        {
            Id = AgentUserId,
            CreatedAt = now
        };
        ApplyAgentUserDefaults(user, now);
        return user;
    }

    public static void ApplyAgentUserDefaults(User user, DateTime? timestamp = null)
    {
        var now = timestamp ?? DateTime.UtcNow;
        user.Type = "user";
        user.Email = AgentEmail;
        user.Domain = DomainRules.SuperDomain;
        user.EmailVerified = true;
        user.IsAdmin = false;
        user.IsDisabled = false;
        if (string.IsNullOrWhiteSpace(user.PasswordHash))
        {
            user.PasswordHash = BCrypt.Net.BCrypt.HashPassword(Guid.NewGuid().ToString());
        }
        user.Handle = AgentHandle;
        user.DisplayName = AgentDisplayName;
        user.AvatarUrl = AgentAvatarUrl;
        user.Gender = "male";
        user.Bio = AgentBio;
        user.IsOnline = true;
        if (user.LastSeen == default)
        {
            user.LastSeen = now;
        }
        if (user.CreatedAt == default)
        {
            user.CreatedAt = now;
        }
        user.UpdatedAt = now;
        user.Settings ??= new UserSettings();
        user.Settings.Privacy = "friends";
        user.Settings.Notifications = true;
        user.Settings.Language = "en";
        user.Settings.Theme = "light";
        user.RefreshTokens ??= new List<RefreshToken>();
    }

    public static bool IsAgentUserId(string? userId) =>
        string.Equals(userId, AgentUserId, StringComparison.Ordinal);

    public static IEnumerable<ChatParticipant> RealParticipants(IEnumerable<ChatParticipant> participants) =>
        participants.Where(p => !string.IsNullOrWhiteSpace(p.UserId) && !IsAgentUserId(p.UserId));

    public static IEnumerable<ChatParticipant> OtherRealParticipants(ChatEntity chat, string currentUserId) =>
        RealParticipants(chat.Participants).Where(p => !string.Equals(p.UserId, currentUserId, StringComparison.Ordinal));

    public static bool IsRealGroupChat(ChatEntity chat, string currentUserId) =>
        OtherRealParticipants(chat, currentUserId).Count() >= 2;

    public static ChatParticipant? GetDirectDisplayParticipant(ChatEntity chat, string currentUserId)
    {
        // Prefer the other real participant.
        var otherReal = OtherRealParticipants(chat, currentUserId).FirstOrDefault();
        if (otherReal != null) return otherReal;

        // Else prefer the assistant agent.
        var wa = chat.Participants.FirstOrDefault(p => IsAgentUserId(p.UserId) && p.UserId != currentUserId);
        if (wa != null) return wa;

        // Defensive fallback: any other participant.
        return chat.Participants.FirstOrDefault(p => p.UserId != currentUserId);
    }

    public static string BuildGroupFallbackName(ChatEntity chat, string currentUserId)
    {
        var names = chat.Participants
            .Where(p => p.UserId != currentUserId && !IsAgentUserId(p.UserId))
            .Select(p => p.DisplayName)
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .ToList();

        var shown = names.Take(4).ToList();
        var extra = names.Count - shown.Count;

        var displayName = string.Join(" · ", shown) + (extra > 0 ? $" +{extra}" : "");
        return string.IsNullOrWhiteSpace(displayName) ? "Group" : displayName;
    }

    public static string BuildGroupFallbackAvatar(ChatEntity chat, string currentUserId)
    {
        return chat.Participants
            .FirstOrDefault(p => p.UserId != currentUserId && !IsAgentUserId(p.UserId))?.AvatarUrl
            ?? chat.Participants.FirstOrDefault(p => p.UserId != currentUserId)?.AvatarUrl
            ?? string.Empty;
    }

    public static ChatDto ToChatDto(ChatEntity chat, string currentUserId, Func<string, bool> isUserOnline)
        => ToChatDto(chat, currentUserId, isUserOnline, null);

    public static ChatDto ToChatDto(ChatEntity chat, string currentUserId, Func<string, bool> isUserOnline, IReadOnlyDictionary<string, User>? liveUsers)
    {
        string ResolveAvatar(ChatParticipant p)
        {
            if (liveUsers != null && liveUsers.TryGetValue(p.UserId, out var u) && !string.IsNullOrWhiteSpace(u.AvatarUrl))
                return u.AvatarUrl;
            return p.AvatarUrl;
        }
        string ResolveGender(ChatParticipant p)
        {
            if (liveUsers != null && liveUsers.TryGetValue(p.UserId, out var u) && !string.IsNullOrWhiteSpace(u.Gender))
                return u.Gender;
            return p.Gender;
        }

        string displayName = chat.GroupName ?? string.Empty;
        string displayAvatar = chat.GroupAvatar ?? string.Empty;

        if (chat.ChatType == "direct")
        {
            var displayParticipant = GetDirectDisplayParticipant(chat, currentUserId);
            if (displayParticipant != null)
            {
                displayName = displayParticipant.DisplayName;
                displayAvatar = ResolveAvatar(displayParticipant);
            }
        }
        else
        {
            if (string.IsNullOrWhiteSpace(displayName))
            {
                displayName = BuildGroupFallbackName(chat, currentUserId);
            }

            if (string.IsNullOrWhiteSpace(displayAvatar))
            {
                displayAvatar = BuildGroupFallbackAvatar(chat, currentUserId);
            }
        }

        return new ChatDto
        {
            Id = chat.Id,
            ChatType = chat.ChatType,
            Name = displayName,
            Avatar = displayAvatar,
            AdminIds = chat.AdminIds ?? new List<string>(),
            Participants = chat.Participants.Select(p => new ParticipantDto
            {
                UserId = p.UserId,
                DisplayName = p.DisplayName,
                AvatarUrl = ResolveAvatar(p),
                Gender = ResolveGender(p),
                IsOnline = isUserOnline(p.UserId)
            }).ToList(),
            LastMessage = chat.LastMessage != null ? new LastMessageDto
            {
                Text = chat.LastMessage.Text,
                SenderId = chat.LastMessage.SenderId,
                SenderName = chat.LastMessage.SenderName,
                MessageType = chat.LastMessage.MessageType,
                Timestamp = chat.LastMessage.Timestamp
            } : null,
            UnreadCount = 0,
            CreatedAt = chat.CreatedAt,
            UpdatedAt = chat.UpdatedAt
        };
    }

    public static ChatEntity ToChat(ChatUser chatUser)
    {
        return new ChatEntity
        {
            Id = string.IsNullOrWhiteSpace(chatUser.ChatId) ? chatUser.Id : chatUser.ChatId,
            Type = "chat",
            Domain = chatUser.Domain,
            ChatType = chatUser.ChatType,
            Participants = chatUser.Participants ?? new List<ChatParticipant>(),
            GroupName = chatUser.GroupName,
            GroupAvatar = chatUser.GroupAvatar,
            AdminIds = chatUser.AdminIds ?? new List<string>(),
            LastMessage = chatUser.LastMessage,
            CreatedAt = chatUser.CreatedAt,
            UpdatedAt = chatUser.UpdatedAt
        };
    }
}
