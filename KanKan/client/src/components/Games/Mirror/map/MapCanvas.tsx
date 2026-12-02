import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import type { Friend, PlaceSummary } from '../types';
import {
  MAX_ZOOM, MIN_ZOOM, TILE, boundsOf, markerOffset, project, spriteFor, unproject,
  type LatLng, type WorldPoint
} from './geo';
import { useTiles, visibleTileKeys, type MapTileConfig } from './useTiles';

export interface MapMarker {
  place: PlaceSummary;
  friend?: Friend;
}

interface Props {
  center: LatLng;
  zoom: number;
  places: PlaceSummary[];
  friends: Friend[];
  /** The player's own active place, if any. */
  presencePlaceId: string | null;
  onZoomChange: (zoom: number) => void;
  onCenterChange: (center: LatLng) => void;
  onOpenPlace: (id: string) => void;
  onOpenFriend: (userId: string) => void;
  /** When set, tapping empty map drops a pin and reports its coordinates. */
  pickMode?: boolean;
  onPick?: (p: LatLng) => void;
  /** A draft pin shown while creating a place. */
  pin?: LatLng | null;
  height: number;
  /** Real basemap configuration from GET /api/mirror/map. */
  tiles: MapTileConfig | null;
  /** Which provider coordinate system the tiles use; stored pins are always WGS-84. */
  scheme: 'wgs' | 'gcj';
  /** Required attribution text for the tile provider. */
  attribution?: string;
}

const PAPER = '#f2ede1';
const INK = '#4a4238';

