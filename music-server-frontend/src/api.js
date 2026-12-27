// REVERT TO WORKING APPROACH FROM fa38d3de9 COMMIT
// Both frontend and backend are in same container
// Use relative URLs - no explicit API_BASE needed
// Container internal routing handles the rest

import { getAuthToken } from './utils/tokenUtils.js';

const API_BASE = ''; // Empty = relative URLs like the working version

export { API_BASE };

export async function apiFetch(path, options = {}) {
    const headers = options.headers || {};
    const token = getAuthToken();
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    } else if (path !== '/api/v1/user/login') {
        console.warn('apiFetch: No JWT token found for:', path);
    }
    // Prevent cached 304 responses which can return empty bodies and break JSON parsing
    headers['Cache-Control'] = 'no-cache';
    headers['Pragma'] = 'no-cache';
    if (!headers['Content-Type'] && !(options.body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
    }
    const finalOptions = { ...options, headers };
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    console.debug('apiFetch:', { path, url, method: options.method || 'GET', hasToken: !!token });
    const res = await fetch(url, finalOptions);
    if (!res.ok) {
        console.error('apiFetch failed:', { path, status: res.status, statusText: res.statusText });
        
        // Handle 401 Unauthorized - likely expired JWT token (but not for login endpoint)
        if (res.status === 401 && path !== '/api/v1/user/login') {
            console.warn('JWT token expired or invalid, clearing session');
            localStorage.removeItem('token');
            localStorage.removeItem('username');
            localStorage.removeItem('isAdmin');
            // Reload page to force login
            window.location.reload();
            return res;
        }
    }
    return res;
}

// For Subsonic endpoints - JWT-ONLY authentication (no legacy fallback)
export async function subsonicFetch(endpoint, params = {}) {
    const allParams = new URLSearchParams({
        v: '1.16.1', c: 'AudioMuse-AI', f: 'json', ...params
    });
    
    // FRONTEND USES JWT ONLY - no username/password in querystring
    const token = getAuthToken();
    const headers = {};
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    } else {
        console.error('No JWT token found for subsonicFetch call to:', endpoint);
        throw new Error('No JWT token found. Please log in again.');
    }

    const url = `${API_BASE}/rest/${endpoint}?${allParams.toString()}`;
    console.debug('subsonicFetch:', { endpoint, url, hasToken: !!token });
    
    const res = await fetch(url, { headers });
    if (!res.ok) {
        console.error('subsonicFetch failed:', { endpoint, status: res.status, statusText: res.statusText });
        
        // Handle 401 Unauthorized - likely expired JWT token
        if (res.status === 401) {
            console.warn('JWT token expired or invalid, clearing session');
            localStorage.removeItem('token');
            localStorage.removeItem('username');
            localStorage.removeItem('isAdmin');
            // Reload page to force login
            window.location.reload();
            return;
        }
        
        const data = await res.json().catch(() => null);
        throw new Error(data?.['subsonic-response']?.error?.message || `Server error: ${res.status} - ${res.statusText}`);
    }
    const data = await res.json();
    return data['subsonic-response'];
}

// Add many songs to a playlist in a few batched requests instead of one request
// per song. Uses repeated songIdToAdd params (Subsonic append semantics) and
// chunks them so the request URL stays a reasonable length for large playlists.
export async function addSongsToPlaylist(playlistId, songIds) {
    const ids = (songIds || []).filter(Boolean);
    const CHUNK = 300;
    const token = getAuthToken();
    if (!token) {
        throw new Error('No JWT token found. Please log in again.');
    }
    for (let i = 0; i < ids.length; i += CHUNK) {
        const chunk = ids.slice(i, i + CHUNK);
        const params = new URLSearchParams({ v: '1.16.1', c: 'AudioMuse-AI', f: 'json', playlistId });
        chunk.forEach(id => params.append('songIdToAdd', id));
        const res = await fetch(`${API_BASE}/rest/updatePlaylist.view?${params.toString()}`, {
            headers: { Authorization: `Bearer ${token}` }
        });
        if (!res.ok) {
            throw new Error(`Failed to add songs to playlist: ${res.status}`);
        }
    }
}

// Star/Unstar functions
export async function starSong(songId) {
    return await subsonicFetch('star.view', { id: songId });
}

export async function unstarSong(songId) {
    return await subsonicFetch('unstar.view', { id: songId });
}

export async function getStarredSongs() {
    return await subsonicFetch('getStarred.view');
}

