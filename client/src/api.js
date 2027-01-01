const BASE = '/api';

async function request(path, options = {}) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    ...options,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || res.statusText);
  }
  if (res.status === 204) return null;
  return res.json();
}

export const api = {
  getMovies: (params = {}) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== '' && v !== false))
    ).toString();
    return request(`/movies${qs ? `?${qs}` : ''}`);
  },
  getMovie: (id) => request(`/movies/${id}`),
  createMovie: (data) => request('/movies', { method: 'POST', body: data }),
  updateMovie: (id, data) => request(`/movies/${id}`, { method: 'PATCH', body: data }),
  deleteMovie: (id) => request(`/movies/${id}`, { method: 'DELETE' }),
  getMovieHistory: (id) => request(`/movies/${id}/history`),
  getMovieTrailer: (id) => request(`/movies/${id}/trailer`),
  getMovieAwards: (id) => request(`/movies/${id}/awards`),
  getMovieWikidata: (id) => request(`/movies/${id}/wikidata`),
  getDirectorProfile: (name) => request(`/movies/director-profile?name=${encodeURIComponent(name)}`),
  getMovieWatchProviders: (id) => request(`/movies/${id}/watch-providers`),
  syncMovieLetterboxd: (id) => request(`/movies/${id}/sync-letterboxd`, { method: 'POST' }),
  getDirectors: () => request('/movies/directors'),
  getKeywords: () => request('/movies/keywords'),
  getCountries: () => request('/movies/countries'),
  getStudios: () => request('/movies/studios'),
  imdbSearch: (title, year) => request(`/movies/imdb-search?title=${encodeURIComponent(title)}&year=${encodeURIComponent(year || '')}`),
  imdbDetail: (imdbId) => request(`/movies/imdb-detail?imdbId=${encodeURIComponent(imdbId)}`),
  reorderTop10: (order, voter) => request('/movies/top10', { method: 'PUT', body: voter ? { order, voter } : { order } }),
  getTop10: (voter) => request(`/movies/top10/${encodeURIComponent(voter)}`),
  getTop10Counts: () => request('/movies/top10-counts'),
  getRankings: (params = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([, v]) => v != null))).toString();
    return request(`/rankings${qs ? `?${qs}` : ''}`);
  },
  getRecommendations: (weights = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(weights).filter(([,v]) => v != null))).toString();
    return request(`/recommendations${qs ? `?${qs}` : ''}`);
  },
  getPredictionAccuracy: (params = {}) => {
    const qs = new URLSearchParams(Object.fromEntries(Object.entries(params).filter(([,v]) => v != null))).toString();
    return request(`/recommendations/accuracy${qs ? `?${qs}` : ''}`);
  },
  getSessionContenders: (data = {}) => request('/session/contenders', { method: 'POST', body: data }),
  toggleWatchlistVote: (id, targetVoter) => request(`/movies/${id}/watchlist-vote`, { method: 'POST', body: targetVoter ? { targetVoter } : undefined }),
  resetWatchlist: (mode) => request('/movies/watchlist/reset', { method: 'POST', body: { mode } }),
  // movieId flags which lists already contain that film (has_film) for the modal picker.
  getLists: (movieId) => request(`/lists${movieId ? `?movieId=${movieId}` : ''}`),
  // key is a slug, an old slug, or a numeric id — all three resolve server-side.
  getList: (key) => request(`/lists/${encodeURIComponent(key)}`),
  createList: (data) => request('/lists', { method: 'POST', body: data }),
  updateList: (id, data) => request(`/lists/${id}`, { method: 'PATCH', body: data }),
  deleteList: (id) => request(`/lists/${id}`, { method: 'DELETE' }),
  addToList: (id, movieId) => request(`/lists/${id}/items`, { method: 'POST', body: { movie_id: movieId } }),
  removeFromList: (id, movieId) => request(`/lists/${id}/items/${movieId}`, { method: 'DELETE' }),
  reorderList: (id, order) => request(`/lists/${id}/items`, { method: 'PUT', body: { order } }),
  browseMdbLists: (q = '', { mine = false } = {}) => {
    const params = new URLSearchParams();
    if (mine) params.set('mine', '1');
    else if (q) params.set('q', q);
    const qs = params.toString();
    return request(`/lists/mdblist/browse${qs ? `?${qs}` : ''}`);
  },
  previewMdbList: (listId, { external = false } = {}) =>
    request(`/lists/mdblist/${encodeURIComponent(listId)}/preview${external ? '?external=1' : ''}`),
  importMdbList: (data) => request('/lists/mdblist/import', { method: 'POST', body: data }),
  getListMdbProgress: (key) => request(`/lists/${encodeURIComponent(key)}/mdblist-progress`),
  syncListMdbList: (key) => request(`/lists/${encodeURIComponent(key)}/sync-mdblist`, { method: 'POST' }),
  addExternalToList: (key, data) => request(`/lists/${encodeURIComponent(key)}/add-external`, { method: 'POST', body: data }),
  addAllMissingToList: (key) => request(`/lists/${encodeURIComponent(key)}/add-all-missing`, { method: 'POST' }),
  askChat: (messages) => request('/chat', { method: 'POST', body: { messages } }),
  login: (identifier, password) => request('/auth/login', { method: 'POST', body: { identifier, password } }),
  logout: () => request('/auth/logout', { method: 'POST' }),
  me: () => request('/auth/me'),
  switchGroup: (groupId) => request('/auth/switch-group', { method: 'POST', body: { groupId } }),
  changePassword: (currentPassword, newPassword) => request('/auth/change-password', { method: 'POST', body: { currentPassword, newPassword } }),
  updateAvatar: (avatarUrl) => request('/auth/avatar', { method: 'POST', body: { avatarUrl } }),
  getGroups: () => request('/auth/groups'),
  createGroup: (data) => request('/auth/groups', { method: 'POST', body: data }),
  updateGroup: (groupId, data) => request(`/auth/groups/${groupId}`, { method: 'PATCH', body: data }),
  addGroupMember: (groupId, data) => request(`/auth/groups/${groupId}/members`, { method: 'POST', body: data }),
  registerUser: (data) => request('/auth/register', { method: 'POST', body: data }),
  getAllVoters: () => request('/auth/voters'),
  adminGetUsers: () => request('/admin/users'),
  adminCreateUser: (data) => request('/admin/users', { method: 'POST', body: data }),
  adminResetPassword: (userId) => request(`/admin/users/${userId}/reset-password`, { method: 'POST' }),
  adminToggleRole: (userId) => request(`/admin/users/${userId}/toggle-admin`, { method: 'POST' }),
  adminUpdateAvatar: (userId, avatarUrl) => request(`/admin/users/${userId}/avatar`, { method: 'PUT', body: { avatarUrl } }),
  adminAssignGroup: (userId, groupId) => request(`/admin/users/${userId}/groups`, { method: 'POST', body: { groupId } }),
  adminRemoveGroup: (userId, groupId) => request(`/admin/users/${userId}/groups/${groupId}`, { method: 'DELETE' }),
  adminSetUserGroups: (userId, groupIds, roles) => request(`/admin/users/${userId}/groups`, { method: 'PUT', body: { groupIds, roles } }),
  adminGetGroups: () => request('/admin/groups'),
  adminUpdateGroup: (groupId, data) => request(`/admin/groups/${groupId}`, { method: 'PATCH', body: data }),
  adminGetSessions: () => request('/admin/sessions'),
  adminRevokeSession: (sid) => request(`/admin/sessions/${encodeURIComponent(sid)}`, { method: 'DELETE' }),
  adminPruneSessions: () => request('/admin/sessions/prune', { method: 'POST' }),
  adminRevokeUserSessions: (userId) => request(`/admin/users/${userId}/revoke-sessions`, { method: 'POST' }),
  adminGetLetterboxdSyncStatus: () => request('/admin/letterboxd-sync/status'),
  adminRunLetterboxdSync: (data) => request('/admin/letterboxd-sync/run', { method: 'POST', body: data }),
  adminStopLetterboxdSync: () => request('/admin/letterboxd-sync/stop', { method: 'POST' }),
  getRecap: (params = {}) => {
    const qs = new URLSearchParams(
      Object.fromEntries(Object.entries(params).filter(([, v]) => v != null && v !== ''))
    ).toString();
    return request(`/recap${qs ? `?${qs}` : ''}`);
  },
  adminGetRecapSettings: () => request('/admin/recap/settings'),
  adminUpdateRecapSettings: (data) => request('/admin/recap/settings', { method: 'POST', body: data }),
};