using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;
using System.Security.Claims;
using System.Text;
using System.Text.RegularExpressions;
using KanKan.API.Domain;
using KanKan.API.Domain.Chat;
using KanKan.API.Models.DTOs.Chat;
using KanKan.API.Models.Entities;
using KanKan.API.Models.DTOs.Notification;
using KanKan.API.Repositories.Interfaces;
using KanKan.API.Services;
using KanKan.API.Services.Implementations;
using KanKan.API.Services.Interfaces;

namespace KanKan.API.Hubs;

[Authorize]
public class ChatHub : Hub
{
    private readonly IChatRepository _chatRepository;
    private readonly IChatUserRepository _chatUserRepository;
    private readonly IMessageRepository _messageRepository;
    private readonly IUserRepository _userRepository;
    private readonly INotificationRepository _notificationRepository;
    private readonly OpenAiAgentService _chatService;
    private readonly SemanticKernelAgentService _agentService;
    private readonly IAvatarService _avatarService;
    private readonly IContactRepository _contactRepository;
    private readonly ILogger<ChatHub> _logger;

    // Track online users: UserId -> ConnectionIds
    private static readonly Dictionary<string, HashSet<string>> _onlineUsers = new();
    private static readonly object _lock = new();

    // Track agent mode per chat: chatId -> "chat" | "agent"
    private static readonly System.Collections.Concurrent.ConcurrentDictionary<string, string> _chatModes = new();

    public static string GetChatMode(string chatId) =>
        _chatModes.TryGetValue(chatId, out var m) ? m : "chat";

    public ChatHub(
        IChatRepository chatRepository,
        IChatUserRepository chatUserRepository,
        IMessageRepository messageRepository,
        IUserRepository userRepository,
        INotificationRepository notificationRepository,
        OpenAiAgentService chatService,
        SemanticKernelAgentService agentService,
        IAvatarService avatarService,
        IContactRepository contactRepository,
        ILogger<ChatHub> logger)
    {
        _chatRepository = chatRepository;
        _chatUserRepository = chatUserRepository;
        _messageRepository = messageRepository;
        _userRepository = userRepository;
        _notificationRepository = notificationRepository;
        _chatService = chatService;
        _agentService = agentService;
        _avatarService = avatarService;
        _contactRepository = contactRepository;
        _logger = logger;
    }

    private static string? ExtractAvatarImageId(string? avatarUrl)
    {
        if (string.IsNullOrWhiteSpace(avatarUrl))
        {
            return null;
        }

        try
        {
            var uri = new Uri(avatarUrl, UriKind.RelativeOrAbsolute);
            var path = uri.IsAbsoluteUri ? uri.AbsolutePath : uri.OriginalString;
            var match = Regex.Match(path, @"/api/avatar/image/([^/?#]+)", RegexOptions.IgnoreCase);
            return match.Success ? match.Groups[1].Value : null;
        }
        catch
        {
            return null;
        }
    }

    public override async Task OnConnectedAsync()
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (!string.IsNullOrEmpty(userId))
        {
            var isFirstConnection = false;
            List<string> connectionIds;
            lock (_lock)
            {
                if (!_onlineUsers.TryGetValue(userId, out var connections))
                {
                    connections = new HashSet<string>(StringComparer.Ordinal);
                    _onlineUsers[userId] = connections;
                }

                isFirstConnection = connections.Count == 0;
                connections.Add(Context.ConnectionId);
                connectionIds = connections.ToList();
            }

            _logger.LogWarning(
                "User {UserId} connections={Count} ids=[{Ids}]",
                userId,
                connectionIds.Count,
                string.Join(' ', connectionIds));

            if (isFirstConnection)
            {
                // Update user online status
                var user = await _userRepository.GetByIdAsync(userId);
                if (user != null)
                {
                    user.IsOnline = true;
                    user.LastSeen = DateTime.UtcNow;
                    await _userRepository.UpdateAsync(user);
                }
            }

            // Join all user's chat rooms
            var chatUsers = await _chatUserRepository.GetUserChatsAsync(userId, includeHidden: true);
            if (chatUsers.Count == 0)
            {
                var chats = await _chatRepository.GetUserChatsAsync(userId);
                foreach (var chat in chats)
                {
                    await UpsertChatUsersFromChatAsync(chat);
                }
                chatUsers = await _chatUserRepository.GetUserChatsAsync(userId, includeHidden: true);
            }
            foreach (var chatUser in chatUsers)
            {
                if (!string.IsNullOrWhiteSpace(chatUser.ChatId))
                {
                    await Groups.AddToGroupAsync(Context.ConnectionId, chatUser.ChatId);
                }
            }

            if (isFirstConnection)
            {
                // Notify contacts that user is online
                await Clients.Others.SendAsync("UserOnline", userId);
            }

            _logger.LogInformation("User {UserId} connected with connection {ConnectionId}", userId, Context.ConnectionId);
        }

