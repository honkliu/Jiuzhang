import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { Friend, RoomLine } from '../types';
import { errText, serverText, toast } from '../text';
import { socket } from '../ws';

interface Props {
  placeId: string;
  placeName: string;
  friendsHere: Friend[];
  /** Friends visible in this room's company list (present now, or who have been here). */
  friendsSeen: Friend[];
  onClose: () => void;
}

/**
 * Talking inside a room. The conversation is bound to the place: a line can only be sent while both
 * people stand here, it is posted to their normal KanKan chat, and the room remembers what was said
 * here. A friend who is elsewhere can only be pinged.
 */
export function PlaceChat({ placeId, placeName, friendsHere, friendsSeen, onClose }: Props) {
  const { t } = useLanguage();
  const candidates = friendsHere.length > 0 ? friendsHere : friendsSeen;
  const [withUserId, setWithUserId] = useState<string | null>(candidates[0]?.userId ?? null);
  const [lines, setLines] = useState<RoomLine[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const withFriend = candidates.find(f => f.userId === withUserId) ?? null;
  const here = withFriend ? withFriend.atPlaceId === placeId : false;

  const load = useCallback(async () => {
    if (!withUserId) { setLines([]); return; }
    try {
      setLines(await api.room(placeId, withUserId));
      setError(null);
    } catch (e) {
      setError(errText(t, e, 'mol.chat.loadFailed'));
    }
  }, [placeId, withUserId, t]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => socket.on((e) => {
    if (e.type !== 'roomMessage' || e.placeId !== placeId) return;
    const line = e.payload as RoomLine;
    if (line.senderUserId === withUserId) void load();
  }), [placeId, withUserId, load]);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const send = async () => {
    const body = draft.trim();
    if (!body || !withUserId) return;
    setBusy(true);
    try {
      await api.sendRoom(placeId, withUserId, body);
      setDraft('');
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.chat.sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  const ping = async () => {
    if (!withUserId) return;
    setBusy(true);
    try {
      await api.ping(placeId, withUserId, draft.trim() || undefined);
      setDraft('');
      toast(t('mol.chat.pinged'));
    } catch (e) {
      toast(errText(t, e, 'mol.chat.sendFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside className="mol-chat" aria-label={t('mol.chat.title')}>
      <header>
        <h3>{t('mol.chat.at').replace('{place}', placeName)}</h3>
        <button type="button" onClick={onClose} aria-label={t('common.close')}>×</button>
      </header>

      {candidates.length === 0 ? (
        <p className="mol-muted mol-chat-empty">{t('mol.chat.noFriends')}</p>
      ) : (
        <>
          <label className="mol-chat-with">
            <span>{t('mol.chat.with')}</span>
            <select value={withUserId ?? ''} onChange={e => setWithUserId(e.target.value)}>
              {candidates.map(f => (
                <option key={f.userId} value={f.userId}>
                  {f.name}{f.atPlaceId === placeId ? ' · ' + t('mol.chat.here') : ''}
                </option>
              ))}
            </select>
          </label>

          {!here && (
            <p className="mol-warn">{t('mol.chat.notHere').replace('{name}', withFriend?.name ?? '')}</p>
          )}

          <div className="mol-chat-lines" ref={listRef}>
            {error && <p className="mol-error">{error}</p>}
            {!error && lines.length === 0 && (
              <p className="mol-muted">{t('mol.chat.empty')}</p>
            )}
            {lines.map(line => (
              <div key={line.id} className={'mol-line' + (line.mine ? ' mine' : '')}>
                <span className="who">{line.mine ? t('mol.chat.you') : line.senderName}</span>
                <span className="body">{line.body}</span>
                <time dateTime={line.at}>{new Date(line.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
              </div>
            ))}
          </div>

          <div className="mol-chat-input">
            <textarea
              value={draft}
              rows={2}
              maxLength={1000}
              placeholder={here ? t('mol.chat.placeholder') : t('mol.chat.pingPlaceholder')}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void (here ? send() : ping()); }
              }}
            />
            {here ? (
              <button type="button" className="mol-btn" disabled={busy || !draft.trim()} onClick={() => void send()}>
                {t('mol.chat.send')}
              </button>
            ) : (
              <button type="button" className="mol-btn" disabled={busy} onClick={() => void ping()}>
                {t('mol.chat.ping')}
              </button>
            )}
          </div>
          <p className="mol-chat-note">{t('mol.chat.bridgeNote')}</p>
        </>
      )}
    </aside>
  );
}