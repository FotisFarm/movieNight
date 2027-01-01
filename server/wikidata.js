// Wikidata SPARQL helpers for MovieNights.
// Free, no API key required; uses a compliant User-Agent and 24-hour in-memory caches.
const https = require('https');

const USER_AGENT = 'MovieNightsApp/1.0 (https://github.com/FotisFarm/movieNight)';
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

const dossierCache = new Map();
const directorCache = new Map();
const batchInfoCache = new Map();

const WD_SERIES_QIDS = new Set([
  'Q5398426',  // television series
  'Q1259759',  // miniseries
  'Q581714',   // animated series
  'Q63952888', // anime television series
  'Q21191270', // television series episode
  'Q3464665',  // television season
  'Q526877',   // web series
]);
const WD_FILM_QIDS = new Set([
  'Q11424',    // film
  'Q24869',    // feature film
  'Q506240',   // television film
  'Q202866',   // animated film
  'Q24862',    // short film
]);

function awardPriority(label) {
  const s = String(label || '').toLowerCase();
  if (s.includes('academy award') || s.includes('oscar')) return 0;
  if (s.includes('palme d') || s.includes('cannes') || s.includes('golden lion') || s.includes('venice') || s.includes('golden bear') || s.includes('berlin')) return 1;
  if (s.includes('bafta')) return 2;
  if (s.includes('golden globe')) return 3;
  if (s.includes('césar') || s.includes('cesar') || s.includes('european film')) return 4;
  return 5;
}

