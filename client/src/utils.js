// Returns formatted score like "7,50" (no /10 suffix)
export function fmt(v, d = 2) {
  if (v == null) return '–';
  return v.toFixed(d).replace('.', ',');
}

// Returns formatted score like "7,50/10" (with /10 suffix, for card displays)
export function fmtScore10(v) {
  if (v == null) return '–';
  return v.toFixed(2).replace('.', ',') + '/10';
}

export function scoreClass(v) {
  if (v == null) return 'score-none';
  if (v >= 7.5) return 'score-high';
  if (v >= 5)   return 'score-mid';
  return 'score-low';
}

export function fmtScore(v) {
  if (v == null) return '–';
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

// TMDB serves posters at fixed, documented widths off its own CDN, so we store
// only the bare path (e.g. '/3bhkrj58Vtu7enYsRolD1fZdja1.jpg') and pick the
// width here. Measured for one poster: w92 3 KB, w185 7 KB, w500 33 KB — worth
// asking for the size you'll actually display rather than scaling in CSS.
const TMDB_IMAGE_BASE = 'https://image.tmdb.org/t/p/';
export const POSTER_SIZES = ['w92', 'w154', 'w185', 'w342', 'w500', 'w780', 'original'];

export function posterUrl(path, size = 'w185') {
  if (!path) return null;
  return `${TMDB_IMAGE_BASE}${POSTER_SIZES.includes(size) ? size : 'w185'}${path}`;
}

export const BACKDROP_SIZES = ['w300', 'w780', 'w1280', 'original'];
export function backdropUrl(path, size = 'w1280') {
  if (!path) return null;
  return `${TMDB_IMAGE_BASE}${BACKDROP_SIZES.includes(size) ? size : 'w1280'}${path}`;
}

// Pull an IMDb id out of anything the user pastes: a full URL, a bare id, or a fragment.
// e.g. "https://www.imdb.com/title/tt6751668/?ref_=fn_1" -> "tt6751668". Returns '' if none.
export function extractImdbId(input) {
  const match = String(input || '').match(/tt\d{6,}/i);
  return match ? match[0].toLowerCase() : '';
}

// Formats runtime in minutes to human-readable duration, e.g. 142 -> "2h 22m", 85 -> "1h 25m", 45 -> "45m"
export function formatRuntime(minutes) {
  if (minutes == null || minutes === '') return null;
  const num = typeof minutes === 'number' ? minutes : parseInt(minutes, 10);
  if (!num || isNaN(num) || num <= 0) return null;
  const h = Math.floor(num / 60);
  const m = num % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

// Greek to Latin transliteration table for Greeklish search support
const GREEK_CHAR_MAP = {
  α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th',
  ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p',
  ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
  ά: 'a', έ: 'e', ή: 'i', ί: 'i', ό: 'o', ύ: 'y', ώ: 'o',
  ϊ: 'i', ϋ: 'y', ΐ: 'i', ΰ: 'y',
};

export function transliterateGreek(text) {
  if (!text) return '';
  let out = '';
  const lower = String(text).toLowerCase().replace(/[οό][υύ]/g, 'ou');
  for (const char of lower) {
    out += GREEK_CHAR_MAP[char] ?? char;
  }
  return out;
}

export function normalizeSearchText(text) {
  if (!text) return '';
  return String(text)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Robust movie search matcher:
 * - Multi-token: Every word in the query must match title, director, year, or keywords.
 * - Diacritic-insensitive: Strips accents and tones (e.g. Amélie -> amelie, Βοσκοί -> βοσκοι).
 * - Greeklish-aware: Matches Greek titles when searched in Latin characters (e.g. voskoi -> Οι Βοσκοί).
 * - Trims whitespace safely.
 * - 100% immune to null directors or malformed keyword structures.
 */
export function matchesMovieSearch(movie, searchQuery) {
  if (!searchQuery || !searchQuery.trim()) return true;
  if (!movie) return false;

  const rawTokens = searchQuery.trim().split(/\s+/).filter(Boolean);
  const normalizedTokens = rawTokens.map(normalizeSearchText);
  if (!normalizedTokens.length) return true;

  const kwList = Array.isArray(movie.keywords)
    ? movie.keywords.map(k => typeof k === 'string' ? k : (k?.name || '')).filter(Boolean)
    : [];

  const rawStrings = [
    movie.title,
    movie.director,
    movie.year != null ? String(movie.year) : '',
    ...kwList
  ].filter(Boolean);

  const corpusPieces = [];
  for (const s of rawStrings) {
    const norm = normalizeSearchText(s);
    corpusPieces.push(norm);
    const trans = transliterateGreek(s);
    if (trans && trans !== norm) {
      corpusPieces.push(normalizeSearchText(trans));
    }
  }

  const corpus = corpusPieces.join(' ');
  return normalizedTokens.every(token => corpus.includes(token));
}

const SPECIAL_COUNTRY_NAMES = {
  SU: 'Soviet Union',
  YU: 'Yugoslavia',
  CS: 'Czechoslovakia',
  DD: 'East Germany',
  XC: 'Czechoslovakia',
  XG: 'East Germany',
  XI: 'Northern Ireland',
  XK: 'Kosovo',
  UK: 'United Kingdom',
};

let regionDisplayNames = null;
let languageDisplayNames = null;
try {
  if (typeof Intl !== 'undefined' && Intl.DisplayNames) {
    regionDisplayNames = new Intl.DisplayNames(['en'], { type: 'region' });
    languageDisplayNames = new Intl.DisplayNames(['en'], { type: 'language' });
  }
} catch (_) {}

export function countryFlag(code) {
  if (!code || typeof code !== 'string') return '🌍';
  let c = code.trim().toUpperCase();
  if (c === 'UK') c = 'GB';
  if (c === 'SU') return '🚩';
  if (!/^[A-Z]{2}$/.test(c)) return '🌍';
  return String.fromCodePoint(...[...c].map(ch => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

export function countryName(code) {
  if (!code || typeof code !== 'string') return '';
  const c = code.trim().toUpperCase();
  if (SPECIAL_COUNTRY_NAMES[c]) return SPECIAL_COUNTRY_NAMES[c];
  try {
    const resolved = regionDisplayNames?.of(c === 'UK' ? 'GB' : c);
    if (resolved && resolved !== c) return resolved;
  } catch (_) {}
  return c;
}

export function languageName(code) {
  if (!code || typeof code !== 'string') return '';
  const c = code.trim().toLowerCase();
  try {
    const resolved = languageDisplayNames?.of(c);
    if (resolved && resolved !== c) return resolved;
  } catch (_) {}
  return c.toUpperCase();
}

export function formatMoney(amount) {
  if (amount == null || isNaN(amount) || Number(amount) <= 0) return null;
  const n = Number(amount);
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2).replace(/\.00$/, '')}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${n}`;
}

export function formatVotes(count) {
  if (count == null || isNaN(count) || Number(count) <= 0) return null;
  const n = Number(count);
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${n >= 10000 ? Math.round(n / 1e3) : (n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return `${Math.round(n)}`;
}

// Unified popularity proxy (prefers Letterboxd votes, falls back to IMDb votes)
export function getMoviePopularity(movie) {
  if (!movie) return null;
  if (movie.letterboxd_votes != null && Number(movie.letterboxd_votes) > 0) {
    return { count: Number(movie.letterboxd_votes), source: 'LB' };
  }
  if (movie.imdb_votes != null && Number(movie.imdb_votes) > 0) {
    return { count: Number(movie.imdb_votes), source: 'IMDb' };
  }
  return null;
}

// Hidden Gem: under-the-radar (<50K LB votes or <30K IMDb votes) AND well-regarded
export function isHiddenGem(movie, { requireQuality = true } = {}) {
  if (!movie) return false;
  const lbV = movie.letterboxd_votes != null && Number(movie.letterboxd_votes) > 0 ? Number(movie.letterboxd_votes) : null;
  const imV = movie.imdb_votes != null && Number(movie.imdb_votes) > 0 ? Number(movie.imdb_votes) : null;
  const underRadar = lbV != null ? lbV < 50000 : (imV != null ? imV < 30000 : false);
  if (!underRadar) return false;
  if (!requireQuality) return true;
  if (movie.fairBoosted != null && Number(movie.fairBoosted) >= 7.5) return true;
  if (movie.letterboxd_rating != null && Number(movie.letterboxd_rating) >= 3.7) return true;
  if (movie.imdb_rating != null && Number(movie.imdb_rating) >= 7.3) return true;
  return false;
}

/**
 * Parses MDBList's run-on awards summary string into clean, unambiguous
 * `wins` and `nominations` lists — clearly separating Oscars from other awards.
 *
 * Example input:
 *   "Won: Best Achievement in Cinematography (Oscars, 2020). Plus 2 more Oscars, 7 Oscar nominations, 9 wins & 3 nominations."
 * Output:
 *   {
 *     wins: ["3 Oscars (2020 — incl. Best Achievement in Cinematography)", "9 other awards"],
 *     nominations: ["10 Oscars (3 won)", "3 other awards"]
 *   }
 */
export function parseAwards(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  const wins = [];
  const nominations = [];

  // Split into sentences (period followed by space or end)
  const sentences = text.split(/\.\s*/).map(s => s.trim()).filter(Boolean);

  let oscarWinFeatured = [];   // e.g. [{ label: 'Best Picture', year: '1973' }]
  let oscarNomFeatured = [];   // e.g. [{ label: 'Best Picture', year: '1995' }]
  let otherWinFeatured = [];   // e.g. ['FIPRESCI Prize (Cannes, 1972)']
  let otherNomFeatured = [];   // e.g. ["Palme d'Or (Cannes, 1972)"]

  let extraOscarWins = 0;
  let extraOscarNoms = 0;
  let otherWinsCount = 0;
  let otherNomsCount = 0;
  let parsedAnything = false;

  const parseAwardItem = (entry) => {
    const m = entry.match(/^(.+?)\s*\((Oscars?)(?:,\s*(\d{4}))?\)$/i);
    if (m) {
      return { isOscar: true, label: m[1].trim(), year: m[3] || null, raw: entry };
    }
    return { isOscar: false, raw: entry };
  };

  for (const s of sentences) {
    if (/^Won:\s*/i.test(s)) {
      parsedAnything = true;
      const items = s.replace(/^Won:\s*/i, '').split(/;\s*/).map(x => x.trim()).filter(Boolean);
      for (const it of items) {
        const parsed = parseAwardItem(it);
        if (parsed.isOscar) oscarWinFeatured.push(parsed);
        else otherWinFeatured.push(parsed.raw);
      }
      continue;
    }

    if (/^Nominated:\s*/i.test(s)) {
      parsedAnything = true;
      const items = s.replace(/^Nominated:\s*/i, '').split(/;\s*/).map(x => x.trim()).filter(Boolean);
      for (const it of items) {
        const parsed = parseAwardItem(it);
        if (parsed.isOscar) oscarNomFeatured.push(parsed);
        else otherNomFeatured.push(parsed.raw);
      }
      continue;
    }

    const simpleWonOscar = s.match(/^Won\s+(\d+)\s+Oscars?$/i);
    if (simpleWonOscar) {
      parsedAnything = true;
      extraOscarWins += parseInt(simpleWonOscar[1], 10);
      continue;
    }

    const simpleNomOscar = s.match(/^Nominated\s+for\s+(\d+)\s+Oscars?$/i);
    if (simpleNomOscar) {
      parsedAnything = true;
      extraOscarNoms += parseInt(simpleNomOscar[1], 10);
      continue;
    }

    // Trailing summary clauses: "Plus ...", "Another ...", or standalone counts
    const body = s.replace(/^(?:Plus|Another)\s+/i, '');
    const parts = body.split(/\s*(?:,|&|\band\b)\s*/i).map(p => p.trim()).filter(Boolean);
    for (const part of parts) {
      let m;
      if ((m = part.match(/^(\d+)\s+(?:more\s+)?Oscars?$/i))) {
        extraOscarWins += parseInt(m[1], 10);
        parsedAnything = true;
      } else if ((m = part.match(/^(\d+)\s+(?:more\s+)?Oscar\s+nominations?$/i))) {
        extraOscarNoms += parseInt(m[1], 10);
        parsedAnything = true;
      } else if ((m = part.match(/^(\d+)\s+(?:more\s+)?wins?$/i))) {
        otherWinsCount += parseInt(m[1], 10);
        parsedAnything = true;
      } else if ((m = part.match(/^(\d+)\s+(?:more\s+)?nominations?$/i))) {
        otherNomsCount += parseInt(m[1], 10);
        parsedAnything = true;
      }
    }
  }

  if (!parsedAnything) {
    return { wins: [], nominations: [], fallback: text };
  }

  const totalOscarWins = oscarWinFeatured.length + extraOscarWins;
  const totalOscarNoms = totalOscarWins + oscarNomFeatured.length + extraOscarNoms;

  // Build clean Wins list
  if (totalOscarWins > 0) {
    const first = oscarWinFeatured[0];
    const unit = totalOscarWins === 1 ? 'Oscar' : 'Oscars';
    if (first) {
      const yearPart = first.year ? `${first.year} — ` : '';
      const incl = totalOscarWins > 1 ? `incl. ${first.label}` : first.label;
      wins.push(`${totalOscarWins} ${unit} (${yearPart}${incl})`);
    } else {
      wins.push(`${totalOscarWins} ${unit}`);
    }
  }
  for (const w of otherWinFeatured) {
    wins.push(w);
  }
  if (otherWinsCount > 0) {
    const hasOtherFeatured = otherWinFeatured.length > 0;
    const label = otherWinsCount === 1 ? 'other award' : 'other awards';
    wins.push(hasOtherFeatured ? `+${otherWinsCount} ${label}` : `${otherWinsCount} ${label}`);
  }

  // Build clean Nominations list
  if (totalOscarNoms > 0) {
    const unit = totalOscarNoms === 1 ? 'Oscar' : 'Oscars';
    const firstNom = oscarNomFeatured[0];
    if (totalOscarWins > 0) {
      nominations.push(`${totalOscarNoms} ${unit} (${totalOscarWins} won)`);
    } else if (firstNom) {
      const yearPart = firstNom.year ? `${firstNom.year} — ` : '';
      const incl = totalOscarNoms > 1 ? `incl. ${firstNom.label}` : firstNom.label;
      nominations.push(`${totalOscarNoms} ${unit} (${yearPart}${incl})`);
    } else {
      nominations.push(`${totalOscarNoms} ${unit}`);
    }
  }
  for (const n of otherNomFeatured) {
    nominations.push(n);
  }
  if (otherNomsCount > 0) {
    const hasOtherFeatured = otherNomFeatured.length > 0;
    const label = otherNomsCount === 1 ? 'other award' : 'other awards';
    nominations.push(hasOtherFeatured ? `+${otherNomsCount} ${label}` : `${otherNomsCount} ${label}`);
  }

  return { wins, nominations, fallback: null };
}
