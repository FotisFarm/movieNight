const express = require('express');
const db = require('../db');
const { rankBonus } = require('../scoring');
const { lookupImdb, searchImdb, getImdbById, extractImdbId } = require('../omdb');
const { findByImdbId, lookupPosterPath, lookupBackdropPath, lookupMediaPaths, getMovieDetails, lookupMovieRuntime, getMovieTrailer, getMovieWatchProviders, getMovieKeywords } = require('../tmdb');
const { fetchLetterboxdRating, fetchLetterboxdRatingDetailed, persistMdbListMetadata, DECOY_RATING } = require('../letterboxd');
const { fetchWikidataFilmDossier, fetchWikidataDirectorProfile } = require('../wikidata');
const ah = require('../asyncHandler');
const { enrichMovie, enrichMoviesBatch } = require('../enrich');

const router = express.Router();

const { VOTERS, GROUP_SIZE, SANDBOX_MODE } = require('../config');

function isUserAdmin(req) {
  if (req.session?.isAdmin) return true;
  if (req.session?.voter === 'mnAdmin' || req.session?.username === 'mnAdmin') return true;
  if (req.group?.members?.some(m => (m.id === req.session?.userId || m.displayName === req.session?.voter || m.username === req.session?.voter) && m.role === 'admin')) return true;
  return false;
}

// GET /api/movies
router.get('/', ah(async (req, res) => {
  const { search, director, year, yearMin, yearMax, voter, voters, mn, watchlist, rated, minVoters, maxVoters, stream, provider, runtimeMin, runtimeMax, minLb, maxLb, keyword, country, studio, awards, hiddenGems } = req.query;

  let query = 'SELECT * FROM movies WHERE 1=1';
  const params = [];


  if (search && String(search).trim()) {
    const s = `%${String(search).trim()}%`;
    query += ' AND (movies.title LIKE ? OR movies.director LIKE ? OR movies.keywords LIKE ?)';
    params.push(s, s, s);
  }
  if (director) { query += ' AND director = ?'; params.push(director); }
  if (year)     { query += ' AND year = ?';     params.push(year); }
  if (yearMin)  { query += ' AND CAST(year AS INTEGER) >= ?'; params.push(parseInt(yearMin)); }
  if (yearMax)  { query += ' AND CAST(year AS INTEGER) <= ?'; params.push(parseInt(yearMax)); }
  if (runtimeMin) { query += ' AND movies.runtime >= ?'; params.push(parseInt(runtimeMin, 10)); }
  if (runtimeMax) { query += ' AND movies.runtime <= ?'; params.push(parseInt(runtimeMax, 10)); }
  if (minLb)      { query += ' AND movies.letterboxd_rating >= ?'; params.push(parseFloat(minLb)); }
  if (maxLb)      { query += ' AND movies.letterboxd_rating <= ?'; params.push(parseFloat(maxLb)); }
  if (keyword) {
    const kw = keyword.trim().toLowerCase();
    query += ' AND (EXISTS (SELECT 1 FROM movie_keywords mk WHERE mk.movie_id = movies.id AND mk.keyword = ?) OR movies.keywords LIKE ?)';
    params.push(kw, `%"${kw}"%`);
  }
  if (country) {
    query += ' AND UPPER(movies.country) = UPPER(?)';
    params.push(String(country).trim());
  }
  if (studio) {
    query += ' AND movies.studios LIKE ?';
    params.push(`%"${String(studio).trim()}"%`);
  }
  if (awards === '1') {
    query += " AND (movies.awards IS NOT NULL AND movies.awards != '')";
  }
  if (hiddenGems === '1') {
    query += ' AND ((movies.letterboxd_votes IS NOT NULL AND movies.letterboxd_votes > 0 AND movies.letterboxd_votes < 50000) OR (movies.letterboxd_votes IS NULL AND movies.imdb_votes IS NOT NULL AND movies.imdb_votes > 0 AND movies.imdb_votes < 30000))';
  }

  const groupId = req.group?.id || 1;
  if (mn === '1') {
    query += ' AND EXISTS (SELECT 1 FROM group_movie_status gms WHERE gms.group_id = ? AND gms.movie_id = movies.id AND gms.mn = 1)';
    params.push(groupId);
  }
  if (watchlist === '1') {
    query += ' AND EXISTS (SELECT 1 FROM group_movie_status gms WHERE gms.group_id = ? AND gms.movie_id = movies.id AND gms.watchlist = 1)';
    params.push(groupId);
  }
  if (stream === '1') {
    query += " AND (movies.stream_gr IS NOT NULL AND movies.stream_gr != '')";
  }
  if (provider) {
    query += ' AND movies.stream_gr LIKE ?';
    params.push(`%${provider}%`);
  }

  const activeGroupVoters = req.group?.includeGuests
    ? [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])]
    : (req.group?.voters || VOTERS);
  const activeVPh = activeGroupVoters.map(() => '?').join(',');

  const voterList = (voters ? voters.split(',') : voter ? [voter] : []).map(v => v.trim()).filter(Boolean);
  if (voterList.length) {
    const exists = rated === 'unvoted'
      ? 'AND NOT EXISTS (SELECT 1 FROM ratings WHERE movie_id = movies.id AND voter = ?)'
      : 'AND EXISTS (SELECT 1 FROM ratings WHERE movie_id = movies.id AND voter = ?)';
    for (const v of voterList) {
      query += ` ${exists}`;
      params.push(v);
    }
  } else if (rated === 'voted' || rated === '1') {
    query += ` AND EXISTS (SELECT 1 FROM ratings WHERE movie_id = movies.id AND voter IN (${activeVPh}))`;
    params.push(...activeGroupVoters);
  } else if (rated === 'unvoted') {
    query += ` AND NOT EXISTS (SELECT 1 FROM ratings WHERE movie_id = movies.id AND voter IN (${activeVPh}))`;
    params.push(...activeGroupVoters);
  }

  if (minVoters) {
    query += ` AND (SELECT COUNT(*) FROM ratings WHERE movie_id = movies.id AND voter IN (${activeVPh})) >= ?`;
    params.push(...activeGroupVoters, parseInt(minVoters));
  }
  if (maxVoters !== undefined && maxVoters !== '') {
    query += ` AND (SELECT COUNT(*) FROM ratings WHERE movie_id = movies.id AND voter IN (${activeVPh})) <= ?`;
    params.push(...activeGroupVoters, parseInt(maxVoters));
  }

  query += ' ORDER BY title COLLATE NOCASE ASC';

  const movies = await db.all(query, ...params);
  res.json(await enrichMoviesBatch(movies, { group: req.group }));
}));

