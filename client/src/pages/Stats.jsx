import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  DndContext, closestCenter, PointerSensor, TouchSensor, useSensor, useSensors,
} from '@dnd-kit/core';
import {
  SortableContext, verticalListSortingStrategy, useSortable, arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { api } from '../api';
import MovieCard from '../components/MovieCard';
import MovieModal from '../components/MovieModal';
import DirectorYearModal from '../components/DirectorYearModal';
import RankIcon from '../components/RankIcon';
import { useToast } from '../hooks/useToast.jsx';
import { useAppConfig } from '../AppConfigContext';
import { fmt, scoreClass, countryFlag, countryName, formatMoney, formatVotes, getMoviePopularity, isHiddenGem } from '../utils';
import { useRankMap } from '../hooks/useRankMap';
import './Stats.css';

// Compute per-voter stats from all movies
function computeStats(movies, voters) {
  return voters.map(voter => {
    const myFilms = movies.filter(m => m.ratings?.[voter] != null);
    const scores  = myFilms.map(m => m.ratings[voter]);
    const mean    = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

    // top picks (rank 1–10), sorted by rank
    const topPicks = movies
      .filter(m => m.top3?.[voter] != null)
      .sort((a, b) => a.top3[voter] - b.top3[voter]);
    const top3Count = topPicks.length;

    // fav director (min 2 rated, highest mean score by this voter)
    const dirMap = {};
    for (const m of myFilms) {
      if (!m.director) continue;
      if (!dirMap[m.director]) dirMap[m.director] = [];
      dirMap[m.director].push(m.ratings[voter]);
    }
    const dirBreakdown = Object.entries(dirMap)
      .map(([name, scores]) => ({ name, count: scores.length, mean: avg(scores) }))
      .sort((a, b) => b.mean - a.mean || b.count - a.count);
    const favDirector = dirBreakdown.find(d => d.count >= 2)?.name ?? null;

    // fav decade (min 2 rated, highest mean)
    const decMap = {};
    for (const m of myFilms) {
      const yr = parseInt(m.year);
      if (!yr) continue;
      const dec = Math.floor(yr / 10) * 10;
      if (!decMap[dec]) decMap[dec] = [];
      decMap[dec].push(m.ratings[voter]);
    }
    const decBreakdown = Object.entries(decMap)
      .map(([dec, scores]) => ({ dec: parseInt(dec), count: scores.length, mean: avg(scores) }))
      .sort((a, b) => b.mean - a.mean || b.count - a.count);
    const favDecade = decBreakdown.find(d => d.count >= 2)?.dec ?? null;

    // score distribution — bucket by whole number (floor)
    const dist = {};
    for (const s of scores) {
      const bucket = Math.floor(s);
      dist[bucket] = (dist[bucket] || 0) + 1;
    }

    // top & bottom films by this voter's own score
    const ranked = [...myFilms].sort((a, b) => b.ratings[voter] - a.ratings[voter]);
    const topFilms = ranked.slice(0, 10);
    const bottomFilms = ranked.slice(-10).reverse();

    // Keyword / Thematic breakdown for this voter
    const kwMap = {};
    for (const m of myFilms) {
      const kws = Array.isArray(m.keywords) ? m.keywords : [];
      const score = m.ratings[voter];
      for (const kw of kws) {
        if (!kw || typeof kw !== 'string') continue;
        const cleanKw = kw.trim().toLowerCase();
        if (!kwMap[cleanKw]) kwMap[cleanKw] = [];
        kwMap[cleanKw].push(score);
      }
    }
    const kwBreakdown = Object.entries(kwMap)
      .filter(([_, sList]) => sList.length >= 2)
      .map(([name, sList]) => {
        const kMean = avg(sList);
        return {
          name,
          count: sList.length,
          mean: kMean,
          delta: mean != null ? kMean - mean : 0,
        };
      })
      .sort((a, b) => b.delta - a.delta || b.count - a.count);

    const favKeywords = kwBreakdown.filter(k => k.delta > 0).slice(0, 6);
    const lowKeywords = [...kwBreakdown].filter(k => k.delta < 0).sort((a, b) => a.delta - b.delta).slice(0, 4);
    const topKeyword = favKeywords[0] || null;

    // Critics vs Audience alignment (mean absolute delta on a 0-10 scale)
    const criticDiffs = [];
    const audienceDiffs = [];
    const popCounts = [];
    for (const m of myFilms) {
      const s = m.ratings[voter];
      const criticPts = [];
      if (m.metacritic != null) criticPts.push(m.metacritic / 10);
      if (m.rt_critics != null) criticPts.push(m.rt_critics / 10);
      if (criticPts.length > 0) criticDiffs.push(Math.abs(s - avg(criticPts)));

      const audPts = [];
      if (m.letterboxd_rating != null) audPts.push(Number(m.letterboxd_rating) * 2);
      if (m.rt_audience != null) audPts.push(m.rt_audience / 10);
      if (m.imdb_rating != null) audPts.push(Number(m.imdb_rating));
      if (audPts.length > 0) audienceDiffs.push(Math.abs(s - avg(audPts)));

      const pop = getMoviePopularity(m);
      if (pop) popCounts.push(pop.count);
    }

    const criticGap = criticDiffs.length >= 5 ? avg(criticDiffs) : null;
    const audienceGap = audienceDiffs.length >= 5 ? avg(audienceDiffs) : null;
    let alignmentLabel = null;
    if (criticGap != null && audienceGap != null) {
      const diff = audienceGap - criticGap; // positive => closer to critics
      if (diff >= 0.12) alignmentLabel = 'Critics Ally';
      else if (diff <= -0.12) alignmentLabel = 'Audience Ally';
      else alignmentLabel = 'Balanced';
    }

    popCounts.sort((a, b) => a - b);
    const medianVotes = popCounts.length >= 5
      ? popCounts[Math.floor(popCounts.length / 2)]
      : null;
    const hiddenGemCount = myFilms.filter(m => isHiddenGem(m) && m.ratings[voter] >= 7.5).length;

    return {
      voter, ratedCount: myFilms.length, mean, top3Count, topPicks, favDirector, favDecade,
      dist, dirBreakdown, decBreakdown, topFilms, bottomFilms, topKeyword, favKeywords, lowKeywords, kwBreakdown,
      criticGap, audienceGap, alignmentLabel, medianVotes, hiddenGemCount,
    };
  });
}

function avg(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }

function computeGlobalStats(movies, voters, totalVoters) {
  const scored = movies.filter(m => (m.voterCount ?? 0) >= 2 && m.fairBoosted != null);
  const mn     = movies.filter(m => m.mn);
  const seenAllCore = m => voters.length > 0 && voters.every(v => m.ratings?.[v] != null);

  const meanScore = scored.length ? avg(scored.map(m => m.fairBoosted)) : null;

  // fairBoosted is capped at 10, and 14 of ~200 scored films sit on that cap —
  // so the cap alone can't order the top. The uncapped sum (fairScore + boost)
  // still can: The Godfather is 9.50 + 1.9, La Vita è Bella 9.95 + 1.3, both
  // shown as 10,00. Voter count stays the first tiebreak, as everywhere else in
  // the app: a film all five have seen outranks one two people loved.
  const uncapped = m => m.fairScore + (m.boost ?? 0);

  const bestFilm = [...scored].sort((a, b) =>
    b.fairBoosted - a.fairBoosted
    || b.voterCount - a.voterCount
    || uncapped(b) - uncapped(a)
    || (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999)   // older wins
  )[0] ?? null;

  // Not simply the last element of the list above: reversing a descending sort
  // reverses its tiebreaks too, which would hand "worst" to the film with the
  // fewest voters. The comparisons that express confidence (voter count) keep
  // pointing the same way; only the score and the year flip.
  const worstFilm = [...scored].sort((a, b) =>
    a.fairBoosted - b.fairBoosted
    || b.voterCount - a.voterCount
    || uncapped(a) - uncapped(b)
    || (parseInt(b.year) || 0) - (parseInt(a.year) || 0)         // newer wins
  )[0] ?? null;
  const mostContro = scored
    .filter(m => m.stdDev != null)
    .reduce((c, m) => (!c || m.stdDev > c.stdDev) ? m : c, null);

  const dirMap = {};
  for (const m of scored) {
    if (!m.director) continue;
    if (!dirMap[m.director]) dirMap[m.director] = [];
    dirMap[m.director].push(m.fairBoosted);
  }
  const bestDirector = Object.entries(dirMap)
    .filter(([, s]) => s.length >= 2)
    .map(([name, s]) => ({ name, count: s.length, mean: avg(s) }))
    .sort((a, b) => b.mean - a.mean)[0] ?? null;

  const decMap = {};
  for (const m of scored) {
    const yr = parseInt(m.year);
    if (!yr) continue;
    const dec = Math.floor(yr / 10) * 10;
    if (!decMap[dec]) decMap[dec] = [];
    decMap[dec].push(m.fairBoosted);
  }
  const bestDecade = Object.entries(decMap)
    .filter(([, s]) => s.length >= 2)
    .map(([dec, s]) => ({ dec: parseInt(dec), count: s.length, mean: avg(s) }))
    .sort((a, b) => b.mean - a.mean)[0] ?? null;

  // MDBList enriched insights (World Cinema, Club vs Critics, Top Studios, Box Office)
  const countryMap = {};
  for (const m of scored) {
    if (!m.country) continue;
    const c = String(m.country).trim().toUpperCase();
    if (!c) continue;
    if (!countryMap[c]) countryMap[c] = [];
    countryMap[c].push(m.fairBoosted);
  }
  const countryStats = Object.entries(countryMap)
    .map(([code, s]) => ({ code, count: s.length, mean: avg(s) }));
  const topCountriesWatched = [...countryStats]
    .sort((a, b) => b.count - a.count || b.mean - a.mean)
    .slice(0, 8);
  const topCountriesRated = [...countryStats]
    .filter(c => c.count >= 2)
    .sort((a, b) => b.mean - a.mean || b.count - a.count)
    .slice(0, 6);

  const studioMap = {};
  for (const m of scored) {
    const list = Array.isArray(m.studios) ? m.studios : [];
    for (const s of list) {
      if (!s) continue;
      if (!studioMap[s]) studioMap[s] = [];
      studioMap[s].push(m.fairBoosted);
    }
  }
  const topStudios = Object.entries(studioMap)
    .filter(([, s]) => s.length >= 2)
    .map(([name, s]) => ({ name, count: s.length, mean: avg(s) }))
    .sort((a, b) => b.count - a.count || b.mean - a.mean)
    .slice(0, 8);

  const withCritics = scored
    .filter(m => m.fairScore != null && (m.metacritic != null || m.rt_critics != null))
    .map(m => {
      const critic10 = m.metacritic != null ? m.metacritic / 10 : m.rt_critics / 10;
      const criticSource = m.metacritic != null ? 'Metacritic' : 'RT';
      const criticRaw = m.metacritic != null ? `${m.metacritic}` : `${m.rt_critics}%`;
      return { ...m, critic10, criticSource, criticRaw, criticDelta: m.fairScore - critic10 };
    });
  const clubLovedCriticsHated = [...withCritics]
    .filter(m => m.criticDelta >= 0.8)
    .sort((a, b) => b.criticDelta - a.criticDelta)[0] ?? null;
  const criticsLovedClubHated = [...withCritics]
    .filter(m => m.criticDelta <= -0.8)
    .sort((a, b) => a.criticDelta - b.criticDelta)[0] ?? null;

  const avgMc = scored.filter(m => m.metacritic != null);
  const avgRt = scored.filter(m => m.rt_critics != null);
  const avgLb = scored.filter(m => m.letterboxd_rating != null);
  const criticsSummary = (avgMc.length || avgRt.length) ? {
    clubMean: scored.length ? avg(scored.map(m => m.fairScore)) : null,
    mcMean: avgMc.length ? avg(avgMc.map(m => m.metacritic / 10)) : null,
    mcCount: avgMc.length,
    rtMean: avgRt.length ? avg(avgRt.map(m => m.rt_critics / 10)) : null,
    rtCount: avgRt.length,
    lbMean: avgLb.length ? avg(avgLb.map(m => Number(m.letterboxd_rating) * 2)) : null,
    lbCount: avgLb.length,
  } : null;

  const boxOfficeKing = [...scored]
    .filter(m => m.revenue && Number(m.revenue) > 0)
    .sort((a, b) => Number(b.revenue) - Number(a.revenue))[0] ?? null;
  const indieDarling = [...scored]
    .filter(m => m.budget && Number(m.budget) >= 50000)
    .sort((a, b) => Number(a.budget) - Number(b.budget))[0] ?? null;

  const topHiddenGems = [...scored]
    .filter(m => isHiddenGem(m))
    .sort((a, b) => (b.fairBoosted - a.fairBoosted) || ((getMoviePopularity(a)?.count ?? 9e9) - (getMoviePopularity(b)?.count ?? 9e9)))
    .slice(0, 8);

  return {
    total: movies.length,
    rated: movies.filter(m => (m.voterCount ?? 0) >= 1).length,
    scored: scored.length,
    allCore: movies.filter(seenAllCore).length,
    allTotal: movies.filter(m => m.voterCount === totalVoters).length,
    mn: mn.length,
    meanScore,
    bestFilm,
    worstFilm,
    mostContro,
    bestDirector,
    bestDecade,
    topCountriesWatched,
    topCountriesRated,
    topStudios,
    criticsSummary,
    clubLovedCriticsHated,
    criticsLovedClubHated,
    boxOfficeKing,
    indieDarling,
    topHiddenGems,
  };
}

function Top10StaticRow({ m, voter, onOpen }) {
  return (
    <div className="top10-row" onClick={() => onOpen(m.id)}>
      <span className="top10-rank"><RankIcon rank={m.top3[voter]} /></span>
      <span className="top10-title">{m.title}</span>
      <span className="top10-year">{m.year || ''}</span>
    </div>
  );
}

function Top10SortableRow({ m, voter, onOpen }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: m.id });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.4 : 1 };
  return (
    <div ref={setNodeRef} style={style} className="top10-row" onClick={() => !isDragging && onOpen(m.id)}>
      <span className="top10-handle" {...attributes} {...listeners} onClick={e => e.stopPropagation()}>⠿</span>
      <span className="top10-rank"><RankIcon rank={m.top3[voter]} /></span>
      <span className="top10-title">{m.title}</span>
      <span className="top10-year">{m.year || ''}</span>
    </div>
  );
}

