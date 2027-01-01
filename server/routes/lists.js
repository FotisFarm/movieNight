const express = require('express');
const db = require('../db');
const ah = require('../asyncHandler');
const { enrichMovie, enrichMoviesBatch } = require('../enrich');
const { uniqueSlug } = require('../listSlugs');
const { SANDBOX_MODE } = require('../config');
const { getGroupWithMembers, getUserGroups } = require('../groupContext');
const {
  fetchMdbListTopLists,
  fetchMdbListUserLists,
  fetchMdbListListByUserSlug,
  searchMdbListLists,
  fetchMdbListListInfo,
  fetchMdbListListItems,
  fetchLetterboxdRatingDetailed,
  fetchLetterboxdBatchFromMdbList,
  persistMdbListMetadata,
} = require('../letterboxd');
const { fetchWikidataBatchFilmInfo } = require('../wikidata');
const { getImdbById, lookupImdb } = require('../omdb');
const { findByImdbId, lookupMediaPaths, getMovieDetails, lookupMovieRuntime, getMovieWatchProviders, getMovieKeywords } = require('../tmdb');

const router = express.Router();

// Lists are addressed by slug (/api/lists/christougenna-2026). Three things can
// resolve, in this order:
//   1. a list's current slug,
//   2. a slug it used to have, parked in list_slug_aliases by a rename — the
//      client redirects to the canonical one,
//   3. a bare numeric id, for links made before slugs existed.
// slugify() never produces a bare number, so (1) and (3) can't collide.
async function findList(key) {
  const table = SANDBOX_MODE ? 'v6_effective_lists' : 'lists';
  const aliasTable = SANDBOX_MODE ? 'v6_effective_list_slug_aliases' : 'list_slug_aliases';
  const bySlug = await db.get(`SELECT * FROM ${table} WHERE slug = ?`, key);
  if (bySlug) return bySlug;

  const alias = await db.get(`SELECT list_id FROM ${aliasTable} WHERE slug = ?`, key);
  if (alias) return db.get(`SELECT * FROM ${table} WHERE id = ?`, alias.list_id);

  if (/^\d+$/.test(String(key))) return db.get(`SELECT * FROM ${table} WHERE id = ?`, key);
  return undefined;
}

function getListGroupId(list) {
  return list.group_id || 1;
}

async function userCanAccessList(req, list) {
  if (SANDBOX_MODE && list.id >= 1000000) return true;
  if (req.session?.isAdmin || req.session?.voter === 'mnAdmin' || req.session?.username === 'mnAdmin') return true;
  const listGroupId = getListGroupId(list);
  if ((req.group?.id || 1) === listGroupId) return true;
  if (req.session?.userId) {
    const userGroups = await getUserGroups(req.session.userId);
    if (userGroups.some(g => g.id === listGroupId)) return true;
  }
  return false;
}

async function canEditList(req, list) {
  if (SANDBOX_MODE && list.id >= 1000000) return true;
  if (req.session?.isAdmin || req.session?.voter === 'mnAdmin' || req.session?.username === 'mnAdmin') return true;
  const listGroupId = getListGroupId(list);
  const targetGroup = (req.group?.id === listGroupId) ? req.group : await getGroupWithMembers(listGroupId);
  const isGroupAdmin = targetGroup?.members?.some(
    m => (m.id === req.session?.userId || m.displayName === req.session?.voter || m.username === req.session?.voter) && m.role === 'admin'
  );
  if (isGroupAdmin) return true;
  const isMember = targetGroup?.members?.some(
    m => (m.id === req.session?.userId || m.displayName === req.session?.voter || m.username === req.session?.voter)
  );
  return (req.session?.voter === list.created_by) && isMember;
}

function cleanTitle(value) {
  return String(value ?? '').trim().slice(0, 80);
}

function cleanDescription(value) {
  return String(value ?? '').trim().slice(0, 300);
}

// How many posters the index cards stack on each list card.
const POSTER_PREVIEW_COUNT = 6;