export async function starAlbum(albumId) {
    return await subsonicFetch('star.view', { albumId });
}

export async function unstarAlbum(albumId) {
    return await subsonicFetch('unstar.view', { albumId });
}

export async function starArtist(artistId) {
    return await subsonicFetch('star.view', { artistId });
}

export async function unstarArtist(artistId) {
    return await subsonicFetch('unstar.view', { artistId });
}

// Genre functions
export async function getGenres() {
    return await subsonicFetch('getGenres.view');
}

export async function getSongsByGenre(genre, params = {}) {
    return await subsonicFetch('getSongsByGenre.view', { genre, ...params });
}

// Enhanced search with genre support
export async function searchMusic(query, params = {}) {
    return await subsonicFetch('search3.view', { artistCount: 0, albumCount: 0, query, ...params });
}

// Enhanced album list with genre filtering
export async function getAlbums(params = {}) {
    return await subsonicFetch('getAlbumList2.view', { type: 'alphabeticalByArtist', ...params });
}

// Rescan functionality for admin
export async function rescanLibrary() {
    const res = await apiFetch('/api/v1/admin/scan/rescan', { method: 'POST' });
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Rescan failed: ${res.status}`);
    }
    return await res.json();
}

// Discovery views
export async function getMusicCounts(genre = '') {
    const params = genre ? `?genre=${encodeURIComponent(genre)}` : '';
    const res = await apiFetch(`/api/v1/counts${params}`);
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load counts: ${res.status}`);
    }
    return await res.json();
}

export async function getRecentlyAdded(limit = 50, offset = 0, genre = '') {
    const params = new URLSearchParams({ limit, offset });
    if (genre) params.set('genre', genre);
    const res = await apiFetch(`/api/v1/recently-added?${params.toString()}`);
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load recently added: ${res.status}`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
}

export async function getMostPlayed(limit = 50, offset = 0, genre = '') {
    const params = new URLSearchParams({ limit, offset });
    if (genre) params.set('genre', genre);
    const res = await apiFetch(`/api/v1/most-played?${params.toString()}`);
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load most played: ${res.status}`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
}

export async function getRecentlyPlayed(limit = 50, offset = 0, genre = '') {
    const params = new URLSearchParams({ limit, offset });
    if (genre) params.set('genre', genre);
    const res = await apiFetch(`/api/v1/recently-played?${params.toString()}`);
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load recently played: ${res.status}`);
    }
    const data = await res.json();
    return Array.isArray(data) ? data : [];
}

// Radio API functions
export async function saveRadio(radioId, { name, items, temperature, subtractDistance, vocalMode }) {
    const res = await apiFetch(radioId ? `/api/radios/${radioId}` : '/api/radios', {
        method: radioId ? 'PUT' : 'POST',
        body: JSON.stringify({
            name,
            seed_songs: JSON.stringify(items),
            temperature,
            subtract_distance: subtractDistance,
            vocal_mode: vocalMode
        })
    });
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to save radio: ${res.status}`);
    }
    return await res.json();
}

export async function runAlchemy({ items, n = 200, temperature, subtractDistance, vocalMode, preview }) {
    const res = await apiFetch('/api/alchemy', {
        method: 'POST',
        body: JSON.stringify({
            items: items.map(({ id, op, type }) => ({ id, op, type: type || 'song' })),
            n,
            temperature,
            subtract_distance: subtractDistance,
            ...(vocalMode && vocalMode !== 'mixed' ? { vocal_mode: vocalMode } : {}),
            ...(preview ? { preview: true } : {})
        })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
        throw new Error(typeof data.error === 'string' ? data.error : `Alchemy failed: ${res.status}`);
    }
    const songs = (data.results || []).map(({ item_id, title, author, artist }) => ({
        id: item_id, title: title || '', artist: author || artist || ''
    }));
    const notes = (data.ignored_anchors || []).map(({ name, problem }) => `Anchor "${name}" was ignored: ${problem}.`);
    if (data.shortfall > 0) notes.push(`${songs.length} of ${data.requested} songs qualified.`);
    return { data, songs, notes };
}

export async function getRadioSongs(radioId, radioName) {
    const seed = await getRadioSeed(radioId);
    const { songs, notes } = await runAlchemy({
        items: JSON.parse(seed.seed_songs),
        temperature: seed.temperature,
        subtractDistance: seed.subtract_distance,
        vocalMode: seed.vocal_mode
    });
    return { notes, songs: songs.map(song => ({ ...song, _radioId: radioId, _radioName: radioName, _isRadioSong: true })) };
}

export async function getRadios() {
    const res = await apiFetch('/api/radios');
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load radios: ${res.status}`);
    }
    return await res.json();
}

export async function getRadioSeed(radioId) {
    const res = await apiFetch(`/api/radios/${radioId}/seed`);
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to load radio seed: ${res.status}`);
    }
    return await res.json();
}

