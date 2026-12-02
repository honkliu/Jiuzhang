// Shared types mirroring the server's JSON shapes (camelCase, as System.Text.Json writes them).

export type Category =
  | 'office' | 'home' | 'cafe' | 'restaurant' | 'gym' | 'park' | 'street' | 'shop' | 'other';

export type Visibility = 'public' | 'friends' | 'private';

export interface Me {
  userId: string;
  name: string;
  mirrorId: string;
  onboarded: boolean;
  homePlaceId: string | null;
  centerLat: number;
  centerLng: number;
  showMeToFriends: boolean;
  presencePlaceId: string | null;
  presencePlaceName: string | null;
}

export interface ReflectionLine {
  kind: 'empty' | 'withFriend' | 'gathering' | 'habit' | 'regular' | 'new';
  count: number;
  name: string | null;
  action: string | null;
}

export interface PlaceSummary {
  id: string;
  name: string;
  category: Category;
  look: string;
  lat: number;
  lng: number;
  address: string;
  visibility: Visibility;
  isHomeBuilding: boolean;
  orbitOrder: number | null;
  isMine: boolean;
  ownerName: string;
  ownerId: string | null;
  eventCount: number;
  visitorCount: number;
  reflection: string;
  reflectionLine: ReflectionLine;
  ownerIsHere: boolean;
  ownerHereSince: string | null;
}

export interface ActionDef {
  key: string;
  label: string;
  categories: Category[];
  minPlayers: number;
  maxPlayers: number;
  requiresPartner: boolean;
  requiresNote: boolean;
  durationMinutes: number;
  scene: string;
}

export interface WhoWasHere {
  userId: string;
  name: string;
  lastAt: string;
  count: number;
  isFriend: boolean;
}

export interface MemoryItem {
  kind: 'event' | 'chat';
  id: string;
  at: string;
  actorUserId: string;
  actorName: string;
  actionKey: string | null;
  note: string | null;
  participantNames: string[];
  body: string | null;
  minePartner: boolean;
}

export interface PlaceDetail {
  place: PlaceSummary;
  note: string | null;
  whoWasHere: WhoWasHere[];
  memory: MemoryItem[];
  actions: ActionDef[];
}

export interface PlaceSearchHit {
  name: string;
  address: string;
  lat: number;
  lng: number;
  category: Category;
  look: string;
  score: number;
}

/** Real basemap configuration; tiles are proxied by the KanKan server. */
export interface MapTileConfig {
  enabled: boolean;
  url: string | null;
  size: number;
  provider: string;
}

export interface MapInfo {
  tiles: MapTileConfig;
  minZoom: number;
  maxZoom: number;
  attribution: string;
  /** False when no geocoder is configured; the onboarding search box is then hidden. */
  search: boolean;
}

export interface Friend {
  userId: string;
  name: string;
  avatarUrl: string;
  online: boolean;
  atPlaceId: string | null;
  atPlaceName: string | null;
  atPlaceCategory: Category | null;
  atPlaceSince: string | null;
  hasMirror: boolean;
}

export interface FriendMap {
  userId: string;
  name: string;
  places: PlaceSummary[];
}

export interface RoomLine {
  id: string;
  senderUserId: string;
  senderName: string;
  body: string;
  at: string;
  mine: boolean;
  chatId: string;
  messageId: string;
}

export interface TimelineItem {
  eventId: string;
  placeId: string;
  placeName: string;
  placeCategory: Category;
  actionKey: string;
  note: string | null;
  startedAt: string;
  participantNames: string[];
  reflectionLine: string | null;
}

export interface TimelineResponse {
  items: TimelineItem[];
  nextCursor: string | null;
}

export interface Presence {
  placeId: string | null;
  placeName: string | null;
  since: string | null;
  userId: string;
  userName: string;
}

/** Events broadcast on /hub/mirror. */
export type WsEventType =
  | 'presence' | 'leave' | 'action' | 'roomMessage'
  | 'friendPresence' | 'friendLeave' | 'sharedMoment' | 'invite'
  | 'placeCreated' | 'placeUpdated' | 'mirror' | 'settings';

export interface WsEvent {
  type: WsEventType;
  placeId: string | null;
  payload: unknown;
}