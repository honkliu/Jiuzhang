import React from 'react';
import {
  Box,
  List,
  ListItemButton,
  ListItemAvatar,
  ListItemText,
  Typography,
  Badge,
  IconButton,
  InputBase,
  SxProps,
  Theme,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import {
  Add as AddIcon,
  Search as SearchIcon,
  KeyboardDoubleArrowLeft as KeyboardDoubleArrowLeftIcon,
  Close as CloseIcon,
} from '@mui/icons-material';
import { useSelector, useDispatch } from 'react-redux';
import { RootState, AppDispatch } from '@/store';
import { setActiveChat, fetchMessages, clearUnread, removeChat } from '@/store/chatSlice';
import { chatService, Chat } from '@/services/chat.service';
import { GroupAvatar } from '@/components/Shared/GroupAvatar';
import { UserAvatar } from '@/components/Shared/UserAvatar';
import { ConfirmDialog } from '@/components/Shared/ConfirmDialog';
import {
  getDirectDisplayParticipant,
  getOtherRealParticipants,
  getRealParticipants,
  isRealGroupChat,
  WA_USER_ID,
} from '@/utils/chatParticipants';
import { useLanguage } from '@/i18n/LanguageContext';
import { chatSmallTextSize, chatTextSize } from './chatTheme';

// Work around TS2590 (“union type too complex”) from MUI Box typings in some TS versions.
const BoxAny = Box as any;

const sidebarHeaderActionButtonSx = {
  width: 32,
  height: 32,
  minWidth: 32,
  p: 0,
  borderRadius: '16px',
  color: 'text.primary',
  bgcolor: 'chat.pill',
};

interface ChatSidebarProps {
  onNewChat: () => void;
  onChatSelected?: (chat: Chat) => void;
  onCollapse?: () => void;
  sx?: SxProps<Theme>;
}

export const ChatSidebar: React.FC<ChatSidebarProps> = ({ onNewChat, onChatSelected, onCollapse, sx }) => {
  const theme = useTheme();
  const isCompact = useMediaQuery(theme.breakpoints.down('md'));
  const dispatch = useDispatch<AppDispatch>();
  const { chats, activeChat, loading } = useSelector((state: RootState) => state.chat);
  const { user } = useSelector((state: RootState) => state.auth);
  const { t } = useLanguage();
  const [searchQuery, setSearchQuery] = React.useState('');
  const [chatToClear, setChatToClear] = React.useState<Chat | null>(null);
  const lastTouchSelectRef = React.useRef(0);

  const filteredChats = chats.filter((chat) =>
    chat.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  const handleChatSelect = (chat: Chat) => {
    dispatch(setActiveChat(chat));
    dispatch(clearUnread({ chatId: chat.id }));
    dispatch(fetchMessages({ chatId: chat.id }));
    onChatSelected?.(chat);
  };

  const handleChatClick = (chat: Chat) => () => {
    if (Date.now() - lastTouchSelectRef.current < 500) return;
    handleChatSelect(chat);
  };

  const handleChatPointerUp = (chat: Chat) => (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType !== 'touch') return;
    lastTouchSelectRef.current = Date.now();
    handleChatSelect(chat);
  };

  const handleClearChat = async () => {
    if (!chatToClear) return;
    const chatId = chatToClear.id;
    await chatService.clearChat(chatId);
    dispatch(removeChat(chatId));
  };

  const getLocalizedParticipantName = (userId?: string, displayName?: string) => {
    return userId === WA_USER_ID ? t('Wa') : (displayName || '');
  };

  const getGroupParticipantsLine = (chat: Chat) => {
    const meId = user?.id;
    const realParticipants = getRealParticipants(chat.participants);
    const memberCount = realParticipants.length;
    const names = realParticipants
      .filter((p) => !meId || p.userId !== meId)
      .map((p) => p.displayName)
      .filter(Boolean);

    const shown = names.slice(0, 4);
    const extra = names.length - shown.length;
    const base = shown.join(' · ');
    const memberCountText = `${memberCount} ${t('chat.members')}`;

    if (!base) return memberCountText;

    return `${memberCountText} · ${base}${extra > 0 ? ` +${extra}` : ''}`;
  };

  const formatLastMessageTime = (timestamp: string) => {
    try {
      const dt = new Date(timestamp);
      const ms = Date.now() - dt.getTime();
      if (!Number.isFinite(ms) || ms < 0) return '';

      const totalMinutes = Math.floor(ms / 60000);
      if (totalMinutes < 1) return t('time.justNow');
      if (totalMinutes < 60) return `${totalMinutes} ${t('time.minute')}`;

      const totalHours = Math.floor(totalMinutes / 60);
      if (totalHours < 24) return `${totalHours} ${t('time.hour')}`;

      const totalDays = Math.floor(totalHours / 24);
      if (totalDays < 7) return `${totalDays} ${t('time.day')}`;

      const totalWeeks = Math.floor(totalDays / 7);
      if (totalWeeks < 52) return `${totalWeeks} ${t('time.week')}`;

      const totalYears = Math.max(1, Math.floor(totalDays / 365));
      return `${totalYears} ${t('time.year')}`;
    } catch {
      return '';
    }
  };

  return (
    <BoxAny
      sx={{
        display: 'flex',
        flexDirection: 'column',
        bgcolor: 'background.paper',
        height: '100%',
        minHeight: 0,
        ...sx,
      }}
    >
      {/* Header: search + actions in one row (WeChat / Feishu desktop style) */}
      <BoxAny
        sx={{
          display: 'flex',
          alignItems: 'center',
          gap: 1,
          height: 49,
          flexShrink: 0,
          px: 1.5,
        }}
      >
        <BoxAny
          sx={{
            display: 'flex',
            alignItems: 'center',
            gap: 0.75,
            flex: 1,
            minWidth: 0,
            height: 32,
            px: 1.5,
            boxSizing: 'border-box',
            borderRadius: '16px',
            border: '1px solid transparent',
            bgcolor: 'chat.pill',
            transition: 'border-color 120ms ease',
            '&:focus-within': { borderColor: 'primary.main' },
          }}
        >
          <SearchIcon sx={{ fontSize: 18, color: 'chat.faint', flexShrink: 0 }} />
          <InputBase
            fullWidth
            placeholder={t('chat.search')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            inputProps={{ 'aria-label': t('chat.search') }}
            sx={{ fontSize: chatTextSize, '& input': { p: 0 }, '& input::placeholder': { color: 'chat.faint', opacity: 1 } }}
          />
        </BoxAny>
        {onCollapse && !isCompact && (
          <IconButton onClick={onCollapse} title={t('nav.collapse')} size="small" sx={sidebarHeaderActionButtonSx}>
            <KeyboardDoubleArrowLeftIcon fontSize="small" />
          </IconButton>
        )}
        <IconButton
          onClick={onNewChat}
          title={t('nav.newChat')}
          size="small"
          sx={sidebarHeaderActionButtonSx}
        >
          <AddIcon fontSize="small" />
        </IconButton>
      </BoxAny>

      {/* Chat List */}
      <List sx={{ flexGrow: 1, overflow: 'auto', py: '2px' }}>
        {loading && chats.length === 0 ? (
          <BoxAny sx={{ p: 3, textAlign: 'center' }}>
            <Typography color="text.secondary">{t('chat.loading')}</Typography>
          </BoxAny>
        ) : filteredChats.length === 0 ? (
          <BoxAny sx={{ p: 3, textAlign: 'center' }}>
            <Typography color="text.secondary">
              {searchQuery ? t('chat.emptySearch') : t('chat.empty')}
            </Typography>
          </BoxAny>
        ) : (
          filteredChats.map((chat) => {
            const meId = user?.id;
            const isGroup = chat.chatType === 'group' || isRealGroupChat(chat, meId);
            const hasWa = (chat.participants || []).some((p) => p.userId === WA_USER_ID);
            const realParticipants = getRealParticipants(chat.participants);
            const isWaOnlyChat = !isGroup && hasWa && realParticipants.length <= 1;
            const showUnread = chat.unreadCount > 0 && !isWaOnlyChat;
            const directDisplayParticipant = isGroup ? undefined : getDirectDisplayParticipant(chat, user?.id);
            const displayChatName = directDisplayParticipant?.userId === WA_USER_ID
              ? t('Wa')
              : chat.name;
            const isActive = activeChat?.id === chat.id;

            return (
            <ListItemButton
              key={chat.id}
              selected={isActive}
              aria-current={isActive ? 'page' : undefined}
              onClick={handleChatClick(chat)}
              onPointerUp={handleChatPointerUp(chat)}
              sx={{
                width: 'calc(100% - 8px)',
                minHeight: 58,
                mx: '4px',
                px: 1,
                py: 0.75,
                borderRadius: '8px',
                position: 'relative',
                '&:hover, &.Mui-selected, &.Mui-selected:hover': { background: theme.palette.chat?.incoming },
                '& .chatRowActions': {
                  opacity: 0,
                  pointerEvents: 'none',
                  transition: 'opacity 120ms ease',
                  position: 'absolute',
                  right: 8,
                  top: '50%',
                  transform: 'translateY(-50%)',
                },
                '& .chatRowTime': { transition: 'opacity 120ms ease' },
                '&:hover .chatRowActions, &:focus-within .chatRowActions': {
                  opacity: 1,
                  pointerEvents: 'auto',
                },
                '&:hover .chatRowTime, &:focus-within .chatRowTime': {
                  opacity: 0,
                },
              }}
            >
              <ListItemAvatar sx={{ minWidth: 50 }}>
                <Badge
                  overlap="rectangular"
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                  variant="dot"
                  color="success"
                  invisible={
                    isGroup ||
                    !chat.participants.some(
                      (p) => p.userId !== user?.id && p.userId !== WA_USER_ID && p.isOnline
                    )
                  }
                >
                  {isGroup ? (
                    <GroupAvatar
                      size={40}
                      sx={{ borderRadius: '8px' }}
                      members={(() => {
                        const others = getOtherRealParticipants(chat, meId);
                        const source = others.length > 0 ? others : chat.participants.filter((p) => p.userId !== WA_USER_ID);
                        return source.map((p) => ({
                          avatarUrl: p.avatarUrl,
                          gender: p.gender,
                          displayName: p.displayName,
                        }));
                      })()}
                    />
                  ) : (
                    (() => {
                      const m = directDisplayParticipant;
                      return (
                        <UserAvatar
                          src={m?.avatarUrl}
                          gender={m?.gender}
                          fallbackText={getLocalizedParticipantName(m?.userId, m?.displayName) || displayChatName}
                          variant="rounded"
                          sx={{
                            width: 40,
                            height: 40,
                            borderRadius: '8px',
                            '& .MuiAvatar-img': { borderRadius: '8px' },
                          }}
                        />
                      );
                    })()
                  )}
                </Badge>
              </ListItemAvatar>
              <ListItemText
                sx={{ my: 0, minWidth: 0 }}
                disableTypography
                primary={
                  <BoxAny sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 1 }}>
                    <Typography
                      variant="subtitle2"
                      noWrap
                      sx={{
                        minWidth: 0,
                        flex: 1,
                        fontSize: chatTextSize,
                        fontWeight: 400,
                        color: isActive ? 'primary.main' : 'text.primary',
                      }}
                    >
                      {displayChatName}
                    </Typography>
                    <BoxAny sx={{ position: 'relative', flexShrink: 0, display: 'flex', alignItems: 'center' }}>
                      {chat.lastMessage && (
                        <Typography
                          className="chatRowTime"
                          variant="caption"
                          color="text.secondary"
                          sx={{
                            fontSize: chatSmallTextSize,
                            whiteSpace: 'nowrap',
                            fontVariantNumeric: 'tabular-nums',
                          }}
                          title={chat.lastMessage.timestamp}
                        >
                          {formatLastMessageTime(chat.lastMessage.timestamp)}
                        </Typography>
                      )}
                    </BoxAny>
                  </BoxAny>
                }
                secondary={isGroup || showUnread ? (
                  <BoxAny sx={{ display: 'flex', alignItems: 'center', gap: 1, minHeight: 18 }}>
                    <Typography
                      variant="caption"
                      color="text.secondary"
                      noWrap
                      sx={{ flex: 1, minWidth: 0, fontSize: chatSmallTextSize }}
                    >
                      {isGroup ? getGroupParticipantsLine(chat) : null}
                    </Typography>
                    {showUnread && (
                      <BoxAny
                        sx={{
                          minWidth: 18,
                          height: 18,
                          px: 0.625,
                          borderRadius: 9,
                          bgcolor: 'error.main',
                          color: 'error.contrastText',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: '0.6875rem',
                          fontWeight: 700,
                          lineHeight: 1,
                          letterSpacing: 0,
                          flexShrink: 0,
                        }}
                        title={`${chat.unreadCount} ${t('chat.message.unread')}`}
                      >
                        {chat.unreadCount > 99 ? '99+' : chat.unreadCount}
                      </BoxAny>
                    )}
                  </BoxAny>
                ) : null}
              />
              <BoxAny className="chatRowActions" sx={{ display: 'flex', alignItems: 'center' }}>
                <IconButton
                  size="small"
                  title={t('chat.clear')}
                  aria-label={t('chat.clear')}
                  onPointerUp={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setChatToClear(chat);
                  }}
                  sx={{ bgcolor: 'background.paper', '&:hover': { bgcolor: 'background.paper' } }}
                >
                  <CloseIcon fontSize="small" />
                </IconButton>
              </BoxAny>
            </ListItemButton>
            );
          })
        )}
      </List>
      <ConfirmDialog
        open={!!chatToClear}
        title={t('chat.clear')}
        description={chatToClear ? `${chatToClear.name}\n\n${t('chat.clearConfirm')}` : ''}
        confirmLabel={t('chat.clear')}
        failureMessage={t('chat.clearFailed')}
        onConfirm={handleClearChat}
        onClose={() => setChatToClear(null)}
      />
    </BoxAny>
  );
};
