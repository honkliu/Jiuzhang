import React, { useEffect, useRef, useState } from 'react';
import { Alert, Box, Chip, IconButton, Paper, Snackbar, Tooltip, Typography } from '@mui/material';
import {
  CallEnd as CallEndIcon,
  CloseFullscreen as CollapseIcon,
  Mic as MicIcon,
  MicOff as MicOffIcon,
  OpenInFull as ExpandIcon,
  Videocam as VideocamIcon,
  VideocamOff as VideocamOffIcon,
} from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import { roomCall, useRoomCall } from '@/services/roomCall.service';

const BoxAny = Box as any;

interface TileProps {
  testId: string;
  peerId?: string;
  name: string;
  stream: MediaStream | null;
  muted: boolean;
  mirrored?: boolean;
  isCreator: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  connectionState?: string;
  creatorLabel: string;
  connectingLabel: string;
}

const VideoTile: React.FC<TileProps> = ({
  testId,
  peerId,
  name,
  stream,
  muted,
  mirrored,
  isCreator,
  audioEnabled,
  videoEnabled,
  connectionState,
  creatorLabel,
  connectingLabel,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
  }, [stream]);

  const connecting = connectionState !== undefined && connectionState !== 'connected';

  return (
    <BoxAny
      data-testid={testId}
      data-peer-id={peerId}
      data-name={name}
      data-connection-state={connectionState}
      data-audio={audioEnabled ? 'on' : 'off'}
      data-video={videoEnabled ? 'on' : 'off'}
      sx={{
        position: 'relative',
        bgcolor: '#111',
        borderRadius: 1,
        overflow: 'hidden',
        aspectRatio: '4 / 3',
        minWidth: 0,
      }}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          transform: mirrored ? 'scaleX(-1)' : undefined,
          visibility: videoEnabled ? 'visible' : 'hidden',
        }}
      />
      {!videoEnabled && (
        <BoxAny sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Typography variant="h4" sx={{ color: 'grey.500' }}>
            {name.slice(0, 1).toUpperCase()}
          </Typography>
        </BoxAny>
      )}
      <BoxAny
        sx={{
          position: 'absolute',
          left: 4,
          bottom: 4,
          right: 4,
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          color: '#fff',
          textShadow: '0 0 3px #000',
        }}
      >
        {!audioEnabled && <MicOffIcon sx={{ fontSize: 16 }} data-testid="tile-muted" />}
        <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {name}
          {isCreator ? ` · ${creatorLabel}` : ''}
        </Typography>
        {connecting && (
          <Typography variant="caption" sx={{ color: 'warning.light' }}>
            {connectingLabel}
          </Typography>
        )}
      </BoxAny>
    </BoxAny>
  );
};

