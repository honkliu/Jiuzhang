import React, { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  Button,
  IconButton,
  Paper,
  Snackbar,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Tooltip,
  Typography,
} from '@mui/material';
import {
  CallEnd as CallEndIcon,
  Chat as ChatIcon,
  CloseFullscreen as CollapseIcon,
  CropSquare as SoloIcon,
  GridView as GridIcon,
  Mic as MicIcon,
  MicOff as MicOffIcon,
  OpenInFull as ExpandIcon,
  Send as SendIcon,
  ViewSidebar as SpeakerIcon,
  Videocam as VideocamIcon,
  VideocamOff as VideocamOffIcon,
} from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import { roomCall, useRoomCall } from '@/services/roomCall.service';
import { MAX_CHAT_TEXT, SELF_TILE, fitGrid, mainTile, type RoomLayout, type RoomRoute } from '@/lib/roomCall';

const BoxAny = Box as any;

type TileRole = 'grid' | 'main' | 'thumb' | 'hidden';

interface TileModel {
  key: string;
  testId: string;
  peerId?: string;
  name: string;
  stream: MediaStream | null;
  self: boolean;
  route?: RoomRoute | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  connectionState?: string;
}

interface TileProps {
  tile: TileModel;
  role: TileRole;
  fill: boolean;
  hint: string;
  onClick: () => void;
  connectingLabel: string;
  routeLabel: (route: RoomRoute) => { label: string; hint: string };
}

const VideoTile: React.FC<TileProps> = ({ tile, role, fill, hint, onClick, connectingLabel, routeLabel }) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const { stream } = tile;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    if (stream) void video.play().catch(() => undefined);
  }, [stream]);

  const connecting = tile.connectionState !== undefined && tile.connectionState !== 'connected';
  // Hidden tiles stay in normal flow (1px, inside a clipped strip) so they never widen the window.
  const size =
    role === 'thumb'
      ? { flex: 'none', width: 120, height: 90 }
      : role === 'hidden'
        ? { flex: 'none', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }
        : fill
          ? { width: '100%', height: '100%', minHeight: 0 }
          : { aspectRatio: '4 / 3' };

  return (
    <Tooltip title={hint} disableInteractive>
      <BoxAny
        data-testid={tile.testId}
        data-peer-id={tile.peerId}
        data-name={tile.name}
        data-role={role}
        data-connection-state={tile.connectionState}
        data-audio={tile.audioEnabled ? 'on' : 'off'}
        data-video={tile.videoEnabled ? 'on' : 'off'}
        onClick={onClick}
        sx={{ position: 'relative', bgcolor: '#111', borderRadius: 1, overflow: 'hidden', minWidth: 0, cursor: 'pointer', ...size }}
      >
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={tile.self}
          style={{
            width: '100%',
            height: '100%',
            objectFit: role === 'thumb' ? 'cover' : 'contain',
            background: '#000',
            visibility: tile.videoEnabled ? 'visible' : 'hidden',
          }}
        />
        {!tile.videoEnabled && (
          <BoxAny sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography variant={role === 'thumb' ? 'h6' : 'h4'} sx={{ color: 'grey.500' }}>
              {tile.name.slice(0, 1).toUpperCase()}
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
          {!tile.audioEnabled && <MicOffIcon sx={{ fontSize: 16 }} data-testid="tile-muted" />}
          <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0 }}>
            {tile.name}
          </Typography>
          {connecting && (
            <Typography variant="caption" sx={{ color: 'warning.light' }}>
              {connectingLabel}
            </Typography>
          )}
          {!connecting && tile.route && (
            <Tooltip title={routeLabel(tile.route).hint}>
              <BoxAny
                component="span"
                data-testid="room-call-route"
                sx={{
                  flex: 'none',
                  px: 0.75,
                  borderRadius: 2,
                  fontSize: 11,
                  lineHeight: '16px',
                  textShadow: 'none',
                  bgcolor: tile.route === 'relay' ? 'rgba(210, 140, 30, 0.9)' : 'rgba(46, 160, 67, 0.85)',
                }}
              >
                {routeLabel(tile.route).label}
              </BoxAny>
            </Tooltip>
          )}
        </BoxAny>
      </BoxAny>
    </Tooltip>
  );
};

