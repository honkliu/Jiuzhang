import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { useLanguage } from '@/i18n/LanguageContext';
import { api } from './api';
import type { MapInfo, Me } from './types';
import { Toast, toast } from './text';
import { mirrorPath } from './paths';
import { socket } from './ws';
import { Onboarding } from './views/Onboarding';
import { MapView } from './views/MapView';
import { PlaceRoom } from './views/PlaceRoom';
import { FriendMirror } from './views/FriendMirror';
import { Timeline } from './views/Timeline';
import './mirror.css';

/**
 * Mirror of Life, embedded in the KanKan Games page under /games/mirror/*. The map is the home
 * screen; rooms and mirrors are panels of one world, so navigation replaces history entries.
 */
export default function MirrorApp() {
  const { t } = useLanguage();
  const navigate = useNavigate();
  const [me, setMe] = useState<Me | null>(null);
  const [mapInfo, setMapInfo] = useState<MapInfo | null>(null);
  const [failed, setFailed] = useState(false);

  const refreshMe = useCallback(async () => {
    try {
      const [info, next] = await Promise.all([api.mapInfo(), api.me()]);
      setMapInfo(info);
      setMe(next);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => { void refreshMe(); }, [refreshMe]);

  useEffect(() => {
    socket.connect(null);
    const off = socket.on((e) => {
      if (e.type === 'mirror' || e.type === 'settings') void refreshMe();
    });
    return () => { off(); socket.close(); };
  }, [refreshMe]);

  const go = useCallback((path: string) => navigate(mirrorPath(path), { replace: true }), [navigate]);
  const scheme: 'wgs' | 'gcj' = mapInfo?.tiles.provider === 'amap' ? 'gcj' : 'wgs';

  if (failed) {
    return (
      <div className="mirror-root mol-page">
        <p className="mol-muted">{t('mol.common.loadFailed')}</p>
        <button type="button" className="mol-btn" onClick={() => void refreshMe()}>{t('common.retry')}</button>
      </div>
    );
  }

  if (!me || !mapInfo) {
    return <div className="mirror-root mol-page"><div className="mol-loading">{t('mol.common.loading')}</div></div>;
  }

  if (!me.onboarded) {
    return (
      <div className="mirror-root">
        <Onboarding
          mapInfo={mapInfo}
          scheme={scheme}
          onDone={() => { void refreshMe(); go('/'); }}
        />
        <Toast />
      </div>
    );
  }

  return (
    <div className="mirror-root">
      <Routes>
        <Route
          index
          element={
            <MapView
              me={me}
              mapInfo={mapInfo}
              scheme={scheme}
              onOpenPlace={(id) => go(`/place/${id}`)}
              onOpenFriend={(userId) => go(`/friends/${userId}`)}
              onOpenTimeline={() => go('/timeline')}
              onRefreshMe={() => void refreshMe()}
            />
          }
        />
        <Route
          path="place/:placeId"
          element={
            <PlaceRoom
              me={me}
              onBack={() => go('/')}
              onRefreshMe={() => { void refreshMe(); }}
              onOpenFriend={(userId) => go(`/friends/${userId}`)}
            />
          }
        />
        <Route
          path="friends/:userId"
          element={
            <FriendMirror
              mapInfo={mapInfo}
              scheme={scheme}
              onBack={() => go('/')}
              onOpenPlace={(id) => go(`/place/${id}`)}
            />
          }
        />
        <Route path="timeline" element={<Timeline onBack={() => go('/')} onOpenPlace={(id) => go(`/place/${id}`)} />} />
        <Route path="*" element={<Navigate to={mirrorPath('/')} replace />} />
      </Routes>
      <nav className="mol-tabbar" aria-label={t('mol.nav.label')}>
        <button type="button" onClick={() => go('/')}>{t('mol.nav.map')}</button>
        <button type="button" onClick={() => go('/timeline')}>{t('mol.nav.timeline')}</button>
        <button
          type="button"
          onClick={async () => {
            try {
              await api.updateSettings(!me.showMeToFriends);
              await refreshMe();
              toast(!me.showMeToFriends ? t('mol.settings.shown') : t('mol.settings.hidden'));
            } catch {
              toast(t('mol.common.actionFailed'));
            }
          }}
        >
          {me.showMeToFriends ? t('mol.nav.visible') : t('mol.nav.invisible')}
        </button>
      </nav>
      <Toast />
    </div>
  );
}