export async function deleteRadio(radioId) {
    const res = await apiFetch(`/api/radios/${radioId}`, { method: 'DELETE' });
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to delete radio: ${res.status}`);
    }
    return await res.json();
}

export async function updateRadioName(radioId, name) {
    const res = await apiFetch(`/api/radios/${radioId}/name`, {
        method: 'PUT',
        body: JSON.stringify({ name })
    });
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to update radio: ${res.status}`);
    }
    return await res.json();
}

// Similar artists function
export async function getSimilarArtists(artistId, count = 20) {
    return await subsonicFetch('getSimilarArtists2.view', { id: artistId, count });
}

// AudioMuse similar artists - pass artist NAME directly
export async function getAudioMuseSimilarArtists(artistName, count = 10) {
    const token = getAuthToken();
    const headers = {};
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }
    const response = await fetch('/api/similar_artists?artist=' + encodeURIComponent(artistName) + '&n=' + count, {
        headers
    });
    if (!response.ok) {
        throw new Error(`HTTP error! status: ${response.status}`);
    }
    return await response.json();
}

const vocalParam = vocalMode => (vocalMode && vocalMode !== 'mixed' ? { vocal_mode: vocalMode } : {});
const listOf = songs => (Array.isArray(songs) ? songs : [songs].filter(Boolean));

export async function getSimilarSongs(id, count, vocalMode) {
    const data = await subsonicFetch('getSimilarSongs.view', { id, count, ...vocalParam(vocalMode) });
    return listOf(data.similarSongs?.song);
}

export async function getSongPath(startId, endId, vocalMode) {
    const data = await subsonicFetch('getSongPath.view', { startId, endId, ...vocalParam(vocalMode) });
    return listOf(data.directory?.song);
}

export async function getSonicFingerprint(vocalMode) {
    const data = await subsonicFetch('getSonicFingerprint.view', vocalParam(vocalMode));
    return listOf(data.directory?.song);
}

async function readAnswer(res) {
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Search failed: ${res.status}`);
    return data;
}

async function textSearch(path, search) {
    return readAnswer(await apiFetch(path, { method: 'POST', body: JSON.stringify({ limit: 50, ...search }) }));
}

export function clapSearch(query, { vocalMode, steering = [] } = {}) {
    return textSearch('/api/clap/search', { query, ...vocalParam(vocalMode), ...(steering.length ? { steering } : {}) });
}

export function semanticSearch(query) {
    return textSearch('/api/semantic-search', { query });
}

export function lyricsThemeSearch(targets) {
    return textSearch('/api/lyrics/search/axes', { targets });
}

export async function getLyricsThemes() {
    const { axes = {} } = await readAnswer(await apiFetch('/api/lyrics/axes'));
    if (!Object.keys(axes).length) throw new Error('Lyrics search is not available in AudioMuse-AI.');
    return axes;
}

export async function getSearchConcepts() {
    const { available, categories, alpha_steps: steps, default_alpha: start = 3, max_terms: max = 10 } = await readAnswer(await apiFetch('/api/clap/concepts'));
    if (!available || !categories?.length || !steps?.length) return null;
    return { categories, steps, max, start: steps.includes(start) ? start : steps[0] };
}

export async function getClapTopQueries() {
    const res = await apiFetch('/api/clap/top_queries');
    if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.error || `Failed to fetch queries: ${res.status}`);
    }
    return await res.json();
}

export async function searchByRecording(clip, count, signal, vocalMode) {
    const form = new FormData();
    form.append('clip', clip, clip.name);
    form.append('n_results', String(count));
    const query = new URLSearchParams(vocalParam(vocalMode)).toString();
    return readAnswer(await apiFetch(`/api/v1/recording/search${query && `?${query}`}`, { method: 'POST', body: form, signal }));
}

export async function warmRecordingSearch() {
    await apiFetch('/api/v1/recording/warmup', { method: 'POST' });
}
