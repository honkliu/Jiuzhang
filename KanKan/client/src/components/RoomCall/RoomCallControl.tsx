import React, { useState } from 'react';
import {
  Alert,
  Box,
  Chip,
  CircularProgress,
  IconButton,
  InputBase,
  Popover,
  Snackbar,
  Tooltip,
  useMediaQuery,
} from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { Videocam as VideocamIcon } from '@mui/icons-material';
import { useSelector } from 'react-redux';
import type { RootState } from '@/store';
import { useLanguage } from '@/i18n/LanguageContext';
import { generateRoomId, RoomCallError } from '@/lib/roomCall';
import { roomCall, useRoomCall } from '@/services/roomCall.service';

const BoxAny = Box as any;

const inputSx = {
  px: 1.5,
  height: 32,
  fontSize: 13.5,
  borderRadius: '16px',
  border: '1px solid transparent',
  bgcolor: 'chat.pill',
  '& input::placeholder': { color: 'chat.faint', opacity: 1 },
  '&.Mui-focused': { borderColor: 'primary.main' },
};

const sanitize = (value: string, max: number) => value.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, max);

/** Room id + token + Join. An empty room id creates a fresh room. */
export const RoomCallControl: React.FC = () => {
  const { t } = useLanguage();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('md'));
  const user = useSelector((state: RootState) => state.auth.user);
  const call = useRoomCall();
  const [roomId, setRoomId] = useState('');
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);

  const join = async () => {
    const id = roomId || generateRoomId();
    setRoomId(id);
    setError(null);
    try {
      await roomCall.join({ roomId: id, token, name: user?.displayName || 'Guest' });
      setAnchor(null);
    } catch (err) {
      const code = err instanceof RoomCallError ? err.code : 'connection-failed';
      setError(t(`roomCall.error.${code}`));
    }
  };

  const errorToast = (
    <Snackbar
      open={!!error}
      autoHideDuration={6000}
      onClose={() => setError(null)}
      anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
    >
      <Alert severity="error" onClose={() => setError(null)} data-testid="room-call-error" sx={{ width: '100%' }}>
        {error}
      </Alert>
    </Snackbar>
  );

  if (call.status === 'joined' || call.status === 'reconnecting') {
    return (
      <>
        <Chip
          data-testid="room-call-active"
          icon={<VideocamIcon />}
          color="success"
          variant="outlined"
          size="small"
          label={call.roomId}
          sx={{ fontFamily: 'monospace', fontWeight: 700, mr: 0.5 }}
        />
        {errorToast}
      </>
    );
  }

  const busy = call.status === 'joining';
  const form = (
    <BoxAny
      component="form"
      data-testid="room-call-form"
      onSubmit={(event: React.FormEvent) => {
        event.preventDefault();
        if (!busy) void join();
      }}
      sx={{ display: 'flex', alignItems: 'center', gap: 0.5 }}
    >
      <Tooltip title={t('roomCall.joinHint')}>
        <InputBase
          value={roomId}
          onChange={(event) => setRoomId(sanitize(event.target.value, 6))}
          placeholder={t('roomCall.roomId')}
          disabled={busy}
          inputProps={{ 'aria-label': t('roomCall.roomId'), 'data-testid': 'room-call-room', spellCheck: false }}
          sx={{ ...inputSx, width: 84 }}
        />
      </Tooltip>
      <InputBase
        value={token}
        onChange={(event) => setToken(sanitize(event.target.value, 4))}
        placeholder={t('roomCall.token')}
        disabled={busy}
        inputProps={{ 'aria-label': t('roomCall.token'), 'data-testid': 'room-call-token', spellCheck: false }}
        sx={{ ...inputSx, width: 60 }}
      />
      <Tooltip title={busy ? t('roomCall.joining') : t('roomCall.join')}>
        <span>
          <IconButton
            type="submit"
            disabled={busy}
            aria-label={t('roomCall.join')}
            data-testid="room-call-join"
            color="primary"
            sx={{ width: 32, height: 32 }}
          >
            {busy ? <CircularProgress size={16} /> : <VideocamIcon fontSize="small" />}
          </IconButton>
        </span>
      </Tooltip>
    </BoxAny>
  );

  return (
    <>
      {compact ? (
        <>
          <Tooltip title={t('roomCall.open')}>
            <IconButton
              onClick={(event) => setAnchor(event.currentTarget)}
              aria-label={t('roomCall.open')}
              data-testid="room-call-open"
            >
              <VideocamIcon />
            </IconButton>
          </Tooltip>
          <Popover
            open={!!anchor}
            anchorEl={anchor}
            onClose={() => setAnchor(null)}
            anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
            transformOrigin={{ vertical: 'top', horizontal: 'right' }}
          >
            <BoxAny sx={{ p: 1 }}>{form}</BoxAny>
          </Popover>
        </>
      ) : (
        <BoxAny>{form}</BoxAny>
      )}
      {errorToast}
    </>
  );
};
