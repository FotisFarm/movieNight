import { useState, useEffect } from 'react';
import { api } from '../api';
import MovieCard from './MovieCard';
import MovieModal from './MovieModal';
import { fmt, scoreClass, countryFlag, countryName } from '../utils';
import { useRankMap } from '../hooks/useRankMap';
import { useAppConfig } from '../AppConfigContext';
import './DirectorYearModal.css';

export default function DirectorYearModal({ type, value, scoreKey = 'fairBoosted', mnOnly = false, voter = null, minVoters = 2, movieIds = null, periodLabel = null, onClose }) {
  const { includeGuests } = useAppConfig();
  const [films, setFilms]       = useState([]);
  const [loading, setLoading]   = useState(true);
  const [movieId, setMovieId]   = useState(null);
  const [allMovies, setAllMovies] = useState([]);
  const [dirProfile, setDirProfile] = useState(null);
  const [showMissing, setShowMissing] = useState(false);
  const [addingImdb, setAddingImdb] = useState(null);
  const [addedMovies, setAddedMovies] = useState(() => new Map());

  useEffect(() => {
    api.getMovies({}).then(setAllMovies);
  }, [includeGuests]);

  useEffect(() => {
    setDirProfile(null);
    setShowMissing(false);
    setAddedMovies(new Map());
    if (type !== 'director' || !value) return;
    let active = true;
    api.getDirectorProfile(value)
      .then(p => { if (active && p?.found) setDirProfile(p); })
      .catch(() => {});
    return () => { active = false; };
  }, [type, value]);

  async function handleQuickAddFilm(film) {
    if (!film || addingImdb) return;
    const key = film.imdb_id || film.title;
    setAddingImdb(key);
    try {
      const created = await api.createMovie({
        title: film.title,
        year: film.year || '',
        director: value,
        imdb_id: film.imdb_id || undefined,
        watchlist: false,
      });
      if (created?.id) {
        setAddedMovies(prev => {
          const next = new Map(prev);
          next.set(key, created.id);
          return next;
        });
        setAllMovies(ms => [created, ...ms]);
        setDirProfile(p => (p ? { ...p, inCatalogCount: (p.inCatalogCount || 0) + 1 } : p));
      }
    } catch (_) {}
    finally {
      setAddingImdb(null);
    }
  }

  const rankMap = useRankMap(allMovies);

  useEffect(() => {
    const param =
      type === 'director' ? { director: value }
      : type === 'decade' ? { yearMin: value, yearMax: value + 9 }
      : type === 'keyword' ? { keyword: value }
      : type === 'country' ? { country: value }
      : type === 'studio' ? { studio: value }
      : type === 'recap' ? {}
      : { year: value };
    if (mnOnly) param.mn = '1';
    const allowedIds = Array.isArray(movieIds) ? new Set(movieIds) : null;
    api.getMovies(param)
      .then(data => {
        const base = allowedIds ? data.filter(f => allowedIds.has(f.id)) : data;
        const sorted = voter
          ? [...base].filter(f => f.ratings?.[voter] != null).sort((a, b) => b.ratings[voter] - a.ratings[voter])
          : [...base].filter(f => allowedIds || f.voterCount >= minVoters).sort((a, b) => (b[scoreKey] ?? -1) - (a[scoreKey] ?? -1));
        setFilms(sorted);
      })
      .finally(() => setLoading(false));
  }, [type, value, scoreKey, mnOnly, voter, minVoters, movieIds, includeGuests]);

  useEffect(() => {
    function onKey(e) {
      if (e.key === 'Escape' && !movieId) onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose, movieId]);

  function handleSaved(updated) {
    setFilms(fs => fs.map(f => f.id === updated.id ? updated : f));
    setAllMovies(ms => ms.map(m => m.id === updated.id ? updated : m));
  }
  function handleMovieUpdated(patch) {
    if (!patch?.id) return;
    setFilms(fs => fs.map(f => {
      if (f.id !== patch.id) return f;
      let changed = false;
      for (const k in patch) {
        if (f[k] !== patch[k]) { changed = true; break; }
      }
      return changed ? { ...f, ...patch } : f;
    }));
    setAllMovies(ms => ms.map(m => {
      if (m.id !== patch.id) return m;
      let changed = false;
      for (const k in patch) {
        if (m[k] !== patch[k]) { changed = true; break; }
      }
      return changed ? { ...m, ...patch } : m;
    }));
  }
  function handleDeleted(id) {
    setFilms(fs => fs.filter(f => f.id !== id));
  }

  const meanScore = films.length
    ? films.reduce((a, f) => a + (voter ? f.ratings[voter] : (f[scoreKey] ?? 0)), 0) / films.length
    : null;

  return (
    <div className="modal-overlay dy-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal dy-modal">
        <div className="modal-header">
          <div className="modal-header-text">
            <div className="modal-title">
              {type === 'decade' ? `${value}s`
                : type === 'keyword' ? `🏷️ ${value}`
                : type === 'country' ? `${countryFlag(value)} ${countryName(value)}`
                : type === 'studio' ? `🏢 ${value}`
                : value}
            </div>
            <div className="modal-sub">
              {type === 'director' ? 'Director'
                : type === 'decade' ? 'Decade'
                : type === 'keyword' ? 'Theme'
                : type === 'country' ? 'Country'
                : type === 'studio' ? 'Studio'
                : type === 'recap' ? 'Recap'
                : 'Year'}
              {periodLabel ? ` · ${periodLabel}` : ''}
              {mnOnly ? ' · MN only' : ''}
              {' · '}
              {voter ? `${voter}'s score` : scoreKey === 'boostedScore' ? 'Group score' : 'Fair score'}
              {' · '}
              {films.length} film{films.length !== 1 ? 's' : ''}
            </div>
          </div>
          {meanScore != null && (
            <div className="dy-mean">
              <div className={`dy-mean-score ${scoreClass(meanScore)}`}>{fmt(meanScore)}</div>
              <div className="dy-mean-label">mean</div>
            </div>
          )}
          <button className="modal-close" onClick={onClose}>✕</button>
        </div>

        <div className="dy-body">
          {type === 'director' && dirProfile && (
            <div className="dy-director-bio">
              <div className="dy-director-meta">
                {dirProfile.countries?.length > 0 && <span>🌍 {dirProfile.countries.join(', ')}</span>}
                {(dirProfile.born || dirProfile.died) && (
                  <span>📅 {dirProfile.born || '?'}–{dirProfile.died || 'present'}</span>
                )}
                {dirProfile.movements?.length > 0 && <span>🎨 {dirProfile.movements.join(', ')}</span>}
                {dirProfile.totalFilms > 0 && (
                  <span className="dy-dir-coverage">
                    🎞️ {dirProfile.inCatalogCount} of {dirProfile.totalFilms} films in catalog
                  </span>
                )}
              </div>
              {dirProfile.awards?.length > 0 && (
                <div className="dy-director-awards">
                  {dirProfile.awards.slice(0, 3).map((aw, idx) => (
                    <span key={idx} className="dy-dir-award-pill">🏆 {aw}</span>
                  ))}
                </div>
              )}
            </div>
          )}

          {loading ? (
            <div className="spinner" style={{ margin: '40px auto' }} />
          ) : films.length === 0 ? (
            <p style={{ color: 'var(--text2)', textAlign: 'center', padding: 40 }}>No films found.</p>
          ) : (
            <div className="films-list">
              {films.map(f => (
                <MovieCard
                  key={f.id}
                  movie={{
                    ...f,
                    rank_global: scoreKey === 'boostedScore' ? (rankMap.group[f.id]   ?? null) : (rankMap.fair[f.id]    ?? null),
                    mn_rank:     scoreKey === 'boostedScore' ? (rankMap.mnGroup[f.id] ?? null) : (rankMap.mnFair[f.id]  ?? null),
                  }}
                  listView
                  scoreMode={scoreKey === 'boostedScore' ? 'group' : 'fair'}
                  onClick={() => setMovieId(f.id)}
                />
              ))}
            </div>
          )}

          {type === 'director' && dirProfile?.missingFilms?.length > 0 && (
            <div className="dy-missing-section">
              <button
                type="button"
                className="dy-missing-toggle"
                onClick={() => setShowMissing(s => !s)}
                aria-expanded={showMissing}
              >
                <span>🎬 Notable Unseen / Missing Films ({dirProfile.missingFilms.length})</span>
                <span>{showMissing ? '▴' : '▾'}</span>
              </button>
              {showMissing && (
                <div className="dy-missing-list">
                  {dirProfile.missingFilms.map(f => {
                    const key = f.imdb_id || f.title;
                    const createdId = addedMovies.get(key);
                    const busy = addingImdb === key;
                    return (
                      <div key={key} className="dy-missing-row">
                        <div className="dy-missing-info">
                          <span className="dy-missing-title">{f.title}</span>
                          {f.year && <span className="dy-missing-year">{f.year}</span>}
                        </div>
                        <div className="dy-missing-actions">
                          {f.imdb_id && (
                            <a
                              href={`https://www.imdb.com/title/${f.imdb_id}/`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="dy-missing-imdb"
                            >
                              IMDb ↗
                            </a>
                          )}
                          {createdId ? (
                            <button
                              type="button"
                              className="btn btn-xs btn-ghost"
                              onClick={() => setMovieId(createdId)}
                              title="Added to catalog — click to open"
                            >
                              ✓ Open ↗
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="btn btn-xs btn-primary"
                              disabled={busy || Boolean(addingImdb)}
                              onClick={() => handleQuickAddFilm(f)}
                              title="Quick add film to catalog"
                            >
                              {busy ? 'Adding…' : '+ Quick Add'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {movieId && (
        <MovieModal
          movieId={movieId}
          onClose={() => setMovieId(null)}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
          onMovieUpdated={handleMovieUpdated}
        />
      )}
    </div>
  );
}
