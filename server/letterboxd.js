// Letterboxd rating resolver.
//
// Primary source (when MDBLIST_API_KEY is configured):
//   MDBList REST API (https://api.mdblist.com) — official JSON API with single-movie
//   and batch endpoints, no Cloudflare scraping blocks, 1,000 req/day on free tier.
//   Note on MDBList scale quirk:
//   - Single GET /imdb/movie/{id} returns ratings[letterboxd].value on a 0–5 star scale (e.g. 4.2).
//   - Batch POST /imdb/movie/     returns ratings[letterboxd].value on a 0–10 scale (e.g. 8.4 -> 4.2).
//   We normalize both strictly to the 5-star scale (0–5, 2 decimal places).
//
// Fallback (when MDBLIST_API_KEY is unset):
//   Direct Letterboxd HTML lookup via /imdb/{imdb_id}/ with strict 3.43 decoy guard.
const https = require('https');
const { fetchWikidataBatchFilmInfo } = require('./wikidata');

const DECOY_RATING = 3.43;

function extractTmdbRelativePath(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  const s = urlStr.trim();
  if (/^\/[^/]+\.(jpg|jpeg|png|webp)$/i.test(s)) return s;
  const m = s.match(/image\.tmdb\.org\/t\/p\/[^/]+(\/[^/?#]+)/i);
  return m ? m[1] : null;
}

function getMdbListApiKey() {
  return (process.env.MDBLIST_API_KEY || '').trim();
}

function mdblistRequest(method, reqPath, bodyObj = null) {
  return new Promise((resolve) => {
    const body = bodyObj ? JSON.stringify(bodyObj) : null;
    const req = https.request({
      hostname: 'api.mdblist.com',
      path: reqPath,
      method,
      headers: {
        'Accept': 'application/json',
        ...(body ? {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
        } : {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        const remaining = res.headers['x-ratelimit-remaining'] != null
          ? Number(res.headers['x-ratelimit-remaining'])
          : null;
        const limit = res.headers['x-ratelimit-limit'] != null
          ? Number(res.headers['x-ratelimit-limit'])
          : null;
        let json = null;
        try { json = JSON.parse(data); } catch (_) {}
        resolve({ statusCode: res.statusCode, json, remaining, limit });
      });
    });

    req.on('error', () => resolve({ statusCode: 0, json: null, remaining: null, limit: null }));
    req.setTimeout(12000, () => {
      req.destroy();
      resolve({ statusCode: 0, json: null, remaining: null, limit: null });
    });

    if (body) req.write(body);
    req.end();
  });
}

function extractMdbListLetterboxd(item, { isBatch = false } = {}) {
  if (!item || !Array.isArray(item.ratings)) return null;
  const lb = item.ratings.find(r => r && r.source === 'letterboxd');
  if (!lb) return null;

  let starRating = null;
  if (typeof lb.value === 'number' && !isNaN(lb.value) && lb.value > 0) {
    starRating = isBatch ? lb.value / 2 : lb.value;
  } else if (typeof lb.score === 'number' && !isNaN(lb.score) && lb.score > 0) {
    starRating = lb.score / 20;
  }

  if (starRating == null || starRating <= 0 || starRating > 5) return null;
  const rounded = Math.round(starRating * 100) / 100;
  return {
    rating: rounded,
    votes: typeof lb.votes === 'number' ? lb.votes : null,
    url: lb.url || null,
  };
}

function extractMdbListMetadata(item, { isBatch = false } = {}) {
  if (!item || typeof item !== 'object') return null;
  const ratings = Array.isArray(item.ratings) ? item.ratings : [];
  const findRating = (src) => ratings.find(r => r && r.source === src);

  const lb = extractMdbListLetterboxd(item, { isBatch });

  const imdbObj = findRating('imdb');
  const imdbRating = (imdbObj && typeof imdbObj.value === 'number' && !isNaN(imdbObj.value) && imdbObj.value > 0 && imdbObj.value <= 10)
    ? Math.round(imdbObj.value * 10) / 10
    : null;
  const imdbVotes = (imdbObj && typeof imdbObj.votes === 'number' && !isNaN(imdbObj.votes) && imdbObj.votes > 0)
    ? Math.round(imdbObj.votes)
    : null;

  const rtObj = findRating('tomatoes');
  const rtCritics = (rtObj && typeof rtObj.value === 'number' && !isNaN(rtObj.value) && rtObj.value >= 0 && rtObj.value <= 100)
    ? Math.round(rtObj.value)
    : null;

  const popObj = findRating('popcorn');
  const rtAudience = (popObj && typeof popObj.value === 'number' && !isNaN(popObj.value) && popObj.value >= 0 && popObj.value <= 100)
    ? Math.round(popObj.value)
    : null;

  const mcObj = findRating('metacritic');
  const metacritic = (mcObj && typeof mcObj.value === 'number' && !isNaN(mcObj.value) && mcObj.value >= 0 && mcObj.value <= 100)
    ? Math.round(mcObj.value)
    : null;

  const reObj = findRating('rogerebert');
  const rogerEbertRating = (reObj && typeof reObj.value === 'number' && !isNaN(reObj.value) && reObj.value > 0 && reObj.value <= 4)
    ? Math.round(reObj.value * 10) / 10
    : null;
  const rogerEbertUrl = (reObj && typeof reObj.url === 'string' && reObj.url.trim())
    ? reObj.url.trim().slice(0, 160)
    : null;

  const malObj = findRating('myanimelist');
  const malRating = (malObj && typeof malObj.value === 'number' && !isNaN(malObj.value) && malObj.value > 0 && malObj.value <= 10)
    ? Math.round(malObj.value * 100) / 100
    : null;

  const mdblistScore = (typeof item.score_average === 'number' && !isNaN(item.score_average) && item.score_average > 0)
    ? Math.round(item.score_average)
    : ((typeof item.score === 'number' && !isNaN(item.score) && item.score > 0) ? Math.round(item.score) : null);

  const country = (typeof item.country === 'string' && item.country.trim())
    ? item.country.trim().toUpperCase().slice(0, 8)
    : null;

  const rawLang = (typeof item.spoken_language === 'string' && item.spoken_language.trim())
    ? item.spoken_language.trim()
    : ((typeof item.language === 'string' && item.language.trim()) ? item.language.trim() : null);
  const language = rawLang ? rawLang.toLowerCase().slice(0, 12) : null;

  const awards = (typeof item.awards === 'string' && item.awards.trim())
    ? item.awards.trim()
    : null;

  const budget = (typeof item.budget === 'number' && !isNaN(item.budget) && item.budget > 0)
    ? Math.round(item.budget)
    : null;

  const revenue = (typeof item.revenue === 'number' && !isNaN(item.revenue) && item.revenue > 0)
    ? Math.round(item.revenue)
    : null;

  const studioNames = Array.isArray(item.production_companies)
    ? [...new Set(item.production_companies
        .map(c => (typeof c === 'string' ? c : c?.name))
        .map(s => (s ? String(s).trim() : ''))
        .filter(Boolean))].slice(0, 5)
    : [];
  const studios = studioNames.length > 0 ? studioNames : null;

  const releasedDigital = (typeof item.released_digital === 'string' && /^\d{4}-\d{2}-\d{2}/.test(item.released_digital.trim()))
    ? item.released_digital.trim().slice(0, 10)
    : null;

  const certification = (typeof item.certification === 'string' && item.certification.trim())
    ? item.certification.trim().slice(0, 24)
    : null;

  return {
    letterboxd_rating: lb ? lb.rating : null,
    letterboxd_votes: lb && lb.votes > 0 ? Math.round(lb.votes) : null,
    imdb_rating: imdbRating,
    imdb_votes: imdbVotes,
    rt_critics: rtCritics,
    rt_audience: rtAudience,
    metacritic,
    rogerebert_rating: rogerEbertRating,
    rogerebert_url: rogerEbertUrl,
    myanimelist_rating: malRating,
    mdblist_score: mdblistScore,
    country,
    language,
    awards,
    budget,
    revenue,
    studios,
    released_digital: releasedDigital,
    certification,
  };
}

async function persistMdbListMetadata(db, movieId, meta, { stampTimestamp = true } = {}) {
  if (!meta) return false;
  const sets = [];
  const params = [];

  const add = (col, val) => {
    if (val !== null && val !== undefined) {
      sets.push(`${col} = ?`);
      params.push(val);
    }
  };

  add('letterboxd_rating', meta.letterboxd_rating);
  add('letterboxd_votes', meta.letterboxd_votes);
  add('imdb_rating', meta.imdb_rating);
  add('imdb_votes', meta.imdb_votes);
  add('rt_critics', meta.rt_critics);
  add('rt_audience', meta.rt_audience);
  add('metacritic', meta.metacritic);
  add('rogerebert_rating', meta.rogerebert_rating);
  add('rogerebert_url', meta.rogerebert_url);
  add('myanimelist_rating', meta.myanimelist_rating);
  add('mdblist_score', meta.mdblist_score);
  add('country', meta.country);
  add('language', meta.language);
  add('awards', meta.awards);
  add('budget', meta.budget);
  add('revenue', meta.revenue);
  add('studios', meta.studios ? JSON.stringify(meta.studios) : null);
  add('released_digital', meta.released_digital);
  add('certification', meta.certification);

  if (stampTimestamp) {
    sets.push("letterboxd_updated_at = datetime('now')");
  }

  if (sets.length === 0) return false;
  params.push(movieId);
  await db.run(`UPDATE movies SET ${sets.join(', ')} WHERE id = ?`, ...params);
  return true;
}

async function fetchLetterboxdFromMdbList(imdbId) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { rating: null, status: 'no_api_key', source: 'mdblist', metadata: null };
  const cleanId = String(imdbId || '').trim();
  if (!cleanId) return { rating: null, status: 'invalid_id', source: 'mdblist', metadata: null };

  const res = await mdblistRequest('GET', `/imdb/movie/${encodeURIComponent(cleanId)}?apikey=${encodeURIComponent(apiKey)}`);

  if (res.statusCode === 429) {
    return { rating: null, status: 'rate_limited', httpStatus: 429, source: 'mdblist', metadata: null, remaining: res.remaining, limit: res.limit };
  }
  if (res.statusCode === 401 || res.statusCode === 403) {
    return { rating: null, status: 'auth_error', httpStatus: res.statusCode, source: 'mdblist', metadata: null };
  }
  if (res.statusCode === 404) {
    return { rating: null, status: 'not_found', httpStatus: 404, source: 'mdblist', metadata: null, remaining: res.remaining, limit: res.limit };
  }
  if (res.statusCode !== 200 || !res.json) {
    return { rating: null, status: 'error', httpStatus: res.statusCode, source: 'mdblist', metadata: null };
  }

  const metadata = extractMdbListMetadata(res.json, { isBatch: false });
  if (!metadata || metadata.letterboxd_rating == null) {
    const hasOtherMeta = Boolean(metadata && (metadata.rt_critics != null || metadata.metacritic != null || metadata.country || metadata.awards || metadata.released_digital));
    return {
      rating: null,
      status: hasOtherMeta ? 'partial' : 'not_found',
      httpStatus: 200,
      source: 'mdblist',
      metadata,
      remaining: res.remaining,
      limit: res.limit,
    };
  }

  return {
    rating: metadata.letterboxd_rating,
    votes: metadata.letterboxd_votes,
    status: 'ok',
    httpStatus: 200,
    source: 'mdblist',
    metadata,
    remaining: res.remaining,
    limit: res.limit,
  };
}

async function fetchLetterboxdBatchFromMdbList(imdbIds) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { ok: false, status: 'no_api_key', map: new Map() };

  const cleanIds = [...new Set(
    (imdbIds || []).map(id => String(id || '').trim()).filter(Boolean)
  )];
  if (cleanIds.length === 0) return { ok: true, status: 'ok', map: new Map() };

  const res = await mdblistRequest('POST', `/imdb/movie/?apikey=${encodeURIComponent(apiKey)}`, {
    ids: cleanIds,
  });

  if (res.statusCode === 429) {
    return { ok: false, status: 'rate_limited', httpStatus: 429, map: new Map(), remaining: res.remaining, limit: res.limit };
  }
  if (res.statusCode === 401 || res.statusCode === 403) {
    return { ok: false, status: 'auth_error', httpStatus: res.statusCode, map: new Map() };
  }
  if (res.statusCode !== 200 || !Array.isArray(res.json)) {
    return { ok: false, status: 'error', httpStatus: res.statusCode, map: new Map() };
  }

  const map = new Map();
  for (const item of res.json) {
    const imdb = item?.ids?.imdb || item?.imdbid;
    if (!imdb) continue;
    const meta = extractMdbListMetadata(item, { isBatch: true });
    if (meta) {
      map.set(String(imdb).trim(), {
        rating: meta.letterboxd_rating,
        votes: meta.letterboxd_votes,
        title: typeof item.title === 'string' ? item.title.trim() : null,
        year: item.year != null ? String(item.year).slice(0, 4) : null,
        runtime: typeof item.runtime === 'number' && item.runtime > 0 ? Math.round(item.runtime) : null,
        type: typeof item.type === 'string' ? item.type.toLowerCase().trim() : null,
        poster_path: extractTmdbRelativePath(item.poster),
        backdrop_path: extractTmdbRelativePath(item.backdrop),
        tmdb_id: item.ids?.tmdb || null,
        metadata: meta,
      });
    }
  }

  return {
    ok: true,
    status: 'ok',
    httpStatus: 200,
    map,
    remaining: res.remaining,
    limit: res.limit,
  };
}

function fetchLetterboxdRatingHtmlDetailed(imdbId) {
  if (!imdbId) return Promise.resolve({ rating: null, status: 'invalid_id', source: 'letterboxd' });
  const cleanId = String(imdbId).trim();
  if (!cleanId) return Promise.resolve({ rating: null, status: 'invalid_id', source: 'letterboxd' });

  return new Promise((resolve) => {
    function doReq(urlStr, redirects = 0) {
      if (redirects > 3) return resolve({ rating: null, status: 'error', source: 'letterboxd' });
      let url;
      try {
        url = new URL(urlStr, 'https://letterboxd.com');
      } catch {
        return resolve({ rating: null, status: 'error', source: 'letterboxd' });
      }

      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5',
        },
      };

      const req = https.get(options, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return doReq(res.headers.location, redirects + 1);
        }
        if (res.statusCode === 403 || res.statusCode === 429 || res.statusCode === 503) {
          res.resume();
          return resolve({ rating: null, status: 'blocked', httpStatus: res.statusCode, source: 'letterboxd' });
        }
        if (res.statusCode === 404) {
          res.resume();
          return resolve({ rating: null, status: 'not_found', httpStatus: 404, source: 'letterboxd' });
        }
        if (res.statusCode !== 200) {
          res.resume();
          return resolve({ rating: null, status: 'error', httpStatus: res.statusCode, source: 'letterboxd' });
        }

        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          const m = data.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
          if (m) {
            try {
              const clean = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
              const json = JSON.parse(clean);
              const val = json.aggregateRating?.ratingValue;
              if (typeof val === 'number' && !isNaN(val)) {
                const rounded = Math.round(val * 100) / 100;
                // Reject known anti-scraping decoy
                if (rounded === DECOY_RATING) {
                  return resolve({ rating: null, status: 'decoy', httpStatus: 200, source: 'letterboxd' });
                }
                return resolve({ rating: rounded, status: 'ok', httpStatus: 200, source: 'letterboxd' });
              }
            } catch (_) {}
          }
          if (/cf-challenge|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(data)) {
            return resolve({ rating: null, status: 'blocked', httpStatus: 200, source: 'letterboxd' });
          }
          resolve({ rating: null, status: 'not_found', httpStatus: 200, source: 'letterboxd' });
        });
      });

      req.on('error', () => resolve({ rating: null, status: 'error', source: 'letterboxd' }));
      req.setTimeout(8000, () => {
        req.destroy();
        resolve({ rating: null, status: 'error', source: 'letterboxd' });
      });
    }

    doReq(`https://letterboxd.com/imdb/${encodeURIComponent(cleanId)}/`);
  });
}