// GET /api/movies/:id/history  — every voter's score and Top 10 trail for one
// film. Deliberately NOT part of enrichMovie: that runs over all ~850 films on
// the Films, Stats and Picks pages, and rating_history is the one table here
// that grows without bound. Fetched per film, on demand, and cached client-side.
router.get('/:id/history', ah(async (req, res) => {
  const rows = await db.all(`
    SELECT voter, kind, score, rank, changed_by, source, changed_at
    FROM rating_history
    WHERE movie_id = ?
    ORDER BY changed_at, id
  `, req.params.id);

  // Grouped by voter so the client can draw one series per pill without regrouping.
  const byVoter = {};
  for (const row of rows) {
    (byVoter[row.voter] ||= []).push({
      kind: row.kind,
      score: row.score,
      rank: row.rank,
      changedBy: row.changed_by,
      source: row.source,
      changedAt: row.changed_at,
    });
  }
  res.json(byVoter);
}));

// Trailer in-memory cache (24 hours TTL)
const trailerCache = new Map();
const TRAILER_CACHE_TTL = 24 * 60 * 60 * 1000;

// GET /api/movies/:id/trailer
router.get('/:id/trailer', ah(async (req, res) => {
  const movieId = parseInt(req.params.id, 10);
  if (!movieId) return res.status(400).json({ error: 'Invalid movie ID' });

  const cached = trailerCache.get(movieId);
  if (cached && (Date.now() - cached.cachedAt < TRAILER_CACHE_TTL)) {
    return res.json({ trailer: cached.trailer });
  }

  const movie = await db.get('SELECT id, title, year, imdb_id FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Movie not found' });

  const trailer = await getMovieTrailer(movie.imdb_id, movie.title, movie.year);
  trailerCache.set(movieId, { trailer, cachedAt: Date.now() });

  res.json({ trailer });
}));

// Helper: enrich Wikidata series/follows/followedBy entries with local catalog movie IDs
async function enrichWikidataSeriesLinks(dossier, currentMovieId) {
  if (!dossier) return dossier;
  const imdbSet = new Set();
  if (dossier.follows?.imdb_id) imdbSet.add(dossier.follows.imdb_id);
  if (dossier.followedBy?.imdb_id) imdbSet.add(dossier.followedBy.imdb_id);
  for (const sm of (dossier.seriesMembers || [])) {
    if (sm.imdb_id) imdbSet.add(sm.imdb_id);
  }

  let byImdb = new Map();
  if (imdbSet.size > 0) {
    const ids = [...imdbSet];
    const ph = ids.map(() => '?').join(',');
    const rows = await db.all(`SELECT id, title, year, imdb_id FROM movies WHERE imdb_id IN (${ph})`, ...ids);
    for (const r of rows) {
      if (r.imdb_id) byImdb.set(String(r.imdb_id).trim(), r);
    }
  }

  const attachLocal = (item) => {
    if (!item) return null;
    const local = item.imdb_id ? byImdb.get(String(item.imdb_id).trim()) : null;
    const title = item.title || local?.title || null;
    if (!title) return null;
    return {
      ...item,
      title,
      year: item.year || local?.year || null,
      localMovieId: local ? local.id : null,
      isCurrent: local ? local.id === currentMovieId : false,
    };
  };

  return {
    ...dossier,
    follows: attachLocal(dossier.follows),
    followedBy: attachLocal(dossier.followedBy),
    seriesMembers: (dossier.seriesMembers || []).map(attachLocal).filter(Boolean),
  };
}

// GET /api/movies/:id/wikidata — unified Wikidata dossier (awards, credits, movement, basedOn, series)
router.get('/:id/wikidata', ah(async (req, res) => {
  const movieId = parseInt(req.params.id, 10);
  if (!movieId) return res.status(400).json({ error: 'Invalid movie ID' });

  const movie = await db.get('SELECT id, imdb_id FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Movie not found' });
  if (!movie.imdb_id) {
    return res.json({
      wins: [], nominations: [], cinematographers: [], composers: [], movements: [],
      basedOn: [], series: null, follows: null, followedBy: null, seriesMembers: [], source: 'wikidata',
    });
  }

  const raw = await fetchWikidataFilmDossier(movie.imdb_id);
  const enriched = await enrichWikidataSeriesLinks(raw, movieId);
  res.json({ ...enriched, source: 'wikidata' });
}));

// GET /api/movies/:id/awards — backwards-compatible subset of Wikidata dossier
router.get('/:id/awards', ah(async (req, res) => {
  const movieId = parseInt(req.params.id, 10);
  if (!movieId) return res.status(400).json({ error: 'Invalid movie ID' });

  const movie = await db.get('SELECT id, imdb_id FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Movie not found' });
  if (!movie.imdb_id) return res.json({ wins: [], nominations: [], source: 'wikidata' });

  const raw = await fetchWikidataFilmDossier(movie.imdb_id);
  res.json({ wins: raw.wins || [], nominations: raw.nominations || [], source: 'wikidata' });
}));

// Watch providers in-memory cache (24 hours TTL, 5 mins if LB rating was null)
const watchProvidersCache = new Map();
const WATCH_PROVIDERS_CACHE_TTL = 24 * 60 * 60 * 1000;
const WATCH_PROVIDERS_MISSING_LB_TTL = 5 * 60 * 1000;

// GET /api/movies/:id/watch-providers
router.get('/:id/watch-providers', ah(async (req, res) => {
  const movieId = parseInt(req.params.id, 10);
  if (!movieId) return res.status(400).json({ error: 'Invalid movie ID' });

  const cached = watchProvidersCache.get(movieId);
  const ttl = (cached && cached.letterboxdRating != null) ? WATCH_PROVIDERS_CACHE_TTL : WATCH_PROVIDERS_MISSING_LB_TTL;
  if (cached && (Date.now() - cached.cachedAt < ttl)) {
    return res.json({ providers: cached.providers, backdropPath: cached.backdropPath, letterboxdRating: cached.letterboxdRating, streamGr: cached.streamGr });
  }

  const movie = await db.get('SELECT id, title, year, imdb_id, backdrop_path, stream_gr, letterboxd_rating FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Movie not found' });

  const result = await getMovieWatchProviders(movie.imdb_id, movie.title, movie.year, 'GR');
  const liveLbRating = null;
  const providers = result ? { ...result } : null;
  const backdropPath = result?.backdropPath ?? movie.backdrop_path ?? null;
  const letterboxdRating = liveLbRating ?? movie.letterboxd_rating ?? null;

  let streamGr = movie.stream_gr;
  // Update in background without awaiting so client response is instant
  if (providers?.flatrate && Array.isArray(providers.flatrate)) {
    const streamNames = providers.flatrate.map(p => p.name).join('|');
    if (streamNames !== movie.stream_gr) {
      streamGr = streamNames;
      db.run('UPDATE movies SET stream_gr = ? WHERE id = ?', streamNames, movieId).catch(() => {});
    }
  }
  if (backdropPath && !movie.backdrop_path) {
    db.run('UPDATE movies SET backdrop_path = ? WHERE id = ?', backdropPath, movieId).catch(() => {});
  }
  if (liveLbRating != null && liveLbRating !== movie.letterboxd_rating) {
    db.run("UPDATE movies SET letterboxd_rating = ?, letterboxd_updated_at = datetime('now') WHERE id = ?", liveLbRating, movieId).catch(() => {});
  }

  watchProvidersCache.set(movieId, { providers, backdropPath, letterboxdRating, streamGr, cachedAt: Date.now() });

  res.json({ providers, backdropPath, letterboxdRating, streamGr });
}));

