import { useEffect, useRef, useState } from 'react';
import { authService } from '@/services/auth.service';
import { TILE } from './geo';

export interface MapTileConfig {
  enabled: boolean;
  url: string | null;
  size: number;
  provider: string;
}

export interface TileImage {
  image: HTMLImageElement;
  failed: boolean;
}

const MAX_CACHED_TILES = 600;
const MAX_CONCURRENT = 6;

/**
 * Loads the real map tiles the viewport needs.
 *
 * Tiles are fetched with `fetch` rather than `<img src>`, because the tile route requires the
 * KanKan JWT and an Image element cannot send an Authorization header. The response blob is turned
 * into an object URL, which is what gets drawn.
 *
 * The effect is keyed on a joined string rather than the key array: the caller builds that array
 * fresh on every render, and an array dependency would restart the effect several times a second.
 */
export function useTiles(config: MapTileConfig | null, scheme: 'wgs' | 'gcj', visible: string[]) {
  const [cache, setCache] = useState<Record<string, TileImage>>({});
  const inFlight = useRef<Set<string>>(new Set());
  const keyList = visible.join('|');

  useEffect(() => {
    if (!config?.enabled || !config.url || !keyList) return;

    const keys = keyList.split('|');
    const needed = keys.filter(key => !inFlight.current.has(key));
    if (needed.length === 0) return;

    let cancelled = false;
    const token = authService.getAccessToken();

    const load = async (key: string): Promise<void> => {
      if (inFlight.current.has(key)) return;
      inFlight.current.add(key);
      const [z, x, y] = key.split('/').map(Number);
      const url = config.url!
        .replace('{z}', String(z))
        .replace('{x}', String(x))
        .replace('{y}', String(y))
        .replace('{scheme}', scheme);

      let objectUrl: string | null = null;
      let failed = false;
      try {
        const res = await fetch(url, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
          credentials: 'same-origin'
        });
        if (!res.ok) {
          failed = true;
        } else {
          objectUrl = URL.createObjectURL(await res.blob());
        }
      } catch {
        failed = true;
      }
      inFlight.current.delete(key);
      if (cancelled && objectUrl) { URL.revokeObjectURL(objectUrl); return; }

      const image = new Image();
      if (objectUrl) {
        await new Promise<void>((resolve) => {
          image.onload = () => resolve();
          image.onerror = () => { failed = true; resolve(); };
          image.src = objectUrl!;
        });
      }

      setCache(prev => {
        if (prev[key]) return prev;
        const next = { ...prev, [key]: { image, failed } };
        const count = Object.keys(next).length;
        if (count <= MAX_CACHED_TILES) return next;
        // Coarse trim: keep what is on screen, drop the rest.
        const keep = new Set(keys);
        const trimmed: Record<string, TileImage> = {};
        for (const k of Object.keys(next)) if (keep.has(k)) trimmed[k] = next[k];
        return trimmed;
      });
    };

    // Bounded parallelism: browsers cap connections anyway, and this keeps the queue visible.
    let index = 0;
    const workers = Array.from({ length: Math.min(MAX_CONCURRENT, needed.length) }, async () => {
      while (index < needed.length) {
        const key = needed[index++];
        await load(key);
      }
    });
    void Promise.all(workers);

    // Deliberately not keyed on `cache`: this effect writes into it, and depending on it would make
    // the effect re-run once per tile. `inFlight` already prevents duplicate requests.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config?.enabled, config?.url, scheme, keyList]);

  return cache;
}

/** The tile keys covering a viewport, at integer zoom. */
export function visibleTileKeys(originX: number, originY: number, width: number, height: number, zoom: number): string[] {
  const z = Math.max(0, Math.round(zoom));
  const count = Math.pow(2, z);
  const firstX = Math.floor(originX / TILE);
  const lastX = Math.floor((originX + width) / TILE);
  const firstY = Math.floor(originY / TILE);
  const lastY = Math.floor((originY + height) / TILE);
  const keys: string[] = [];
  for (let ty = firstY; ty <= lastY; ty++) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = firstX; tx <= lastX; tx++) {
      // Wrap the world horizontally so panning past the antimeridian still draws.
      const wrappedX = ((tx % count) + count) % count;
      keys.push(`${z}/${wrappedX}/${ty}`);
    }
  }
  return keys;
}