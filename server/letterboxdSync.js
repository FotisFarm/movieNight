// Background worker and scheduler for daily Letterboxd rating synchronization.
//
// Highlights:
// - Paced requests (1.5s delay) to be respectful to network and services.
// - Resumable: tracks `letterboxd_updated_at` per film so restarts never re-check already synced films.
// - Decoy protection: strictly validates against Letterboxd's anti-scraping 3.43 placeholder,
//   ensuring real catalog ratings are never overwritten by automated honeypots.
// - Admin monitorable: exposes real-time status and manual trigger endpoints.

const db = require('./db');
const {
  fetchLetterboxdRatingDetailed,
  fetchLetterboxdBatchFromMdbList,
  persistMdbListMetadata,
  getMdbListApiKey,
  DECOY_RATING,
} = require('./letterboxd');

const DELAY_BETWEEN_REQUESTS_MS = 1500;
const BATCH_CHUNK_SIZE = 100;
const BATCH_DELAY_MS = 400;
const SYNC_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours
const CHECK_SCHEDULE_INTERVAL_MS = 60 * 60 * 1000; // Check hourly

let isRunning = false;
let abortRequested = false;
let schedulerTimer = null;
let lastRunInfo = {
  startedAt: null,
  finishedAt: null,
  totalChecked: 0,
  updatedCount: 0,
  decoysBlocked: 0,
  cloudflareBlocked: 0,
  skippedCount: 0,
  errorsCount: 0,
  status: 'idle'
};

let currentProgress = {
  current: 0,
  total: 0,
  movieTitle: null,
  percent: 0
};

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getSyncStatus() {
  return {
    isRunning,
    currentProgress: isRunning ? currentProgress : null,
    lastRun: lastRunInfo,
    config: {
      delayMs: DELAY_BETWEEN_REQUESTS_MS,
      intervalHours: 24,
      autoSchedulerEnabled: process.env.ENABLE_LETTERBOXD_AUTO_SYNC === 'true',
      provider: getMdbListApiKey() ? 'mdblist' : 'letterboxd-html',
    }
  };
}

function stopLetterboxdSync() {
  if (isRunning) {
    abortRequested = true;
    return { ok: true, message: 'Sync abortion requested' };
  }
  return { ok: false, message: 'No sync in progress' };
}

