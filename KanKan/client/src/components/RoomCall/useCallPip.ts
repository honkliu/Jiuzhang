import { useCallback, useEffect, useRef, useState } from 'react';
import { capturesWholeMonitor } from '@/lib/roomCall';
import { roomCall } from '@/services/roomCall.service';

interface DocumentPictureInPicture {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

const pictureInPicture = (window as { documentPictureInPicture?: DocumentPictureInPicture }).documentPictureInPicture;
// Not in TypeScript's DOM types yet.
const AUTO_PIP = 'enterpictureinpicture' as MediaSessionAction;

/**
 * The small window that stays on top while a screen is shared. The browser opens it by itself when
 * the user goes to another tab, and closes it when they come back. It never opens by itself on a
 * shared monitor, where the others would see it too.
 *
 * `picking` is true from the click on "share" until sharing has started: a browser that switches
 * to the chosen tab does so before the page hears about the choice.
 */
export function useCallPip(sharedStream: MediaStream | null, picking: boolean) {
  const [pip, setPip] = useState<Window | null>(null);
  const wanted = picking || !!sharedStream;
  const wantedRef = useRef(wanted);
  wantedRef.current = wanted;

  const open = useCallback(async () => {
    if (!pictureInPicture) return;
    try {
      const win = await pictureInPicture.requestWindow({ width: 360, height: 300 });
      if (!wantedRef.current) return win.close();
      win.addEventListener('pagehide', () => setPip((current) => (current === win ? null : current)), { once: true });
      setPip(win);
    } catch (error) {
      console.warn('[roomCall] the floating window could not be opened', error);
    }
  }, []);

  useEffect(() => {
    if (!wanted || !pictureInPicture || !('mediaSession' in navigator)) return;
    const onAutoPip = () => {
      const shared = roomCall.getSnapshot().sharedScreen;
      if (!shared || !capturesWholeMonitor(shared.stream)) void open();
    };
    try {
      navigator.mediaSession.setActionHandler(AUTO_PIP, onAutoPip);
    } catch {
      // This browser opens the window only from the button.
      return;
    }
    return () => navigator.mediaSession.setActionHandler(AUTO_PIP, null);
  }, [wanted, open]);

  // The window goes away with the sharing, and with the call.
  useEffect(() => {
    if (!wanted) pip?.close();
  }, [wanted, pip]);
  useEffect(() => () => pip?.close(), [pip]);
  // Opened while picking, and then a whole monitor was picked.
  const pipRef = useRef(pip);
  pipRef.current = pip;
  useEffect(() => {
    if (sharedStream && capturesWholeMonitor(sharedStream)) pipRef.current?.close();
  }, [sharedStream]);

  const toggle = useCallback(() => (pipRef.current ? pipRef.current.close() : void open()), [open]);
  return { pip, supported: !!pictureInPicture, toggle };
}