export function MapCanvas(props: Props) {
  const { t } = useLanguage();
  const {
    center, zoom, places, friends, presencePlaceId,
    onZoomChange, onCenterChange, onOpenPlace, onOpenFriend,
    pickMode, onPick, pin, height, tiles: tileConfig, scheme, attribution
  } = props;

  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 800, h: height });
  const [hovered, setHovered] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean; startCenter: LatLng } | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => setSize({ w: host.clientWidth || 800, h: host.clientHeight || height });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(host);
    return () => ro.disconnect();
  }, [height]);

  /** World point drawn at the canvas' top-left. */
  const origin = useMemo<WorldPoint>(() => {
    const c = project(center, zoom);
    return { x: c.x - size.w / 2, y: c.y - size.h / 2 };
  }, [center, zoom, size]);

  const tileKeys = useMemo(
    () => visibleTileKeys(origin.x, origin.y, size.w, size.h, zoom),
    [origin, size, zoom]
  );
  const tiles = useTiles(tileConfig, scheme, tileKeys);

  const markers = useMemo<MapMarker[]>(() => {
    const byId = new Map(places.map(p => [p.id, p]));
    const list: MapMarker[] = places.map(place => ({ place }));
    for (const friend of friends) {
      const at = friend.atPlaceId ? byId.get(friend.atPlaceId) : undefined;
      if (at) list.push({ place: at, friend });
    }
    return list;
  }, [places, friends]);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(size.w * dpr) || canvas.height !== Math.round(size.h * dpr)) {
      canvas.width = Math.round(size.w * dpr);
      canvas.height = Math.round(size.h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = PAPER;
    ctx.fillRect(0, 0, size.w, size.h);

    // ---- the real map -------------------------------------------------------
    // Tiles exist at integer zooms. Draw them at the nearest integer zoom and apply the fractional
    // remainder as a scale about the viewport centre, so panning between levels stays smooth.
    const tileZoom = Math.max(0, Math.min(19, Math.round(zoom)));
    const tileScale = Math.pow(2, zoom - tileZoom);
    const worldAtTiles = project(center, tileZoom);
    const originTiles = {
      x: worldAtTiles.x - (size.w / 2) / tileScale,
      y: worldAtTiles.y - (size.h / 2) / tileScale
    };

    if (tileConfig?.enabled && tileConfig.url) {
      ctx.save();
      ctx.translate(size.w / 2, size.h / 2);
      ctx.scale(tileScale, tileScale);
      ctx.translate(-size.w / 2, -size.h / 2);

      const count = Math.pow(2, tileZoom);
      const firstX = Math.floor(originTiles.x / TILE);
      const lastX = Math.floor((originTiles.x + size.w / tileScale) / TILE);
      const firstY = Math.floor(originTiles.y / TILE);
      const lastY = Math.floor((originTiles.y + size.h / tileScale) / TILE);

      for (let ty = firstY; ty <= lastY; ty++) {
        if (ty < 0 || ty >= count) continue;
        for (let tx = firstX; tx <= lastX; tx++) {
          const wrapped = ((tx % count) + count) % count;
          const tile = tiles[`${tileZoom}/${wrapped}/${ty}`];
          const x = tx * TILE - originTiles.x;
          const y = ty * TILE - originTiles.y;
          if (tile && !tile.failed) {
            ctx.drawImage(tile.image, x, y, TILE, TILE);
          } else {
            ctx.fillStyle = '#e9e3d6';
            ctx.fillRect(x + 0.5, y + 0.5, TILE - 1, TILE - 1);
          }
        }
      }
      ctx.restore();
    }

    const scale = Math.pow(2, zoom - 16);

    // The player's orbit: a dashed line through pinned places in orbit order.
    const orbit = places.filter(p => p.isMine && p.orbitOrder != null)
      .sort((a, b) => (a.orbitOrder ?? 0) - (b.orbitOrder ?? 0));
    if (orbit.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(122, 104, 84, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      orbit.forEach((p, i) => {
        const w = project(p, zoom);
        const x = w.x - origin.x;
        const y = w.y - origin.y;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.restore();
    }

    // Places: sprite + name plate, drawn over the real map.
    const drawn = markers.map(m => {
      const w = project(m.place, zoom);
      return { ...m, x: w.x - origin.x, y: w.y - origin.y };
    }).sort((a, b) => a.y - b.y);

    for (const m of drawn) {
      const sprite = spriteFor(m.place.look);
      const w = sprite.w * scale;
      const h = sprite.h * scale;
      drawSprite(ctx, m.x, m.y, w, h, sprite.kind, sprite.body, sprite.roof, sprite.accent);

      const isHover = hovered === m.place.id;
      if (m.place.isMine && m.place.isHomeBuilding) {
        ctx.fillStyle = '#a2653f';
        ctx.beginPath();
        ctx.arc(m.x, m.y - h - 6 * scale, Math.max(2, 2.4 * scale), 0, Math.PI * 2);
        ctx.fill();
      }
      if (m.place.id === presencePlaceId) {
        ctx.strokeStyle = 'rgba(122, 104, 84, 0.9)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(m.x, m.y + 1.5, Math.max(6, w * 0.75), Math.max(2.5, 3.2 * scale), 0, 0, Math.PI * 2);
        ctx.stroke();
      }

      if (isHover || m.friend || zoom >= 15) {
        const label = m.friend ? `${m.friend.name} · ${m.place.name}` : m.place.name;
        drawPlate(ctx, m.x, m.y - h - 6 * scale, label, m.friend ? '#8c5a3c' : INK, 11);
      }

      if (m.friend) {
        const top = m.y - h - markerOffset(zoom, sprite) - 10;
        ctx.fillStyle = m.friend.online ? '#6f9c6a' : '#8a8f96';
        ctx.beginPath();
        ctx.arc(m.x, top, 6.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    if (pin) {
      const w = project(pin, zoom);
      const x = w.x - origin.x;
      const y = w.y - origin.y;
      ctx.fillStyle = '#a2653f';
      ctx.strokeStyle = '#fbf8f0';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - 7, y - 15);
      ctx.arc(x, y - 21, 7, Math.PI * 0.86, Math.PI * 0.14, false);
      ctx.lineTo(x, y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }, [size, origin, zoom, markers, hovered, presencePlaceId, pin, tiles, tileConfig]);

  useEffect(() => { draw(); }, [draw]);

  // ---------------------------------------------------------------- interaction
  const hitTest = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const scale = Math.pow(2, zoom - 16);
    let best: { marker: MapMarker; d: number } | null = null;
    for (const m of markers) {
      const w = project(m.place, zoom);
      const px = w.x - origin.x;
      const py = w.y - origin.y;
      const sprite = spriteFor(m.place.look);
      const h = sprite.h * scale;
      const dx = x - px;
      const dy = y - (py - h / 2);
      const d = Math.hypot(dx, dy / 1.4);
      if (d < Math.max(16, sprite.w * scale * 0.8) && (!best || d < best.d)) best = { marker: m, d };
    }
    return best?.marker ?? null;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false, startCenter: center };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const hit = hitTest(e.clientX, e.clientY);
    setHovered(hit?.place.id ?? null);
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) > 3) d.moved = true;
    if (!d.moved) return;
    const c = project(d.startCenter, zoom);
    onCenterChange(unproject({ x: c.x - dx, y: c.y - dy }, zoom));
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved) return;
    const hit = hitTest(e.clientX, e.clientY);
    if (hit?.friend) { onOpenFriend(hit.friend.userId); return; }
    if (hit) { onOpenPlace(hit.place.id); return; }
    if (pickMode && onPick) {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      onPick(unproject({ x: origin.x + (e.clientX - rect.left), y: origin.y + (e.clientY - rect.top) }, zoom));
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom + (e.deltaY < 0 ? 1 : -1)));
    if (next !== zoom) onZoomChange(next);
  };

  const bounds = useMemo(() => boundsOf(origin, size.w, size.h, zoom), [origin, size, zoom]);

  return (
    <div
      ref={hostRef}
      className="mol-map"
      style={{ height }}
      onWheel={onWheel}
    >
      <canvas
        ref={canvasRef}
        style={{ width: '100%', height: '100%', cursor: pickMode ? 'crosshair' : hovered ? 'pointer' : 'grab', touchAction: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { drag.current = null; }}
        aria-label={t('mol.map.label').replace('{count}', String(places.length))}
        role="img"
        data-min-lat={bounds.minLat}
        data-max-lat={bounds.maxLat}
      />
      <div className="mol-map-zoom" role="group" aria-label={t('mol.map.zoom')}>
        <button type="button" onClick={() => onZoomChange(Math.min(MAX_ZOOM, zoom + 1))} aria-label={t('mol.map.zoomIn')}>+</button>
        <button type="button" onClick={() => onZoomChange(Math.max(MIN_ZOOM, zoom - 1))} aria-label={t('mol.map.zoomOut')}>−</button>
      </div>
      <div className="mol-map-legend">
        <span className="dot mine" />{t('mol.map.legendMine')}
        <span className="dot friend" />{t('mol.map.legendFriend')}
      </div>
      <div className="mol-map-hint">
        {pickMode ? t('mol.map.pickHint') : t('mol.map.hint')}
      </div>
      {tileConfig && !tileConfig.enabled && (
        <div className="mol-map-notice">{t('mol.map.tilesOff')}</div>
      )}
      {tileConfig?.enabled && attribution && (
        <div className="mol-map-attribution">{attribution}</div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ drawing
function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawSprite(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number,
  kind: string, body: string, roof: string, accent: string
) {
  ctx.save();
  ctx.fillStyle = 'rgba(74, 66, 56, 0.16)';
  ctx.beginPath();
  ctx.ellipse(x, y + 1, Math.max(3, w * 0.62), Math.max(1.2, h * 0.09), 0, 0, Math.PI * 2);
  ctx.fill();

  if (kind === 'tower') {
    ctx.fillStyle = body;
    ctx.fillRect(x - w / 2, y - h, w, h);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.75;
    const windows = Math.max(2, Math.round(h / 6));
    for (let i = 1; i < windows; i++) ctx.fillRect(x - w / 2 + 2, y - h + i * (h / windows), Math.max(1, w - 4), 1.2);
    ctx.globalAlpha = 1;
    ctx.fillStyle = roof;
    ctx.fillRect(x - w / 2 - 1.5, y - h - 2.5, w + 3, 3);
  } else if (kind === 'house') {
    ctx.fillStyle = body;
    ctx.fillRect(x - w / 2, y - h, w, h);
    ctx.fillStyle = roof;
    if (w > h * 1.1) {
      ctx.fillRect(x - w / 2 - 1, y - h - Math.max(2, h * 0.18), w + 2, Math.max(2, h * 0.18));
    } else {
      ctx.beginPath();
      ctx.moveTo(x - w / 2 - 1.5, y - h);
      ctx.lineTo(x, y - h - Math.max(3, h * 0.3));
      ctx.lineTo(x + w / 2 + 1.5, y - h);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(x - w * 0.22, y - h * 0.55, w * 0.44, h * 0.28);
    ctx.globalAlpha = 1;
  } else if (kind === 'shop') {
    ctx.fillStyle = body;
    ctx.fillRect(x - w / 2, y - h, w, h);
    ctx.fillStyle = roof;
    ctx.fillRect(x - w / 2 - 1.5, y - h - Math.max(2, h * 0.22), w + 3, Math.max(2, h * 0.22));
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.9;
    for (let i = 0; i < 4; i++) {
      ctx.fillRect(x - w / 2 + 1 + i * (w / 4), y - h - Math.max(2, h * 0.22), w / 8, Math.max(2, h * 0.22));
    }
    ctx.globalAlpha = 1;
  } else if (kind === 'tree') {
    ctx.fillStyle = '#8a7a62';
    ctx.fillRect(x - 1, y - h * 0.45, 2, h * 0.45);
    ctx.fillStyle = body;
    ctx.beginPath();
    ctx.arc(x, y - h * 0.62, Math.max(3, w * 0.5), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = roof;
    ctx.beginPath();
    ctx.arc(x - w * 0.18, y - h * 0.52, Math.max(2, w * 0.36), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = accent;
    ctx.beginPath();
    ctx.arc(x + w * 0.2, y - h * 0.75, Math.max(1.5, w * 0.22), 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'stall') {
    ctx.fillStyle = body;
    ctx.fillRect(x - w / 2, y - h * 0.6, w, h * 0.6);
    ctx.fillStyle = roof;
    ctx.fillRect(x - w / 2 - 1.5, y - h, w + 3, h * 0.32);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.85;
    for (let i = 0; i < 3; i++) ctx.fillRect(x - w / 2 + i * (w / 3) + 1, y - h, w / 8, h * 0.32);
    ctx.globalAlpha = 1;
  } else {
    ctx.fillStyle = body;
    roundRect(ctx, x - w / 2, y - h, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = roof;
    ctx.globalAlpha = 0.7;
    ctx.fillRect(x - w * 0.3, y - h * 0.6, w * 0.6, Math.max(1, h * 0.25));
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

/** A name plate centered above a sprite foot. */
function drawPlate(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, color: string, size: number) {
  ctx.save();
  ctx.font = `${size}px "Noto Sans SC", "Segoe UI", system-ui, sans-serif`;
  const width = ctx.measureText(text).width + 10;
  ctx.fillStyle = 'rgba(251, 248, 240, 0.94)';
  ctx.strokeStyle = 'rgba(74, 66, 56, 0.22)';
  ctx.lineWidth = 1;
  roundRect(ctx, x - width / 2, y - size - 4, width, size + 7, 4);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y - size / 2);
  ctx.restore();
}