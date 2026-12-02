import { useCallback, useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { ActionDef, Category, Friend, Me, PlaceDetail } from '../types';
import { actionText, categoryText, reflectionText, serverText, toast } from '../text';
import { Room360, RoomFallback } from '../room/Room360';
import { useWebGL } from '../room/useWebGL';
import { ActionSheet } from './ActionSheet';
import { PlaceChat } from './PlaceChat';
import { socket } from '../ws';

interface Props {
  me: Me;
  onBack: () => void;
  onRefreshMe: () => void;
  onOpenFriend: (userId: string) => void;
}

const SCENE_MS = 4200;

/**
 * A place's interior: a 360° painted room with the play surface on top. Check in, play an action,
 * read the place's memory, and talk with a friend who is standing here.
 */
export function PlaceRoom({ me, onBack, onRefreshMe, onOpenFriend }: Props) {
  const { t } = useLanguage();
  const { placeId = '' } = useParams<{ placeId: string }>();
  const webgl = useWebGL();
  const [detail, setDetail] = useState<PlaceDetail | null>(null);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [scene, setScene] = useState('idle');
  const [busy, setBusy] = useState(false);
  const reduced = useMemo(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches, []);
  /** Which interior to draw. Comes from the server so the room look can change without a client build. */
  const [interior, setInterior] = useState<{ category: Category } | null>(null);

  const load = useCallback(async () => {
    try {
      const [d, f, p] = await Promise.all([api.place(placeId), api.friends(), api.panorama(placeId)]);
      setDetail(d);
      setFriends(f);
      setInterior({ category: (p.category as Category) ?? d.place.category });
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.common.loadFailed'));
    }
  }, [placeId, t]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    socket.connect(placeId);
    const off = socket.on((e) => {
      if (e.placeId !== placeId && e.type !== 'friendPresence' && e.type !== 'friendLeave') return;
      if (e.type === 'presence' || e.type === 'leave' || e.type === 'action' || e.type === 'roomMessage'
        || e.type === 'friendPresence' || e.type === 'friendLeave') {
        void load();
        onRefreshMe();
      }
    });
    const poll = window.setInterval(() => { if (!socket.connected) void load(); }, 15000);
    return () => { off(); window.clearInterval(poll); };
  }, [placeId, load, onRefreshMe]);

  useEffect(() => {
    if (scene === 'idle') return;
    const timer = window.setTimeout(() => setScene('idle'), SCENE_MS);
    return () => window.clearTimeout(timer);
  }, [scene]);

  if (!detail) {
    return (
      <div className="mol-room-shell">
        <div className="mol-loading">{t('mol.common.loading')}</div>
      </div>
    );
  }

  const place = detail.place;
  const iAmHere = me.presencePlaceId === placeId;
  const friendsHere = friends.filter(f => f.atPlaceId === placeId);
  const friendsSeen = friends.filter(f => f.hasMirror);

  const checkIn = async () => {
    setBusy(true);
    try {
      await api.checkIn(placeId);
      onRefreshMe();
      toast(t('mol.room.checkedIn').replace('{place}', place.name));
      await load();
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.room.checkInFailed'));
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    setBusy(true);
    try {
      await api.leave(placeId);
      onRefreshMe();
      toast(t('mol.room.left'));
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.room.checkInFailed'));
    } finally {
      setBusy(false);
    }
  };

  const play = async (action: ActionDef, note: string, participants: string[]) => {
    try {
      await api.play(placeId, action.key, note || undefined, participants);
      setSheetOpen(false);
      setScene(action.scene);
      toast(t('mol.room.played').replace('{action}', actionText(t, action.key, action.label)));
      await load();
      onRefreshMe();
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.action.failed'));
    }
  };

  return (
    <div className="mol-room-shell">
      <header className="mol-room-bar">
        <button type="button" className="mol-btn ghost" onClick={onBack}>← {t('mol.nav.map')}</button>
        <div className="mol-room-title">
          <h2>{place.name}</h2>
          <span className={'mol-chip ' + place.category}>{categoryText(t, place.category)}</span>
          <small>{place.address || place.ownerName}</small>
        </div>
        <div className="mol-room-status">
          {iAmHere ? (
            <>
              <span className="mol-here-dot" aria-hidden="true" />
              {t('mol.room.youAreHere')}
              <button type="button" className="mol-btn ghost" disabled={busy} onClick={() => void leave()}>{t('mol.room.leave')}</button>
            </>
          ) : (
            <button type="button" className="mol-btn" disabled={busy} onClick={() => void checkIn()}>{t('mol.room.checkIn')}</button>
          )}
        </div>
      </header>

      <div className="mol-room-stage">
        {webgl ? (
          <Room360 category={interior?.category ?? (place.category as Category)} scene={scene} reduced={reduced} />
        ) : (
          <RoomFallback category={interior?.category ?? (place.category as Category)} />
        )}

        <div className="mol-room-overlay">
          <div className="mol-room-left">
            <section className="mol-glass">
              <h3>{t('mol.room.hereNow')}</h3>
              {friendsHere.length === 0 && !place.ownerIsHere ? (
                <p className="mol-muted">{t('mol.room.alone')}</p>
              ) : (
                <ul className="mol-now-list">
                  {friendsHere.map(f => (
                    <li key={f.userId}>
                      <button type="button" className="mol-link" onClick={() => onOpenFriend(f.userId)}>{f.name}</button>
                      <small>{t('mol.room.friendHere')}</small>
                    </li>
                  ))}
                  {place.ownerIsHere && !place.isMine && (
                    <li><span className="name">{place.ownerName}</span><small>{t('mol.room.ownerHere')}</small></li>
                  )}
                </ul>
              )}
            </section>

            <section className="mol-glass">
              <h3>{t('mol.room.whoWasHere')}</h3>
              {detail.whoWasHere.length === 0 ? (
                <p className="mol-muted">{t('mol.room.noVisitors')}</p>
              ) : (
                <ul className="mol-now-list">
                  {detail.whoWasHere.map(v => (
                    <li key={v.userId}>
                      <span className="name">{v.name}</span>
                      <small>{new Date(v.lastAt).toLocaleDateString()} · ×{v.count}</small>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <div className="mol-room-right">
            <section className="mol-glass mol-memory">
              <h3>{t('mol.room.memory')}</h3>
              <p className="mol-reflection">
                {reflectionText(t, place.reflectionLine) || t('mol.reflection.empty')}
              </p>
              <ol className="mol-memory-list">
                {detail.memory.length === 0 && <li className="mol-muted">{t('mol.room.noMemory')}</li>}
                {detail.memory.map(item => (
                  <li key={item.id} className={item.kind}>
                    <time dateTime={item.at}>{new Date(item.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</time>
                    {item.kind === 'event' ? (
                      <span>
                        <strong>{item.actorName}</strong>{' '}
                        {actionText(t, item.actionKey ?? '', item.actionKey ?? '')}
                        {item.participantNames.length > 0 && (
                          <> {t('mol.room.withPeople').replace('{names}', item.participantNames.join(', '))}</>
                        )}
                        {item.note && <em className="mol-memory-note">{item.note}</em>}
                      </span>
                    ) : (
                      <span className="mol-memory-chat">{item.body}</span>
                    )}
                  </li>
                ))}
              </ol>
            </section>
          </div>
        </div>

        {scene !== 'idle' && (
          <div className="mol-scene-banner" role="status">
            {t('mol.room.playingScene').replace('{action}', actionText(t, scene, scene))}
          </div>
        )}
      </div>

      <footer className="mol-room-dock">
        <button type="button" className="mol-btn big" disabled={!iAmHere} onClick={() => setSheetOpen(true)}>
          {t('mol.room.playAction')}
        </button>
        <button type="button" className="mol-btn big ghost" onClick={() => setChatOpen(true)}>
          {t('mol.room.talk')}
        </button>
        {!iAmHere && <span className="mol-hint">{t('mol.room.checkInFirst')}</span>}
      </footer>

      {sheetOpen && (
        <ActionSheet
          actions={detail.actions}
          friendsHere={friendsHere}
          onClose={() => setSheetOpen(false)}
          onPlay={play}
        />
      )}

      {chatOpen && (
        <PlaceChat
          placeId={placeId}
          placeName={place.name}
          friendsHere={friendsHere}
          friendsSeen={friendsSeen}
          onClose={() => setChatOpen(false)}
        />
      )}
    </div>
  );
}