// POST /api/movies/:id/sync-letterboxd — force-refresh a single movie's Letterboxd rating
router.post('/:id/sync-letterboxd', ah(async (req, res) => {
  const movieId = parseInt(req.params.id, 10);
  if (!movieId) return res.status(400).json({ error: 'Invalid movie ID' });

  const movie = await db.get('SELECT id, title, imdb_id, letterboxd_rating FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Movie not found' });

  const previousRating = movie.letterboxd_rating != null ? Number(movie.letterboxd_rating) : null;
  if (!movie.imdb_id || !String(movie.imdb_id).trim()) {
    return res.json({
      ok: false,
      status: 'no_imdb_id',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'No IMDb ID linked — add an IMDb link first.',
    });
  }

  const result = await fetchLetterboxdRatingDetailed(movie.imdb_id);

  if (result.status === 'rate_limited') {
    return res.json({
      ok: false,
      status: 'rate_limited',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'MDBList daily API quota reached — resets at 02:00 EET.',
    });
  }

  if (result.status === 'auth_error') {
    return res.json({
      ok: false,
      status: 'auth_error',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'MDBList API key rejected — check server configuration.',
    });
  }

  if (result.status === 'decoy' || result.rating === DECOY_RATING) {
    return res.json({
      ok: false,
      status: 'decoy',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: `Blocked by Letterboxd (${DECOY_RATING} decoy detected) — existing score kept.`,
    });
  }

  if (result.status === 'blocked') {
    return res.json({
      ok: false,
      status: 'blocked',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'Letterboxd blocked the request — try again in a moment.',
    });
  }

  if (result.status === 'not_found') {
    return res.json({
      ok: false,
      status: 'not_found',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'No Letterboxd rating found for this IMDb ID yet.',
    });
  }

  if (result.status === 'partial' && result.metadata) {
    await persistMdbListMetadata(db, movieId, result.metadata, { stampTimestamp: true });
    return res.json({
      ok: true,
      status: 'updated',
      source: result.source || 'mdblist',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      metadata: result.metadata,
      updated: true,
      message: 'Synced critics & film metadata (Letterboxd score not yet indexed).',
    });
  }

  if (result.status !== 'ok' || result.rating == null) {
    return res.json({
      ok: false,
      status: 'error',
      letterboxd_rating: previousRating,
      previous_rating: previousRating,
      updated: false,
      message: 'Could not reach rating service right now — try again shortly.',
    });
  }

  const newRating = result.rating;
  const updated = previousRating !== newRating;

  if (result.metadata) {
    await persistMdbListMetadata(db, movieId, result.metadata, { stampTimestamp: true });
  } else {
    await db.run(
      "UPDATE movies SET letterboxd_rating = ?, letterboxd_updated_at = datetime('now') WHERE id = ?",
      newRating,
      movieId
    );
  }

  const cached = watchProvidersCache.get(movieId);
  if (cached) {
    watchProvidersCache.set(movieId, { ...cached, letterboxdRating: newRating, cachedAt: Date.now() });
  }

  const metaBits = [];
  if (result.metadata?.rt_critics != null) metaBits.push(`RT ${result.metadata.rt_critics}%`);
  if (result.metadata?.metacritic != null) metaBits.push(`MC ${result.metadata.metacritic}`);
  const metaSuffix = metaBits.length ? ` · ${metaBits.join(' · ')}` : '';

  const message = updated
    ? (previousRating != null
        ? `Updated: ${previousRating.toFixed(2)} → ${newRating.toFixed(2)} ★${metaSuffix}`
        : `Synced: ${newRating.toFixed(2)} ★${metaSuffix}`)
    : `Up to date (${newRating.toFixed(2)} ★)${metaSuffix}`;

  res.json({
    ok: true,
    status: updated ? 'updated' : 'unchanged',
    source: result.source || 'mdblist',
    letterboxd_rating: newRating,
    previous_rating: previousRating,
    metadata: result.metadata || null,
    updated,
    message,
  });
}));

// POST /api/movies/:id/watchlist-vote  — must be before /:id
router.post('/:id/watchlist-vote', ah(async (req, res) => {
  const id = Number(req.params.id);
  const sessionVoter = req.session.voter;
  const isAdmin = isUserAdmin(req);
  const voter = (isAdmin && req.body.targetVoter) ? req.body.targetVoter : sessionVoter;
  const groupId = req.group?.id || 1;

  let user = await db.get('SELECT id FROM users WHERE display_name = ? OR username = ?', voter, voter);
  const userId = user ? user.id : req.session.userId;

  if (!userId) return res.status(400).json({ error: 'User not found' });

  const exists = await db.get(
    'SELECT 1 FROM group_watchlist_votes WHERE group_id = ? AND movie_id = ? AND user_id = ?',
    groupId, id, userId
  );

  if (exists) {
    await db.run(
      'DELETE FROM group_watchlist_votes WHERE group_id = ? AND movie_id = ? AND user_id = ?',
      groupId, id, userId
    );
    if (groupId === 1) {
      await db.run('DELETE FROM watchlist_votes WHERE movie_id = ? AND voter = ?', id, voter);
    }
  } else {
    if (!isAdmin) {
      const { c: count } = await db.get(
        'SELECT COUNT(*) as c FROM group_watchlist_votes WHERE group_id = ? AND user_id = ?',
        groupId, userId
      );
      if (count >= 3) return res.status(400).json({ error: 'vote_limit' });
    }
    await db.run(
      'INSERT INTO group_watchlist_votes (group_id, movie_id, user_id) VALUES (?, ?, ?)',
      groupId, id, userId
    );
    if (groupId === 1) {
      await db.run('INSERT OR IGNORE INTO watchlist_votes (movie_id, voter) VALUES (?, ?)', id, voter);
    }
  }
  res.json({ ok: true });
}));

