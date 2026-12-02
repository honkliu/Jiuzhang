import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/i18n/LanguageContext';
import { api, ApiError } from '../api';
import type { TimelineItem } from '../types';
import { actionText, categoryText, serverText, toast } from '../text';

interface Props {
  onBack: () => void;
  onOpenPlace: (id: string) => void;
}

/** What you have actually played, newest first — the record of the mirror world. */
export function Timeline({ onBack, onOpenPlace }: Props) {
  const { t } = useLanguage();
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (offset?: number, append = false) => {
    try {
      const page = await api.timeline({ offset });
      setItems(prev => append ? [...prev, ...page.items] : page.items);
      setCursor(page.nextCursor);
    } catch (e) {
      if (e instanceof ApiError) toast(serverText(t, e.message));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const groups = items.reduce<Record<string, TimelineItem[]>>((acc, item) => {
    const key = item.startedAt.slice(0, 10);
    (acc[key] ??= []).push(item);
    return acc;
  }, {});

  return (
    <div className="mol-page">
      <header className="mol-page-head">
        <button type="button" className="mol-btn ghost" onClick={onBack}>← {t('mol.nav.map')}</button>
        <h2>{t('mol.timeline.title')}</h2>
      </header>

      {loading && <div className="mol-loading">{t('mol.common.loading')}</div>}
      {!loading && items.length === 0 && <p className="mol-muted mol-page-empty">{t('mol.timeline.empty')}</p>}

      <div className="mol-timeline">
        {Object.entries(groups).map(([day, list]) => (
          <section key={day}>
            <h3>{new Date(day).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</h3>
            <ol>
              {list.map(item => (
                <li key={item.eventId}>
                  <time dateTime={item.startedAt}>
                    {new Date(item.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </time>
                  <button type="button" className="mol-link" onClick={() => onOpenPlace(item.placeId)}>
                    {item.placeName}
                  </button>
                  <span className={'mol-chip ' + item.placeCategory}>{categoryText(t, item.placeCategory)}</span>
                  <span className="mol-tl-action">{actionText(t, item.actionKey, item.actionKey)}</span>
                  {item.participantNames.length > 0 && (
                    <small className="mol-tl-with">
                      {t('mol.room.withPeople').replace('{names}', item.participantNames.join(', '))}
                    </small>
                  )}
                  {item.note && <em className="mol-tl-note">{item.note}</em>}
                </li>
              ))}
            </ol>
          </section>
        ))}
      </div>

      {cursor && (
        <button type="button" className="mol-btn ghost mol-more"
          onClick={() => void load(Number(cursor), true)}>
          {t('mol.timeline.more')}
        </button>
      )}
    </div>
  );
}