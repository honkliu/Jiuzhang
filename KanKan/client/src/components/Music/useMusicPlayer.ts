import React from 'react';
import {
  musicService,
  type MusicCatalogRecord,
  type MusicPlaybackUrl,
} from '@/services/music.service';

export const MUSIC_LOOP_MODES = ['off', 'album', 'one'] as const;
export type MusicLoopMode = (typeof MUSIC_LOOP_MODES)[number];

const LOOP_STORAGE_KEY = 'kankan.music.loop';
const VOLUME_STORAGE_KEY = 'kankan.music.volume';
const DEFAULT_VOLUME = 0.8;

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage may be unavailable; the setting then lasts for this visit only.
  }
}

function initialLoopMode(): MusicLoopMode {
  const stored = readStored(LOOP_STORAGE_KEY);
  return MUSIC_LOOP_MODES.find((mode) => mode === stored) ?? 'off';
}

function initialVolume(): number {
  const stored = readStored(VOLUME_STORAGE_KEY);
  const value = stored === null ? NaN : Number(stored);
  return value >= 0 && value <= 1 ? value : DEFAULT_VOLUME;
}

// iPhone and iPad ignore a volume set by a page: the value always reads back as 1.
function detectVolumeSupport(): boolean {
  const probe = document.createElement('audio');
  probe.volume = 0.5;
  return probe.volume === 0.5;
}

