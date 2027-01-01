// Wikidata SPARQL helpers for MovieNights.
// Free, no API key required; uses a compliant User-Agent and 24-hour in-memory caches.
const https = require('https');

const USER_AGENT = 'MovieNightsApp/1.0 (https://github.com/FotisFarm/movieNight)';
const CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours

const dossierCache = new Map();
const directorCache = new Map();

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
        ?film wdt:P179 ?val . BIND("series" AS ?prop)
      } UNION {
        { ?film wdt:P155 ?val } UNION { ?film p:P179 ?st . ?st pq:P155 ?val }
        OPTIONAL { ?val wdt:P345 ?imdb }
        BIND("follows" AS ?prop)
      } UNION {
        { ?film wdt:P156 ?val } UNION { ?film p:P179 ?st . ?st pq:P156 ?val }
        OPTIONAL { ?val wdt:P345 ?imdb }
        BIND("followedBy" AS ?prop)
      } UNION {
        {
          SELECT ?val ?imdb (MIN(YEAR(?pub)) AS ?year) WHERE {
            ?film wdt:P345 "${cleanId}" .
            ?film wdt:P179 ?ser .
            { ?val wdt:P179 ?ser . } UNION { ?ser wdt:P527 ?val . }
            ?val wdt:P31 ?inst ; wdt:P345 ?imdb .
            VALUES ?inst { wd:Q11424 wd:Q24869 wd:Q506240 wd:Q202866 }
            OPTIONAL { ?val wdt:P577 ?pub }
          } GROUP BY ?val ?imdb
        }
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
  const seriesMembersMap = new Map();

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
      if (!seriesNames.includes(safeLabel)) seriesNames.push(safeLabel);
    } else if (prop === 'follows') {
      if (!follows || (itemImdb && !follows.imdb_id) || (safeLabel && !follows.title) || (year && !follows.year)) {
        follows = { title: safeLabel || follows?.title || null, imdb_id: itemImdb || follows?.imdb_id || null, year: year || follows?.year || null };
      }
    } else if (prop === 'followedBy') {
      if (!followedBy || (itemImdb && !followedBy.imdb_id) || (safeLabel && !followedBy.title) || (year && !followedBy.year)) {
        followedBy = { title: safeLabel || followedBy?.title || null, imdb_id: itemImdb || followedBy?.imdb_id || null, year: year || followedBy?.year || null };
      }
    } else if (prop === 'seriesMember' && itemImdb) {
      const prev = seriesMembersMap.get(itemImdb);
      const numYear = year ? parseInt(year, 10) : null;
      if (!prev) {
        seriesMembersMap.set(itemImdb, { title: safeLabel, imdb_id: itemImdb, year: numYear });
      } else {
        if (safeLabel && !prev.title) prev.title = safeLabel;
        if (numYear && (!prev.year || numYear < prev.year)) prev.year = numYear;
      }
    }
  }

  for (const k of winMap.keys()) nomMap.delete(k);
  const sortAward = (a, b) => awardPriority(a.label) - awardPriority(b.label) || a.label.localeCompare(b.label);
  const fmtAward = (x) => (x.year ? `${x.label} (${x.year})` : x.label);

  const seriesMembers = [...seriesMembersMap.values()]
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
    series: seriesNames[0] || null,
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

module.exports = {
  fetchWikidataFilmDossier,
  fetchWikidataDirectorProfile,
};
