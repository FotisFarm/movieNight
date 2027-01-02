import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import MovieCard from '../components/MovieCard';
import MovieModal from '../components/MovieModal';
import AddMovieModal from '../components/AddMovieModal';
import { useToast } from '../hooks/useToast.jsx';
import { useRankMap } from '../hooks/useRankMap';
import { useAppConfig } from '../AppConfigContext';
import { matchesMovieSearch, countryFlag, countryName, getMoviePopularity, getMovieIndicators, MOVIE_INDICATOR_OPTIONS } from '../utils';
import './Films.css';

const PAGE_SIZE = 60;

const STREAMING_PLATFORMS = [
  { id: '', label: 'All Streaming Platforms' },
  { id: 'netflix', label: 'Netflix' },
  { id: 'cinobo', label: 'Cinobo' },
  { id: 'apple', label: 'Apple TV+' },
  { id: 'prime', label: 'Prime Video' },
  { id: 'disney', label: 'Disney+' },
  { id: 'mubi', label: 'MUBI' },
  { id: 'max', label: 'Max' },
  { id: 'ert', label: 'ERTFLIX' },
];

const RUNTIME_PRESETS = [
  { id: '', label: 'Any Duration' },
  { id: 'under90', label: 'Short (< 90m)', min: '', max: '89' },
  { id: '90-120', label: 'Standard (90–120m)', min: '90', max: '120' },
  { id: 'over120', label: 'Long (> 120m)', min: '121', max: '' },
  { id: 'over150', label: 'Epic (> 150m)', min: '151', max: '' },
  { id: 'custom', label: 'Custom…' },
];

const LB_RATING_OPTIONS = [
  { value: '', label: 'Any Letterboxd Rating' },
  { value: '4.2', label: '≥ 4.2 ★ (Top Tier)' },
  { value: '4.0', label: '≥ 4.0 ★ (Acclaimed)' },
  { value: '3.8', label: '≥ 3.8 ★ (Gems)' },
  { value: '3.5', label: '≥ 3.5 ★ (Good)' },
  { value: '3.0', label: '≥ 3.0 ★ (Decent)' },
];

const DEFAULTS = {
  search: '',
  sortBy: 'alpha',
  sortVoter: 'Φώτης',
  filterMn: false,
  filterRated: '',
  filterWl: false,
  filterStream: false,
  filterProvider: '',
  filterVoters: [],
  filterDirector: '',
  filterKeyword: '',
  filterYearMin: '',
  filterYearMax: '',
  filterMinVoters: '',
  filterMaxVoters: '',
  filterRuntime: '',
  filterRuntimeMin: '',
  filterRuntimeMax: '',
  filterMinLb: '',
  filterCountry: '',
  filterStudio: '',
  filterAwards: false,
  filterIndicator: '',
};

