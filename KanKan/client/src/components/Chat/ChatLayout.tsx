import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Box, GlobalStyles, IconButton, ThemeProvider, useMediaQuery, useTheme } from '@mui/material';
import { KeyboardDoubleArrowRight as KeyboardDoubleArrowRightIcon } from '@mui/icons-material';
import { useDispatch, useSelector } from 'react-redux';
import { ChatSidebar } from './ChatSidebar';
import { ChatWindow } from './ChatWindow';
import { NewChatDialog } from './NewChatDialog';
import { createChatTheme, messageColorVariables } from './chatTheme';
import { useSkin } from '@/skins/SkinContext';
import { signalRService } from '@/services/signalr.service';
import { isBackgroundDraft, receiveBackgroundDraft } from './ChatRoom4D';
import { RootState, AppDispatch } from '@/store';
import { AppHeader } from '@/components/Shared/AppHeader';
import { useLanguage } from '@/i18n/LanguageContext';
import {
  fetchChats,
  fetchMessages,
  addMessage,
  addChat,
  updateChat,
  incrementUnread,
  clearUnread,
  setActiveChat,
  setTypingUser,
  updateUserOnlineStatus,
  upsertParticipantProfile,
  markMessageDelivered,
  markMessageRead,
  startAgentMessage,
  appendAgentMessageChunk,
  finalizeAgentMessage,
  setDraft,
  clearDraftForUser,
} from '@/store/chatSlice';
import { addNotification, fetchUnreadNotificationCount } from '@/store/notificationsSlice';
import { chatService } from '@/services/chat.service';

// Work around TS2590 (“union type too complex”) from MUI Box typings in some TS versions.
const BoxAny = Box as any;
const CHAT_LAYOUT_STATE_KEY = 'kankan.chat.layoutState';
/** Below this window width the chat list and the chat take turns instead of sitting side by side. */
const SPLIT_VIEW_MIN_WIDTH = 640;