function querySparql(sparql, timeoutMs = 10000, attempt = 0) {
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`;
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: {
        'Accept': 'application/sparql-results+json',
        'User-Agent': USER_AGENT,
      },
    }, (res) => {
      if ((res.statusCode === 429 || res.statusCode === 503) && attempt < 1) {
        res.resume();
        return setTimeout(() => resolve(querySparql(sparql, timeoutMs, attempt + 1)), 900);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(Array.isArray(json?.results?.bindings) ? json.results.bindings : []);
        } catch (_) {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(null);
    });
  });
}

function isValidLabel(val) {
  const s = String(val || '').trim();
  return Boolean(s && !/^Q\d+$/.test(s) && !/^https?:\/\//i.test(s));
}

// Reject Wikidata P179 entries that are ranked lists, studio filmographies, or awards lists
// rather than actual narrative/franchise film series.
function isNoisySeriesName(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!s) return true;
  if (/^list of\b/.test(s)) return true;
  if (/\b(greatest films|best films|top \d+|100 greatest|filmography|national film registry|criterion collection|sight & sound|sight and sound)\b/.test(s)) return true;
  if (/\bfeature films?\b/.test(s)) return true;
  if (/\b(studio ghibli|pixar|dreamworks animation|walt disney animation)\b/.test(s)) return true;
  return false;
}

// Prefer specific sub-series / trilogies (e.g. "The Dark Knight trilogy", "Love trilogy")
// over broad umbrella series (e.g. "Batman in film", "Eon James Bond series") when a film has multiple.
function seriesPriority(name) {
  const s = String(name || '').toLowerCase();
  if (/\b(trilogy|tetralogy|pentalogy|hexalogy|duology)\b/.test(s)) return 0;
  if (/\bin film\b|\beon\b|\banthology\b|\buniverse\b/.test(s)) return 2;
  return 1;
}

function emptyDossier() {
  return {
    wins: [],
    nominations: [],
    cinematographers: [],
    composers: [],
    movements: [],
    basedOn: [],
    series: null,
    follows: null,
    followedBy: null,
    seriesMembers: [],
  };
}

// Unified Wikidata film dossier by IMDb ID (awards + credits + movement + literary source + series/trilogy)
async function fetchWikidataFilmDossier(imdbId) {
  const cleanId = String(imdbId || '').trim();
  if (!/^tt\d{5,}$/i.test(cleanId)) return emptyDossier();

  const cached = dossierCache.get(cleanId);
  if (cached && (Date.now() - cached.cachedAt < CACHE_TTL)) {
    return cached.data;
  }

  const sparql = `
    SELECT DISTINCT ?prop ?valLabel ?extraLabel ?imdb ?year WHERE {
      ?film wdt:P345 "${cleanId}" .
      {
        ?film p:P166 ?stmt . ?stmt ps:P166 ?val .
        OPTIONAL { ?stmt pq:P585 ?d . BIND(YEAR(?d) AS ?year) }
        BIND("win" AS ?prop)
      } UNION {
        ?film p:P1411 ?stmt . ?stmt ps:P1411 ?val .
        OPTIONAL { ?stmt pq:P585 ?d . BIND(YEAR(?d) AS ?year) }
        BIND("nom" AS ?prop)
      } UNION {
        ?film wdt:P344 ?val . BIND("cinematographer" AS ?prop)
      } UNION {
        ?film wdt:P86 ?val . BIND("composer" AS ?prop)
      } UNION {
        ?film wdt:P135 ?val . BIND("movement" AS ?prop)
      } UNION {
        ?film wdt:P144 ?val . OPTIONAL { ?val wdt:P50 ?extra } BIND("basedOn" AS ?prop)
      } UNION {
        ?film wdt:P179 ?val .
        BIND("series" AS ?prop)
      } UNION {
        { ?film wdt:P155 ?val }
        UNION
        { ?film p:P179 ?st . ?st ps:P179 ?extra ; pq:P155 ?val }
        ?val wdt:P31 ?inst ; wdt:P345 ?imdb .
        VALUES ?inst { wd:Q11424 wd:Q24869 wd:Q506240 wd:Q202866 }
        BIND("follows" AS ?prop)
      } UNION {
        { ?film wdt:P156 ?val }
        UNION
        { ?film p:P179 ?st . ?st ps:P179 ?extra ; pq:P156 ?val }
        ?val wdt:P31 ?inst ; wdt:P345 ?imdb .
        VALUES ?inst { wd:Q11424 wd:Q24869 wd:Q506240 wd:Q202866 }
        BIND("followedBy" AS ?prop)
      } UNION {
        {
          SELECT ?ser ?val ?imdb (MIN(YEAR(?pub)) AS ?year) WHERE {
            ?film wdt:P345 "${cleanId}" .
            ?film wdt:P179 ?ser .
            { ?val wdt:P179 ?ser . } UNION { ?ser wdt:P527 ?val . }
            ?val wdt:P31 ?inst ; wdt:P345 ?imdb .
            VALUES ?inst { wd:Q11424 wd:Q24869 wd:Q506240 wd:Q202866 }
            OPTIONAL { ?val wdt:P577 ?pub }
          } GROUP BY ?ser ?val ?imdb
        }
        BIND(?ser AS ?extra)
        BIND("seriesMember" AS ?prop)
      }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,el,fr,it,es,de,ja". }
    } LIMIT 500
  `;

  const bindings = await querySparql(sparql, 10000);
  if (!bindings) return emptyDossier();

  const winMap = new Map();
  const nomMap = new Map();
  const cinematographers = new Set();
  const composers = new Set();
  const movements = new Set();
  const basedOnMap = new Map();
  const seriesNames = [];
  let follows = null;
  let followedBy = null;
  // Map of seriesName -> Map(imdb -> { title, imdb_id, year })
  const seriesMembersBySeries = new Map();

  for (const b of bindings) {
    const prop = b.prop?.value;
    const label = b.valLabel?.value?.trim();
    const extra = b.extraLabel?.value?.trim();
    const itemImdb = b.imdb?.value?.trim() || null;
    const year = b.year?.value ? String(b.year.value).slice(0, 4) : null;

    // For series links with an IMDb ID, still allow fallback resolution from local catalog if label is a Q-id
    const hasValidLabel = isValidLabel(label);
    if (!hasValidLabel && !(itemImdb && (prop === 'seriesMember' || prop === 'follows' || prop === 'followedBy'))) continue;
    const safeLabel = hasValidLabel ? label : null;

    if (prop === 'win') {
      const k = safeLabel.toLowerCase();
      if (!winMap.has(k) || (year && !winMap.get(k).year)) winMap.set(k, { label: safeLabel, year });
    } else if (prop === 'nom') {
      const k = safeLabel.toLowerCase();
      if (!nomMap.has(k) || (year && !nomMap.get(k).year)) nomMap.set(k, { label: safeLabel, year });
    } else if (prop === 'cinematographer') {
      cinematographers.add(safeLabel);
    } else if (prop === 'composer') {
      composers.add(safeLabel);
    } else if (prop === 'movement') {
      movements.add(safeLabel);
    } else if (prop === 'basedOn') {
      const k = safeLabel.toLowerCase();
      const prev = basedOnMap.get(k);
      const author = isValidLabel(extra) ? extra : null;
      if (!prev) {
        basedOnMap.set(k, { title: safeLabel, authors: author ? [author] : [] });
      } else if (author && !prev.authors.includes(author)) {
        prev.authors.push(author);
      }
    } else if (prop === 'series') {
      if (!isNoisySeriesName(safeLabel) && !seriesNames.includes(safeLabel)) {
        seriesNames.push(safeLabel);
      }
    } else if (prop === 'follows') {
      const qualSer = isValidLabel(extra) ? extra : '';
      if (qualSer && isNoisySeriesName(qualSer)) continue;
      if (!follows || (itemImdb && !follows.imdb_id) || (safeLabel && !follows.title) || (year && !follows.year)) {
        follows = { title: safeLabel || follows?.title || null, imdb_id: itemImdb || follows?.imdb_id || null, year: year || follows?.year || null };
      }
    } else if (prop === 'followedBy') {
      const qualSer = isValidLabel(extra) ? extra : '';
      if (qualSer && isNoisySeriesName(qualSer)) continue;
      if (!followedBy || (itemImdb && !followedBy.imdb_id) || (safeLabel && !followedBy.title) || (year && !followedBy.year)) {
        followedBy = { title: safeLabel || followedBy?.title || null, imdb_id: itemImdb || followedBy?.imdb_id || null, year: year || followedBy?.year || null };
      }
    } else if (prop === 'seriesMember' && itemImdb) {
      const serName = isValidLabel(extra) ? extra : '';
      if (serName && isNoisySeriesName(serName)) continue;
      if (!seriesMembersBySeries.has(serName)) seriesMembersBySeries.set(serName, new Map());
      const sMap = seriesMembersBySeries.get(serName);
      const prev = sMap.get(itemImdb);
      const numYear = year ? parseInt(year, 10) : null;
      if (!prev) {
        sMap.set(itemImdb, { title: safeLabel, imdb_id: itemImdb, year: numYear });
      } else {
        if (safeLabel && !prev.title) prev.title = safeLabel;
        if (numYear && (!prev.year || numYear < prev.year)) prev.year = numYear;
      }
    }
  }

  for (const k of winMap.keys()) nomMap.delete(k);
  const sortAward = (a, b) => awardPriority(a.label) - awardPriority(b.label) || a.label.localeCompare(b.label);
  const fmtAward = (x) => (x.year ? `${x.label} (${x.year})` : x.label);

  // Pick the best non-noisy series (prefer specific trilogies/series over broad umbrellas)
  seriesNames.sort((a, b) => seriesPriority(a) - seriesPriority(b) || a.length - b.length);
  const chosenSeries = seriesNames[0] || null;
  const chosenMembersMap = (chosenSeries && seriesMembersBySeries.get(chosenSeries))
    || (seriesNames.map(n => seriesMembersBySeries.get(n)).find(m => m && m.size > 1))
    || new Map();

  const seriesMembers = [...chosenMembersMap.values()]
    .sort((a, b) => (a.year ?? 9999) - (b.year ?? 9999) || (a.title || '').localeCompare(b.title || ''))
    .slice(0, 16)
    .map(m => ({ ...m, year: m.year ? String(m.year) : null }));

  const data = {
    wins: [...winMap.values()].sort(sortAward).map(fmtAward),
    nominations: [...nomMap.values()].sort(sortAward).map(fmtAward),
    cinematographers: [...cinematographers].slice(0, 4),
    composers: [...composers].slice(0, 4),
    movements: [...movements].slice(0, 4),
    basedOn: [...basedOnMap.values()].slice(0, 3),
    series: chosenSeries,
    follows,
    followedBy,
    seriesMembers,
  };

  dossierCache.set(cleanId, { data, cachedAt: Date.now() });
  return data;
}

// Wikidata Director profile + notable feature films, anchored by one of their known IMDb IDs
async function fetchWikidataDirectorProfile(sampleImdbId, directorName = '') {
  const cleanId = String(sampleImdbId || '').trim();
  if (!/^tt\d{5,}$/i.test(cleanId)) return null;

  const cacheKey = `${directorName.toLowerCase().trim() || cleanId}`;
  const cached = directorCache.get(cacheKey);
  if (cached && (Date.now() - cached.cachedAt < CACHE_TTL)) {
    return cached.data;
  }

  const sparql = `
    SELECT DISTINCT ?dirLabel ?prop ?valLabel ?imdb ?year WHERE {
      ?sampleFilm wdt:P345 "${cleanId}" .
      ?sampleFilm wdt:P57 ?dir .
      {
        ?dir wdt:P27 ?val . BIND("country" AS ?prop)
      } UNION {
        ?dir wdt:P569 ?d . BIND(STR(YEAR(?d)) AS ?valLabel) BIND("born" AS ?prop)
      } UNION {
        ?dir wdt:P570 ?d . BIND(STR(YEAR(?d)) AS ?valLabel) BIND("died" AS ?prop)
      } UNION {
        ?dir wdt:P135 ?val . BIND("movement" AS ?prop)
      } UNION {
        ?dir wdt:P166 ?val . BIND("award" AS ?prop)
      } UNION {
        {
          SELECT ?dir ?val ?imdb (MIN(YEAR(?pub)) AS ?year) WHERE {
            ?sampleFilm wdt:P345 "${cleanId}" .
            ?sampleFilm wdt:P57 ?dir .
            ?val wdt:P57 ?dir ; wdt:P31 ?inst ; wdt:P345 ?imdb .
            VALUES ?inst { wd:Q11424 wd:Q24869 wd:Q506240 wd:Q202866 }
            OPTIONAL { ?val wdt:P577 ?pub }
          } GROUP BY ?dir ?val ?imdb
        }
        BIND("film" AS ?prop)
      }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,el,fr,it,es,de,ja". }
    } LIMIT 500
  `;

  const bindings = await querySparql(sparql, 10000);
  if (!bindings || bindings.length === 0) return null;

  // If a sample film has co-directors, filter to the matching director name when possible
  const dirLower = String(directorName || '').toLowerCase().trim();
  const dirLabels = [...new Set(bindings.map(b => b.dirLabel?.value?.trim()).filter(isValidLabel))];
  let chosenDir = dirLabels[0] || null;
  if (dirLower && dirLabels.length > 1) {
    const exact = dirLabels.find(d => d.toLowerCase() === dirLower);
    const partial = dirLabels.find(d => d.toLowerCase().includes(dirLower) || dirLower.includes(d.toLowerCase()));
    chosenDir = exact || partial || dirLabels[0];
  }

  const countries = new Set();
  const movements = new Set();
  const awards = new Set();
  let born = null;
  let died = null;
  const filmsMap = new Map();

  for (const b of bindings) {
    const dLabel = b.dirLabel?.value?.trim();
    if (chosenDir && dLabel && dLabel !== chosenDir) continue;

    const prop = b.prop?.value;
    const label = b.valLabel?.value?.trim();
    const itemImdb = b.imdb?.value?.trim() || null;
    const year = b.year?.value ? parseInt(String(b.year.value).slice(0, 4), 10) : null;

    if (prop === 'born' && label && /^\d{4}$/.test(label)) {
      if (!born || Number(label) < Number(born)) born = label;
    } else if (prop === 'died' && label && /^\d{4}$/.test(label)) {
      if (!died || Number(label) > Number(died)) died = label;
    } else if (prop === 'country' && isValidLabel(label)) {
      countries.add(label);
    } else if (prop === 'movement' && isValidLabel(label)) {
      movements.add(label);
    } else if (prop === 'award' && isValidLabel(label)) {
      awards.add(label);
    } else if (prop === 'film' && itemImdb && isValidLabel(label)) {
      const prev = filmsMap.get(itemImdb);
      if (!prev) {
        filmsMap.set(itemImdb, { title: label, imdb_id: itemImdb, year });
      } else if (year && (!prev.year || year < prev.year)) {
        prev.year = year;
      }
    }
  }

  const sortedAwards = [...awards]
    .sort((a, b) => awardPriority(a) - awardPriority(b) || a.localeCompare(b))
    .slice(0, 6);

  const films = [...filmsMap.values()]
    .filter(f => !f.year || f.year <= new Date().getFullYear() + 1)
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0) || a.title.localeCompare(b.title))
    .map(f => ({ ...f, year: f.year ? String(f.year) : '' }));

  const data = {
    name: chosenDir || directorName,
    countries: [...countries].slice(0, 3),
    born,
    died,
    movements: [...movements].slice(0, 3),
    awards: sortedAwards,
    films,
  };

  directorCache.set(cacheKey, { data, cachedAt: Date.now() });
  return data;
}

function querySparqlPost(sparql, timeoutMs = 15000, attempt = 0) {
  const body = 'query=' + encodeURIComponent(sparql);
  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'query.wikidata.org',
      path: '/sparql?format=json',
      method: 'POST',
      headers: {
        'Accept': 'application/sparql-results+json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': USER_AGENT,
      },
    }, (res) => {
      if ((res.statusCode === 429 || res.statusCode === 503) && attempt < 1) {
        res.resume();
        return setTimeout(() => resolve(querySparqlPost(sparql, timeoutMs, attempt + 1)), 1200);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          resolve(Array.isArray(json?.results?.bindings) ? json.results.bindings : []);
        } catch (_) {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      resolve(null);
    });
    req.write(body);
    req.end();
  });
}

// Batch lookup by IMDb IDs: returns Map<imdbId, { directors: string[], isSeriesOnly: boolean }>
async function fetchWikidataBatchFilmInfo(imdbIds) {
  const cleanIds = [...new Set(
    (imdbIds || []).map(id => String(id || '').trim()).filter(id => /^tt\d{5,}$/i.test(id))
  )];
  const result = new Map();
  const missing = [];
  const now = Date.now();

  for (const id of cleanIds) {
    const cached = batchInfoCache.get(id);
    if (cached && (now - cached.cachedAt < CACHE_TTL)) {
      result.set(id, cached.data);
    } else {
      missing.push(id);
    }
  }

  const CHUNK = 150;
  for (let i = 0; i < missing.length; i += CHUNK) {
    const slice = missing.slice(i, i + CHUNK);
    const values = slice.map(id => `"${id}"`).join(' ');
    const sparql = `
      SELECT DISTINCT ?imdb ?prop ?val ?valLabel WHERE {
        VALUES ?imdb { ${values} }
        ?item wdt:P345 ?imdb .
        {
          ?item wdt:P57 ?val . BIND("dir" AS ?prop)
        } UNION {
          ?item wdt:P31 ?val . BIND("inst" AS ?prop)
        }
        SERVICE wikibase:label { bd:serviceParam wikibase:language "en,mul,el,fr,it,es,de,ja". }
      }
    `;
    const rows = await querySparqlPost(sparql, 15000);
    if (!rows) continue;

    const acc = new Map();
    for (const id of slice) {
      acc.set(id, { directors: new Set(), hasSeries: false, hasFilm: false });
    }
    for (const r of rows) {
      const imdb = r.imdb?.value?.trim();
      if (!imdb || !acc.has(imdb)) continue;
      const entry = acc.get(imdb);
      const prop = r.prop?.value;
      if (prop === 'dir') {
        const lbl = r.valLabel?.value?.trim();
        if (isValidLabel(lbl)) entry.directors.add(lbl);
      } else if (prop === 'inst') {
        const uri = r.val?.value || '';
        const qid = uri.split('/').pop();
        if (WD_SERIES_QIDS.has(qid)) entry.hasSeries = true;
        if (WD_FILM_QIDS.has(qid)) entry.hasFilm = true;
      }
    }

    for (const [id, entry] of acc.entries()) {
      const data = {
        directors: [...entry.directors].slice(0, 3),
        isSeriesOnly: entry.hasSeries && !entry.hasFilm,
      };
      batchInfoCache.set(id, { data, cachedAt: Date.now() });
      result.set(id, data);
    }
  }

  return result;
}

module.exports = {
  fetchWikidataFilmDossier,
  fetchWikidataDirectorProfile,
  fetchWikidataBatchFilmInfo,
};
