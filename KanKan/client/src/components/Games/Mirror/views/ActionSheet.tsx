import { useMemo, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import type { ActionDef, Friend } from '../types';
import { actionText } from '../text';

interface Props {
  actions: ActionDef[];
  friendsHere: Friend[];
  onClose: () => void;
  onPlay: (action: ActionDef, note: string, participants: string[]) => Promise<void>;
}

/**
 * Choosing an action is the "play" itself: pick one, optionally share it with friends standing in
 * the room, add a note, then watch the room change. Nothing here is inferred from real life.
 */
export function ActionSheet({ actions, friendsHere, onClose, onPlay }: Props) {
  const { t } = useLanguage();
  const [selected, setSelected] = useState<ActionDef | null>(null);
  const [note, setNote] = useState('');
  const [participants, setParticipants] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const action = selected;
  const canPlay = useMemo(() => {
    if (!action) return false;
    if (action.requiresNote && note.trim().length === 0) return false;
    if (action.requiresPartner && participants.length === 0) return false;
    if (participants.length + 1 > action.maxPlayers) return false;
    return true;
  }, [action, note, participants]);

  const toggle = (userId: string) => {
    setParticipants(prev => prev.includes(userId) ? prev.filter(id => id !== userId) : [...prev, userId]);
  };

  return (
    <div className="mol-sheet-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="mol-sheet" role="dialog" aria-modal="true" aria-label={t('mol.action.title')}>
        <header>
          <h3>{t('mol.action.title')}</h3>
          <button type="button" onClick={onClose} aria-label={t('common.close')}>×</button>
        </header>

        {!action && (
          <div className="mol-action-grid">
            {actions.map(a => (
              <button key={a.key} type="button" className="mol-action-tile" onClick={() => { setSelected(a); setNote(''); setParticipants([]); }}>
                <span className={'mol-action-icon scene-' + a.scene} aria-hidden="true" />
                <strong>{actionText(t, a.key, a.label)}</strong>
                <small>{a.requiresPartner ? t('mol.action.needsPartner') : t('mol.action.solo')}</small>
              </button>
            ))}
          </div>
        )}

        {action && (
          <div className="mol-action-detail">
            <button type="button" className="mol-link" onClick={() => setSelected(null)}>← {t('mol.action.back')}</button>
            <h4>{actionText(t, action.key, action.label)}</h4>
            <p className="mol-muted">{t('mol.action.atPlace')}</p>

            {friendsHere.length > 0 && action.maxPlayers > 1 && (
              <fieldset className="mol-friends-here">
                <legend>{t('mol.action.with')}</legend>
                {friendsHere.map(f => (
                  <label key={f.userId}>
                    <input
                      type="checkbox"
                      checked={participants.includes(f.userId)}
                      onChange={() => toggle(f.userId)}
                    />
                    {f.name}
                  </label>
                ))}
              </fieldset>
            )}

            <label className="mol-note">
              <span>{t('mol.action.note')}{action.requiresNote ? ' *' : ''}</span>
              <textarea
                value={note}
                maxLength={500}
                rows={3}
                onChange={e => setNote(e.target.value)}
                placeholder={t('mol.action.notePlaceholder')}
              />
            </label>

            {action.requiresPartner && participants.length === 0 && (
              <p className="mol-warn">{t('mol.action.partnerRequired')}</p>
            )}

            <div className="mol-sheet-actions">
              <button type="button" className="mol-btn ghost" onClick={onClose}>{t('common.close')}</button>
              <button
                type="button"
                className="mol-btn"
                disabled={!canPlay || busy}
                onClick={async () => {
                  setBusy(true);
                  try { await onPlay(action, note.trim(), participants); }
                  finally { setBusy(false); }
                }}
              >
                {busy ? t('mol.action.playing') : t('mol.action.play')}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}