export function useMusicPlayer(onError: (failed: boolean) => void) {
  const audioRef = React.useRef<HTMLAudioElement | null>(null);
  const advancingRef = React.useRef(false);
  const requestRef = React.useRef(0);
  const currentUrlRef = React.useRef<MusicPlaybackUrl | null>(null);
  const nextUrlRef = React.useRef<{ recordId: string; playback: MusicPlaybackUrl } | null>(null);
  const [current, setCurrent] = React.useState<MusicCatalogRecord | null>(null);
  const [queue, setQueue] = React.useState<MusicCatalogRecord[]>([]);
  const [queueIndex, setQueueIndex] = React.useState(-1);
  const [isPlaying, setIsPlaying] = React.useState(false);
  const [position, setPosition] = React.useState(0);
  const [duration, setDuration] = React.useState(0);
  const [loopMode, setLoopMode] = React.useState(initialLoopMode);
  const [volume, setVolume] = React.useState(initialVolume);
  const [muted, setMuted] = React.useState(false);
  const [canSetVolume] = React.useState(detectVolumeSupport);

  const playAudio = React.useCallback((audio: HTMLAudioElement) => {
    audio.play().catch((reason: unknown) => {
      // Pausing or switching tracks aborts a pending play; that is not a failure.
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      setIsPlaying(false);
      onError(true);
    });
  }, [onError]);

  const play = React.useCallback(async (
    record: MusicCatalogRecord,
    nextQueue: MusicCatalogRecord[],
  ) => {
    const request = ++requestRef.current;
    advancingRef.current = true;
    onError(false);
    try {
      const prefetched = nextUrlRef.current;
      // Mobile browsers may suspend the page between tracks, so a prefetched track must start
      // synchronously, without awaiting anything.
      const playback = prefetched?.recordId === record.id
        && Date.parse(prefetched.playback.expiresAt) > Date.now()
        ? prefetched.playback
        : await musicService.createPlaybackUrl(record.id);
      const audio = audioRef.current;
      if (request !== requestRef.current || !audio) return;
      currentUrlRef.current = playback;
      setCurrent(record);
      setQueue(nextQueue);
      setQueueIndex(nextQueue.findIndex((item) => item.id === record.id));
      setPosition(0);
      audio.src = playback.url;
      playAudio(audio);
      advancingRef.current = false;
    } catch {
      if (request !== requestRef.current) return;
      advancingRef.current = false;
      onError(true);
    }
  }, [onError, playAudio]);

  const nextId = queueIndex < 0 ? undefined
    : (queue[queueIndex + 1] ?? (loopMode === 'off' ? undefined : queue[0]))?.id;
  React.useEffect(() => {
    nextUrlRef.current = null;
    if (!nextId) return;
    let active = true;
    musicService.createPlaybackUrl(nextId)
      .then((playback) => {
        if (active) nextUrlRef.current = { recordId: nextId, playback };
      })
      .catch(() => {
        // play requests the URL again, and reports any failure, when the track is due.
      });
    return () => {
      active = false;
    };
  }, [nextId]);

  React.useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  const replay = () => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    if (Date.parse(currentUrlRef.current?.expiresAt ?? '') > Date.now()) {
      audio.currentTime = current.playback.startSeconds ?? 0;
      setPosition(0);
      playAudio(audio);
    } else {
      void play(current, queue);
    }
  };

  const step = (offset: number) => {
    let index = queueIndex + offset;
    if (index < 0 || index >= queue.length) {
      if (loopMode === 'off' || queue.length === 0) {
        audioRef.current?.pause();
        setIsPlaying(false);
        return;
      }
      index = (index + queue.length) % queue.length;
    }
    if (index === queueIndex) replay();
    else void play(queue[index], queue);
  };

  const finishTrack = () => {
    if (advancingRef.current) return;
    if (loopMode === 'one') {
      replay();
    } else {
      audioRef.current?.pause();
      step(1);
    }
  };

  const toggle = () => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    if (audio.paused) {
      const end = current.playback.endSeconds ?? audio.duration;
      if (audio.ended || audio.currentTime >= end - 0.1) replay();
      else playAudio(audio);
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  };

  const seek = (seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !current) return;
    audio.currentTime = (current.playback.startSeconds ?? 0) + seconds;
    setPosition(seconds);
  };

  const cycleLoopMode = () => {
    const index = MUSIC_LOOP_MODES.indexOf(loopMode);
    const next = MUSIC_LOOP_MODES[(index + 1) % MUSIC_LOOP_MODES.length];
    setLoopMode(next);
    writeStored(LOOP_STORAGE_KEY, next);
  };

  const changeVolume = (value: number) => {
    setVolume(value);
    setMuted(false);
    writeStored(VOLUME_STORAGE_KEY, String(value));
  };

  const toggleMuted = () => {
    if (volume === 0) changeVolume(DEFAULT_VOLUME);
    else setMuted((value) => !value);
  };

  const audioProps: React.AudioHTMLAttributes<HTMLAudioElement> = {
    preload: 'auto',
    muted,
    onLoadedMetadata: () => {
      const audio = audioRef.current;
      if (!audio || !current) return;
      const start = current.playback.startSeconds ?? 0;
      const end = current.playback.endSeconds ?? audio.duration;
      if (start > 0) audio.currentTime = start;
      setDuration(Math.max(0, end - start));
    },
    onTimeUpdate: () => {
      const audio = audioRef.current;
      if (!audio || !current) return;
      const end = current.playback.endSeconds;
      setPosition(Math.max(0, audio.currentTime - (current.playback.startSeconds ?? 0)));
      if (end != null && audio.currentTime >= end - 0.1) finishTrack();
    },
    onPlay: () => setIsPlaying(true),
    onPause: () => setIsPlaying(false),
    onEnded: finishTrack,
    onError: () => onError(true),
  };

  return {
    audioRef,
    audioProps,
    current,
    isPlaying,
    position,
    duration,
    loopMode,
    volume,
    muted,
    canSetVolume,
    canGoBack: queueIndex >= 0 && (queueIndex > 0 || loopMode !== 'off'),
    canGoForward: queueIndex >= 0 && (queueIndex < queue.length - 1 || loopMode !== 'off'),
    play,
    toggle,
    step,
    seek,
    cycleLoopMode,
    changeVolume,
    toggleMuted,
  };
}

export type MusicPlayer = ReturnType<typeof useMusicPlayer>;