// GET /api/lists — lists for the current group with film counts and preview posters.
// `?movieId=` additionally flags which lists already hold that film.
router.get('/', ah(async (req, res) => {
  const groupId = req.group?.id || 1;
  const table = SANDBOX_MODE ? 'v6_effective_lists' : 'lists';
  const itemsTable = SANDBOX_MODE ? 'v6_effective_list_items' : 'list_items';

  const rows = await db.all(`
    SELECT l.*, COUNT(li.id) AS film_count
    FROM ${table} l
    LEFT JOIN ${itemsTable} li ON li.list_id = l.id
    WHERE COALESCE(l.group_id, 1) = ?
    GROUP BY l.id
    ORDER BY l.created_at DESC, l.id DESC
  `, groupId);

  const posterRows = await db.all(`
    SELECT li.list_id, m.poster_path
    FROM ${itemsTable} li
    JOIN movies m ON m.id = li.movie_id
    JOIN ${table} l ON l.id = li.list_id
    WHERE COALESCE(l.group_id, 1) = ? AND m.poster_path IS NOT NULL AND m.poster_path != ''
    ORDER BY li.list_id, li.position, li.id
  `, groupId);
  const postersByList = new Map();
  for (const row of posterRows) {
    const posters = postersByList.get(row.list_id) || [];
    if (posters.length < POSTER_PREVIEW_COUNT) posters.push(row.poster_path);
    postersByList.set(row.list_id, posters);
  }

  const movieId = parseInt(req.query.movieId, 10);
  let listsWithMovie = new Set();
  if (Number.isInteger(movieId)) {
    const memberships = await db.all(`
      SELECT li.list_id FROM ${itemsTable} li
      JOIN ${table} l ON l.id = li.list_id
      WHERE li.movie_id = ? AND COALESCE(l.group_id, 1) = ?
    `, movieId, groupId);
    listsWithMovie = new Set(memberships.map(m => m.list_id));
  }

  res.json(rows.map(r => ({
    ...r,
    group_id: r.group_id || 1,
    film_count: Number(r.film_count),
    posters: postersByList.get(r.id) || [],
    has_film: listsWithMovie.has(r.id),
  })));
}));

// ── MDBList Canonical List Importer endpoints (must be before /:key) ──

function parseMdbListId(input) {
  const s = String(input || '').trim();
  if (/^\d+$/.test(s)) return parseInt(s, 10);
  const m = s.match(/lists\/(\d+)/i);
  if (m) return parseInt(m[1], 10);
  return null;
}

// Helper: cross-reference MDBList movie items with our catalog and active group's ratings/watchlist
async function crossReferenceMdbListItems(items, group) {
  const groupId = group?.id || 1;
  const activeVoters = group?.includeGuests
    ? [...(group?.voters || []), ...(group?.guestVoters || [])]
    : (group?.voters || []);

  const allLocal = await db.all('SELECT id, title, year, director, imdb_id, poster_path, letterboxd_rating, imdb_rating FROM movies');
  const byImdb = new Map();
  const byTitleYear = new Map();
  for (const m of allLocal) {
    if (m.imdb_id) byImdb.set(String(m.imdb_id).trim(), m);
    const key = `${String(m.title || '').trim().toLowerCase()}:${String(m.year || '').trim()}`;
    if (!byTitleYear.has(key)) byTitleYear.set(key, m);
  }

  const matchedIds = [];
  const prelim = items.map(it => {
    const local = (it.imdb_id && byImdb.get(it.imdb_id))
      || byTitleYear.get(`${String(it.title || '').trim().toLowerCase()}:${String(it.year || '').trim()}`)
      || null;
    if (local) matchedIds.push(local.id);
    return { ...it, local };
  });

  const watchedSet = new Set();
  const watchlistSet = new Set();
  if (matchedIds.length > 0) {
    const uniqueIds = [...new Set(matchedIds)];
    const ph = uniqueIds.map(() => '?').join(',');
    if (activeVoters.length > 0) {
      const vph = activeVoters.map(() => '?').join(',');
      const rRows = await db.all(
        `SELECT DISTINCT movie_id FROM ratings WHERE movie_id IN (${ph}) AND voter IN (${vph})`,
        ...uniqueIds, ...activeVoters
      );
      for (const r of rRows) watchedSet.add(r.movie_id);
    }
    const wlRows = await db.all(
      `SELECT movie_id FROM group_movie_status WHERE group_id = ? AND watchlist = 1 AND movie_id IN (${ph})`,
      groupId, ...uniqueIds
    );
    for (const w of wlRows) watchlistSet.add(w.movie_id);
  }

  let matchedCount = 0;
  let watchedCount = 0;
  const enrichedItems = prelim.map(({ local, ...it }) => {
    const inCatalog = Boolean(local);
    const watched = local ? watchedSet.has(local.id) : false;
    const onWatchlist = local ? watchlistSet.has(local.id) : false;
    if (inCatalog) matchedCount++;
    if (watched) watchedCount++;
    return {
      ...it,
      inCatalog,
      watched,
      onWatchlist,
      localMovieId: local ? local.id : null,
      poster_path: local ? local.poster_path : null,
      director: (local && local.director) || it.director || '',
      letterboxd_rating: local ? local.letterboxd_rating : null,
      imdb_rating: local?.imdb_rating ?? it.imdb_rating ?? null,
    };
  });

  return {
    totalInSource: enrichedItems.length,
    matchedCount,
    watchedCount,
    items: enrichedItems,
  };
}

