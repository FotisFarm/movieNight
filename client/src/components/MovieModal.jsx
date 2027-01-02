import { useState, useEffect, useRef, useMemo } from 'react';
import { api } from '../api';
import { useAppConfig } from '../AppConfigContext';
import { fmtScore10 as fmt, scoreClass, extractImdbId, posterUrl, backdropUrl, formatRuntime, countryFlag, countryName, languageName, formatMoney, formatVotes, getMoviePopularity, getMovieIndicators, parseAwards } from '../utils';
import ReorderTop10Dialog from './ReorderTop10Dialog';
import LetterboxdPill from './LetterboxdPill';
import TrailerModal from './TrailerModal';
import UserAvatar from './UserAvatar';
import './MovieModal.css';

const MEDALS = { 1: '🥇', 2: '🥈', 3: '🥉' };
const rankBonus = r => (r >= 1 && r <= 10 ? (11 - r) / 10 : 0);
const rankLabel = r => `${MEDALS[r] ? MEDALS[r] + ' ' : ''}#${r}`;

function voterCountClass(n, groupSize) {
  if (n === groupSize) return 'score-high';
  if (n >= 2)          return 'score-orange';
  return 'score-low';
}

const normTitle = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const yr = s => String(s || '').slice(0, 4);

// A film's own title/year may legitimately differ from IMDb's (Greek/alternate titles),
// so a mismatch is only ever surfaced as a warning — never blocks saving.
function imdbMismatch(detail, title, year) {
  if (!detail) return null;
  const titleDiffers = normTitle(detail.title) !== normTitle(title);
  const yearDiffers  = yr(detail.year) !== yr(year);
  if (!titleDiffers && !yearDiffers) return null;
  return { titleDiffers, yearDiffers };
}

function rankClass(r) {
  if (!r || r > 100) return 'score-low';
  if (r > 50)        return 'score-orange';
  if (r > 25)        return 'score-mid';
  return 'score-high';
}

