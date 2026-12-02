// Mirror of Life is mounted under /games/mirror inside KanKan; every in-game route is relative to it.
export const MIRROR_BASE = '/games/mirror';

/** Map a game-internal absolute path ('/', '/place/123') to the mounted KanKan route. */
export function mirrorPath(path: string): string {
  if (!path || path === '/') return MIRROR_BASE;
  return MIRROR_BASE + (path.startsWith('/') ? path : '/' + path);
}

/** Base for all REST calls served by the KanKan server. */
export const MIRROR_API = '/api/mirror';