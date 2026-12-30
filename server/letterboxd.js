// Letterboxd scraper & rating resolver.
// Fetches canonical Letterboxd page via /imdb/{imdb_id}/ and parses the
// schema.org aggregateRating.ratingValue (5-star scale with 2 decimals, e.g. 4.63).
//
// NOTE ON ANTI-SCRAPING DECOYS:
// Letterboxd frequently serves a hardcoded dummy ratingValue (3.43) in SSR HTML to
// unauthenticated scrapers/bots. We strictly identify and reject this decoy value so
// authentic catalog ratings are never overwritten with dummy data.
const https = require('https');

const DECOY_RATING = 3.43;

function fetchLetterboxdRatingDetailed(imdbId) {
  if (!imdbId) return Promise.resolve({ rating: null, status: 'invalid_id' });
  const cleanId = String(imdbId).trim();
  if (!cleanId) return Promise.resolve({ rating: null, status: 'invalid_id' });

  return new Promise((resolve) => {
    function doReq(urlStr, redirects = 0) {
      if (redirects > 3) return resolve({ rating: null, status: 'error' });
      let url;
      try {
        url = new URL(urlStr, 'https://letterboxd.com');
      } catch {
        return resolve({ rating: null, status: 'error' });
      }

      const options = {
        hostname: url.hostname,
        path: url.pathname + url.search,
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.5'
        }
      };

      const req = https.get(options, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return doReq(res.headers.location, redirects + 1);
        }
        if (res.statusCode === 403 || res.statusCode === 429 || res.statusCode === 503) {
          res.resume();
          return resolve({ rating: null, status: 'blocked', httpStatus: res.statusCode });
        }
        if (res.statusCode === 404) {
          res.resume();
          return resolve({ rating: null, status: 'not_found', httpStatus: 404 });
        }
        if (res.statusCode !== 200) {
          res.resume();
          return resolve({ rating: null, status: 'error', httpStatus: res.statusCode });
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
                  return resolve({ rating: null, status: 'decoy', httpStatus: 200 });
                }
                return resolve({ rating: rounded, status: 'ok', httpStatus: 200 });
              }
            } catch (_) {}
          }
          if (/cf-challenge|Just a moment\.\.\.|Attention Required! \| Cloudflare/i.test(data)) {
            return resolve({ rating: null, status: 'blocked', httpStatus: 200 });
          }
          resolve({ rating: null, status: 'not_found', httpStatus: 200 });
        });
      });

      req.on('error', () => resolve({ rating: null, status: 'error' }));
      req.setTimeout(8000, () => {
        req.destroy();
        resolve({ rating: null, status: 'error' });
      });
    }

    doReq(`https://letterboxd.com/imdb/${encodeURIComponent(cleanId)}/`);
  });
}

async function fetchLetterboxdRating(imdbId) {
  const result = await fetchLetterboxdRatingDetailed(imdbId);
  return result.rating;
}

module.exports = { fetchLetterboxdRating, fetchLetterboxdRatingDetailed, DECOY_RATING };

