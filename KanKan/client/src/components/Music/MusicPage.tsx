import React from 'react';
import {
  Alert,
  Box,
  LinearProgress,
  Menu,
  MenuItem,
  Snackbar,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import usePagination from '@mui/material/usePagination';
import {
  ChevronLeft as ChevronLeftIcon,
  ChevronRight as ChevronRightIcon,
  Clear as ClearIcon,
  ExpandMore as ExpandMoreIcon,
  PlayArrow as PlayArrowIcon,
  Search as SearchIcon,
} from '@mui/icons-material';
import { AppHeader } from '@/components/Shared/AppHeader';
import { useLanguage } from '@/i18n/LanguageContext';
import {
  musicService,
  type MusicCatalog,
  type MusicCatalogField,
  type MusicCatalogRecord,
} from '@/services/music.service';
import {
  albumsWithMatchingSongs,
  fieldValues,
  filterMusicRecords,
  groupMusicRecords,
  MUSIC_VISIBLE_ROWS,
  paginateMusicGroups,
  scalarText,
  type MusicAlbumGroup,
} from './musicCatalog';
import { MusicPlayerBar } from './MusicPlayerBar';
import { musicColors, musicPageSx } from './musicStyles';
import { SYSTEM_FONT_STACK } from '@/styles/fonts';
import { useMusicPlayer } from './useMusicPlayer';

const BoxAny = Box as any;

function findField(fields: MusicCatalogField[], name: string): MusicCatalogField | undefined {
  return fields.find((field) => field.role === name) ?? fields.find((field) => field.key === name);
}

function toggleInSet(ids: Set<string>, id: string) {
  if (!ids.delete(id)) ids.add(id);
}

const PlayingBars = () => <span className="bars" aria-hidden="true"><i /><i /><i /></span>;

export const MusicPage: React.FC = () => {
  const { t, language } = useLanguage();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('md'));
  const colors = React.useMemo(
    () => musicColors(theme.palette.mode, compact), [compact, theme.palette.mode]);
  const pageSx = React.useMemo(() => musicPageSx(colors, compact), [colors, compact]);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const albumsRef = React.useRef<HTMLDivElement | null>(null);
  const [catalog, setCatalog] = React.useState<MusicCatalog | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState('');
  const [search, setSearch] = React.useState('');
  const [category, setCategory] = React.useState<string | null>(null);
  const [categoryAnchor, setCategoryAnchor] = React.useState<HTMLElement | null>(null);
  const [page, setPage] = React.useState(1);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  // Albums the user opened, or closed again after a search opened them.
  const [toggledIds, setToggledIds] = React.useState<ReadonlySet<string>>(() => new Set());
  const [showCurrentRequest, setShowCurrentRequest] = React.useState(0);
  const player = useMusicPlayer(React.useCallback(
    (failed: boolean) => setError(failed ? t('music.playFailed') : ''), [t]));
  const { current } = player;

  React.useLayoutEffect(() => {
    const albums = albumsRef.current;
    if (!albums) return;
    const observer = new ResizeObserver(([entry]) => {
      rootRef.current?.style.setProperty(
        '--music-row-height', `${entry.contentRect.height / MUSIC_VISIBLE_ROWS}px`);
    });
    observer.observe(albums);
    return () => observer.disconnect();
  }, []);

  // The on-screen keyboard shortens the viewport, which would squash every row. Keep the page at the
  // height it had when the search box was tapped until the keyboard is gone.
  const searchRef = React.useRef<HTMLInputElement | null>(null);
  const [held, setHeld] = React.useState<{ page: number; width: number; height: number } | null>(null);
  const holdPageHeight = () => {
    if (!compact || held || !rootRef.current || !window.matchMedia('(pointer: coarse)').matches) return;
    setHeld({ page: rootRef.current.offsetHeight, width: window.innerWidth, height: window.innerHeight });
  };
  React.useEffect(() => {
    if (!held) return;
    const releaseWhenKeyboardGone = () => {
      // The browser's own bar may come back with the keyboard gone, so allow for its height.
      const slack = document.activeElement === searchRef.current ? 0 : 100;
      if (window.innerWidth !== held.width || window.innerHeight >= held.height - slack) setHeld(null);
    };
    window.addEventListener('resize', releaseWhenKeyboardGone);
    return () => window.removeEventListener('resize', releaseWhenKeyboardGone);
  }, [held]);

  React.useEffect(() => {
    let active = true;
    musicService.getCatalog()
      .then((result) => {
        if (active) setCatalog(result);
      })
      .catch(() => {
        if (active) setError(t('music.loadFailed'));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [t]);

  const records = React.useMemo(() => catalog?.records ?? [], [catalog]);
  const fields = React.useMemo(() => catalog?.schema.fields ?? [], [catalog]);
  const searchableFields = React.useMemo(() => fields.filter((field) => field.searchable), [fields]);
  const titleField = React.useMemo(
    () => fields.find((field) => field.primary) ?? findField(fields, 'title'), [fields]);
  const performerField = React.useMemo(() => findField(fields, 'performer'), [fields]);
  const songFields = React.useMemo(
    () => [titleField, performerField].filter((field): field is MusicCatalogField => Boolean(field)),
    [performerField, titleField],
  );
  const categoryField = React.useMemo(
    () => fields.find((field) => field.filterable && (field.type === 'tags' || field.key === 'tags')),
    [fields],
  );
  const categories = React.useMemo(() => {
    if (!categoryField) return [];
    const values = new Set(records.flatMap((record) => fieldValues(record, categoryField)));
    return [...values].sort((a, b) => a.localeCompare(b, language));
  }, [categoryField, language, records]);
  const groups = React.useMemo(() => groupMusicRecords(records, fields), [fields, records]);
  const groupByRecordId = React.useMemo(
    () => new Map(groups.flatMap((group) => group.records.map((record) => [record.id, group] as const))),
    [groups],
  );

  const filterRecords = React.useCallback((text: string, value: string | null) => filterMusicRecords(
    records,
    searchableFields,
    categoryField ? [categoryField] : [],
    text,
    categoryField && value !== null ? { [categoryField.key]: JSON.stringify(value) } : {},
  ), [categoryField, records, searchableFields]);
  // Only the narrow layout lists songs under their album; the wide one shows them beside the albums.
  const expandAlbums = React.useCallback((
    text: string, matching: MusicCatalogRecord[], toggled: ReadonlySet<string>,
  ) => {
    if (!compact) return new Set<string>();
    const expanded = albumsWithMatchingSongs(groups, matching, songFields, text);
    toggled.forEach((id) => toggleInSet(expanded, id));
    return expanded;
  }, [compact, groups, songFields]);

  const matches = React.useMemo(() => filterRecords(search, category), [category, filterRecords, search]);
  const matchesByGroup = React.useMemo(() => {
    const ids = new Set(matches.map((record) => record.id));
    return new Map(groups
      .map((group) => [group.id, group.records.filter((record) => ids.has(record.id))] as const)
      .filter(([, songs]) => songs.length > 0));
  }, [groups, matches]);
  const expandedIds = React.useMemo(
    () => expandAlbums(search, matches, toggledIds), [expandAlbums, matches, search, toggledIds]);
  const { rows, preview, pageCount, currentPage } = React.useMemo(
    () => paginateMusicGroups(groups, matches, page, expandedIds), [expandedIds, groups, matches, page]);
  React.useEffect(() => setPage(currentPage), [currentPage]);
  const { items: pageItems } = usePagination({
    count: pageCount,
    page: currentPage,
    siblingCount: compact ? 0 : 1,
    onChange: (_, nextPage) => setPage(nextPage),
  });

  const selectedGroup = groups.find((group) => group.id === selectedId && matchesByGroup.has(group.id))
    ?? groups.find((group) => matchesByGroup.has(group.id));
  const currentGroup = current ? groupByRecordId.get(current.id) : undefined;
  const titleOf = (record: MusicCatalogRecord) =>
    titleField ? scalarText(record.data[titleField.key]) : '';
  const songCount = (group: MusicAlbumGroup) =>
    t('music.trackCount').replace('{count}', String(matchesByGroup.get(group.id)?.length ?? 0));

  const goToAlbum = (
    groupId: string,
    text: string,
    matching: MusicCatalogRecord[],
    toggled: ReadonlySet<string>,
    recordId = '',
  ) => {
    const { groupPages, trackPages } = paginateMusicGroups(
      groups, matching, 1, expandAlbums(text, matching, toggled));
    setSelectedId(groupId);
    setToggledIds(toggled);
    setPage(trackPages.get(recordId) ?? groupPages.get(groupId) ?? 1);
  };

  const applyFilters = (nextSearch: string, nextCategory: string | null) => {
    const clearing = Boolean(search.trim() && !nextSearch.trim())
      || (category !== null && nextCategory === null);
    const nextMatches = filterRecords(nextSearch, nextCategory);
    setSearch(nextSearch);
    setCategory(nextCategory);
    // Clearing a filter returns to the album that was chosen while it was set.
    if (clearing && selectedId !== null
      && nextMatches.some((record) => groupByRecordId.get(record.id)?.id === selectedId)) {
      goToAlbum(selectedId, nextSearch, nextMatches, new Set(nextSearch.trim() ? [] : [selectedId]));
    } else {
      setSelectedId(null);
      setToggledIds(new Set());
      setPage(1);
    }
  };

  const chooseAlbum = (group: MusicAlbumGroup) => {
    if (!compact) {
      setSelectedId(group.id);
      if (!search.trim()) setToggledIds(new Set([group.id]));
      return;
    }
    const closing = expandedIds.has(group.id);
    const toggled = new Set(search.trim() ? toggledIds : []);
    if (search.trim() || !closing) toggleInSet(toggled, group.id);
    goToAlbum(group.id, search, matches, toggled);
    if (closing) setSelectedId(null);
  };

  const showCurrent = () => {
    if (!current || !currentGroup) return;
    const listed = matches.some((record) => record.id === current.id);
    const text = listed ? search : '';
    const nextMatches = listed ? matches : records;
    if (!listed) {
      setSearch('');
      setCategory(null);
    }
    const toggled = new Set(text.trim() ? toggledIds : []);
    if (!expandAlbums(text, nextMatches, toggled).has(currentGroup.id)) toggleInSet(toggled, currentGroup.id);
    goToAlbum(currentGroup.id, text, nextMatches, toggled, current.id);
    setShowCurrentRequest((value) => value + 1);
  };
  React.useEffect(() => {
    if (showCurrentRequest === 0) return;
    rootRef.current?.querySelector('.song.current')?.scrollIntoView({ block: 'nearest' });
  }, [showCurrentRequest]);

  const playAlbum = (group: MusicAlbumGroup) => {
    setSelectedId(group.id);
    void player.play(group.records[0], group.records);
  };
  const playSong = (group: MusicAlbumGroup, record: MusicCatalogRecord) => {
    setSelectedId(group.id);
    if (record.id === current?.id) player.toggle();
    else void player.play(record, group.records);
  };

  const renderAlbum = (group: MusicAlbumGroup) => {
    const expanded = expandedIds.has(group.id);
    const playing = group.id === currentGroup?.id;
    const selected = !compact && group.id === selectedGroup?.id;
    return (
      <div className={`row album${playing ? ' current' : ''}${selected ? ' selected' : ''}`}>
        <button
          type="button"
          className="open"
          title={group.directory}
          aria-expanded={compact ? expanded : undefined}
          aria-current={selected ? 'true' : undefined}
          onClick={() => chooseAlbum(group)}
        >
          {playing && !expanded && <span className="number"><PlayingBars /></span>}
          <span className="name">{group.directory}</span>
          <span className="side">
            {songCount(group)}
            {compact && (expanded ? <ExpandMoreIcon /> : <ChevronRightIcon />)}
          </span>
        </button>
        {expanded && (
          <button
            type="button"
            className="play-all"
            aria-label={`${t('music.playAlbum')}: ${group.directory}`}
            onClick={() => playAlbum(group)}
          >
            <PlayArrowIcon />
          </button>
        )}
      </div>
    );
  };
  const renderSong = (group: MusicAlbumGroup, record: MusicCatalogRecord) => {
    const playing = record.id === current?.id;
    const title = titleOf(record);
    const performer = performerField ? scalarText(record.data[performerField.key]) : '';
    return (
      <button
        key={record.id}
        type="button"
        className={`row song${playing ? ' current' : ''}`}
        title={performer ? `${title} · ${performer}` : title}
        aria-current={playing ? 'true' : undefined}
        onClick={() => playSong(group, record)}
      >
        <span className="number">{playing ? <PlayingBars /> : group.records.indexOf(record) + 1}</span>
        <span className="name">{title}</span>
        <span className="performer">{performer}</span>
      </button>
    );
  };

  const categoryLabel = categoryField?.labels?.[language] ?? categoryField?.labels?.en
    ?? categoryField?.label ?? categoryField?.key;
  const chooseCategory = (value: string | null) => {
    setCategoryAnchor(null);
    applyFilters(search, value);
  };

  return (
    <>
      <AppHeader />
      <Snackbar open={Boolean(error)} anchorOrigin={{ vertical: 'top', horizontal: 'center' }}>
        <Alert severity="error" onClose={() => setError('')}>{error}</Alert>
      </Snackbar>
      <BoxAny ref={rootRef} sx={pageSx} style={{ minHeight: held?.page }} data-testid="music-page">
        <div className="layout">
          <div className="browse">
            <div className="tools">
              <div className="pill search">
                <SearchIcon />
                <input
                  ref={searchRef}
                  type="search"
                  value={search}
                  placeholder={t('music.search')}
                  aria-label={t('music.search')}
                  onFocus={holdPageHeight}
                  onChange={(event) => applyFilters(event.target.value, category)}
                />
                {search && (
                  <button
                    type="button"
                    className="clear"
                    aria-label={t('music.clearSearch')}
                    onClick={() => applyFilters('', category)}
                  >
                    <ClearIcon />
                  </button>
                )}
              </div>
              {categoryField && (
                <div className={`pill category${category === null ? '' : ' picked'}`}>
                  <button
                    type="button"
                    className="choose"
                    aria-haspopup="menu"
                    aria-expanded={Boolean(categoryAnchor)}
                    onClick={(event) => setCategoryAnchor(event.currentTarget)}
                  >
                    <span>{category === null ? categoryLabel : category || t('music.uncategorized')}</span>
                    {category === null && <ExpandMoreIcon />}
                  </button>
                  {category !== null && (
                    <button
                      type="button"
                      className="clear"
                      aria-label={t('music.clearCategory')}
                      onClick={() => chooseCategory(null)}
                    >
                      <ClearIcon />
                    </button>
                  )}
                </div>
              )}
              <Menu
                open={Boolean(categoryAnchor)}
                anchorEl={categoryAnchor}
                onClose={() => setCategoryAnchor(null)}
                disableScrollLock
                anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
                transformOrigin={{ vertical: 'top', horizontal: 'right' }}
                slotProps={{
                  paper: {
                    sx: {
                      mt: 0.75,
                      minWidth: 120,
                      maxHeight: 'min(480px, 70dvh)',
                      px: 0.75,
                      border: 0,
                      borderRadius: '12px',
                      bgcolor: colors.card,
                      color: colors.text,
                      '& .MuiMenuItem-root': {
                        minHeight: 34,
                        py: 0,
                        px: 1.5,
                        borderRadius: '8px',
                        fontFamily: SYSTEM_FONT_STACK,
                        fontSize: 13.5,
                        '&:hover, &.Mui-focusVisible': { bgcolor: colors.highlight },
                        '&.Mui-selected, &.Mui-selected:hover': { bgcolor: 'transparent', color: colors.playing },
                      },
                    },
                  },
                }}
              >
                <MenuItem selected={category === null} onClick={() => chooseCategory(null)}>
                  {t('music.all')}
                </MenuItem>
                {categories.map((value) => (
                  <MenuItem key={value} selected={category === value} onClick={() => chooseCategory(value)}>
                    {value || t('music.uncategorized')}
                  </MenuItem>
                ))}
              </Menu>
            </div>
            <div className="card list">
              <div className="albums" ref={albumsRef} aria-busy={loading} data-testid="music-albums">
                {loading && <LinearProgress className="loading" />}
                {!loading && matches.length === 0 && (
                  <div className="message">{t(catalog ? 'music.empty' : 'music.loadFailed')}</div>
                )}
                {rows.map((row) => (
                  <React.Fragment key={row.group.id}>
                    {renderAlbum(row.group)}
                    {row.tracks.map((record) => renderSong(row.group, record))}
                  </React.Fragment>
                ))}
                {preview && (
                  <div
                    aria-hidden="true"
                    data-testid="music-next-preview"
                    ref={(element) => { element?.toggleAttribute('inert', true); }}
                  >
                    {preview.kind === 'track'
                      ? renderSong(preview.group, preview.record)
                      : renderAlbum(preview.group)}
                  </div>
                )}
              </div>
              <nav className="pages" aria-label={t('music.pagination')}>
                {rows.length > 0 && (
                  <ul>
                    {pageItems.map(({ type, page: target, selected, disabled, onClick }) => {
                      if (type === 'start-ellipsis' || type === 'end-ellipsis') return <li key={type}>…</li>;
                      const isPage = type === 'page';
                      return (
                        <li key={isPage ? target : type}>
                          <button
                            type="button"
                            aria-label={isPage ? t('music.goToPage').replace('{page}', String(target))
                              : t(type === 'previous' ? 'music.previousPage' : 'music.nextPage')}
                            aria-current={selected ? 'page' : undefined}
                            disabled={disabled}
                            onClick={onClick}
                          >
                            {isPage ? target : type === 'previous' ? <ChevronLeftIcon /> : <ChevronRightIcon />}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </nav>
            </div>
          </div>
          {!compact && (
            <section className="card detail" data-testid="music-album">
              {selectedGroup && (
                <>
                  <div className="heading">
                    <button
                      type="button"
                      className="play-all"
                      aria-label={t('music.playAlbum')}
                      title={t('music.playAlbum')}
                      onClick={() => playAlbum(selectedGroup)}
                    >
                      <PlayArrowIcon />
                    </button>
                    <h1 title={selectedGroup.directory}>{selectedGroup.directory}</h1>
                    <span className="side">{songCount(selectedGroup)}</span>
                  </div>
                  <div className="songs" key={selectedGroup.id}>
                    {matchesByGroup.get(selectedGroup.id)?.map((record) => renderSong(selectedGroup, record))}
                  </div>
                </>
              )}
            </section>
          )}
          <MusicPlayerBar
            player={player}
            colors={colors}
            compact={compact}
            title={current ? titleOf(current) : ''}
            album={currentGroup?.directory ?? ''}
            canStart={Boolean(selectedGroup)}
            onStart={() => { if (selectedGroup) playAlbum(selectedGroup); }}
            onShowCurrent={showCurrent}
          />
        </div>
      </BoxAny>

      {/* One element for the whole session: mobile browsers only let an element the user started keep playing. */}
      <audio ref={player.audioRef} {...player.audioProps} />
    </>
  );
};

export default MusicPage;
