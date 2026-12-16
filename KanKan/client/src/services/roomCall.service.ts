import { useSyncExternalStore } from 'react';
import { RoomCall, type RoomCallSnapshot } from '@/lib/roomCall';

/** One call per tab; it lives outside React so it survives navigation. */
export const roomCall = new RoomCall({ hubUrl: '/hub/room' });

export function useRoomCall(): RoomCallSnapshot {
  return useSyncExternalStore(roomCall.subscribe, roomCall.getSnapshot);
}