async function fetchLetterboxdRatingDetailed(imdbId) {
  if (!imdbId || !String(imdbId).trim()) {
    return { rating: null, status: 'invalid_id' };
  }
  if (getMdbListApiKey()) {
    return fetchLetterboxdFromMdbList(imdbId);
  }
  return fetchLetterboxdRatingHtmlDetailed(imdbId);
}

async function fetchLetterboxdRating(imdbId) {
  const result = await fetchLetterboxdRatingDetailed(imdbId);
  return result.rating;
}

// ── MDBList Curated Lists API helpers ──
const topListsCache = { data: null, cachedAt: 0 };
const listItemsCache = new Map();
const LIST_CACHE_TTL = 30 * 60 * 1000; // 30 minutes

function normalizeMdbListSummary(l, { isExternal = false } = {}) {
  if (!l || !l.id) return null;
  const mt = String(l.mediatype || '').toLowerCase().trim();
  if (mt === 'show' || mt === 'series' || mt === 'tv') return null;
  const movieCount = l.movies != null ? Number(l.movies) : Number(l.items ?? 0);
  if (!isExternal && movieCount <= 0) return null;
  return {
    id: Number(l.id),
    name: String(l.name || l.title || `List #${l.id}`).trim(),
    slug: l.slug || '',
    description: String(l.description || '').trim(),
    user_name: l.user_name || '',
    movies: movieCount,
    shows: Number(l.shows ?? 0),
    likes: Number(l.likes ?? 0),
    dynamic: Boolean(l.dynamic || isExternal),
    external: Boolean(isExternal || l.external),
    source: l.source || '',
    url: l.url || '',
  };
}

