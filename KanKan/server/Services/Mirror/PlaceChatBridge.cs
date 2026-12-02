using KanKan.API.Domain;
using KanKan.API.Domain.Chat;
using KanKan.API.Hubs;
using KanKan.API.Models.DTOs.Chat;
using KanKan.API.Models.Entities;
using KanKan.API.Models.Entities.Mirror;
using KanKan.API.Repositories.Interfaces;
using Microsoft.AspNetCore.SignalR;

namespace KanKan.API.Services.Mirror;

/// <summary>
/// Bridges a room conversation to the normal KanKan direct chat. Talking inside a place never creates a
/// second inbox: it posts a real message through the same repositories ChatHub uses, so both people see
/// it in their KanKan conversation, and it records a <see cref="PlaceMessage"/> row so the room can later
/// show exactly what was said while both were standing there.
/// </summary>
public sealed class PlaceChatBridge(
    IChatRepository chats,
    IChatUserRepository chatUsers,
    IMessageRepository messages,
    IUserRepository users,
    IHubContext<ChatHub> chatHub,
    ILogger<PlaceChatBridge> logger)
{
    public sealed record Posted(string ChatId, string MessageId);

    /// <summary>Posts into the pair's direct chat, creating the chat on first use and unhiding it.</summary>
    public async Task<Posted> SendAsync(Guid placeId, string senderId, string recipientId, string body, CancellationToken ct = default)
    {
        var sender = await users.GetByIdAsync(senderId)
                     ?? throw new InvalidOperationException("Unknown sender.");
        var recipient = await users.GetByIdAsync(recipientId)
                        ?? throw new InvalidOperationException("Unknown recipient.");

        var chat = await chats.GetDirectChatAsync(senderId, recipientId)
                   ?? await CreateDirectChatAsync(sender, recipient, ct);

        var participant = chat.Participants.FirstOrDefault(p => p.UserId == recipientId);
        if (participant is { IsHidden: true })
        {
            await chats.SetHiddenAsync(chat.Id, recipientId, isHidden: false);
            participant.IsHidden = false;
            await chatHub.Clients.User(recipientId)
                .SendAsync("ChatCreated", ChatDomain.ToChatDto(chat, recipientId, ChatHub.IsUserOnline), ct);
        }

        var now = DateTime.UtcNow;
        var message = new Message
        {
            Id = $"msg_{Guid.NewGuid()}",
            ChatId = chat.Id,
            SenderId = senderId,
            SenderName = sender.DisplayName,
            SenderAvatar = sender.AvatarUrl ?? "",
            MessageType = "text",
            Content = new MessageContent { Text = body },
            Timestamp = now,
            DeliveredTo = new List<string>(),
            ReadBy = new List<string>(),
            Reactions = new Dictionary<string, string>(),
            IsDeleted = false,
        };
        await messages.CreateAsync(message);

        chat.LastMessage = new ChatLastMessage
        {
            Text = body,
            SenderId = senderId,
            SenderName = sender.DisplayName,
            MessageType = "text",
            Timestamp = now,
        };
        chat.UpdatedAt = now;
        await chats.UpdateAsync(chat);

        // The chat list reads per-user summaries, so keep them in step with the chat itself.
        await chatUsers.UpsertManyAsync(chat.Participants
            .Where(p => !string.IsNullOrWhiteSpace(p.UserId))
            .Select(p => BuildChatUser(chat, p)));

        // The recipient's KanKan window updates exactly as if the message had been typed there.
        var dto = new MessageDto
        {
            Id = message.Id,
            ChatId = chat.Id,
            SenderId = senderId,
            SenderName = sender.DisplayName,
            SenderAvatar = sender.AvatarUrl ?? "",
            SenderGender = sender.Gender,
            MessageType = "text",
            Text = body,
            Timestamp = now,
            DeliveredTo = message.DeliveredTo,
            ReadBy = message.ReadBy,
            Reactions = message.Reactions,
        };
        await chatHub.Clients.Users(chat.Participants.Select(p => p.UserId).Distinct())
            .SendAsync("ReceiveMessage", dto, ct);

        return new Posted(chat.Id, message.Id);
    }

    private async Task<Chat> CreateDirectChatAsync(User sender, User recipient, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        ChatParticipant Participant(User u) => new()
        {
            UserId = u.Id,
            DisplayName = u.DisplayName,
            AvatarUrl = u.AvatarUrl ?? "",
            Gender = u.Gender,
            JoinedAt = now,
        };

        var chat = new Chat
        {
            Id = $"chat_{Guid.NewGuid()}",
            Domain = DomainRules.GetDomain(sender.Email),
            ChatType = "direct",
            Participants = [Participant(sender), Participant(recipient)],
            AdminIds = new List<string>(),
            CreatedAt = now,
            UpdatedAt = now,
        };
        await chats.CreateAsync(chat);

        await chatUsers.UpsertManyAsync(chat.Participants
            .Where(p => !string.IsNullOrWhiteSpace(p.UserId))
            .Select(p => BuildChatUser(chat, p)));

        foreach (var userId in chat.Participants.Select(p => p.UserId))
        {
            await chatHub.Clients.User(userId)
                .SendAsync("ChatCreated", ChatDomain.ToChatDto(chat, userId, ChatHub.IsUserOnline), ct);
        }

        logger.LogInformation("Mirror of Life opened direct chat {ChatId}", chat.Id);
        return chat;
    }

    private static ChatUser BuildChatUser(Chat chat, ChatParticipant participant) => new()
    {
        Id = chat.Id,
        ChatId = chat.Id,
        UserId = participant.UserId,
        Domain = chat.Domain,
        ChatType = chat.ChatType,
        Participants = chat.Participants.ToList(),
        GroupName = chat.GroupName,
        GroupAvatar = chat.GroupAvatar,
        AdminIds = chat.AdminIds ?? new List<string>(),
        LastMessage = chat.LastMessage,
        IsHidden = participant.IsHidden,
        ClearedAt = participant.ClearedAt,
        CreatedAt = chat.CreatedAt,
        UpdatedAt = chat.UpdatedAt,
    };
}