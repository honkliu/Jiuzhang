import { useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { Category, PlaceSummary } from '../types';
import { categoryText, serverText, toast } from '../text';
import type { LatLng } from '../map/geo';

const CATEGORIES: Category[] = ['office', 'home', 'cafe', 'restaurant', 'gym', 'park', 'street', 'shop', 'other'];
const VISIBILITIES = ['friends', 'public', 'private'] as const;

interface Props {
  /** Existing place to edit, or null when creating a new one. */
  place: PlaceSummary | null;
  pin: LatLng;
  onClose: () => void;
  onSaved: (placeId: string) => void;
  onDeleted: (placeId: string) => void;
}

/**
 * Name, categorise and place a spot you picked on the map. The pin is whatever point you tapped —
 * nothing here verifies it against the real world.
 */
export function PlaceEditor({ place, pin, onClose, onSaved, onDeleted }: Props) {
  const { t } = useLanguage();
  const [name, setName] = useState(place?.name ?? '');
  const [category, setCategory] = useState<Category>(place?.category ?? 'office');
  const [address, setAddress] = useState(place?.address ?? '');
  const [visibility, setVisibility] = useState<string>(place?.visibility ?? 'friends');
  const [isHome, setIsHome] = useState(place?.isHomeBuilding ?? false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [point, setPoint] = useState<LatLng>(place ? { lat: place.lat, lng: place.lng } : pin);

  const save = async () => {
    setBusy(true);
    try {
      const draft = {
        name: name.trim(),
        category,
        look: place?.look ?? '',
        lat: point.lat,
        lng: point.lng,
        address: address.trim(),
        visibility
      };
      if (place) {
        await api.updatePlace(place.id, { ...draft, isHomeBuilding: isHome });
        toast(t('mol.editor.updated'));
        onSaved(place.id);
      } else {
        const created = await api.createPlace(draft);
        toast(t('mol.editor.created'));
        onSaved(created.placeId);
      }
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.editor.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!place) return;
    setBusy(true);
    try {
      await api.deletePlace(place.id);
      toast(t('mol.editor.deleted'));
      onDeleted(place.id);
    } catch (e) {
      toast(e instanceof ApiError ? serverText(t, e.message) : t('mol.editor.deleteFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mol-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mol-sheet" role="dialog" aria-modal="true" aria-label={t(place ? 'mol.editor.editTitle' : 'mol.editor.createTitle')}>
        <header>
          <h3>{t(place ? 'mol.editor.editTitle' : 'mol.editor.createTitle')}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')}>×</button>
        </header>

        <p className="mol-coords">
          {point.lat.toFixed(6)}, {point.lng.toFixed(6)}
        </p>

        <label className="mol-field">
          <span>{t('mol.onboard.name')}</span>
          <input value={name} maxLength={40} onChange={e => setName(e.target.value)} autoFocus />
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

        <label className="mol-field">
          <span>{t('mol.editor.visibility')}</span>
          <select value={visibility} onChange={e => setVisibility(e.target.value)}>
            {VISIBILITIES.map(v => <option key={v} value={v}>{t(`mol.visibility.${v}`)}</option>)}
          </select>
        </label>

        <label className="mol-check">
          <input type="checkbox" checked={isHome} onChange={e => setIsHome(e.target.checked)} />
          {t('mol.onboard.home')}
        </label>

        {!place && (
          <p className="mol-hint">{t('mol.editor.reposition')}</p>
        )}

        <div className="mol-sheet-actions">
          {place && (
            confirmDelete ? (
              <>
                <button type="button" className="mol-btn ghost" onClick={() => setConfirmDelete(false)} disabled={busy}>
                  {t('mol.editor.cancelDelete')}
                </button>
                <button type="button" className="mol-btn danger" onClick={() => void remove()} disabled={busy}>
                  {t('mol.editor.confirmDelete')}
                </button>
              </>
            ) : (
              <button type="button" className="mol-btn ghost danger-text" onClick={() => setConfirmDelete(true)} disabled={busy}>
                {t('mol.editor.delete')}
              </button>
            )
          )}
          <button type="button" className="mol-btn ghost" onClick={onClose} disabled={busy}>
            {t('common.close')}
          </button>
          <button type="button" className="mol-btn" disabled={busy || !name.trim()} onClick={() => void save()}>
            {busy ? t('mol.editor.saving') : t('mol.editor.save')}
          </button>
        </div>
      </div>
    </div>
  );
}

export { CATEGORIES };