async function fetchMdbListUserLists() {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { ok: false, error: 'MDBLIST_API_KEY is not configured', lists: [] };

  const [ownRes, extRes] = await Promise.all([
    mdblistRequest('GET', `/lists/user?apikey=${encodeURIComponent(apiKey)}`),
    mdblistRequest('GET', `/external/lists/user?apikey=${encodeURIComponent(apiKey)}`),
  ]);

  if (ownRes.statusCode !== 200 && extRes.statusCode !== 200) {
    return { ok: false, error: `MDBList returned HTTP ${ownRes.statusCode || extRes.statusCode || 0}`, lists: [] };
  }

  const byKey = new Map();
  if (ownRes.statusCode === 200 && Array.isArray(ownRes.json)) {
    for (const raw of ownRes.json) {
      const norm = normalizeMdbListSummary(raw, { isExternal: false });
      if (norm) byKey.set(`own:${norm.id}`, norm);
    }
  }
  if (extRes.statusCode === 200 && Array.isArray(extRes.json)) {
    for (const raw of extRes.json) {
      const norm = normalizeMdbListSummary(raw, { isExternal: true });
      if (norm) byKey.set(`ext:${norm.id}`, norm);
    }
  }

  return { ok: true, lists: [...byKey.values()] };
}

async function fetchMdbListListByUserSlug(username, slug) {
  const apiKey = getMdbListApiKey();
  if (!apiKey || !username || !slug) return null;
  const res = await mdblistRequest(
    'GET',
    `/lists/${encodeURIComponent(username)}/${encodeURIComponent(slug)}?apikey=${encodeURIComponent(apiKey)}`
  );
  if (res.statusCode !== 200 || !res.json) return null;
  const raw = Array.isArray(res.json) ? res.json[0] : res.json;
  return normalizeMdbListSummary(raw);
}