// Helper: find or create a movie by IMDb ID / title+year, enrich best-effort, and optionally flag watchlist
async function ensureMovieInCatalog({ imdb_id, title, year, director = '', watchlist = false }, groupId) {
  const cleanImdb = imdb_id ? String(imdb_id).trim() : null;
  let existing = null;
  if (cleanImdb) {
    existing = await db.get('SELECT * FROM movies WHERE imdb_id = ?', cleanImdb);
  }
  if (!existing && title) {
    const cleanYear = String(year || '').trim();
    existing = cleanYear
      ? await db.get('SELECT * FROM movies WHERE LOWER(title) = LOWER(?) AND year = ? LIMIT 1', String(title).trim(), cleanYear)
      : await db.get('SELECT * FROM movies WHERE LOWER(title) = LOWER(?) LIMIT 1', String(title).trim());
  }

  let movieId;
  if (existing) {
    movieId = existing.id;
  } else {
    const imdbDetail = cleanImdb ? await getImdbById(cleanImdb).catch(() => null) : await lookupImdb(title, year).catch(() => null);
    const finalTitle = String(title || imdbDetail?.title || '').trim();
    const finalYear = String(year || imdbDetail?.year || '').trim().slice(0, 4);
    const finalDirector = String(director || imdbDetail?.director || '').trim();
    const finalImdbId = cleanImdb || imdbDetail?.imdbId || null;

    const targetTable = SANDBOX_MODE ? 'sandbox_movies' : 'movies';
    const { lastInsertRowid } = await db.run(
      `INSERT INTO ${targetTable} (director, title, year, mn, watchlist) VALUES (?, ?, ?, 0, 0)`,
      finalDirector, finalTitle, finalYear
    );
    movieId = lastInsertRowid;

    // Best-effort enrichment (TMDb artwork/runtime/keywords + MDBList ratings & metadata)
    try {
      let runtime = imdbDetail?.runtime || null;
      let posterPath = null;
      let backdropPath = null;
      let tmdbMovieId = null;
      if (finalImdbId) {
        const tmdbFound = await findByImdbId(finalImdbId).catch(() => null);
        if (tmdbFound?.posterPath) posterPath = tmdbFound.posterPath;
        if (tmdbFound?.backdropPath) backdropPath = tmdbFound.backdropPath;
        if (tmdbFound?.tmdbId) tmdbMovieId = tmdbFound.tmdbId;
        if (!runtime && tmdbMovieId) {
          const details = await getMovieDetails(tmdbMovieId).catch(() => null);
          if (details?.runtime) runtime = details.runtime;
        }
      }
      if (!posterPath || !backdropPath) {
        const media = await lookupMediaPaths(finalImdbId, finalTitle, finalYear).catch(() => ({}));
        if (!posterPath) posterPath = media.posterPath || null;
        if (!backdropPath) backdropPath = media.backdropPath || null;
      }
      if (!runtime) {
        runtime = await lookupMovieRuntime(finalImdbId, finalTitle, finalYear).catch(() => null);
      }

      let streamGr = null;
      try {
        const prov = await getMovieWatchProviders(finalImdbId, finalTitle, finalYear, 'GR');
        if (prov?.flatrate?.length) streamGr = prov.flatrate.map(p => p.name).join('|');
      } catch (_) {}

      let movieKeywords = [];
      try {
        const rawKw = await getMovieKeywords(finalImdbId, finalTitle, finalYear, tmdbMovieId);
        if (Array.isArray(rawKw)) {
          movieKeywords = rawKw.map(k => (typeof k === 'string' ? k : k?.name || '').toLowerCase().trim()).filter(Boolean);
        }
      } catch (_) {}

      await db.run(
        `UPDATE ${targetTable} SET imdb_id = ?, imdb_rating = ?, poster_path = ?, backdrop_path = ?, runtime = ?, stream_gr = ?, keywords = ? WHERE id = ?`,
        finalImdbId, imdbDetail?.imdbRating ?? null, posterPath, backdropPath, runtime, streamGr,
        movieKeywords.length ? JSON.stringify(movieKeywords) : null, movieId
      );
      if (movieKeywords.length > 0 && !SANDBOX_MODE) {
        await db.saveMovieKeywords(movieId, movieKeywords);
      }

      if (finalImdbId) {
        const lbRes = await fetchLetterboxdRatingDetailed(finalImdbId).catch(() => null);
        if (lbRes?.metadata && !SANDBOX_MODE) {
          await persistMdbListMetadata(db, movieId, lbRes.metadata, { stampTimestamp: true });
        } else if (lbRes?.rating != null) {
          await db.run(`UPDATE ${targetTable} SET letterboxd_rating = ? WHERE id = ?`, lbRes.rating, movieId);
        }
      }
    } catch (_) {}
  }

  if (watchlist) {
    await db.run(`
      INSERT INTO group_movie_status (group_id, movie_id, mn, watchlist)
      VALUES (?, ?, 0, 1)
      ON CONFLICT(group_id, movie_id) DO UPDATE SET watchlist = 1
    `, groupId, movieId);
  }

  return movieId;
}

