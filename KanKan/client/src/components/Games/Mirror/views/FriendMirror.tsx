import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { FriendMap, MapInfo } from '../types';
import { categoryText, serverText, toast } from '../text';
import { MapCanvas } from '../map/MapCanvas';
import type { LatLng } from '../map/geo';

interface Props {
  mapInfo: MapInfo;
  scheme: 'wgs' | 'gcj';
  onBack: () => void;
  onOpenPlace: (id: string) => void;
}

/** A friend's mirror: the places they have shared, and where they stand right now. */
export function FriendMirror({ mapInfo, scheme, onBack, onOpenPlace }: Props) {
  const { t } = useLanguage();
  const { userId = '' } = useParams<{ userId: string }>();
  const [mirror, setMirror] = useState<FriendMap | null>(null);
  const [zoom, setZoom] = useState(15);
  const [center, setCenter] = useState<LatLng>({ lat: 39.9219, lng: 116.4432 });

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const map = await api.friendMap(userId);
        if (!live) return;
        setMirror(map);
        const here = map.places.find(p => p.ownerIsHere) ?? map.places[0];
        if (here) setCenter({ lat: here.lat, lng: here.lng });
      } catch (e) {
        if (e instanceof ApiError) toast(serverText(t, e.message));
      }
    })();
    return () => { live = false; };
  }, [userId, t]);

  if (!mirror) {
    return <div className="mol-page"><div className="mol-loading">{t('mol.common.loading')}</div></div>;
  }

  return (
    <div className="mol-page">
      <header className="mol-page-head">
        <button type="button" className="mol-btn ghost" onClick={onBack}>← {t('mol.nav.map')}</button>
        <h2>{t('mol.friendMirror.title').replace('{name}', mirror.name || t('mol.side.friend'))}</h2>
      </header>

      {mirror.places.length === 0 ? (
        <p className="mol-muted mol-page-empty">{t('mol.friendMirror.empty')}</p>
      ) : (
        <div className="mol-friend-mirror">
          <MapCanvas
            center={center}
            zoom={zoom}
            places={mirror.places}
            friends={[]}
            presencePlaceId={mirror.places.find(p => p.ownerIsHere)?.id ?? null}
            onZoomChange={setZoom}
            onCenterChange={setCenter}
            onOpenPlace={onOpenPlace}
            onOpenFriend={() => {}}
            height={Math.max(340, Math.round(window.innerHeight * 0.56))}
            tiles={mapInfo.tiles}
            scheme={scheme}
            attribution={mapInfo.attribution}
          />
          <ul className="mol-place-list">
            {mirror.places.map(p => (
              <li key={p.id}>
                <button type="button" onClick={() => onOpenPlace(p.id)}>
                  <strong>{p.name}</strong>
                  <span className={'mol-chip ' + p.category}>{categoryText(t, p.category)}</span>
                  {p.ownerIsHere && <small className="mol-here">{t('mol.friendMirror.hereNow')}</small>}
                  <small>{p.address}</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}