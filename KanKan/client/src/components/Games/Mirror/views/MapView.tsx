import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { Friend, MapInfo, Me, PlaceSummary } from '../types';
import { categoryText, reflectionText, serverText, toast } from '../text';
import { MapCanvas } from '../map/MapCanvas';
import type { LatLng } from '../map/geo';
import { socket } from '../ws';
import { PlaceEditor } from './PlaceEditor';

interface Props {
  me: Me;
  mapInfo: MapInfo;
  scheme: 'wgs' | 'gcj';
  onOpenPlace: (id: string) => void;
  onOpenFriend: (userId: string) => void;
  onOpenTimeline: () => void;
  onRefreshMe: () => void;
}

type Scope = 'all' | 'mine' | 'friends';

/** The mirror world: your anchored places, your friends' mirrors, and where everyone stands. */
export function MapView({ me, mapInfo, scheme, onOpenPlace, onOpenFriend, onOpenTimeline, onRefreshMe }: Props) {
  const { t } = useLanguage();
  const [places, setPlaces] = useState<PlaceSummary[]>([]);
  const [friends, setFriends] = useState<Friend[]>([]);
  const [scope, setScope] = useState<Scope>('all');
  const [zoom, setZoom] = useState(15);
  const [center, setCenter] = useState<LatLng>({
    lat: me.centerLat || 39.9219,
    lng: me.centerLng || 116.4432
  });
  const [selected, setSelected] = useState<PlaceSummary | null>(null);
  const [loading, setLoading] = useState(true);

  // Adding a place: pick a point, then fill in the form for that point.
  const [picking, setPicking] = useState(false);
  const [draftPin, setDraftPin] = useState<LatLng | null>(null);
  const [editing, setEditing] = useState<PlaceSummary | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, buddies] = await Promise.all([api.places('all'), api.friends()]);
      setPlaces(list);
      setFriends(buddies);
      setSelected(prev => (prev ? list.find(p => p.id === prev.id) ?? null : null));
    } catch (e) {
      if (e instanceof ApiError) toast(serverText(t, e.message));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    socket.connect(null);
    const off = socket.on((e) => {
      if (e.type === 'friendPresence' || e.type === 'friendLeave' || e.type === 'presence' || e.type === 'leave'
        || e.type === 'placeCreated' || e.type === 'placeUpdated' || e.type === 'sharedMoment') {
        void load();
        onRefreshMe();
      }
    });
    const poll = window.setInterval(() => { if (!socket.connected) void load(); }, 15000);
    return () => { off(); window.clearInterval(poll); };
  }, [load, onRefreshMe]);

  const visible = useMemo(() => {
    if (scope === 'mine') return places.filter(p => p.isMine);
    if (scope === 'friends') return places.filter(p => !p.isMine);
    return places;
  }, [places, scope]);

  const visibleFriends = useMemo(() => (scope === 'mine' ? [] : friends), [friends, scope]);
  const friendsHere = friends.filter(f => f.atPlaceId && f.atPlaceSince);

  const recenter = () => {
    const home = places.find(p => p.isMine && p.isHomeBuilding) ?? places.find(p => p.isMine);
    if (home) { setCenter({ lat: home.lat, lng: home.lng }); setZoom(16); setSelected(home); }
  };

  /** City scale: districts and ring roads rather than individual buildings. */
  const cityView = () => setZoom(11);

  const startAdd = () => {
    setSelected(null);
    setPicking(true);
    setDraftPin(null);
    toast(t('mol.map.pickHint'));
  };

  const cancelAdd = () => { setPicking(false); setDraftPin(null); };

  const activePlace = selected ? places.find(p => p.id === selected.id) ?? selected : null;

  return (
    <div className="mol-mapview">
      <div className="mol-mapview-main">
        <MapCanvas
          center={center}
          zoom={zoom}
          places={visible}
          friends={visibleFriends}
          presencePlaceId={me.presencePlaceId}
          onZoomChange={setZoom}
          onCenterChange={setCenter}
          onOpenPlace={(id) => { if (!picking) setSelected(places.find(p => p.id === id) ?? null); }}
          onOpenFriend={onOpenFriend}
          height={Math.max(360, Math.round(window.innerHeight * 0.66))}
          tiles={mapInfo.tiles}
          scheme={scheme}
          attribution={mapInfo.attribution}
          pickMode={picking}
          onPick={(p) => { setDraftPin(p); setPicking(false); }}
          pin={draftPin}
        />

        <div className="mol-scope" role="group" aria-label={t('mol.map.scope')}>
          {(['all', 'mine', 'friends'] as Scope[]).map(s => (
            <button key={s} type="button" className={scope === s ? 'active' : ''} onClick={() => setScope(s)}>
              {t(`mol.map.scope${s[0].toUpperCase()}${s.slice(1)}`)}
            </button>
          ))}
        </div>

        <div className="mol-mapview-actions">
          {picking ? (
            <>
              <span className="mol-picking">{t('mol.map.picking')}</span>
              <button type="button" className="mol-btn ghost" onClick={cancelAdd}>{t('mol.editor.cancel')}</button>
            </>
          ) : (
            <>
              <button type="button" className="mol-btn" onClick={startAdd}>{t('mol.map.addPlace')}</button>
              <button type="button" className="mol-btn ghost" onClick={recenter}>{t('mol.map.recenter')}</button>
              <button type="button" className="mol-btn ghost" onClick={cityView}>{t('mol.map.cityView')}</button>
              <button type="button" className="mol-btn ghost" onClick={onOpenTimeline}>{t('mol.nav.timeline')}</button>
            </>
          )}
        </div>

        {loading && <div className="mol-loading">{t('mol.common.loading')}</div>}
      </div>

      <aside className="mol-side">
        <section>
          <h3>{t('mol.side.friends')}</h3>
          {friends.length === 0 && <p className="mol-muted">{t('mol.side.noFriends')}</p>}
          <ul className="mol-friend-list">
            {friends.map(f => (
              <li key={f.userId}>
                <button type="button" onClick={() => onOpenFriend(f.userId)}>
                  <span className={'mol-online' + (f.online ? ' on' : '')} aria-hidden="true" />
                  <span className="name">{f.name}</span>
                  <small>
                    {f.atPlaceName
                      ? t('mol.side.atPlace').replace('{place}', f.atPlaceName)
                      : f.hasMirror ? t('mol.side.noMarker') : t('mol.side.noMirror')}
                  </small>
                </button>
              </li>
            ))}
          </ul>
        </section>

        {friendsHere.length > 0 && (
          <section>
            <h3>{t('mol.side.now')}</h3>
            <ul className="mol-now-list">
              {friendsHere.map(f => (
                <li key={f.userId}>
                  <span className="name">{f.name}</span>
                  <small>{categoryText(t, f.atPlaceCategory ?? 'other')} · {f.atPlaceName}</small>
                </li>
              ))}
            </ul>
          </section>
        )}

        {activePlace && (
          <section className="mol-place-card">
            <header>
              <h3>{activePlace.name}</h3>
              <span className={'mol-chip ' + activePlace.category}>{categoryText(t, activePlace.category)}</span>
            </header>
            {activePlace.address && <p className="mol-muted">{activePlace.address}</p>}
            <p className="mol-reflection">
              {reflectionText(t, activePlace.reflectionLine) || t('mol.reflection.empty')}
            </p>
            <dl className="mol-stats">
              <div><dt>{t('mol.card.moments')}</dt><dd>{activePlace.eventCount}</dd></div>
              <div><dt>{t('mol.card.visitors')}</dt><dd>{activePlace.visitorCount}</dd></div>
            </dl>
            <div className="mol-form-actions">
              {activePlace.isMine && (
                <button type="button" className="mol-btn ghost" onClick={() => setEditing(activePlace)}>
                  {t('mol.editor.edit')}
                </button>
              )}
              <button type="button" className="mol-btn" onClick={() => onOpenPlace(activePlace.id)}>
                {activePlace.isMine ? t('mol.card.enter') : t('mol.card.visit')}
              </button>
            </div>
          </section>
        )}
      </aside>

      {draftPin && (
        <PlaceEditor
          place={null}
          pin={draftPin}
          onClose={() => setDraftPin(null)}
          onSaved={() => { setDraftPin(null); void load(); onRefreshMe(); }}
          onDeleted={() => setDraftPin(null)}
        />
      )}

      {editing && (
        <PlaceEditor
          place={editing}
          pin={{ lat: editing.lat, lng: editing.lng }}
          onClose={() => setEditing(null)}
          onSaved={(id) => { setEditing(null); void load(); setSelected(prev => prev && prev.id === id ? prev : prev); }}
          onDeleted={() => { setEditing(null); setSelected(null); void load(); }}
        />
      )}
    </div>
  );
}