export default function Films() {
  const { voters, guestVoters = [], includeGuests = false, minVoters, sandboxMode, activeGroup } = useAppConfig();
  const allowedVoters = useMemo(() => {
    return includeGuests ? [...voters, ...guestVoters] : voters;
  }, [voters, guestVoters, includeGuests]);
  const [searchParams, setSearchParams] = useSearchParams();

  const [movies, setMovies]           = useState([]);
  const [allMovies, setAllMovies]     = useState([]);
  const [loading, setLoading]         = useState(true);
  const [page, setPage]               = useState(1);
  const [selectedId, setSelectedId]   = useState(null);
  const [showAdd, setShowAdd]         = useState(false);
  const [viewMode, setViewMode]       = useState('list');
  const [scoreMode, setScoreMode]     = useState('fair');
  const [moreFiltersOpen, setMoreFiltersOpen] = useState(() =>
    !!(
      searchParams.get('director') ||
      searchParams.get('keyword') ||
      searchParams.get('yearMin') ||
      searchParams.get('yearMax') ||
      searchParams.get('minVoters') ||
      searchParams.get('maxVoters') ||
      searchParams.get('provider') ||
      searchParams.get('runtime') ||
      searchParams.get('runtimeMin') ||
      searchParams.get('runtimeMax') ||
      searchParams.get('minLb') ||
      searchParams.get('country') ||
      searchParams.get('studio') ||
      searchParams.get('awards') === '1' ||
      searchParams.get('indicator') ||
      searchParams.get('gems') === '1'
    )
  );
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const { toast, Toast }              = useToast();

  const [search, setSearch]           = useState(() => searchParams.get('q') || searchParams.get('search') || DEFAULTS.search);
  const [sortBy, setSortBy]           = useState(() => searchParams.get('sort') || DEFAULTS.sortBy);
  const [sortVoter, setSortVoter]     = useState(() => searchParams.get('sortVoter') || DEFAULTS.sortVoter);
  const [filterMn, setFilterMn]       = useState(() => searchParams.get('mn') === '1');
  const [filterRated, setFilterRated] = useState(() => searchParams.get('rated') || DEFAULTS.filterRated);
  const [filterWl, setFilterWl]       = useState(() => searchParams.get('wl') === '1');
  const [filterStream, setFilterStream] = useState(() => searchParams.get('stream') === '1' || !!searchParams.get('provider'));
  const [filterProvider, setFilterProvider] = useState(() => searchParams.get('provider') || DEFAULTS.filterProvider);
  const [filterVoters, setFilterVoters] = useState(() => searchParams.get('voters') ? searchParams.get('voters').split(',') : DEFAULTS.filterVoters);
  const [filterDirector, setFilterDirector] = useState(() => searchParams.get('director') || DEFAULTS.filterDirector);
  const [filterKeyword, setFilterKeyword]   = useState(() => searchParams.get('keyword') || DEFAULTS.filterKeyword);
  const [filterYearMin, setFilterYearMin]   = useState(() => searchParams.get('yearMin') || DEFAULTS.filterYearMin);
  const [filterYearMax, setFilterYearMax]   = useState(() => searchParams.get('yearMax') || DEFAULTS.filterYearMax);
  const [filterMinVoters, setFilterMinVoters] = useState(() => searchParams.get('minVoters') || DEFAULTS.filterMinVoters);
  const [filterMaxVoters, setFilterMaxVoters] = useState(() => searchParams.get('maxVoters') || DEFAULTS.filterMaxVoters);
  const [filterRuntime, setFilterRuntime]   = useState(() => searchParams.get('runtime') || DEFAULTS.filterRuntime);
  const [filterRuntimeMin, setFilterRuntimeMin] = useState(() => searchParams.get('runtimeMin') || DEFAULTS.filterRuntimeMin);
  const [filterRuntimeMax, setFilterRuntimeMax] = useState(() => searchParams.get('runtimeMax') || DEFAULTS.filterRuntimeMax);
  const [filterMinLb, setFilterMinLb]       = useState(() => searchParams.get('minLb') || DEFAULTS.filterMinLb);
  const [filterCountry, setFilterCountry]   = useState(() => searchParams.get('country') || DEFAULTS.filterCountry);
  const [filterStudio, setFilterStudio]     = useState(() => searchParams.get('studio') || DEFAULTS.filterStudio);
  const [filterAwards, setFilterAwards]     = useState(() => searchParams.get('awards') === '1');
  const [filterIndicator, setFilterIndicator] = useState(() => searchParams.get('indicator') || (searchParams.get('gems') === '1' ? 'hidden_gem' : DEFAULTS.filterIndicator));
  const [directors, setDirectors]           = useState([]);
  const [keywordsList, setKeywordsList]     = useState([]);
  const [countriesList, setCountriesList]   = useState([]);
  const [studiosList, setStudiosList]       = useState([]);

  const lastSearchStringRef           = useRef(new URLSearchParams(searchParams).toString());

  function handleRuntimePreset(presetId) {
    setFilterRuntime(presetId);
    const found = RUNTIME_PRESETS.find(p => p.id === presetId);
    if (found && presetId !== 'custom') {
      setFilterRuntimeMin(found.min || '');
      setFilterRuntimeMax(found.max || '');
    }
  }

  // Synchronize state when URL search params change externally (e.g. clicking "My Films" or browser navigation)
  useEffect(() => {
    const currentParamsString = new URLSearchParams(searchParams).toString();
    if (currentParamsString === lastSearchStringRef.current) return;
    lastSearchStringRef.current = currentParamsString;

    const newQ = searchParams.get('q') || searchParams.get('search') || DEFAULTS.search;
    const newSort = searchParams.get('sort') || DEFAULTS.sortBy;
    const newSortVoter = searchParams.get('sortVoter') || DEFAULTS.sortVoter;
    const newMn = searchParams.get('mn') === '1';
    const newRated = searchParams.get('rated') || DEFAULTS.filterRated;
    const newWl = searchParams.get('wl') === '1';
    const newStream = searchParams.get('stream') === '1' || !!searchParams.get('provider');
    const newProvider = searchParams.get('provider') || DEFAULTS.filterProvider;
    const newVoters = searchParams.get('voters') ? searchParams.get('voters').split(',').map(s => s.trim()).filter(Boolean) : DEFAULTS.filterVoters;
    const newDirector = searchParams.get('director') || DEFAULTS.filterDirector;
    const newKeyword = searchParams.get('keyword') || DEFAULTS.filterKeyword;
    const newYearMin = searchParams.get('yearMin') || DEFAULTS.filterYearMin;
    const newYearMax = searchParams.get('yearMax') || DEFAULTS.filterYearMax;
    const newMinVoters = searchParams.get('minVoters') || DEFAULTS.filterMinVoters;
    const newMaxVoters = searchParams.get('maxVoters') || DEFAULTS.filterMaxVoters;
    const newRuntime = searchParams.get('runtime') || DEFAULTS.filterRuntime;
    const newRuntimeMin = searchParams.get('runtimeMin') || DEFAULTS.filterRuntimeMin;
    const newRuntimeMax = searchParams.get('runtimeMax') || DEFAULTS.filterRuntimeMax;
    const newMinLb = searchParams.get('minLb') || DEFAULTS.filterMinLb;
    const newCountry = searchParams.get('country') || DEFAULTS.filterCountry;
    const newStudio = searchParams.get('studio') || DEFAULTS.filterStudio;
    const newAwards = searchParams.get('awards') === '1';
    const newIndicator = searchParams.get('indicator') || (searchParams.get('gems') === '1' ? 'hidden_gem' : DEFAULTS.filterIndicator);

    setSearch(newQ);
    setSortBy(newSort);
    setSortVoter(newSortVoter);
    setFilterMn(newMn);
    setFilterRated(newRated);
    setFilterWl(newWl);
    setFilterStream(newStream);
    setFilterProvider(newProvider);
    setFilterVoters(newVoters);
    setFilterDirector(newDirector);
    setFilterKeyword(newKeyword);
    setFilterYearMin(newYearMin);
    setFilterYearMax(newYearMax);
    setFilterMinVoters(newMinVoters);
    setFilterMaxVoters(newMaxVoters);
    setFilterRuntime(newRuntime);
    setFilterRuntimeMin(newRuntimeMin);
    setFilterRuntimeMax(newRuntimeMax);
    setFilterMinLb(newMinLb);
    setFilterCountry(newCountry);
    setFilterStudio(newStudio);
    setFilterAwards(newAwards);
    setFilterIndicator(newIndicator);
    setPage(1);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [searchParams]);

  useEffect(() => {
    const p = {};
    if (search)                               p.q = search;
    if (sortBy !== DEFAULTS.sortBy)           p.sort = sortBy;
    if (sortVoter !== (voters?.[0] || DEFAULTS.sortVoter)) p.sortVoter = sortVoter;
    if (filterMn)                             p.mn = '1';
    if (filterRated)                          p.rated = filterRated;
    if (filterWl)                             p.wl = '1';
    if (filterStream)                         p.stream = '1';
    if (filterProvider)                       p.provider = filterProvider;
    if (filterVoters.length)                  p.voters = filterVoters.join(',');
    if (filterDirector)                       p.director = filterDirector;
    if (filterKeyword)                        p.keyword = filterKeyword;
    if (filterYearMin)                        p.yearMin = filterYearMin;
    if (filterYearMax)                        p.yearMax = filterYearMax;
    if (filterMinVoters)                      p.minVoters = filterMinVoters;
    if (filterMaxVoters)                      p.maxVoters = filterMaxVoters;
    if (filterRuntime)                        p.runtime = filterRuntime;
    if (filterRuntimeMin)                     p.runtimeMin = filterRuntimeMin;
    if (filterRuntimeMax)                     p.runtimeMax = filterRuntimeMax;
    if (filterMinLb)                          p.minLb = filterMinLb;
    if (filterCountry)                        p.country = filterCountry;
    if (filterStudio)                         p.studio = filterStudio;
    if (filterAwards)                         p.awards = '1';
    if (filterIndicator)                      p.indicator = filterIndicator;

    const newSearchString = new URLSearchParams(p).toString();
    const currentParamsString = new URLSearchParams(searchParams).toString();
    if (newSearchString !== currentParamsString) {
      lastSearchStringRef.current = newSearchString;
      setSearchParams(p, { replace: true });
    }
  }, [search, sortBy, sortVoter, filterMn, filterRated, filterWl, filterStream, filterProvider, filterVoters, filterDirector, filterKeyword, filterYearMin, filterYearMax, filterMinVoters, filterMaxVoters, filterRuntime, filterRuntimeMin, filterRuntimeMax, filterMinLb, filterCountry, filterStudio, filterAwards, filterIndicator, searchParams, setSearchParams, voters]);

  const searchTimer = useRef(null);

  const advancedFilterCount = [
    !!filterDirector, !!filterKeyword, !!filterYearMin, !!filterYearMax,
    !!filterMinVoters, !!filterMaxVoters, !!filterProvider,
    !!filterRuntime || !!filterRuntimeMin || !!filterRuntimeMax,
    !!filterMinLb, !!filterCountry, !!filterStudio, filterAwards, !!filterIndicator,
  ].filter(Boolean).length;

  const filtersActive = search || filterMn || filterRated || filterWl || filterStream || !!filterProvider || filterVoters.length || advancedFilterCount > 0;

  const activeFilterCount = [
    filterMn, filterWl, (filterStream || !!filterProvider), filterVoters.length > 0,
    !!filterRated, advancedFilterCount > 0,
  ].filter(Boolean).length;

  function handleSearchChange(e) {
    const val = typeof e === 'string' ? e : e?.target?.value ?? '';
    setSearch(val);
    setPage(1);
  }

  const setters = {
    search: handleSearchChange,
    sortBy: setSortBy,
    sortVoter: setSortVoter,
    filterMn: setFilterMn,
    filterRated: setFilterRated,
    filterWl: setFilterWl,
    filterStream: setFilterStream,
    filterProvider: setFilterProvider,
    filterVoters: setFilterVoters,
    filterDirector: setFilterDirector,
    filterKeyword: setFilterKeyword,
    filterYearMin: setFilterYearMin,
    filterYearMax: setFilterYearMax,
    filterMinVoters: setFilterMinVoters,
    filterMaxVoters: setFilterMaxVoters,
    filterRuntime: setFilterRuntime,
    filterRuntimeMin: setFilterRuntimeMin,
    filterRuntimeMax: setFilterRuntimeMax,
    filterMinLb: setFilterMinLb,
    filterCountry: setFilterCountry,
    filterStudio: setFilterStudio,
    filterAwards: setFilterAwards,
    filterIndicator: setFilterIndicator,
  };
  const resetFilters = useCallback(() => {
    const defaultSortVoter = voters?.[0] || 'Φώτης';
    Object.entries(DEFAULTS).forEach(([k, v]) => {
      if (k === 'sortVoter') setters[k]?.(defaultSortVoter);
      else setters[k]?.(v);
    });
    setMoreFiltersOpen(false);
    setMobileDrawerOpen(false);
    setPage(1);
    setSelectedId(null);
    lastSearchStringRef.current = '';
    setSearchParams({}, { replace: true });
    if (window.location.search) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [voters, setSearchParams]);

  const currentGroupIdRef = useRef(activeGroup?.id);

  useEffect(() => {
    if (activeGroup?.id !== undefined && currentGroupIdRef.current !== undefined && activeGroup?.id !== currentGroupIdRef.current) {
      currentGroupIdRef.current = activeGroup?.id;
      resetFilters();
    } else {
      currentGroupIdRef.current = activeGroup?.id;
    }
  }, [activeGroup?.id, resetFilters]);

  useEffect(() => {
    const handleClear = () => {
      resetFilters();
    };
    window.addEventListener('clear-all-filters', handleClear);
    return () => window.removeEventListener('clear-all-filters', handleClear);
  }, [resetFilters]);

  // Purge any voters in filterVoters or sortVoter that aren't in current group's voters
  useEffect(() => {
    if (allowedVoters && allowedVoters.length > 0) {
      setFilterVoters(prev => prev.filter(v => allowedVoters.includes(v)));
      setSortVoter(prev => allowedVoters.includes(prev) ? prev : allowedVoters[0]);
    }
  }, [allowedVoters]);
  function toggleVoter(v, e) {
    if (e && (e.shiftKey || e.ctrlKey || e.metaKey)) {
      setFilterVoters(vs => vs.includes(v) ? vs.filter(x => x !== v) : [...vs, v]);
    } else {
      setFilterVoters(vs => (vs.length === 1 && vs[0] === v) ? [] : [v]);
    }
  }

  const fetchRequestIdRef = useRef(0);
  const fetchMovies = useCallback(async (params) => {
    const reqId = ++fetchRequestIdRef.current;
    setLoading(true);
    try {
      const data = await api.getMovies(params);
      if (reqId === fetchRequestIdRef.current) {
        setMovies(data);
        setPage(1);
      }
    } catch (e) {
      if (reqId === fetchRequestIdRef.current) {
        console.error(e);
      }
    } finally {
      if (reqId === fetchRequestIdRef.current) {
        setLoading(false);
      }
    }
  }, []);

  function refreshAllMovies() {
    api.getMovies({}).then(setAllMovies).catch(() => {});
  }

  useEffect(() => {
    refreshAllMovies();
    api.getDirectors().then(setDirectors).catch(() => {});
    api.getKeywords().then(setKeywordsList).catch(() => {});
    api.getCountries().then(setCountriesList).catch(() => {});
    api.getStudios().then(setStudiosList).catch(() => {});
  }, [activeGroup?.id, includeGuests]);

  useEffect(() => {
    if (mobileDrawerOpen) {
      document.body.style.overflow = 'hidden';
      const handleKeyDown = (e) => {
        if (e.key === 'Escape') setMobileDrawerOpen(false);
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        document.body.style.overflow = '';
        window.removeEventListener('keydown', handleKeyDown);
      };
    }
  }, [mobileDrawerOpen]);

  useEffect(() => {
    clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      const isVoterSort = sortBy === 'voter-desc' || sortBy === 'voter-asc';
      const effectiveVoters = filterVoters.length
        ? filterVoters.join(',')
        : (isVoterSort ? sortVoter : undefined);

      fetchMovies({
        mn:         filterMn        ? '1' : undefined,
        watchlist:  filterWl        ? '1' : undefined,
        stream:     (filterStream || filterProvider) ? '1' : undefined,
        provider:   filterProvider  || undefined,
        rated:      filterRated     || undefined,
        voters:     effectiveVoters,
        director:   filterDirector  || undefined,
        keyword:    filterKeyword   || undefined,
        yearMin:    filterYearMin   || undefined,
        yearMax:    filterYearMax   || undefined,
        minVoters:  filterMinVoters || undefined,
        maxVoters:  filterMaxVoters || undefined,
        runtimeMin: filterRuntimeMin || undefined,
        runtimeMax: filterRuntimeMax || undefined,
        minLb:      filterMinLb      || undefined,
        country:    filterCountry    || undefined,
        studio:     filterStudio     || undefined,
        awards:     filterAwards     ? '1' : undefined,
      });
    }, 250);
  }, [sortBy, sortVoter, filterMn, filterWl, filterStream, filterProvider, filterRated, filterVoters, filterDirector, filterKeyword, filterYearMin, filterYearMax, filterMinVoters, filterMaxVoters, filterRuntimeMin, filterRuntimeMax, filterMinLb, filterCountry, filterStudio, filterAwards, fetchMovies, activeGroup?.id, includeGuests]);

  const rankMap = useRankMap(allMovies);

  const keywordOptions = useMemo(() => {
    return keywordsList.slice(0, 150).map(({ keyword, count }) => (
      <option key={keyword} value={keyword}>
        {`${keyword} (${count} films)`}
      </option>
    ));
  }, [keywordsList]);

  function tiebreakScore(a, b) {
    if (b.voterCount !== a.voterCount) return b.voterCount - a.voterCount;
    if ((b.boost ?? 0) !== (a.boost ?? 0)) return (b.boost ?? 0) - (a.boost ?? 0);
    return (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999);
  }

  // For the per-voter sort: tie → better top-10 pick wins, then oldest year
  function voterTiebreak(a, b) {
    const ra = a.top3?.[sortVoter] ?? 99;
    const rb = b.top3?.[sortVoter] ?? 99;
    if (ra !== rb) return ra - rb;
    return (parseInt(a.year) || 9999) - (parseInt(b.year) || 9999);
  }

  const searchFiltered = (search || filterKeyword)
    ? movies.filter(m => {
        if (filterKeyword) {
          const kw = filterKeyword.trim().toLowerCase();
          const mKeywords = Array.isArray(m.keywords)
            ? m.keywords.map(k => typeof k === 'string' ? k.toLowerCase().trim() : (k?.name || '').toLowerCase().trim())
            : [];
          if (!mKeywords.some(k => k === kw)) {
            return false;
          }
        }
        if (search) {
          return matchesMovieSearch(m, search);
        }
        return true;
      })
    : movies;

  let filteredList = searchFiltered;

  if (filterIndicator) {
    filteredList = filteredList.filter(m => getMovieIndicators(m).some(ind => ind.id === filterIndicator));
  }

  // Strict voter rating filter: when sorting by voter, only show films that voter has rated (or unrated if filterRated is unvoted)
  if (sortBy === 'voter-desc' || sortBy === 'voter-asc') {
    if (filterRated === 'unvoted') {
      filteredList = filteredList.filter(m => m.ratings?.[sortVoter] == null);
    } else {
      filteredList = filteredList.filter(m => m.ratings?.[sortVoter] != null);
    }
  }

  // Strict voter filter: voted vs unvoted
  if (filterVoters.length > 0) {
    if (filterRated === 'unvoted') {
      filteredList = filteredList.filter(m => !filterVoters.some(v => m.ratings?.[v] != null));
    } else {
      filteredList = filteredList.filter(m => filterVoters.every(v => m.ratings?.[v] != null));
    }
  } else if (filterRated === 'voted') {
    filteredList = filteredList.filter(m => (m.voterCount > 0 || (m.ratings && Object.keys(m.ratings).length > 0)));
  } else if (filterRated === 'unvoted') {
    filteredList = filteredList.filter(m => (!m.voterCount || m.voterCount === 0) && (!m.ratings || Object.keys(m.ratings).length === 0));
  }

  const scoreSortActive = sortBy === 'score-desc' || sortBy === 'score-asc' || sortBy === 'group-desc' || sortBy === 'group-asc' || sortBy === 'controversial';
  const hasSearch = Boolean(search && search.trim());
  const sortBase = (scoreSortActive && filterRated !== 'unvoted' && !hasSearch) ? filteredList.filter(m => m.voterCount >= minVoters) : filteredList;

  const sorted = [...sortBase].sort((a, b) => {
    switch (sortBy) {
      case 'alpha':        return a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'alpha-dir': {
        const d = a.director.localeCompare(b.director, undefined, { sensitivity: 'base' });
        return d || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      }
      case 'year-desc':    return (parseInt(b.year) || 0) - (parseInt(a.year) || 0);
      case 'year-asc':     return (parseInt(a.year) || 0) - (parseInt(b.year) || 0);
      case 'score-desc':   return (b.fairBoosted  - a.fairBoosted)  || tiebreakScore(a, b);
      case 'score-asc':    return (a.fairBoosted  - b.fairBoosted)  || tiebreakScore(b, a);
      case 'group-desc':   return (b.boostedScore - a.boostedScore) || tiebreakScore(a, b);
      case 'group-asc':    return (a.boostedScore - b.boostedScore) || tiebreakScore(b, a);
      case 'runtime-desc': return (b.runtime || 0) - (a.runtime || 0) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'runtime-asc':  return (a.runtime || 99999) - (b.runtime || 99999) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'lb-desc':      return ((b.letterboxd_rating ?? -1) - (a.letterboxd_rating ?? -1)) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'lb-asc':       return ((a.letterboxd_rating ?? 99) - (b.letterboxd_rating ?? 99)) || a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      case 'obscure': {
        const pa = getMoviePopularity(a)?.count ?? Number.MAX_SAFE_INTEGER;
        const pb = getMoviePopularity(b)?.count ?? Number.MAX_SAFE_INTEGER;
        return (pa - pb) || ((b.fairBoosted ?? -1) - (a.fairBoosted ?? -1));
      }
      case 'mainstream': {
        const pa = getMoviePopularity(a)?.count ?? -1;
        const pb = getMoviePopularity(b)?.count ?? -1;
        return (pb - pa) || ((b.fairBoosted ?? -1) - (a.fairBoosted ?? -1));
      }
      case 'added-desc':   return b.id - a.id;
      case 'added-asc':    return a.id - b.id;
      case 'voter-desc':   return ((b.ratings?.[sortVoter] ?? -1) - (a.ratings?.[sortVoter] ?? -1)) || voterTiebreak(a, b);
      case 'voter-asc':    return ((a.ratings?.[sortVoter] ?? 11) - (b.ratings?.[sortVoter] ?? 11)) || voterTiebreak(a, b);
      case 'controversial': return (b.stdDev ?? -1) - (a.stdDev ?? -1);
      default: return 0;
    }
  });

  const visible = sorted.slice(0, page * PAGE_SIZE);
  const hasMore = sorted.length > visible.length;

  function handleSaved(updated) {
    setMovies(ms => ms.map(m => m.id === updated.id ? updated : m));
    setAllMovies(ms => ms.map(m => m.id === updated.id ? updated : m));
    toast('Saved!');
  }

  const handleMovieUpdated = useCallback((patch) => {
    if (!patch?.id) return;
    setMovies(ms => ms.map(m => {
      if (m.id !== patch.id) return m;
      let changed = false;
      for (const k in patch) {
        if (m[k] !== patch[k]) {
          changed = true;
          break;
        }
      }
      return changed ? { ...m, ...patch } : m;
    }));
    setAllMovies(ms => ms.map(m => {
      if (m.id !== patch.id) return m;
      let changed = false;
      for (const k in patch) {
        if (m[k] !== patch[k]) {
          changed = true;
          break;
        }
      }
      return changed ? { ...m, ...patch } : m;
    }));
  }, []);

  function handleDeleted(id) {
    setMovies(ms => ms.filter(m => m.id !== id));
    toast('Film deleted.');
  }

  function handleAdded(movie) {
    setMovies(ms => [movie, ...ms]);
    toast(`"${movie.title}" added!`);
  }

  async function handleWatchlistToggle(id, nextWl) {
    const targetMovie = movies.find(m => m.id === id);
    const title = targetMovie?.title ? `"${targetMovie.title}"` : 'Film';

    // Optimistic update
    setMovies(ms => ms.map(m => m.id === id ? { ...m, watchlist: nextWl } : m));
    setAllMovies(ms => ms.map(m => m.id === id ? { ...m, watchlist: nextWl } : m));

    // Instant toast feedback
    toast(nextWl ? `Added ${title} to Watchlist` : `Removed ${title} from Watchlist`);

    // Background sync to server
    try {
      await api.updateMovie(id, { watchlist: nextWl });
    } catch (err) {
      console.error(err);
      setMovies(ms => ms.map(m => m.id === id ? { ...m, watchlist: !nextWl } : m));
      setAllMovies(ms => ms.map(m => m.id === id ? { ...m, watchlist: !nextWl } : m));
      toast(`Failed to update Watchlist for ${title}`);
    }
  }

  return (
    <div className="films-page">
      {/* ── Top Bar: Search, Sort, Views, Add Film ── */}
      <div className="films-top-bar">
        <div className="search-box">
          <span className="search-icon">🔍</span>
          <input
            className="input search-input"
            placeholder="Search films, directors…"
            value={search}
            onChange={handleSearchChange}
          />
          {search && (
            <button className="search-clear" onClick={() => handleSearchChange('')}>✕</button>
          )}
        </div>

        <div className="films-sort-wrap">
          <select
            className="select select-sm films-sort-select"
            value={sortBy}
            onChange={e => setSortBy(e.target.value)}
            title="Sort films"
          >
            <option value="alpha">Sort: A → Z</option>
            <option value="alpha-dir">Sort: By Director</option>
            <option value="year-desc">Sort: Newest</option>
            <option value="year-asc">Sort: Oldest</option>
            <option value="score-desc">Sort: Fair Score ↓</option>
            <option value="score-asc">Sort: Fair Score ↑</option>
            <option value="group-desc">Sort: Group Score ↓</option>
            <option value="group-asc">Sort: Group Score ↑</option>
            <option value="runtime-desc">Sort: Longest Runtime ↓</option>
            <option value="runtime-asc">Sort: Shortest Runtime ↑</option>
            <option value="lb-desc">Sort: Letterboxd Rating ↓</option>
            <option value="lb-asc">Sort: Letterboxd Rating ↑</option>
            <option value="obscure">Sort: Most Obscure (Fewest Votes)</option>
            <option value="mainstream">Sort: Most Popular (Most Votes)</option>
            <option value="voter-desc">Sort: Voter Rating ↓</option>
            <option value="voter-asc">Sort: Voter Rating ↑</option>
            <option value="controversial">Sort: Most Controversial</option>
            <option value="added-desc">Sort: Recently Added</option>
            <option value="added-asc">Sort: First Added</option>
          </select>

          {(sortBy === 'voter-desc' || sortBy === 'voter-asc') && (
            <select
              className="select select-sm voter-sort-select"
              value={sortVoter}
              onChange={e => setSortVoter(e.target.value)}
              title="Select voter to sort by"
            >
              {allowedVoters.map(v => (
                <option key={v} value={v}>
                  {v}{guestVoters.includes(v) ? ' (Guest)' : ''}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="view-toggle">
          <button
            className={`view-btn${scoreMode === 'fair' ? ' active' : ''}`}
            onClick={() => setScoreMode('fair')}
            title="Fair: per-voter average + Top 10 token bonus"
          >
            Fair
          </button>
          <button
            className={`view-btn${scoreMode === 'group' ? ' active' : ''}`}
            onClick={() => setScoreMode('group')}
            title="Group: sum ÷ 5 + Top 10 token bonus"
          >
            Group
          </button>
        </div>

        <div className="view-toggle">
          <button
            className={`view-btn${viewMode === 'list' ? ' active' : ''}`}
            onClick={() => setViewMode('list')}
            title="List view"
          >
            ☰
          </button>
          <button
            className={`view-btn${viewMode === 'grid' ? ' active' : ''}`}
            onClick={() => setViewMode('grid')}
            title="Grid view"
          >
            ⊞
          </button>
        </div>

        <button
          type="button"
          className={`btn btn-sm btn-ghost mobile-filters-btn${activeFilterCount > 0 ? ' active' : ''}`}
          onClick={() => setMobileDrawerOpen(true)}
          title="Open filters"
        >
          <span>⚙️ Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
        </button>

        <button className="btn btn-primary btn-add-film" onClick={() => setShowAdd(true)}>
          + Add Film
        </button>
      </div>

      {/* ── Active Filters Ribbon (Mobile & Compact Summary) ── */}
      {activeFilterCount > 0 && (
        <div className="films-mobile-active-strip">
          {filterMn && (
            <span className="active-chip">
              🎬 MN
              <button type="button" onClick={() => setFilterMn(false)} title="Remove Movie Night filter">✕</button>
            </span>
          )}
          {filterWl && (
            <span className="active-chip">
              👁 WL
              <button type="button" onClick={() => setFilterWl(false)} title="Remove Watchlist filter">✕</button>
            </span>
          )}
          {(filterStream || filterProvider) && (
            <span className="active-chip active-chip-stream">
              📺 {filterProvider ? (STREAMING_PLATFORMS.find(p => p.id === filterProvider)?.label || filterProvider) : 'Streaming (GR)'}
              <button
                type="button"
                onClick={() => { setFilterStream(false); setFilterProvider(''); }}
                title="Remove streaming filter"
              >
                ✕
              </button>
            </span>
          )}
          {filterVoters.length > 0 && (
            <span className={`active-chip${filterRated === 'unvoted' ? ' active-chip-unvoted' : ''}`}>
              👤 {filterRated === 'unvoted' ? 'Unvoted: ' : 'Voted: '}{filterVoters.join(', ')}
              <button type="button" onClick={() => { setFilterVoters([]); setFilterRated(''); }} title="Remove voter filter">✕</button>
            </span>
          )}
          {filterVoters.length === 0 && filterRated && (
            <span className={`active-chip${filterRated === 'unvoted' ? ' active-chip-unvoted' : ''}`}>
              {filterRated === 'unvoted' ? 'Unrated (0)' : 'Rated (≥1)'}
              <button type="button" onClick={() => setFilterRated('')} title="Remove status filter">✕</button>
            </span>
          )}
          {filterDirector && (
            <span className="active-chip">
              🎭 {filterDirector}
              <button type="button" onClick={() => setFilterDirector('')} title="Remove director filter">✕</button>
            </span>
          )}
          {filterKeyword && (
            <span className="active-chip active-chip-keyword">
              🏷️ {filterKeyword}
              <button type="button" onClick={() => setFilterKeyword('')} title="Remove theme filter">✕</button>
            </span>
          )}
          {(filterYearMin || filterYearMax) && (
            <span className="active-chip">
              📅 {filterYearMin || '…'}–{filterYearMax || '…'}
              <button type="button" onClick={() => { setFilterYearMin(''); setFilterYearMax(''); }} title="Remove year filter">✕</button>
            </span>
          )}
          {(filterMinVoters || filterMaxVoters) && (
            <span className="active-chip">
              🗳 {filterMinVoters ? `≥${filterMinVoters}` : ''}{filterMinVoters && filterMaxVoters ? ' & ' : ''}{filterMaxVoters ? `≤${filterMaxVoters}` : ''} votes
              <button type="button" onClick={() => { setFilterMinVoters(''); setFilterMaxVoters(''); }} title="Remove vote count filter">✕</button>
            </span>
          )}
          {(filterRuntime || filterRuntimeMin || filterRuntimeMax) && (
            <span className="active-chip">
              ⏱ {
                filterRuntime === 'under90' ? '< 90m' :
                filterRuntime === '90-120' ? '90–120m' :
                filterRuntime === 'over120' ? '> 120m' :
                filterRuntime === 'over150' ? '> 150m' :
                `${filterRuntimeMin || 0}–${filterRuntimeMax || '…'}m`
              }
              <button
                type="button"
                onClick={() => {
                  setFilterRuntime('');
                  setFilterRuntimeMin('');
                  setFilterRuntimeMax('');
                }}
                title="Remove duration filter"
              >
                ✕
              </button>
            </span>
          )}
          {filterMinLb && (
            <span className="active-chip">
              ★ ≥ {filterMinLb}
              <button type="button" onClick={() => setFilterMinLb('')} title="Remove Letterboxd rating filter">✕</button>
            </span>
          )}
          {filterCountry && (
            <span className="active-chip">
              {countryFlag(filterCountry)} {countryName(filterCountry)}
              <button type="button" onClick={() => setFilterCountry('')} title="Remove country filter">✕</button>
            </span>
          )}
          {filterStudio && (
            <span className="active-chip">
              🏢 {filterStudio}
              <button type="button" onClick={() => setFilterStudio('')} title="Remove studio filter">✕</button>
            </span>
          )}
          {filterAwards && (
            <span className="active-chip">
              🏆 Award Winners
              <button type="button" onClick={() => setFilterAwards(false)} title="Remove awards filter">✕</button>
            </span>
          )}
          {filterIndicator && (
            <span className="active-chip">
              {MOVIE_INDICATOR_OPTIONS.find(o => o.id === filterIndicator)?.label.split(' (')[0] || filterIndicator}
              <button type="button" onClick={() => setFilterIndicator('')} title="Remove indicator filter">✕</button>
            </span>
          )}
          <button type="button" className="active-chip-clear" onClick={resetFilters}>
            Clear all
          </button>
        </div>
      )}

      {/* ── Filter Toolbar ── */}
      <div className="films-filter-bar">
        {/* Scope toggles: Movie Night, Watchlist & Streaming */}
        <div className="filter-scope-group">
          <button
            type="button"
            className={`filter-chip filter-chip-mn${filterMn ? ' active' : ''}`}
            onClick={() => setFilterMn(m => !m)}
          >
            <span className="chip-icon">🎬</span> Movie Night
          </button>

          <button
            type="button"
            className={`filter-chip filter-chip-wl${filterWl ? ' active' : ''}`}
            onClick={() => setFilterWl(w => !w)}
          >
            <span className="chip-icon">👁</span> Watchlist
          </button>

          <button
            type="button"
            className={`filter-chip filter-chip-stream${(filterStream || filterProvider) ? ' active' : ''}`}
            onClick={() => {
              if (filterStream || filterProvider) {
                setFilterStream(false);
                setFilterProvider('');
              } else {
                setFilterStream(true);
              }
            }}
            title="Filter films available for streaming in Greece"
          >
            <span className="chip-icon">📺</span> {filterProvider ? (STREAMING_PLATFORMS.find(p => p.id === filterProvider)?.label || 'Streaming') : 'Streaming'}
          </button>
        </div>

        <div className="filter-bar-sep" />

        {/* Unified Voter & Rating Status Cluster */}
        <div className="filter-voter-cluster">
          <span className="voter-cluster-label">Voter:</span>
          <div className="filter-voter-pills">
            <button
              type="button"
              className={`voter-pill${filterVoters.length === 0 ? ' active' : ''}`}
              onClick={() => setFilterVoters([])}
              title="All voters (clear voter filter)"
            >
              All
            </button>
            {allowedVoters.map(v => {
              const isGuest = guestVoters.includes(v);
              return (
                <button
                  key={v}
                  type="button"
                  className={`voter-pill${isGuest ? ' voter-pill-guest' : ''}${filterVoters.includes(v) ? ' active' : ''}`}
                  onClick={e => toggleVoter(v, e)}
                  title={isGuest ? `Filter films by guest ${v}` : `Filter films by ${v} (click to select, Shift-click to multi-select)`}
                >
                  {v}{isGuest ? ' (Guest)' : ''}
                </button>
              );
            })}
          </div>

          <div className="filter-status-seg">
            {filterVoters.length === 0 ? (
              <>
                <button
                  type="button"
                  className={`status-seg-btn${filterRated === '' ? ' active' : ''}`}
                  onClick={() => setFilterRated('')}
                  title="Show all films regardless of votes"
                >
                  All
                </button>
                <button
                  type="button"
                  className={`status-seg-btn${filterRated === 'voted' ? ' active' : ''}`}
                  onClick={() => setFilterRated('voted')}
                  title="Show films with at least 1 vote from anyone"
                >
                  Voted
                </button>
                <button
                  type="button"
                  className={`status-seg-btn status-seg-unvoted${filterRated === 'unvoted' ? ' active' : ''}`}
                  onClick={() => setFilterRated('unvoted')}
                  title="Show films with 0 votes across the whole group"
                >
                  Unvoted
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className={`status-seg-btn${filterRated !== 'unvoted' ? ' active' : ''}`}
                  onClick={() => setFilterRated('voted')}
                  title={`Show films voted by ${filterVoters.join(', ')}`}
                >
                  Voted by {filterVoters.length === 1 ? filterVoters[0] : `${filterVoters.length} voters`}
                </button>
                <button
                  type="button"
                  className={`status-seg-btn status-seg-unvoted${filterRated === 'unvoted' ? ' active' : ''}`}
                  onClick={() => setFilterRated('unvoted')}
                  title={`Show films NOT voted by ${filterVoters.join(', ')}`}
                >
                  Unvoted by {filterVoters.length === 1 ? filterVoters[0] : `${filterVoters.length} voters`}
                </button>
              </>
            )}
          </div>
        </div>

        <div className="filter-bar-sep" />

        {/* More Filters Toggle */}
        <button
          type="button"
          className={`btn btn-sm btn-ghost filter-more-toggle${moreFiltersOpen || advancedFilterCount > 0 ? ' active' : ''}`}
          onClick={() => setMoreFiltersOpen(o => !o)}
          title="Toggle advanced filters (Director, Year, Voter count)"
        >
          <span>Filters{advancedFilterCount > 0 ? ` (${advancedFilterCount})` : ''}</span>
          <span className="filter-toggle-caret">{moreFiltersOpen ? '▲' : '▼'}</span>
        </button>

        {/* Reset & Count */}
        <div className="films-filter-actions">
          {filtersActive && (
            <button
              type="button"
              className="btn btn-sm btn-ghost filter-reset-active"
              onClick={resetFilters}
              title="Reset all active filters"
            >
              Reset ✕
            </button>
          )}
          <span className="filter-count-badge">
            {sorted.length} / {movies.length}
          </span>
        </div>
      </div>

      {/* ── Advanced Filters Collapsible Drawer ── */}
      {moreFiltersOpen && (
        <div className="films-advanced-drawer">
          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-director">Director</label>
            <select
              id="filter-director"
              className="select select-sm advanced-select"
              value={filterDirector}
              onChange={e => setFilterDirector(e.target.value)}
            >
              <option value="">All Directors ({directors.length})</option>
              {directors.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          </div>

          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-keyword">Theme / Keyword</label>
            <div className="keyword-input-wrapper">
              <input
                id="filter-keyword"
                list="keyword-suggestions"
                className="input input-sm advanced-select"
                placeholder="Search or pick theme…"
                value={filterKeyword}
                onChange={e => setFilterKeyword(e.target.value)}
              />
              {filterKeyword && (
                <button
                  type="button"
                  className="keyword-clear-btn"
                  onClick={() => setFilterKeyword('')}
                  title="Clear theme filter"
                >
                  ✕
                </button>
              )}
            </div>
            <datalist id="keyword-suggestions">
              {keywordOptions}
            </datalist>
          </div>

          <div className="advanced-filter-item">
            <span className="advanced-label">Release Year</span>
            <div className="advanced-range-inputs">
              <input
                className="input input-sm advanced-input"
                placeholder="From"
                value={filterYearMin}
                onChange={e => setFilterYearMin(e.target.value)}
              />
              <span className="range-dash">–</span>
              <input
                className="input input-sm advanced-input"
                placeholder="To"
                value={filterYearMax}
                onChange={e => setFilterYearMax(e.target.value)}
              />
            </div>
          </div>

          <div className="advanced-filter-item">
            <span className="advanced-label">Votes Count</span>
            <div className="advanced-range-inputs">
              <select
                className="select select-sm advanced-select-range"
                value={filterMinVoters}
                onChange={e => setFilterMinVoters(e.target.value)}
              >
                <option value="">Min</option>
                <option value="1">≥ 1</option>
                <option value="2">≥ 2</option>
                <option value="3">≥ 3</option>
                <option value="4">≥ 4</option>
                <option value="5">≥ 5</option>
              </select>
              <span className="range-dash">–</span>
              <select
                className="select select-sm advanced-select-range"
                value={filterMaxVoters}
                onChange={e => setFilterMaxVoters(e.target.value)}
              >
                <option value="">Max</option>
                <option value="0">0</option>
                <option value="1">≤ 1</option>
                <option value="2">≤ 2</option>
                <option value="3">≤ 3</option>
                <option value="4">≤ 4</option>
                <option value="5">≤ 5</option>
              </select>
            </div>
          </div>

          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-runtime">Duration</label>
            <select
              id="filter-runtime"
              className="select select-sm advanced-select"
              value={filterRuntime}
              onChange={e => handleRuntimePreset(e.target.value)}
            >
              {RUNTIME_PRESETS.map(p => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </div>

          {filterRuntime === 'custom' && (
            <div className="advanced-filter-item">
              <span className="advanced-label">Runtime (min)</span>
              <div className="advanced-range-inputs">
                <input
                  type="number"
                  className="input input-sm advanced-input"
                  placeholder="Min"
                  value={filterRuntimeMin}
                  onChange={e => setFilterRuntimeMin(e.target.value)}
                />
                <span className="range-dash">–</span>
                <input
                  type="number"
                  className="input input-sm advanced-input"
                  placeholder="Max"
                  value={filterRuntimeMax}
                  onChange={e => setFilterRuntimeMax(e.target.value)}
                />
              </div>
            </div>
          )}

          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-min-lb">Letterboxd Rating</label>
            <select
              id="filter-min-lb"
              className="select select-sm advanced-select"
              value={filterMinLb}
              onChange={e => setFilterMinLb(e.target.value)}
            >
              {LB_RATING_OPTIONS.map(o => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>

          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-provider">Streaming (GR)</label>
            <select
              id="filter-provider"
              className="select select-sm advanced-select"
              value={filterProvider}
              onChange={e => {
                const val = e.target.value;
                setFilterProvider(val);
                if (val) setFilterStream(true);
              }}
            >
              {STREAMING_PLATFORMS.map(p => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </div>

          {countriesList.length > 0 && (
            <div className="advanced-filter-item">
              <label className="advanced-label" htmlFor="filter-country">Country</label>
              <select
                id="filter-country"
                className="select select-sm advanced-select"
                value={filterCountry}
                onChange={e => setFilterCountry(e.target.value)}
              >
                <option value="">All Countries</option>
                {countriesList.map(({ country, count }) => (
                  <option key={country} value={country}>
                    {countryFlag(country)} {countryName(country)} ({count})
                  </option>
                ))}
              </select>
            </div>
          )}

          {studiosList.length > 0 && (
            <div className="advanced-filter-item">
              <label className="advanced-label" htmlFor="filter-studio">Studio</label>
              <select
                id="filter-studio"
                className="select select-sm advanced-select"
                value={filterStudio}
                onChange={e => setFilterStudio(e.target.value)}
              >
                <option value="">All Studios</option>
                {studiosList.map(({ studio, count }) => (
                  <option key={studio} value={studio}>
                    {studio} ({count})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="advanced-filter-item">
            <label className="advanced-label" htmlFor="filter-indicator">Indicator</label>
            <select
              id="filter-indicator"
              className="select select-sm advanced-select"
              value={filterIndicator}
              onChange={e => setFilterIndicator(e.target.value)}
            >
              {MOVIE_INDICATOR_OPTIONS.map(o => (
                <option key={o.id} value={o.id}>{o.label}</option>
              ))}
            </select>
          </div>

          <div className="advanced-filter-item">
            <span className="advanced-label">Awards</span>
            <button
              type="button"
              className={`filter-chip${filterAwards ? ' active' : ''}`}
              style={{ height: 30, fontSize: 12 }}
              onClick={() => setFilterAwards(a => !a)}
            >
              🏆 Award-Recognized
            </button>
          </div>

          {advancedFilterCount > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost advanced-clear-btn"
              onClick={() => {
                setFilterDirector('');
                setFilterKeyword('');
                setFilterYearMin('');
                setFilterYearMax('');
                setFilterMinVoters('');
                setFilterMaxVoters('');
                setFilterProvider('');
                setFilterRuntime('');
                setFilterRuntimeMin('');
                setFilterRuntimeMax('');
                setFilterMinLb('');
                setFilterCountry('');
                setFilterStudio('');
                setFilterAwards(false);
                setFilterIndicator('');
              }}
              title="Clear advanced filters"
            >
              Clear advanced
            </button>
          )}

          {keywordsList.length > 0 && (
            <div className="advanced-keyword-quick-pills">
              <span className="quick-pills-label">Popular Themes:</span>
              {keywordsList.slice(0, 8).map(({ keyword, count }) => {
                const isSelected = filterKeyword.toLowerCase() === keyword.toLowerCase();
                return (
                  <button
                    key={keyword}
                    type="button"
                    className={`keyword-pill-btn${isSelected ? ' active' : ''}`}
                    onClick={() => setFilterKeyword(isSelected ? '' : keyword)}
                    title={`${count} films tagged with "${keyword}"`}
                  >
                    🏷️ {keyword} <span className="pill-count">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Main content */}
      <div className="films-main">
        {loading ? (
          <div className="spinner" />
        ) : sorted.length === 0 ? (
          <div className="empty">
            <div className="empty-icon">🎬</div>
            <div className="empty-title">No films found</div>
            <div>Try adjusting your filters</div>
          </div>
        ) : (
          <>
            <div className={viewMode === 'grid' ? 'films-grid' : 'films-list'}>
              {visible.map((m) => (
                <MovieCard
                  key={m.id}
                  movie={{
                    ...m,
                    rank_global: (scoreMode === 'group' ? rankMap.group   : rankMap.fair  )[m.id] ?? null,
                    mn_rank:     (scoreMode === 'group' ? rankMap.mnGroup : rankMap.mnFair)[m.id] ?? null,
                  }}
                  onClick={() => setSelectedId(m.id)}
                  listView={viewMode === 'list'}
                  scoreMode={scoreMode}
                  onWatchlistToggle={handleWatchlistToggle}
                  activeIndicator={filterIndicator}
                />
              ))}
            </div>
            {hasMore && (
              <div style={{ textAlign: 'center', marginTop: 24 }}>
                <button className="btn btn-ghost" onClick={() => setPage(p => p + 1)}>
                  Load more ({sorted.length - visible.length} remaining)
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {selectedId && (
        <MovieModal
          movieId={selectedId}
          onClose={() => setSelectedId(null)}
          onSaved={handleSaved}
          onDeleted={handleDeleted}
          onMovieUpdated={handleMovieUpdated}
          rankData={{
            fair:    rankMap.fair[selectedId]    ?? null,
            group:   rankMap.group[selectedId]   ?? null,
            mnFair:  rankMap.mnFair[selectedId]  ?? null,
            mnGroup: rankMap.mnGroup[selectedId] ?? null,
          }}
        />
      )}
      {showAdd && (
        <AddMovieModal onClose={() => setShowAdd(false)} onAdded={handleAdded} />
      )}

      {/* ── Mobile Filter Drawer ── */}
      {mobileDrawerOpen && (
        <div className="mobile-drawer-overlay" onClick={() => setMobileDrawerOpen(false)}>
          <div className="mobile-drawer-content" onClick={e => e.stopPropagation()}>
            <div className="mobile-drawer-header">
              <div className="mobile-drawer-title-wrap">
                <h2 className="mobile-drawer-title">Filters</h2>
                <span className="mobile-drawer-count">{sorted.length} / {movies.length} films</span>
              </div>
              <div className="mobile-drawer-header-actions">
                {filtersActive && (
                  <button type="button" className="btn btn-sm btn-ghost mobile-drawer-reset" onClick={resetFilters}>
                    Reset
                  </button>
                )}
                <button
                  type="button"
                  className="mobile-drawer-close"
                  onClick={() => setMobileDrawerOpen(false)}
                  aria-label="Close filters"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="mobile-drawer-body">
              {/* Scope section */}
              <div className="mobile-drawer-section">
                <span className="mobile-section-label">Catalog Scope</span>
                <div className="filter-scope-group">
                  <button
                    type="button"
                    className={`filter-chip filter-chip-mn${filterMn ? ' active' : ''}`}
                    onClick={() => setFilterMn(m => !m)}
                  >
                    <span className="chip-icon">🎬</span> Movie Night
                  </button>
                  <button
                    type="button"
                    className={`filter-chip filter-chip-wl${filterWl ? ' active' : ''}`}
                    onClick={() => setFilterWl(w => !w)}
                  >
                    <span className="chip-icon">👁</span> Watchlist
                  </button>
                  <button
                    type="button"
                    className={`filter-chip filter-chip-stream${(filterStream || filterProvider) ? ' active' : ''}`}
                    onClick={() => {
                      if (filterStream || filterProvider) {
                        setFilterStream(false);
                        setFilterProvider('');
                      } else {
                        setFilterStream(true);
                      }
                    }}
                  >
                    <span className="chip-icon">📺</span> {filterProvider ? (STREAMING_PLATFORMS.find(p => p.id === filterProvider)?.label || 'Streaming') : 'Streaming'}
                  </button>
                </div>
              </div>

              {/* Voter & Status Cluster */}
              <div className="mobile-drawer-section">
                <span className="mobile-section-label">Voter & Rating Status</span>
                <div className="filter-voter-cluster mobile-cluster">
                  <div className="filter-voter-pills">
                    <button
                      type="button"
                      className={`voter-pill${filterVoters.length === 0 ? ' active' : ''}`}
                      onClick={() => setFilterVoters([])}
                    >
                      All
                    </button>
                    {allowedVoters.map(v => {
                      const isGuest = guestVoters.includes(v);
                      return (
                        <button
                          key={v}
                          type="button"
                          className={`voter-pill${isGuest ? ' voter-pill-guest' : ''}${filterVoters.includes(v) ? ' active' : ''}`}
                          onClick={e => toggleVoter(v, e)}
                        >
                          {v}{isGuest ? ' (Guest)' : ''}
                        </button>
                      );
                    })}
                  </div>

                  <div className="filter-status-seg mobile-seg">
                    {filterVoters.length === 0 ? (
                      <>
                        <button
                          type="button"
                          className={`status-seg-btn${filterRated === '' ? ' active' : ''}`}
                          onClick={() => setFilterRated('')}
                        >
                          All
                        </button>
                        <button
                          type="button"
                          className={`status-seg-btn${filterRated === 'voted' ? ' active' : ''}`}
                          onClick={() => setFilterRated('voted')}
                        >
                          Voted
                        </button>
                        <button
                          type="button"
                          className={`status-seg-btn status-seg-unvoted${filterRated === 'unvoted' ? ' active' : ''}`}
                          onClick={() => setFilterRated('unvoted')}
                        >
                          Unvoted
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`status-seg-btn${filterRated !== 'unvoted' ? ' active' : ''}`}
                          onClick={() => setFilterRated('voted')}
                        >
                          Voted by {filterVoters.length === 1 ? filterVoters[0] : `${filterVoters.length} voters`}
                        </button>
                        <button
                          type="button"
                          className={`status-seg-btn status-seg-unvoted${filterRated === 'unvoted' ? ' active' : ''}`}
                          onClick={() => setFilterRated('unvoted')}
                        >
                          Unvoted by {filterVoters.length === 1 ? filterVoters[0] : `${filterVoters.length} voters`}
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Streaming Platform */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-provider">Streaming Platform (GR)</label>
                <select
                  id="mobile-filter-provider"
                  className="select select-sm"
                  style={{ width: '100%' }}
                  value={filterProvider}
                  onChange={e => {
                    const val = e.target.value;
                    setFilterProvider(val);
                    if (val) setFilterStream(true);
                  }}
                >
                  {STREAMING_PLATFORMS.map(p => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
              </div>

              {/* Duration section */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-runtime">Duration</label>
                <select
                  id="mobile-filter-runtime"
                  className="select select-sm"
                  style={{ width: '100%' }}
                  value={filterRuntime}
                  onChange={e => handleRuntimePreset(e.target.value)}
                >
                  {RUNTIME_PRESETS.map(p => (
                    <option key={p.id} value={p.id}>{p.label}</option>
                  ))}
                </select>
                {filterRuntime === 'custom' && (
                  <div className="advanced-range-inputs" style={{ marginTop: 8 }}>
                    <input
                      type="number"
                      className="input input-sm advanced-input"
                      placeholder="Min"
                      value={filterRuntimeMin}
                      onChange={e => setFilterRuntimeMin(e.target.value)}
                    />
                    <span className="range-dash">–</span>
                    <input
                      type="number"
                      className="input input-sm advanced-input"
                      placeholder="Max"
                      value={filterRuntimeMax}
                      onChange={e => setFilterRuntimeMax(e.target.value)}
                    />
                  </div>
                )}
              </div>

              {/* Letterboxd Rating section */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-lb">Letterboxd Rating</label>
                <select
                  id="mobile-filter-lb"
                  className="select select-sm"
                  style={{ width: '100%' }}
                  value={filterMinLb}
                  onChange={e => setFilterMinLb(e.target.value)}
                >
                  {LB_RATING_OPTIONS.map(o => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>

              {/* Director section */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-director">Director</label>
                <select
                  id="mobile-filter-director"
                  className="select select-sm"
                  style={{ width: '100%' }}
                  value={filterDirector}
                  onChange={e => setFilterDirector(e.target.value)}
                >
                  <option value="">All Directors ({directors.length})</option>
                  {directors.map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>

              {/* Theme / Keyword section */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-keyword">Theme / Keyword</label>
                <div className="keyword-input-wrapper" style={{ width: '100%' }}>
                  <input
                    id="mobile-filter-keyword"
                    list="keyword-suggestions"
                    className="input input-sm"
                    style={{ width: '100%', paddingRight: 26 }}
                    placeholder="Search or pick theme (e.g. neo-noir, heist)..."
                    value={filterKeyword}
                    onChange={e => setFilterKeyword(e.target.value)}
                  />
                  {filterKeyword && (
                    <button
                      type="button"
                      className="keyword-clear-btn"
                      onClick={() => setFilterKeyword('')}
                      title="Clear theme filter"
                    >
                      ✕
                    </button>
                  )}
                </div>
                {keywordsList.length > 0 && (
                  <div className="mobile-keyword-quick-pills">
                    {keywordsList.slice(0, 8).map(({ keyword, count }) => {
                      const isSelected = filterKeyword.toLowerCase() === keyword.toLowerCase();
                      return (
                        <button
                          key={keyword}
                          type="button"
                          className={`keyword-pill-btn${isSelected ? ' active' : ''}`}
                          onClick={() => setFilterKeyword(isSelected ? '' : keyword)}
                        >
                          🏷️ {keyword} <span className="pill-count">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Indicator */}
              <div className="mobile-drawer-section">
                <label className="mobile-section-label" htmlFor="mobile-filter-indicator">Indicator</label>
                <select
                  id="mobile-filter-indicator"
                  className="select select-sm"
                  style={{ width: '100%' }}
                  value={filterIndicator}
                  onChange={e => setFilterIndicator(e.target.value)}
                >
                  {MOVIE_INDICATOR_OPTIONS.map(o => (
                    <option key={o.id} value={o.id}>{o.label}</option>
                  ))}
                </select>
              </div>

              {/* Release Year */}
              <div className="mobile-drawer-section">
                <span className="mobile-section-label">Release Year</span>
                <div className="advanced-range-inputs">
                  <input
                    className="input input-sm advanced-input"
                    placeholder="From"
                    value={filterYearMin}
                    onChange={e => setFilterYearMin(e.target.value)}
                  />
                  <span className="range-dash">–</span>
                  <input
                    className="input input-sm advanced-input"
                    placeholder="To"
                    value={filterYearMax}
                    onChange={e => setFilterYearMax(e.target.value)}
                  />
                </div>
              </div>

              {/* Votes Count */}
              <div className="mobile-drawer-section">
                <span className="mobile-section-label">Votes Count</span>
                <div className="advanced-range-inputs">
                  <select
                    className="select select-sm advanced-select-range"
                    value={filterMinVoters}
                    onChange={e => setFilterMinVoters(e.target.value)}
                  >
                    <option value="">Min</option>
                    <option value="1">≥ 1</option>
                    <option value="2">≥ 2</option>
                    <option value="3">≥ 3</option>
                    <option value="4">≥ 4</option>
                    <option value="5">≥ 5</option>
                  </select>
                  <span className="range-dash">–</span>
                  <select
                    className="select select-sm advanced-select-range"
                    value={filterMaxVoters}
                    onChange={e => setFilterMaxVoters(e.target.value)}
                  >
                    <option value="">Max</option>
                    <option value="0">0</option>
                    <option value="1">≤ 1</option>
                    <option value="2">≤ 2</option>
                    <option value="3">≤ 3</option>
                    <option value="4">≤ 4</option>
                    <option value="5">≤ 5</option>
                  </select>
                </div>
              </div>
            </div>

            <div className="mobile-drawer-footer">
              <button
                type="button"
                className="btn btn-primary mobile-drawer-apply"
                onClick={() => setMobileDrawerOpen(false)}
              >
                Show {sorted.length} Films
              </button>
            </div>
          </div>
        </div>
      )}

      <Toast />
    </div>
  );
}