function readSavedActiveChatId() {
  try {
    const raw = window.localStorage.getItem(CHAT_LAYOUT_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { activeChatId?: unknown };
    return typeof parsed.activeChatId === 'string' ? parsed.activeChatId : null;
  } catch { return null; }
}

function writeSavedActiveChatId(activeChatId: string | null) {
  try { window.localStorage.setItem(CHAT_LAYOUT_STATE_KEY, JSON.stringify({ activeChatId })); } catch {}
}

export const ChatLayout: React.FC = () => {
  const theme = useTheme();
  const { skin } = useSkin();
  const chatTheme = useMemo(() => createChatTheme(skin), [skin]);
  // On :root because the image preview is drawn outside the message list.
  const messageColorStyles = useMemo(() => ({ ':root': messageColorVariables(chatTheme) }), [chatTheme]);
  const isMobile = useMediaQuery(theme.breakpoints.down('sm'));
  // noSsr: read the real width on the first render so mobile never restores the last chat by mistake.
  const isCompact = useMediaQuery(theme.breakpoints.down(SPLIT_VIEW_MIN_WIDTH), { noSsr: true });
  const dispatch = useDispatch<AppDispatch>();
  const { activeChat, chats } = useSelector((state: RootState) => state.chat);
  const myUserId = useSelector((state: RootState) => state.auth.user?.id);
  const { t } = useLanguage();
  // The user's own choice in the side-by-side view; a narrow window never changes it.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [listOpenInCompact, setListOpenInCompact] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);

  const activeChatIdRef = useRef<string | null>(null);
  const myUserIdRef = useRef<string | null>(null);
  const chatIdsRef = useRef<Set<string>>(new Set());
  const inFlightChatFetchRef = useRef<Set<string>>(new Set());
  const agentChunkBufferRef = useRef<Map<string, string>>(new Map());
  const agentChunkFlushTimerRef = useRef<number | null>(null);
  const savedActiveChatIdRef = useRef<string | null>(readSavedActiveChatId());
  const restoredActiveChatRef = useRef(false);

  useEffect(() => {
    activeChatIdRef.current = activeChat?.id ?? null;
  }, [activeChat?.id]);

  useEffect(() => {
    myUserIdRef.current = myUserId ?? null;
  }, [myUserId]);

  useEffect(() => {
    chatIdsRef.current = new Set(chats.map((c) => c.id));
  }, [chats]);

  useEffect(() => {
    if (activeChat?.id) writeSavedActiveChatId(activeChat.id);
  }, [activeChat?.id]);

  useEffect(() => {
    // Mobile starts on the chat list; only desktop restores the last open chat.
    if (isCompact || restoredActiveChatRef.current || activeChat || chats.length === 0) return;
    const savedChatId = savedActiveChatIdRef.current;
    if (!savedChatId) return;
    const savedChat = chats.find((chat) => chat.id === savedChatId);
    if (!savedChat) return;
    restoredActiveChatRef.current = true;
    dispatch(setActiveChat(savedChat));
    dispatch(clearUnread({ chatId: savedChat.id }));
    dispatch(fetchMessages({ chatId: savedChat.id }));
  }, [isCompact, activeChat, chats, dispatch]);

  useEffect(() => {
    // Fetch chats on mount
    dispatch(fetchChats());
    dispatch(fetchUnreadNotificationCount());

    // Connect to SignalR
    const connectSignalR = async () => {
      try {
        await signalRService.connect();
        dispatch(fetchChats());
      } catch (error) {
        console.error('Failed to connect to SignalR:', error);
      }
    };

    connectSignalR();

    // Set up SignalR event handlers
    const unsubMessage = signalRService.onMessage((message) => {
      dispatch(clearDraftForUser({ chatId: message.chatId, userId: message.senderId }));
      dispatch(addMessage(message));

      // New message indicator: increment unread for inactive chats.
      const activeChatId = activeChatIdRef.current;
      const currentUserId = myUserIdRef.current;
      if (message.chatId !== activeChatId && message.senderId !== currentUserId) {
        if (chatIdsRef.current.has(message.chatId)) {
          dispatch(incrementUnread({ chatId: message.chatId, by: 1 }));
          return;
        }

        if (inFlightChatFetchRef.current.has(message.chatId)) return;
        inFlightChatFetchRef.current.add(message.chatId);

        void (async () => {
          try {
            const chat = await chatService.getChat(message.chatId);
            dispatch(addChat(chat));
            dispatch(incrementUnread({ chatId: message.chatId, by: 1 }));
          } catch (error) {
            console.error('Failed to fetch chat for incoming message:', error);
            dispatch(fetchChats());
          } finally {
            inFlightChatFetchRef.current.delete(message.chatId);
          }
        })();
      }
    });

    const unsubTyping = signalRService.onTyping((chatId, userId, userName, isTyping) => {
      dispatch(setTypingUser({ chatId, userId, userName, isTyping }));
    });

    const unsubOnline = signalRService.onUserOnline((userId) => {
      dispatch(updateUserOnlineStatus({ userId, isOnline: true }));
    });

    const unsubOffline = signalRService.onUserOffline((userId) => {
      dispatch(updateUserOnlineStatus({ userId, isOnline: false }));
    });

    const unsubChatCreated = signalRService.onChatCreated((chat) => {
      dispatch(addChat(chat));
    });

    const unsubChatUpdated = signalRService.onChatUpdated((chat) => {
      dispatch(updateChat(chat));
    });

    const unsubDelivered = signalRService.onMessageDelivered((chatId, messageId, userId) => {
      dispatch(markMessageDelivered({ chatId, messageId, userId }));
    });

    const unsubRead = signalRService.onMessageRead((chatId, messageId, userId) => {
      dispatch(markMessageRead({ chatId, messageId, userId }));
    });

    const unsubNotification = signalRService.onNotificationCreated((notification) => {
      dispatch(addNotification(notification));
    });

    const unsubUserUpdated = signalRService.onUserUpdated((updated) => {
      dispatch(
        upsertParticipantProfile({
          userId: updated.userId,
          displayName: updated.displayName,
          avatarUrl: updated.avatarUrl,
          gender: updated.gender,
        })
      );
    });
    const unsubAgentStart = signalRService.onAgentMessageStart((message) => {
      dispatch(startAgentMessage(message));

      const activeChatId = activeChatIdRef.current;
      const currentUserId = myUserIdRef.current;
      if (message.chatId !== activeChatId && message.senderId !== currentUserId) {
        if (chatIdsRef.current.has(message.chatId)) {
          dispatch(incrementUnread({ chatId: message.chatId, by: 1 }));
          return;
        }

        if (inFlightChatFetchRef.current.has(message.chatId)) return;
        inFlightChatFetchRef.current.add(message.chatId);

        void (async () => {
          try {
            const chat = await chatService.getChat(message.chatId);
            dispatch(addChat(chat));
            dispatch(incrementUnread({ chatId: message.chatId, by: 1 }));
          } catch (error) {
            console.error('Failed to fetch chat for incoming agent message:', error);
            dispatch(fetchChats());
          } finally {
            inFlightChatFetchRef.current.delete(message.chatId);
          }
        })();
      }
    });

    const flushAgentChunks = () => {
      if (agentChunkFlushTimerRef.current) {
        window.clearTimeout(agentChunkFlushTimerRef.current);
        agentChunkFlushTimerRef.current = null;
      }

      if (agentChunkBufferRef.current.size === 0) return;

      agentChunkBufferRef.current.forEach((bufferedChunk, key) => {
        const [bufferChatId, bufferMessageId] = key.split(':');
        if (!bufferChatId || !bufferMessageId) return;
        dispatch(appendAgentMessageChunk({
          chatId: bufferChatId,
          messageId: bufferMessageId,
          chunk: bufferedChunk,
        }));
      });

      agentChunkBufferRef.current.clear();
    };

    const unsubAgentChunk = signalRService.onAgentMessageChunk((chatId, messageId, chunk) => {
      const key = `${chatId}:${messageId}`;
      const existing = agentChunkBufferRef.current.get(key) || '';
      agentChunkBufferRef.current.set(key, `${existing}${chunk}`);

      if (!agentChunkFlushTimerRef.current) {
        agentChunkFlushTimerRef.current = window.setTimeout(flushAgentChunks, 120);
      }
    });

    const unsubAgentComplete = signalRService.onAgentMessageComplete((chatId, messageId, fullText) => {
      const key = `${chatId}:${messageId}`;
      if (agentChunkBufferRef.current.has(key)) {
        flushAgentChunks();
      }
      dispatch(finalizeAgentMessage({ chatId, messageId, fullText }));
    });

    const unsubDraft = signalRService.onDraftChanged((chatId, userId, userName, text) => {
      if (userId === myUserIdRef.current) return;
      // A comic scene pushed over the draft channel, not something the other person is typing.
      if (isBackgroundDraft(text)) {
        receiveBackgroundDraft(chatId, text);
        return;
      }
      dispatch(setDraft({ chatId, userId, userName, text }));
    });

    // Cleanup
    return () => {
      unsubMessage();
      unsubTyping();
      unsubOnline();
      unsubOffline();
      unsubChatCreated();
      unsubChatUpdated();
      unsubDelivered();
      unsubRead();
      unsubNotification();
      unsubAgentStart();
      unsubAgentChunk();
      unsubAgentComplete();
      unsubDraft();
      unsubUserUpdated();
      if (agentChunkFlushTimerRef.current) {
        window.clearTimeout(agentChunkFlushTimerRef.current);
        agentChunkFlushTimerRef.current = null;
      }
      agentChunkBufferRef.current.clear();
      signalRService.disconnect();
    };
  }, [dispatch]);

  // The compact view shows the open chat unless the user went back to the list.
  // Depend on the id only: chat metadata refreshes replace the object and must not fold the list again.
  const activeChatId = activeChat?.id;
  useEffect(() => {
    setListOpenInCompact(false);
  }, [isCompact, activeChatId]);
  const showSidebar = isCompact ? listOpenInCompact || !activeChatId : !sidebarCollapsed;

  const appHeaderHeight = 56;
  const panelSx = isMobile ? null : { borderRadius: '12px', overflow: 'hidden' };

  // iOS Safari keeps 100dvh at full height when the keyboard opens and scrolls the page up instead.
  // On touch devices, size the chat to the visible area above the keyboard and keep the page unscrolled.
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia('(hover: none) and (pointer: coarse)').matches) return;
    const root = document.documentElement;
    const sync = () => {
      // Pinch zoom also shrinks the visual viewport; only follow it at normal scale.
      if (viewport.scale > 1.01) {
        root.style.removeProperty('--app-height');
        return;
      }
      root.style.setProperty('--app-height', `${Math.round(viewport.height)}px`);
      if (window.scrollY !== 0 || viewport.offsetTop !== 0) window.scrollTo(0, 0);
    };
    sync();
    viewport.addEventListener('resize', sync);
    viewport.addEventListener('scroll', sync);
    return () => {
      viewport.removeEventListener('resize', sync);
      viewport.removeEventListener('scroll', sync);
      root.style.removeProperty('--app-height');
    };
  }, []);

  return (
    <BoxAny
      sx={{
        display: 'flex',
        flexDirection: 'column',
        height: 'var(--app-height, 100dvh)',
        overflow: 'hidden',
      }}
    >
      <AppHeader />
      <GlobalStyles styles={messageColorStyles} />
      <ThemeProvider theme={chatTheme}>
      <BoxAny
        sx={{
          display: 'flex',
          height: `calc(var(--app-height, 100dvh) - ${appHeaderHeight}px - env(safe-area-inset-top))`,
          mt: {
            xs: `calc(${appHeaderHeight}px + env(safe-area-inset-top))`,
            sm: `calc(${appHeaderHeight}px + env(safe-area-inset-top))`,
          },
          boxSizing: 'border-box',
          ...(isMobile ? null : { gap: '8px', p: '8px' }),
          bgcolor: 'background.default',
          color: 'text.primary',
          fontFamily: 'fontFamily',
          fontWeight: 400,
          overflow: 'hidden',
          minHeight: 0,
        }}
      >
        {/* Sidebar - Chat List */}
        {showSidebar ? (
          <ChatSidebar
            onNewChat={() => setNewChatOpen(true)}
            onChatSelected={() => setListOpenInCompact(false)}
            onCollapse={isCompact ? undefined : () => setSidebarCollapsed(true)}
            sx={{
              width: isCompact ? '100%' : 'clamp(200px, 30vw, 280px)',
              flexShrink: 0,
              height: '100%',
              minHeight: 0,
              ...panelSx,
            }}
          />
        ) : !isCompact ? (
          // Collapsed rail (desktop): keep expand control on the left.
          <BoxAny
            sx={{
              width: 48,
              flexShrink: 0,
              height: '100%',
              minHeight: 0,
              ...panelSx,
              bgcolor: 'background.paper',
              display: 'flex',
              alignItems: 'flex-start',
              justifyContent: 'center',
              pt: 1,
            }}
          >
            <IconButton onClick={() => setSidebarCollapsed(false)} title={t('chat.sidebarExpand')} size="small">
              <KeyboardDoubleArrowRightIcon />
            </IconButton>
          </BoxAny>
        ) : null}

        {/* Main Chat Window */}
        {(!isCompact || !showSidebar) && (
          <ChatWindow
            onBack={isCompact ? () => setListOpenInCompact(true) : undefined}
            sx={{ flexGrow: 1, minWidth: 0, minHeight: 0, height: '100%', ...panelSx }}
          />
        )}

        {/* New Chat Dialog */}
        <NewChatDialog
          open={newChatOpen}
          onClose={() => setNewChatOpen(false)}
        />
      </BoxAny>
      </ThemeProvider>
    </BoxAny>
  );
};
