import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Button, IconButton, Paper, Tooltip, Typography } from '@mui/material';
import { Close as CloseIcon } from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import type { Message } from '@/services/chat.service';
import { StaticTheme } from '@/skins/StaticTheme';
import { MessageBubble } from './MessageBubble';
import { messageTheme } from './chatTheme';

// Work around TS2590 ("union type too complex") from MUI Box typings in some TS versions.
const BoxAny = Box as any;

const getMessageImageUrl = (message?: Message) => {
  if (!message || message.messageType !== 'image') return '';
  const content = (message as Message & {
    content?: { mediaUrl?: string; thumbnailUrl?: string };
  }).content;
  return message.mediaUrl || message.thumbnailUrl || content?.mediaUrl || content?.thumbnailUrl || '';
};

/** Scrollable panel of past messages, shared by the 3D and 4D rooms. */
export const MessageHistory: React.FC<{
  messages: Message[];
  meId?: string;
  mentionableNames: string[];
  hasOlderMessages: boolean;
  onLoadOlderMessages: () => Promise<boolean>;
  onGenerateFromText?: (selectedText: string) => Promise<void>;
  imageGroups?: Array<{ sourceUrl: string; messageId: string; canEdit: boolean }>;
  imageGroupIndexByUrl?: Record<string, number>;
  mediaReferenceNumberByMessageId?: Record<string, number>;
  onClose: () => void;
}> = ({
  messages,
  meId,
  mentionableNames,
  hasOlderMessages,
  onLoadOlderMessages,
  onGenerateFromText,
  imageGroups,
  imageGroupIndexByUrl,
  mediaReferenceNumberByMessageId,
  onClose,
}) => {
  const { language, t } = useLanguage();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const restoreScrollRef = useRef<{ height: number; top: number } | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const imageGallery = useMemo(() => imageGroups?.map((group) => group.sourceUrl), [imageGroups]);

  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const restoreScroll = restoreScrollRef.current;
    if (restoreScroll) {
      restoreScrollRef.current = null;
      container.scrollTop = container.scrollHeight - restoreScroll.height + restoreScroll.top;
    } else {
      container.scrollTop = container.scrollHeight;
    }
  }, [messages.length]);

  const loadOlder = async () => {
    const container = scrollRef.current;
    if (!container || loadingOlder) return;
    restoreScrollRef.current = { height: container.scrollHeight, top: container.scrollTop };
    setLoadingOlder(true);
    try {
      const loaded = await onLoadOlderMessages();
      if (!loaded) restoreScrollRef.current = null;
    } catch (error) {
      restoreScrollRef.current = null;
      console.error('Failed to load older messages:', error);
    } finally {
      setLoadingOlder(false);
    }
  };

  return (
    <Paper variant="outlined" sx={{
      position: 'absolute', zIndex: 40,
      top: { xs: 0, sm: 12 }, right: { xs: 0, sm: 12 },
      bottom: { xs: 0, sm: 12 }, left: { xs: 0, sm: 'auto' },
      width: { sm: 360 }, height: { xs: '100%', sm: 'auto' },
      display: 'flex', flexDirection: 'column', overflow: 'hidden',
      borderRadius: { xs: 0, sm: 1 },
      bgcolor: 'background.paper', color: 'text.primary', borderColor: 'divider',
    }}>
      <BoxAny sx={{
        minHeight: 40, px: 1.25, display: 'flex', alignItems: 'center',
        bgcolor: 'background.paper', borderBottom: '1px solid', borderColor: 'divider',
      }}>
        <Typography sx={{ flex: 1, fontSize: 13, fontWeight: 700 }}>{t('chat.room.history')}</Typography>
        <Tooltip title={t('chat.room.closeHistory')}>
          <IconButton size="small" onClick={onClose} aria-label={t('chat.room.closeHistory')}>
            <CloseIcon fontSize="small" />
          </IconButton>
        </Tooltip>
      </BoxAny>
      <BoxAny ref={scrollRef} sx={{
        flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'hidden',
        px: { xs: 0.9, sm: 1.8 }, py: 1.8,
        scrollbarWidth: 'none',
        msOverflowStyle: 'none',
        '&::-webkit-scrollbar': { display: 'none' },
      }}>
        {hasOlderMessages && (
          <BoxAny sx={{ pb: 1.5, textAlign: 'center' }}>
            <Button size="small" variant="outlined" disabled={loadingOlder} onClick={loadOlder}>
              {loadingOlder ? t('common.loading') : t('chat.room.loadEarlier')}
            </Button>
          </BoxAny>
        )}
        {messages.length === 0 ? (
          <Typography sx={{ py: 3, textAlign: 'center', color: 'text.secondary', fontSize: 12 }}>
            {t('chat.noMessagesShort')}
          </Typography>
        ) : <StaticTheme theme={messageTheme}>{messages.map((message, index) => {
          const previousMessage = index > 0 ? messages[index - 1] : null;
          const imageUrl = getMessageImageUrl(message);
          const messageDate = new Date(message.timestamp);
          const previousTime = previousMessage ? new Date(previousMessage.timestamp).getTime() : 0;
          let timeSeparator: string | null = null;

          if (!previousMessage || messageDate.getTime() - previousTime >= 5 * 60 * 1000) {
            const now = new Date();
            const yesterday = new Date(now);
            yesterday.setDate(yesterday.getDate() - 1);
            const time = messageDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
            if (messageDate.toDateString() === now.toDateString()) {
              timeSeparator = time;
            } else if (messageDate.toDateString() === yesterday.toDateString()) {
              timeSeparator = language === 'zh' ? `昨天 ${time}` : `Yesterday ${time}`;
            } else {
              timeSeparator = language === 'zh'
                ? `${messageDate.getMonth() + 1}月${messageDate.getDate()}日 ${time}`
                : `${messageDate.toLocaleDateString('en', { month: 'short', day: 'numeric' })} ${time}`;
            }
          }

          return (
            <MessageBubble
              key={message.id}
              message={message}
              isOwn={message.senderId === meId}
              showAvatar={!previousMessage || previousMessage.senderId !== message.senderId}
              layout="history"
              timeSeparator={timeSeparator}
              mentionableNames={mentionableNames}
              onGenerateFromText={onGenerateFromText}
              imageGallery={imageGallery}
              imageIndex={imageUrl ? imageGroupIndexByUrl?.[imageUrl] : undefined}
              imageGroups={imageGroups}
              imageGroupIndex={imageUrl ? imageGroupIndexByUrl?.[imageUrl] : undefined}
              mediaReferenceNumber={mediaReferenceNumberByMessageId?.[message.id]}
            />
          );
        })}</StaticTheme>}
      </BoxAny>
    </Paper>
  );
};
