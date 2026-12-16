import { useSyncExternalStore } from 'react';
import { RoomCall, type RoomCallSnapshot } from '@/lib/roomCall';

/** One call per tab; it lives outside React so it survives navigation. */
// In dev, reuse it across Vite hot reloads: a second instance would leave the first one in the room as a clone.
export const roomCall: RoomCall = import.meta.hot?.data.roomCall ?? new RoomCall({ hubUrl: '/hub/room' });
if (import.meta.hot) import.meta.hot.data.roomCall = roomCall;

export function useRoomCall(): RoomCallSnapshot {
  return useSyncExternalStore(roomCall.subscribe, roomCall.getSnapshot);
}
