import { useState, useEffect, useRef, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  DndContext, closestCenter, PointerSensor, TouchSensor,
  useSensor, useSensors, DragOverlay,
} from '@dnd-kit/core';
import {
  SortableContext, verticalListSortingStrategy,
  useSortable, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../api';
import MovieModal from '../components/MovieModal';
import LetterboxdPill from '../components/LetterboxdPill';
import TrailerModal from '../components/TrailerModal';
import { useToast } from '../hooks/useToast.jsx';
import { useAppConfig } from '../AppConfigContext';
import { fmtScore10 as fmt, scoreClass, formatRuntime, isHiddenGem } from '../utils';
import './Watchlist.css';

function loadManualOrder() {
  try { return JSON.parse(localStorage.getItem('wl-tied-order') || '{}'); } catch { return {}; }
}

function saveManualOrder(obj) {
  localStorage.setItem('wl-tied-order', JSON.stringify(obj));
}

function sortWithManual(a, b, manualOrder) {
  const vDiff = (b.watchlistVotes?.length ?? 0) - (a.watchlistVotes?.length ?? 0);
  if (vDiff !== 0) return vDiff;
  const vc = a.watchlistVotes?.length ?? 0;
  const order = manualOrder[vc] ?? [];
  const posA = order.indexOf(a.id), posB = order.indexOf(b.id);
  if (posA !== -1 && posB !== -1) return posA - posB;
  return (b.voterCount ?? 0) - (a.voterCount ?? 0);
}

function RankingRow({ m, index, draggable, onOpen, onTrailer }) {
  const { voters } = useAppConfig();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: m.id, disabled: !draggable });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`wl-ranking-row${draggable ? ' wl-ranking-draggable' : ''}`}
      onClick={() => !isDragging && onOpen(m.id)}
    >
      {draggable && (
        <span className="wl-drag-handle" {...attributes} {...listeners} onClick={e => e.stopPropagation()}>
          ⠿
        </span>
      )}
      <span className="wl-ranking-pos">{index + 1}</span>
      <div className="wl-ranking-info">
        <span className="wl-ranking-name">{m.title}</span>
        <span className="wl-ranking-meta">
          {m.director} · {m.year || '?'}
          {m.runtime ? ` · ${formatRuntime(m.runtime)}` : ''}
        </span>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
        {onTrailer && (
          <button
            type="button"
            className="wl-trailer-btn"
            onClick={(e) => {
              e.stopPropagation();
              onTrailer(m);
            }}
            title={`Watch trailer for ${m.title}`}
          >
            ▶
          </button>
        )}
        <div className="wl-ranking-voters">
          {voters.map(v => m.watchlistVotes.includes(v) && (
            <span key={v} className="wl-vote-pill">{v}</span>
          ))}
        </div>
      </div>
    </li>
  );
}

