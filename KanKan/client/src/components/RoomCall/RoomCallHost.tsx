import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Badge,
  Box,
  IconButton,
  Paper,
  Snackbar,
  TextField,
  ThemeProvider,
  Tooltip,
  Typography,
  createTheme,
  useTheme,
} from '@mui/material';
import {
  CallEnd as CallEndIcon,
  Cameraswitch as CameraSwitchIcon,
  Chat as ChatIcon,
  CloseFullscreen as CollapseIcon,
  Fullscreen as FullscreenIcon,
  FullscreenExit as FullscreenExitIcon,
  GridView as GridIcon,
  Mic as MicIcon,
  MicOff as MicOffIcon,
  OpenInFull as ExpandIcon,
  Send as SendIcon,
  AutoAwesome as AgentIcon,
  ViewSidebar as SpeakerIcon,
  Videocam as VideocamIcon,
  VideocamOff as VideocamOffIcon,
} from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import { roomCall, useRoomCall } from '@/services/roomCall.service';
import { MAX_CHAT_TEXT, SELF_TILE, fitGrid, mainTile, type RoomLayout, type RoomRoute } from '@/lib/roomCall';

const BoxAny = Box as any;

/** Room kept free under the top bar and above the bottom bar for what stays when the bars fade out. */
const BAR_SPACE = 56;

type TileRole = 'grid' | 'main' | 'thumb' | 'hidden';

interface TileModel {
  key: string;
  testId: string;
  peerId?: string;
  name: string;
  stream: MediaStream | null;
  self: boolean;
  agent?: boolean;
  route?: RoomRoute | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  connectionState?: string;
}

interface TileProps {
  tile: TileModel;
  role: TileRole;
  fill: boolean;
  /** Longest side of a thumbnail, in pixels. */
  thumbSize?: number;
  /** The large picture shows its name only together with the controls. */
  showLabel?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  connectingLabel: string;
  routeLabel: (route: RoomRoute) => { label: string; hint: string };
}

const VideoTile: React.FC<TileProps> = ({
  tile,
  role,
  fill,
  thumbSize = 120,
  showLabel = true,
  onClick,
  onDoubleClick,
  connectingLabel,
  routeLabel,
}) => {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [aspect, setAspect] = useState(4 / 3);
  const { stream } = tile;

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    if (!stream) return;
    // A page opened from a link may not play sound until the first click, so try again then.
    const play = () => void video.play().catch(() => document.addEventListener('click', play, { once: true }));
    play();
    return () => document.removeEventListener('click', play);
  }, [stream]);

  // A thumbnail takes the camera's own shape (which changes when a phone is turned), so nothing is cut off.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const update = () => {
      if (video.videoWidth && video.videoHeight) setAspect(video.videoWidth / video.videoHeight);
    };
    update();
    video.addEventListener('loadedmetadata', update);
    video.addEventListener('resize', update);
    return () => {
      video.removeEventListener('loadedmetadata', update);
      video.removeEventListener('resize', update);
    };
  }, []);

  const connecting = tile.connectionState !== undefined && tile.connectionState !== 'connected';
  const size =
    role === 'thumb'
      ? {
          flex: 'none',
          width: Math.round(thumbSize * Math.min(1, aspect)),
          height: Math.round(thumbSize * Math.min(1, 1 / aspect)),
          boxShadow: '0 0 0 1px rgba(255,255,255,0.35), 0 2px 8px rgba(0,0,0,0.5)',
        }
      : role === 'hidden'
        ? { flex: 'none', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }
        : fill
          ? { width: '100%', height: '100%', minHeight: 0 }
          : { aspectRatio: '4 / 3' };
  const large = role === 'main';
  const labelShown = !large || showLabel || connecting || (!tile.audioEnabled && !tile.agent);

  return (
    <BoxAny
      data-testid={tile.testId}
      data-peer-id={tile.peerId}
      data-name={tile.name}
      data-agent={tile.agent ? 'true' : undefined}
      data-role={role}
      data-connection-state={tile.connectionState}
      data-audio={tile.audioEnabled ? 'on' : 'off'}
      data-video={tile.videoEnabled ? 'on' : 'off'}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      sx={{ position: 'relative', bgcolor: large ? '#000' : '#111', ...(tile.agent && { background: 'linear-gradient(160deg, #1f1b3d 0%, #0d1424 100%)' }), borderRadius: large ? 0 : 1, overflow: 'hidden', minWidth: 0, ...(role === 'thumb' && { cursor: 'pointer' }), ...size }}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={tile.self}
        style={{
          width: '100%',
          height: '100%',
          objectFit: 'contain',
          background: '#000',
          visibility: tile.videoEnabled ? 'visible' : 'hidden',
        }}
      />
      {!tile.videoEnabled && (
        <BoxAny sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          {tile.agent ? (
            <BoxAny
              data-testid="room-call-agent-avatar"
              sx={{
                width: role === 'main' || role === 'grid' ? 96 : 44,
                height: role === 'main' || role === 'grid' ? 96 : 44,
                borderRadius: '50%',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'linear-gradient(135deg, #7c4dff 0%, #448aff 55%, #18ffff 100%)',
                boxShadow: '0 0 24px rgba(124, 77, 255, 0.45)',
              }}
            >
              <AgentIcon sx={{ fontSize: role === 'main' || role === 'grid' ? 52 : 24, color: '#fff' }} />
            </BoxAny>
          ) : (
            <Typography variant={role === 'thumb' ? 'h6' : 'h4'} sx={{ color: 'grey.500' }}>
              {tile.name.slice(0, 1).toUpperCase()}
            </Typography>
          )}
        </BoxAny>
      )}
      <BoxAny
        sx={{
          position: 'absolute',
          ...(large ? { left: 12, top: BAR_SPACE, maxWidth: '55%' } : { left: 4, bottom: 4, right: 4 }),
          opacity: labelShown ? 1 : 0,
          transition: 'opacity 0.2s',
          display: 'flex',
          alignItems: 'center',
          gap: 0.5,
          color: '#fff',
          textShadow: '0 0 3px #000',
        }}
      >
        {!tile.audioEnabled && !tile.agent && <MicOffIcon sx={{ fontSize: 16 }} data-testid="tile-muted" />}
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
  );
};

