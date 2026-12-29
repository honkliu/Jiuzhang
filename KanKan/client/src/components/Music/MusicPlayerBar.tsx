import React from 'react';
import { Popover, Slider } from '@mui/material';
import {
  Pause as PauseIcon,
  PlayArrow as PlayArrowIcon,
  PlaylistPlay as PlaylistPlayIcon,
  Repeat as RepeatIcon,
  RepeatOne as RepeatOneIcon,
  SkipNext as SkipNextIcon,
  SkipPrevious as SkipPreviousIcon,
  VolumeOff as VolumeOffIcon,
  VolumeUp as VolumeUpIcon,
} from '@mui/icons-material';
import { useLanguage } from '@/i18n/LanguageContext';
import type { MusicColors } from './musicStyles';
import type { MusicPlayer } from './useMusicPlayer';

const LOOP_ICONS = { off: PlaylistPlayIcon, album: RepeatIcon, one: RepeatOneIcon };

function formatTime(seconds: number): string {
  const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

interface MusicPlayerBarProps {
  player: MusicPlayer;
  colors: MusicColors;
  compact: boolean;
  title: string;
  album: string;
  canStart: boolean;
  onStart: () => void;
  onShowCurrent: () => void;
}

export const MusicPlayerBar: React.FC<MusicPlayerBarProps> = ({
  player, colors, compact, title, album, canStart, onStart, onShowCurrent,
}) => {
  const { t } = useLanguage();
  const [volumeAnchor, setVolumeAnchor] = React.useState<HTMLElement | null>(null);
  const { current, isPlaying, position, duration, loopMode } = player;
  const LoopIcon = LOOP_ICONS[loopMode];
  const silent = player.muted || player.volume === 0;
  const VolumeIcon = silent ? VolumeOffIcon : VolumeUpIcon;
  const loopLabel = t(`music.loop.${loopMode}`);
  const muteLabel = t(silent ? 'music.unmute' : 'music.mute');
  const times = `${formatTime(position)} / ${formatTime(duration)}`;

  const seekBar = (
    <Slider
      className="seek"
      size="small"
      aria-label={t('music.seek')}
      aria-valuetext={times}
      disabled={!current}
      min={0}
      max={Math.max(duration, 0.1)}
      step={0.1}
      value={Math.min(position, Math.max(duration, 0.1))}
      onChange={(_, value) => player.seek(value as number)}
    />
  );

  return (
    <div className="player" data-testid="music-player">
      <button
        type="button"
        className="now"
        disabled={!current}
        title={current ? `${title} · ${album}` : undefined}
        aria-label={current ? `${t('music.showCurrent')}: ${title}` : t('music.showCurrent')}
        onClick={onShowCurrent}
      >
        <span className="name" data-testid="music-current-title">{title}</span>
        {current && <span className="from">{compact ? `${times} · ${album}` : album}</span>}
      </button>
      <div>
        <div className="controls">
          <button
            type="button"
            className={`icon small${loopMode === 'off' ? '' : ' on'}`}
            aria-label={loopLabel}
            title={loopLabel}
            onClick={player.cycleLoopMode}
          >
            <LoopIcon />
          </button>
          <button
            type="button"
            className="icon"
            aria-label={t('music.previousTrack')}
            disabled={!player.canGoBack}
            onClick={() => player.step(-1)}
          >
            <SkipPreviousIcon />
          </button>
          <button
            type="button"
            className="toggle"
            aria-label={t(isPlaying ? 'music.pause' : 'music.play')}
            disabled={!current && !canStart}
            onClick={current ? player.toggle : onStart}
          >
            {isPlaying ? <PauseIcon /> : <PlayArrowIcon />}
          </button>
          <button
            type="button"
            className="icon"
            aria-label={t('music.nextTrack')}
            disabled={!player.canGoForward}
            onClick={() => player.step(1)}
          >
            <SkipNextIcon />
          </button>
          {!compact && player.canSetVolume && (
            <button
              type="button"
              className="icon small"
              aria-label={t('music.volume')}
              title={t('music.volume')}
              aria-haspopup="dialog"
              aria-expanded={Boolean(volumeAnchor)}
              onClick={(event) => setVolumeAnchor(event.currentTarget)}
            >
              <VolumeIcon />
            </button>
          )}
        </div>
        {compact ? seekBar : (
          <div className="progress">
            <span className="time">{formatTime(position)}</span>
            {seekBar}
            <span className="time">{formatTime(duration)}</span>
          </div>
        )}
      </div>
      <Popover
        open={Boolean(volumeAnchor) && !compact}
        anchorEl={volumeAnchor}
        onClose={() => setVolumeAnchor(null)}
        disableScrollLock
        anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
        transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        slotProps={{
          paper: {
            sx: {
              mt: -1,
              width: 44,
              pt: 2,
              pb: 0.5,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 1,
              border: 0,
              borderRadius: '12px',
              bgcolor: colors.card,
              color: colors.text,
              '& button': {
                width: 32,
                height: 32,
                p: 0,
                border: 0,
                borderRadius: '8px',
                background: 'none',
                color: 'inherit',
                display: 'grid',
                placeItems: 'center',
                cursor: 'pointer',
              },
              '& button svg': { fontSize: 20 },
            },
          },
        }}
      >
        <Slider
          orientation="vertical"
          size="small"
          aria-label={t('music.volume')}
          value={player.muted ? 0 : Math.round(player.volume * 100)}
          onChange={(_, value) => player.changeVolume((value as number) / 100)}
          sx={{ height: 100, color: colors.playing }}
        />
        <button type="button" aria-label={muteLabel} title={muteLabel} onClick={player.toggleMuted}>
          <VolumeIcon />
        </button>
      </Popover>
    </div>
  );
};