        await base.OnConnectedAsync();
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (!string.IsNullOrEmpty(userId))
        {
            var isLastConnection = false;
            List<string> connectionIds = new();
            lock (_lock)
            {
                if (_onlineUsers.TryGetValue(userId, out var connections))
                {
                    connections.Remove(Context.ConnectionId);
                    if (connections.Count == 0)
                    {
                        _onlineUsers.Remove(userId);
                        isLastConnection = true;
                        connectionIds = new List<string>();
                    }
                    else
                    {
                        connectionIds = connections.ToList();
                    }
                }
            }

            _logger.LogWarning(
                "User {UserId} connections={Count} ids=[{Ids}]",
                userId,
                connectionIds.Count,
                string.Join(' ', connectionIds));

            if (isLastConnection)
            {
                // Update user offline status
                var user = await _userRepository.GetByIdAsync(userId);
                if (user != null)
                {
                    user.IsOnline = false;
                    user.LastSeen = DateTime.UtcNow;
                    await _userRepository.UpdateAsync(user);
                }

                // Notify contacts that user is offline
                await Clients.Others.SendAsync("UserOffline", userId);
            }

            _logger.LogInformation("User {UserId} disconnected", userId);
        }

        await base.OnDisconnectedAsync(exception);
    }

    public async Task JoinChat(string chatId)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        // Verify user is a participant
        var chat = await _chatRepository.GetByIdAsync(chatId);
        if (chat == null || !chat.Participants.Any(p => p.UserId == userId))
        {
            await Clients.Caller.SendAsync("Error", "You are not a member of this chat");
            return;
        }

        await Groups.AddToGroupAsync(Context.ConnectionId, chatId);
        _logger.LogInformation("User {UserId} joined chat {ChatId}", userId, chatId);
    }

    public async Task LeaveChat(string chatId)
    {
        await Groups.RemoveFromGroupAsync(Context.ConnectionId, chatId);

        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        _logger.LogInformation("User {UserId} left chat {ChatId}", userId, chatId);
    }

    public async Task SendMessage(SendMessageDto message)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        var userName = Context.User?.FindFirst(ClaimTypes.Name)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        // Verify user is a participant
        var chat = await _chatRepository.GetByIdAsync(message.ChatId);
        if (chat == null || !chat.Participants.Any(p => p.UserId == userId))
        {
            await Clients.Caller.SendAsync("Error", "You are not a member of this chat");
            return;
        }

        // Friendship check for direct chats
        if (chat.ChatType == "direct")
        {
            var other = chat.Participants.FirstOrDefault(p => p.UserId != userId);
            if (other != null && other.UserId != ChatDomain.AgentUserId)
            {
                var contact = await _contactRepository.GetByUserAndContactAsync(userId, other.UserId);
                if (contact == null || contact.Status != "accepted")
                {
                    await Clients.Caller.SendAsync("Error", "Direct chats require friendship");
                    return;
                }
            }
        }

        // Get user for avatar
        var user = await _userRepository.GetByIdAsync(userId);

        var senderAvatarUrl = user?.AvatarUrl ?? "";
        var avatarIdFromUrl = ExtractAvatarImageId(senderAvatarUrl);
        var avatarIdForLookup = !string.IsNullOrWhiteSpace(avatarIdFromUrl)
            ? avatarIdFromUrl
            : user?.AvatarImageId;
        var (sourceAvatarId, avatarEmotion) = await _avatarService.GetSourceAvatarAndEmotionAsync(avatarIdForLookup);

        // Create message entity
        var newMessage = new Models.Entities.Message
        {
            Id = $"msg_{Guid.NewGuid()}",
            ChatId = message.ChatId,
            SenderId = userId,
            SenderName = userName ?? "Unknown",
            SenderAvatar = senderAvatarUrl,
            SenderAvatarSourceId = sourceAvatarId,
            SenderAvatarEmotion = avatarEmotion,
            MessageType = message.MessageType ?? "text",
            Content = new Models.Entities.MessageContent
            {
                Text = message.Text,
                MediaUrl = message.MediaUrl,
                ThumbnailUrl = message.ThumbnailUrl,
                Duration = message.Duration,
                FileName = message.FileName,
                FileSize = message.FileSize
            },
            ReplyTo = message.ReplyTo,
            Timestamp = DateTime.UtcNow,
            DeliveredTo = new List<string>(),
            ReadBy = new List<string>(),
            Reactions = new Dictionary<string, string>(),
            IsDeleted = false
        };

        // Save to database
        await _messageRepository.CreateAsync(newMessage);

        // Create per-user notifications only for offline recipients
        var recipientIds = chat.Participants
            .Select(p => p.UserId)
            .Where(id => !string.IsNullOrWhiteSpace(id) && id != userId)
            .Distinct()
            .ToList();

        foreach (var recipientId in recipientIds)
        {
            if (IsUserOnline(recipientId))
                continue;

            var notif = new Notification
            {
                Id = $"notif_{recipientId}_{newMessage.Id}",
                UserId = recipientId,
                Category = "message",
                ChatId = chat.Id,
                MessageId = newMessage.Id,
                EntityId = newMessage.Id,
                Title = newMessage.SenderName,
                Body = newMessage.Content.Text ?? "[Media]",
                IsRead = false,
                CreatedAt = DateTime.UtcNow,
                Ttl = 60 * 60 * 24 * 30
            };

            await _notificationRepository.CreateAsync(notif);
            await Clients.User(recipientId).SendAsync("NotificationCreated", new NotificationDto
            {
                Id = notif.Id,
                Category = notif.Category,
                ChatId = notif.ChatId,
                MessageId = notif.MessageId,
                Title = notif.Title,
                Body = notif.Body,
                IsRead = notif.IsRead,
                CreatedAt = notif.CreatedAt,
                ReadAt = notif.ReadAt
            });
        }

        // Update chat's last message
        chat.LastMessage = new Models.Entities.ChatLastMessage
        {
            Text = message.Text ?? GetMessagePreviewText(message.MessageType),
            SenderId = userId,
            SenderName = userName ?? "Unknown",
            MessageType = message.MessageType ?? "text",
            Timestamp = DateTime.UtcNow
        };
        chat.UpdatedAt = DateTime.UtcNow;
        await _chatRepository.UpdateAsync(chat);

        // New activity should bring a hidden conversation back for recipients.
        var unhiddenRecipientIds = new List<string>();
        foreach (var participant in chat.Participants.Where(p => p.UserId != userId))
        {
            if (!participant.IsHidden)
                continue;

            await _chatRepository.SetHiddenAsync(chat.Id, participant.UserId, isHidden: false);
            participant.IsHidden = false;
            unhiddenRecipientIds.Add(participant.UserId);

            await Clients.User(participant.UserId)
                .SendAsync("ChatCreated", ChatDomain.ToChatDto(chat, participant.UserId, IsUserOnline));
        }

            await UpsertChatUsersFromChatAsync(chat);

        // Create response DTO
        var messageResponse = new MessageDto
        {
            Id = newMessage.Id,
            ChatId = newMessage.ChatId,
            ClientRequestId = message.ClientRequestId,
            SenderId = newMessage.SenderId,
            SenderName = newMessage.SenderName,
            SenderAvatar = newMessage.SenderAvatar,
            SenderAvatarSourceId = newMessage.SenderAvatarSourceId,
            SenderAvatarEmotion = newMessage.SenderAvatarEmotion,
            SenderGender = user?.Gender ?? "male",
            MessageType = newMessage.MessageType,
            Text = newMessage.Content.Text,
            MediaUrl = newMessage.Content.MediaUrl,
            ThumbnailUrl = newMessage.Content.ThumbnailUrl,
            Duration = newMessage.Content.Duration,
            FileName = newMessage.Content.FileName,
            FileSize = newMessage.Content.FileSize,
            ReplyTo = newMessage.ReplyTo,
            Timestamp = newMessage.Timestamp,
            DeliveredTo = newMessage.DeliveredTo,
            ReadBy = newMessage.ReadBy,
            Reactions = newMessage.Reactions
        };

        // Deliver message to all participants regardless of current group membership.
        var messageRecipientIds = chat.Participants
            .Select(p => p.UserId)
            .Where(id => !string.IsNullOrWhiteSpace(id))
            .Distinct()
            .ToList();
        await Clients.Users(messageRecipientIds).SendAsync("ReceiveMessage", messageResponse);

        _logger.LogInformation("Message sent to chat {ChatId} by user {UserId}", message.ChatId, userId);

        // Add participants based on @mentions (e.g., @carol)
        await TryAddMentionedParticipantsAsync(chat, newMessage, userId);

        // AI agent response if mentioned
        if (ShouldTriggerAgent(chat, newMessage))
        {
            await EnsureAgentParticipantAsync(chat);

            if (!newMessage.ReadBy.Contains(ChatDomain.AgentUserId))
            {
                newMessage.ReadBy.Add(ChatDomain.AgentUserId);
                await _messageRepository.UpdateAsync(newMessage);
                await Clients.Group(chat.Id).SendAsync("MessageRead", chat.Id, newMessage.Id, ChatDomain.AgentUserId);
            }

            var agentMessageId = $"msg_{Guid.NewGuid()}";
            var agentUser = await _userRepository.GetByIdAsync(ChatDomain.AgentUserId);
            var agentAvatar = agentUser?.AvatarUrl ?? string.Empty;
            var agentGender = agentUser?.Gender ?? "male";

            await Clients.Group(chat.Id).SendAsync("AgentMessageStart", new
            {
                id = agentMessageId,
                chatId = chat.Id,
                senderId = ChatDomain.AgentUserId,
                senderName = ChatDomain.AgentDisplayName,
                senderAvatar = agentAvatar,
                senderGender = agentGender,
                messageType = "text",
                text = "",
                timestamp = DateTime.UtcNow,
                deliveredTo = new List<string>(),
                readBy = new List<string>(),
                reactions = new Dictionary<string, string>(),
                isDeleted = false
            });

            // Select service based on chat mode
            var mode = _chatModes.TryGetValue(chat.Id, out var m) ? m : "chat";
            IAgentService activeService = mode == "agent" ? _agentService : _chatService;

            var fullText = new StringBuilder();
            try
            {
                await foreach (var chunk in activeService.StreamReplyAsync(chat.Id, await BuildAgentPromptAsync(newMessage), await BuildHistoryAsync(chat.Id)))
                {
                    fullText.Append(chunk);
                    await Clients.Group(chat.Id).SendAsync("AgentMessageChunk", chat.Id, agentMessageId, chunk);
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Agent streaming failed for chat {ChatId}", chat.Id);
                fullText.Append("Sorry, I'm having trouble responding right now.");
            }

            var reply = fullText.ToString();
            if (!string.IsNullOrWhiteSpace(reply))
            {
                var agentMessage = new Models.Entities.Message
                {
                    Id = agentMessageId,
                    ChatId = chat.Id,
                    SenderId = ChatDomain.AgentUserId,
                    SenderName = ChatDomain.AgentDisplayName,
                    SenderAvatar = agentAvatar,
                    MessageType = "text",
                    Content = new Models.Entities.MessageContent { Text = reply },
                    Timestamp = DateTime.UtcNow,
                    DeliveredTo = new List<string>(),
                    ReadBy = new List<string>(),
                    Reactions = new Dictionary<string, string>(),
                    IsDeleted = false
                };

                await _messageRepository.CreateAsync(agentMessage);

                chat.LastMessage = new Models.Entities.ChatLastMessage
                {
                    Text = reply,
                    SenderId = ChatDomain.AgentUserId,
                    SenderName = ChatDomain.AgentDisplayName,
                    MessageType = "text",
                    Timestamp = DateTime.UtcNow
                };
                chat.UpdatedAt = DateTime.UtcNow;
                await _chatRepository.UpdateAsync(chat);
                await UpsertChatUsersFromChatAsync(chat);

                await Clients.Group(chat.Id).SendAsync("AgentMessageComplete", chat.Id, agentMessageId, reply);
            }
        }
    }

    public async Task SetMode(string chatId, string mode)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        if (string.IsNullOrEmpty(userId)) return;

        var normalised = mode == "agent" ? "agent" : "chat";
        _chatModes[chatId] = normalised;
        _logger.LogInformation("Chat {ChatId} mode set to {Mode} by {UserId}", chatId, normalised, userId);
        await Clients.Group(chatId).SendAsync("ModeChanged", chatId, normalised);
    }

    public async Task TypingIndicator(string chatId, bool isTyping)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        var userName = Context.User?.FindFirst(ClaimTypes.Name)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        await Clients.OthersInGroup(chatId).SendAsync("UserTyping", chatId, userId, userName, isTyping);
    }

    public async Task DraftChanged(string chatId, string text)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;
        var userName = Context.User?.FindFirst(ClaimTypes.Name)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        await Clients.OthersInGroup(chatId).SendAsync("DraftChanged", chatId, userId, userName, text);
    }

    public async Task MessageDelivered(string chatId, string messageId)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        var message = await _messageRepository.GetByIdAsync(messageId, chatId);
        if (message != null && !message.DeliveredTo.Contains(userId))
        {
            message.DeliveredTo.Add(userId);
            await _messageRepository.UpdateAsync(message);

            await Clients.Group(chatId).SendAsync("MessageDelivered", chatId, messageId, userId);
        }
    }

    public async Task MessageRead(string chatId, string messageId)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        var message = await _messageRepository.GetByIdAsync(messageId, chatId);
        if (message != null && !message.ReadBy.Contains(userId))
        {
            message.ReadBy.Add(userId);
            await _messageRepository.UpdateAsync(message);

            // Mark the message notification as read for this user, if it exists.
            await _notificationRepository.MarkReadAsync(userId, $"notif_{userId}_{messageId}");

            await Clients.Group(chatId).SendAsync("MessageRead", chatId, messageId, userId);
        }
    }

    public async Task AddReaction(string chatId, string messageId, string emoji)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        var message = await _messageRepository.GetByIdAsync(messageId, chatId);
        if (message != null)
        {
            message.Reactions[userId] = emoji;
            await _messageRepository.UpdateAsync(message);

            await Clients.Group(chatId).SendAsync("ReactionAdded", messageId, userId, emoji);
        }
    }

    public async Task RemoveReaction(string chatId, string messageId)
    {
        var userId = Context.User?.FindFirst(ClaimTypes.NameIdentifier)?.Value;

        if (string.IsNullOrEmpty(userId))
            return;

        var message = await _messageRepository.GetByIdAsync(messageId, chatId);
        if (message != null && message.Reactions.ContainsKey(userId))
        {
            message.Reactions.Remove(userId);
            await _messageRepository.UpdateAsync(message);

            await Clients.Group(chatId).SendAsync("ReactionRemoved", messageId, userId);
        }
    }

    // Helper to check if a user is online
    public static bool IsUserOnline(string userId)
    {
        lock (_lock)
        {
            return _onlineUsers.TryGetValue(userId, out var connections) && connections.Count > 0;
        }
    }

    // Helper to get online users
    public static IEnumerable<string> GetOnlineUsers()
    {
        lock (_lock)
        {
            return _onlineUsers.Keys.ToList();
        }
    }

    private static bool ShouldTriggerAgent(Models.Entities.Chat chat, Models.Entities.Message message)
    {
        if (message.SenderId == ChatDomain.AgentUserId)
            return false;

        if (message.MessageType != "text" || string.IsNullOrWhiteSpace(message.Content.Text))
            return false;

        if (ChatDomain.IsChatCommand(message.Content.Text))
            return false;

        if (IsDirectChatWithAgent(chat))
            return true;

        return message.Content.Text.Contains("@@", StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsDirectChatWithAgent(Models.Entities.Chat chat)
    {
        return chat.ChatType == "direct" &&
            chat.Participants.Count == 2 &&
            chat.Participants.Any(p => p.UserId == ChatDomain.AgentUserId);
    }

    private async Task EnsureAgentParticipantAsync(Models.Entities.Chat chat)
    {
        if (chat.Participants.Any(p => p.UserId == ChatDomain.AgentUserId))
            return;

        var agent = await GetAgentUserAsync();
        if (agent == null)
        {
            _logger.LogWarning("Assistant user {AgentUserId} is missing; skipping agent participant add for chat {ChatId}.", ChatDomain.AgentUserId, chat.Id);
            return;
        }

        chat.Participants.Add(new Models.Entities.ChatParticipant
        {
            UserId = agent.Id,
            DisplayName = agent.DisplayName,
            AvatarUrl = agent.AvatarUrl ?? string.Empty,
            JoinedAt = DateTime.UtcNow
        });
        chat.UpdatedAt = DateTime.UtcNow;
        await _chatRepository.UpdateAsync(chat);
        await UpsertChatUsersFromChatAsync(chat);
    }

    private async Task<Models.Entities.User?> GetAgentUserAsync()
    {
        return await _userRepository.GetByIdAsync(ChatDomain.AgentUserId)
            ?? await _userRepository.GetByEmailAsync(ChatDomain.AgentEmail);
    }

    private static async Task<string> BuildAgentPromptAsync(Models.Entities.Message message)
    {
        var cleaned = message.Content.Text ?? string.Empty;
        cleaned = cleaned.Replace("@@", "", StringComparison.OrdinalIgnoreCase).Trim();
        if (string.IsNullOrWhiteSpace(cleaned))
            cleaned = message.Content.Text ?? string.Empty;

        return await Task.FromResult(cleaned);
    }

    private async Task<List<(string SenderName, string Message)>> BuildHistoryAsync(string chatId)
    {
        var historyMessages = await _messageRepository.GetChatMessagesAsync(chatId, 10);
        return historyMessages
            .Where(m => !m.IsDeleted)
            .Select(m => (m.SenderName, m.Content.Text ?? string.Empty))
            .Where(h => !string.IsNullOrWhiteSpace(h.Item2))
            .ToList();
    }

    private static string GetMessagePreviewText(string? messageType)
    {
        return messageType switch
        {
            "image" => "[Image]",
            "video" => "[Video]",
            "voice" => "[Voice]",
            "file" => "[File]",
            _ => "[Message]"
        };
    }

    private async Task TryAddMentionedParticipantsAsync(Models.Entities.Chat chat, Models.Entities.Message message, string currentUserId)
    {
        if (message.MessageType != "text" || string.IsNullOrWhiteSpace(message.Content?.Text))
            return;

        var mentionNames = ExtractMentions(message.Content.Text).ToList();
        if (mentionNames.Count == 0)
            return;

        var addedUsers = new List<Models.Entities.User>();

        foreach (var mention in mentionNames)
        {
            var candidates = await _userRepository.SearchUsersAsync(mention, currentUserId, 10);
            var match = candidates.FirstOrDefault(u =>
                string.Equals(u.DisplayName, mention, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(u.Handle, mention, StringComparison.OrdinalIgnoreCase) ||
                string.Equals(u.Email.Split('@')[0], mention, StringComparison.OrdinalIgnoreCase));

            var userToAdd = match ?? candidates.FirstOrDefault();
            if (userToAdd == null)
                continue;

            if (chat.Participants.Any(p => p.UserId == userToAdd.Id))
                continue;

            chat.Participants.Add(new Models.Entities.ChatParticipant
            {
                UserId = userToAdd.Id,
                DisplayName = userToAdd.DisplayName,
                AvatarUrl = userToAdd.AvatarUrl ?? string.Empty,
                JoinedAt = DateTime.UtcNow
            });
            addedUsers.Add(userToAdd);
        }

        if (addedUsers.Count == 0)
            return;

        if (chat.ChatType == "direct")
        {
            // Wa can be present in a 1–1 chat, but is not counted as a participant.
            // Convert a direct chat into a group when any real participant besides the current user is added.
            var realOtherCount = chat.Participants.Count(p =>
                p.UserId != currentUserId &&
                p.UserId != ChatDomain.AgentUserId &&
                !string.IsNullOrWhiteSpace(p.UserId));

            if (realOtherCount >= 1)
            {
                chat.ChatType = "group";
                if (chat.AdminIds == null || chat.AdminIds.Count == 0)
                {
                    chat.AdminIds = new List<string> { currentUserId };
                }
                if (string.IsNullOrWhiteSpace(chat.GroupName))
                {
                    chat.GroupName = BuildGroupName(chat.Participants);
                }
            }
        }

        chat.UpdatedAt = DateTime.UtcNow;
        await _chatRepository.UpdateAsync(chat);
        await UpsertChatUsersFromChatAsync(chat);

        await Clients.Group(chat.Id)
            .SendAsync("ChatUpdated", ChatDomain.ToChatDto(chat, currentUserId, IsUserOnline));

        await Clients.Group(chat.Id)
            .SendAsync("ParticipantsAdded", chat.Id, addedUsers.Select(u => u.Id).ToList());

        foreach (var user in addedUsers)
        {
            await Clients.User(user.Id)
                .SendAsync("ChatCreated", ChatDomain.ToChatDto(chat, user.Id, IsUserOnline));
        }
    }

    private static IEnumerable<string> ExtractMentions(string text)
    {
        if (string.IsNullOrWhiteSpace(text))
            return Enumerable.Empty<string>();

        var matches = Regex.Matches(text, "@([A-Za-z0-9_.-]+)");
        return matches.Select(m => m.Groups[1].Value).Where(m => !string.IsNullOrWhiteSpace(m)).Distinct();
    }

    private static string BuildGroupName(IEnumerable<Models.Entities.ChatParticipant> participants)
    {
        var names = participants
            .Where(p => p.UserId != ChatDomain.AgentUserId)
            .Select(p => p.DisplayName)
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .Distinct()
            .Take(3)
            .ToList();

        if (names.Count == 0)
            return "Group Chat";

        var baseName = string.Join(", ", names);
        if (participants.Count(p => p.UserId != ChatDomain.AgentUserId) > names.Count)
            baseName += " +";

        return baseName;
    }

    private static List<Models.Entities.ChatParticipant> CloneParticipants(IEnumerable<Models.Entities.ChatParticipant> participants)
    {
        return participants.Select(p => new Models.Entities.ChatParticipant
        {
            UserId = p.UserId,
            DisplayName = p.DisplayName,
            AvatarUrl = p.AvatarUrl,
            Gender = p.Gender,
            JoinedAt = p.JoinedAt,
            IsHidden = p.IsHidden,
            ClearedAt = p.ClearedAt
        }).ToList();
    }

    private static ChatUser BuildChatUser(Models.Entities.Chat chat, Models.Entities.ChatParticipant participant)
    {
        return new ChatUser
        {
            Id = chat.Id,
            ChatId = chat.Id,
            UserId = participant.UserId,
            ChatType = chat.ChatType,
            Participants = CloneParticipants(chat.Participants),
            GroupName = chat.GroupName,
            GroupAvatar = chat.GroupAvatar,
            AdminIds = chat.AdminIds ?? new List<string>(),
            LastMessage = chat.LastMessage,
            IsHidden = participant.IsHidden,
            ClearedAt = participant.ClearedAt,
            CreatedAt = chat.CreatedAt,
            UpdatedAt = chat.UpdatedAt
        };
    }

    private async Task UpsertChatUsersFromChatAsync(Models.Entities.Chat chat)
    {
        var chatUsers = chat.Participants
            .Where(p => !string.IsNullOrWhiteSpace(p.UserId))
            .Select(p => BuildChatUser(chat, p))
            .ToList();

        await _chatUserRepository.UpsertManyAsync(chatUsers);
    }

}