// Batch-insert missing non-series films into the catalog and link them to a list in ~3-5s
async function bulkAddMissingMoviesToCatalogAndList(missingItems, listId, itemsTable) {
  if (!Array.isArray(missingItems) || missingItems.length === 0) {
    return { addedCount: 0, linkedExistingCount: 0, skippedSeriesCount: 0 };
  }

  const imdbIds = missingItems.map(i => i.imdb_id).filter(Boolean);

  // 1. Batch-fetch full MDBList metadata (posters, backdrops, runtime, ratings, awards, box office) in chunks of 100
  const mdbMap = new Map();
  for (let i = 0; i < imdbIds.length; i += 100) {
    const res = await fetchLetterboxdBatchFromMdbList(imdbIds.slice(i, i + 100)).catch(() => null);
    if (res?.ok && res.map) {
      for (const [k, v] of res.map.entries()) mdbMap.set(k, v);
    }
  }

  // 2. Batch-fetch directors + TV-series detection from Wikidata in chunks of 150
  const wdMap = await fetchWikidataBatchFilmInfo(imdbIds).catch(() => new Map());

  // 3. Reload current catalog lookup maps to guarantee no duplicates
  const existingRows = await db.all('SELECT id, title, year, imdb_id FROM movies');
  const byImdb = new Map();
  const byTitleYear = new Map();
  for (const r of existingRows) {
    if (r.imdb_id) byImdb.set(String(r.imdb_id).trim(), r.id);
    const tk = `${String(r.title || '').trim().toLowerCase()}:${String(r.year || '').trim()}`;
    if (!byTitleYear.has(tk)) byTitleYear.set(tk, r.id);
  }

  const lastPosRow = await db.get(`SELECT MAX(position) AS pos FROM ${itemsTable} WHERE list_id = ?`, listId);
  let nextPos = (lastPosRow?.pos ?? -1) + 1;

  const targetMovieTable = SANDBOX_MODE ? 'sandbox_movies' : 'movies';
  let addedCount = 0;
  let linkedExistingCount = 0;
  let skippedSeriesCount = 0;

  // Prepare clean candidate rows
  const toProcess = [];
  for (const it of missingItems) {
    const cleanImdb = it.imdb_id ? String(it.imdb_id).trim() : null;
    const mdb = cleanImdb ? mdbMap.get(cleanImdb) : null;
    const wd = cleanImdb ? wdMap.get(cleanImdb) : null;

    if ((mdb?.type && mdb.type !== 'movie') || wd?.isSeriesOnly) {
      skippedSeriesCount++;
      continue;
    }

    const title = String(it.title || mdb?.title || '').trim();
    if (!title) continue;
    const year = String(it.year || mdb?.year || '').trim().slice(0, 4);
    const director = (wd?.directors?.length ? wd.directors.join(', ') : (it.director || '')).trim();
    const runtime = mdb?.runtime || it.runtime || null;
    const posterPath = mdb?.poster_path || null;
    const backdropPath = mdb?.backdrop_path || null;

    toProcess.push({ cleanImdb, title, year, director, runtime, posterPath, backdropPath, meta: mdb?.metadata || null });
  }

  // Insert & link in transaction chunks of 50 (fast over Turso HTTP)
  const TX_CHUNK = 50;
  for (let i = 0; i < toProcess.length; i += TX_CHUNK) {
    const slice = toProcess.slice(i, i + TX_CHUNK);
    await db.transaction(async (tx) => {
      for (const row of slice) {
        const tk = `${row.title.toLowerCase()}:${row.year}`;
        const existingId = (row.cleanImdb && byImdb.get(row.cleanImdb)) || byTitleYear.get(tk) || null;
        let movieId = existingId;

        if (!movieId) {
          const ins = await tx.run(
            `INSERT INTO ${targetMovieTable} (director, title, year, mn, watchlist, imdb_id, poster_path, backdrop_path, runtime)
             VALUES (?, ?, ?, 0, 0, ?, ?, ?, ?)`,
            row.director, row.title, row.year, row.cleanImdb, row.posterPath, row.backdropPath, row.runtime
          );
          movieId = ins.lastInsertRowid;
          if (row.cleanImdb) byImdb.set(row.cleanImdb, movieId);
          byTitleYear.set(tk, movieId);
          addedCount++;

          if (row.meta && !SANDBOX_MODE) {
            await persistMdbListMetadata(tx, movieId, row.meta, { stampTimestamp: true });
          }
        } else {
          linkedExistingCount++;
        }

        await tx.run(
          `INSERT OR IGNORE INTO ${itemsTable} (list_id, movie_id, position) VALUES (?, ?, ?)`,
          listId, movieId, nextPos++
        );
      }
    });
  }

  return { addedCount, linkedExistingCount, skippedSeriesCount };
}