/** App-level call window; mounted once so a call survives navigation. */
export const RoomCallHost: React.FC = () => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [expanded, setExpanded] = useState(false);
  const [ended, setEnded] = useState<string | null>(null);

  useEffect(() => {
    if (call.status === 'idle' && call.endedReason) setEnded(t(`roomCall.error.${call.endedReason}`));
  }, [call.status, call.endedReason, t]);

  useEffect(() => {
    if (call.status === 'idle') setExpanded(false);
  }, [call.status]);

  const toast = (
    <Snackbar open={!!ended} autoHideDuration={6000} onClose={() => setEnded(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
      <Alert severity="warning" onClose={() => setEnded(null)} data-testid="room-call-ended" sx={{ width: '100%' }}>
        {ended}
      </Alert>
    </Snackbar>
  );

  if (call.status === 'idle' || !call.roomId) return toast;

  const roomId = call.roomId;
  const tiles = 1 + call.participants.length;
  const columns = tiles <= 1 ? 1 : tiles <= 4 ? 2 : 3;
  const tileLabels = { creatorLabel: t('roomCall.creator'), connectingLabel: t('roomCall.connecting') };

  return (
    <>
      <Paper
        data-testid="room-call-window"
        data-room-id={roomId}
        data-status={call.status}
        data-creator={call.isCreator ? 'true' : 'false'}
        elevation={8}
        sx={{
          position: 'fixed',
          zIndex: (theme) => theme.zIndex.modal - 1,
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          ...(expanded
            ? { inset: { xs: 0, sm: 24 } }
            : { right: 16, bottom: 88, width: { xs: 'calc(100vw - 32px)', sm: 380 }, maxHeight: 'calc(100vh - 160px)' }),
        }}
      >
        <BoxAny sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.75, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Typography variant="subtitle2" sx={{ fontFamily: 'monospace' }} data-testid="room-call-title">
            {t('roomCall.title').replace('{room}', roomId)}
          </Typography>
          {call.token && (
            <Typography variant="caption" color="text.secondary" sx={{ fontFamily: 'monospace' }}>
              {t('roomCall.tokenLabel').replace('{token}', call.token)}
            </Typography>
          )}
          {call.isCreator && <Chip size="small" label={t('roomCall.creator')} />}
          <BoxAny sx={{ flex: 1 }} />
          <Tooltip title={expanded ? t('roomCall.collapse') : t('roomCall.expand')}>
            <IconButton size="small" onClick={() => setExpanded((value) => !value)}>
              {expanded ? <CollapseIcon fontSize="small" /> : <ExpandIcon fontSize="small" />}
            </IconButton>
          </Tooltip>
        </BoxAny>

        {call.status !== 'joined' && (
          <Alert severity="info" sx={{ borderRadius: 0, py: 0 }}>
            {call.status === 'joining' ? t('roomCall.connecting') : t('roomCall.reconnecting')}
          </Alert>
        )}
        {call.mediaIssue && (
          <Alert severity="warning" sx={{ borderRadius: 0, py: 0 }} data-testid="room-call-media-issue">
            {call.mediaIssue === 'denied' ? t('roomCall.mediaDenied') : t('roomCall.mediaUnavailable')}
          </Alert>
        )}

        <BoxAny
          sx={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            p: 1,
            display: 'grid',
            gap: 1,
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            alignContent: 'start',
          }}
        >
          <VideoTile
            testId="room-call-tile-self"
            name={`${call.selfName} (${t('roomCall.you')})`}
            stream={call.localStream}
            muted
            mirrored
            isCreator={call.isCreator}
            audioEnabled={call.audioEnabled}
            videoEnabled={call.videoEnabled && !!call.localStream?.getVideoTracks().length}
            {...tileLabels}
          />
          {call.participants.map((peer) => (
            <VideoTile
              key={peer.id}
              testId="room-call-tile"
              peerId={peer.id}
              name={peer.name}
              stream={peer.stream}
              muted={false}
              isCreator={peer.isCreator}
              audioEnabled={peer.audioEnabled}
              videoEnabled={peer.videoEnabled}
              connectionState={peer.connectionState}
              {...tileLabels}
            />
          ))}
        </BoxAny>

        {call.status === 'joined' && call.participants.length === 0 && (
          <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1 }} data-testid="room-call-waiting">
            {t('roomCall.waiting').replace('{room}', roomId)}
          </Typography>
        )}

        <BoxAny sx={{ display: 'flex', justifyContent: 'center', gap: 1.5, py: 1, borderTop: '1px solid', borderColor: 'divider' }}>
          <Tooltip title={call.audioEnabled ? t('roomCall.mute') : t('roomCall.unmute')}>
            <span>
              <IconButton
                data-testid="room-call-toggle-audio"
                onClick={() => roomCall.setAudioEnabled(!call.audioEnabled)}
                disabled={!call.localStream?.getAudioTracks().length}
                color={call.audioEnabled ? 'default' : 'error'}
              >
                {call.audioEnabled ? <MicIcon /> : <MicOffIcon />}
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={call.videoEnabled ? t('roomCall.cameraOff') : t('roomCall.cameraOn')}>
            <span>
              <IconButton
                data-testid="room-call-toggle-video"
                onClick={() => roomCall.setVideoEnabled(!call.videoEnabled)}
                disabled={!call.localStream?.getVideoTracks().length}
                color={call.videoEnabled ? 'default' : 'error'}
              >
                {call.videoEnabled ? <VideocamIcon /> : <VideocamOffIcon />}
              </IconButton>
            </span>
          </Tooltip>
          <Tooltip title={t('roomCall.leave')}>
            <IconButton
              data-testid="room-call-leave"
              onClick={() => void roomCall.leave()}
              sx={{ bgcolor: 'error.main', color: '#fff', '&:hover': { bgcolor: 'error.dark' } }}
            >
              <CallEndIcon />
            </IconButton>
          </Tooltip>
        </BoxAny>
      </Paper>
      {toast}
    </>
  );
};