// GET /api/movies/directors  — must be before /:id
router.get('/directors', ah(async (_req, res) => {
  const rows = await db.all("SELECT DISTINCT director FROM movies WHERE director != '' ORDER BY director COLLATE NOCASE");
  res.json(rows.map(r => r.director));
}));

// GET /api/movies/director-profile?name=... — Wikidata bio + notable unseen films
router.get('/director-profile', ah(async (req, res) => {
  const name = String(req.query.name || '').trim();
  if (!name) return res.status(400).json({ error: 'name is required' });

  const sample = await db.get(
    "SELECT id, imdb_id FROM movies WHERE director = ? AND imdb_id IS NOT NULL AND imdb_id != '' LIMIT 1",
    name
  );
  if (!sample?.imdb_id) {
    return res.json({ found: false, name, countries: [], born: null, died: null, movements: [], awards: [], totalFilms: 0, inCatalogCount: 0, missingFilms: [] });
  }

  const profile = await fetchWikidataDirectorProfile(sample.imdb_id, name);
  if (!profile) {
    return res.json({ found: false, name, countries: [], born: null, died: null, movements: [], awards: [], totalFilms: 0, inCatalogCount: 0, missingFilms: [] });
  }

  const localRows = await db.all('SELECT id, title, year, imdb_id FROM movies WHERE imdb_id IS NOT NULL OR director = ?', name);
  const localImdbs = new Set(localRows.map(r => String(r.imdb_id || '').trim()).filter(Boolean));
  const localTitleKeys = new Set(localRows.map(r => `${String(r.title || '').trim().toLowerCase()}:${String(r.year || '').trim()}`));

  let inCatalogCount = 0;
  const missingFilms = [];
  for (const f of (profile.films || [])) {
    const tKey = `${String(f.title || '').trim().toLowerCase()}:${String(f.year || '').trim()}`;
    if (localImdbs.has(f.imdb_id) || localTitleKeys.has(tKey)) {
      inCatalogCount++;
    } else {
      missingFilms.push(f);
    }
  }

  res.json({
    found: true,
    name: profile.name || name,
    countries: profile.countries || [],
    born: profile.born || null,
    died: profile.died || null,
    movements: profile.movements || [],
    awards: profile.awards || [],
    totalFilms: (profile.films || []).length,
    inCatalogCount,
    missingFilms: missingFilms.slice(0, 40),
  });
}));

// GET /api/movies/countries — distinct populated ISO country codes with film counts
router.get('/countries', ah(async (_req, res) => {
  const rows = await db.all(`
    SELECT UPPER(country) AS country, COUNT(*) AS count
    FROM movies
    WHERE country IS NOT NULL AND country != ''
    GROUP BY UPPER(country)
    ORDER BY count DESC, country ASC
  `);
  res.json(rows);
}));

// GET /api/movies/studios — distinct production companies with film counts (min 2 films)
router.get('/studios', ah(async (_req, res) => {
  const all = await db.all("SELECT studios FROM movies WHERE studios IS NOT NULL AND studios != ''");
  const counts = {};
  for (const row of all) {
    try {
      const list = typeof row.studios === 'string' ? JSON.parse(row.studios) : row.studios;
      if (Array.isArray(list)) {
        for (const s of list) {
          const name = String(s || '').trim();
          if (name) counts[name] = (counts[name] || 0) + 1;
        }
      }
    } catch (_) {}
  }
  const rows = Object.entries(counts)
    .filter(([, count]) => count >= 2)
    .map(([studio, count]) => ({ studio, count }))
    .sort((a, b) => b.count - a.count || a.studio.localeCompare(b.studio))
    .slice(0, 150);
  res.json(rows);
}));

let cachedKeywords = null;
let cachedKeywordsTime = 0;
const KEYWORDS_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

function invalidateKeywordsCache() {
  cachedKeywords = null;
  cachedKeywordsTime = 0;
}

// GET /api/movies/keywords  — distinct keywords with film counts. Must be before /:id
router.get('/keywords', ah(async (req, res) => {
  const minCount = req.query.all === '1' ? 1 : 2;
  const now = Date.now();
  if (cachedKeywords && (now - cachedKeywordsTime < KEYWORDS_CACHE_TTL) && minCount === 2) {
    return res.json(cachedKeywords);
  }

  let rows = await db.all(`
    SELECT keyword, COUNT(*) AS count
    FROM movie_keywords
    WHERE keyword != ''
    GROUP BY keyword
    HAVING count >= ?
    ORDER BY count DESC, keyword COLLATE NOCASE ASC
    LIMIT 400
  `, minCount);

  if (!rows || rows.length === 0) {
    const all = await db.all("SELECT keywords FROM movies WHERE keywords IS NOT NULL AND keywords != ''");
    const counts = {};
    for (const row of all) {
      try {
        const kws = typeof row.keywords === 'string' ? JSON.parse(row.keywords) : row.keywords;
        if (Array.isArray(kws)) {
          for (const kw of kws) {
            const k = String(kw).trim().toLowerCase();
            if (k) counts[k] = (counts[k] || 0) + 1;
          }
        }
      } catch (_) {}
    }
    rows = Object.entries(counts)
      .filter(([, count]) => count >= minCount)
      .map(([keyword, count]) => ({ keyword, count }))
      .sort((a, b) => b.count - a.count || a.keyword.localeCompare(b.keyword))
      .slice(0, 400);
  }

  if (minCount === 2) {
    cachedKeywords = rows;
    cachedKeywordsTime = now;
  }
  res.json(rows);
}));

// GET /api/movies/top10-counts  — { voter: number of top picks }. Must be before /:id.
router.get('/top10-counts', ah(async (req, res) => {
  const rows = await db.all('SELECT voter, COUNT(*) AS n FROM top3 GROUP BY voter');
  const counts = {};
  const voterList = [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])];
  for (const v of voterList) counts[v] = 0;
  for (const r of rows) {
    if (voterList.includes(r.voter)) counts[r.voter] = r.n;
  }
  res.json(counts);
}));

// GET /api/movies/top10/:voter  — voter's current Top 10 in rank order. Must be before /:id.
router.get('/top10/:voter', ah(async (req, res) => {
  const { voter } = req.params;
  const user = await db.get('SELECT id FROM users WHERE display_name = ? OR username = ?', voter, voter);
  const activeVoters = [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])];
  if (!activeVoters.includes(voter) && !user) return res.status(404).json({ error: 'Voter not found' });
  const rows = await db.all(`
    SELECT m.id, m.title, m.year, m.director, m.poster_path, t.rank
    FROM top3 t
    JOIN movies m ON m.id = t.movie_id
    WHERE t.voter = ?
    ORDER BY t.rank ASC
  `, voter);
  res.json(rows);
}));