// GET /api/lists/mdblist/browse?q=...&mine=1 — browse user's own, top, or search curated movie lists on MDBList
router.get('/mdblist/browse', ah(async (req, res) => {
  if (req.query.mine === '1') {
    const result = await fetchMdbListUserLists();
    if (!result.ok) return res.status(502).json({ error: result.error || 'Could not load your MDBList lists' });
    return res.json({ lists: result.lists });
  }

  const q = String(req.query.q || '').trim();
  const parsedId = parseMdbListId(q);
  if (parsedId) {
    const info = await fetchMdbListListInfo(parsedId);
    if (info) return res.json({ lists: [info] });
    return res.json({ lists: [{ id: parsedId, name: `MDBList #${parsedId}`, description: '', user_name: '', movies: 1, likes: 0 }] });
  }

  // Support pasting full mdblist.com/lists/{username}/{slug} URLs
  const userSlugMatch = q.match(/mdblist\.com\/lists\/([^/?#]+)\/([^/?#]+)/i);
  if (userSlugMatch) {
    const info = await fetchMdbListListByUserSlug(userSlugMatch[1], userSlugMatch[2]);
    if (info) return res.json({ lists: [info] });
  }

  const result = q ? await searchMdbListLists(q) : await fetchMdbListTopLists();
  if (!result.ok) return res.status(502).json({ error: result.error || 'Could not reach MDBList' });
  res.json({ lists: result.lists });
}));

// GET /api/lists/mdblist/:listId/preview — preview list items cross-referenced with our catalog
router.get('/mdblist/:listId/preview', ah(async (req, res) => {
  const listId = parseMdbListId(req.params.listId);
  if (!listId) return res.status(400).json({ error: 'Invalid MDBList ID' });
  const external = req.query.external === '1' || req.query.external === 'true';

  const [info, itemsRes] = await Promise.all([
    fetchMdbListListInfo(listId, { external }),
    fetchMdbListListItems(listId, { limit: 250, external, fresh: external }),
  ]);
  if (!itemsRes.ok) return res.status(502).json({ error: itemsRes.error || 'Could not fetch MDBList items' });

  const cross = await crossReferenceMdbListItems(itemsRes.items, req.group);
  res.json({
    list: info || { id: listId, name: `MDBList #${listId}`, description: '', movies: cross.totalInSource, likes: 0, external },
    external,
    ignoredSeriesCount: itemsRes.ignoredSeriesCount || 0,
    ...cross,
  });
}));

// POST /api/lists/mdblist/import — 1-click import an MDBList into MovieNights Lists (optionally adding all missing films)
router.post('/mdblist/import', ah(async (req, res) => {
  const listId = parseMdbListId(req.body.mdblist_id);
  if (!listId) return res.status(400).json({ error: 'mdblist_id is required' });
  const importAllMissing = Boolean(req.body.importAllMissing);
  const external = Boolean(req.body.external);

  const [info, itemsRes] = await Promise.all([
    fetchMdbListListInfo(listId, { external }),
    fetchMdbListListItems(listId, { limit: 250, external, fresh: external }),
  ]);
  if (!itemsRes.ok) return res.status(502).json({ error: itemsRes.error || 'Could not fetch MDBList items' });

  const title = cleanTitle(req.body.title || info?.name || `MDBList #${listId}`);
  const description = cleanDescription(
    req.body.description !== undefined
      ? req.body.description
      : (info?.description || (info?.url ? `Synced via MDBList (${info.url})` : `Imported from MDBList (${itemsRes.items.length} films)`))
  );

  const cross = await crossReferenceMdbListItems(itemsRes.items, req.group);
  const matchedMovieIds = [...new Set(cross.items.filter(i => i.inCatalog && i.localMovieId).map(i => i.localMovieId))];

  const targetTable = SANDBOX_MODE ? 'sandbox_lists' : 'lists';
  const itemsTable = SANDBOX_MODE ? 'sandbox_list_items' : 'list_items';
  const groupId = req.group?.id || 1;
  const slug = await uniqueSlug(db, title);

  const result = await db.run(
    `INSERT INTO ${targetTable} (title, description, created_by, slug, group_id, mdblist_id, mdblist_external) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    title, description, req.session.voter, slug, groupId, listId, external ? 1 : 0
  );
  const newListId = result.lastInsertRowid;

  if (matchedMovieIds.length > 0) {
    await db.transaction(async (tx) => {
      for (let i = 0; i < matchedMovieIds.length; i++) {
        await tx.run(
          `INSERT OR IGNORE INTO ${itemsTable} (list_id, movie_id, position) VALUES (?, ?, ?)`,
          newListId, matchedMovieIds[i], i
        );
      }
    });
  }

  let bulkStats = { addedCount: 0, linkedExistingCount: 0, skippedSeriesCount: 0 };
  if (importAllMissing) {
    const missingItems = cross.items.filter(i => !i.inCatalog);
    bulkStats = await bulkAddMissingMoviesToCatalogAndList(missingItems, newListId, itemsTable);
  }

  const countRow = await db.get(`SELECT COUNT(*) AS n FROM ${itemsTable} WHERE list_id = ?`, newListId);
  const created = await db.get(`SELECT * FROM ${targetTable} WHERE id = ?`, newListId);
  res.status(201).json({
    ...created,
    group_id: groupId,
    group_name: req.group?.name || 'The Originals',
    film_count: Number(countRow?.n ?? matchedMovieIds.length),
    totalInSource: cross.totalInSource,
    watchedCount: cross.watchedCount,
    addedMissingCount: bulkStats.addedCount,
    ignoredSeriesCount: (itemsRes.ignoredSeriesCount || 0) + (bulkStats.skippedSeriesCount || 0),
  });
}));

// GET /api/lists/:key/mdblist-progress — completion tracker & missing films for an MDBList-linked list
router.get('/:key/mdblist-progress', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (!list.mdblist_id) return res.json({ linked: false });

  const external = Boolean(list.mdblist_external);
  const itemsRes = await fetchMdbListListItems(list.mdblist_id, { limit: 250, external });
  if (!itemsRes.ok) return res.status(502).json({ error: itemsRes.error || 'Could not fetch MDBList items' });

  const listGroupId = getListGroupId(list);
  const listGroup = (req.group?.id === listGroupId) ? req.group : await getGroupWithMembers(listGroupId);
  const cross = await crossReferenceMdbListItems(itemsRes.items, listGroup);

  res.json({
    linked: true,
    mdblist_id: list.mdblist_id,
    mdblist_external: external,
    totalInSource: cross.totalInSource,
    matchedCount: cross.matchedCount,
    watchedCount: cross.watchedCount,
    ignoredSeriesCount: itemsRes.ignoredSeriesCount || 0,
    missing: cross.items.filter(i => !i.inCatalog),
  });
}));

// POST /api/lists/:key/sync-mdblist — dynamically refresh from MDBList & link newly matched catalog films
router.post('/:key/sync-mdblist', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }
  if (!list.mdblist_id) return res.status(400).json({ error: 'This list is not linked to an MDBList source' });

  const external = Boolean(list.mdblist_external);
  const itemsRes = await fetchMdbListListItems(list.mdblist_id, { limit: 250, fresh: true, external });
  if (!itemsRes.ok) return res.status(502).json({ error: itemsRes.error || 'Could not fetch MDBList items' });

  const listGroupId = getListGroupId(list);
  const listGroup = (req.group?.id === listGroupId) ? req.group : await getGroupWithMembers(listGroupId);
  const cross = await crossReferenceMdbListItems(itemsRes.items, listGroup);

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const existingItemRows = await db.all(`SELECT movie_id FROM ${itemsTable} WHERE list_id = ?`, list.id);
  const existingSet = new Set(existingItemRows.map(r => r.movie_id));

  const sourceMatchedSet = new Set(
    cross.items
      .filter(i => i.inCatalog && i.localMovieId)
      .map(i => i.localMovieId)
  );

  const newMatchedIds = [...sourceMatchedSet].filter(mid => !existingSet.has(mid));
  // Safety guard: only mirror removals when the source returned a non-empty list
  const removedIds = itemsRes.items.length > 0
    ? [...existingSet].filter(mid => !sourceMatchedSet.has(mid))
    : [];

  if (newMatchedIds.length > 0 || removedIds.length > 0) {
    const lastPosRow = await db.get(`SELECT MAX(position) AS pos FROM ${itemsTable} WHERE list_id = ?`, list.id);
    let nextPos = (lastPosRow?.pos ?? -1) + 1;
    await db.transaction(async (tx) => {
      for (const mid of removedIds) {
        await tx.run(`DELETE FROM ${itemsTable} WHERE list_id = ? AND movie_id = ?`, list.id, mid);
      }
      for (const mid of newMatchedIds) {
        await tx.run(
          `INSERT OR IGNORE INTO ${itemsTable} (list_id, movie_id, position) VALUES (?, ?, ?)`,
          list.id, mid, nextPos++
        );
      }
    });
  }

  res.json({
    ok: true,
    linkedNewCount: newMatchedIds.length,
    removedCount: removedIds.length,
    linked: true,
    mdblist_id: list.mdblist_id,
    totalInSource: cross.totalInSource,
    matchedCount: cross.matchedCount,
    watchedCount: cross.watchedCount,
    ignoredSeriesCount: itemsRes.ignoredSeriesCount || 0,
    missing: cross.items.filter(i => !i.inCatalog),
  });
}));

// POST /api/lists/:key/add-all-missing — mass-add all missing non-series films from linked MDBList to catalog & list
router.post('/:key/add-all-missing', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }
  if (!list.mdblist_id) return res.status(400).json({ error: 'This list is not linked to an MDBList source' });

  const external = Boolean(list.mdblist_external);
  const itemsRes = await fetchMdbListListItems(list.mdblist_id, { limit: 250, external });
  if (!itemsRes.ok) return res.status(502).json({ error: itemsRes.error || 'Could not fetch MDBList items' });

  const listGroupId = getListGroupId(list);
  const listGroup = (req.group?.id === listGroupId) ? req.group : await getGroupWithMembers(listGroupId);
  const cross = await crossReferenceMdbListItems(itemsRes.items, listGroup);
  const missingItems = cross.items.filter(i => !i.inCatalog);

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const stats = await bulkAddMissingMoviesToCatalogAndList(missingItems, list.id, itemsTable);

  res.status(201).json({
    ok: true,
    addedCount: stats.addedCount,
    linkedExistingCount: stats.linkedExistingCount,
    ignoredSeriesCount: (itemsRes.ignoredSeriesCount || 0) + (stats.skippedSeriesCount || 0),
  });
}));

// POST /api/lists/:key/add-external — create/find external film, optionally add to watchlist, and append to list
router.post('/:key/add-external', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }

  const { imdb_id, title, year, director, addToWatchlist = false } = req.body || {};
  if (!title && !imdb_id) return res.status(400).json({ error: 'title or imdb_id is required' });

  const groupId = getListGroupId(list);
  const movieId = await ensureMovieInCatalog({ imdb_id, title, year, director, watchlist: Boolean(addToWatchlist) }, groupId);

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const last = await db.get(`SELECT MAX(position) AS pos FROM ${itemsTable} WHERE list_id = ?`, list.id);
  await db.run(
    `INSERT OR IGNORE INTO ${itemsTable} (list_id, movie_id, position) VALUES (?, ?, ?)`,
    list.id, movieId, (last?.pos ?? -1) + 1
  );

  const movie = await db.get('SELECT * FROM movies WHERE id = ?', movieId);
  res.status(201).json({ movie: await enrichMovie(movie, { group: req.group }), movieId });
}));

// GET /api/lists/:key — the list plus its films, fully enriched with the list group's context
router.get('/:key', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });

  const listGroupId = getListGroupId(list);
  const listGroup = (req.group?.id === listGroupId) ? req.group : await getGroupWithMembers(listGroupId);

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const movies = await db.all(`
    SELECT m.* FROM ${itemsTable} li
    JOIN movies m ON m.id = li.movie_id
    WHERE li.list_id = ?
    ORDER BY li.position, li.id
  `, list.id);

  res.json({
    ...list,
    group_id: listGroupId,
    group_name: listGroup?.name || 'The Originals',
    films: await enrichMoviesBatch(movies, { group: listGroup })
  });
}));

// POST /api/lists
router.post('/', ah(async (req, res) => {
  const title = cleanTitle(req.body.title);
  if (!title) return res.status(400).json({ error: 'Title is required' });

  const targetTable = SANDBOX_MODE ? 'sandbox_lists' : 'lists';
  const groupId = req.group?.id || 1;
  const result = await db.run(
    `INSERT INTO ${targetTable} (title, description, created_by, slug, group_id) VALUES (?, ?, ?, ?, ?)`,
    title, cleanDescription(req.body.description), req.session.voter, await uniqueSlug(db, title), groupId
  );
  const list = await db.get(`SELECT * FROM ${targetTable} WHERE id = ?`, result.lastInsertRowid);
  res.status(201).json({
    ...list,
    group_id: groupId,
    group_name: req.group?.name || 'The Originals',
    film_count: 0
  });
}));

// PATCH /api/lists/:key — rename / re-describe
router.patch('/:key', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Editing production lists is disabled in sandbox mode.' });
  }
  if (!await canEditList(req, list)) return res.status(403).json({ error: 'Only the list creator or club admin can edit this list' });

  const title = req.body.title !== undefined ? cleanTitle(req.body.title) : list.title;
  if (!title) return res.status(400).json({ error: 'Title is required' });
  const description = req.body.description !== undefined
    ? cleanDescription(req.body.description)
    : list.description;

  const isSandboxList = SANDBOX_MODE && (list.id >= 1000000);
  const listsTable = isSandboxList ? 'sandbox_lists' : 'lists';
  const aliasTable = isSandboxList ? 'sandbox_list_slug_aliases' : 'list_slug_aliases';

  // A rename re-slugs the list so the URL keeps matching the name on screen,
  // and parks the outgoing slug as an alias so links already shared still land
  // here. The alias table doubles as the "don't reuse this" record, so a later
  // list can't claim a slug that still points somewhere.
  let slug = list.slug;
  if (title !== list.title) {
    slug = await uniqueSlug(db, title, list.id);
    if (slug !== list.slug) {
      await db.transaction(async tx => {
        // This list may be reclaiming a slug it parked in an earlier rename.
        await tx.run(`DELETE FROM ${aliasTable} WHERE slug = ?`, slug);
        if (list.slug) {
          await tx.run(`INSERT OR REPLACE INTO ${aliasTable} (slug, list_id) VALUES (?, ?)`, list.slug, list.id);
        }
        await tx.run(`UPDATE ${listsTable} SET slug = ? WHERE id = ?`, slug, list.id);
      });
    }
  }

  await db.run(`UPDATE ${listsTable} SET title = ?, description = ? WHERE id = ?`, title, description, list.id);
  const updated = await db.get(`SELECT * FROM ${listsTable} WHERE id = ?`, list.id);
  res.json({
    ...updated,
    group_id: updated.group_id || 1
  });
}));

// DELETE /api/lists/:key — items and slug aliases cascade, films themselves are never touched
router.delete('/:key', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Deleting production lists is disabled in sandbox mode.' });
  }
  if (!await canEditList(req, list)) return res.status(403).json({ error: 'Only the list creator or club admin can delete this list' });

  if (SANDBOX_MODE && list.id >= 1000000) {
    await db.transaction(async tx => {
      await tx.run('DELETE FROM sandbox_list_items WHERE list_id = ?', list.id);
      await tx.run('DELETE FROM sandbox_list_slug_aliases WHERE list_id = ?', list.id);
      await tx.run('DELETE FROM sandbox_lists WHERE id = ?', list.id);
    });
  } else {
    await db.run('DELETE FROM lists WHERE id = ?', list.id);
  }
  res.status(204).end();
}));

// POST /api/lists/:key/items { movie_id } — append (idempotent)
router.post('/:key/items', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }

  const movieId = parseInt(req.body.movie_id, 10);
  if (!Number.isInteger(movieId)) return res.status(400).json({ error: 'movie_id is required' });
  const movie = await db.get('SELECT id FROM movies WHERE id = ?', movieId);
  if (!movie) return res.status(404).json({ error: 'Film not found' });

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const last = await db.get(`SELECT MAX(position) AS pos FROM ${itemsTable} WHERE list_id = ?`, list.id);
  await db.run(
    `INSERT OR IGNORE INTO ${itemsTable} (list_id, movie_id, position) VALUES (?, ?, ?)`,
    list.id, movieId, (last?.pos ?? -1) + 1
  );

  const count = await db.get(`SELECT COUNT(*) AS n FROM ${itemsTable} WHERE list_id = ?`, list.id);
  res.status(201).json({ film_count: Number(count.n) });
}));

// DELETE /api/lists/:key/items/:movieId
router.delete('/:key/items/:movieId', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  const result = await db.run(
    `DELETE FROM ${itemsTable} WHERE list_id = ? AND movie_id = ?`,
    list.id, req.params.movieId
  );
  if (result.changes === 0) return res.status(404).json({ error: 'Not on this list' });
  res.status(204).end();
}));

// PUT /api/lists/:key/items { order: [movieId, ...] } — manual reorder
router.put('/:key/items', ah(async (req, res) => {
  const list = await findList(req.params.key);
  if (!list) return res.status(404).json({ error: 'Not found' });
  if (!await userCanAccessList(req, list)) return res.status(404).json({ error: 'Not found' });
  if (SANDBOX_MODE && list.id < 1000000) {
    return res.status(403).json({ error: 'Modifying production lists is disabled in sandbox mode.' });
  }

  const order = Array.isArray(req.body.order) ? req.body.order : null;
  if (!order) return res.status(400).json({ error: 'order must be an array of movie ids' });

  const itemsTable = (SANDBOX_MODE && list.id >= 1000000) ? 'sandbox_list_items' : 'list_items';
  await db.transaction(async tx => {
    for (let i = 0; i < order.length; i++) {
      await tx.run(
        `UPDATE ${itemsTable} SET position = ? WHERE list_id = ? AND movie_id = ?`,
        i, list.id, order[i]
      );
    }
  });
  res.status(204).end();
}));

module.exports = router;
