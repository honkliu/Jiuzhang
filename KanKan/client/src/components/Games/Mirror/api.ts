// Typed REST client. Requests carry the KanKan JWT; a 401 triggers one token refresh,
// the same shape the HoMM client uses.
import { authService } from '@/services/auth.service';
import { MIRROR_API } from './paths';
import type {
  ActionDef, Friend, FriendMap, MapInfo, Me, PlaceDetail, PlaceSearchHit, PlaceSummary,
  RoomLine, TimelineResponse
} from './types';

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

let refreshing: Promise<string> | null = null;

function refreshAccessToken(): Promise<string> {
  if (!refreshing) {
    refreshing = authService.refreshToken().finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function send(method: string, path: string, body?: unknown, retried = false): Promise<Response> {
  const token = authService.getAccessToken();
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin'
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Please try again.');
  }
  if (res.status === 401 && !retried) {
    try {
      await refreshAccessToken();
    } catch {
      authService.clearAuth();
      window.location.href = '/login';
      throw new ApiError(401, 'Your session has expired. Please sign in again.');
    }
    return send(method, path, body, true);
  }
  return res;
}

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try { json = JSON.parse(text); } catch { json = text; }
  }
  if (!res.ok) {
    const message = json && typeof json === 'object' && 'error' in json
      ? String((json as { error: unknown }).error)
      : `Request failed (${res.status}).`;
    throw new ApiError(res.status, message);
  }
  return json;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  if (res.status === 204) return undefined as T;
  return (await readJson(res)) as T;
}

const q = (params: Record<string, string | number | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') search.set(k, String(v));
  const s = search.toString();
  return s ? `?${s}` : '';
};

export interface PlaceDraft {
  name: string;
  category: string;
  look: string;
  lat: number;
  lng: number;
  address: string;
  visibility?: string;
  note?: string;
}

export const api = {
  me: () => request<Me>('GET', `${MIRROR_API}/me`),

  /** Whether real map tiles and place search are configured on the server. */
  mapInfo: () => request<MapInfo>('GET', `${MIRROR_API}/map`),

  onboard: (draft: PlaceDraft, isHome: boolean) =>
    request<{ placeId: string }>('POST', `${MIRROR_API}/onboard`, { ...draft, isHome }),

  searchPlaces: (text: string, near?: { lat: number; lng: number }) =>
    request<PlaceSearchHit[]>('GET', `${MIRROR_API}/places/search${q({ q: text, lat: near?.lat, lng: near?.lng })}`),

  places: (scope: 'mine' | 'friends' | 'all' = 'all', bounds?: { minLat: number; maxLat: number; minLng: number; maxLng: number }) =>
    request<PlaceSummary[]>('GET', `${MIRROR_API}/places${q({ scope, ...bounds })}`),

  createPlace: (draft: PlaceDraft) => request<{ placeId: string }>('POST', `${MIRROR_API}/places`, draft),

  updatePlace: (id: string, patch: Partial<PlaceDraft> & { orbitOrder?: number | null; isHomeBuilding?: boolean }) =>
    request<void>('PUT', `${MIRROR_API}/places/${id}`, patch),

  deletePlace: (id: string) => request<void>('DELETE', `${MIRROR_API}/places/${id}`),

  place: (id: string) => request<PlaceDetail>('GET', `${MIRROR_API}/places/${id}`),

  panorama: (id: string) => request<{ category: string; look: string; generated: boolean }>('GET', `${MIRROR_API}/places/${id}/panorama`),

  checkIn: (id: string) => request<unknown>('POST', `${MIRROR_API}/places/${id}/checkin`),
  leave: (id: string) => request<void>('POST', `${MIRROR_API}/places/${id}/leave`),

  play: (id: string, actionKey: string, note?: string, participantUserIds?: string[]) =>
    request<{ eventId: string; reflection: unknown; placeReflection: string }>(
      'POST', `${MIRROR_API}/places/${id}/actions`, { actionKey, note, participantUserIds }),

  timeline: (params: { placeId?: string; month?: string; offset?: number }) =>
    request<TimelineResponse>('GET', `${MIRROR_API}/timeline${q(params)}`),

  friends: () => request<Friend[]>('GET', `${MIRROR_API}/friends`),
  friendMap: (userId: string) => request<FriendMap>('GET', `${MIRROR_API}/friends/${encodeURIComponent(userId)}/map`),
  ping: (id: string, friendUserId: string, message?: string) =>
    request<void>('POST', `${MIRROR_API}/places/${id}/ping`, { friendUserId, message }),

  room: (id: string, withUserId: string, limit = 50) =>
    request<RoomLine[]>('GET', `${MIRROR_API}/places/${id}/chat${q({ with: withUserId, limit })}`),
  sendRoom: (id: string, withUserId: string, body: string) =>
    request<{ messageId: string; chatId: string; lineId: string }>(
      'POST', `${MIRROR_API}/places/${id}/chat`, { withUserId, body }),

  settings: () => request<{ showMeToFriends: boolean }>('GET', `${MIRROR_API}/settings`),
  updateSettings: (showMeToFriends: boolean) => request<void>('PUT', `${MIRROR_API}/settings`, { showMeToFriends })
};