/** Text for this call only: sent peer to peer, never stored, gone when the call ends. */
const CallChat: React.FC<{ fill: boolean }> = ({ fill }) => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [call.messages.length]);

  const send = () => {
    if (!text.trim()) return;
    if (roomCall.sendMessage(text)) {
      setText('');
      setFailed(false);
    } else {
      setFailed(true);
    }
  };

  return (
    <BoxAny
      data-testid="room-chat"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        borderColor: 'divider',
        ...(fill ? { width: 300, flex: 'none', borderLeft: '1px solid' } : { height: 220, flex: 'none', borderTop: '1px solid' }),
      }}
    >
      <BoxAny ref={listRef} data-testid="room-chat-list" sx={{ flex: 1, minHeight: 0, overflowY: 'auto', p: 1, display: 'flex', flexDirection: 'column', gap: 0.75 }}>
        {call.messages.length === 0 && (
          <Typography variant="caption" color="text.secondary">
            {t('roomCall.chatHint')}
          </Typography>
        )}
        {call.messages.map((m) => (
          <BoxAny
            key={m.id}
            data-testid="room-chat-message"
            data-self={String(m.self)}
            sx={{
              alignSelf: m.self ? 'flex-end' : 'flex-start',
              maxWidth: '90%',
              px: 1,
              py: 0.5,
              borderRadius: 1.5,
              bgcolor: m.self ? 'primary.main' : 'action.hover',
              color: m.self ? 'primary.contrastText' : 'text.primary',
            }}
          >
            <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, opacity: 0.85 }}>
              {m.name} · {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </Typography>
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {m.text}
            </Typography>
          </BoxAny>
        ))}
      </BoxAny>
      {failed && (
        <Typography variant="caption" color="warning.main" sx={{ px: 1 }} data-testid="room-chat-failed">
          {t('roomCall.nobody')}
        </Typography>
      )}
      <BoxAny
        component="form"
        onSubmit={(e: React.FormEvent) => {
          e.preventDefault();
          send();
        }}
        sx={{ display: 'flex', alignItems: 'flex-end', gap: 0.5, p: 1 }}
      >
        <TextField
          size="small"
          fullWidth
          multiline
          maxRows={3}
          value={text}
          placeholder={t('roomCall.chatPlaceholder')}
          inputProps={{ maxLength: MAX_CHAT_TEXT, 'data-testid': 'room-chat-input', 'aria-label': t('roomCall.chatPlaceholder') }}
          onChange={(e) => {
            setText(e.target.value);
            setFailed(false);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !(e.nativeEvent as KeyboardEvent).isComposing) {
              e.preventDefault();
              send();
            }
          }}
        />
        <IconButton type="submit" color="primary" data-testid="room-chat-send" disabled={!text.trim() || call.status !== 'joined'} aria-label={t('roomCall.send')}>
          <SendIcon fontSize="small" />
        </IconButton>
      </BoxAny>
    </BoxAny>
  );
};

const GRID_GAP = 8;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 300;
const DEFAULT_SIZE = { width: 420, height: 440 };
const SIZE_KEY = 'roomCallWindowSize';
/** The window sits this far from the right and bottom edges (above the chat input). */
const RIGHT = 16;
const BOTTOM = 88;
const TOP_MARGIN = 16;

function loadSize(): { width: number; height: number } {
  try {
    const saved = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null');
    if (saved && Number.isFinite(saved.width) && Number.isFinite(saved.height)) return { width: saved.width, height: saved.height };
  } catch {
    // ignore a damaged value
  }
  return DEFAULT_SIZE;
}

/** The content size of an element, kept up to date. */
function useBoxSize<T extends HTMLElement>(): [React.RefObject<T>, { width: number; height: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return;
      const { width, height } = entry.contentRect;
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  });
  return [ref, size];
}