/** Text for this call only: sent peer to peer, never stored, gone when the call ends. */
const CallChat: React.FC<{ beside: boolean }> = ({ beside }) => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    // A live translation grows in place, so follow its text too, not only new messages.
  }, [call.messages.length, call.messages[call.messages.length - 1]?.text]);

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
        flex: 'none',
        bgcolor: 'background.paper',
        ...(beside ? { width: 300 } : { height: CHAT_HEIGHT, maxHeight: '45%' }),
      }}
    >
      <BoxAny
        ref={listRef}
        data-testid="room-chat-list"
        sx={{
          flex: 1,
          minHeight: 0,
          overflowY: 'auto',
          p: 1,
          display: 'flex',
          flexDirection: 'column',
          gap: 0.75,
        }}
      >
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
            data-partial={m.partial ? 'true' : undefined}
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
            <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', ...(m.partial && { opacity: 0.7, fontStyle: 'italic' }) }}>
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
        {/* Keeps the focus (and a phone's keyboard) in the text box when sending. */}
        <IconButton
          type="submit"
          color="primary"
          data-testid="room-chat-send"
          disabled={!text.trim() || call.status !== 'joined'}
          aria-label={t('roomCall.send')}
          onMouseDown={(e) => e.preventDefault()}
        >
          <SendIcon fontSize="small" />
        </IconButton>
      </BoxAny>
    </BoxAny>
  );
};

const GRID_GAP = 8;
const MIN_WIDTH = 320;
const MIN_HEIGHT = 240;
/** The shape of a camera picture, so the video fills the window and the buttons float over it. */
const DEFAULT_SIZE = { width: 420, height: 315 };
const SIZE_KEY = 'roomCallVideoSize';
/** The chat goes beside the video from this window width on, otherwise below it. */
const CHAT_BESIDE_WIDTH = 640;
const CHAT_HEIGHT = 220;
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

/** The visible part of the page; on phones it shrinks (and may scroll) when the keyboard opens. */
function useViewport() {
  const read = () => {
    const vv = window.visualViewport;
    // Pinch zoom also shrinks the visual viewport; the call must not shrink with it.
    if (vv && vv.scale > 1.01) return { width: window.innerWidth, height: window.innerHeight, top: 0 };
    return { width: vv?.width ?? window.innerWidth, height: vv?.height ?? window.innerHeight, top: vv?.offsetTop ?? 0 };
  };
  const [viewport, setViewport] = useState(read);
  useEffect(() => {
    const onResize = () => setViewport((v) => {
      const next = read();
      return v.width === next.width && v.height === next.height && v.top === next.top ? v : next;
    });
    const vv = window.visualViewport;
    window.addEventListener('resize', onResize);
    vv?.addEventListener('resize', onResize);
    vv?.addEventListener('scroll', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      vv?.removeEventListener('resize', onResize);
      vv?.removeEventListener('scroll', onResize);
    };
  }, []);
  return viewport;
}