export default function Stats({ voter }) {
  const { voters, guestVoters = [], includeGuests = false, groupSize, isAdmin: configIsAdmin, activeGroup } = useAppConfig();
  const isGroupAdmin = Boolean(activeGroup?.members?.some(m => (m.displayName === voter || m.username === voter) && m.role === 'admin'));
  const isAdmin = Boolean(configIsAdmin || sessionStorage.getItem('isAdmin') === 'true' || voter === 'mnAdmin' || isGroupAdmin);
  const [movies, setMovies]   = useState([]);
  const [loading, setLoading] = useState(true);
  const [modalId, setModalId] = useState(null);
  const [selectedVoter, setSelectedVoter] = useState(null);
  const [dyTarget, setDyTarget] = useState(null); // { type, value } for director/decade modal
  const [filmList, setFilmList] = useState(null); // { label, films } for number-tile modal
  const [showAllDirs, setShowAllDirs] = useState(false);
  const [insightsTab, setInsightsTab] = useState('world'); // 'world' | 'critics' | 'studios'
  const [countrySort, setCountrySort] = useState('watched'); // 'watched' | 'rated'
  const { toast, Toast }      = useToast();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor,   { activationConstraint: { delay: 150, tolerance: 5 } }),
  );

  const resetStatsState = useCallback(() => {
    setModalId(null);
    setSelectedVoter(null);
    setDyTarget(null);
    setFilmList(null);
    setShowAllDirs(false);
    if (window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  const currentGroupIdRef = useRef(activeGroup?.id);

  useEffect(() => {
    if (activeGroup?.id !== undefined && currentGroupIdRef.current !== undefined && activeGroup?.id !== currentGroupIdRef.current) {
      currentGroupIdRef.current = activeGroup?.id;
      resetStatsState();
    } else {
      currentGroupIdRef.current = activeGroup?.id;
    }
  }, [activeGroup?.id, resetStatsState]);

  useEffect(() => {
    const handleClear = () => {
      resetStatsState();
    };
    window.addEventListener('clear-all-filters', handleClear);
    return () => window.removeEventListener('clear-all-filters', handleClear);
  }, [resetStatsState]);

  useEffect(() => {
    setLoading(true);
    api.getMovies({}).then(setMovies).finally(() => setLoading(false));
  }, [activeGroup?.id, includeGuests]);

  useEffect(() => {
    function onKey(e) {
      if (e.key !== 'Escape') return;
      // Close whichever modal is open, in order: deepest first
      if (modalId) { setModalId(null); return; }
      if (dyTarget) { setDyTarget(null); return; }
      if (filmList) { setFilmList(null); return; }
      if (selectedVoter) { setSelectedVoter(null); setShowAllDirs(false); return; }
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [modalId, dyTarget, filmList, selectedVoter]);

  // Reorder a voter's Top 10 (optimistic), then persist ranks 1..N
  function handleTop10DragEnd(cardVoter, picks, { active, over }) {
    if (!over || active.id === over.id) return;
    const ids = picks.map(p => p.id);
    const from = ids.indexOf(active.id), to = ids.indexOf(over.id);
    if (from === -1 || to === -1) return;
    const newOrder = arrayMove(ids, from, to);
    setMovies(ms => ms.map(m => {
      const idx = newOrder.indexOf(m.id);
      return idx === -1 ? m : { ...m, top3: { ...m.top3, [cardVoter]: idx + 1 } };
    }));
    api.reorderTop10(newOrder, cardVoter).catch(() => toast('Could not save order'));
  }

  function handleSaved(updated) {
    setMovies(ms => ms.map(m => m.id === updated.id ? { ...m, ...updated } : m));
    toast('Saved!');
  }

  function handleMovieUpdated(patch) {
    if (!patch?.id) return;
    setMovies(ms => ms.map(m => {
      if (m.id !== patch.id) return m;
      let changed = false;
      for (const k in patch) {
        if (m[k] !== patch[k]) { changed = true; break; }
      }
      return changed ? { ...m, ...patch } : m;
    }));
  }

  const targetVoters = useMemo(() => {
    const isSelfGuest = voter && (guestVoters || []).includes(voter);
    const activeGuests = (guestVoters || []).filter(gv =>
      movies.some(m => m.ratings?.[gv] != null || m.top3?.[gv] != null) || (voter && gv === voter)
    );

    if (includeGuests) {
      return Array.from(new Set([...voters, ...activeGuests]));
    }

    return isSelfGuest ? Array.from(new Set([...voters, voter])) : voters;
  }, [voters, guestVoters, includeGuests, movies, voter]);

  const activeTotalVoters = useMemo(
    () => includeGuests
      ? Array.from(new Set([...voters, ...(guestVoters || [])])).length
      : groupSize,
    [voters, guestVoters, includeGuests, groupSize]
  );
  const showGuestSplit = includeGuests && activeTotalVoters > groupSize;
  const stats       = useMemo(() => computeStats(movies, targetVoters), [movies, targetVoters]);
  const globalStats = useMemo(() => computeGlobalStats(movies, voters, activeTotalVoters), [movies, voters, activeTotalVoters]);

  const rankMap = useRankMap(movies);

  function byFair(arr) {
    return [...arr].sort((a, b) => {
      if ((b.fairBoosted ?? -1) !== (a.fairBoosted ?? -1)) return (b.fairBoosted ?? -1) - (a.fairBoosted ?? -1);
      if (b.voterCount !== a.voterCount) return b.voterCount - a.voterCount;
      return (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999);
    });
  }

  function openList(label, filter) {
    setFilmList({ label, films: byFair(movies.filter(filter)) });
  }

  if (loading) return <div className="spinner" style={{ margin: '60px auto' }} />;

  const {
    total, rated, scored, allCore, allTotal, mn, meanScore,
    bestFilm, worstFilm, mostContro, bestDirector, bestDecade,
    topCountriesWatched, topCountriesRated, topStudios,
    criticsSummary, clubLovedCriticsHated, criticsLovedClubHated,
    boxOfficeKing, indieDarling, topHiddenGems,
  } = globalStats;

  const memberAlignment = stats.filter(s => s.criticGap != null && s.audienceGap != null);
  const memberObscurity = [...stats]
    .filter(s => s.medianVotes != null)
    .sort((a, b) => a.medianVotes - b.medianVotes);

  const hasCinemaInsights = Boolean(
    topCountriesWatched?.length || topStudios?.length || criticsSummary || boxOfficeKing || indieDarling || topHiddenGems?.length || memberObscurity.length
  );

  return (
    <div className="stats-page">
      <Toast />

      {/* ── Global Stats ── */}
      <section className="stats-section">
        <h2 className="stats-heading">Group Overview</h2>
        <div className={`global-nums${showGuestSplit ? ' global-nums-7' : ''}`}>
          <div className="global-num global-num-click" onClick={() => openList('All films', () => true)}>
            <span className="global-val">{total}</span>
            <span className="global-lbl">Total films</span>
          </div>
          <div className="global-num global-num-click" onClick={() => openList('Rated', m => (m.voterCount ?? 0) >= 1)}>
            <span className="global-val">{rated}</span>
            <span className="global-lbl">Rated</span>
          </div>
          <div className="global-num global-num-click" onClick={() => openList('Scored (≥2 voters)', m => (m.voterCount ?? 0) >= 2 && m.fairBoosted != null)}>
            <span className="global-val">{scored}</span>
            <span className="global-lbl">Scored (≥2 voters)</span>
          </div>
          <div
            className="global-num global-num-click"
            onClick={() => openList(
              showGuestSplit ? `Seen by all ${groupSize} core` : `Seen by all ${groupSize}`,
              m => voters.length > 0 && voters.every(v => m.ratings?.[v] != null)
            )}
          >
            <span className="global-val">{allCore}</span>
            <span className="global-lbl">{showGuestSplit ? `Seen by all ${groupSize} core` : `Seen by all ${groupSize}`}</span>
          </div>
          {showGuestSplit && (
            <div
              className="global-num global-num-click global-num-guest"
              onClick={() => openList(`Seen by all ${activeTotalVoters} (incl. guests)`, m => m.voterCount === activeTotalVoters)}
            >
              <span className="global-val">{allTotal}</span>
              <span className="global-lbl">Seen by all {activeTotalVoters}</span>
            </div>
          )}
          <div className="global-num global-num-click" onClick={() => openList('Movie Nights', m => m.mn)}>
            <span className="global-val">{mn}</span>
            <span className="global-lbl">Movie Nights</span>
          </div>
          <div className="global-num">
            <span className={`global-val ${scoreClass(meanScore)}`}>{fmt(meanScore)}</span>
            <span className="global-lbl">Mean fair score</span>
          </div>
        </div>

        <div className="global-highlights">
          {bestFilm && (
            <div className="global-highlight" onClick={() => setModalId(bestFilm.id)}>
              <div className="global-hl-label">Highest rated</div>
              <div className="global-hl-title">{bestFilm.title}</div>
              <div className="global-hl-meta">{bestFilm.director} · {bestFilm.year}</div>
              <div className={`global-hl-score ${scoreClass(bestFilm.fairBoosted)}`}>{fmt(bestFilm.fairBoosted)}</div>
              {bestFilm.boost > 0 && (
                <div className="global-hl-boost">
                  <span className="global-hl-base">{fmt(bestFilm.fairScore)} base</span>
                  <span className="global-hl-plus">+{bestFilm.boost.toFixed(1)} top 10</span>
                </div>
              )}
              {bestFilm.top3 && Object.entries(bestFilm.top3).filter(([, r]) => r != null).length > 0 && (
                <div className="global-hl-picks">
                  {voters.filter(v => bestFilm.top3?.[v] != null).map(v => (
                    <span key={v} className="global-hl-pick">
                      <RankIcon rank={bestFilm.top3[v]} />
                      <span>{v.slice(0, 3)}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {worstFilm && (
            <div className="global-highlight" onClick={() => setModalId(worstFilm.id)}>
              <div className="global-hl-label">Lowest rated</div>
              <div className="global-hl-title">{worstFilm.title}</div>
              <div className="global-hl-meta">{worstFilm.director} · {worstFilm.year}</div>
              <div className={`global-hl-score ${scoreClass(worstFilm.fairBoosted)}`}>{fmt(worstFilm.fairBoosted)}</div>
            </div>
          )}
          {mostContro && (
            <div className="global-highlight" onClick={() => setModalId(mostContro.id)}>
              <div className="global-hl-label">Most controversial</div>
              <div className="global-hl-title">{mostContro.title}</div>
              <div className="global-hl-meta">{mostContro.director} · {mostContro.year}</div>
              <div className="global-hl-score score-mid">σ {mostContro.stdDev?.toFixed(2)}</div>
            </div>
          )}
          {bestDirector && (
            <div className="global-highlight" onClick={() => setDyTarget({ type: 'director', value: bestDirector.name })}>
              <div className="global-hl-label">Top director</div>
              <div className="global-hl-title">{bestDirector.name}</div>
              <div className="global-hl-meta">{bestDirector.count} films rated</div>
              <div className={`global-hl-score ${scoreClass(bestDirector.mean)}`}>{fmt(bestDirector.mean)}</div>
            </div>
          )}
          {bestDecade && (
            <div className="global-highlight" onClick={() => setDyTarget({ type: 'decade', value: bestDecade.dec })}>
              <div className="global-hl-label">Top decade</div>
              <div className="global-hl-title">{bestDecade.dec}s</div>
              <div className="global-hl-meta">{bestDecade.count} films rated</div>
              <div className={`global-hl-score ${scoreClass(bestDecade.mean)}`}>{fmt(bestDecade.mean)}</div>
            </div>
          )}
        </div>
      </section>

      {/* ── Voter Overview ── */}
      <section className="stats-section">
        <h2 className="stats-heading">Voter Overview</h2>
        <div className="stats-voter-cards">
          {stats.map(s => (
            <div
              key={s.voter}
              className={`stats-voter-card${selectedVoter === s.voter ? ' active' : ''}`}
              onClick={() => { setSelectedVoter(v => v === s.voter ? null : s.voter); setShowAllDirs(false); }}
            >
              <div className="stats-voter-name">
                {s.voter}
                {guestVoters.includes(s.voter) && (
                  <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.65, marginLeft: 6, fontStyle: 'italic' }}>
                    (Guest)
                  </span>
                )}
              </div>

              <div className="stats-kv-grid">
                <div className="stats-kv">
                  <span className="stats-val">{s.ratedCount}</span>
                  <span className="stats-lbl">films rated</span>
                </div>
                <div className="stats-kv">
                  <span className={`stats-val ${scoreClass(s.mean)}`}>{fmt(s.mean)}</span>
                  <span className="stats-lbl">mean score</span>
                </div>
                <div className="stats-kv">
                  <span className="stats-val">{s.top3Count}</span>
                  <span className="stats-lbl">top 10 picks</span>
                </div>
              </div>

              {s.favDirector && (
                <div
                  className="stats-fav stats-fav-clickable"
                  title={`View ${s.voter}'s films directed by ${s.favDirector}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedVoter(s.voter);
                    setDyTarget({ type: 'director', value: s.favDirector });
                  }}
                >
                  <span className="stats-fav-lbl">Fav director</span>
                  <span className="stats-fav-val">{s.favDirector}</span>
                </div>
              )}
              {s.favDecade && (
                <div
                  className="stats-fav stats-fav-clickable"
                  title={`View ${s.voter}'s films from the ${s.favDecade}s`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedVoter(s.voter);
                    setDyTarget({ type: 'decade', value: s.favDecade });
                  }}
                >
                  <span className="stats-fav-lbl">Fav decade</span>
                  <span className="stats-fav-val">{s.favDecade}s</span>
                </div>
              )}
              {s.topKeyword && (
                <div
                  className="stats-fav stats-fav-clickable"
                  title={`View ${s.voter}'s films tagged with ${s.topKeyword.name} (average ${fmt(s.topKeyword.mean)} over ${s.topKeyword.count} films)`}
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedVoter(s.voter);
                    setDyTarget({ type: 'keyword', value: s.topKeyword.name });
                  }}
                >
                  <span className="stats-fav-lbl">Fav theme</span>
                  <span className="stats-fav-val">
                    🏷️ {s.topKeyword.name} ({fmt(s.topKeyword.mean, 1)})
                  </span>
                </div>
              )}

              {/* Score distribution */}
              <div className="stats-dist">
                <div className="stats-dist-label">Score distribution</div>
                <div className="stats-dist-bars">
                  {[1,2,3,4,5,6,7,8,9,10].map(n => {
                    const count = s.dist[n] || 0;
                    const maxCount = Math.max(...Object.values(s.dist), 1);
                    return (
                      <div key={n} className="stats-dist-col">
                        <div className="stats-dist-bar-wrap">
                          <div
                            className={`stats-dist-bar ${n >= 8 ? 'score-high' : n >= 5 ? 'score-mid' : 'score-low'}`}
                            style={{ height: `${Math.round((count / maxCount) * 100)}%` }}
                          />
                        </div>
                        <span className="stats-dist-tick">{n}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

            </div>
          ))}
        </div>

      </section>

      {/* ── All Voters' Top 10 ── */}
      <section className="stats-section">
        <h2 className="stats-heading">Everyone's Top 10</h2>
        <div className="top10-grid">
          {stats.map(s => {
            const editable = (isAdmin || s.voter === voter) && s.topPicks.length > 1;
            return (
              <div key={s.voter} className={`top10-card${editable ? ' top10-card-editable' : ''}`}>
                <div className="top10-name">
                  {s.voter}
                  {guestVoters.includes(s.voter) && (
                    <span style={{ fontSize: 11, fontWeight: 500, opacity: 0.65, marginLeft: 6, fontStyle: 'italic' }}>
                      (Guest)
                    </span>
                  )}
                  {editable && <span className="top10-hint">drag to reorder</span>}
                </div>
                {s.topPicks.length === 0 ? (
                  <div className="top10-empty">No picks yet</div>
                ) : editable ? (
                  <DndContext sensors={sensors} collisionDetection={closestCenter}
                    onDragEnd={e => handleTop10DragEnd(s.voter, s.topPicks, e)}>
                    <SortableContext items={s.topPicks.map(m => m.id)} strategy={verticalListSortingStrategy}>
                      {s.topPicks.map(m => (
                        <Top10SortableRow key={m.id} m={m} voter={s.voter} onOpen={setModalId} />
                      ))}
                    </SortableContext>
                  </DndContext>
                ) : (
                  s.topPicks.map(m => (
                    <Top10StaticRow key={m.id} m={m} voter={s.voter} onOpen={setModalId} />
                  ))
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* ── Voter breakdown modal ── */}
      {selectedVoter && (() => {
        const sel = stats.find(s => s.voter === selectedVoter);
        if (!sel) return null;
        const filmRow = m => (
          <div key={m.id} className="vd-film-row" onClick={() => setModalId(m.id)} title={`${m.title}${m.year ? ` (${m.year})` : ''}${m.director ? ` · ${m.director}` : ''}`}>
            <span className="vd-film-title">{m.title}</span>
            <span className="vd-film-meta">{m.year || ''}</span>
            <span className={`vd-film-score ${scoreClass(m.ratings[selectedVoter])}`}>
              {Number.isInteger(m.ratings[selectedVoter]) ? m.ratings[selectedVoter] : m.ratings[selectedVoter].toFixed(1)}
            </span>
          </div>
        );
        return (
          <div className="modal-overlay" onClick={e => e.target === e.currentTarget && (setSelectedVoter(null), setShowAllDirs(false))}>
            <div className="modal vd-modal">
              <div className="modal-header">
                <div className="modal-header-text">
                  <div className="modal-title">{selectedVoter}{guestVoters.includes(selectedVoter) ? ' (Guest)' : ''}</div>
                  <div className="modal-sub">{sel.ratedCount} films rated · {sel.top3Count} in Top 10</div>
                </div>
                {sel.mean != null && (
                  <div className="dy-mean">
                    <div className={`dy-mean-score ${scoreClass(sel.mean)}`}>{fmt(sel.mean)}</div>
                    <div className="dy-mean-label">mean score</div>
                  </div>
                )}
                <button className="modal-close" onClick={() => { setSelectedVoter(null); setShowAllDirs(false); }}>✕</button>
              </div>
              <div className="vd-body">
                <div className="vd-grid">
                  <div className="vd-col">
                    <div className="vd-col-title">
                      <span>🏆 Top rated</span>
                      <span className="vd-col-badge">{sel.topFilms.length}</span>
                    </div>
                    {sel.topFilms.map(filmRow)}
                  </div>
                  <div className="vd-col">
                    <div className="vd-col-title">
                      <span>📉 Lowest rated</span>
                      <span className="vd-col-badge">{sel.bottomFilms.length}</span>
                    </div>
                    {sel.bottomFilms.map(filmRow)}
                  </div>
                  <div className="vd-col">
                    <div className="vd-col-title">
                      <span>🎭 Directors</span>
                      <span className="vd-col-badge">{sel.dirBreakdown.length}</span>
                    </div>
                    {(showAllDirs ? sel.dirBreakdown : sel.dirBreakdown.slice(0, 10)).map(d => (
                      <div key={d.name} className="vd-bd-row vd-clickable" onClick={() => setDyTarget({ type: 'director', value: d.name })} title={`Click to view ${selectedVoter}'s films directed by ${d.name}`}>
                        <span className="vd-bd-name">{d.name}</span>
                        <span className="vd-bd-count">{d.count}</span>
                        <span className={`vd-bd-mean ${scoreClass(d.mean)}`}>{fmt(d.mean, 1)}</span>
                      </div>
                    ))}
                    {sel.dirBreakdown.length > 10 && (
                      <button
                        className="btn btn-ghost btn-xs vd-show-more"
                        onClick={() => setShowAllDirs(v => !v)}
                      >
                        {showAllDirs ? 'Show less' : `+${sel.dirBreakdown.length - 10} more`}
                      </button>
                    )}
                  </div>
                  <div className="vd-col">
                    <div className="vd-col-title">
                      <span>📆 Decades</span>
                      <span className="vd-col-badge">{sel.decBreakdown.length}</span>
                    </div>
                    {sel.decBreakdown.map(d => (
                      <div key={d.dec} className="vd-bd-row vd-clickable" onClick={() => setDyTarget({ type: 'decade', value: d.dec })} title={`Click to view ${selectedVoter}'s films from the ${d.dec}s`}>
                        <span className="vd-bd-name">{d.dec}s</span>
                        <span className="vd-bd-count">{d.count}</span>
                        <span className={`vd-bd-mean ${scoreClass(d.mean)}`}>{fmt(d.mean, 1)}</span>
                      </div>
                    ))}
                  </div>
                  <div className="vd-col">
                    <div className="vd-col-title">
                      <span>🏷️ Fav Themes</span>
                      <span className="vd-col-badge">{sel.favKeywords.length}</span>
                    </div>
                    {sel.favKeywords.length === 0 ? (
                      <div className="vd-empty-hint">Need ≥2 films per theme</div>
                    ) : (
                      sel.favKeywords.map(k => (
                        <div
                          key={k.name}
                          className="vd-bd-row vd-clickable"
                          onClick={() => setDyTarget({ type: 'keyword', value: k.name })}
                          title={`Click to view ${selectedVoter}'s films tagged with "${k.name}"`}
                        >
                          <span className="vd-bd-name">{k.name}</span>
                          <span className="vd-bd-count">{k.count}</span>
                          <span className={`vd-bd-mean ${scoreClass(k.mean)}`}>
                            {fmt(k.mean, 1)} <span className="vd-delta">+{k.delta.toFixed(1)}</span>
                          </span>
                        </div>
                      ))
                    )}
                    {sel.lowKeywords.length > 0 && (
                      <>
                        <div className="vd-col-title" style={{ marginTop: 14 }}>
                          <span>Least Fav Themes</span>
                          <span className="vd-col-badge">{sel.lowKeywords.length}</span>
                        </div>
                        {sel.lowKeywords.map(k => (
                          <div
                            key={k.name}
                            className="vd-bd-row vd-clickable"
                            onClick={() => setDyTarget({ type: 'keyword', value: k.name })}
                            title={`Click to view ${selectedVoter}'s films tagged with "${k.name}"`}
                          >
                            <span className="vd-bd-name">{k.name}</span>
                            <span className="vd-bd-count">{k.count}</span>
                            <span className={`vd-bd-mean ${scoreClass(k.mean)}`}>
                              {fmt(k.mean, 1)} <span className="vd-delta">{k.delta.toFixed(1)}</span>
                            </span>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ── Compact Tabbed Cinema Insights (below Voter Overview) ── */}
      {hasCinemaInsights && (
        <section className="stats-section">
          <div className="insights-header-bar">
            <h2 className="stats-heading" style={{ margin: 0 }}>Cinema Insights</h2>
            <div className="insights-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={insightsTab === 'world'}
                className={`insights-tab-btn${insightsTab === 'world' ? ' active' : ''}`}
                onClick={() => setInsightsTab('world')}
              >
                🌍 World Cinema
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={insightsTab === 'critics'}
                className={`insights-tab-btn${insightsTab === 'critics' ? ' active' : ''}`}
                onClick={() => setInsightsTab('critics')}
              >
                🎭 vs. Critics
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={insightsTab === 'studios'}
                className={`insights-tab-btn${insightsTab === 'studios' ? ' active' : ''}`}
                onClick={() => setInsightsTab('studios')}
              >
                💰 Studios & Box Office
              </button>
              {(topHiddenGems?.length > 0 || memberObscurity.length > 0) && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={insightsTab === 'gems'}
                  className={`insights-tab-btn${insightsTab === 'gems' ? ' active' : ''}`}
                  onClick={() => setInsightsTab('gems')}
                >
                  💎 Hidden Gems
                </button>
              )}
            </div>
          </div>

          {insightsTab === 'world' && (
            <div className="insights-card">
              <div className="insights-card-head">
                <span className="insights-card-title">
                  {countrySort === 'watched' ? 'Most Watched Countries' : 'Highest-Rated Countries (≥2 films)'}
                </span>
                <div className="insights-subtoggle">
                  <button
                    type="button"
                    className={`insights-sub-btn${countrySort === 'watched' ? ' active' : ''}`}
                    onClick={() => setCountrySort('watched')}
                  >
                    Most Watched
                  </button>
                  <button
                    type="button"
                    className={`insights-sub-btn${countrySort === 'rated' ? ' active' : ''}`}
                    onClick={() => setCountrySort('rated')}
                  >
                    Highest Rated
                  </button>
                </div>
              </div>
              <div className="insights-list">
                {(countrySort === 'watched' ? topCountriesWatched : topCountriesRated).map(c => (
                  <button
                    key={c.code}
                    type="button"
                    className="insights-row"
                    onClick={() => setDyTarget({ type: 'country', value: c.code })}
                    title={`View scored films from ${countryName(c.code)}`}
                  >
                    <span className="insights-row-name">{countryFlag(c.code)} {countryName(c.code)}</span>
                    <span className="insights-row-right">
                      <span className="insights-row-count">{c.count} films</span>
                      <strong className={scoreClass(c.mean)}>{fmt(c.mean)}</strong>
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {insightsTab === 'critics' && (
            <div className="insights-tab-stack">
              {criticsSummary && (
                <div className="critics-compare-bar" style={{ marginBottom: 0 }}>
                  <div className="critics-compare-cell">
                    <span className="critics-compare-lbl">Club Avg</span>
                    <strong className={scoreClass(criticsSummary.clubMean)}>{fmt(criticsSummary.clubMean)}</strong>
                  </div>
                  {criticsSummary.lbMean != null && (
                    <div className="critics-compare-cell">
                      <span className="critics-compare-lbl">Letterboxd (×2)</span>
                      <strong>{fmt(criticsSummary.lbMean)}</strong>
                      <span className="critics-compare-sub">{criticsSummary.lbCount} films</span>
                    </div>
                  )}
                  {criticsSummary.rtMean != null && (
                    <div className="critics-compare-cell">
                      <span className="critics-compare-lbl">🍅 RT Critics</span>
                      <strong>{fmt(criticsSummary.rtMean)}</strong>
                      <span className="critics-compare-sub">{criticsSummary.rtCount} films</span>
                    </div>
                  )}
                  {criticsSummary.mcMean != null && (
                    <div className="critics-compare-cell">
                      <span className="critics-compare-lbl">Ⓜ️ Metacritic</span>
                      <strong>{fmt(criticsSummary.mcMean)}</strong>
                      <span className="critics-compare-sub">{criticsSummary.mcCount} films</span>
                    </div>
                  )}
                </div>
              )}
              {(clubLovedCriticsHated || criticsLovedClubHated) && (
                <div className="insights-two-col">
                  {clubLovedCriticsHated && (
                    <div className="global-highlight" onClick={() => setModalId(clubLovedCriticsHated.id)}>
                      <div className="global-hl-label">🔥 Club Loved, Critics Hated</div>
                      <div className="global-hl-title">{clubLovedCriticsHated.title}</div>
                      <div className="global-hl-meta">
                        Club {fmt(clubLovedCriticsHated.fairScore)} vs {clubLovedCriticsHated.criticSource} {clubLovedCriticsHated.criticRaw}
                      </div>
                      <div className="global-hl-score score-high">+{clubLovedCriticsHated.criticDelta.toFixed(1)}</div>
                    </div>
                  )}
                  {criticsLovedClubHated && (
                    <div className="global-highlight" onClick={() => setModalId(criticsLovedClubHated.id)}>
                      <div className="global-hl-label">🧐 Critics Loved, Club Hated</div>
                      <div className="global-hl-title">{criticsLovedClubHated.title}</div>
                      <div className="global-hl-meta">
                        Club {fmt(criticsLovedClubHated.fairScore)} vs {criticsLovedClubHated.criticSource} {criticsLovedClubHated.criticRaw}
                      </div>
                      <div className="global-hl-score score-low">{criticsLovedClubHated.criticDelta.toFixed(1)}</div>
                    </div>
                  )}
                </div>
              )}
              {memberAlignment.length > 0 && (
                <div className="insights-card">
                  <div className="insights-card-title">⚖️ Critics vs. Audience Alignment</div>
                  <div className="insights-list">
                    {memberAlignment.map(s => (
                      <div key={s.voter} className="insights-row insights-row-static">
                        <span className="insights-row-name">{s.voter}</span>
                        <span className="insights-row-right">
                          <span className="insights-row-count">
                            Critics ±{s.criticGap.toFixed(2)} · Audience ±{s.audienceGap.toFixed(2)}
                          </span>
                          <span className={`align-pill ${s.alignmentLabel === 'Critics Ally' ? 'align-critics' : s.alignmentLabel === 'Audience Ally' ? 'align-audience' : 'align-balanced'}`}>
                            {s.alignmentLabel === 'Critics Ally' ? '🎭 Critics' : s.alignmentLabel === 'Audience Ally' ? '🍿 Audience' : '⚖️ Balanced'}
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {insightsTab === 'studios' && (
            <div className="insights-tab-stack">
              {(boxOfficeKing || indieDarling) && (
                <div className="insights-two-col">
                  {boxOfficeKing && (
                    <div className="global-highlight" onClick={() => setModalId(boxOfficeKing.id)}>
                      <div className="global-hl-label">💰 Box Office King</div>
                      <div className="global-hl-title">{boxOfficeKing.title}</div>
                      <div className="global-hl-meta">{boxOfficeKing.director} · {boxOfficeKing.year}</div>
                      <div className="global-hl-score score-mid">{formatMoney(boxOfficeKing.revenue)}</div>
                    </div>
                  )}
                  {indieDarling && (
                    <div className="global-highlight" onClick={() => setModalId(indieDarling.id)}>
                      <div className="global-hl-label">🎞️ Indie Darling (Lowest Budget)</div>
                      <div className="global-hl-title">{indieDarling.title}</div>
                      <div className="global-hl-meta">{indieDarling.director} · {indieDarling.year}</div>
                      <div className="global-hl-score score-high">{formatMoney(indieDarling.budget)}</div>
                    </div>
                  )}
                </div>
              )}
              {topStudios?.length > 0 && (
                <div className="insights-card">
                  <div className="insights-card-title">🏢 Top Studios (≥2 films)</div>
                  <div className="insights-list">
                    {topStudios.map(s => (
                      <button
                        key={s.name}
                        type="button"
                        className="insights-row"
                        onClick={() => setDyTarget({ type: 'studio', value: s.name })}
                        title={`View scored films from ${s.name}`}
                      >
                        <span className="insights-row-name">{s.name}</span>
                        <span className="insights-row-right">
                          <span className="insights-row-count">{s.count} films</span>
                          <strong className={scoreClass(s.mean)}>{fmt(s.mean)}</strong>
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {insightsTab === 'gems' && (
            <div className="insights-tab-stack">
              {topHiddenGems?.length > 0 && (
                <div className="insights-card">
                  <div className="insights-card-title">💎 Club's Top Hidden Gems (&lt;50K LB votes)</div>
                  <div className="insights-list">
                    {topHiddenGems.map(m => {
                      const pop = getMoviePopularity(m);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          className="insights-row"
                          onClick={() => setModalId(m.id)}
                          title={`${m.title} (${m.year || ''})`}
                        >
                          <span className="insights-row-name">
                            {m.title} {m.year ? <span className="insights-row-count">({m.year})</span> : null}
                          </span>
                          <span className="insights-row-right">
                            {pop && <span className="insights-row-count">{formatVotes(pop.count)} {pop.source} votes</span>}
                            <strong className={scoreClass(m.fairBoosted)}>{fmt(m.fairBoosted)}</strong>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {memberObscurity.length > 0 && (
                <div className="insights-card">
                  <div className="insights-card-title">🧭 Member Obscurity Index (Deepest Cuts First)</div>
                  <div className="insights-list">
                    {memberObscurity.map((s, idx) => (
                      <div key={s.voter} className="insights-row insights-row-static">
                        <span className="insights-row-name">
                          {idx === 0 ? '💎 ' : ''}{s.voter}
                        </span>
                        <span className="insights-row-right">
                          <span className="insights-row-count">
                            {s.hiddenGemCount} gems ≥7.5 · median {formatVotes(s.medianVotes)} votes
                          </span>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {dyTarget && (
        <DirectorYearModal
          type={dyTarget.type}
          value={dyTarget.value}
          voter={selectedVoter}
          onClose={() => setDyTarget(null)}
        />
      )}

      {filmList && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setFilmList(null)}>
          <div className="modal dy-modal">
            <div className="modal-header">
              <div className="modal-header-text">
                <div className="modal-title">{filmList.label}</div>
                <div className="modal-sub">{filmList.films.length} film{filmList.films.length !== 1 ? 's' : ''} · Fair score</div>
              </div>
              <button className="modal-close" onClick={() => setFilmList(null)}>✕</button>
            </div>
            <div className="dy-body">
              <div className="films-list">
                {filmList.films.map(f => (
                  <MovieCard
                    key={f.id}
                    movie={{
                      ...f,
                      rank_global: rankMap.fair[f.id]   ?? null,
                      mn_rank:     rankMap.mnFair[f.id] ?? null,
                    }}
                    listView
                    scoreMode="fair"
                    onClick={() => { setFilmList(null); setModalId(f.id); }}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {modalId && (
        <MovieModal
          movieId={modalId}
          onClose={() => setModalId(null)}
          onSaved={handleSaved}
          onDeleted={id => setMovies(ms => ms.filter(m => m.id !== id))}
          onMovieUpdated={handleMovieUpdated}
          rankData={{
            fair:    rankMap.fair[modalId]    ?? null,
            group:   rankMap.group[modalId]   ?? null,
            mnFair:  rankMap.mnFair[modalId]  ?? null,
            mnGroup: rankMap.mnGroup[modalId] ?? null,
          }}
        />
      )}
    </div>
  );
}
