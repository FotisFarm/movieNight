import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  DndContext, closestCenter, PointerSensor, TouchSensor,
  useSensor, useSensors,
} from '@dnd-kit/core';
import {
  SortableContext, verticalListSortingStrategy,
  useSortable, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../api';
import MovieCard from '../components/MovieCard';
import MovieModal from '../components/MovieModal';
import { useToast } from '../hooks/useToast.jsx';
import { useAppConfig } from '../AppConfigContext';
import { posterUrl, matchesMovieSearch } from '../utils';
import './Lists.css';

// ── Stacked poster preview on an index card ──
// Up to six posters sit side by side; past three they slide over each other so a
// long list still fits the card width instead of shrinking the artwork.
function PosterStack({ posters = [], filmCount = 0 }) {
  if (posters.length === 0) return null;
  const hidden = filmCount - posters.length;
  return (
    <div className={`lists-card-posters${posters.length > 3 ? ' overlap' : ''}`}>
      {posters.map((path, index) => (
        <img
          key={`${path}-${index}`}
          className="lists-card-poster"
          style={{ zIndex: posters.length - index }}
          src={posterUrl(path, 'w92')}
          alt=""
          loading="lazy"
          decoding="async"
        />
      ))}
      {hidden > 0 && <span className="lists-card-poster-more">+{hidden}</span>}
    </div>
  );
}

// ── One draggable film row inside a list ──
function ListFilmRow({ movie, editable, draggable = editable, onOpen, onRemove }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: movie.id, disabled: !draggable });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  return (
    <div ref={setNodeRef} style={style} className="list-film-row">
      {draggable && (
        <span className="list-drag-handle" {...attributes} {...listeners} title="Drag to reorder">⠿</span>
      )}
      <div className="list-film-card">
        <MovieCard movie={movie} listView scoreMode="fair" onClick={() => onOpen(movie.id)} />
      </div>
      {editable && (
        <button
          className="list-remove-btn"
          title="Remove from list"
          onClick={() => onRemove(movie)}
        >
          ✕
        </button>
      )}
    </div>
  );
}

