import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import createCache from '@emotion/cache';
import { CacheProvider } from '@emotion/react';
import { Box, IconButton } from '@mui/material';
import {
  Mic as MicIcon,
  MicOff as MicOffIcon,
  StopScreenShare as StopSharingIcon,
  Videocam as VideocamIcon,
  VideocamOff as VideocamOffIcon,
} from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import { fitGrid, type RoomRoute } from '@/lib/roomCall';
import { roomCall, useRoomCall } from '@/services/roomCall.service';
import { VideoTile, type TileModel } from './VideoTile';
import { offButton, roundButton } from './callStyles';

const BoxAny = Box as any;
const GAP = 4;
const BAR_HEIGHT = 56;

interface CallPipProps {
  /** The browser's floating window (Document Picture-in-Picture). */
  win: Window;
  tiles: TileModel[];
  labels: { connectingLabel: string; routeLabel: (route: RoomRoute) => { label: string; hint: string } };
}

/** The other people and the call controls, on top of whatever the user is sharing. */
export const CallPip: React.FC<CallPipProps> = ({ win, tiles, labels }) => {
  const { t } = useLanguage();
  const call = useRoomCall();
  // The window is a document of its own, so it needs its own copy of the styles.
  const cache = useMemo(() => createCache({ key: 'pip', container: win.document.head }), [win]);
  // A resize observer belongs to the call page, which does not run while that tab is hidden.
  const [box, setBox] = useState({ width: win.innerWidth, height: win.innerHeight });
  useEffect(() => {
    const onResize = () => setBox({ width: win.innerWidth, height: win.innerHeight });
    onResize();
    win.addEventListener('resize', onResize);
    return () => win.removeEventListener('resize', onResize);
  }, [win]);
  useEffect(() => {
    Object.assign(win.document.body.style, { margin: '0', background: '#000', overflow: 'hidden' });
  }, [win]);

  const micLabel = call.audioEnabled ? t('roomCall.mute') : t('roomCall.unmute');
  const cameraLabel = call.videoEnabled ? t('roomCall.cameraOff') : t('roomCall.cameraOn');
  const fit = fitGrid(tiles.length, box.width, box.height - BAR_HEIGHT, GAP);

  return createPortal(
    <CacheProvider value={cache}>
      <BoxAny data-testid="room-call-pip" sx={{ height: '100vh', display: 'flex', flexDirection: 'column', color: '#fff' }}>
        <BoxAny
          sx={{
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            display: 'grid',
            gap: `${GAP}px`,
            justifyContent: 'center',
            alignContent: 'center',
            gridTemplateColumns: `repeat(${fit.cols}, ${fit.tileWidth}px)`,
            gridAutoRows: `${fit.tileHeight}px`,
          }}
        >
          {tiles.map((tile) => (
            <VideoTile key={tile.key} tile={tile} role="grid" fill silent {...labels} />
          ))}
        </BoxAny>
        <BoxAny sx={{ flex: 'none', height: BAR_HEIGHT, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1 }}>
          <IconButton
            sx={call.audioEnabled ? roundButton : offButton}
            title={micLabel}
            aria-label={micLabel}
            disabled={!call.localStream?.getAudioTracks().length}
            onClick={() => roomCall.setAudioEnabled(!call.audioEnabled)}
          >
            {call.audioEnabled ? <MicIcon /> : <MicOffIcon />}
          </IconButton>
          <IconButton
            sx={call.videoEnabled ? roundButton : offButton}
            title={cameraLabel}
            aria-label={cameraLabel}
            disabled={!call.localStream?.getVideoTracks().length}
            onClick={() => roomCall.setVideoEnabled(!call.videoEnabled)}
          >
            {call.videoEnabled ? <VideocamIcon /> : <VideocamOffIcon />}
          </IconButton>
          {call.sharedScreen && (
            <IconButton
              sx={{ ...roundButton, bgcolor: 'error.main', '&:hover': { bgcolor: 'error.dark' } }}
              title={t('roomCall.stopSharing')}
              aria-label={t('roomCall.stopSharing')}
              onClick={() => roomCall.stopSharing()}
            >
              <StopSharingIcon />
            </IconButton>
          )}
        </BoxAny>
      </BoxAny>
    </CacheProvider>,
    win.document.body,
  );
};
