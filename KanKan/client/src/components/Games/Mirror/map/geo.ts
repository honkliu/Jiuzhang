// Web Mercator projection, tile maths and the small building sprites for the mirror map.
// Pure functions only, so the map view stays a rendering shell.

export interface LatLng { lat: number; lng: number; }
export interface WorldPoint { x: number; y: number; }

/** Zoom range for a real raster basemap: z1 (world) to z19 (building footprints). */
export const MIN_ZOOM = 1;
export const MAX_ZOOM = 19;
export const TILE = 256;

/** Project a coordinate to world pixels at a zoom level (standard Web Mercator, EPSG:3857). */
export function project(p: LatLng, zoom: number): WorldPoint {
  const scale = TILE * Math.pow(2, zoom);
  const lat = Math.max(-85.0511, Math.min(85.0511, p.lat));
  const x = (p.lng + 180) / 360 * scale;
  const sin = Math.sin((lat * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale;
  return { x, y };
}

/** Inverse of {@link project}, used when the user taps to drop a pin. */
export function unproject(p: WorldPoint, zoom: number): LatLng {
  const scale = TILE * Math.pow(2, zoom);
  const lng = (p.x / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * p.y) / scale;
  const lat = (180 / Math.PI) * Math.atan(Math.sinh(n));
  return { lat: round6(lat), lng: round6(lng) };
}

export function round6(v: number): number {
  return Math.round(v * 1e6) / 1e6;
}

/** Visible coordinate bounds for a viewport given its top-left world point. */
export function boundsOf(topLeft: WorldPoint, width: number, height: number, zoom: number): {
  minLat: number; maxLat: number; minLng: number; maxLng: number;
} {
  const a = unproject(topLeft, zoom);
  const b = unproject({ x: topLeft.x + width, y: topLeft.y + height }, zoom);
  return { minLat: Math.min(a.lat, b.lat), maxLat: Math.max(a.lat, b.lat), minLng: Math.min(a.lng, b.lng), maxLng: Math.max(a.lng, b.lng) };
}

/** Distance in metres between two coordinates (haversine); used for "nearby" ranking. */
export function distanceMeters(a: LatLng, b: LatLng): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const s = Math.sin(dLat / 2) ** 2
    + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * A tile URL for the server proxy. `scheme` selects the provider's coordinate system:
 *   'wgs' → WGS-84 tiles (OpenStreetMap)
 *   'gcj' → GCJ-02 tiles (AMap/高德 inside mainland China)
 * Pin coordinates this app stores are always WGS-84.
 */
export function tileUrl(baseUrl: string, z: number, x: number, y: number, scheme: 'wgs' | 'gcj'): string {
  return baseUrl
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{y}', String(y))
    .replace('{scheme}', scheme);
}

export type SpriteKind = 'tower' | 'shop' | 'house' | 'tree' | 'ridge' | 'stall';

export interface Sprite {
  kind: SpriteKind;
  /** Body width in world pixels at zoom 16; scaled by 2^(zoom-16). */
  w: number;
  h: number;
  body: string;
  roof: string;
  accent: string;
}

/** A look key maps to a small building silhouette drawn on top of the real tiles. */
export const SPRITES: Record<string, Sprite> = {
  glass_tower: { kind: 'tower', w: 18, h: 30, body: '#8fa6b8', roof: '#6d8496', accent: '#dceaf2' },
  stone_tower: { kind: 'tower', w: 20, h: 26, body: '#a9a094', roof: '#7f766a', accent: '#e6ddd0' },
  garden_office: { kind: 'tower', w: 24, h: 18, body: '#9fb39a', roof: '#77896f', accent: '#e2ecdc' },
  lowrise_block: { kind: 'tower', w: 26, h: 14, body: '#b0a79a', roof: '#867c6e', accent: '#efe7da' },

  house: { kind: 'house', w: 16, h: 14, body: '#d9c9ac', roof: '#a2653f', accent: '#3c2f22' },
  apartment: { kind: 'house', w: 18, h: 22, body: '#c8bca8', roof: '#8f6a4a', accent: '#40352a' },
  courtyard: { kind: 'house', w: 20, h: 14, body: '#d3c3a4', roof: '#8c5a3c', accent: '#3a2d21' },
  loft: { kind: 'house', w: 16, h: 18, body: '#bfb5a6', roof: '#7a6a58', accent: '#3b332a' },

  awning_shop: { kind: 'shop', w: 16, h: 12, body: '#e3d3b4', roof: '#b5613f', accent: '#efe8d8' },
  corner_cafe: { kind: 'shop', w: 14, h: 12, body: '#e8dcc4', roof: '#9c5a3c', accent: '#f4eddd' },
  roastery: { kind: 'shop', w: 16, h: 13, body: '#d8c8ae', roof: '#6f4a34', accent: '#efe6d4' },

  bistro: { kind: 'shop', w: 16, h: 12, body: '#e0cdb0', roof: '#8b4f3a', accent: '#f3e9d8' },
  noodle_house: { kind: 'shop', w: 14, h: 11, body: '#e6d6b8', roof: '#a2563a', accent: '#f6ead2' },
  night_market: { kind: 'stall', w: 12, h: 9, body: '#d9b88a', roof: '#b0432f', accent: '#f0d9a8' },

  gym_hall: { kind: 'house', w: 22, h: 14, body: '#9aa7ad', roof: '#6f7d84', accent: '#dfe8ea' },
  pool_house: { kind: 'house', w: 20, h: 12, body: '#a8c0c8', roof: '#6f8a94', accent: '#e4f1f5' },

  park: { kind: 'tree', w: 14, h: 14, body: '#7d9668', roof: '#5f7850', accent: '#a9bd93' },
  garden: { kind: 'tree', w: 12, h: 12, body: '#8aa273', roof: '#688055', accent: '#b6c9a0' },
  square: { kind: 'ridge', w: 22, h: 6, body: '#cfc5b2', roof: '#a99e8a', accent: '#e9e1d1' },

  street: { kind: 'ridge', w: 24, h: 5, body: '#c9bfae', roof: '#a29786', accent: '#e8e0d0' },
  alley: { kind: 'ridge', w: 18, h: 5, body: '#c4b8a6', roof: '#9c8f7d', accent: '#e5dccb' },
  bridge: { kind: 'ridge', w: 26, h: 6, body: '#b7a893', roof: '#8d7d69', accent: '#ded3c1' },

  shopfront: { kind: 'shop', w: 15, h: 11, body: '#ded0b6', roof: '#7c6a52', accent: '#f1e9da' },
  market_stall: { kind: 'stall', w: 12, h: 9, body: '#dcbf90', roof: '#a8553a', accent: '#f2ddb4' }
};

export function spriteFor(look: string): Sprite {
  return SPRITES[look] ?? SPRITES.house;
}

/** Where a friend's marker sits above a place sprite (world pixels relative to the sprite's foot). */
export function markerOffset(zoom: number, sprite: Sprite): number {
  return sprite.h * Math.pow(2, zoom - 16) + 10;
}