function useViewport() {
  const [viewport, setViewport] = useState({ width: window.innerWidth, height: window.innerHeight });
  useEffect(() => {
    const onResize = () => setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return viewport;
}

const clamp = (value: number, min: number, max: number) => Math.max(Math.min(value, max), Math.min(min, max));

/** App-level call window; mounted once so a call survives navigation. */
export const RoomCallHost: React.FC<{ initialExpanded?: boolean }> = ({ initialExpanded = false }) => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [expanded, setExpanded] = useState(initialExpanded);
  const [ended, setEnded] = useState<string | null>(null);
  const [layout, setLayout] = useState<RoomLayout>('grid');
  const [pinned, setPinned] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [seen, setSeen] = useState(0);
  const [size, setSize] = useState(loadSize);
  const viewport = useViewport();
  const [paperRef, paper] = useBoxSize<HTMLDivElement>();
  const [gridRef, gridBox] = useBoxSize<HTMLDivElement>();

  useEffect(() => {
    if (call.status === 'idle' && call.endedReason) setEnded(t(`roomCall.error.${call.endedReason}`));
  }, [call.status, call.endedReason, t]);

  useEffect(() => {
    if (call.status === 'idle') {
      setExpanded(initialExpanded);
      setLayout('grid');
      setPinned(null);
      setChatOpen(false);
      setSeen(0);
    }
  }, [call.status, initialExpanded]);

  const lastMessage = call.messages.length ? call.messages[call.messages.length - 1].id : 0;
  useEffect(() => {
    if (chatOpen) setSeen(lastMessage);
  }, [chatOpen, lastMessage]);

  const maxWidth = viewport.width - RIGHT * 2;
  const maxHeight = viewport.height - BOTTOM - TOP_MARGIN;
  const width = clamp(size.width, MIN_WIDTH, maxWidth);
  const height = clamp(size.height, MIN_HEIGHT, maxHeight);

  /** Drag the left edge, the top edge or the top-left corner; the window grows towards the drag. */
  const startResize = (horizontal: boolean, vertical: boolean) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, width, height };
    let latest = { width, height };
    const move = (ev: PointerEvent) => {
      latest = {
        width: horizontal ? clamp(start.width + start.x - ev.clientX, MIN_WIDTH, maxWidth) : start.width,
        height: vertical ? clamp(start.height + start.y - ev.clientY, MIN_HEIGHT, maxHeight) : start.height,
      };
      setSize(latest);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      document.body.style.userSelect = '';
      try {
        localStorage.setItem(SIZE_KEY, JSON.stringify(latest));
      } catch {
        // storage may be unavailable
      }
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
  };

  const toast = (
    <Snackbar open={!!ended} autoHideDuration={6000} onClose={() => setEnded(null)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
      <Alert severity="warning" onClose={() => setEnded(null)} data-testid="room-call-ended" sx={{ width: '100%' }}>
        {ended}
      </Alert>
    </Snackbar>
  );

  if (call.status === 'idle' || !call.roomId) return toast;

  const roomId = call.roomId;
  const unread = chatOpen ? 0 : call.messages.filter((m) => !m.self && m.id > seen).length;
  const tileLabels = {
    connectingLabel: t('roomCall.connecting'),
    routeLabel: (route: RoomRoute) => ({ label: t(`roomCall.${route}`), hint: t(`roomCall.${route}Hint`) }),
  };
  const tiles: TileModel[] = [
    {
      key: SELF_TILE,
      testId: 'room-call-tile-self',
      name: `${call.selfName} (${t('roomCall.you')})`,
      stream: call.localStream,
      self: true,
      audioEnabled: call.audioEnabled && !!call.localStream?.getAudioTracks().length,
      videoEnabled: call.videoEnabled && !!call.localStream?.getVideoTracks().length,
    },
    ...call.participants.map((peer) => ({
      key: peer.id,
      testId: 'room-call-tile',
      peerId: peer.id,
      name: peer.name,
      stream: peer.stream,
      self: false,
      route: peer.route,
      audioEnabled: peer.audioEnabled,
      videoEnabled: peer.videoEnabled,
      connectionState: peer.connectionState,
    })),
  ];
  const main = mainTile(call.participants.map((p) => p.id), pinned);
  const mainModel = tiles.find((tile) => tile.key === main) ?? tiles[0];
  const others = tiles.filter((tile) => tile !== mainModel);
  const showNext = () => {
    const keys = tiles.map((tile) => tile.key);
    setPinned(keys[(keys.indexOf(mainModel.key) + 1) % keys.length]);
  };
  // Equal tiles keep the camera's shape and are as large as the window allows: no face is cut off.
  const fit = fitGrid(tiles.length, gridBox.width, gridBox.height, GRID_GAP);
  const sized = fit.tileWidth > 0;
  const chatBeside = paper.width >= 640;

  const stage =
    layout === 'grid' ? (
      <BoxAny
        ref={gridRef}
        data-testid="room-call-tiles"
        data-layout="grid"
        data-cols={sized ? fit.cols : undefined}
        sx={{
          flex: 1,
          minHeight: 0,
          overflow: 'hidden',
          p: 1,
          display: 'grid',
          gap: `${GRID_GAP}px`,
          justifyContent: 'center',
          alignContent: 'center',
          ...(sized
            ? { gridTemplateColumns: `repeat(${fit.cols}, ${fit.tileWidth}px)`, gridAutoRows: `${fit.tileHeight}px` }
            : { gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }),
        }}
      >
        {tiles.map((tile) => (
          <VideoTile
            key={tile.key}
            tile={tile}
            role="grid"
            fill={sized}
            hint={t('roomCall.pinHint')}
            onClick={() => {
              setPinned(tile.key);
              setLayout('speaker');
            }}
            {...tileLabels}
          />
        ))}
      </BoxAny>
    ) : (
      <BoxAny data-testid="room-call-tiles" data-layout={layout} sx={{ flex: 1, minHeight: 0, p: 1, display: 'flex', flexDirection: 'column', gap: 1 }}>
        <BoxAny sx={{ flex: 1, minHeight: 0, display: 'flex' }}>
          <BoxAny sx={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <VideoTile key={mainModel.key} tile={mainModel} role="main" fill hint={tiles.length > 1 ? t('roomCall.nextHint') : ''} onClick={showNext} {...tileLabels} />
          </BoxAny>
        </BoxAny>
        {/* Hidden tiles stay mounted so everyone is still heard in the single layout. */}
        {others.length > 0 && (
          <BoxAny sx={layout === 'solo' ? { display: 'flex', height: 0, overflow: 'hidden' } : { display: 'flex', gap: 1, overflowX: 'auto', overflowY: 'hidden', flex: 'none' }}>
            {others.map((tile) => (
              <VideoTile
                key={tile.key}
                tile={tile}
                role={layout === 'solo' ? 'hidden' : 'thumb'}
                fill={false}
                hint={t('roomCall.pinHint')}
                onClick={() => setPinned(tile.key)}
                {...tileLabels}
              />
            ))}
          </BoxAny>
        )}
      </BoxAny>
    );

  const handle = { position: 'absolute', zIndex: 2, touchAction: 'none' } as const;

  return (
    <>
      <Paper
        ref={paperRef}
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
          ...(expanded ? { inset: { xs: 0, sm: 24 } } : { right: RIGHT, bottom: BOTTOM, width, height }),
        }}
      >
        {!expanded && (
          <>
            <BoxAny data-testid="room-call-resize-left" onPointerDown={startResize(true, false)} sx={{ ...handle, left: 0, top: 0, bottom: 0, width: 6, cursor: 'ew-resize' }} />
            <BoxAny data-testid="room-call-resize-top" onPointerDown={startResize(false, true)} sx={{ ...handle, left: 0, right: 0, top: 0, height: 6, cursor: 'ns-resize' }} />
            <Tooltip title={t('roomCall.resize')} placement="left">
              <BoxAny
                data-testid="room-call-resize"
                onPointerDown={startResize(true, true)}
                sx={{
                  ...handle,
                  zIndex: 3,
                  left: 0,
                  top: 0,
                  width: 16,
                  height: 16,
                  cursor: 'nwse-resize',
                  background: (theme: any) =>
                    `linear-gradient(135deg, ${theme.palette.text.disabled} 0 2px, transparent 2px 5px, ${theme.palette.text.disabled} 5px 7px, transparent 7px)`,
                  clipPath: 'polygon(0 0, 100% 0, 0 100%)',
                }}
              />
            </Tooltip>
          </>
        )}
        <BoxAny sx={{ display: 'flex', alignItems: 'center', gap: 1, px: 1.5, py: 0.75, borderBottom: '1px solid', borderColor: 'divider', minWidth: 0 }}>
          <Typography variant="subtitle2" noWrap sx={{ fontFamily: 'monospace', flexShrink: 0 }} data-testid="room-call-title">
            {t('roomCall.title').replace('{room}', roomId)}
          </Typography>
          <BoxAny sx={{ flex: 1 }} />
          <ToggleButtonGroup
            size="small"
            exclusive
            value={layout}
            aria-label={t('roomCall.layout')}
            onChange={(_, value: RoomLayout | null) => value && setLayout(value)}
            sx={{ flexShrink: 0, '& .MuiToggleButton-root': { p: 0.5 } }}
          >
            {(
              [
                ['grid', <GridIcon key="grid" fontSize="small" />],
                ['speaker', <SpeakerIcon key="speaker" fontSize="small" />],
                ['solo', <SoloIcon key="solo" fontSize="small" />],
              ] as const
            ).map(([value, icon]) => (
              <Tooltip key={value} title={`${t(`roomCall.layout.${value}`)} — ${t(`roomCall.layout.${value}Hint`)}`}>
                <ToggleButton value={value} data-testid={`room-layout-${value}`} aria-label={t(`roomCall.layout.${value}`)}>
                  {icon}
                </ToggleButton>
              </Tooltip>
            ))}
          </ToggleButtonGroup>
          <Tooltip title={expanded ? t('roomCall.collapse') : t('roomCall.expand')}>
            <IconButton size="small" data-testid="room-call-expand" onClick={() => setExpanded((value) => !value)} sx={{ flexShrink: 0 }}>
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

        <BoxAny sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: chatBeside ? 'row' : 'column' }}>
          <BoxAny sx={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {stage}
            {call.status === 'joined' && call.participants.length === 0 && (
              <Typography variant="body2" color="text.secondary" sx={{ px: 1.5, pb: 1 }} data-testid="room-call-waiting">
                {t('roomCall.waiting').replace('{room}', roomId)}
              </Typography>
            )}
          </BoxAny>
          {chatOpen && <CallChat fill={chatBeside} />}
        </BoxAny>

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
          <Tooltip title={t('roomCall.chat')}>
            <IconButton data-testid="room-chat-toggle" aria-pressed={chatOpen} color={chatOpen ? 'primary' : 'default'} onClick={() => setChatOpen((value) => !value)}>
              <Badge badgeContent={unread} color="error" data-testid={unread ? 'room-chat-unread' : undefined}>
                <ChatIcon />
              </Badge>
            </IconButton>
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