export default function MovieModal({ movieId: propMovieId, onClose, onSaved, onDeleted, rankData, onMovieUpdated }) {
  const [movieId, setMovieId] = useState(propMovieId);
  const [navStack, setNavStack] = useState([]);
  useEffect(() => {
    setMovieId(propMovieId);
    setNavStack([]);
  }, [propMovieId]);

  function navigateToSiblingMovie(targetId) {
    if (!targetId || targetId === movieId) return;
    setNavStack(s => [...s, { id: movieId, title: movie?.title || 'Previous' }]);
    setMovieId(targetId);
  }

  function navigateBackSibling() {
    setNavStack(s => {
      if (s.length === 0) return s;
      const prev = s[s.length - 1];
      setMovieId(prev.id);
      return s.slice(0, -1);
    });
  }
  const { voters: configVoters, guestVoters = [], includeGuests = false, groupSize, sandboxMode, activeGroup, isAdmin: configIsAdmin, isSiteAdmin, isGroupAdmin: configIsGroupAdmin } = useAppConfig();
  const currentVoter = sessionStorage.getItem('voter');
  const isGroupAdmin = Boolean(configIsGroupAdmin || activeGroup?.members?.some(m => (m.displayName === currentVoter || m.username === currentVoter) && m.role === 'admin'));
  const isGlobalAdmin = Boolean(isSiteAdmin || sessionStorage.getItem('isAdmin') === 'true' || currentVoter === 'mnAdmin');
  const isAdmin = Boolean(configIsAdmin || isGlobalAdmin || isGroupAdmin);
  const isGuest = guestVoters.includes(currentVoter) || activeGroup?.members?.some(m => (m.displayName === currentVoter || m.username === currentVoter) && m.role === 'guest');
  const isGhost = !configVoters.includes(currentVoter) && !isGuest && currentVoter !== 'mnAdmin' && !isAdmin && !!currentVoter;

  const [movie, setMovie]     = useState(null);

  const displayedGuests = useMemo(() => {
    if (!includeGuests && !isAdmin && !isGuest) return [];
    if (!includeGuests && isGuest && !isAdmin) return currentVoter ? [currentVoter] : [];
    const set = new Set(guestVoters);
    if (movie?.ratings || movie?.top3) {
      Object.keys({ ...(movie.ratings || {}), ...(movie.top3 || {}) }).forEach(v => {
        if (!configVoters.includes(v)) {
          const isGuestMember = activeGroup?.members?.some(m => (m.displayName === v || m.username === v) && m.role === 'guest');
          if (isGuestMember || guestVoters.includes(v)) {
            set.add(v);
          }
        }
      });
    }
    if (isGuest && currentVoter) {
      set.add(currentVoter);
    }
    return Array.from(set);
  }, [guestVoters, configVoters, movie?.ratings, movie?.top3, activeGroup?.members, currentVoter, isGuest, includeGuests, isAdmin]);

  const voterAvatars = useMemo(() => {
    const map = {};
    activeGroup?.members?.forEach(m => {
      if (m.displayName && m.avatarUrl) map[m.displayName] = m.avatarUrl;
    });
    return map;
  }, [activeGroup]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);

  const [ratings,  setRatings]  = useState({});  // voter -> number | null
  const [comments, setComments] = useState({});  // voter -> string
  const [top3,     setTop3]     = useState({});  // voter -> rank | null
  const [top10Counts, setTop10Counts] = useState({});  // voter -> total picks
  const [mn,       setMn]       = useState(false);
  const [watchlist, setWatchlist] = useState(false);
  const [editing,      setEditing]      = useState(false);
  const [editTitle,    setEditTitle]    = useState('');
  const [editDirector, setEditDirector] = useState('');
  const [editYear,     setEditYear]     = useState('');
  const [editRuntime,  setEditRuntime]  = useState('');
  const [editImdbId,   setEditImdbId]   = useState('');
  const [imdbCandidates, setImdbCandidates] = useState(null); // null = not searched
  const [imdbBusy,     setImdbBusy]     = useState(false);
  const [imdbDetail,   setImdbDetail]   = useState(null); // OMDb detail for the current id
  const [imdbOpen,     setImdbOpen]     = useState(false); // IMDb editor shown (via tile click)
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [saveError,     setSaveError]     = useState('');
  // Custom lists this film can be dropped into. Membership is written straight
  // through (own endpoints) rather than riding along with Save, so the chips
  // reflect the server the moment they're clicked.
  const [lists,        setLists]        = useState(null);   // null = still loading
  const [listBusyId,   setListBusyId]   = useState(null);
  const [newListTitle, setNewListTitle] = useState('');
  const [newListOpen,  setNewListOpen]  = useState(false);
  const [listError,    setListError]    = useState('');
  const [reorderVoter, setReorderVoter] = useState(null);
  const [top10Reordered, setTop10Reordered] = useState(false);
  const [trailerOpen, setTrailerOpen] = useState(false);
  const [providers, setProviders] = useState(null);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [editKeywords, setEditKeywords] = useState([]);
  const [newKeyword, setNewKeyword] = useState('');
  const [showKeywords, setShowKeywords] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [wikidata, setWikidata] = useState(null);
  const [wikidataLoading, setWikidataLoading] = useState(false);
  const [showAllAwards, setShowAllAwards] = useState(false);
  const [lbSyncing, setLbSyncing] = useState(false);
  const [lbSyncFeedback, setLbSyncFeedback] = useState(null);
  const lbSyncTimerRef = useRef(null);

  const onMovieUpdatedRef = useRef(onMovieUpdated);
  useEffect(() => {
    onMovieUpdatedRef.current = onMovieUpdated;
  });

  const movieRef = useRef(movie);
  useEffect(() => {
    movieRef.current = movie;
  }, [movie]);

  const lastFetchedProvidersIdRef = useRef(null);
  const lastFetchedWikidataIdRef = useRef(null);
  const activeMovieIdRef = useRef(movieId);
  activeMovieIdRef.current = movieId;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (lbSyncTimerRef.current) clearTimeout(lbSyncTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setProviders(null);
    setProvidersLoading(false);
    lastFetchedProvidersIdRef.current = null;
    lastFetchedWikidataIdRef.current = null;
    setShowKeywords(false);
    setShowDetails(false);
    setWikidata(null);
    setWikidataLoading(false);
    setShowAllAwards(false);
    setLbSyncing(false);
    setLbSyncFeedback(null);
    if (lbSyncTimerRef.current) {
      clearTimeout(lbSyncTimerRef.current);
      lbSyncTimerRef.current = null;
    }
  }, [movieId]);

  // Fetch unified Wikidata dossier lazily when modal loads (powers Series strip directly in modal + credits/awards in Details)
  useEffect(() => {
    if (!movieId || !movie?.imdb_id) return;
    if (lastFetchedWikidataIdRef.current === movieId) return;
    lastFetchedWikidataIdRef.current = movieId;

    const reqMovieId = movieId;
    setWikidataLoading(true);
    api.getMovieWikidata(reqMovieId)
      .then(res => {
        if (!mountedRef.current || activeMovieIdRef.current !== reqMovieId) return;
        setWikidata({
          wins: Array.isArray(res?.wins) ? res.wins : [],
          nominations: Array.isArray(res?.nominations) ? res.nominations : [],
          cinematographers: Array.isArray(res?.cinematographers) ? res.cinematographers : [],
          composers: Array.isArray(res?.composers) ? res.composers : [],
          movements: Array.isArray(res?.movements) ? res.movements : [],
          basedOn: Array.isArray(res?.basedOn) ? res.basedOn : [],
          series: res?.series || null,
          follows: res?.follows || null,
          followedBy: res?.followedBy || null,
          seriesMembers: Array.isArray(res?.seriesMembers) ? res.seriesMembers : [],
        });
      })
      .catch(() => {
        if (mountedRef.current && activeMovieIdRef.current === reqMovieId) {
          setWikidata({
            wins: [], nominations: [], cinematographers: [], composers: [],
            movements: [], basedOn: [], series: null, follows: null, followedBy: null, seriesMembers: [],
          });
        }
      })
      .finally(() => {
        if (mountedRef.current && activeMovieIdRef.current === reqMovieId) {
          setWikidataLoading(false);
        }
      });
  }, [movieId, movie?.imdb_id]);

  async function handleSyncLetterboxd(e) {
    if (e) e.stopPropagation();
    if (!movieId || lbSyncing || !movie?.imdb_id) return;
    if (lbSyncTimerRef.current) {
      clearTimeout(lbSyncTimerRef.current);
      lbSyncTimerRef.current = null;
    }
    setLbSyncing(true);
    setLbSyncFeedback(null);
    try {
      const res = await api.syncMovieLetterboxd(movieId);
      if (res?.ok) {
        const patch = { id: movieId };
        if (res.letterboxd_rating != null) {
          patch.letterboxd_rating = res.letterboxd_rating;
        }
        if (res.metadata) {
          const metaKeys = [
            'imdb_rating', 'imdb_votes', 'letterboxd_votes',
            'rt_critics', 'rt_audience', 'metacritic', 'mdblist_score',
            'rogerebert_rating', 'rogerebert_url', 'myanimelist_rating',
            'country', 'language', 'awards', 'budget', 'revenue', 'studios',
            'released_digital', 'certification',
          ];
          for (const k of metaKeys) {
            if (res.metadata[k] != null) patch[k] = res.metadata[k];
          }
        }
        if (Object.keys(patch).length > 1) {
          setMovie(prev => (prev && prev.id === movieId ? { ...prev, ...patch } : prev));
          onMovieUpdatedRef.current?.(patch);
        }
        setLbSyncFeedback({
          type: res.updated ? 'success' : 'info',
          text: res.message || 'Ratings & metadata synced.',
        });
      } else {
        const isGuard = res?.status === 'decoy' || res?.status === 'blocked' || res?.status === 'rate_limited';
        setLbSyncFeedback({
          type: isGuard ? 'warning' : 'error',
          text: res?.message || 'Could not sync rating.',
        });
      }
    } catch (err) {
      setLbSyncFeedback({
        type: 'error',
        text: err.message || 'Failed to sync Letterboxd rating.',
      });
    } finally {
      setLbSyncing(false);
      lbSyncTimerRef.current = setTimeout(() => {
        setLbSyncFeedback(null);
        lbSyncTimerRef.current = null;
      }, 6500);
    }
  }

  useEffect(() => {
    if (!movieId) {
      setProviders(null);
      setProvidersLoading(false);
      return;
    }
    // Defer watch providers lookup until after movie details are loaded,
    // so the initial getMovie request is fast and unblocked.
    if (loading) return;

    // Prevent repeated re-fetches for the same movie
    if (lastFetchedProvidersIdRef.current === movieId) return;
    lastFetchedProvidersIdRef.current = movieId;

    let active = true;
    const reqMovieId = movieId;
    setProvidersLoading(true);

    api.getMovieWatchProviders(reqMovieId)
      .then(res => {
        if (!active) return;
        setProviders(res?.providers || null);

        const currentMovie = movieRef.current;
        const patch = { id: reqMovieId };
        let hasChanges = false;
        if (res?.backdropPath && (!currentMovie || !currentMovie.backdrop_path)) {
          patch.backdrop_path = res.backdropPath;
          hasChanges = true;
        }
        if (res?.letterboxdRating != null && (!currentMovie || currentMovie.letterboxd_rating !== res.letterboxdRating)) {
          patch.letterboxd_rating = res.letterboxdRating;
          hasChanges = true;
        }
        if (res?.streamGr && (!currentMovie || currentMovie.stream_gr !== res.streamGr)) {
          patch.stream_gr = res.streamGr;
          hasChanges = true;
        }

        if (hasChanges) {
          setMovie(prev => (prev && prev.id === reqMovieId ? { ...prev, ...patch } : prev));
          onMovieUpdatedRef.current?.(patch);
        }
      })
      .catch(() => {
        if (active) setProviders(null);
      })
      .finally(() => {
        if (active) setProvidersLoading(false);
      });

    return () => {
      active = false;
    };
  }, [movieId, loading]);

  function handleModalClose() {
    if (top10Reordered) {
      api.getMovie(movieId).then(m => {
        if (onMovieUpdatedRef.current) onMovieUpdatedRef.current(m);
        else onSaved?.(m);
        onClose();
      }).catch(() => onClose());
    } else {
      if (movie) {
        onMovieUpdatedRef.current?.(movie);
      }
      onClose();
    }
  }

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape') {
        if (trailerOpen) {
          setTrailerOpen(false);
        } else if (reorderVoter) {
          setReorderVoter(null);
        } else {
          handleModalClose();
        }
      }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, reorderVoter, top10Reordered, movieId, trailerOpen]);

  useEffect(() => {
    api.getTop10Counts().then(setTop10Counts).catch(() => {});
  }, [movieId]);

  useEffect(() => {
    if (!movieId) return;
    setLists(null);
    setNewListOpen(false);
    setNewListTitle('');
    setListError('');
    api.getLists(movieId).then(setLists).catch(() => setLists([]));
  }, [movieId]);

  useEffect(() => {
    setConfirmDelete(false);
    setSaveError('');
    if (!movieId) return;
    setLoading(true);
    api.getMovie(movieId).then(m => {
      setMovie(m);
      onMovieUpdatedRef.current?.(m);
      const r = {}, c = {}, t = {};
      configVoters.forEach(v => {
        r[v] = m.ratings?.[v] ?? null;
        c[v] = m.comments?.[v] ?? '';
        t[v] = m.top3?.[v] ?? null;
      });
      displayedGuests.forEach(v => {
        r[v] = m.ratings?.[v] ?? null;
        c[v] = m.comments?.[v] ?? '';
        t[v] = m.top3?.[v] ?? null;
      });
      if (isGhost) {
        r[currentVoter] = m.ratings?.[currentVoter] ?? null;
        c[currentVoter] = m.comments?.[currentVoter] ?? '';
        t[currentVoter] = m.top3?.[currentVoter] ?? null;
      }
      setRatings(r);
      setComments(c);
      setTop3(t);
      setMn(m.mn);
      setWatchlist(m.watchlist);
      setEditTitle(m.title || '');
      setEditDirector(m.director || '');
      setEditYear(m.year || '');
      setEditRuntime(m.runtime != null ? String(m.runtime) : '');
      setEditImdbId(m.imdb_id || '');
      setEditKeywords(Array.isArray(m.keywords) ? m.keywords : []);
      setNewKeyword('');
      setImdbCandidates(null);
      setImdbDetail(null);
      setImdbOpen(false);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, [movieId, includeGuests]);

  // Fetch the IMDb entry behind the current id so we can flag title/year mismatches.
  useEffect(() => {
    const id = extractImdbId(editImdbId);
    if ((!editing && !imdbOpen) || !id) { setImdbDetail(null); return; }
    let cancelled = false;
    api.imdbDetail(id)
      .then(d => { if (!cancelled) setImdbDetail(d); })
      .catch(() => { if (!cancelled) setImdbDetail(null); });
    return () => { cancelled = true; };
  }, [editImdbId, editing, imdbOpen]);

  function toggleVoter(voter) {
    setRatings(r => ({ ...r, [voter]: r[voter] == null ? 5 : null }));
  }

  function setScore(voter, val) {
    const n = parseFloat(val);
    if (isNaN(n)) return;
    setRatings(r => ({ ...r, [voter]: Math.min(10, Math.max(0, n)) }));
  }


  // Search OMDb for the current title/year and offer candidates to fix the IMDb id.
  async function searchImdb() {
    setImdbBusy(true);
    try {
      const r = await api.imdbSearch(editTitle.trim(), editYear.trim());
      const list = r.status === 'exact' ? [r.match] : (r.candidates || []);
      setImdbCandidates(list);
    } catch {
      setImdbCandidates([]);
    } finally {
      setImdbBusy(false);
    }
  }

  // Add or remove this film from one list. Lists are collaborative, so anyone
  // logged in may do this on any list.
  async function toggleList(list) {
    setListBusyId(list.id);
    setListError('');
    try {
      if (list.has_film) await api.removeFromList(list.id, movieId);
      else               await api.addToList(list.id, movieId);
      setLists(current => current.map(l => (
        l.id === list.id
          ? { ...l, has_film: !l.has_film, film_count: l.film_count + (l.has_film ? -1 : 1) }
          : l
      )));
    } catch (e) {
      setListError(e.message);
    } finally {
      setListBusyId(null);
    }
  }

  // Create a list and drop this film into it in one go.
  async function createListWithFilm() {
    const title = newListTitle.trim();
    if (!title) return;
    setListBusyId('new');
    setListError('');
    try {
      const created = await api.createList({ title });
      await api.addToList(created.id, movieId);
      setLists(current => [{ ...created, film_count: 1, posters: [], has_film: true }, ...(current || [])]);
      setNewListTitle('');
      setNewListOpen(false);
    } catch (e) {
      setListError(e.message);
    } finally {
      setListBusyId(null);
    }
  }

  async function handleSave() {
    setSaving(true);
    const ratingPayload = {}, commentPayload = {}, top3Payload = {};
    configVoters.forEach(v => {
      ratingPayload[v] = ratings[v];
      if (ratings[v] != null) commentPayload[v] = comments[v];
      top3Payload[v] = top3[v] ?? null;
    });
    displayedGuests.forEach(v => {
      if (v in ratings || v in top3) {
        ratingPayload[v] = ratings[v];
        if (ratings[v] != null) commentPayload[v] = comments[v] ?? '';
        top3Payload[v] = top3[v] ?? null;
      }
    });
    if (isGhost) {
      ratingPayload[currentVoter] = ratings[currentVoter] ?? null;
      if (ratings[currentVoter] != null) commentPayload[currentVoter] = comments[currentVoter] ?? '';
      top3Payload[currentVoter] = top3[currentVoter] ?? null;
    }

    const payload = {
      title: editTitle.trim(),
      director: editDirector.trim(),
      year: editYear.trim(),
      mn,
      watchlist,
      ratings: ratingPayload,
      comments: commentPayload,
      top3: top3Payload,
    };
    if (editRuntime !== '') {
      const rInt = parseInt(editRuntime, 10);
      payload.runtime = (!isNaN(rInt) && rInt > 0) ? rInt : null;
    }
    if (editKeywords !== undefined) {
      payload.keywords = editKeywords;
    }
    // Only send imdb_id when it actually changed — avoids a needless OMDb re-fetch on every save.
    // Compare the extracted id so pasting a URL for the same film is not treated as a change.
    const cleanId = extractImdbId(editImdbId);
    if (cleanId !== (movie.imdb_id || '')) payload.imdb_id = cleanId;

    try {
      const updated = await api.updateMovie(movieId, payload);
      onSaved(updated);
      onClose();
    } catch (e) {
      setSaveError(e.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await api.deleteMovie(movieId);
    onDeleted(movieId);
    onClose();
  }

  if (loading) return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal"><div className="spinner" style={{ margin: '60px auto' }} /></div>
    </div>
  );

  const { fairBoosted, fairScore, voterCount } = movie;
  const effectiveTotalVoters = includeGuests
    ? Array.from(new Set([...configVoters, ...(guestVoters || [])])).length
    : groupSize;
  const tokenBoost = Math.round(
    configVoters.map(v => top3[v]).filter(r => r != null).reduce((acc, rank) => acc + rankBonus(rank), 0) * 100
  ) / 100;

  return (
    <div className="modal-overlay" onClick={e => e.target === e.currentTarget && handleModalClose()}>
      <div className="modal movie-modal-split">
        {movie?.backdrop_path && (
          <div className="movie-modal-backdrop-hero">
            <img
              src={backdropUrl(movie.backdrop_path, 'w1280')}
              srcSet={`${backdropUrl(movie.backdrop_path, 'w780')} 780w, ${backdropUrl(movie.backdrop_path, 'w1280')} 1280w, ${backdropUrl(movie.backdrop_path, 'original')} 1920w`}
              sizes="(max-width: 768px) 100vw, 980px"
              alt=""
              className="movie-modal-backdrop-img"
              loading="eager"
              decoding="async"
            />
            <div className="movie-modal-backdrop-gradient" />
          </div>
        )}
        <div className="modal-header">
          <div className="modal-header-text">
            {editing ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <input className="input" placeholder="Title" value={editTitle} onChange={e => setEditTitle(e.target.value)} />
                <div style={{ display: 'flex', gap: 6 }}>
                  <input className="input" placeholder="Director" value={editDirector} onChange={e => setEditDirector(e.target.value)} />
                  <input className="input" placeholder="Year" value={editYear} onChange={e => setEditYear(e.target.value)} style={{ maxWidth: 75 }} />
                  <input className="input" placeholder="Mins" type="number" value={editRuntime} onChange={e => setEditRuntime(e.target.value)} style={{ maxWidth: 75 }} title="Duration (minutes)" />
                </div>
                <div className="movie-modal-keywords-edit">
                  <div className="movie-modal-keywords">
                    {editKeywords.map(kw => (
                      <span key={kw} className="movie-modal-kw-tag editable">
                        🏷️ {kw}
                        <button
                          type="button"
                          className="kw-remove-btn"
                          onClick={() => setEditKeywords(prev => prev.filter(k => k !== kw))}
                          title="Remove keyword"
                        >✕</button>
                      </span>
                    ))}
                  </div>
                  <div className="kw-add-row" style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                    <input
                      className="input input-sm"
                      placeholder="Add theme / keyword..."
                      value={newKeyword}
                      onChange={e => setNewKeyword(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          const val = newKeyword.trim().toLowerCase();
                          if (val && !editKeywords.includes(val)) {
                            setEditKeywords(prev => [...prev, val]);
                            setNewKeyword('');
                          }
                        }
                      }}
                      style={{ fontSize: 12, padding: '4px 8px', maxWidth: 180 }}
                    />
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => {
                        const val = newKeyword.trim().toLowerCase();
                        if (val && !editKeywords.includes(val)) {
                          setEditKeywords(prev => [...prev, val]);
                          setNewKeyword('');
                        }
                      }}
                    >＋ Add</button>
                  </div>
                </div>
              </div>
            ) : (
              <>
                {navStack.length > 0 && (
                  <button
                    type="button"
                    className="series-back-btn"
                    onClick={navigateBackSibling}
                    title={`Return to ${navStack[navStack.length - 1].title}`}
                  >
                    ← Back to {navStack[navStack.length - 1].title}
                  </button>
                )}
                <div className="modal-title">{editTitle}</div>
                <div className="modal-sub">
                  {editDirector}
                  {editYear ? ` · ${editYear}` : ''}
                  {movie.runtime ? ` · ${formatRuntime(movie.runtime)}` : ''}
                </div>
                {movie.keywords && movie.keywords.length > 0 && (
                  <div className="movie-modal-keywords-row">
                    <button
                      type="button"
                      className={`movie-modal-kw-toggle-btn${showKeywords ? ' active' : ''}`}
                      onClick={() => setShowKeywords(s => !s)}
                      title={showKeywords ? 'Hide themes' : 'Show themes'}
                    >
                      🏷️ Themes ({movie.keywords.length}) {showKeywords ? '▴' : '▾'}
                    </button>
                    {showKeywords && (
                      <div className="movie-modal-keywords">
                        {movie.keywords.map(kw => (
                          <span key={kw} className="movie-modal-kw-tag">
                            🏷️ {kw}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            {(!sandboxMode || (movie && movie.id >= 1000000)) && (
              <button className="btn btn-ghost btn-sm" onClick={() => setEditing(e => !e)}>
                {editing ? 'Done' : '✎'}
              </button>
            )}
            <button className="modal-close" onClick={handleModalClose}>✕</button>
          </div>
        </div>

        <div className="modal-body movie-modal-body-split">
          {/* ── Left Column: Poster, Scores, Flags, Lists ── */}
          <div className="movie-modal-left">
            <div className="movie-modal-poster-wrap">
              {movie.poster_path ? (
                <img
                  className="movie-modal-poster"
                  src={posterUrl(movie.poster_path, 'w342')}
                  alt={movie.title || ''}
                  loading="lazy"
                  decoding="async"
                />
              ) : (
                <div className="movie-modal-poster-placeholder">
                  <span>🎞</span>
                </div>
              )}
            </div>

            <button
              type="button"
              className="btn btn-trailer full-width"
              onClick={() => setTrailerOpen(true)}
            >
              ▶ Watch Trailer
            </button>

            {/* Where to Watch (Greece) */}
            <div className="modal-section-label section-label" style={{ marginTop: 2, marginBottom: 4 }}>
              Where to Watch · Greece
            </div>
            {providersLoading ? (
              <div style={{ fontSize: 11, color: 'var(--text3)' }}>Checking streaming…</div>
            ) : providers ? (
              <div className="streaming-section">
                {providers.flatrate && providers.flatrate.length > 0 ? (
                  <div className="streaming-providers-list">
                    {providers.flatrate.map(p => (
                      <div key={p.id} className="streaming-provider-badge" title={`Stream on ${p.name}`}>
                        {p.logoUrl && <img src={p.logoUrl} alt={p.name} className="streaming-provider-logo" />}
                        <span className="streaming-provider-name">{p.name}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="streaming-none">
                    Not on subscription streaming in Greece
                  </div>
                )}

                {((providers.rent && providers.rent.length > 0) || (providers.buy && providers.buy.length > 0)) && (
                  <div className="streaming-rent-buy">
                    <span className="streaming-rent-label">Rent/Buy:</span>{' '}
                    {Array.from(new Set([...(providers.rent || []).map(p => p.name), ...(providers.buy || []).map(p => p.name)])).slice(0, 4).join(', ')}
                  </div>
                )}

                {providers.link && (
                  <a
                    href={providers.link}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="streaming-justwatch-link"
                  >
                    JustWatch ↗
                  </a>
                )}
              </div>
            ) : (
              <div style={{ fontSize: 11, color: 'var(--text3)' }}>No streaming info available</div>
            )}

            {/* Stats */}
            <div className="info-grid">
              <div className="info-cell">
                <div className={`info-val ${scoreClass(fairBoosted)}`}>{fmt(fairBoosted)}</div>
                <div className="info-lbl">Score</div>
              </div>
              {/* Clicking the tile opens the Letterboxd/IMDb link editor below. */}
              <div
                className="info-cell"
                role="button" tabIndex={0}
                style={{ cursor: 'pointer' }}
                title={movie.imdb_id ? 'Click the badge to open Letterboxd · click here to edit link' : 'Add Letterboxd / IMDb link'}
                onClick={() => setImdbOpen(o => !o)}
                onKeyDown={e => e.key === 'Enter' && setImdbOpen(o => !o)}
              >
                <div className="info-val">
                  {movie.letterboxd_rating != null || movie.imdb_id ? (
                    <LetterboxdPill imdbId={movie.imdb_id} score={movie.letterboxd_rating} />
                  ) : (
                    <span className="score-none">＋</span>
                  )}
                </div>
                <div className="info-lbl info-lbl-lb">
                  <span>Letterboxd</span>
                  {movie.imdb_id && (
                    <button
                      type="button"
                      className={`lb-sync-mini-btn ${lbSyncing ? 'spinning' : ''}`}
                      onClick={handleSyncLetterboxd}
                      disabled={lbSyncing}
                      title="Sync Letterboxd, critics & metadata via MDBList"
                      aria-label="Sync Letterboxd and critics ratings"
                    >
                      ↻
                    </button>
                  )}
                </div>
              </div>
              <div className="info-cell">
                <div className={`info-val ${voterCountClass(voterCount, effectiveTotalVoters)}`}>{voterCount}/{effectiveTotalVoters}</div>
                <div className="info-lbl">Voters</div>
              </div>
              <div className="info-cell">
                <div className={`info-val ${tokenBoost > 0 ? 'score-mid' : 'score-none'}`}>
                  {tokenBoost > 0 ? `+${tokenBoost.toFixed(1)}` : '—'}
                </div>
                <div className="info-lbl">Token Bonus</div>
              </div>
              {rankData?.fair != null && (
                <div className="info-cell">
                  <div className={`info-val ${rankClass(rankData.fair)}`}>#{rankData.fair}</div>
                  <div className="info-lbl">Fair Rank</div>
                </div>
              )}
              {rankData?.group != null && (
                <div className="info-cell">
                  <div className={`info-val ${rankClass(rankData.group)}`}>#{rankData.group}</div>
                  <div className="info-lbl">Group Rank</div>
                </div>
              )}
            </div>

            {/* Compact Single-Line Critics Strip (RT Critics, Metacritic, IMDb) */}
            {(movie.rt_critics != null || movie.metacritic != null || movie.imdb_rating != null) && (
              <div className="critics-strip">
                {movie.rt_critics != null && (
                  <div className="critic-pill" title="Rotten Tomatoes Critics (Tomatometer)">
                    <span>{movie.rt_critics >= 60 ? '🍅' : '🤢'}</span>
                    <strong className={movie.rt_critics >= 75 ? 'score-high' : movie.rt_critics >= 60 ? 'score-mid' : 'score-low'}>
                      {movie.rt_critics}%
                    </strong>
                  </div>
                )}
                {movie.metacritic != null && (
                  <div className="critic-pill" title="Metacritic Metascore">
                    <span className={`mc-badge ${movie.metacritic >= 61 ? 'mc-high' : movie.metacritic >= 40 ? 'mc-mid' : 'mc-low'}`}>
                      {movie.metacritic}
                    </span>
                    <span className="critic-lbl">MC</span>
                  </div>
                )}
                {movie.imdb_rating != null && (
                  <div className="critic-pill" title="IMDb Rating">
                    <span className="imdb-logo" style={{ fontSize: 8.5 }}>IMDb</span>
                    <strong>{Number(movie.imdb_rating).toFixed(1)}</strong>
                  </div>
                )}
              </div>
            )}

            {/* Part of Series / Trilogy Strip — directly in modal (Wikidata) */}
            {wikidata && (wikidata.series || wikidata.follows || wikidata.followedBy || wikidata.seriesMembers.length > 1) && (
              <div className="movie-series-strip">
                <div className="movie-series-header">
                  <span>🎞️ {wikidata.series ? `Part of ${wikidata.series}` : 'Film Series'}</span>
                </div>
                {wikidata.seriesMembers.length > 1 ? (
                  <div className="movie-series-pills">
                    {wikidata.seriesMembers.map((sm) => {
                      const isCurr = sm.isCurrent || (sm.localMovieId && sm.localMovieId === movieId);
                      const shortLabel = `${sm.title}${sm.year ? ` (${sm.year})` : ''}`;
                      if (isCurr) {
                        return (
                          <span key={sm.imdb_id || sm.title} className="series-pill series-pill-current" title="Currently viewing">
                            {shortLabel}
                          </span>
                        );
                      }
                      if (sm.localMovieId) {
                        return (
                          <button
                            key={sm.imdb_id || sm.title}
                            type="button"
                            className="series-pill series-pill-local"
                            onClick={() => navigateToSiblingMovie(sm.localMovieId)}
                            title={`Open ${sm.title} in catalog`}
                          >
                            {shortLabel} ↗
                          </button>
                        );
                      }
                      return sm.imdb_id ? (
                        <a
                          key={sm.imdb_id}
                          href={`https://www.imdb.com/title/${sm.imdb_id}/`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="series-pill series-pill-external"
                          title="Not in catalog yet — view on IMDb"
                        >
                          {shortLabel}
                        </a>
                      ) : (
                        <span key={sm.title} className="series-pill series-pill-external">
                          {shortLabel}
                        </span>
                      );
                    })}
                  </div>
                ) : (
                  <div className="movie-series-pills">
                    {wikidata.follows && (
                      wikidata.follows.localMovieId ? (
                        <button
                          type="button"
                          className="series-pill series-pill-local"
                          onClick={() => navigateToSiblingMovie(wikidata.follows.localMovieId)}
                        >
                          ← Prev: {wikidata.follows.title}{wikidata.follows.year ? ` (${wikidata.follows.year})` : ''}
                        </button>
                      ) : (
                        <span className="series-pill series-pill-external">
                          ← Prev: {wikidata.follows.title}{wikidata.follows.year ? ` (${wikidata.follows.year})` : ''}
                        </span>
                      )
                    )}
                    {wikidata.followedBy && (
                      wikidata.followedBy.localMovieId ? (
                        <button
                          type="button"
                          className="series-pill series-pill-local"
                          onClick={() => navigateToSiblingMovie(wikidata.followedBy.localMovieId)}
                        >
                          Next: {wikidata.followedBy.title}{wikidata.followedBy.year ? ` (${wikidata.followedBy.year})` : ''} →
                        </button>
                      ) : (
                        <span className="series-pill series-pill-external">
                          Next: {wikidata.followedBy.title}{wikidata.followedBy.year ? ` (${wikidata.followedBy.year})` : ''} →
                        </span>
                      )
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Progressive-Disclosure Film Details (Credits, Awards, Niche Scores, Country, Language, Studios, Box Office) */}
            {(movie.awards || movie.country || movie.language || (Array.isArray(movie.studios) && movie.studios.length > 0) || movie.budget || movie.revenue || movie.rt_audience != null || movie.rogerebert_rating != null || movie.myanimelist_rating != null || movie.letterboxd_votes != null || movie.imdb_votes != null || (wikidata && (wikidata.cinematographers.length > 0 || wikidata.composers.length > 0 || wikidata.movements.length > 0 || wikidata.basedOn.length > 0 || wikidata.wins.length > 0 || wikidata.nominations.length > 0))) && (
              <div className="movie-details-accordion">
                <button
                  type="button"
                  className={`movie-modal-kw-toggle-btn${showDetails ? ' active' : ''}`}
                  onClick={() => setShowDetails(d => !d)}
                  aria-expanded={showDetails}
                >
                  <span>ℹ️ Film Details</span>
                  {!showDetails && (
                    <span className="details-teaser">
                      {[
                        movie.country ? countryFlag(movie.country) : null,
                        movie.awards ? '🏆' : null,
                        ...getMovieIndicators(movie).slice(0, 2).map(ind => ind.icon),
                      ].filter(Boolean).join(' · ')}
                    </span>
                  )}
                  <span style={{ opacity: 0.7 }}>{showDetails ? '▴' : '▾'}</span>
                </button>

                {showDetails && (
                  <div className="movie-details-body">
                    {/* Cinephile Credits & Origins (Wikidata) */}
                    {wikidata && (wikidata.cinematographers.length > 0 || wikidata.composers.length > 0 || wikidata.movements.length > 0 || wikidata.basedOn.length > 0) && (
                      <div className="movie-wikidata-credits">
                        {wikidata.cinematographers.length > 0 && (
                          <div className="wd-credit-row">
                            <span className="wd-credit-lbl">🎥 Cinematography</span>
                            <span className="wd-credit-val">{wikidata.cinematographers.join(', ')}</span>
                          </div>
                        )}
                        {wikidata.composers.length > 0 && (
                          <div className="wd-credit-row">
                            <span className="wd-credit-lbl">🎼 Music</span>
                            <span className="wd-credit-val">{wikidata.composers.join(', ')}</span>
                          </div>
                        )}
                        {wikidata.movements.length > 0 && (
                          <div className="wd-credit-row">
                            <span className="wd-credit-lbl">🎨 Movement</span>
                            <span className="wd-credit-val">{wikidata.movements.join(', ')}</span>
                          </div>
                        )}
                        {wikidata.basedOn.length > 0 && (
                          <div className="wd-credit-row">
                            <span className="wd-credit-lbl">📖 Based on</span>
                            <span className="wd-credit-val">
                              {wikidata.basedOn.map(b => b.authors?.length ? `${b.title} (${b.authors.join(', ')})` : b.title).join('; ')}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {movie.awards && (() => {
                      const parsed = parseAwards(movie.awards);
                      if (!parsed) return null;
                      if (parsed.fallback) {
                        return (
                          <div className="movie-awards-banner">
                            <span className="movie-awards-icon">🏆</span>
                            <span className="movie-awards-text">{parsed.fallback}</span>
                          </div>
                        );
                      }
                      return (
                        <div className="movie-awards-card">
                          <div className="movie-awards-header">
                            <span className="movie-awards-label">🏆 Awards Summary</span>
                            {movie.imdb_id && (
                              <a
                                href={`https://www.imdb.com/title/${movie.imdb_id}/awards/`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="movie-awards-imdb-link"
                              >
                                Full list on IMDb ↗
                              </a>
                            )}
                          </div>

                          {parsed.wins.length > 0 && (
                            <div className="movie-awards-group">
                              <div className="movie-awards-sublabel">Wins</div>
                              <ul className="movie-awards-list">
                                {parsed.wins.map((w, i) => <li key={i}>{w}</li>)}
                              </ul>
                            </div>
                          )}
                          {parsed.nominations.length > 0 && (
                            <div className="movie-awards-group">
                              <div className="movie-awards-sublabel">Nominations</div>
                              <ul className="movie-awards-list">
                                {parsed.nominations.map((n, i) => <li key={i}>{n}</li>)}
                              </ul>
                            </div>
                          )}

                          {wikidataLoading && (
                            <div className="movie-awards-loading">Loading named categories…</div>
                          )}

                          {!wikidataLoading && wikidata && (wikidata.wins.length > 0 || wikidata.nominations.length > 0) && (() => {
                            const maxVisible = showAllAwards ? 50 : 4;
                            const visibleWins = wikidata.wins.slice(0, maxVisible);
                            const visibleNoms = wikidata.nominations.slice(0, maxVisible);
                            const hiddenCount =
                              Math.max(0, wikidata.wins.length - visibleWins.length) +
                              Math.max(0, wikidata.nominations.length - visibleNoms.length);

                            return (
                              <div className="movie-awards-named">
                                {visibleWins.length > 0 && (
                                  <div className="movie-awards-group">
                                    <div className="movie-awards-sublabel">Notable Wins</div>
                                    <ul className="movie-awards-list movie-awards-named-list">
                                      {visibleWins.map((w, i) => <li key={i}>{w}</li>)}
                                    </ul>
                                  </div>
                                )}
                                {visibleNoms.length > 0 && (
                                  <div className="movie-awards-group">
                                    <div className="movie-awards-sublabel">Other Named Nominations</div>
                                    <ul className="movie-awards-list movie-awards-named-list">
                                      {visibleNoms.map((n, i) => <li key={i}>{n}</li>)}
                                    </ul>
                                  </div>
                                )}
                                {(hiddenCount > 0 || showAllAwards) && (wikidata.wins.length > 4 || wikidata.nominations.length > 4) && (
                                  <button
                                    type="button"
                                    className="movie-awards-more-btn"
                                    onClick={() => setShowAllAwards(a => !a)}
                                  >
                                    {showAllAwards ? 'Show fewer ▴' : `Show ${hiddenCount} more ▾`}
                                  </button>
                                )}
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })()}
                    {/* Computed Film Indicators — clean bulleted list (same style as Awards) */}
                    {(() => {
                      const indicators = getMovieIndicators(movie);
                      if (indicators.length === 0) return null;
                      return (
                        <div className="movie-facts-card movie-indicators-card">
                          <div className="movie-facts-header">✨ Highlights</div>
                          <ul className="movie-indicators-list">
                            {indicators.map(ind => (
                              <li key={ind.id} className={`movie-ind-item ind-tone-${ind.tone}`}>
                                <strong className="movie-ind-name">{ind.icon} {ind.label}</strong>
                                <span className="movie-ind-sep"> — </span>
                                <span className="movie-ind-detail">{ind.detail}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })()}

                    {/* Structured Film Facts list (replaces pill cloud) */}
                    {(() => {
                      const pop = getMoviePopularity(movie);
                      const originParts = [
                        movie.country ? `${countryFlag(movie.country)} ${countryName(movie.country)}` : null,
                        movie.language ? languageName(movie.language) : null,
                      ].filter(Boolean);
                      const studios = Array.isArray(movie.studios) ? movie.studios.filter(Boolean).slice(0, 4) : [];
                      const hasFacts = Boolean(
                        originParts.length || pop || movie.rt_audience != null || movie.rogerebert_rating != null ||
                        movie.myanimelist_rating != null || movie.budget || movie.revenue || studios.length
                      );
                      if (!hasFacts) return null;
                      return (
                        <div className="movie-facts-card">
                          <div className="movie-facts-header">📋 Film Facts</div>
                          <dl className="movie-facts-list">
                            {originParts.length > 0 && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">🌍 Origin</dt>
                                <dd className="wd-credit-val">{originParts.join(' · ')}</dd>
                              </div>
                            )}
                            {pop && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">👥 Popularity</dt>
                                <dd className="wd-credit-val" title={`${pop.count.toLocaleString()} votes on ${pop.source === 'LB' ? 'Letterboxd' : 'IMDb'}`}>
                                  {formatVotes(pop.count)} {pop.source === 'LB' ? 'Letterboxd' : 'IMDb'} votes
                                </dd>
                              </div>
                            )}
                            {movie.rt_audience != null && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">🍿 Audience</dt>
                                <dd className="wd-credit-val">{movie.rt_audience}% (Rotten Tomatoes)</dd>
                              </div>
                            )}
                            {movie.rogerebert_rating != null && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">✍️ Roger Ebert</dt>
                                <dd className="wd-credit-val">
                                  {movie.rogerebert_url ? (
                                    <a
                                      href={`https://www.rogerebert.com/reviews/${movie.rogerebert_url}`}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="movie-fact-link"
                                    >
                                      {Number(movie.rogerebert_rating).toFixed(1).replace(/\.0$/, '')} / 4 ↗
                                    </a>
                                  ) : (
                                    `${Number(movie.rogerebert_rating).toFixed(1).replace(/\.0$/, '')} / 4`
                                  )}
                                </dd>
                              </div>
                            )}
                            {movie.myanimelist_rating != null && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">🎌 MyAnimeList</dt>
                                <dd className="wd-credit-val">{Number(movie.myanimelist_rating).toFixed(1)} / 10</dd>
                              </div>
                            )}
                            {(movie.budget || movie.revenue) && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">💰 Box Office</dt>
                                <dd className="wd-credit-val">
                                  {movie.budget && movie.revenue
                                    ? `${formatMoney(movie.budget)} budget → ${formatMoney(movie.revenue)} worldwide`
                                    : movie.revenue
                                      ? `${formatMoney(movie.revenue)} worldwide`
                                      : `${formatMoney(movie.budget)} budget`}
                                </dd>
                              </div>
                            )}
                            {studios.length > 0 && (
                              <div className="wd-credit-row">
                                <dt className="wd-credit-lbl">🏢 Studios</dt>
                                <dd className="wd-credit-val">{studios.join(', ')}</dd>
                              </div>
                            )}
                          </dl>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
            )}

            {lbSyncFeedback && (
              <div className={`lb-sync-feedback lb-sync-${lbSyncFeedback.type}`} role="status">
                <span>
                  {lbSyncFeedback.type === 'success' ? '✓'
                    : lbSyncFeedback.type === 'warning' ? '⚠'
                    : lbSyncFeedback.type === 'error' ? '✕'
                    : 'ℹ'}
                </span>
                <span>{lbSyncFeedback.text}</span>
              </div>
            )}

            {/* IMDb / Letterboxd editor — opened by ✎ edit mode or by clicking the Letterboxd tile above */}
            {(editing || imdbOpen) && (
              <>
                <div className="modal-section-label section-label" style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <span>Letterboxd / IMDb Link</span>
                  {extractImdbId(editImdbId) && (
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {movie.imdb_id && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm lb-sync-editor-btn"
                          onClick={handleSyncLetterboxd}
                          disabled={lbSyncing}
                          title="Fetch latest Letterboxd rating for this film"
                        >
                          {lbSyncing ? 'Syncing…' : '↻ Sync LB'}
                        </button>
                      )}
                      <a
                        href={`https://letterboxd.com/imdb/${extractImdbId(editImdbId)}/`}
                        target="_blank" rel="noopener noreferrer"
                        style={{ fontSize: 11, fontWeight: 500, color: '#00e054', textTransform: 'none' }}
                      >
                        View on Letterboxd ↗
                      </a>
                      <a
                        href={`https://www.imdb.com/title/${extractImdbId(editImdbId)}/`}
                        target="_blank" rel="noopener noreferrer"
                        style={{ fontSize: 11, fontWeight: 400, textTransform: 'none' }}
                      >
                        IMDb ↗
                      </a>
                    </div>
                  )}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <input
                    className="input"
                    placeholder="Paste IMDb link or ID (tt6751668)"
                    value={editImdbId}
                    onChange={e => setEditImdbId(e.target.value)}
                    onBlur={e => { const id = extractImdbId(e.target.value); if (id) setEditImdbId(id); }}
                    style={{ flex: 1 }}
                  />
                  <button className="btn btn-ghost btn-sm" onClick={searchImdb} disabled={imdbBusy || !editTitle.trim()}>
                    {imdbBusy ? '…' : 'Search'}
                  </button>
                  {editImdbId.trim() && (
                    <button className="btn btn-ghost btn-sm" onClick={() => { setEditImdbId(''); setImdbCandidates(null); }} title="Clear IMDb id">✕</button>
                  )}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 2 }}>
                  Paste a full imdb.com link or ID.
                </div>

                {(() => {
                  const mm = imdbMismatch(imdbDetail, editTitle, editYear);
                  if (!mm) return null;
                  return (
                    <div style={{ marginTop: 8, padding: '8px 10px', border: '1px solid var(--gold)', borderRadius: 'var(--radius)', background: 'rgba(255,193,7,.08)' }}>
                      <div style={{ fontSize: 12, color: 'var(--text)' }}>
                        ⚠ IMDb says <strong>{imdbDetail.title}{imdbDetail.year ? ` (${yr(imdbDetail.year)})` : ''}</strong>
                        {' '}— your entry is <strong>{editTitle}{editYear ? ` (${yr(editYear)})` : ''}</strong>.
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--text2)', marginTop: 2 }}>
                        Fine if you use an alternate title — otherwise this id may be the wrong film.
                      </div>
                      <button
                        className="btn btn-ghost btn-sm"
                        style={{ marginTop: 8 }}
                        onClick={() => {
                          setEditTitle(imdbDetail.title);
                          if (imdbDetail.year) setEditYear(yr(imdbDetail.year));
                          if (imdbDetail.director) setEditDirector(imdbDetail.director);
                        }}
                      >
                        Use IMDb's values
                      </button>
                    </div>
                  );
                })()}

                {imdbCandidates !== null && (
                  imdbCandidates.length ? (
                    <div style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)', marginTop: 8, overflow: 'hidden' }}>
                      {imdbCandidates.map(c => (
                        <div
                          key={c.imdbId}
                          role="button" tabIndex={0}
                          onClick={() => { setEditImdbId(c.imdbId); setImdbCandidates(null); }}
                          onKeyDown={e => e.key === 'Enter' && (setEditImdbId(c.imdbId), setImdbCandidates(null))}
                          style={{ display: 'flex', gap: 10, padding: '8px 12px', cursor: 'pointer', alignItems: 'center', borderBottom: '1px solid var(--border)' }}
                        >
                          {c.poster && <img src={c.poster} alt="" style={{ width: 32, height: 48, objectFit: 'cover', borderRadius: 4, flexShrink: 0 }} />}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: 13, fontWeight: 600 }}>{c.title}</div>
                            <div style={{ fontSize: 11, color: 'var(--text2)' }}>{c.year} · {c.imdbId}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 8 }}>No IMDb matches found.</div>
                  )
                )}
              </>
            )}

            {/* Flags */}
            <div className="modal-section-label section-label" style={{ marginTop: 6 }}>
              Flags{activeGroup?.name ? ` · ${activeGroup.name}` : ''}
            </div>
            <div className="flags-row">
              <button
                type="button"
                className={`toggle-btn${mn ? ' active' : ''}`}
                onClick={() => (!sandboxMode || (movie && movie.id >= 1000000)) && setMn(x => !x)}
                disabled={sandboxMode && !(movie && movie.id >= 1000000)}
                title={sandboxMode && !(movie && movie.id >= 1000000)
                  ? 'Official Movie Night flag can only be set in production'
                  : `Toggle Official Movie Night for ${activeGroup?.name || 'this group'}`}
              >
                🎬 Movie Night
              </button>
              <button
                type="button"
                className={`toggle-btn${watchlist ? ' active' : ''}`}
                onClick={() => setWatchlist(x => !x)}
                title={`Toggle Watchlist for ${activeGroup?.name || 'this group'}`}
              >
                👁 Watchlist
              </button>
            </div>
            {movie?.originalsMn && activeGroup?.id !== 1 && (
              <div style={{ fontSize: 11, color: 'var(--text3)', marginTop: 2, display: 'flex', alignItems: 'center', gap: 5 }}>
                <span>🎬</span> Official Movie Night for The Originals
              </div>
            )}

            {/* Lists */}
            <div className="modal-section-label section-label" style={{ marginTop: 6 }}>
              Lists{activeGroup?.name ? ` · ${activeGroup.name}` : ''}
            </div>
            {lists === null ? (
              <div style={{ fontSize: 12, color: 'var(--text2)' }}>Loading lists…</div>
            ) : (
              <>
                <div className="flags-row">
                  {lists.map(l => {
                    const canModifyList = !sandboxMode || (l.id >= 1000000);
                    return (
                      <button
                        key={l.id}
                        className={`toggle-btn${l.has_film ? ' active' : ''}`}
                        disabled={!canModifyList || listBusyId === l.id}
                        title={!canModifyList ? 'Production lists cannot be modified in sandbox mode' : (l.has_film ? `Remove from “${l.title}”` : `Add to “${l.title}”`)}
                        onClick={() => canModifyList && toggleList(l)}
                      >
                        {l.has_film ? '✓ ' : '+ '}{l.title}
                      </button>
                    );
                  })}
                  {!newListOpen && (
                    <button className="toggle-btn" onClick={() => setNewListOpen(true)}>+ New list</button>
                  )}
                </div>

                {newListOpen && (
                  <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                    <input
                      className="input"
                      autoFocus
                      maxLength={80}
                      placeholder="New list title"
                      value={newListTitle}
                      onChange={e => setNewListTitle(e.target.value)}
                      onKeyDown={e => e.key === 'Enter' && createListWithFilm()}
                      style={{ flex: 1 }}
                    />
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={createListWithFilm}
                      disabled={listBusyId === 'new' || !newListTitle.trim()}
                    >
                      Create &amp; add
                    </button>
                    <button className="btn btn-ghost btn-sm" onClick={() => { setNewListOpen(false); setNewListTitle(''); }}>✕</button>
                  </div>
                )}

                {lists.length === 0 && !newListOpen && (
                  <div style={{ fontSize: 12, color: 'var(--text2)' }}>No lists yet.</div>
                )}
                {listError && (
                  <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 6 }}>{listError}</div>
                )}
              </>
            )}
          </div>

          {/* ── Right Column: Voter Ratings & Picks ── */}
          <div className="movie-modal-right">
            <div className="movie-modal-right-header">
              <div className="modal-section-label section-label" style={{ marginBottom: 0 }}>
                Voter Ratings &amp; Picks
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {isGroupAdmin && !isGlobalAdmin && (
                  <span
                    style={{
                      fontSize: 11,
                      fontWeight: 700,
                      color: '#ffd54f',
                      background: 'rgba(255, 213, 79, 0.12)',
                      border: '1px solid rgba(255, 213, 79, 0.35)',
                      padding: '2px 7px',
                      borderRadius: 99,
                      letterSpacing: '0.02em',
                    }}
                    title="As Group Admin, you can record and edit ratings for everyone in this club"
                  >
                    👑 Group Admin
                  </span>
                )}
                <span style={{ fontSize: 12, color: 'var(--text2)', fontWeight: 600 }}>
                  {voterCount} of {groupSize} rated
                </span>
              </div>
            </div>

            <div className="voter-card-list">
              {configVoters.map(v => {
                const val = ratings[v];
                const isOn = val != null;
                const canEdit = isAdmin || v === currentVoter;
                const currentRank = top3[v] ?? null;
                const voterCount = top10Counts[v] ?? 0;
                const maxRank = Math.max(currentRank || 1, Math.min(10, voterCount + (currentRank != null ? 0 : 1)));
                const opts = canEdit
                  ? Array.from({ length: maxRank }, (_, i) => i + 1)
                  : (currentRank != null ? [currentRank] : []);
                const isSelf = v === currentVoter;

                return (
                  <div
                    key={v}
                    className={`voter-rating-card${isOn ? '' : ' rating-off'}${!canEdit ? ' rating-locked' : ''}${isSelf ? ' voter-card-self' : ''}`}
                  >
                    <div className="voter-card-header">
                      <div className="voter-card-user">
                        <UserAvatar name={v} avatarUrl={voterAvatars[v]} size={40} className="voter-avatar-circle" zoomable />
                        <span className="voter-name-label">
                          {v}{isSelf ? ' (You)' : ''}
                        </span>
                      </div>

                      <div className="voter-card-controls">
                        {isOn && (
                          <select
                            className="select select-sm voter-top10-select"
                            value={currentRank ?? ''}
                            disabled={!canEdit}
                            title={canEdit ? "Assign to Top 10 rank" : "Top 10 Rank"}
                            onChange={e => setTop3(t => ({ ...t, [v]: e.target.value ? parseInt(e.target.value) : null }))}
                          >
                            <option value="">Top 10: —</option>
                            {opts.map(rank => (
                              <option key={rank} value={rank}>{rankLabel(rank)}</option>
                            ))}
                          </select>
                        )}

                        {canEdit && isOn && (voterCount >= 1 || currentRank != null) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm voter-reorder-btn"
                            title={`Reorder ${isSelf ? 'your' : v + "'s"} Top 10`}
                            onClick={() => setReorderVoter(v)}
                          >
                            <span className="reorder-icon">⠿</span> Reorder
                          </button>
                        )}

                        {isOn && (
                          <input
                            type="number"
                            key={`${movieId}-${v}-${isOn}`}
                            className={`rating-number-input ${scoreClass(val)}`}
                            min={0} max={10} step={0.5}
                            defaultValue={val}
                            onChange={e => canEdit && setScore(v, e.target.value)}
                            readOnly={!canEdit}
                          />
                        )}

                        {canEdit && (
                          <button
                            className="btn btn-sm btn-ghost rating-toggle"
                            onClick={() => toggleVoter(v)}
                            title={isOn ? 'Remove rating' : 'Add rating'}
                          >
                            {isOn ? '✕' : '+'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isOn && (
                      <>
                        <div className="score-bar">
                          <div
                            className="score-bar-fill"
                            style={{
                              width: `${(val / 10) * 100}%`,
                              background: val >= 7.5 ? 'var(--green)' : val >= 5 ? 'var(--gold)' : 'var(--red)'
                            }}
                          />
                        </div>
                        <input
                          type="text"
                          className="rating-comment"
                          placeholder={canEdit ? 'Add a note or review…' : ''}
                          maxLength={300}
                          value={comments[v] || ''}
                          onChange={e => canEdit && setComments(c => ({ ...c, [v]: e.target.value }))}
                          readOnly={!canEdit}
                        />
                      </>
                    )}
                  </div>
                );
              })}

              {displayedGuests.map(v => {
                const val = ratings[v];
                const isOn = val != null;
                const canEdit = isAdmin || v === currentVoter;
                const isSelf = v === currentVoter;
                const currentRank = top3[v] ?? null;
                const voterCount = top10Counts[v] ?? 0;
                const maxRank = Math.max(currentRank || 1, Math.min(10, voterCount + (currentRank != null ? 0 : 1)));
                const opts = canEdit
                  ? Array.from({ length: maxRank }, (_, i) => i + 1)
                  : (currentRank != null ? [currentRank] : []);

                return (
                  <div
                    key={v}
                    className={`voter-rating-card guest-rating-card${isOn ? '' : ' rating-off'}${!canEdit ? ' rating-locked' : ''}${isSelf ? ' voter-card-self' : ''}`}
                  >
                    <div className="voter-card-header">
                      <div className="voter-card-user">
                        <UserAvatar name={v} avatarUrl={voterAvatars[v]} size={40} className="voter-avatar-circle" zoomable />
                        <span className="voter-name-label">
                          {v} <span style={{ fontSize: '0.8em', opacity: 0.6, fontWeight: 400 }}>(Guest{isSelf ? ', You' : ''})</span>
                        </span>
                      </div>

                      <div className="voter-card-controls">
                        {isOn && (
                          <select
                            className="select select-sm voter-top10-select"
                            value={currentRank ?? ''}
                            disabled={!canEdit}
                            title={canEdit ? "Assign to Top 10 rank" : "Top 10 Rank"}
                            onChange={e => setTop3(t => ({ ...t, [v]: e.target.value ? parseInt(e.target.value) : null }))}
                          >
                            <option value="">Top 10: —</option>
                            {opts.map(rank => (
                              <option key={rank} value={rank}>{rankLabel(rank)}</option>
                            ))}
                          </select>
                        )}

                        {canEdit && isOn && (voterCount >= 1 || currentRank != null) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm voter-reorder-btn"
                            title={`Reorder ${isSelf ? 'your' : v + "'s"} Top 10`}
                            onClick={() => setReorderVoter(v)}
                          >
                            <span className="reorder-icon">⠿</span> Reorder
                          </button>
                        )}

                        {isOn && (
                          <input
                            type="number"
                            key={`${movieId}-${v}-${isOn}`}
                            className={`rating-number-input ${scoreClass(val)}`}
                            min={0} max={10} step={0.5}
                            defaultValue={val}
                            onChange={e => canEdit && setScore(v, e.target.value)}
                            readOnly={!canEdit}
                          />
                        )}

                        {canEdit && (
                          <button
                            className="btn btn-sm btn-ghost rating-toggle"
                            onClick={() => toggleVoter(v)}
                            title={isOn ? 'Remove rating' : 'Add rating'}
                          >
                            {isOn ? '✕' : '+'}
                          </button>
                        )}
                      </div>
                    </div>

                    {isOn && (
                      <>
                        <div className="score-bar">
                          <div
                            className="score-bar-fill"
                            style={{
                              width: `${(val / 10) * 100}%`,
                              background: val >= 7.5 ? 'var(--green)' : val >= 5 ? 'var(--gold)' : 'var(--red)'
                            }}
                          />
                        </div>
                        <input
                          type="text"
                          className="rating-comment"
                          placeholder={canEdit ? `Add a review as ${v}…` : ''}
                          maxLength={300}
                          value={comments[v] || ''}
                          onChange={e => canEdit && setComments(c => ({ ...c, [v]: e.target.value }))}
                          readOnly={!canEdit}
                        />
                      </>
                    )}
                  </div>
                );
              })}

              {isGhost && (() => {
                const v = currentVoter;
                const val = ratings[v];
                const isOn = val != null;
                const currentRank = top3[v] ?? null;
                const voterCount = top10Counts[v] ?? 0;
                const maxRank = Math.max(currentRank || 1, Math.min(10, voterCount + (currentRank != null ? 0 : 1)));
                const opts = Array.from({ length: maxRank }, (_, i) => i + 1);

                return (
                  <div className={`voter-rating-card${isOn ? '' : ' rating-off'} voter-card-self`}>
                    <div className="voter-card-header">
                      <div className="voter-card-user">
                        <UserAvatar name={v} avatarUrl={voterAvatars[v]} size={40} className="voter-avatar-circle" zoomable />
                        <span className="voter-name-label">{v} (Guest)</span>
                      </div>

                      <div className="voter-card-controls">
                        {isOn && (
                          <select
                            className="select select-sm voter-top10-select"
                            value={currentRank ?? ''}
                            title="Assign to Top 10 rank"
                            onChange={e => setTop3(t => ({ ...t, [v]: e.target.value ? parseInt(e.target.value) : null }))}
                          >
                            <option value="">Top 10: —</option>
                            {opts.map(rank => (
                              <option key={rank} value={rank}>{rankLabel(rank)}</option>
                            ))}
                          </select>
                        )}

                        {isOn && (voterCount >= 1 || currentRank != null) && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm voter-reorder-btn"
                            title="Reorder your Top 10"
                            onClick={() => setReorderVoter(v)}
                          >
                            <span className="reorder-icon">⠿</span> Reorder
                          </button>
                        )}

                        {isOn && (
                          <input
                            type="number"
                            key={`${movieId}-${v}-${isOn}`}
                            className={`rating-number-input ${scoreClass(val)}`}
                            min={0} max={10} step={0.5}
                            defaultValue={val}
                            onChange={e => setScore(v, e.target.value)}
                          />
                        )}
                        <button
                          className="btn btn-sm btn-ghost rating-toggle"
                          onClick={() => toggleVoter(v)}
                          title={isOn ? 'Remove rating' : 'Add rating'}
                        >
                          {isOn ? '✕' : '+'}
                        </button>
                      </div>
                    </div>

                    {isOn && (
                      <>
                        <div className="score-bar">
                          <div
                            className="score-bar-fill"
                            style={{
                              width: `${(val / 10) * 100}%`,
                              background: val >= 7.5 ? 'var(--green)' : val >= 5 ? 'var(--gold)' : 'var(--red)'
                            }}
                          />
                        </div>
                        <input
                          type="text"
                          className="rating-comment"
                          placeholder="Add a note or review…"
                          maxLength={300}
                          value={comments[v] || ''}
                          onChange={e => setComments(c => ({ ...c, [v]: e.target.value }))}
                        />
                      </>
                    )}
                  </div>
                );
              })()}
            </div>

            {activeGroup?.id !== 1 && movie?.otherRatings && Object.keys(movie.otherRatings).length > 0 && (
              <div className="community-ratings-section">
                <div className="community-ratings-header">
                  <div className="modal-section-label section-label" style={{ marginBottom: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span>🎬</span> The Originals Perspective ({Object.keys(movie.otherRatings).length})
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {movie.originalsScore != null && (
                      <span
                        className="companion-pill"
                        style={{ fontSize: 11, padding: '2px 8px' }}
                        title={`The Originals Fair Score: ${movie.originalsScore}${movie.originalsBoostedScore != null ? ` · Group Score: ${movie.originalsBoostedScore}` : ''}`}
                      >
                        <span className="companion-label">Originals</span>
                        <span className={`companion-score ${scoreClass(movie.originalsScore)}`}>
                          Fair {movie.originalsScore}
                        </span>
                        {movie.originalsBoostedScore != null && movie.originalsBoostedScore !== movie.originalsScore && (
                          <span style={{ fontSize: 10.5, color: 'var(--text2)', marginLeft: 4, fontWeight: 600 }}>
                            · Grp {movie.originalsBoostedScore}
                          </span>
                        )}
                      </span>
                    )}
                    <span style={{ fontSize: 11, color: 'var(--text3)' }}>
                      Reference ratings & reviews
                    </span>
                  </div>
                </div>

                <div className="community-ratings-list">
                  {Object.entries(movie.otherRatings).map(([v, r]) => (
                    <div key={v} className="community-rating-card">
                      <div className="community-card-header">
                        <div className="voter-card-user">
                          <UserAvatar name={v} avatarUrl={voterAvatars[v]} size={34} className="voter-avatar-circle community-avatar" zoomable />
                          <span className="voter-name-label">{v}</span>
                        </div>
                        <div className="community-card-controls">
                          {r.rank && (
                            <span className="voter-top10-tag" title={`Top 10 Pick: #${r.rank}`}>
                              {rankLabel(r.rank)}
                            </span>
                          )}
                          <span className={`community-score-badge ${scoreClass(r.score)}`}>
                            {Number.isInteger(r.score) ? r.score : r.score.toFixed(1)}
                          </span>
                        </div>
                      </div>
                      {r.comment && (
                        <div className="community-comment">
                          "{r.comment}"
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="modal-footer">
          {(!sandboxMode || (movie && movie.id >= 1000000)) && (
            confirmDelete ? (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginRight: 'auto' }}>
                <span style={{ fontSize: 12, color: 'var(--red)' }}>Delete "{movie?.title}"?</span>
                <button className="btn btn-danger btn-sm" onClick={handleDelete}>Yes, delete</button>
                <button className="btn btn-ghost btn-sm" onClick={() => setConfirmDelete(false)}>Cancel</button>
              </div>
            ) : (
              <button className="btn btn-danger btn-sm" style={{ marginRight: 'auto' }} onClick={handleDelete}>
                Delete
              </button>
            )
          )}
          <button className="btn btn-ghost" onClick={handleModalClose}>Cancel</button>
          {saveError && (
            <span style={{ fontSize: 12, color: 'var(--red)', marginRight: 8 }}>{saveError}</span>
          )}
          <button className="btn btn-gold" onClick={handleSave} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>

        {reorderVoter && (
          <ReorderTop10Dialog
            voter={reorderVoter}
            currentMovieId={movieId}
            currentMovieTitle={editTitle}
            currentMovieYear={editYear}
            currentMovieDirector={editDirector}
            currentMoviePoster={movie.poster_path}
            onClose={() => setReorderVoter(null)}
            onOrderUpdated={(newPicks) => {
              setTop10Reordered(true);
              const found = newPicks.find(p => p.id === movieId);
              setTop3(t => ({ ...t, [reorderVoter]: found ? found.rank : null }));
              setTop10Counts(c => ({ ...c, [reorderVoter]: newPicks.length }));
            }}
          />
        )}

        {trailerOpen && (
          <TrailerModal
            movie={{ id: movie.id, title: movie.title || editTitle, year: movie.year || editYear }}
            onClose={() => setTrailerOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
