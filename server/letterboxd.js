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

const DECOY_RATING = 3.43;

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

async function fetchLetterboxdFromMdbList(imdbId) {
  const apiKey = getMdbListApiKey();
  if (!apiKey) return { rating: null, status: 'no_api_key', source: 'mdblist' };
  const cleanId = String(imdbId || '').trim();
  if (!cleanId) return { rating: null, status: 'invalid_id', source: 'mdblist' };

  const res = await mdblistRequest('GET', `/imdb/movie/${encodeURIComponent(cleanId)}?apikey=${encodeURIComponent(apiKey)}`);

  if (res.statusCode === 429) {
    return { rating: null, status: 'rate_limited', httpStatus: 429, source: 'mdblist', remaining: res.remaining, limit: res.limit };
  }
  if (res.statusCode === 401 || res.statusCode === 403) {
    return { rating: null, status: 'auth_error', httpStatus: res.statusCode, source: 'mdblist' };
  }
  if (res.statusCode === 404) {
    return { rating: null, status: 'not_found', httpStatus: 404, source: 'mdblist', remaining: res.remaining, limit: res.limit };
  }
  if (res.statusCode !== 200 || !res.json) {
    return { rating: null, status: 'error', httpStatus: res.statusCode, source: 'mdblist' };
  }

  const lb = extractMdbListLetterboxd(res.json, { isBatch: false });
  if (!lb) {
    return { rating: null, status: 'not_found', httpStatus: 200, source: 'mdblist', remaining: res.remaining, limit: res.limit };
  }

  return {
    rating: lb.rating,
    votes: lb.votes,
    status: 'ok',
    httpStatus: 200,
    source: 'mdblist',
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
    const lb = extractMdbListLetterboxd(item, { isBatch: true });
    if (lb) {
      map.set(String(imdb).trim(), lb);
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

module.exports = {
  fetchLetterboxdRating,
  fetchLetterboxdRatingDetailed,
  fetchLetterboxdBatchFromMdbList,
  extractMdbListLetterboxd,
  getMdbListApiKey,
  DECOY_RATING,
};