export default function Watchlist({ voter }) {
  const { voters, isAdmin: configIsAdmin, activeGroup, includeGuests } = useAppConfig();
  const isGroupAdmin = Boolean(activeGroup?.members?.some(m => (m.displayName === voter || m.username === voter) && m.role === 'admin'));
  const isAdmin = Boolean(configIsAdmin || sessionStorage.getItem('isAdmin') === 'true' || voter === 'mnAdmin' || isGroupAdmin);
  const [movies, setMovies]         = useState([]);
  const [loading, setLoading]       = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [trailerMovie, setTrailerMovie] = useState(null);
  const [manualOrder, setManualOrder] = useState(loadManualOrder);
  const [activeId, setActiveId]     = useState(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState(null);
  const [resetOpen, setResetOpen]   = useState(false);
  const [resetting, setResetting]   = useState(false);
  const { toast, Toast }            = useToast();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 150, tolerance: 5 } }),
  );

  const sortedMovies = movies.slice().sort((a, b) => sortWithManual(a, b, manualOrder));

  const resetWatchlistState = useCallback(() => {
    setSelectedId(null);
    setTrailerMovie(null);
    setConfirmRemoveId(null);
    setResetOpen(false);
    try { localStorage.removeItem('wl-tied-order'); } catch (_) {}
    setManualOrder({});
    if (window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const currentGroupIdRef = useRef(activeGroup?.id);

  useEffect(() => {
    if (activeGroup?.id !== undefined && currentGroupIdRef.current !== undefined && activeGroup?.id !== currentGroupIdRef.current) {
      currentGroupIdRef.current = activeGroup?.id;
      resetWatchlistState();
    } else {
      currentGroupIdRef.current = activeGroup?.id;
    }
  }, [activeGroup?.id, resetWatchlistState]);

  useEffect(() => {
    const handleClear = () => {
      resetWatchlistState();
    };
    window.addEventListener('clear-all-filters', handleClear);
    return () => window.removeEventListener('clear-all-filters', handleClear);
  }, [resetWatchlistState]);

  useEffect(() => {
    setLoading(true);
    api.getMovies({ watchlist: '1' })
      .then(ms => setMovies(ms))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, [activeGroup?.id, includeGuests]);

  // Prune stale manual order groups when vote counts change
  useEffect(() => {
    const ranked = sortedMovies.filter(m => (m.watchlistVotes?.length ?? 0) > 0);
    const activeCounts = new Set(ranked.map(m => m.watchlistVotes.length));
    const pruned = Object.fromEntries(
      Object.entries(manualOrder).filter(([vc]) => activeCounts.has(Number(vc)))
    );
    if (Object.keys(pruned).length !== Object.keys(manualOrder).length) {
      saveManualOrder(pruned);
      setManualOrder(pruned);
    }
  }, [movies]);

  function handleDragEnd({ active, over }) {
    setActiveId(null);
    if (!over || active.id === over.id) return;
    const ranked = sortedMovies.filter(m => (m.watchlistVotes?.length ?? 0) > 0);
    const draggedM = ranked.find(m => m.id === active.id);
    const overM    = ranked.find(m => m.id === over.id);
    if (!draggedM || !overM) return;
    const vc = draggedM.watchlistVotes.length;
    if (overM.watchlistVotes.length !== vc) return;

    const group = ranked.filter(m => m.watchlistVotes.length === vc).map(m => m.id);
    const currentOrder = manualOrder[vc] ?? group;
    const fromIdx = currentOrder.indexOf(active.id);
    const toIdx   = currentOrder.indexOf(over.id);
    if (fromIdx === -1 || toIdx === -1) return;
    const next = arrayMove(currentOrder, fromIdx, toIdx);
    const updated = { ...manualOrder, [vc]: next };
    saveManualOrder(updated);
    setManualOrder(updated);
  }

  async function toggleVote(movie, targetVoter = voter) {
    const hasVoted = movie.watchlistVotes?.includes(targetVoter);
    if (!hasVoted && !isAdmin) {
      const myVoteCount = sortedMovies.filter(m => m.watchlistVotes?.includes(targetVoter)).length;
      if (myVoteCount >= 3) return;
    }
    setMovies(ms => ms.map(m => {
      if (m.id !== movie.id) return m;
      const votes = hasVoted
        ? m.watchlistVotes.filter(v => v !== targetVoter)
        : [...(m.watchlistVotes ?? []), targetVoter];
      return { ...m, watchlistVotes: votes };
    }));
    await api.toggleWatchlistVote(movie.id, isAdmin ? targetVoter : undefined);
  }

  async function toggleCinobo(movie) {
    const updated = await api.updateMovie(movie.id, { cinobo: movie.cinobo === 'Yes' ? 'No' : 'Yes' });
    setMovies(ms => ms.map(m => m.id === updated.id ? { ...updated, watchlistVotes: m.watchlistVotes } : m));
  }

  async function markAsWatched(m) {
    try {
      await api.updateMovie(m.id, { watchlist: false, mn: true });
      setMovies(ms => ms.filter(x => x.id !== m.id));
      setSelectedId(m.id);
      toast('Marked as watched! Don\'t forget to rate it.');
    } catch (e) {
      toast('Could not update film.');
    }
  }

  async function removeFromWatchlist(id) {
    setConfirmRemoveId(null);
    await api.updateMovie(id, { watchlist: false });
    setMovies(ms => ms.filter(m => m.id !== id));
    toast('Removed from watchlist — its votes were cleared');
  }

  // 'votes' keeps the films and clears every vote; 'all' also empties the watchlist.
  async function resetWatchlist(mode) {
    setResetting(true);
    try {
      const { votesCleared, filmsCleared } = await api.resetWatchlist(mode);
      if (mode === 'all') {
        setMovies([]);
        toast(`Watchlist emptied — ${filmsCleared} film(s), ${votesCleared} vote(s) cleared`);
      } else {
        setMovies(ms => ms.map(m => ({ ...m, watchlistVotes: [] })));
        toast(`${votesCleared} vote(s) cleared`);
      }
      saveManualOrder({});
      setManualOrder({});
      setResetOpen(false);
    } catch (e) {
      toast(e.message || 'Reset failed');
    } finally {
      setResetting(false);
    }
  }

  function handleSaved(updated) {
    if (!updated.watchlist) {
      setMovies(ms => ms.filter(m => m.id !== updated.id));
    } else {
      setMovies(ms => ms.map(m => m.id === updated.id ? { ...updated, watchlistVotes: m.watchlistVotes } : m));
    }
    toast('Saved!');
  }

  function handleMovieUpdated(patch) {
    if (!patch?.id) return;
    setMovies(ms => ms.map(m => {
      if (m.id !== patch.id) return m;
      let changed = false;
      for (const k in patch) {
        if (m[k] !== patch[k]) {
          changed = true;
          break;
        }
      }
      return changed ? { ...m, ...patch } : m;
    }));
  }

  if (loading) return <div className="spinner" />;

  const myVoteCount = sortedMovies.filter(m => m.watchlistVotes?.includes(voter)).length;
  const ranked = sortedMovies.filter(m => (m.watchlistVotes?.length ?? 0) > 0);

  const voteCounts = ranked.map(m => m.watchlistVotes.length);
  const tiedCounts = new Set(voteCounts.filter((vc, _, arr) => arr.filter(x => x === vc).length > 1));
  const hasTies = tiedCounts.size > 0;

  const activeMovie = activeId ? ranked.find(m => m.id === activeId) : null;

  return (
    <div>
      <div className="wl-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <h2 className="wl-title">Watchlist <span>{sortedMovies.length}</span></h2>
          <Link to="/session" className="btn btn-ghost btn-sm" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span>🍿</span> Plan Tonight's Session
          </Link>
        </div>
        {!isAdmin && (
          <p className="wl-desc">You have used <strong>{myVoteCount}</strong> of 3 votes.</p>
        )}
        {isAdmin && sortedMovies.length > 0 && (
          <button className="btn btn-ghost btn-sm" onClick={() => setResetOpen(true)}>
            Reset Watchlist
          </button>
        )}
      </div>

      {resetOpen && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setResetOpen(false)}>
          <div className="modal" style={{ maxWidth: 460 }}>
            <div className="modal-header">
              <div className="modal-header-text">
                <div className="modal-title">Reset Watchlist</div>
                <div className="modal-sub">This cannot be undone.</div>
              </div>
              <button className="modal-close" onClick={() => setResetOpen(false)}>✕</button>
            </div>
            <div className="modal-body">
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div>
                  <button className="btn btn-danger" disabled={resetting} onClick={() => resetWatchlist('votes')}>
                    Clear all votes
                  </button>
                  <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 6 }}>
                    Keeps all {sortedMovies.length} films on the watchlist. Everyone starts voting fresh.
                  </div>
                </div>
                <div>
                  <button className="btn btn-danger" disabled={resetting} onClick={() => resetWatchlist('all')}>
                    Clear watchlist and votes
                  </button>
                  <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 6 }}>
                    Removes all {sortedMovies.length} films from the watchlist and clears every vote.
                    The films themselves are not deleted.
                  </div>
                </div>
              </div>
            </div>
            <div className="modal-footer">
              <button className="btn btn-ghost" onClick={() => setResetOpen(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {ranked.length > 0 && (
        <div className="wl-ranking">
          <div className="wl-ranking-title">
            Most Wanted
            {isAdmin && hasTies && (
              <span className="wl-ranking-hint">· drag to break ties</span>
            )}
          </div>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={({ active }) => setActiveId(active.id)}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={ranked.map(m => m.id)} strategy={verticalListSortingStrategy}>
              <ol className="wl-ranking-list">
                {ranked.map((m, i) => (
                  <RankingRow
                    key={m.id}
                    m={m}
                    index={i}
                    draggable={isAdmin && tiedCounts.has(m.watchlistVotes.length)}
                    onOpen={setSelectedId}
                    onTrailer={setTrailerMovie}
                  />
                ))}
              </ol>
            </SortableContext>
            <DragOverlay>
              {activeMovie && (
                <div className="wl-ranking-row wl-ranking-overlay">
                  <span className="wl-drag-handle">⠿</span>
                  <span className="wl-ranking-name">{activeMovie.title}</span>
                </div>
              )}
            </DragOverlay>
          </DndContext>
        </div>
      )}

      {sortedMovies.length === 0 ? (
        <div className="empty">
          <div className="empty-icon">👁</div>
          <div className="empty-title">Watchlist is empty</div>
          <div>Go to Films and click any card to add it</div>
        </div>
      ) : (
        <div className="wl-grid">
          {sortedMovies.map(m => {
            const hasVoted = m.watchlistVotes?.includes(voter);
            return (
              <div key={m.id} className="wl-card">
                <div className="wl-card-body" onClick={() => setSelectedId(m.id)}>
                  <div className="wl-card-top">
                    <div className="wl-movie-title">{m.title}</div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="wl-trailer-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setTrailerMovie(m);
                        }}
                        title={`Watch trailer for ${m.title}`}
                      >
                        ▶
                      </button>
                      {(m.imdb_id || m.letterboxd_rating != null) && (
                        <LetterboxdPill imdbId={m.imdb_id} score={m.letterboxd_rating} />
                      )}
                      {(m.watchlistVotes?.length ?? 0) > 0 && (
                        <span className="wl-vote-badge">{m.watchlistVotes.length}</span>
                      )}
                    </div>
                  </div>
                  <div className="wl-movie-meta">
                    {m.director} · {m.year || '?'}
                    {m.runtime ? ` · ${formatRuntime(m.runtime)}` : ''}
                  </div>
                  {(() => {
                    const today = new Date().toISOString().slice(0, 10);
                    const currentYear = new Date().getFullYear();
                    const showDigital = m.released_digital && (m.released_digital > today || (parseInt(m.year, 10) >= currentYear - 1));
                    const isLive = showDigital && m.released_digital <= today;
                    const showGem = isHiddenGem(m);
                    if (!showDigital && !showGem) return null;
                    return (
                      <div className="wl-extra-badges">
                        {showDigital && (
                          <span
                            className={`wl-extra-badge ${isLive ? 'wl-digital-live' : 'wl-digital-soon'}`}
                            title={`Digital release: ${m.released_digital}`}
                          >
                            {isLive ? '📺 On Digital' : `📅 Digital ${m.released_digital}`}
                          </span>
                        )}
                        {showGem && (
                          <span className="wl-extra-badge wl-hidden-gem" title="High-rated under-the-radar film">
                            💎 Hidden Gem
                          </span>
                        )}
                      </div>
                    );
                  })()}
                  {m.fairScore != null && (
                    <div className="wl-score">Fair avg: <strong className={scoreClass(m.fairScore)}>{fmt(m.fairScore)}</strong></div>
                  )}
                </div>

                {isAdmin && (
                  <div className="wl-admin-ribbon">
                    {voters.map(v => {
                      const voted = m.watchlistVotes?.includes(v);
                      return (
                        <button
                          key={v}
                          className={`wl-admin-pill${voted ? ' wl-admin-pill-on' : ''}`}
                          onClick={() => toggleVote(m, v)}
                          title={voted ? `Remove ${v}'s vote` : `Add ${v}'s vote`}
                        >
                          {v}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div className="wl-card-actions">
                  {!isAdmin && (
                    <button
                      className={`wl-vote-btn ${hasVoted ? 'wl-vote-on' : ''}`}
                      onClick={() => toggleVote(m)}
                      disabled={!hasVoted && myVoteCount >= 3}
                      title={!hasVoted && myVoteCount >= 3 ? 'You have used all 3 votes' : undefined}
                    >
                      {hasVoted ? '★ Voted' : '☆ Vote'}
                    </button>
                  )}
                  <button
                    className={`cinobo-btn ${m.cinobo === 'Yes' ? 'cinobo-yes' : 'cinobo-no'}`}
                    onClick={() => toggleCinobo(m)}
                    title="Toggle Cinobo availability"
                  >
                    {m.cinobo === 'Yes' ? '✓ Cinobo' : '✗ Cinobo'}
                  </button>
                  <button className="btn btn-ghost btn-sm wl-mn-btn" onClick={() => markAsWatched(m)}>✓ Mark as MN</button>
                  {confirmRemoveId === m.id ? (
                    <>
                      <button className="btn btn-danger btn-sm" onClick={() => removeFromWatchlist(m.id)}>
                        {(m.watchlistVotes?.length ?? 0) > 0 ? `Remove + clear ${m.watchlistVotes.length} vote(s)?` : 'Remove?'}
                      </button>
                      <button className="btn btn-ghost btn-sm" onClick={() => setConfirmRemoveId(null)}>Cancel</button>
                    </>
                  ) : (
                    <button
                      className="btn btn-ghost btn-sm"
                      style={{ color: 'var(--text3)' }}
                      onClick={() => setConfirmRemoveId(m.id)}
                    >
                      Remove
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {selectedId && (
        <MovieModal
          movieId={selectedId}
          onClose={() => setSelectedId(null)}
          onSaved={handleSaved}
          onDeleted={id => { setMovies(ms => ms.filter(m => m.id !== id)); setSelectedId(null); }}
          onMovieUpdated={handleMovieUpdated}
        />
      )}

      {trailerMovie && (
        <TrailerModal
          movie={trailerMovie}
          onClose={() => setTrailerMovie(null)}
        />
      )}
      <Toast />
    </div>
  );
}
