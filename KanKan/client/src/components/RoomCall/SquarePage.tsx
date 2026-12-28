import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Button, CircularProgress, Paper, TextField, Typography } from '@mui/material';
import { alpha, type Theme } from '@mui/material/styles';
import { Videocam as VideocamIcon } from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import { generateRoomId, RoomCallError } from '@/lib/roomCall';
import { roomCall, useRoomCall } from '@/services/roomCall.service';

const BoxAny = Box as any;
const NAME_KEY = 'roomCallName';

const sanitize = (value: string, max: number) => value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, max);

const loadName = () => {
  try {
    return localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
};

const roomLink = (roomId: string, token: string, name = '') => {
  const query = new URLSearchParams({ room: roomId });
  if (token) query.set('token', token);
  if (name) query.set('name', name);
  return `/square?${query}`;
};

/** The name in the link, or the one this tab joined with before it was reloaded. */
const linkName = (params: URLSearchParams) =>
  (params.get('name') ?? (window.history.state as { name?: string } | null)?.name ?? '').trim().slice(0, 40);

/**
 * Standalone page (/square) where anyone can start or join a room call without an account.
 * `/square?room=…[&token=…][&name=…]` joins right away; the form and River both open that link.
 */
export const SquarePage: React.FC = () => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const [name, setName] = useState(() => linkName(params) || loadName());
  const [roomId, setRoomId] = useState(() => sanitize(params.get('room') ?? '', 6));
  const [token, setToken] = useState(() => sanitize(params.get('token') ?? '', 4));
  const [error, setError] = useState<string | null>(null);
  const busy = call.status === 'joining';
  const inCall = call.status === 'joined' || call.status === 'reconnecting';

  const openLink = () => {
    try {
      localStorage.setItem(NAME_KEY, name.trim());
    } catch {
      // storage may be unavailable
    }
    window.location.assign(roomLink(roomId || generateRoomId(), token, name.trim()));
  };

  useEffect(() => {
    if (!roomId || roomCall.getSnapshot().status !== 'idle') return;
    roomCall.join({ roomId, token, name: linkName(params) || 'Guest' }).catch((err) => {
      const code = err instanceof RoomCallError ? err.code : 'connection-failed';
      setError(t(`roomCall.error.${code}`));
    });
    // Only the link the page was opened with joins by itself, not what is typed later.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const wasInCall = useRef(false);
  useEffect(() => {
    if (call.status === 'joined' && call.roomId) {
      wasInCall.current = true;
      // The address bar is what people share, so it must not carry this person's name.
      window.history.replaceState({ name: call.selfName }, '', roomLink(call.roomId, call.token));
    } else if (call.status === 'idle' && wasInCall.current) {
      wasInCall.current = false;
      // After hanging up, a reload must not join again. A lost connection keeps the link for that.
      if (!call.endedReason) window.history.replaceState(null, '', '/square');
    }
  }, [call.status, call.roomId, call.token, call.selfName, call.endedReason]);

  const monoInput = (value: string) => ({
    spellCheck: false,
    style: value ? { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', letterSpacing: '0.04em' } : undefined,
  });
  // Hints inside the field stay smaller than typed text (which is 16px on phones to avoid iOS zoom).
  const hintSx = { '& .MuiInputBase-input::placeholder': { fontSize: 13 } };

  return (
    <BoxAny
      sx={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: { xs: 'flex-start', sm: 'center' },
        justifyContent: 'center',
        bgcolor: 'background.default',
        px: 2,
        py: { xs: 4, sm: 2 },
      }}
    >
      <Paper
        component="form"
        data-testid="square-form"
        elevation={0}
        onSubmit={(event: React.FormEvent) => {
          event.preventDefault();
          if (!busy && !inCall) openLink();
        }}
        sx={{
          width: '100%',
          maxWidth: 400,
          p: { xs: 2.5, sm: 3.5 },
          display: 'flex',
          flexDirection: 'column',
          gap: 2.5,
          borderRadius: '12px',
          border: '1px solid',
          borderColor: 'divider',
          boxShadow: 'none',
        }}
      >
        <BoxAny sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
          <BoxAny
            sx={{
              width: 36,
              height: 36,
              borderRadius: '8px',
              bgcolor: (theme: Theme) => alpha(theme.palette.primary.main, 0.1),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <VideocamIcon color="primary" sx={{ fontSize: 20 }} />
          </BoxAny>
          <Typography sx={{ fontSize: 18, fontWeight: 600, lineHeight: 1.3 }}>{t('roomCall.open')}</Typography>
        </BoxAny>
        <TextField
          fullWidth
          label={t('roomCall.name')}
          value={name}
          onChange={(event) => setName(event.target.value.slice(0, 40))}
          disabled={busy || inCall}
          inputProps={{ 'data-testid': 'square-name' }}
        />
        <TextField
          fullWidth
          label={t('roomCall.roomId')}
          placeholder={t('roomCall.roomPlaceholder')}
          value={roomId}
          onChange={(event) => setRoomId(sanitize(event.target.value, 6))}
          disabled={busy || inCall}
          inputProps={{ 'data-testid': 'square-room', ...monoInput(roomId) }}
          sx={hintSx}
        />
        <TextField
          fullWidth
          label={t('roomCall.token')}
          placeholder={t('roomCall.tokenPlaceholder')}
          value={token}
          onChange={(event) => setToken(sanitize(event.target.value, 4))}
          disabled={busy || inCall}
          inputProps={{ 'data-testid': 'square-token', ...monoInput(token) }}
          sx={hintSx}
        />
        {error && (
          <Alert severity="error" data-testid="square-error">
            {error}
          </Alert>
        )}
        <Button
          type="submit"
          variant="contained"
          size="large"
          disabled={busy || inCall}
          data-testid="square-join"
          startIcon={busy ? <CircularProgress size={16} color="inherit" /> : <VideocamIcon />}
        >
          {busy ? t('roomCall.joining') : t('roomCall.join')}
        </Button>
      </Paper>
    </BoxAny>
  );
};