// PUT /api/movies/top10  — rewrite the session voter's own top picks (ranks 1..N) in order.
// Must be before /:id. Permission is implicit: it only ever touches req.session.voter's rows.
router.put('/top10', ah(async (req, res) => {
  const sessionVoter = req.session.voter;
  const isAdmin = isUserAdmin(req);
  // Admins may target any voter; everyone else can only rewrite their own.
  if (!isAdmin && req.body.voter && req.body.voter !== sessionVoter) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  const voter = isAdmin && req.body.voter ? req.body.voter : sessionVoter;
  const order = Array.isArray(req.body.order) ? req.body.order : null;
  const allVoterRows = await db.all('SELECT display_name FROM users');
  const allKnownVoters = new Set([...VOTERS, ...allVoterRows.map(u => u.display_name)]);
  if (!order || !allKnownVoters.has(voter)) return res.status(400).json({ error: 'Bad request' });
  const ids = order.map(Number).filter(Boolean).slice(0, 10);

  // Snapshot before the rewrite so the trail can record what actually moved.
  const rowsBefore = await db.all('SELECT movie_id, rank FROM top3 WHERE voter = ?', voter);
  const ranksBefore = new Map(rowsBefore.map(r => [r.movie_id, r.rank]));

  const u = await db.get('SELECT id FROM users WHERE display_name = ? OR username = ?', voter, voter);
  const userId = u ? u.id : req.session.userId;

  await db.transaction(async (tx) => {
    await tx.run('DELETE FROM top3 WHERE voter = ?', voter);
    for (let i = 0; i < ids.length; i++) {
      await tx.run('INSERT INTO top3 (movie_id, voter, rank, user_id) VALUES (?, ?, ?, ?)', ids[i], voter, i + 1, userId);
    }
  });

  // Diff positions
  const ranksAfter = new Map(ids.map((movieId, index) => [movieId, index + 1]));
  for (const movieId of new Set([...ranksBefore.keys(), ...ranksAfter.keys()])) {
    const previous = ranksBefore.has(movieId) ? ranksBefore.get(movieId) : null;
    const rank = ranksAfter.has(movieId) ? ranksAfter.get(movieId) : null;
    if (previous === rank) continue;
    await db.run(`
      INSERT INTO rating_history (movie_id, voter, kind, rank, changed_by)
      VALUES (?, ?, 'top10', ?, ?)
    `, movieId, voter, rank, sessionVoter || '');
  }

  res.json({ ok: true });
}));

// POST /api/movies/watchlist/reset  — admin only. Must be before /:id.
// mode 'votes' clears every watchlist vote; mode 'all' also empties the watchlist itself.
router.post('/watchlist/reset', ah(async (req, res) => {
  const isSiteAdmin = req.session.isAdmin || req.session.voter === 'mnAdmin';
  const isGroupAdmin = req.group?.members?.some(m => m.id === req.session.userId && m.role === 'admin');
  if (!isSiteAdmin && !isGroupAdmin) return res.status(403).json({ error: 'Admin only' });
  const mode = req.body?.mode;
  if (mode !== 'votes' && mode !== 'all') return res.status(400).json({ error: 'mode must be "votes" or "all"' });

  const groupId = req.group?.id || 1;

  if (SANDBOX_MODE) {
    const result = await db.transaction(async (tx) => {
      const { changes: votes } = await tx.run('DELETE FROM watchlist_votes');
      let cleared = 0;
      if (mode === 'all') {
        await tx.run(`
          INSERT INTO sandbox_watchlist_overrides (movie_id, watchlist)
          SELECT id, 0 FROM movies WHERE watchlist = 1
          ON CONFLICT(movie_id) DO UPDATE SET watchlist = 0
        `);
        const res = await tx.run('UPDATE sandbox_watchlist_overrides SET watchlist = 0');
        cleared = res.changes;
      }
      return { votesCleared: votes, filmsCleared: cleared };
    });
    return res.json(result);
  }

  const result = await db.transaction(async (tx) => {
    const { changes: votes } = await tx.run('DELETE FROM group_watchlist_votes WHERE group_id = ?', groupId);
    let cleared = 0;
    if (mode === 'all') {
      const res = await tx.run('UPDATE group_movie_status SET watchlist = 0 WHERE group_id = ? AND watchlist = 1', groupId);
      cleared = res.changes;
      if (groupId === 1) {
        await tx.run('UPDATE movies SET watchlist = 0 WHERE watchlist = 1');
        await tx.run('DELETE FROM watchlist_votes');
      }
    } else if (groupId === 1) {
      await tx.run('DELETE FROM watchlist_votes');
    }
    return { votesCleared: votes, filmsCleared: cleared };
  });

  res.json(result);
}));

// GET /api/movies/imdb-search?title=&year=  — resolve an exact OMDb match or return candidates.
// Must be before /:id.
router.get('/imdb-search', ah(async (req, res) => {
  const title = (req.query.title || '').trim();
  const year = (req.query.year || '').trim();
  if (!title) return res.json({ status: 'none', candidates: [] });

  const candidates = await searchImdb(title, year);
  const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const exact = candidates.find(c => norm(c.title) === norm(title) && (!year || String(c.year) === String(year)));
  if (exact) return res.json({ status: 'exact', match: exact });
  if (candidates.length) return res.json({ status: 'candidates', candidates });
  return res.json({ status: 'none', candidates: [] });
}));

// GET /api/movies/imdb-detail?imdbId=  — full OMDb details for a chosen candidate. Must be before /:id.
router.get('/imdb-detail', ah(async (req, res) => {
  const imdbId = (req.query.imdbId || '').trim();
  const detail = await getImdbById(imdbId);
  if (!detail) return res.status(404).json({ error: 'Not found' });
  res.json(detail);
}));

