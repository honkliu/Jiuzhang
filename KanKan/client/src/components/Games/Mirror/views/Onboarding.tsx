import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { Category, MapInfo, PlaceSearchHit } from '../types';
import { categoryText, serverText, toast } from '../text';
import { MapCanvas } from '../map/MapCanvas';
import { distanceMeters, round6, type LatLng } from '../map/geo';
import '../mirror.css';

const CATEGORIES: Category[] = ['office', 'home', 'cafe', 'restaurant', 'gym', 'park', 'street', 'shop', 'other'];

interface Props {
  mapInfo: MapInfo;
  scheme: 'wgs' | 'gcj';
  onDone: () => void;
}

/**
 * The only blocking flow: pin a point on the real map (search a place or tap it), name it, and say
 * what kind of place it is. The pin is a spot you choose by hand — nothing here is verified.
 */
export function Onboarding({ mapInfo, scheme, onDone }: Props) {
  const { t } = useLanguage();
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<PlaceSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [pin, setPin] = useState<LatLng | null>(null);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [category, setCategory] = useState<Category>('office');
  const [viewCenter, setViewCenter] = useState<LatLng>({ lat: 39.9219, lng: 116.4432 });
  const [zoom, setZoom] = useState(14);
  const [isHome, setIsHome] = useState(true);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<'pin' | 'detail'>('pin');
  const timer = useRef<number | undefined>(undefined);

  const search = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 2) { setHits([]); return; }
    setSearching(true);
    try {
      const found = await api.searchPlaces(trimmed, viewCenter);
      setHits(found.sort((a, b) => (pin ? distanceMeters(pin, a) - distanceMeters(pin, b) : 0)).slice(0, 8));
    } catch {
      setHits([]);
    } finally {
      setSearching(false);
    }
  }, [pin, viewCenter]);

  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void search(query), 400);
    return () => { if (timer.current) window.clearTimeout(timer.current); };
  }, [query, search]);

  const choose = (hit: PlaceSearchHit) => {
    const p = { lat: hit.lat, lng: hit.lng };
    setPin(p);
    setViewCenter(p);
    setZoom(16);
    setName(hit.name);
    setAddress(hit.address);
    setCategory((hit.category as Category) ?? 'other');
    setStep('detail');
  };

  const submit = async () => {
    if (!pin) return;
    setBusy(true);
    try {
      await api.onboard({
        name: name.trim(),
        category,
        look: '',
        lat: round6(pin.lat),
        lng: round6(pin.lng),
        address: address.trim()
      }, isHome);
      toast(t('mol.onboard.created'));
      onDone();
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.onboard.failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mol-onboard">
      <section className="mol-onboard-side">
        <h1>{t('mol.onboard.title')}</h1>
        <p className="mol-muted">{t('mol.onboard.intro')}</p>

        <ol className="mol-steps">
          <li className={step === 'pin' ? 'active' : 'done'}>{t('mol.onboard.stepPin')}</li>
          <li className={step === 'detail' ? 'active' : ''}>{t('mol.onboard.stepDetail')}</li>
        </ol>

        {step === 'pin' && (
          <>
            {mapInfo.search ? (
              <>
                <label className="mol-field">
                  <span>{t('mol.onboard.search')}</span>
                  <input
                    type="search"
                    value={query}
                    placeholder={t('mol.onboard.searchPlaceholder')}
                    onChange={e => setQuery(e.target.value)}
                  />
                </label>
                {searching && <p className="mol-hint">{t('mol.onboard.searching')}</p>}
                {!searching && query.trim().length >= 2 && hits.length === 0 && (
                  <p className="mol-hint">{t('mol.onboard.noResults')}</p>
                )}
                {hits.length > 0 && (
                  <ul className="mol-hits">
                    {hits.map(h => (
                      <li key={`${h.name}-${h.lat}-${h.lng}`}>
                        <button type="button" onClick={() => choose(h)}>
                          <strong>{h.name}</strong>
                          <small>{h.address}</small>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <p className="mol-hint">{t('mol.onboard.searchUnavailable')}</p>
            )}

            {pin && (
              <button type="button" className="mol-btn" onClick={() => setStep('detail')}>
                {t('mol.onboard.usePin')}
              </button>
            )}
            <p className="mol-hint">{t('mol.onboard.tapHint')}</p>
            {pin && <p className="mol-coords">{pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}</p>}
          </>
        )}

        {step === 'detail' && (
          <div className="mol-detail-form">
            <label className="mol-field">
              <span>{t('mol.onboard.name')}</span>
              <input value={name} maxLength={40} onChange={e => setName(e.target.value)} />
            </label>
            <label className="mol-field">
              <span>{t('mol.onboard.category')}</span>
              <select value={category} onChange={e => setCategory(e.target.value as Category)}>
                {CATEGORIES.map(c => <option key={c} value={c}>{categoryText(t, c)}</option>)}
              </select>
            </label>
            <label className="mol-field">
              <span>{t('mol.onboard.address')}</span>
              <input value={address} maxLength={200} onChange={e => setAddress(e.target.value)} />
            </label>
            <label className="mol-check">
              <input type="checkbox" checked={isHome} onChange={e => setIsHome(e.target.checked)} />
              {t('mol.onboard.home')}
            </label>
            {pin && (
              <p className="mol-coords">{pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}</p>
            )}
            <div className="mol-form-actions">
              <button type="button" className="mol-btn ghost" onClick={() => setStep('pin')}>{t('mol.onboard.back')}</button>
              <button type="button" className="mol-btn" disabled={busy || !name.trim()} onClick={() => void submit()}>
                {busy ? t('mol.onboard.creating') : t('mol.onboard.create')}
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="mol-onboard-map">
        <MapCanvas
          center={viewCenter}
          zoom={zoom}
          places={[]}
          friends={[]}
          presencePlaceId={null}
          onZoomChange={setZoom}
          onCenterChange={setViewCenter}
          onOpenPlace={() => {}}
          onOpenFriend={() => {}}
          pickMode
          onPick={(p) => {
            setPin(p);
            if (!name) setName(t(`mol.category.${category}`));
          }}
          pin={pin}
          height={Math.max(320, Math.round(window.innerHeight * 0.62))}
          tiles={mapInfo.tiles}
          scheme={scheme}
          attribution={mapInfo.attribution}
        />
      </section>
    </div>
  );
}