async function runLetterboxdSync({ forceAll = false } = {}) {
  if (isRunning) {
    return { ok: false, message: 'Letterboxd sync is already running', status: getSyncStatus() };
  }

  isRunning = true;
  abortRequested = false;

  const startedAt = new Date().toISOString();
  lastRunInfo = {
    startedAt,
    finishedAt: null,
    totalChecked: 0,
    updatedCount: 0,
    decoysBlocked: 0,
    cloudflareBlocked: 0,
    skippedCount: 0,
    errorsCount: 0,
    status: 'running'
  };

  try {
    let query = `
      SELECT id, title, imdb_id, letterboxd_rating, letterboxd_updated_at
      FROM movies
      WHERE imdb_id IS NOT NULL AND imdb_id != ''
    `;

    if (!forceAll) {
      query += ` AND (letterboxd_updated_at IS NULL OR letterboxd_updated_at < datetime('now', '-23 hours'))`;
    }

    query += ` ORDER BY COALESCE(letterboxd_updated_at, '1970-01-01') ASC`;

    const movies = await db.all(query);
    const total = movies.length;

    const useMdbListBatch = Boolean(getMdbListApiKey());
    console.log(`[letterboxd-sync] Starting sync for ${total} movies (forceAll=${forceAll}, provider=${useMdbListBatch ? 'mdblist-batch' : 'letterboxd-html'})`);

    currentProgress = {
      current: 0,
      total,
      movieTitle: null,
      percent: 0
    };

    if (useMdbListBatch) {
      for (let start = 0; start < total; start += BATCH_CHUNK_SIZE) {
        if (abortRequested) {
          console.log('[letterboxd-sync] Abort requested. Halting sync.');
          lastRunInfo.status = 'aborted';
          break;
        }

        const chunk = movies.slice(start, start + BATCH_CHUNK_SIZE);
        currentProgress = {
          current: Math.min(start + chunk.length, total),
          total,
          movieTitle: `Batch ${Math.floor(start / BATCH_CHUNK_SIZE) + 1} (${chunk[0]?.title}…)`,
          percent: total > 0 ? Math.round((Math.min(start + chunk.length, total) / total) * 100) : 100,
        };

        const batchRes = await fetchLetterboxdBatchFromMdbList(chunk.map(m => m.imdb_id));
        if (!batchRes.ok) {
          console.warn(`[letterboxd-sync] MDBList batch error (${batchRes.status}, HTTP ${batchRes.httpStatus || 0})`);
          if (batchRes.status === 'rate_limited') {
            lastRunInfo.errorsCount += chunk.length;
            lastRunInfo.error = 'MDBList daily quota reached — resets at 02:00 EET';
            break;
          }
          lastRunInfo.errorsCount += chunk.length;
          continue;
        }

        const skippedIds = [];
        const updatesToPersist = [];

        for (const movie of chunk) {
          const cleanImdb = String(movie.imdb_id || '').trim();
          const entry = batchRes.map.get(cleanImdb);
          if (entry && entry.metadata) {
            const ratingChanged = entry.rating != null && entry.rating !== movie.letterboxd_rating;
            updatesToPersist.push({ movie, entry, ratingChanged });
          } else {
            skippedIds.push(movie.id);
          }
          lastRunInfo.totalChecked++;
        }

        if (updatesToPersist.length > 0) {
          await db.transaction(async (tx) => {
            for (const { movie, entry, ratingChanged } of updatesToPersist) {
              await persistMdbListMetadata(tx, movie.id, entry.metadata, { stampTimestamp: true });
              if (ratingChanged || entry.metadata.country || entry.metadata.rt_critics != null || entry.metadata.metacritic != null) {
                lastRunInfo.updatedCount++;
              } else {
                lastRunInfo.skippedCount++;
              }
            }
          });
        }

        if (skippedIds.length > 0) {
          const ph = skippedIds.map(() => '?').join(',');
          await db.run(
            `UPDATE movies SET letterboxd_updated_at = datetime('now') WHERE id IN (${ph})`,
            ...skippedIds
          );
          lastRunInfo.skippedCount += skippedIds.length;
        }

        if (start + BATCH_CHUNK_SIZE < total && !abortRequested) {
          await sleep(BATCH_DELAY_MS);
        }
      }
    } else {
      for (let i = 0; i < total; i++) {
        if (abortRequested) {
          console.log('[letterboxd-sync] Abort requested. Halting sync.');
          lastRunInfo.status = 'aborted';
          break;
        }

        const movie = movies[i];
        currentProgress.current = i + 1;
        currentProgress.movieTitle = movie.title;
        currentProgress.percent = total > 0 ? Math.round(((i + 1) / total) * 100) : 100;

        try {
          const res = await fetchLetterboxdRatingDetailed(movie.imdb_id);
          const liveScore = res.status === 'ok' ? res.rating : null;

          if (liveScore != null) {
            if (liveScore !== movie.letterboxd_rating) {
              await db.run(
                "UPDATE movies SET letterboxd_rating = ?, letterboxd_updated_at = datetime('now') WHERE id = ?",
                liveScore, movie.id
              );
              lastRunInfo.updatedCount++;
              console.log(`[letterboxd-sync] [${i + 1}/${total}] Updated "${movie.title}" (${movie.imdb_id}): ${movie.letterboxd_rating} -> ${liveScore}`);
            } else {
              await db.run(
                "UPDATE movies SET letterboxd_updated_at = datetime('now') WHERE id = ?",
                movie.id
              );
              lastRunInfo.skippedCount++;
            }
          } else if (res.status === 'decoy') {
            lastRunInfo.decoysBlocked++;
          } else if (res.status === 'blocked') {
            lastRunInfo.cloudflareBlocked++;
          } else {
            lastRunInfo.errorsCount++;
          }

          lastRunInfo.totalChecked++;
        } catch (err) {
          console.warn(`[letterboxd-sync] Error on "${movie.title}":`, err.message);
          lastRunInfo.errorsCount++;
        }

        if (i < total - 1 && !abortRequested) {
          await sleep(DELAY_BETWEEN_REQUESTS_MS);
        }
      }
    }

    if (lastRunInfo.status !== 'aborted') {
      lastRunInfo.status = 'completed';
    }
  } catch (err) {
    console.error('[letterboxd-sync] Fatal sync error:', err);
    lastRunInfo.status = 'error';
    lastRunInfo.error = err.message;
  } finally {
    lastRunInfo.finishedAt = new Date().toISOString();
    isRunning = false;
    currentProgress = { current: 0, total: 0, movieTitle: null, percent: 0 };
    console.log(`[letterboxd-sync] Sync finished: checked=${lastRunInfo.totalChecked}, updated=${lastRunInfo.updatedCount}, decoysBlocked=${lastRunInfo.decoysBlocked}, cloudflareBlocked=${lastRunInfo.cloudflareBlocked}, errors=${lastRunInfo.errorsCount}`);
  }

  return { ok: true, stats: lastRunInfo };
}

function startLetterboxdSyncScheduler() {
  if (schedulerTimer) return;

  console.log('[letterboxd-sync] Scheduler initialized. Checking daily intervals...');

  // Wait 3 minutes after server boots before the first check
  setTimeout(async () => {
    try {
      const pending = await db.get(`
        SELECT COUNT(*) AS c
        FROM movies
        WHERE imdb_id IS NOT NULL AND imdb_id != ''
          AND (letterboxd_updated_at IS NULL OR letterboxd_updated_at < datetime('now', '-23 hours'))
      `);

      if (pending?.c > 0 && !isRunning) {
        console.log(`[letterboxd-sync] Found ${pending.c} movies due for daily Letterboxd check. Running sync...`);
        runLetterboxdSync().catch(err => console.error('[letterboxd-sync] Sync failed:', err));
      }
    } catch (e) {
      console.warn('[letterboxd-sync] Initial schedule check notice:', e.message);
    }
  }, 3 * 60 * 1000);

  // Hourly recurring check
  schedulerTimer = setInterval(async () => {
    try {
      if (isRunning) return;

      const pending = await db.get(`
        SELECT COUNT(*) AS c
        FROM movies
        WHERE imdb_id IS NOT NULL AND imdb_id != ''
          AND (letterboxd_updated_at IS NULL OR letterboxd_updated_at < datetime('now', '-23 hours'))
      `);

      if (pending?.c > 0) {
        console.log(`[letterboxd-sync] Hourly check: ${pending.c} movies due for sync. Launching background task...`);
        runLetterboxdSync().catch(err => console.error('[letterboxd-sync] Background sync error:', err));
      }
    } catch (e) {
      console.warn('[letterboxd-sync] Hourly check notice:', e.message);
    }
  }, CHECK_SCHEDULE_INTERVAL_MS);

  if (schedulerTimer.unref) schedulerTimer.unref();
}

module.exports = {
  getSyncStatus,
  runLetterboxdSync,
  stopLetterboxdSync,
  startLetterboxdSyncScheduler
};