// POST /api/movies/backfill-runtimes — manually trigger runtime backfill if needed
router.post('/backfill-runtimes', ah(async (req, res) => {
  if (SANDBOX_MODE) {
    return res.status(403).json({ error: 'Backfilling runtimes is disabled in sandbox mode.' });
  }
  const { force = false } = req.body || {};
  let data;
  try {
    data = require('../initial-runtimes.json');
  } catch (_) {
    try {
      data = require('../data/initial-runtimes.json');
    } catch (e) {
      return res.status(500).json({ error: 'initial-runtimes.json not found: ' + e.message });
    }
  }

  const entries = Object.entries(data);
  const CHUNK = 100;
  for (let i = 0; i < entries.length; i += CHUNK) {
    const slice = entries.slice(i, i + CHUNK);
    const whenClauses = slice.map(([id, rt]) => `WHEN ${parseInt(id, 10)} THEN ${parseInt(rt, 10)}`).join(' ');
    const ids = slice.map(([id]) => parseInt(id, 10)).join(',');
    const whereCond = force ? '' : 'AND (runtime IS NULL OR runtime = 0)';
    const sql = `UPDATE movies SET runtime = CASE id ${whenClauses} END WHERE id IN (${ids}) ${whereCond}`;
    await db.run(sql);
  }

  const stats = await db.get('SELECT COUNT(*) AS total, COUNT(runtime) AS with_runtime FROM movies');
  res.json({ success: true, updated: entries.length, stats });
}));

// GET /api/movies/:id
router.get('/:id', ah(async (req, res) => {
  const movie = await db.get('SELECT * FROM movies WHERE id = ?', req.params.id);
  if (!movie) return res.status(404).json({ error: 'Not found' });
  res.json(await enrichMovie(movie, { group: req.group }));
}));

// POST /api/movies
router.post('/', ah(async (req, res) => {
  const { director = '', title, year = '', mn = false, watchlist = false, imdb_id } = req.body;
  if (!title?.trim()) return res.status(400).json({ error: 'title is required' });

  const targetTable = SANDBOX_MODE ? 'sandbox_movies' : 'movies';
  const { lastInsertRowid } = await db.run(`
    INSERT INTO ${targetTable} (director, title, year, mn, watchlist)
    VALUES (?, ?, ?, 0, 0)
  `, director.trim(), title.trim(), year.trim());

  const groupId = req.group?.id || 1;
  if (mn || watchlist) {
    try {
      await db.run(
        `INSERT OR REPLACE INTO group_movie_status (group_id, movie_id, mn, watchlist, mn_added_at)
         VALUES (?, ?, ?, ?, CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END)`,
        groupId, lastInsertRowid, mn ? 1 : 0, watchlist ? 1 : 0, mn ? 1 : 0
      );
    } catch (_) {}
  }

  // Best-effort IMDb enrichment — a failed/absent lookup must never block the add.
  // A client-supplied imdb_id (user picked a suggestion) is authoritative; otherwise fall back to title lookup.
  try {
    const imdb = imdb_id ? await getImdbById(imdb_id) : await lookupImdb(title.trim(), year.trim());
    let runtime = imdb?.runtime || null;
    let posterPath = null;
    let backdropPath = null;
    let tmdbMovieId = null;
    try {
      if (imdb?.imdbId) {
        const tmdbFound = await findByImdbId(imdb.imdbId);
        if (tmdbFound?.posterPath) posterPath = tmdbFound.posterPath;
        if (tmdbFound?.backdropPath) backdropPath = tmdbFound.backdropPath;
        if (tmdbFound?.tmdbId) tmdbMovieId = tmdbFound.tmdbId;
        if (!runtime && tmdbFound?.tmdbId) {
          const details = await getMovieDetails(tmdbFound.tmdbId);
          if (details?.runtime) runtime = details.runtime;
        }
      }
      if (!posterPath || !backdropPath) {
        const media = await lookupMediaPaths(imdb?.imdbId, title.trim(), year.trim());
        if (!posterPath) posterPath = media.posterPath;
        if (!backdropPath) backdropPath = media.backdropPath;
      }
      if (!runtime) {
        runtime = await lookupMovieRuntime(imdb?.imdbId, title.trim(), year.trim());
      }
    } catch (_) { /* best effort */ }

    let letterboxdRating = null;
    let mdbMeta = null;
    if (imdb?.imdbId) {
      try {
        const lbDetailed = await fetchLetterboxdRatingDetailed(imdb.imdbId);
        letterboxdRating = lbDetailed?.rating ?? null;
        mdbMeta = lbDetailed?.metadata ?? null;
      } catch (_) { /* best effort */ }
    }

    const finalDirector = director.trim() || imdb?.director || '';
    let streamGr = null;
    try {
      const providersResult = await getMovieWatchProviders(imdb?.imdbId, title.trim(), year.trim(), 'GR');
      if (providersResult?.flatrate && Array.isArray(providersResult.flatrate) && providersResult.flatrate.length > 0) {
        streamGr = providersResult.flatrate.map(p => p.name).join('|');
      }
      if (providersResult?.backdropPath && !backdropPath) {
        backdropPath = providersResult.backdropPath;
      }
    } catch (_) { /* best effort */ }

    let movieKeywords = [];
    try {
      const rawKw = await getMovieKeywords(imdb?.imdbId, title.trim(), year.trim(), tmdbMovieId);
      if (Array.isArray(rawKw)) {
        movieKeywords = rawKw.map(k => typeof k === 'string' ? k.toLowerCase().trim() : (k?.name || '').toLowerCase().trim()).filter(Boolean);
      }
    } catch (_) { /* best effort */ }

    if (imdb?.imdbId || finalDirector !== director.trim() || runtime || posterPath || backdropPath || letterboxdRating != null || streamGr || (movieKeywords && movieKeywords.length > 0)) {
      await db.run(`UPDATE ${targetTable} SET director = ?, imdb_id = ?, imdb_rating = ?, letterboxd_rating = ?, poster_path = ?, backdrop_path = ?, runtime = ?, stream_gr = ?, keywords = ? WHERE id = ?`,
        finalDirector, imdb?.imdbId ?? null, imdb?.imdbRating ?? null, letterboxdRating ?? null, posterPath ?? null, backdropPath ?? null, runtime ?? null, streamGr ?? null, movieKeywords.length ? JSON.stringify(movieKeywords) : null, lastInsertRowid);
      if (movieKeywords.length > 0) {
        await db.saveMovieKeywords(lastInsertRowid, movieKeywords);
        invalidateKeywordsCache();
      }
    }
    if (mdbMeta && !SANDBOX_MODE) {
      try {
        await persistMdbListMetadata(db, lastInsertRowid, mdbMeta, { stampTimestamp: true });
      } catch (_) {}
    }
  } catch (_) { /* film is still added even if metadata lookup is unavailable */ }

  res.status(201).json(await enrichMovie(
    await db.get('SELECT * FROM movies WHERE id = ?', lastInsertRowid),
    { group: req.group }
  ));
}));