const clamp = (value: number, min: number, max: number) => Math.max(Math.min(value, max), Math.min(min, max));

/** How long an incoming message shows over the video while the chat is closed. */
const FLASH_MS = 4000;
/** The controls fade out this long after the last tap or mouse move. */
const CONTROLS_MS = 4000;

/** See-through controls that stay readable over any picture. */
const glass = { bgcolor: 'rgba(90,90,90,0.5)', backdropFilter: 'blur(8px)', color: '#fff' } as const;
const roundButton = {
  ...glass,
  width: 44,
  height: 44,
  '&:hover': { bgcolor: 'rgba(120,120,120,0.6)' },
  '&.Mui-disabled': { bgcolor: 'rgba(90,90,90,0.3)' },
} as const;
const smallButton = { ...roundButton, width: 32, height: 32, flexShrink: 0 } as const;
const offButton = { ...roundButton, color: 'error.light' } as const;
const pill = { ...glass, px: 1.5, py: 0.5, borderRadius: 4, maxWidth: '100%' } as const;

/** App-level call window; mounted once so a call survives navigation. */
export const RoomCallHost: React.FC = () => {
  const { t } = useLanguage();
  const call = useRoomCall();
  const [expanded, setExpanded] = useState(true);
  const [ended, setEnded] = useState<string | null>(null);
  // One person fills the window and the others are small pictures in the corner.
  const [layout, setLayout] = useState<RoomLayout>('speaker');
  const [pinned, setPinned] = useState<string | null>(null);
  const [chatOpen, setChatOpen] = useState(false);
  const [inviting, setInviting] = useState(false);
  const [seen, setSeen] = useState(0);
  const [flash, setFlash] = useState<number | null>(null);
  const [size, setSize] = useState(loadSize);
  const viewport = useViewport();
  const [videoRef, videoBox] = useBoxSize<HTMLDivElement>();
  const [gridRef, gridBox] = useBoxSize<HTMLDivElement>();

  useEffect(() => {
    if (call.status === 'idle' && call.endedReason) setEnded(t(`roomCall.error.${call.endedReason}`));
  }, [call.status, call.endedReason, t]);

  useEffect(() => {
    if (call.status === 'idle') {
      setExpanded(true);
      setLayout('speaker');
      setPinned(null);
      setChatOpen(false);
      setSeen(0);
      setFlash(null);
    }
  }, [call.status]);

  const lastMessage = call.messages.length ? call.messages[call.messages.length - 1] : null;
  const lastMessageId = lastMessage?.id ?? 0;
  useEffect(() => {
    if (chatOpen) setSeen(lastMessageId);
  }, [chatOpen, lastMessageId]);

  // A new message from someone else, not yet read in the chat.
  const unreadLast = lastMessage && !lastMessage.self && lastMessage.id > seen ? lastMessage.id : 0;
  useEffect(() => {
    if (chatOpen || !unreadLast) return setFlash(null);
    setFlash(unreadLast);
    const timer = window.setTimeout(() => setFlash(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [chatOpen, unreadLast]);

  // The controls float over the video: a tap or a mouse move shows them, and they fade out when left alone.
  const overlayRef = useRef<HTMLDivElement>(null);
  const pointerType = useRef('mouse');
  const fadeTimer = useRef(0);
  const [awake, setAwake] = useState(true);
  const active = call.status !== 'idle';
  const held = call.status !== 'joined';
  const controlsShown = held || awake;
  const wake = useCallback(() => {
    const inUse = () =>
      overlayRef.current?.querySelector(pointerType.current === 'mouse' ? '[data-bar]:hover, [data-bar] :focus-visible' : '[data-bar] :focus-visible');
    const arm = () => {
      window.clearTimeout(fadeTimer.current);
      fadeTimer.current = window.setTimeout(() => (inUse() ? arm() : setAwake(false)), CONTROLS_MS);
    };
    setAwake(true);
    arm();
  }, []);
  useEffect(() => {
    if (!active) return;
    wake();
    return () => window.clearTimeout(fadeTimer.current);
  }, [active, held, wake]);
  useEffect(() => {
    if (!active) return;
    // Faded-out buttons cannot take the focus, so Tab brings them back first.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') wake();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, wake]);
  const onStageClick = () => {
    if (pointerType.current !== 'mouse' && controlsShown && !held) {
      window.clearTimeout(fadeTimer.current);
      setAwake(false);
    } else {
      wake();
    }
  };

  // Real full screen, where the browser has it (iPhone Safari does not); only what the call turned on is turned off.
  const [fullscreen, setFullscreen] = useState(false);
  const ownFullscreen = useRef(false);
  useEffect(() => {
    const onChange = () => {
      setFullscreen(!!document.fullscreenElement);
      if (!document.fullscreenElement) ownFullscreen.current = false;
    };
    onChange();
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);
  const enterFullscreen = () => {
    document.documentElement
      .requestFullscreen({ navigationUI: 'hide' })
      .then(() => {
        ownFullscreen.current = true;
      })
      .catch(() => undefined);
  };
  useEffect(() => {
    if ((!active || !expanded) && ownFullscreen.current && document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  }, [active, expanded]);

  const outerTheme = useTheme();
  const overlayTheme = useMemo(
    () => createTheme({ palette: { mode: 'dark', primary: outerTheme.palette.primary }, typography: { fontFamily: outerTheme.typography.fontFamily } }),
    [outerTheme],
  );

  const maxWidth = viewport.width - RIGHT * 2;
  const maxHeight = viewport.height - BOTTOM - TOP_MARGIN;
  const width = clamp(size.width, MIN_WIDTH, maxWidth);
  const chatBeside = (expanded ? viewport.width : width) >= CHAT_BESIDE_WIDTH;
  // Opening the chat below makes the window taller instead of squeezing the video.
  const chatBelow = chatOpen && !chatBeside ? CHAT_HEIGHT : 0;
  const height = clamp(size.height + chatBelow, MIN_HEIGHT, maxHeight);

  /** Drag the left edge, the top edge or the top-left corner; the window grows towards the drag. */
  const startResize = (horizontal: boolean, vertical: boolean) => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY, width, height };
    let latest = size;
    const move = (ev: PointerEvent) => {
      latest = {
        width: horizontal ? clamp(start.width + start.x - ev.clientX, MIN_WIDTH, maxWidth) : start.width,
        height: vertical ? Math.max(MIN_HEIGHT, clamp(start.height + start.y - ev.clientY, MIN_HEIGHT, maxHeight) - chatBelow) : size.height,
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
      agent: peer.isAgent,
      route: peer.route,
      audioEnabled: peer.audioEnabled,
      videoEnabled: peer.videoEnabled,
      connectionState: peer.connectionState,
    })),
  ];
  const main = mainTile(call.participants.map((p) => p.id), pinned);
  const mainModel = tiles.find((tile) => tile.key === main) ?? tiles[0];
  const others = tiles.filter((tile) => tile !== mainModel);
  // Equal tiles keep the camera's shape and are as large as the window allows: no face is cut off.
  const fit = fitGrid(tiles.length, gridBox.width, gridBox.height, GRID_GAP);
  const sized = fit.tileWidth > 0;
  const thumbSize = clamp(videoBox.width * 0.16, 110, 200);
  const agentPresent = call.participants.some((peer) => peer.isAgent);
  const inviteAgent = async () => {
    setInviting(true);
    try {
      const error = await roomCall.inviteAgent();
      // The agent's replies and translations arrive in the chat.
      if (error) setEnded(t(`roomCall.agentError.${error}`));
      else setChatOpen(true);
    } finally {
      setInviting(false);
    }
  };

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
            onDoubleClick={() => {
              setPinned(tile.key);
              setLayout('speaker');
            }}
            {...tileLabels}
          />
        ))}
      </BoxAny>
    ) : (
      <BoxAny
        data-testid="room-call-tiles"
        data-layout={layout}
        sx={{ flex: 1, minHeight: 0, position: 'relative' }}
      >
        <VideoTile key={mainModel.key} tile={mainModel} role="main" fill showLabel={controlsShown} {...tileLabels} />
        {/* Hidden tiles stay mounted so everyone is still heard when only one person is shown. */}
        {others.length > 0 && (
          <BoxAny
            sx={{
              position: 'absolute',
              top: BAR_SPACE,
              right: 8,
              zIndex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'flex-end',
              gap: 1,
              p: '1px',
              maxHeight: `calc(100% - ${BAR_SPACE * 2 + 8}px)`,
              overflowX: 'hidden',
              overflowY: 'auto',
              ...(layout === 'solo' && { height: 0, p: 0, overflow: 'hidden' }),
            }}
          >
            {others.map((tile) => (
              <VideoTile
                key={tile.key}
                tile={tile}
                role={layout === 'solo' ? 'hidden' : 'thumb'}
                thumbSize={thumbSize}
                fill={false}
                onClick={(e) => {
                  e.stopPropagation();
                  setPinned(tile.key);
                }}
                {...tileLabels}
              />
            ))}
          </BoxAny>
        )}
      </BoxAny>
    );

  const handle = { position: 'absolute', zIndex: 4, touchAction: 'none' } as const;
  const barSx = {
    display: 'flex',
    pointerEvents: 'none',
    opacity: controlsShown ? 1 : 0,
    visibility: controlsShown ? 'visible' : 'hidden',
    transition: controlsShown ? 'opacity 0.2s' : 'opacity 0.2s, visibility 0s 0.2s',
    '& > *': { pointerEvents: 'auto' },
  };
  // Pressing speaker again hides the small pictures; once more brings them back.
  const nextSpeaker: RoomLayout = layout === 'speaker' ? 'solo' : 'speaker';
  const selfMuted = !!call.localStream?.getAudioTracks().length && !call.audioEnabled;
  const flashMessage = flash ? call.messages.find((m) => m.id === flash) : undefined;
  const canSwitchCamera = call.cameraCount > 1 && !!call.localStream?.getVideoTracks().length;

  return (
    <>
      <Paper
        data-testid="room-call-window"
        data-room-id={roomId}
        data-status={call.status}
        data-creator={call.isCreator ? 'true' : 'false'}
        data-expanded={expanded ? 'true' : 'false'}
        data-controls={controlsShown ? 'shown' : 'hidden'}
        elevation={8}
        sx={{
          position: 'fixed',
          zIndex: (theme) => theme.zIndex.modal - 1,
          display: 'flex',
          flexDirection: chatBeside ? 'row' : 'column',
          overflow: 'hidden',
          bgcolor: '#000',
          backgroundImage: 'none',
          touchAction: 'manipulation',
          ...(expanded
            ? { left: 0, top: viewport.top, width: '100%', height: viewport.height, borderRadius: 0 }
            : { right: RIGHT, top: viewport.top + Math.max(0, viewport.height - BOTTOM - height), width, height }),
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
                  zIndex: 5,
                  left: 0,
                  top: 0,
                  width: 16,
                  height: 16,
                  cursor: 'nwse-resize',
                  background: 'linear-gradient(135deg, rgba(255,255,255,0.6) 0 2px, transparent 2px 5px, rgba(255,255,255,0.6) 5px 7px, transparent 7px)',
                  clipPath: 'polygon(0 0, 100% 0, 0 100%)',
                }}
              />
            </Tooltip>
          </>
        )}
        <BoxAny
          ref={videoRef}
          data-testid="room-call-video"
          onPointerDownCapture={(e: React.PointerEvent) => {
            pointerType.current = e.pointerType;
            // A tap on the picture is handled as a click, so that it can also hide the controls.
            if ((e.target as Element).closest('[data-bar]')) wake();
          }}
          onPointerMove={(e: React.PointerEvent) => {
            if (e.pointerType !== 'mouse') return;
            pointerType.current = 'mouse';
            wake();
          }}
          sx={{ flex: 1, minWidth: 0, minHeight: 0, position: 'relative', display: 'flex', flexDirection: 'column' }}
        >
          <BoxAny data-testid="room-call-stage" onClick={onStageClick} sx={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', cursor: controlsShown ? 'default' : 'none' }}>
            {stage}
          </BoxAny>

          {/* The controls float here, so showing or hiding it never moves or resizes the video. */}
          <ThemeProvider theme={overlayTheme}>
            <BoxAny
              ref={overlayRef}
              sx={{ position: 'absolute', inset: 0, zIndex: 2, display: 'flex', flexDirection: 'column', color: '#fff', pointerEvents: 'none' }}
            >
              <BoxAny
                data-testid="room-call-header"
                data-bar
                sx={{ ...barSx, flex: 'none', height: BAR_SPACE, alignItems: 'center', gap: 1, px: 1.5, minWidth: 0, background: 'linear-gradient(rgba(0,0,0,0.5), transparent)' }}
              >
                <Typography variant="subtitle2" noWrap sx={{ fontFamily: 'monospace', textShadow: '0 0 3px #000' }} data-testid="room-call-title">
                  {t('roomCall.title').replace('{room}', roomId)}
                </Typography>
                <BoxAny sx={{ flex: 1, pointerEvents: 'none !important' }} />
                {tiles.length > 1 && (
                  <>
                    <Tooltip title={t('roomCall.layout.grid')}>
                      <IconButton
                        size="small"
                        data-testid="room-call-grid"
                        aria-label={t('roomCall.layout.grid')}
                        aria-pressed={layout === 'grid'}
                        onClick={() => setLayout('grid')}
                        sx={{ ...smallButton, ...(layout === 'grid' && { color: 'primary.light' }) }}
                      >
                        <GridIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                    <Tooltip title={t(`roomCall.layout.${nextSpeaker}`)}>
                      <IconButton
                        size="small"
                        data-testid="room-call-layout"
                        aria-label={t(`roomCall.layout.${nextSpeaker}`)}
                        onClick={() => setLayout(nextSpeaker)}
                        sx={{ ...smallButton, ...(layout !== 'grid' && { color: 'primary.light' }) }}
                      >
                        <SpeakerIcon fontSize="small" />
                      </IconButton>
                    </Tooltip>
                  </>
                )}
                {expanded && document.fullscreenEnabled && (
                  <Tooltip title={fullscreen ? t('roomCall.exitFullscreen') : t('roomCall.fullscreen')}>
                    <IconButton
                      size="small"
                      data-testid="room-call-fullscreen"
                      aria-label={fullscreen ? t('roomCall.exitFullscreen') : t('roomCall.fullscreen')}
                      onClick={() => (fullscreen ? void document.exitFullscreen().catch(() => undefined) : enterFullscreen())}
                      sx={smallButton}
                    >
                      {fullscreen ? <FullscreenExitIcon fontSize="small" /> : <FullscreenIcon fontSize="small" />}
                    </IconButton>
                  </Tooltip>
                )}
                <Tooltip title={expanded ? t('roomCall.collapse') : t('roomCall.expand')}>
                  <IconButton
                    size="small"
                    data-testid="room-call-expand"
                    aria-label={expanded ? t('roomCall.collapse') : t('roomCall.expand')}
                    onClick={() => setExpanded((value) => !value)}
                    sx={smallButton}
                  >
                    {expanded ? <CollapseIcon fontSize="small" /> : <ExpandIcon fontSize="small" />}
                  </IconButton>
                </Tooltip>
              </BoxAny>

              {/* Problems stay visible while the bars are hidden. */}
              <BoxAny sx={{ flex: 'none', display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 0.5, pl: 1.5, pr: `${thumbSize + 24}px`, mt: 3.5 }}>
                {call.status !== 'joined' && (
                  <Typography variant="body2" role="status" sx={pill}>
                    {call.status === 'joining' ? t('roomCall.connecting') : t('roomCall.reconnecting')}
                  </Typography>
                )}
                {call.mediaIssue && (
                  <Typography variant="body2" role="alert" sx={{ ...pill, color: 'warning.light' }} data-testid="room-call-media-issue">
                    {call.mediaIssue === 'denied' ? t('roomCall.mediaDenied') : t('roomCall.mediaUnavailable')}
                  </Typography>
                )}
              </BoxAny>
              <BoxAny sx={{ flex: 1, minHeight: 0 }} />

              {flashMessage && (
                <BoxAny
                  data-testid="room-chat-flash"
                  onClick={() => setChatOpen(true)}
                  sx={{
                    mx: 1,
                    mb: 0.5,
                    maxWidth: 420,
                    pointerEvents: 'auto',
                    px: 1.25,
                    py: 0.75,
                    borderRadius: 1.5,
                    bgcolor: 'rgba(0,0,0,0.65)',
                    color: '#fff',
                    cursor: 'pointer',
                  }}
                >
                  <Typography variant="caption" sx={{ display: 'block', fontWeight: 600, opacity: 0.85 }}>
                    {flashMessage.name}
                  </Typography>
                  <Typography variant="body2" sx={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {flashMessage.text}
                  </Typography>
                </BoxAny>
              )}

              <BoxAny sx={{ flex: 'none', position: 'relative' }}>
                {selfMuted && !controlsShown && (
                  <BoxAny
                    data-testid="room-call-self-muted"
                    role="img"
                    aria-label={t('roomCall.selfMuted')}
                    sx={{ ...glass, color: 'error.light', display: 'flex', width: 'fit-content', p: 0.75, borderRadius: '50%', position: 'absolute', left: 12, bottom: 12 }}
                  >
                    <MicOffIcon fontSize="small" />
                  </BoxAny>
                )}
                <BoxAny
                  data-testid="room-call-controls"
                  data-bar
                  sx={{ ...barSx, flexWrap: 'wrap', justifyContent: 'center', gap: 1, px: 1, pt: 0.5, pb: 1.5, background: 'linear-gradient(transparent, rgba(0,0,0,0.5))' }}
                >
                  <Tooltip title={call.audioEnabled ? t('roomCall.mute') : t('roomCall.unmute')}>
                    <span>
                      <IconButton
                        sx={call.audioEnabled ? roundButton : offButton}
                        data-testid="room-call-toggle-audio"
                        onClick={() => roomCall.setAudioEnabled(!call.audioEnabled)}
                        disabled={!call.localStream?.getAudioTracks().length}
                        aria-label={call.audioEnabled ? t('roomCall.mute') : t('roomCall.unmute')}
                      >
                        {call.audioEnabled ? <MicIcon /> : <MicOffIcon />}
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={call.videoEnabled ? t('roomCall.cameraOff') : t('roomCall.cameraOn')}>
                    <span>
                      <IconButton
                        sx={call.videoEnabled ? roundButton : offButton}
                        data-testid="room-call-toggle-video"
                        onClick={() => roomCall.setVideoEnabled(!call.videoEnabled)}
                        disabled={!call.localStream?.getVideoTracks().length}
                        aria-label={call.videoEnabled ? t('roomCall.cameraOff') : t('roomCall.cameraOn')}
                      >
                        {call.videoEnabled ? <VideocamIcon /> : <VideocamOffIcon />}
                      </IconButton>
                    </span>
                  </Tooltip>
                  {canSwitchCamera && (
                    <Tooltip title={t('roomCall.switchCamera')}>
                      <IconButton sx={roundButton} data-testid="room-call-switch-camera" aria-label={t('roomCall.switchCamera')} onClick={() => void roomCall.switchCamera()}>
                        <CameraSwitchIcon />
                      </IconButton>
                    </Tooltip>
                  )}
                  <Tooltip title={agentPresent ? t('roomCall.agentJoined') : t('roomCall.inviteAgent')}>
                    <span>
                      <IconButton
                        sx={roundButton}
                        data-testid="room-call-invite-agent"
                        aria-label={t('roomCall.inviteAgent')}
                        onClick={() => void inviteAgent()}
                        disabled={inviting || agentPresent}
                      >
                        <AgentIcon />
                      </IconButton>
                    </span>
                  </Tooltip>
                  <Tooltip title={t('roomCall.chat')}>
                    <IconButton sx={{ ...roundButton, ...(chatOpen && { color: 'primary.light' }) }} data-testid="room-chat-toggle" aria-label={t('roomCall.chat')} aria-pressed={chatOpen} onClick={() => setChatOpen((value) => !value)}>
                      <Badge badgeContent={unread} color="error" data-testid={unread ? 'room-chat-unread' : undefined}>
                        <ChatIcon />
                      </Badge>
                    </IconButton>
                  </Tooltip>
                  <Tooltip title={t('roomCall.leave')}>
                    <IconButton
                      data-testid="room-call-leave"
                      onClick={() => void roomCall.leave()}
                      aria-label={t('roomCall.leave')}
                      sx={{ width: 44, height: 44, bgcolor: 'error.main', color: '#fff', '&:hover': { bgcolor: 'error.dark' } }}
                    >
                      <CallEndIcon />
                    </IconButton>
                  </Tooltip>
                </BoxAny>
              </BoxAny>
            </BoxAny>
          </ThemeProvider>
        </BoxAny>
        {chatOpen && <CallChat beside={chatBeside} />}
      </Paper>
      {toast}
    </>
  );
};