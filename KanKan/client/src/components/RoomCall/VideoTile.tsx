import React, { useEffect, useRef, useState } from 'react';
import { Box, Tooltip, Typography } from '@mui/material';
import { AutoAwesome as AgentIcon, MicOff as MicOffIcon } from '@mui/icons-material';
import type { RoomRoute } from '@/lib/roomCall';
import { BAR_SPACE } from './callStyles';

const BoxAny = Box as any;

export type TileRole = 'grid' | 'main' | 'thumb' | 'hidden';

export interface TileModel {
  key: string;
  testId: string;
  peerId?: string;
  name: string;
  stream: MediaStream | null;
  self: boolean;
  agent?: boolean;
  screen?: boolean;
  route?: RoomRoute | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  connectionState?: string;
  /** A shared screen on hold. */
  paused?: boolean;
  /** A button over the top right corner, except on the large picture. */
  action?: React.ReactNode;
}

interface TileProps {
  tile: TileModel;
  role: TileRole;
  fill: boolean;
  /** Longest side of a thumbnail, in pixels. */
  thumbSize?: number;
  /** The large picture shows its name only together with the controls. */
  showLabel?: boolean;
  /** Picture only; the sound plays somewhere else. */
  silent?: boolean;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: () => void;
  connectingLabel: string;
  pausedLabel: string;
  routeLabel: (route: RoomRoute) => { label: string; hint: string };
}

export const VideoTile: React.FC<TileProps> = ({
  tile,
  role,
  fill,
  thumbSize = 120,
  showLabel = true,
  silent = false,
  onClick,
  onDoubleClick,
  connectingLabel,
  pausedLabel,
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
  // Only a person can be muted; the AI assistant and a screen without sound are not.
  const muted = !tile.audioEnabled && !tile.agent && !tile.screen;
  const labelShown = !large || showLabel || connecting || muted || tile.paused;

  return (
    <BoxAny
      data-testid={tile.testId}
      data-peer-id={tile.peerId}
      data-name={tile.name}
      data-agent={tile.agent ? 'true' : undefined}
      data-screen={tile.screen ? 'true' : undefined}
      data-role={role}
      data-paused={tile.paused ? 'true' : undefined}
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
        muted={tile.self || silent}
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
        {muted && <MicOffIcon sx={{ fontSize: 16 }} data-testid="tile-muted" />}
        <Typography variant="caption" noWrap sx={{ flex: 1, minWidth: 0 }}>
          {tile.name}
        </Typography>
        {tile.paused && (
          <Typography variant="caption" sx={{ flex: 'none', color: 'warning.light' }}>
            {pausedLabel}
          </Typography>
        )}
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
      {tile.action && (role === 'thumb' || role === 'grid') && (
        <BoxAny
          onClick={(e: React.MouseEvent) => e.stopPropagation()}
          onDoubleClick={(e: React.MouseEvent) => e.stopPropagation()}
          sx={{ position: 'absolute', right: 4, top: 4 }}
        >
          {tile.action}
        </BoxAny>
      )}
    </BoxAny>
  );
};