// PATCH /api/movies/:id
router.patch('/:id', ah(async (req, res) => {
  const id = parseInt(req.params.id);
  const movie = await db.get('SELECT * FROM movies WHERE id = ?', id);
  if (!movie) return res.status(404).json({ error: 'Not found' });

  const { director, title, year, mn, watchlist, cinobo, imdb_id, runtime, ratings, comments, top3, keywords } = req.body;
  const sessionVoter = req.session.voter;
  const isAdmin = isUserAdmin(req);

  const updates = {};
  const isSandboxMovie = SANDBOX_MODE && (id >= 1000000);

  if (SANDBOX_MODE && !isSandboxMovie) {
    // In sandbox mode for shared live movies: catalog metadata is immutable.
    // Watchlist additions/removals are isolated into sandbox_watchlist_overrides.
    if (watchlist !== undefined) {
      const nextWl = watchlist ? 1 : 0;
      await db.run(`
        INSERT INTO sandbox_watchlist_overrides (movie_id, watchlist)
        VALUES (?, ?)
        ON CONFLICT(movie_id) DO UPDATE SET watchlist = excluded.watchlist
      `, id, nextWl);
      if (nextWl === 0) {
        await db.run('DELETE FROM watchlist_votes WHERE movie_id = ?', id);
      }
    }
  } else {
    // Shared live mode OR sandbox film (id >= 1,000,000):
    const targetTable = isSandboxMovie ? 'sandbox_movies' : 'movies';
    if (director !== undefined) updates.director = director;
    if (title !== undefined)    updates.title = title;
    if (year !== undefined)     updates.year = year;
    // Note: mn and watchlist are group-scoped and stored exclusively in group_movie_status, not in shared movies table
    if (cinobo !== undefined)   updates.cinobo = cinobo;
    if (runtime !== undefined)  updates.runtime = (runtime === null || runtime === '') ? null : parseInt(runtime, 10);
    if (keywords !== undefined) {
      if (Array.isArray(keywords)) {
        const cleanKws = keywords.map(k => String(k).trim().toLowerCase()).filter(Boolean);
        updates.keywords = JSON.stringify(cleanKws);
      } else if (typeof keywords === 'string') {
        updates.keywords = keywords;
      } else if (keywords === null) {
        updates.keywords = null;
      }
    }
    // Setting/changing the IMDb id re-fetches the rating; clearing it wipes both.
    if (imdb_id !== undefined) {
      // The client may paste a full IMDb URL — store the extracted id, never the raw string.
      const cleanId = extractImdbId(imdb_id);
      if (!cleanId) {
        updates.imdb_id = null;
        updates.imdb_rating = null;
        updates.letterboxd_rating = null;
        // The poster and backdrop were resolved from that id, so they go too.
        updates.poster_path = null;
        updates.backdrop_path = null;
        updates.keywords = null;
      } else {
        updates.imdb_id = cleanId;
        const [detail, lbRating] = await Promise.all([
          getImdbById(cleanId),
          fetchLetterboxdRating(cleanId).catch(() => null)
        ]);
        updates.imdb_rating = detail?.imdbRating ?? null;
        updates.letterboxd_rating = lbRating ?? null;
        if (detail?.runtime && updates.runtime === undefined) updates.runtime = detail.runtime;
        // Re-point the poster and backdrop at the film the new id actually names. A TMDB
        // miss clears it rather than leaving the previous film's artwork.
        let tmdbMovieId = null;
        try {
          const found = await findByImdbId(cleanId);
          updates.poster_path = found?.posterPath ?? null;
          updates.backdrop_path = found?.backdropPath ?? null;
          if (found?.tmdbId) tmdbMovieId = found.tmdbId;
          if (!updates.runtime && found?.tmdbId) {
            const tmdbDetails = await getMovieDetails(found.tmdbId);
            if (tmdbDetails?.runtime) updates.runtime = tmdbDetails.runtime;
          }
        } catch (_) {
          updates.poster_path = null;
          updates.backdrop_path = null;
        }

        try {
          const rawKw = await getMovieKeywords(cleanId, updates.title || movie.title, updates.year || movie.year, tmdbMovieId);
          if (Array.isArray(rawKw) && rawKw.length > 0) {
            const cleanKw = rawKw.map(k => typeof k === 'string' ? k.toLowerCase().trim() : (k?.name || '').toLowerCase().trim()).filter(Boolean);
            updates.keywords = JSON.stringify(cleanKw);
          }
        } catch (_) {}
      }
    }

    if (Object.keys(updates).length > 0) {
      const setClause = Object.keys(updates).map(k => `${k} = ?`).join(', ');
      await db.run(`UPDATE ${targetTable} SET ${setClause} WHERE id = ?`, ...Object.values(updates), id);
      if (updates.keywords !== undefined) {
        invalidateKeywordsCache();
        if (updates.keywords) {
          try {
            await db.saveMovieKeywords(id, JSON.parse(updates.keywords));
          } catch (_) {}
        } else {
          await db.run('DELETE FROM movie_keywords WHERE movie_id = ?', id);
        }
      }
    }

    const groupId = req.group?.id || 1;
    if (mn !== undefined || watchlist !== undefined) {
      const nextMn = mn !== undefined ? (mn ? 1 : 0) : null;
      const nextWl = watchlist !== undefined ? (watchlist ? 1 : 0) : null;
      await db.run(`
        INSERT INTO group_movie_status (group_id, movie_id, mn, watchlist, mn_added_at)
        VALUES (?, ?, COALESCE(?, 0), COALESCE(?, 0), CASE WHEN ? = 1 THEN datetime('now') ELSE NULL END)
        ON CONFLICT(group_id, movie_id) DO UPDATE SET
          mn = CASE WHEN ? IS NOT NULL THEN ? ELSE group_movie_status.mn END,
          mn_added_at = CASE
            WHEN ? = 1 AND group_movie_status.mn = 0 THEN datetime('now')
            WHEN ? = 0 THEN NULL
            ELSE group_movie_status.mn_added_at
          END,
          watchlist = CASE WHEN ? IS NOT NULL THEN ? ELSE group_movie_status.watchlist END
      `, groupId, id, nextMn, nextWl, nextMn, nextMn, nextMn, nextMn, nextMn, nextWl, nextWl);

      if (watchlist === false) {
        await db.run('DELETE FROM group_watchlist_votes WHERE group_id = ? AND movie_id = ?', groupId, id);
      }
    }

    // Leaving the watchlist discards the film's votes — a film re-added later starts fresh.
    if (watchlist !== undefined && !watchlist && groupId === 1) {
      await db.run('DELETE FROM watchlist_votes WHERE movie_id = ?', id);
    }
  }

  if (ratings) {
    const activeVoters = [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])];
    const votersToRate = (isAdmin || activeVoters.includes(sessionVoter)) ? activeVoters : [sessionVoter];
    // One transaction so `ratings` and its history can't disagree — the history
    // is append-only, so a half-applied write here would never self-heal.
    await db.transaction(async (tx) => {
      // MovieModal PATCHes the whole ratings map on every save, so the new
      // value has to be diffed against the stored one: without this, editing a
      // film's title would append a no-op history row for every voter.
      const existing = await tx.all('SELECT voter, score FROM ratings WHERE movie_id = ?', id);
      const before = new Map(existing.map(r => [r.voter, r.score]));

      for (const voter of votersToRate) {
        if (voter in ratings) {
          if (!isAdmin && voter !== sessionVoter) continue;
          const raw = ratings[voter];
          const score = (raw === null || raw === '') ? null : parseFloat(raw);
          if (score === null) {
            await tx.run('DELETE FROM ratings WHERE movie_id = ? AND voter = ?', id, voter);
          } else {
            const u = await tx.get('SELECT id FROM users WHERE display_name = ? OR username = ?', voter, voter);
            const uid = u ? u.id : (voter === sessionVoter ? req.session.userId : null);
            await tx.run(`
              INSERT INTO ratings (movie_id, voter, score, user_id) VALUES (?, ?, ?, ?)
              ON CONFLICT(movie_id, voter) DO UPDATE SET score = excluded.score, user_id = COALESCE(excluded.user_id, ratings.user_id)
            `, id, voter, score, uid);
          }
          const previous = before.has(voter) ? before.get(voter) : null;
          if (previous !== score) {
            // changed_by is the session voter, not `voter` — mnAdmin can edit
            // someone else's rating, and the trail should say so.
            await tx.run(`
              INSERT INTO rating_history (movie_id, voter, kind, score, changed_by)
              VALUES (?, ?, 'score', ?, ?)
            `, id, voter, score, sessionVoter || '');
          }
        }
      }
    });
  }

  if (comments) {
    const activeVoters = [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])];
    const votersToComment = (isAdmin || activeVoters.includes(sessionVoter)) ? activeVoters : [sessionVoter];
    for (const voter of votersToComment) {
      if (voter in comments) {
        if (!isAdmin && voter !== sessionVoter) continue;
        await db.run('UPDATE ratings SET comment = ? WHERE movie_id = ? AND voter = ?', comments[voter] || '', id, voter);
      }
    }
  }

  if (top3) {
    const activeVoters = [...(req.group?.voters || VOTERS), ...(req.group?.guestVoters || [])];
    const movieIdNum = Number(id);
    const touched = new Set();

    // Snapshot each affected voter's whole Top 10 before anything moves: the
    // renumber/eviction step below can change the rank of films other than
    // this one, and those movements belong in the history too.
    const ranksBefore = new Map();
    for (const voter of activeVoters) {
      if (!(voter in top3)) continue;
      if (!isAdmin && voter !== sessionVoter) continue;
      const rows = await db.all('SELECT movie_id, rank FROM top3 WHERE voter = ?', voter);
      ranksBefore.set(voter, new Map(rows.map(r => [r.movie_id, r.rank])));
      touched.add(voter);
    }

    for (const voter of touched) {
      const raw = top3[voter];
      const targetRank = (raw != null && raw !== '') ? parseInt(raw, 10) : null;

      const u = await db.get('SELECT id FROM users WHERE display_name = ? OR username = ?', voter, voter);
      const uid = u ? u.id : (voter === sessionVoter ? req.session.userId : null);

      await db.transaction(async (tx) => {
        // Fetch existing picks for this voter excluding this film, in current rank order
        const otherRows = await tx.all(
          'SELECT movie_id FROM top3 WHERE voter = ? AND movie_id != ? ORDER BY rank, id',
          voter, movieIdNum
        );
        const otherIds = otherRows.map(r => r.movie_id);

        let finalIds;
        if (!targetRank || targetRank < 1 || targetRank > 10) {
          // Removal from Top 10: keep only other picks
          finalIds = otherIds.slice(0, 10);
        } else {
          // Ripple insertion: insert this film at (targetRank - 1), bumping existing picks down
          const insertIdx = Math.min(otherIds.length, Math.max(0, targetRank - 1));
          const newOrder = [...otherIds];
          newOrder.splice(insertIdx, 0, movieIdNum);
          finalIds = newOrder.slice(0, 10); // cap at 10, evicting any overflow past 10
        }

        // Rewrite top3 for this voter with contiguous ranks 1..finalIds.length
        await tx.run('DELETE FROM top3 WHERE voter = ?', voter);
        for (let i = 0; i < finalIds.length; i++) {
          await tx.run('INSERT INTO top3 (movie_id, voter, rank, user_id) VALUES (?, ?, ?, ?)', finalIds[i], voter, i + 1, uid);
        }
      });
    }

    // Now that ranks have settled, record every film whose position actually
    // moved — the one just edited, anything renumbered around it, and anything
    // the overflow rule evicted (rank null).
    for (const [voter, before] of ranksBefore) {
      const rows = await db.all('SELECT movie_id, rank FROM top3 WHERE voter = ?', voter);
      const after = new Map(rows.map(r => [r.movie_id, r.rank]));
      for (const movieId of new Set([...before.keys(), ...after.keys()])) {
        const previous = before.has(movieId) ? before.get(movieId) : null;
        const rank = after.has(movieId) ? after.get(movieId) : null;
        if (previous === rank) continue;
        await db.run(`
          INSERT INTO rating_history (movie_id, voter, kind, rank, changed_by)
          VALUES (?, ?, 'top10', ?, ?)
        `, movieId, voter, rank, sessionVoter || '');
      }
    }
  }

  watchProvidersCache.delete(id);
  res.json(await enrichMovie(await db.get('SELECT * FROM movies WHERE id = ?', id), { group: req.group }));
}));

// DELETE /api/movies/:id
router.delete('/:id', ah(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  watchProvidersCache.delete(id);
  if (SANDBOX_MODE) {
    if (id < 1000000) {
      return res.status(403).json({ error: 'Deleting live movies is disabled in sandbox mode.' });
    }
    await db.transaction(async tx => {
      await tx.run('DELETE FROM sandbox_ratings WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_top3 WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_watchlist_votes WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_watchlist_overrides WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_rating_history WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_list_items WHERE movie_id = ?', id);
      await tx.run('DELETE FROM sandbox_movies WHERE id = ?', id);
    });
    return res.status(204).end();
  }
  const result = await db.run('DELETE FROM movies WHERE id = ?', id);
  if (result.changes === 0) return res.status(404).json({ error: 'Not found' });
  res.status(204).end();
}));

module.exports = router;
