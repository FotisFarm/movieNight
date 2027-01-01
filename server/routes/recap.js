const express = require('express');
const router = express.Router();
const db = require('../db');
const { rankBonus } = require('../scoring');

function round(val, decimals = 1) {
  if (val == null || isNaN(val)) return null;
  return Number(Number(val).toFixed(decimals));
}

function stdDev(arr) {
  if (arr.length < 2) return 0;
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((sum, val) => sum + Math.pow(val - mean, 2), 0) / arr.length;
  return Math.sqrt(variance);
}

function formatMovieStat(m) {
  if (!m) return null;
  const sortedRatings = [...(m.ratings || [])].sort((a, b) => b.score - a.score);
  const high = sortedRatings[0];
  const low = sortedRatings[sortedRatings.length - 1];

  const posterUrl = m.poster_path ? `https://image.tmdb.org/t/p/w342${m.poster_path}` : null;
  const backdropUrl = m.backdrop_path
    ? `https://image.tmdb.org/t/p/w1280${m.backdrop_path}`
    : (m.poster_path ? `https://image.tmdb.org/t/p/w780${m.poster_path}` : null);

  const delta = m.delta != null ? round(m.delta, 1) : null;

  return {
    id: m.id,
    title: m.title,
    year: m.year,
    director: m.director,
    runtime: m.runtime,
    poster_path: m.poster_path,
    backdrop_path: m.backdrop_path,
    posterUrl,
    backdropUrl,
    letterboxd_rating: round(m.letterboxd_rating, 2),
    letterboxdRating: round(m.letterboxd_rating, 2),
    letterboxd10: m.letterboxd_rating != null ? round(Number(m.letterboxd_rating) * 2, 1) : null,
    imdb_rating: round(m.imdb_rating, 1),
    rt_critics: m.rt_critics ?? null,
    metacritic: m.metacritic ?? null,
    country: m.country || null,
    budget: m.budget ?? null,
    revenue: m.revenue ?? null,
    letterboxd_votes: m.letterboxd_votes ?? null,
    imdb_votes: m.imdb_votes ?? null,
    voterCount: m.voterCount,
    count: m.voterCount,
    meanScore: round(m.meanScore, 1),
    rawMeanScore: round(m.meanScore, 2),
    fairBoosted: m.fairBoosted != null ? round(m.fairBoosted, 2) : round(m.meanScore, 2),
    boost: m.boost != null ? round(m.boost, 2) : 0,
    stdDev: round(m.stdDev, 2),
    diff: delta,
    delta: delta,
    scores: m.ratingsDict || {},
    ratingsDict: m.ratingsDict || {},
    divergence: (high && low) ? {
      highVoter: high.voter,
      highScore: round(high.score, 1),
      lowVoter: low.voter,
      lowScore: round(low.score, 1),
      gap: round(Math.abs(high.score - low.score), 1),
    } : null,
  };
}