async function fetchMdbListTopLists() {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { ok: false, error: 'MDBLIST_API_KEY is not configured', lists: [] };

  if (topListsCache.data && (Date.now() - topListsCache.cachedAt < LIST_CACHE_TTL)) {
    return { ok: true, lists: topListsCache.data };
  }

  const res = await mdblistRequest('GET', `/lists/top?apikey=${encodeURIComponent(apiKey)}`);
  if (res.statusCode !== 200 || !Array.isArray(res.json)) {
    return { ok: false, error: `MDBList returned HTTP ${res.statusCode || 0}`, lists: [] };
  }

  const lists = res.json
    .map(normalizeMdbListSummary)
    .filter(Boolean)
    .sort((a, b) => b.likes - a.likes);

  topListsCache.data = lists;
  topListsCache.cachedAt = Date.now();
  return { ok: true, lists };
}

async function searchMdbListLists(query) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { ok: false, error: 'MDBLIST_API_KEY is not configured', lists: [] };
  const q = String(query || '').trim();
  if (!q) return fetchMdbListTopLists();

  const res = await mdblistRequest('GET', `/lists/search?query=${encodeURIComponent(q)}&apikey=${encodeURIComponent(apiKey)}`);
  if (res.statusCode !== 200 || !Array.isArray(res.json)) {
    return { ok: false, error: `MDBList returned HTTP ${res.statusCode || 0}`, lists: [] };
  }

  const lists = res.json
    .map(normalizeMdbListSummary)
    .filter(Boolean)
    .sort((a, b) => b.likes - a.likes)
    .slice(0, 40);

  return { ok: true, lists };
}

