// Realtime events over SignalR (/hub/mirror), authenticated with the KanKan JWT, with automatic reconnect.
import { HubConnection, HubConnectionBuilder, LogLevel } from '@microsoft/signalr';
import { authService } from '@/services/auth.service';
import type { WsEvent } from './types';

type Handler = (e: WsEvent) => void;

export class MirrorSocket {
  private conn: HubConnection | null = null;
  private handlers = new Set<Handler>();
  private placeId: string | null = null;

  /** Connect once; later calls only switch the room being watched. */
  connect(placeId?: string | null): void {
    if (this.conn) {
      if ((placeId ?? null) !== this.placeId) this.watch(placeId ?? null);
      return;
    }
    const conn = new HubConnectionBuilder()
      .withUrl(`/hub/mirror${placeId ? `?placeId=${encodeURIComponent(placeId)}` : ''}`, {
        accessTokenFactory: () => authService.getAccessToken() ?? ''
      })
      .withAutomaticReconnect()
      .configureLogging(LogLevel.Warning)
      .build();
    conn.on('event', (e: WsEvent) => { for (const h of this.handlers) h(e); });
    this.conn = conn;
    this.placeId = placeId ?? null;
    conn.start().catch(() => { /* views still refresh on their own actions */ });
  }

  private watch(placeId: string | null): void {
    const conn = this.conn;
    if (!conn) return;
    const previous = this.placeId;
    this.placeId = placeId;
    if (conn.state !== 'Connected') return;
    if (previous) void conn.invoke('UnwatchPlace', previous).catch(() => {});
    if (placeId) void conn.invoke('WatchPlace', placeId).catch(() => {});
  }

  get connected(): boolean {
    return this.conn?.state === 'Connected';
  }

  /** Subscribe to events; returns an unsubscribe function. */
  on(h: Handler): () => void {
    this.handlers.add(h);
    return () => { this.handlers.delete(h); };
  }

  close(): void {
    const conn = this.conn;
    this.conn = null;
    this.placeId = null;
    if (conn) void conn.stop();
  }
}

export const socket = new MirrorSocket();