// ── Search-and-add box ──
function AddFilmBox({ existingIds, onAdd, autoFocus = false }) {
  const [query, setQuery]     = useState('');
  const [results, setResults] = useState([]);
  const [busy, setBusy]       = useState(false);
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults([]); return; }
    const mine = ++seq.current;
    setBusy(true);
    const t = setTimeout(() => {
      api.getMovies({ search: q })
        .then(ms => { if (seq.current === mine) setResults(ms.slice(0, 20)); })
        .catch(console.error)
        .finally(() => { if (seq.current === mine) setBusy(false); });
    }, 300);
    return () => clearTimeout(t);
  }, [query]);

  return (
    <div className="list-add-box">
      <div className="clearable-search-wrap has-icon">
        <span className="clearable-search-icon">＋</span>
        <input
          autoFocus={autoFocus}
          className="input list-add-input"
          placeholder="Search catalog films to add to this list…"
          value={query}
          onChange={e => setQuery(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="clearable-search-btn"
            onClick={() => setQuery('')}
            aria-label="Clear search"
          >
            ✕
          </button>
        )}
      </div>
      {query.trim().length >= 2 && (
        <div className="list-add-results">
          {busy && results.length === 0 && <div className="list-add-empty">Searching…</div>}
          {!busy && results.length === 0 && <div className="list-add-empty">No films match “{query.trim()}”</div>}
          {results.map(m => {
            const already = existingIds.has(m.id);
            return (
              <button
                key={m.id}
                className="list-add-result"
                disabled={already}
                onClick={() => { onAdd(m); setQuery(''); }}
              >
                <span className="list-add-title">{m.title}</span>
                <span className="list-add-meta">{m.director}{m.year ? ` · ${m.year}` : ''}</span>
                <span className="list-add-action">{already ? 'on list' : '+ add'}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

const MDBLIST_PRESETS = [
  { label: '👤 My MDBList', q: '__MINE__' },
  { label: 'Popular', q: '' },
  { label: 'Sight & Sound', q: 'sight and sound' },
  { label: 'Criterion', q: 'criterion' },
  { label: "Palme d'Or", q: 'palme' },
  { label: 'A24', q: 'a24' },
  { label: 'Letterboxd 250', q: 'letterboxd 250' },
  { label: 'IMDb 250', q: 'imdb top 250' },
  { label: 'Best Picture', q: 'oscar best picture' },
];

function MdbListImportModal({ onClose, onImported, toast }) {
  const [query, setQuery] = useState('');
  const [activePreset, setActivePreset] = useState('');
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [importingMode, setImportingMode] = useState(null); // null | 'matched' | 'all'

  async function runBrowse(q) {
    setLoading(true);
    setError('');
    try {
      const isMine = q === '__MINE__';
      const res = await api.browseMdbLists(isMine ? '' : q, { mine: isMine });
      setResults(res.lists || []);
    } catch (e) {
      setError(e.message || 'Could not load MDBList catalogs');
      setResults([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    runBrowse('');
  }, []);

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  async function openPreview(item) {
    setSelected(item);
    setCustomTitle(item.name && item.name !== 'Just Created' ? item.name : (item.url ? item.url.split('/').pop().replace(/-/g, ' ') : item.name || ''));
    setPreview(null);
    setPreviewLoading(true);
    try {
      const res = await api.previewMdbList(item.id, { external: Boolean(item.external) });
      setPreview(res);
      if (res?.list?.name && res.list.name !== 'Just Created' && (!item.name || item.name === 'Just Created')) {
        setCustomTitle(res.list.name);
      }
    } catch (e) {
      toast(e.message || 'Could not preview list');
      setSelected(null);
    } finally {
      setPreviewLoading(false);
    }
  }

  async function confirmImport(importAllMissing = false) {
    if (!selected || importingMode) return;
    setImportingMode(importAllMissing ? 'all' : 'matched');
    try {
      const created = await api.importMdbList({
        mdblist_id: selected.id,
        external: Boolean(selected.external),
        title: customTitle.trim() || selected.name,
        importAllMissing,
      });
      onImported(created);
    } catch (e) {
      toast(e.message || 'Import failed');
      setImportingMode(null);
    }
  }

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal mdblist-import-modal">
        <div className="modal-header">
          <div className="modal-header-text">
            <div className="modal-title">📥 Import Canonical List</div>
            <div className="modal-sub">Browse MDBList lists, track club completion, and queue missing films</div>
          </div>
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="mdblist-import-body">
          {!selected ? (
            <>
              <form
                className="mdblist-search-bar"
                onSubmit={e => { e.preventDefault(); setActivePreset(query.trim()); runBrowse(query.trim()); }}
              >
                <div className="clearable-search-wrap" style={{ flex: 1 }}>
                  <input
                    className="input"
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    placeholder="Search lists (e.g. Criterion, Sight & Sound) or paste MDBList ID / URL…"
                  />
                  {query && (
                    <button
                      type="button"
                      className="clearable-search-btn"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                    >
                      ✕
                    </button>
                  )}
                </div>
                <button type="submit" className="btn btn-primary btn-sm">Search</button>
              </form>

              <div className="mdblist-presets">
                {MDBLIST_PRESETS.map(p => (
                  <button
                    key={p.label}
                    type="button"
                    className={`mdblist-preset-chip${activePreset === p.q ? ' active' : ''}`}
                    onClick={() => { setQuery(p.q === '__MINE__' ? '' : p.q); setActivePreset(p.q); runBrowse(p.q); }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>

              {loading ? (
                <div className="spinner" style={{ margin: '32px auto' }} />
              ) : error ? (
                <div className="lists-empty" style={{ padding: 24 }}>{error}</div>
              ) : results.length === 0 ? (
                <div className="lists-empty" style={{ padding: 24 }}>
                  {activePreset === '__MINE__' ? (
                    <>
                      No lists in your MDBList account yet.<br />
                      <span style={{ fontSize: 12, color: 'var(--text3)' }}>
                        On mdblist.com → <strong>External Lists</strong>, paste any public Letterboxd list URL (or create a dynamic list). Once synced, it will appear right here!
                      </span>
                    </>
                  ) : (
                    <>No movie lists found for “{query}”.</>
                  )}
                </div>
              ) : (
                <div className="mdblist-results">
                  {results.map(l => (
                    <button
                      key={`${l.external ? 'ext' : 'std'}-${l.id}`}
                      type="button"
                      className="mdblist-result-row"
                      onClick={() => openPreview(l)}
                    >
                      <div className="mdblist-result-main">
                        <div className="mdblist-result-title">
                          {l.name === 'Just Created' && l.url ? l.url : l.name}
                          {l.external && (
                            <span className="badge" style={{ marginLeft: 6, fontSize: 10 }}>
                              {l.source === 'letterboxd' ? 'Letterboxd' : 'External'}
                            </span>
                          )}
                        </div>
                        <div className="mdblist-result-meta">
                          {l.movies > 0 ? `${l.movies} film${l.movies !== 1 ? 's' : ''}` : (l.external ? 'Waiting for MDBList to populate…' : '0 films')}
                          {l.user_name ? ` · by ${l.user_name}` : ''}
                          {l.likes > 0 ? ` · ♥ ${l.likes}` : ''}
                        </div>
                      </div>
                      <span className="mdblist-result-cta">Preview →</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="mdblist-preview">
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => { setSelected(null); setPreview(null); }}
                style={{ alignSelf: 'flex-start' }}
              >
                ← Back to search
              </button>

              {previewLoading ? (
                <div className="spinner" style={{ margin: '32px auto' }} />
              ) : preview ? (
                <>
                  <div className="mdblist-preview-title-edit">
                    <label className="mdblist-field-lbl">List Title</label>
                    <input
                      className="input"
                      value={customTitle}
                      maxLength={80}
                      onChange={e => setCustomTitle(e.target.value)}
                    />
                  </div>

                  <div className="mdblist-progress-card">
                    <div className="mdblist-progress-stats">
                      <span><strong>{preview.watchedCount}</strong> / {preview.totalInSource} watched by club ({preview.totalInSource ? Math.round((preview.watchedCount / preview.totalInSource) * 100) : 0}%)</span>
                      <span>{preview.matchedCount} in catalog · {preview.totalInSource - preview.matchedCount} missing</span>
                    </div>
                    <div className="mdblist-progress-track">
                      <div
                        className="mdblist-progress-fill-catalog"
                        style={{ width: `${preview.totalInSource ? (preview.matchedCount / preview.totalInSource) * 100 : 0}%` }}
                      />
                      <div
                        className="mdblist-progress-fill-watched"
                        style={{ width: `${preview.totalInSource ? (preview.watchedCount / preview.totalInSource) * 100 : 0}%` }}
                      />
                    </div>
                  </div>

                  {preview.totalInSource === 0 && preview.external ? (
                    <div className="mdblist-preview-note">
                      MDBList is still populating this External List (usually takes up to an hour after first adding it). You can wait and preview again once the film count appears, or import it now and click <strong>↻ Sync List</strong> once ready.
                    </div>
                  ) : (
                    <div className="mdblist-preview-note">
                      Choose <strong>Import Matched</strong> to only link your {preview.matchedCount} existing films, or <strong>Import &amp; Add All Missing</strong> to batch-add all {preview.totalInSource - preview.matchedCount} missing films into your catalog with posters &amp; ratings.
                      {preview.ignoredSeriesCount > 0 && (
                        <span> ({preview.ignoredSeriesCount} TV series entr{preview.ignoredSeriesCount === 1 ? 'y' : 'ies'} automatically ignored.)</span>
                      )}
                    </div>
                  )}

                  <div className="mdblist-preview-sample">
                    {preview.items.slice(0, 12).map((it, idx) => (
                      <div key={it.imdb_id || `${it.title}-${idx}`} className="mdblist-sample-row">
                        <span className="mdblist-sample-title">
                          {it.title}
                          {(it.director || it.year || it.imdb_rating != null) && (
                            <span className="mdblist-sample-meta">
                              {' · '}{[it.director, it.year, it.imdb_rating != null ? `IMDb ${Number(it.imdb_rating).toFixed(1)}` : null].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </span>
                        <span className={`mdblist-sample-badge ${it.watched ? 'is-watched' : it.inCatalog ? 'is-catalog' : 'is-missing'}`}>
                          {it.watched ? '✓ Watched' : it.inCatalog ? 'In Catalog' : 'Missing'}
                        </span>
                      </div>
                    ))}
                    {preview.items.length > 12 && (
                      <div className="mdblist-sample-more">+{preview.items.length - 12} more films in source list…</div>
                    )}
                  </div>

                  <div className="mdblist-preview-actions">
                    <button type="button" className="btn btn-ghost btn-sm" disabled={Boolean(importingMode)} onClick={onClose}>Cancel</button>
                    <button
                      type="button"
                      className={`btn btn-sm ${(preview.totalInSource - preview.matchedCount) > 0 ? 'btn-ghost' : 'btn-primary'}`}
                      disabled={Boolean(importingMode)}
                      onClick={() => confirmImport(false)}
                    >
                      {importingMode === 'matched' ? 'Importing…' : `Import Matched (${preview.matchedCount})`}
                    </button>
                    {(preview.totalInSource - preview.matchedCount) > 0 && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={Boolean(importingMode)}
                        onClick={() => confirmImport(true)}
                      >
                        {importingMode === 'all'
                          ? 'Adding all missing…'
                          : `⚡ Import & Add All Missing (+${preview.totalInSource - preview.matchedCount})`}
                      </button>
                    )}
                  </div>
                </>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ── List detail (/lists/:key) ──
// `listKey` is whatever is in the URL: the list's slug, a slug it had before a
// rename, or a bare id from a link predating slugs. All three resolve
// server-side; the last two get corrected in the address bar once the list
// lands. Writes address the list by numeric id, which never changes.
function ListDetail({ listKey, voter }) {
  const navigate = useNavigate();
  const [list, setList]       = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  const [editing, setEditing] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftDesc, setDraftDesc]   = useState('');
  const [modalId, setModalId] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [mdbProgress, setMdbProgress] = useState(null);
  const [showMissing, setShowMissing] = useState(false);
  const [missingFilter, setMissingFilter] = useState('');
  const [addingExtKey, setAddingExtKey] = useState(null);
  const [addingAllMissing, setAddingAllMissing] = useState(false);
  const [syncingMdb, setSyncingMdb] = useState(false);
  const [listSearch, setListSearch] = useState('');
  const [showAddFilm, setShowAddFilm] = useState(false);
  const { sandboxMode, isAdmin: configIsAdmin, activeGroup, includeGuests } = useAppConfig();
  const { toast, Toast } = useToast();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 150, tolerance: 5 } }),
  );

  useEffect(() => {
    setLoading(true);
    setMdbProgress(null);
    setShowMissing(false);
    setListSearch('');
    setShowAddFilm(false);
    api.getList(listKey)
      .then(l => {
        setList(l); setDraftTitle(l.title); setDraftDesc(l.description || '');
        // Arrived via an old slug or a numeric id — swap the URL for the
        // canonical one without adding a history entry.
        if (l.slug && l.slug !== listKey) navigate(`/lists/${l.slug}`, { replace: true });
        if (l.mdblist_id) {
          api.getListMdbProgress(l.id).then(p => { if (p?.linked) setMdbProgress(p); }).catch(() => {});
        }
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, [listKey, activeGroup?.id, includeGuests]);

  async function addMissingFilm(item) {
    if (!item || addingExtKey) return;
    const key = item.imdb_id || `${item.title}-${item.year}`;
    setAddingExtKey(key);
    try {
      await api.addExternalToList(list.id, {
        imdb_id: item.imdb_id,
        title: item.title,
        year: item.year,
        director: item.director || undefined,
        addToWatchlist: false,
      });
      const [fresh, prog] = await Promise.all([
        api.getList(list.id),
        api.getListMdbProgress(list.id).catch(() => null),
      ]);
      setList(fresh);
      if (prog?.linked) setMdbProgress(prog);
      toast(`Added “${item.title}” to catalog & list`);
    } catch (e) {
      toast(e.message || 'Could not add film');
    } finally {
      setAddingExtKey(null);
    }
  }

  async function addAllMissingFilms() {
    if (addingAllMissing || addingExtKey || !mdbProgress?.missing?.length) return;
    setAddingAllMissing(true);
    try {
      const res = await api.addAllMissingToList(list.id);
      const [fresh, prog] = await Promise.all([
        api.getList(list.id),
        api.getListMdbProgress(list.id).catch(() => null),
      ]);
      setList(fresh);
      if (prog?.linked) setMdbProgress(prog);
      setShowMissing(false);
      const parts = [`Added ${res.addedCount || 0} film${res.addedCount === 1 ? '' : 's'} to catalog & list`];
      if (res.ignoredSeriesCount > 0) parts.push(`ignored ${res.ignoredSeriesCount} series`);
      toast(parts.join(' · '));
    } catch (e) {
      toast(e.message || 'Could not mass-add missing films');
    } finally {
      setAddingAllMissing(false);
    }
  }

  async function syncMdbListNow() {
    if (syncingMdb || addingAllMissing || !list?.mdblist_id) return;
    setSyncingMdb(true);
    try {
      const res = await api.syncListMdbList(list.id);
      const fresh = await api.getList(list.id);
      setList(fresh);
      if (res?.linked) setMdbProgress(res);
      const changes = [];
      if (res.linkedNewCount > 0) changes.push(`+${res.linkedNewCount} added`);
      if (res.removedCount > 0) changes.push(`-${res.removedCount} removed`);
      toast(
        changes.length > 0
          ? `Synced from MDBList · ${changes.join(', ')}`
          : 'Synced from MDBList · list is up to date'
      );
    } catch (e) {
      toast(e.message || 'Could not sync from MDBList');
    } finally {
      setSyncingMdb(false);
    }
  }

  if (loading) return <div className="spinner" />;
  if (error || !list) return <div className="lists-empty">{error || "List not found"}</div>;

  const isGroupAdmin = Boolean(activeGroup?.members?.some(m => (m.displayName === voter || m.username === voter) && m.role === 'admin'));
  const isAdmin = Boolean(configIsAdmin || sessionStorage.getItem('isAdmin') === 'true' || voter === 'mnAdmin' || isGroupAdmin);
  const isSandboxList = sandboxMode && (list.id >= 1000000);
  const canEdit = isSandboxList || (!sandboxMode && (isAdmin || voter === list.created_by));
  const canModifyItems = isSandboxList || !sandboxMode;
  const films = list.films || [];
  const existingIds = new Set(films.map(f => f.id));

  async function addFilm(movie) {
    if (existingIds.has(movie.id)) return;
    try {
      await api.addToList(list.id, movie.id);
      const fresh = await api.getList(list.id);
      setList(fresh);
      toast(`Added “${movie.title}”`);
    } catch (e) { toast(e.message); }
  }

  async function removeFilm(movie) {
    try {
      await api.removeFromList(list.id, movie.id);
      setList(l => ({ ...l, films: l.films.filter(f => f.id !== movie.id) }));
      toast(`Removed “${movie.title}”`);
    } catch (e) { toast(e.message); }
  }

  async function saveMeta() {
    const title = draftTitle.trim();
    if (!title) { toast('Title is required'); return; }
    try {
      const updated = await api.updateList(list.id, { title, description: draftDesc.trim() });
      setList(l => ({ ...l, ...updated }));
      // A rename re-slugs the list; follow it so the URL matches the new title.
      // The old slug keeps resolving server-side, so shared links survive.
      if (updated.slug && updated.slug !== list.slug) navigate(`/lists/${updated.slug}`, { replace: true });
      setEditing(false);
    } catch (e) { toast(e.message); }
  }

  async function removeList() {
    try {
      await api.deleteList(list.id);
      navigate('/lists');
    } catch (e) { toast(e.message); setConfirmDelete(false); }
  }

  // Persist the new order optimistically — the films array is the source of truth.
  async function handleDragEnd({ active, over }) {
    if (!over || active.id === over.id) return;
    const oldIndex = films.findIndex(f => f.id === active.id);
    const newIndex = films.findIndex(f => f.id === over.id);
    if (oldIndex === -1 || newIndex === -1) return;
    const reordered = arrayMove(films, oldIndex, newIndex);
    setList(l => ({ ...l, films: reordered }));
    try {
      await api.reorderList(list.id, reordered.map(f => f.id));
    } catch (e) {
      toast(e.message);
      setList(l => ({ ...l, films }));
    }
  }

  function handleMovieUpdated(patch) {
    if (!patch?.id) return;
    setList(l => {
      if (!l || !l.films) return l;
      let changed = false;
      const nextFilms = l.films.map(f => {
        if (f.id !== patch.id) return f;
        let fChanged = false;
        for (const k in patch) {
          if (f[k] !== patch[k]) {
            fChanged = true;
            break;
          }
        }
        if (fChanged) changed = true;
        return fChanged ? { ...f, ...patch } : f;
      });
      return changed ? { ...l, films: nextFilms } : l;
    });
  }

  return (
    <div className="lists-page">
      <div className="lists-detail-head">
        <button className="btn btn-ghost btn-sm" onClick={() => navigate('/lists')}>← All lists</button>
        {canEdit && !editing && (
          <div className="lists-detail-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => setEditing(true)}>✎ Edit</button>
            <button className="btn btn-ghost btn-sm lists-danger" onClick={() => setConfirmDelete(true)}>Delete list</button>
          </div>
        )}
      </div>

      {editing ? (
        <div className="lists-edit-form">
          <input
            className="input"
            value={draftTitle}
            maxLength={80}
            onChange={e => setDraftTitle(e.target.value)}
            placeholder="List title"
          />
          <input
            className="input"
            value={draftDesc}
            maxLength={300}
            onChange={e => setDraftDesc(e.target.value)}
            placeholder="Description (optional)"
          />
          <div className="lists-edit-buttons">
            <button className="btn btn-primary btn-sm" onClick={saveMeta}>Save</button>
            <button className="btn btn-ghost btn-sm" onClick={() => {
              setEditing(false); setDraftTitle(list.title); setDraftDesc(list.description || '');
            }}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <h1 className="lists-title">{list.title}</h1>
          {list.description && <p className="lists-desc">{list.description}</p>}
        </>
      )}

      <div className="lists-detail-sub">
        {list.group_name && <span className="badge" style={{ marginRight: 6, verticalAlign: 'middle' }}>{list.group_name}</span>}
        {films.length} film{films.length !== 1 ? 's' : ''}
        {list.created_by ? ` · by ${list.created_by}` : ''}
        {canEdit && films.length > 1 ? ' · drag to reorder' : ''}
      </div>

      {(mdbProgress?.totalInSource > 0 || films.length > 0) && (() => {
        const isLinked = Boolean(mdbProgress?.totalInSource > 0);
        const total = isLinked ? mdbProgress.totalInSource : films.length;
        const watched = isLinked
          ? mdbProgress.watchedCount
          : films.filter(f => (f.voterCount ?? 0) >= 1).length;
        const inCatalog = isLinked ? mdbProgress.matchedCount : films.length;
        const pct = total > 0 ? Math.round((watched / total) * 100) : 0;
        const myWatched = voter ? films.filter(f => f.ratings?.[voter] != null).length : null;
        return (
          <div className="mdblist-progress-card list-detail-progress">
            <div className="mdblist-progress-stats">
              <span>
                🏆 Club Completion: <strong>{watched}</strong> / {total} watched ({pct}%)
              </span>
              <span>
                {isLinked
                  ? `${inCatalog} in catalog · ${mdbProgress.missing?.length || 0} missing`
                  : `${total - watched} unwatched${myWatched != null ? ` · You: ${myWatched}/${total}` : ''}`}
              </span>
            </div>
            <div className="mdblist-progress-track">
              {isLinked && (
                <div
                  className="mdblist-progress-fill-catalog"
                  style={{ width: `${(inCatalog / total) * 100}%` }}
                />
              )}
              <div
                className="mdblist-progress-fill-watched"
                style={{ width: `${(watched / total) * 100}%` }}
              />
            </div>
            {isLinked && (
              <div className="mdblist-missing-wrap">
                <div className="mdblist-missing-toolbar">
                  {canModifyItems && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      disabled={syncingMdb || addingAllMissing}
                      onClick={syncMdbListNow}
                      title="Mirror latest additions & removals from MDBList (films stay in your DB)"
                    >
                      {syncingMdb ? 'Syncing…' : '↻ Sync List'}
                    </button>
                  )}
                  {mdbProgress.missing?.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-xs"
                      disabled={addingAllMissing}
                      onClick={() => setShowMissing(s => !s)}
                    >
                      {showMissing ? `Hide missing films ▴` : `Browse ${mdbProgress.missing.length} missing films ▾`}
                    </button>
                  )}
                  {canModifyItems && mdbProgress.missing?.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-primary btn-xs"
                      disabled={addingAllMissing || Boolean(addingExtKey) || syncingMdb}
                      onClick={addAllMissingFilms}
                      title="Batch-add all missing non-series films to your DB & this list"
                    >
                      {addingAllMissing
                        ? 'Adding all missing…'
                        : `⚡ Add All Missing (${mdbProgress.missing.length})`}
                    </button>
                  )}
                </div>
                {showMissing && mdbProgress.missing?.length > 0 && (
                  <div className="mdblist-missing-drawer">
                    <div className="clearable-search-wrap" style={{ marginBottom: 8 }}>
                      <input
                        className="input"
                        value={missingFilter}
                        onChange={e => setMissingFilter(e.target.value)}
                        placeholder="Filter missing films by title, director, or year…"
                      />
                      {missingFilter && (
                        <button
                          type="button"
                          className="clearable-search-btn"
                          onClick={() => setMissingFilter('')}
                          aria-label="Clear filter"
                        >
                          ✕
                        </button>
                      )}
                    </div>
                    <div className="mdblist-missing-items">
                      {mdbProgress.missing
                        .filter(it => !missingFilter.trim() || `${it.title} ${it.director || ''} ${it.year || ''}`.toLowerCase().includes(missingFilter.trim().toLowerCase()))
                        .slice(0, 80)
                        .map((it, idx) => {
                          const key = it.imdb_id || `${it.title}-${it.year}-${idx}`;
                          const busy = addingExtKey === (it.imdb_id || `${it.title}-${it.year}`);
                          return (
                            <div key={key} className="mdblist-missing-row">
                              <div className="mdblist-missing-info">
                                <span className="mdblist-missing-title">{it.title}</span>
                                {(it.director || it.year) && (
                                  <span className="mdblist-missing-meta">
                                    {[it.director, it.year].filter(Boolean).join(' · ')}
                                  </span>
                                )}
                              </div>
                              <div className="mdblist-missing-actions">
                                {it.imdb_id && (
                                  <a
                                    href={`https://www.imdb.com/title/${it.imdb_id}/`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="mdblist-missing-imdb"
                                    title={it.imdb_rating != null ? `IMDb rating ${Number(it.imdb_rating).toFixed(1)} — open on IMDb` : 'Open on IMDb'}
                                  >
                                    {it.imdb_rating != null ? `IMDb ${Number(it.imdb_rating).toFixed(1)} ↗` : 'IMDb ↗'}
                                  </a>
                                )}
                                {canModifyItems && (
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-xs"
                                    disabled={busy || Boolean(addingExtKey)}
                                    onClick={() => addMissingFilm(it)}
                                    title="Quick add film to catalog & this list"
                                  >
                                    {busy ? 'Adding…' : '+ Quick Add'}
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })()}

      <div className="list-toolbar">
        <div className="clearable-search-wrap has-icon list-search-wrap">
          <span className="clearable-search-icon">🔍</span>
          <input
            className="input"
            value={listSearch}
            onChange={e => setListSearch(e.target.value)}
            placeholder="Search films in this list…"
          />
          {listSearch && (
            <button
              type="button"
              className="clearable-search-btn"
              onClick={() => setListSearch('')}
              aria-label="Clear search"
            >
              ✕
            </button>
          )}
        </div>
        {canModifyItems && (
          <button
            type="button"
            className={`btn btn-sm ${showAddFilm ? 'btn-ghost' : 'btn-primary'}`}
            onClick={() => setShowAddFilm(v => !v)}
          >
            {showAddFilm ? 'Done adding' : '+ Add Film'}
          </button>
        )}
      </div>

      {canModifyItems && showAddFilm && (
        <AddFilmBox existingIds={existingIds} onAdd={addFilm} autoFocus />
      )}

      {(() => {
        const isFiltering = Boolean(listSearch.trim());
        const visibleFilms = isFiltering
          ? films.filter(f => matchesMovieSearch(f, listSearch))
          : films;

        if (films.length === 0) {
          return <div className="lists-empty">Nothing here yet — click “+ Add Film” above to add the first film.</div>;
        }
        if (visibleFilms.length === 0) {
          return <div className="lists-empty">No films in this list match “{listSearch.trim()}”.</div>;
        }
        return (
          <>
            {isFiltering && (
              <div className="list-filter-count">
                Showing {visibleFilms.length} of {films.length} films
              </div>
            )}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={visibleFilms.map(f => f.id)} strategy={verticalListSortingStrategy}>
                <div className="list-films">
                  {visibleFilms.map(f => (
                    <ListFilmRow
                      key={f.id}
                      movie={f}
                      editable={canEdit}
                      draggable={canEdit && !isFiltering}
                      onOpen={setModalId}
                      onRemove={removeFilm}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          </>
        );
      })()}

      {confirmDelete && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setConfirmDelete(false)}>
          <div className="modal lists-confirm">
            <div className="modal-header">
              <div className="modal-header-text">
                <div className="modal-title">Delete “{list.title}”?</div>
                <div className="modal-sub">The list and its {films.length} entr{films.length === 1 ? 'y' : 'ies'} go away. The films themselves are untouched.</div>
              </div>
              <button className="modal-close" onClick={() => setConfirmDelete(false)}>✕</button>
            </div>
            <div className="lists-confirm-buttons">
              <button className="btn btn-ghost" onClick={() => setConfirmDelete(false)}>Cancel</button>
              <button className="btn btn-danger" onClick={removeList}>Delete list</button>
            </div>
          </div>
        </div>
      )}

      {modalId && (
        <MovieModal
          movieId={modalId}
          // The modal can add/remove this film from any list, including this one,
          // so refetch on close rather than trusting the local copy.
          onClose={() => { setModalId(null); api.getList(list.id).then(setList).catch(() => {}); }}
          onSaved={saved => setList(l => ({
            ...l,
            films: l.films.map(f => (f.id === saved.id ? saved : f)),
          }))}
          onDeleted={did => setList(l => ({ ...l, films: l.films.filter(f => f.id !== did) }))}
          onMovieUpdated={handleMovieUpdated}
        />
      )}

      <Toast />
    </div>
  );
}

// ── List index (/lists) ──
function ListIndex({ voter }) {
  const { sandboxMode, activeGroup } = useAppConfig();
  const navigate = useNavigate();
  const [lists, setLists]     = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc]   = useState('');
  const { toast, Toast } = useToast();

  useEffect(() => {
    setLoading(true);
    api.getLists()
      .then(setLists)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [activeGroup?.id]);

  async function create() {
    const title = newTitle.trim();
    if (!title) { toast('Give the list a title'); return; }
    try {
      const created = await api.createList({ title, description: newDesc.trim() });
      setNewTitle(''); setNewDesc(''); setCreating(false);
      navigate(`/lists/${created.slug}`);
    } catch (e) { toast(e.message); }
  }

  return (
    <div className="lists-page">
      <div className="lists-head">
        <h1 className="lists-title">
          Lists{activeGroup?.name ? <span style={{ color: 'var(--text3)', fontWeight: 400, fontSize: '0.8em', marginLeft: 8 }}>· {activeGroup.name}</span> : ''}
        </h1>
        {!creating && (
          <div className="lists-head-actions">
            <button className="btn btn-ghost btn-sm" onClick={() => setImportOpen(true)}>📥 Import from MDBList</button>
            <button className="btn btn-primary btn-sm" onClick={() => setCreating(true)}>+ New list</button>
          </div>
        )}
      </div>

      {creating && (
        <div className="lists-edit-form">
          <input
            className="input"
            autoFocus
            value={newTitle}
            maxLength={80}
            placeholder="List title — e.g. “Christmas 2026”"
            onChange={e => setNewTitle(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && create()}
          />
          <input
            className="input"
            value={newDesc}
            maxLength={300}
            placeholder="Description (optional)"
            onChange={e => setNewDesc(e.target.value)}
          />
          <div className="lists-edit-buttons">
            <button className="btn btn-primary btn-sm" onClick={create}>Create</button>
            <button className="btn btn-ghost btn-sm" onClick={() => { setCreating(false); setNewTitle(''); setNewDesc(''); }}>Cancel</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="spinner" />
      ) : lists.length === 0 ? (
        <div className="lists-empty">No lists in {activeGroup?.name || 'this club'} yet. Make one — any theme you like.</div>
      ) : (
        <div className="lists-grid">
          {lists.map(l => (
            <div key={l.id} className="lists-card" onClick={() => navigate(`/lists/${l.slug || l.id}`)}>
              <PosterStack posters={l.posters} filmCount={l.film_count} />
              <div className="lists-card-title">{l.title}</div>
              {l.description && <div className="lists-card-desc">{l.description}</div>}
              <div className="lists-card-foot">
                <span className="lists-card-count">
                  {l.film_count} film{l.film_count !== 1 ? 's' : ''}
                  {l.mdblist_id ? ' · 📥 MDBList' : ''}
                </span>
                {l.created_by && <span className="lists-card-by">{l.created_by}</span>}
              </div>
            </div>
          ))}
        </div>
      )}

      {importOpen && (
        <MdbListImportModal
          onClose={() => setImportOpen(false)}
          onImported={created => {
            setImportOpen(false);
            navigate(`/lists/${created.slug || created.id}`);
          }}
          toast={toast}
        />
      )}

      <Toast />
    </div>
  );
}

export default function Lists({ voter }) {
  const { key } = useParams();
  // Remount on a different list rather than reusing the detail component's state.
  return key ? <ListDetail key={key} listKey={key} voter={voter} /> : <ListIndex voter={voter} />;
}