// GET /api/recap?year=2026&scope=mn
router.get('/', async (req, res) => {
  try {
    const group = req.group || { id: 1, name: 'The Originals', voters: [] };
    const isSiteAdmin = Boolean(req.session?.isAdmin || req.session?.voter === 'mnAdmin' || req.session?.username === 'mnAdmin');

    // Check site settings for recap visibility
    let recapEnabled = false;
    let defaultYear = '2026';
    try {
      const settingsRows = await db.all('SELECT key, value FROM site_settings');
      const settingsMap = Object.fromEntries(settingsRows.map(r => [r.key, r.value]));
      recapEnabled = settingsMap.recap_enabled === '1';
      if (settingsMap.recap_year) defaultYear = settingsMap.recap_year;
    } catch (_) {}

    // If disabled and not admin, return 403
    if (!recapEnabled && !isSiteAdmin) {
      return res.status(403).json({ error: 'Recap is not currently enabled by site admin' });
    }

    const year = req.query.year || defaultYear;
    const scope = req.query.scope === 'all' ? 'all' : 'mn';

    const groupVoters = group.includeGuests
      ? (group.allVoters || group.voters)
      : group.voters;

    if (!groupVoters || groupVoters.length === 0) {
      return res.json({
        year,
        scope,
        group: { id: group.id, name: group.name },
        empty: true,
      });
    }

    // 1. Fetch group movie statuses (including mn_added_at if present)
    let moviesWithStatus;
    try {
      moviesWithStatus = await db.all(`
        SELECT m.*,
               COALESCE(gms.mn, CASE WHEN ? = 1 THEN m.mn ELSE 0 END) AS group_mn,
               gms.mn_added_at AS mn_added_at
        FROM movies m
        LEFT JOIN group_movie_status gms ON gms.movie_id = m.id AND gms.group_id = ?
      `, group.id, group.id);
    } catch (_) {
      moviesWithStatus = await db.all(`
        SELECT m.*,
               COALESCE(gms.mn, CASE WHEN ? = 1 THEN m.mn ELSE 0 END) AS group_mn,
               NULL AS mn_added_at
        FROM movies m
        LEFT JOIN group_movie_status gms ON gms.movie_id = m.id AND gms.group_id = ?
      `, group.id, group.id);
    }

    const movieMap = new Map(moviesWithStatus.map(m => [m.id, m]));

    // 2. Fetch voter member info (for avatars)
    const members = group.members || [];
    const avatarMap = new Map(members.map(m => [m.displayName, m.avatarUrl]));

    // 3. Resolve films and ratings within target year and group voters
    let ratingsRows = [];
    let voterScopedRatings = null; // For scope='all' in a specific year: per-voter personal stats use only that voter's new ratings
    let top10Rows = [];
    let timeframeNote = null;
    const minRequiredVoters = Math.min(2, Math.max(1, groupVoters.length));
    let qualifiedMovieIds = null; // When year !== 'all', restricts group superlatives to movies with genuine group activity in that year

    const voterPlaceholders = groupVoters.map(() => '?').join(',');

    if (year === 'all') {
      // All time (includes pre-app imported history), requiring 2+ group voters
      const allTimeRatings = await db.all(`
        SELECT movie_id, voter, score FROM ratings
        WHERE voter IN (${voterPlaceholders}) AND score IS NOT NULL
      `, ...groupVoters);

      const allTimeCountByMovie = new Map();
      for (const r of allTimeRatings) {
        allTimeCountByMovie.set(r.movie_id, (allTimeCountByMovie.get(r.movie_id) || 0) + 1);
      }
      ratingsRows = allTimeRatings.filter(r => (allTimeCountByMovie.get(r.movie_id) || 0) >= minRequiredVoters);

      top10Rows = await db.all(`
        SELECT movie_id, voter, rank FROM top3
        WHERE voter IN (${voterPlaceholders}) AND rank IS NOT NULL
      `, ...groupVoters);
    } else {
      // Specific year eligibility rules (all require 2+ total group votes):
      // 1) Added after app launch and reached 2+ votes in target year (preCount === 0, totalNow >= 2)
      // 2) Existed in backfill/prior year with 0 scores and reached 2+ votes in target year (preCount === 0, totalNow >= 2)
      // 3) Existed in backfill/prior year with 1 vote and got 1+ more vote in target year (preCount === 1, totalNow >= 2)
      // 4) Already had 2+ votes before target year, and became a Movie Night in target year
      //    (stamped via mn_added_at in target year, or for 2026 pre-stamp MNs: MN film with 2+ new first-time votes in 2026)
      // Once a movie qualifies, ALL current group voters' ratings are used to score it.
      const [allHistoryRows, currentRatings] = await Promise.all([
        db.all(`
          SELECT movie_id, voter, kind, score, rank, source, changed_at
          FROM rating_history
          WHERE voter IN (${voterPlaceholders})
            AND ((kind = 'score' AND score IS NOT NULL) OR (kind = 'top10' AND rank IS NOT NULL))
          ORDER BY changed_at ASC, id ASC
        `, ...groupVoters),
        db.all(`
          SELECT movie_id, voter, score FROM ratings
          WHERE voter IN (${voterPlaceholders}) AND score IS NOT NULL
        `, ...groupVoters),
      ]);

      if (year === '2026') {
        timeframeNote = '2026 Movie Nights & newly scored films (2+ voters)';
      }

      const currentCountByMovie = new Map();
      for (const r of currentRatings) {
        currentCountByMovie.set(r.movie_id, (currentCountByMovie.get(r.movie_id) || 0) + 1);
      }

      const firstScoreByPair = new Map();
      const firstTop10ByPair = new Map();
      const latestTop10InYear = new Map();

      for (const h of allHistoryRows) {
        const key = `${h.movie_id}|${h.voter}`;
        if (h.kind === 'score') {
          if (!firstScoreByPair.has(key)) {
            firstScoreByPair.set(key, { changed_at: h.changed_at, source: h.source });
          }
        } else if (h.kind === 'top10') {
          if (!firstTop10ByPair.has(key)) {
            firstTop10ByPair.set(key, { changed_at: h.changed_at, source: h.source });
          }
          if (h.changed_at && h.changed_at.startsWith(year)) {
            latestTop10InYear.set(key, h.rank);
          }
        }
      }

      const isPreAppBackfill = (info) => info.source === 'backfill' && info.changed_at < '2026-07-01';
      const isBeforeTargetYear = (info) => Boolean(info?.changed_at && (isPreAppBackfill(info) || info.changed_at < `${year}-01-01`));
      const isInTargetYear = (info) => Boolean(info?.changed_at && info.changed_at.startsWith(year) && !isPreAppBackfill(info));

      const preYearVotesByMovie = new Map();
      const newVotesByMovie = new Map();
      for (const [key, info] of firstScoreByPair.entries()) {
        const mid = Number(key.split('|')[0]);
        if (isBeforeTargetYear(info)) {
          preYearVotesByMovie.set(mid, (preYearVotesByMovie.get(mid) || 0) + 1);
        } else if (isInTargetYear(info)) {
          newVotesByMovie.set(mid, (newVotesByMovie.get(mid) || 0) + 1);
        }
      }

      for (const [key, info] of firstTop10ByPair.entries()) {
        if (isInTargetYear(info)) {
          const [midStr, v] = key.split('|');
          top10Rows.push({
            movie_id: Number(midStr),
            voter: v,
            rank: latestTop10InYear.get(key) ?? 1,
          });
        }
      }

      const mnAddedInYearIds = new Set(
        moviesWithStatus
          .filter(m => m.group_mn > 0 && m.mn_added_at && String(m.mn_added_at).startsWith(year))
          .map(m => m.id)
      );

      const eligibleMovieIds = new Set();
      qualifiedMovieIds = new Set();

      const candidateMovieIds = new Set([...newVotesByMovie.keys(), ...mnAddedInYearIds]);
      for (const mid of candidateMovieIds) {
        const m = movieMap.get(mid);
        if (!m) continue;
        if (scope === 'mn' && m.group_mn <= 0) continue;

        const totalNow = currentCountByMovie.get(mid) || 0;
        if (totalNow < minRequiredVoters) continue;

        const preCount = preYearVotesByMovie.get(mid) || 0;
        const newCount = newVotesByMovie.get(mid) || 0;
        const isNewMn = mnAddedInYearIds.has(mid);

        // Rules 1, 2, 3: crossed from <2 voters to 2+ voters during target year
        const crossedToScored = preCount < minRequiredVoters && newCount >= 1;
        // Rule 4: already had 2+ votes before target year, and became a Movie Night in target year
        const becameMnInYear = m.group_mn > 0 && (isNewMn || (year === '2026' && newCount >= 2));

        if (crossedToScored || becameMnInYear) {
          eligibleMovieIds.add(mid);
          qualifiedMovieIds.add(mid);
        }
      }

      if (eligibleMovieIds.size > 0) {
        // Always use all current group voters' ratings for eligible films
        ratingsRows = currentRatings.filter(r => eligibleMovieIds.has(r.movie_id));
      }
    }

    // Filter by scope
    const scopedRatings = ratingsRows.filter(r => {
      const m = movieMap.get(r.movie_id);
      if (!m) return false;
      if (scope === 'mn') return m.group_mn > 0;
      return true;
    });

    const scopedTop10Rows = top10Rows.filter(t => {
      const m = movieMap.get(t.movie_id);
      if (!m) return false;
      if (scope === 'mn') return m.group_mn > 0;
      return true;
    });

    // Available years in history (excluding pre-app bulk-import backfill)
    let availableYears = ['2026', 'all'];
    try {
      const yrRows = await db.all(`
        SELECT DISTINCT strftime('%Y', changed_at) as yr
        FROM rating_history
        WHERE changed_at IS NOT NULL
          AND NOT (source = 'backfill' AND changed_at < '2026-07-01')
        ORDER BY yr DESC
      `);
      const yrs = yrRows.map(r => r.yr).filter(Boolean);
      if (yrs.length > 0) {
        availableYears = [...new Set([...yrs, 'all'])];
      }
    } catch (_) {}

    if (scopedRatings.length === 0) {
      return res.json({
        group: { id: group.id, name: group.name, slug: group.slug },
        year,
        scope,
        availableYears,
        timeframeNote,
        recapEnabled,
        isSiteAdmin,
        empty: true,
      });
    }

    // Fetch core voters' Top-10 picks for Official Rankings token boosts (fairBoosted)
    const coreVoters = (group.voters && group.voters.length > 0) ? group.voters : groupVoters;
    const corePlaceholders = coreVoters.map(() => '?').join(',');
    const coreTop3Rows = await db.all(`
      SELECT movie_id, voter, rank FROM top3
      WHERE voter IN (${corePlaceholders}) AND rank IS NOT NULL
    `, ...coreVoters);
    const boostByMovie = new Map();
    for (const t of coreTop3Rows) {
      boostByMovie.set(t.movie_id, (boostByMovie.get(t.movie_id) || 0) + rankBonus(Number(t.rank)));
    }

    // Compute stats per movie
    const movieStats = [];
    const movieRatingsMap = new Map();

    for (const r of scopedRatings) {
      if (!movieRatingsMap.has(r.movie_id)) {
        movieRatingsMap.set(r.movie_id, { movie: movieMap.get(r.movie_id), ratings: [] });
      }
      movieRatingsMap.get(r.movie_id).ratings.push({ voter: r.voter, score: r.score });
    }

    let totalRuntimeMinutes = 0;
    const distinctFilmsCount = movieRatingsMap.size;

    for (const [id, data] of movieRatingsMap.entries()) {
      const m = data.movie;
      if (m.runtime) totalRuntimeMinutes += Number(m.runtime);

      const scores = data.ratings.map(r => r.score);
      const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
      const sd = stdDev(scores);
      const boost = boostByMovie.get(id) || 0;
      const fairBoosted = Math.round(Math.min(10, mean + boost) * 100) / 100;

      movieStats.push({
        id,
        title: m.title,
        year: m.year,
        director: m.director,
        runtime: m.runtime,
        poster_path: m.poster_path,
        backdrop_path: m.backdrop_path,
        letterboxd_rating: m.letterboxd_rating,
        imdb_rating: m.imdb_rating,
        rt_critics: m.rt_critics ?? null,
        metacritic: m.metacritic ?? null,
        country: m.country || null,
        budget: m.budget ?? null,
        revenue: m.revenue ?? null,
        letterboxd_votes: m.letterboxd_votes ?? null,
        imdb_votes: m.imdb_votes ?? null,
        voterCount: scores.length,
        meanScore: mean,
        boost,
        fairBoosted,
        stdDev: sd,
        ratings: data.ratings,
        ratingsDict: Object.fromEntries(data.ratings.map(r => [r.voter, r.score])),
      });
    }

    // Sort by voters to find qualified films
    const qualifiedMovies = movieStats.filter(m =>
      m.voterCount >= minRequiredVoters &&
      (!qualifiedMovieIds || qualifiedMovieIds.has(m.id))
    );

    // 1. Film of the Year / All-Time Champion — matches Official Rankings (fairBoosted + n -> boost -> oldest year)
    const byScore = [...qualifiedMovies].sort((a, b) =>
      b.fairBoosted - a.fairBoosted
      || b.voterCount - a.voterCount
      || b.boost - a.boost
      || (parseInt(a.year, 10) || 9999) - (parseInt(b.year, 10) || 9999)
    );
    const rawFilmOfTheYear = byScore[0] || movieStats[0] || null;

    // 2. Civil War (highest stdDev, tiebreak by more voters)
    const byStdDev = [...qualifiedMovies].sort((a, b) => b.stdDev - a.stdDev || b.voterCount - a.voterCount);
    const rawCivilWar = byStdDev[0] || null;

    // 3. Unanimous Peace (lowest stdDev, tiebreak by more voters then higher score)
    const byPeace = [...qualifiedMovies].sort((a, b) => a.stdDev - b.stdDev || b.voterCount - a.voterCount || b.meanScore - a.meanScore);
    const rawUnanimousPeace = byPeace[0] || null;

    // 4. Hidden Gem & Flop vs Letterboxd
    const withLb = qualifiedMovies.filter(m => m.letterboxd_rating != null).map(m => {
      const lb10 = Number(m.letterboxd_rating) * 2;
      return { ...m, lb10, delta: m.meanScore - lb10 };
    });
    withLb.sort((a, b) => b.delta - a.delta);
    const rawHiddenGem = withLb.length > 0 && withLb[0].delta > 0.4 ? withLb[0] : null;
    const rawOverratedFlop = withLb.length > 0 && withLb[withLb.length - 1].delta < -0.4 ? withLb[withLb.length - 1] : null;

    // 5. Marathon & Sprint
    const withRuntime = movieStats.filter(m => m.runtime && m.runtime > 0).sort((a, b) => b.runtime - a.runtime);
    const rawMarathon = withRuntime[0] || null;
    const rawSprint = withRuntime.length > 1 ? withRuntime[withRuntime.length - 1] : null;

    // Format all superlatives cleanly
    const filmOfTheYear = formatMovieStat(rawFilmOfTheYear);
    const civilWar = formatMovieStat(rawCivilWar);
    const unanimousPeace = formatMovieStat(rawUnanimousPeace);
    const hiddenGem = formatMovieStat(rawHiddenGem);
    const overratedFlop = formatMovieStat(rawOverratedFlop);
    const marathon = formatMovieStat(rawMarathon);
    const sprint = formatMovieStat(rawSprint);

    // 6. Overall average group score
    const allScores = scopedRatings.map(r => r.score);
    const groupMeanScore = allScores.length > 0 ? (allScores.reduce((a, b) => a + b, 0) / allScores.length) : 0;

    // 7. Individual Voter Profiles
    const voterMap = new Map();
    const fullVoterMap = new Map();
    for (const v of groupVoters) {
      voterMap.set(v, new Map());
      fullVoterMap.set(v, new Map());
    }
    for (const r of scopedRatings) {
      if (fullVoterMap.has(r.voter)) {
        fullVoterMap.get(r.voter).set(r.movie_id, r.score);
      }
    }
    const personalRatingsSource = voterScopedRatings || scopedRatings;
    for (const r of personalRatingsSource) {
      if (voterMap.has(r.voter)) {
        voterMap.get(r.voter).set(r.movie_id, r.score);
      }
    }

    const voterSummaries = [];
    for (const v of groupVoters) {
      const vMovieScores = voterMap.get(v);
      const scores = [...vMovieScores.values()];
      if (scores.length === 0) continue;

      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;

      // Hot Take: single movie with largest divergence from movie mean
      let maxDiff = -1;
      let hotTake = null;
      let personalBest = null, maxScore = -1;
      let personalWorst = null, minScore = 999;

      for (const [mId, s] of vMovieScores.entries()) {
        const ms = movieStats.find(m => m.id === mId);
        if (!ms) continue;

        if (s > maxScore) { maxScore = s; personalBest = { id: ms.id, title: ms.title, score: round(s, 1) }; }
        if (s < minScore) { minScore = s; personalWorst = { id: ms.id, title: ms.title, score: round(s, 1) }; }

        if (ms.voterCount >= minRequiredVoters) {
          const diff = Math.abs(s - ms.meanScore);
          if (diff > maxDiff) {
            maxDiff = diff;
            hotTake = {
              id: ms.id,
              title: ms.title,
              voterScore: round(s, 1),
              myScore: round(s, 1),
              meanScore: round(ms.meanScore, 1),
              groupAvg: round(ms.meanScore, 1),
              diff: round(diff, 1),
              director: ms.director,
              year: ms.year,
            };
          }
        }
      }

      // Mean Absolute Deviation from group mean
      let totalDev = 0, devCount = 0;
      for (const [mId, s] of vMovieScores.entries()) {
        const ms = movieStats.find(m => m.id === mId);
        if (ms && ms.voterCount >= minRequiredVoters) {
          totalDev += Math.abs(s - ms.meanScore);
          devCount++;
        }
      }
      const mad = devCount > 0 ? (totalDev / devCount) : 0;

      // Pairwise dynamics: find Soulmate & Rival symmetrically across all eligible films in this timeframe
      const vFullScores = fullVoterMap.get(v) || vMovieScores;
      const pairs = [];
      for (const v2 of groupVoters) {
        if (v === v2) continue;
        const v2Scores = fullVoterMap.get(v2);
        if (!v2Scores) continue;

        const commonIds = [...vFullScores.keys()].filter(id => v2Scores.has(id));
        if (commonIds.length < 3) continue;

        const pDiff = commonIds.reduce((sum, id) => sum + Math.abs(vFullScores.get(id) - v2Scores.get(id)), 0) / commonIds.length;
        pairs.push({ voter: v2, meanDiff: round(pDiff, 2), commonCount: commonIds.length });
      }

      pairs.sort((a, b) => a.meanDiff - b.meanDiff || b.commonCount - a.commonCount);

      let soulmate = null;
      let rival = null;
      if (pairs.length >= 2) {
        soulmate = pairs[0];
        rival = pairs[pairs.length - 1];
      } else if (pairs.length === 1) {
        if (pairs[0].meanDiff <= 1.5) soulmate = pairs[0];
        else rival = pairs[0];
      }

      // Deduplicate Top 10 additions in this timeframe
      const top10ByMovie = new Map();
      for (const t of scopedTop10Rows.filter(t => t.voter === v)) {
        top10ByMovie.set(t.movie_id, t.rank);
      }
      const vTop10 = [...top10ByMovie.entries()].map(([mId, rank]) => {
        const m = movieMap.get(mId);
        return { id: mId, title: m ? m.title : 'Movie', rank };
      }).sort((a, b) => a.rank - b.rank);

      voterSummaries.push({
        voter: v,
        avatarUrl: avatarMap.get(v) || null,
        count: scores.length,
        average: round(avg, 2),
        mad: round(mad, 2),
        personalBest,
        personalWorst,
        hotTake,
        soulmate,
        rival,
        top10Additions: vTop10,
      });
    }

    // Assign Archetypes
    if (voterSummaries.length > 0) {
      const byAvg = [...voterSummaries].sort((a, b) => b.average - a.average);
      const byMad = [...voterSummaries].sort((a, b) => a.mad - b.mad);

      const hypemanVoter = byAvg[0]?.voter;
      const criticVoter = byAvg[byAvg.length - 1]?.voter;
      const oracleVoter = byMad[0]?.voter;
      const rebelVoter = byMad[byMad.length - 1]?.voter;

      for (const s of voterSummaries) {
        if (s.voter === hypemanVoter && byAvg.length >= 2) {
          s.archetype = '☀️ The Hypeman';
          s.archetypeDesc = 'Highest average rating awarded in the group';
        } else if (s.voter === criticVoter && byAvg.length >= 2) {
          s.archetype = '🧐 The Toughest Critic';
          s.archetypeDesc = 'Lowest average rating; highest standards for every frame';
        } else if (s.voter === oracleVoter && byMad.length >= 3) {
          s.archetype = '🔮 The Group Oracle';
          s.archetypeDesc = 'Scores most consistently aligned with the room consensus';
        } else if (s.voter === rebelVoter && byMad.length >= 3) {
          s.archetype = '⚡ The Lone Wolf';
          s.archetypeDesc = 'Scores frequently clashed with the group average';
        } else {
          s.archetype = '🎯 The Purist';
          s.archetypeDesc = 'Balanced and discerning tastes across genres';
        }
      }
    }

    // Directors: both Most Watched (Wrapped style) and Highest-Rated (Official Rankings fairBoosted avg)
    const directorMap = new Map();
    for (const ms of movieStats) {
      if (ms.director) {
        const d = ms.director.trim();
        if (!directorMap.has(d)) directorMap.set(d, { count: 0, totalFairScore: 0, totalRawScore: 0, movieIds: [] });
        const cur = directorMap.get(d);
        cur.count++;
        cur.totalFairScore += ms.fairBoosted;
        cur.totalRawScore += ms.meanScore;
        cur.movieIds.push(ms.id);
      }
    }
    const eligibleDirectors = [...directorMap.entries()]
      .filter(([_, d]) => d.count >= 2)
      .map(([name, d]) => ({
        name,
        count: d.count,
        avgScore: round(d.totalFairScore / d.count, 2),
        rawAvgScore: round(d.totalRawScore / d.count, 2),
        movieIds: d.movieIds,
      }));

    const topDirectors = [...eligibleDirectors]
      .sort((a, b) => b.count - a.count || b.avgScore - a.avgScore)
      .slice(0, 5);

    const topRatedDirectors = [...eligibleDirectors]
      .sort((a, b) => b.avgScore - a.avgScore || b.count - a.count)
      .slice(0, 5);

    // MDBList enriched Recap awards: Box Office King, Indie Darling & Top Countries
    const withRevenue = movieStats.filter(m => m.revenue && Number(m.revenue) > 0).sort((a, b) => Number(b.revenue) - Number(a.revenue));
    const boxOfficeKing = formatMovieStat(withRevenue[0] || null);

    const withBudget = movieStats.filter(m => m.budget && Number(m.budget) >= 50000).sort((a, b) => Number(a.budget) - Number(b.budget));
    const indieDarling = formatMovieStat(withBudget[0] || null);

    // Most Obscure Favorite (highest-regarded >= 7.5 film with fewest votes)
    const getPop = (m) => (m.letterboxd_votes && m.letterboxd_votes > 0)
      ? Number(m.letterboxd_votes)
      : ((m.imdb_votes && m.imdb_votes > 0) ? Number(m.imdb_votes) : null);
    const obscureCandidates = movieStats
      .filter(m => m.fairBoosted >= 7.5 && getPop(m) != null)
      .sort((a, b) => getPop(a) - getPop(b) || b.fairBoosted - a.fairBoosted);
    const mostObscureFavorite = formatMovieStat(obscureCandidates[0] || null);

    const countryMap = new Map();
    for (const ms of movieStats) {
      if (!ms.country) continue;
      const c = String(ms.country).trim().toUpperCase();
      if (!countryMap.has(c)) countryMap.set(c, { count: 0, totalFair: 0, movieIds: [] });
      const cur = countryMap.get(c);
      cur.count++;
      cur.totalFair += ms.fairBoosted;
      cur.movieIds.push(ms.id);
    }
    const topCountries = [...countryMap.entries()]
      .map(([code, d]) => ({ code, count: d.count, avgScore: round(d.totalFair / d.count, 2), movieIds: d.movieIds }))
      .sort((a, b) => b.count - a.count || b.avgScore - a.avgScore)
      .slice(0, 5);

    res.json({
      group: {
        id: group.id,
        name: group.name,
        slug: group.slug,
      },
      year,
      scope,
      availableYears,
      timeframeNote,
      recapEnabled,
      isSiteAdmin,
      groupStats: {
        totalFilms: distinctFilmsCount,
        totalScreenHours: round(totalRuntimeMinutes / 60, 1),
        groupMeanScore: round(groupMeanScore, 2),
        filmOfTheYear,
        civilWar,
        unanimousPeace,
        hiddenGem,
        overratedFlop,
        marathon,
        sprint,
        boxOfficeKing,
        indieDarling,
        mostObscureFavorite,
        topCountries,
        topDirectors,
        topRatedDirectors,
        scopedMovieIds: movieStats.map(m => m.id),
      },
      voters: voterSummaries,
    });
  } catch (err) {
    console.error('[recap] Error generating recap:', err);
    res.status(500).json({ error: 'Failed to generate recap: ' + err.message });
  }
});

module.exports = router;