async function fetchMdbListListInfo(listId, { external = false } = {}) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return null;
  const id = parseInt(listId, 10);
  if (!id) return null;

  if (external) {
    const extRes = await mdblistRequest('GET', `/external/lists/user?apikey=${encodeURIComponent(apiKey)}`);
    if (extRes.statusCode === 200 && Array.isArray(extRes.json)) {
      const found = extRes.json.find(x => Number(x.id) === id);
      if (found) return normalizeMdbListSummary(found, { isExternal: true });
    }
    return null;
  }

  const res = await mdblistRequest('GET', `/lists/${id}?apikey=${encodeURIComponent(apiKey)}`);
  if (res.statusCode !== 200 || !res.json) return null;
  const raw = Array.isArray(res.json) ? res.json[0] : res.json;
  return normalizeMdbListSummary(raw);
}

async function fetchMdbListListItems(listId, { limit = 250, offset = 0, fresh = false, external = false } = {}) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { ok: false, error: 'MDBLIST_API_KEY is not configured', items: [], ignoredSeriesCount: 0 };
  const id = parseInt(listId, 10);
  if (!id) return { ok: false, error: 'Invalid list ID', items: [], ignoredSeriesCount: 0 };

  const cacheKey = `${external ? 'ext' : 'std'}:${id}:${limit}:${offset}`;
  const cached = listItemsCache.get(cacheKey);
  if (!fresh && cached && (Date.now() - cached.cachedAt < LIST_CACHE_TTL)) {
    return { ok: true, items: cached.items, ignoredSeriesCount: cached.ignoredSeriesCount || 0 };
  }

  const basePath = external ? `/external/lists/${id}/items` : `/lists/${id}/items`;
  const res = await mdblistRequest(
    'GET',
    `${basePath}?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}&append_to_response=ratings&apikey=${encodeURIComponent(apiKey)}`
  );
  if (res.statusCode !== 200 || !res.json) {
    return { ok: false, error: `MDBList returned HTTP ${res.statusCode || 0}`, items: [], ignoredSeriesCount: 0 };
  }

  const showsSkippedFromBucket = Array.isArray(res.json.shows) ? res.json.shows.length : 0;
  const rawMovies = Array.isArray(res.json.movies)
    ? res.json.movies
    : (Array.isArray(res.json) ? res.json : []);

  const seen = new Set();
  const prelim = [];
  let ignoredSeriesCount = showsSkippedFromBucket;

  for (const m of rawMovies) {
    const mt = String(m.mediatype || m.type || 'movie').toLowerCase().trim();
    if (mt !== 'movie' || Number(m.seasons || 0) > 0 || Number(m.episodes || 0) > 0) {
      ignoredSeriesCount++;
      continue;
    }
    const imdb_id = String(m.imdb_id || m.ids?.imdb || '').trim() || null;
    const tmdb_id = m.ids?.tmdb || m.id || null;
    const title = String(m.title || '').trim();
    if (!title) continue;
    if (/\b(season\s+\d+|miniseries|limited\s+series|tv\s+series)\b/i.test(title)) {
      ignoredSeriesCount++;
      continue;
    }
    const dedupKey = imdb_id || `${title.toLowerCase()}:${m.release_year || ''}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    const imdbObj = Array.isArray(m.ratings) ? m.ratings.find(r => r && r.source === 'imdb') : null;
    const imdb_rating = (imdbObj && typeof imdbObj.value === 'number' && !isNaN(imdbObj.value) && imdbObj.value > 0 && imdbObj.value <= 10)
      ? Math.round(imdbObj.value * 10) / 10
      : null;
    prelim.push({
      imdb_id,
      tmdb_id,
      title,
      year: m.release_year ? String(m.release_year) : '',
      runtime: m.runtime || null,
      country: m.country ? String(m.country).toUpperCase() : null,
      imdb_rating,
      rank: m.rank != null ? Number(m.rank) : (prelim.length + 1),
    });
  }

  // Filter out TV series/miniseries and attach Wikidata directors (0 extra queries!)
  let items = prelim;
  try {
    const wdMap = await fetchWikidataBatchFilmInfo(prelim.map(x => x.imdb_id).filter(Boolean));
    items = [];
    for (const it of prelim) {
      const info = it.imdb_id ? wdMap.get(it.imdb_id) : null;
      if (info?.isSeriesOnly) {
        ignoredSeriesCount++;
        continue;
      }
      items.push({
        ...it,
        director: info?.directors?.length ? info.directors.join(', ') : '',
      });
    }
  } catch (_) {}

  listItemsCache.set(cacheKey, { items, ignoredSeriesCount, cachedAt: Date.now() });
  return { ok: true, items, ignoredSeriesCount };
}

module.exports = {
  fetchLetterboxdRating,
  fetchLetterboxdRatingDetailed,
  fetchLetterboxdBatchFromMdbList,
  extractMdbListLetterboxd,
  extractMdbListMetadata,
  persistMdbListMetadata,
  fetchMdbListTopLists,
  fetchMdbListUserLists,
  fetchMdbListListByUserSlug,
  searchMdbListLists,
  fetchMdbListListInfo,
  fetchMdbListListItems,
  getMdbListApiKey,
  DECOY_RATING,
};
