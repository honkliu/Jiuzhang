import React, { useState } from 'react';
import { Alert, Box, Button, Paper, TextField, Typography } from '@mui/material';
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

/** Standalone page (/square) where anyone can start or join a room call without an account. */
export const SquarePage: React.FC = () => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [params] = useState(() => new URLSearchParams(window.location.search));
  const [name, setName] = useState(loadName);
  const [roomId, setRoomId] = useState(() => sanitize(params.get('room') ?? '', 6));
  const [token, setToken] = useState(() => sanitize(params.get('token') ?? '', 4));
  const [error, setError] = useState<string | null>(null);
  const busy = call.status === 'joining';
  const inCall = call.status === 'joined' || call.status === 'reconnecting';

  const join = async () => {
    const id = roomId || generateRoomId();
    setRoomId(id);
    setError(null);
    try {
      localStorage.setItem(NAME_KEY, name.trim());
    } catch {
      // storage may be unavailable
    }
    try {
      await roomCall.join({ roomId: id, token, name: name.trim() || 'Guest' });
      // The address bar becomes a link others can open to join the same room.
      window.history.replaceState(null, '', `/square?room=${id}${token ? `&token=${token}` : ''}`);
    } catch (err) {
      const code = err instanceof RoomCallError ? err.code : 'connection-failed';
      setError(t(`roomCall.error.${code}`));
    }
  };

  return (
    <BoxAny sx={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', bgcolor: 'grey.100', p: 2 }}>
      <Paper
        component="form"
        data-testid="square-form"
        onSubmit={(event: React.FormEvent) => {
          event.preventDefault();
          if (!busy && !inCall) void join();
        }}
        sx={{ width: '100%', maxWidth: 360, p: 3, display: 'flex', flexDirection: 'column', gap: 2 }}
      >
        <BoxAny sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
          <VideocamIcon color="primary" />
          <Typography variant="h6">{t('roomCall.open')}</Typography>
        </BoxAny>
        <Typography variant="body2" color="text.secondary">
          {t('roomCall.joinHint')}
        </Typography>
        <TextField
          label={t('roomCall.name')}
          value={name}
          onChange={(event) => setName(event.target.value.slice(0, 40))}
          disabled={busy || inCall}
          size="small"
          inputProps={{ 'data-testid': 'square-name' }}
        />
        <TextField
          label={t('roomCall.roomId')}
          value={roomId}
          onChange={(event) => setRoomId(sanitize(event.target.value, 6))}
          disabled={busy || inCall}
          size="small"
          inputProps={{ 'data-testid': 'square-room', spellCheck: false, style: { fontFamily: 'monospace' } }}
        />
        <TextField
          label={t('roomCall.token')}
          value={token}
          onChange={(event) => setToken(sanitize(event.target.value, 4))}
          disabled={busy || inCall}
          size="small"
          inputProps={{ 'data-testid': 'square-token', spellCheck: false, style: { fontFamily: 'monospace' } }}
        />
        {error && (
          <Alert severity="error" data-testid="square-error">
            {error}
          </Alert>
        )}
        <Button type="submit" variant="contained" disabled={busy || inCall} data-testid="square-join">
          {busy ? t('roomCall.joining') : t('roomCall.join')}
        </Button>
      </Paper>
    </BoxAny>
  );
};
