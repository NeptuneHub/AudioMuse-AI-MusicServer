import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, searchMusic, subsonicFetch } from '../api';
import { createMusicMap, topGenre } from '../map/musicMap';
import InstrumentalFilter from './InstrumentalFilter.jsx';

const MAX_SELECTION = 1000;
const MAX_DETAILS = 100;
const RETRY_MS = 2000;
const OVERLAYS = [['search', 'Search'], ['path', 'Path line'], ['points', 'Path points']];
const TOOL = 'border-2 hover:scale-105 transition-all px-3 py-1 rounded-lg font-semibold text-xs disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100';
const CHIP = 'text-xs px-2 py-1 border rounded transition-all';
const ICON = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };

async function fetchJson(path) {
    const response = await apiFetch(path);
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${response.status}`);
    return data;
}

const vocalQuery = mode => (mode === 'mixed' ? '' : `&vocal_mode=${mode}`);

function asSong(item) {
    const [x, y] = item.embedding_2d || [];
    return {
        id: String(item.item_id), x, y, title: item.title || '(unknown)',
        artist: item.artist || item.author || '', genre: topGenre(item.mood_vector),
    };
}

export default function Map({ onNavigate, onAddToQueue, onPlay }) {
    const [vocalMode, setVocalMode] = useState('mixed');
    const [status, setStatus] = useState('Loading...');
    const [total, setTotal] = useState(0);
    const [genres, setGenres] = useState([]);
    const [hidden, setHidden] = useState(() => new Set());
    const hiddenRef = useRef(hidden);
    const isPathRef = useRef(false);
    const [selection, setSelection] = useState([]);
    const [overlays, setOverlays] = useState({ search: true, path: true, points: true });
    const [lasso, setLasso] = useState(false);
    const [touch, setTouch] = useState(() => window.matchMedia('(pointer: coarse)').matches);
    const [query, setQuery] = useState('');
    const [suggestions, setSuggestions] = useState([]);
    const [busy, setBusy] = useState(false);
    const hostRef = useRef(null);
    const mapRef = useRef(null);
    const songsRef = useRef(new window.Map());
    const selectionRef = useRef([]);
    const runRef = useRef(0);

    const select = useCallback(songs => {
        selectionRef.current = songs;
        setSelection(songs);
        mapRef.current?.setSelection(songs);
    }, []);

    const pick = useCallback(ids => {
        const chosen = new Set(selectionRef.current.map(song => song.id));
        const added = ids.filter(id => !chosen.has(id)).map(id => songsRef.current.get(id)).filter(Boolean);
        const kept = added.slice(0, MAX_SELECTION - chosen.size);
        if (kept.length) select([...selectionRef.current, ...kept]);
        setStatus(kept.length < added.length
            ? `Selected ${selectionRef.current.length} songs, the most a selection can hold`
            : `Selected ${selectionRef.current.length} songs`);
    }, [select]);

    const clear = useCallback(() => {
        isPathRef.current = false;
        select([]);
    }, [select]);

    const showCount = useCallback(() => {
        const filtered = hiddenRef.current;
        let count = 0;
        songsRef.current.forEach(song => { if (!song.offMap && !filtered.has(song.genre)) count++; });
        setStatus(`Showing ${count} songs${filtered.size ? ' (filtered)' : ''}`);
    }, []);

    const load = useCallback(async mode => {
        const path = `/api/map?percent=100${vocalQuery(mode)}`;
        const run = ++runRef.current;
        const map = mapRef.current;
        const isCurrent = () => run === runRef.current && map === mapRef.current;
        clear();
        setStatus('Loading...');
        try {
            let data = await fetchJson(path);
            while (data.building && isCurrent()) {
                setStatus('AudioMuse-AI has just started and is still preparing the map. It will appear here by itself.');
                await new Promise(resolve => setTimeout(resolve, RETRY_MS));
                if (isCurrent()) data = await fetchJson(path);
            }
            if (!isCurrent()) return;
            const songs = (data.items || []).filter(item => item.embedding_2d).map(asSong);
            songsRef.current = new window.Map(songs.map(song => [song.id, song]));
            const drawing = map.load(songs, data.genres || []);
            setTotal(songs.length);
            setGenres((data.genres || []).map(genre => genre.name));
            const drawn = await drawing;
            if (!isCurrent()) return;
            map.setSelection(selectionRef.current);
            if (!songs.length) setStatus(mode === 'mixed' ? 'The map is empty. Run a song analysis in AudioMuse-AI first.' : 'No songs on the map match this filter.');
            else if (drawn) showCount();
        } catch (error) {
            if (!isCurrent()) return;
            console.error('The map did not load:', error);
            setStatus(`The map did not load: ${error.message}`);
        }
    }, [clear, showCount]);

    useEffect(() => {
        const map = createMusicMap({ host: hostRef.current, onPick: pick, onError: setStatus });
        mapRef.current = map;
        load('mixed');
        return () => {
            mapRef.current = null;
            map.destroy();
        };
    }, [load, pick]);

    useEffect(() => {
        const pointer = window.matchMedia('(pointer: coarse)');
        const follow = () => setTouch(pointer.matches);
        pointer.addEventListener('change', follow);
        return () => pointer.removeEventListener('change', follow);
    }, []);

    useEffect(() => {
        const text = query.trim();
        let live = true;
        if (text.length < 2) {
            setSuggestions([]);
            return;
        }
        const timer = setTimeout(async () => {
            try {
                const data = await searchMusic(text, { songCount: 50 });
                const found = data.searchResult3?.song || data.searchResult2?.song || [];
                if (live) setSuggestions([].concat(found));
            } catch (error) {
                console.warn('The map search failed:', error);
                if (live) setSuggestions([]);
            }
        }, 250);
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [query]);

    const changeVocalMode = mode => {
        setVocalMode(mode);
        load(mode);
    };

    const showGenres = next => {
        hiddenRef.current = next;
        setHidden(next);
        mapRef.current.hideGenres(next).catch(error => setStatus(`The map did not update: ${error.message}`));
        showCount();
    };

    const toggleGenre = genre => {
        const next = new Set(hidden);
        if (!next.delete(genre)) next.add(genre);
        showGenres(next);
    };

    const toggleOverlay = name => {
        const shown = mapRef.current.toggle(name);
        setOverlays(current => ({ ...current, [name]: shown }));
    };

    const toggleLasso = () => {
        mapRef.current.setLasso(!lasso);
        setLasso(!lasso);
    };

    const findSong = id => {
        setQuery('');
        const song = songsRef.current.get(String(id));
        if (!song) {
            setStatus(vocalMode === 'mixed' ? 'This song is not on the map: AudioMuse-AI has not analysed it.' : 'This song is not on the map with this filter.');
            return;
        }
        pick([song.id]);
        mapRef.current.setSearch(song);
        setStatus(`Highlighted: ${song.title} - ${song.artist}`);
    };

    const selectedSongs = () => Promise.all(selection.map(({ id, title, artist }) => {
        const known = { id, title, artist };
        if (selection.length > MAX_DETAILS) return known;
        return subsonicFetch('getSong.view', { id }).then(data => data.song || known).catch(() => known);
    }));

    const play = async () => {
        setBusy(true);
        const songs = await selectedSongs();
        setBusy(false);
        const arrange = !isPathRef.current;
        onPlay(songs[0], songs, { arrange });
        onNavigate({ page: 'songs', title: 'Playing from Map', filter: { preloadedSongs: songs, arrange } });
    };

    const queue = async () => {
        setBusy(true);
        const songs = await selectedSongs();
        setBusy(false);
        songs.forEach(song => onAddToQueue(song));
        setStatus(`Added ${songs.length} songs to the queue`);
    };

    const buildPath = async () => {
        const run = runRef.current;
        const stops = selection.slice();
        const walk = [stops[0]];
        const steps = new window.Map([[stops[0].id, 1]]);
        let problem = '';
        setBusy(true);
        setStatus('Finding the path...');
        for (let i = 0; i + 1 < stops.length; i++) {
            let segment = [stops[i + 1]];
            let found = false;
            try {
                const params = new URLSearchParams({ start_song_id: stops[i].id, end_song_id: stops[i + 1].id, max_steps: 25 });
                const { path } = await fetchJson(`/api/map/path?${params}${vocalQuery(vocalMode)}`);
                found = Boolean(path?.length);
                if (found) segment = path.map(asSong).map(song => songsRef.current.get(song.id) || { ...song, offMap: true });
                else problem = 'no path between two of the songs';
            } catch (error) {
                console.warn('A part of the path failed:', error);
                problem = error.message;
            }
            if (run !== runRef.current) {
                setBusy(false);
                return;
            }
            for (const song of segment) {
                if (steps.has(song.id)) continue;
                walk.push(song);
                steps.set(song.id, walk.length);
                if (!songsRef.current.has(song.id)) songsRef.current.set(song.id, song);
            }
            if (found) mapRef.current.addPath(segment.map(song => ({ ...song, step: steps.get(song.id) })), steps);
            isPathRef.current = true;
            select(walk.slice());
        }
        setBusy(false);
        setStatus(`Path of ${walk.length} songs${problem ? ` (a part is missing: ${problem})` : ''}`);
    };

    const canPath = selection.length >= 2 && selection.length <= 10;

    return (
        <div className="text-gray-100">
            <div className="mb-2 flex gap-2 items-center flex-wrap">
                <div className="relative w-full sm:w-64">
                    <input
                        value={query}
                        onChange={event => setQuery(event.target.value)}
                        placeholder="Find a song on the map..."
                        aria-label="Find a song on the map"
                        className="bg-gray-800 border border-gray-700 text-gray-100 rounded px-2 py-1.5 text-sm w-full"
                    />
                    {suggestions.length > 0 && (
                        <ul className="absolute z-10 left-0 right-0 mt-1 bg-gray-800 border border-gray-700 rounded text-sm max-h-64 overflow-auto">
                            {suggestions.map(song => (
                                <li key={song.id}>
                                    <button type="button" className="w-full text-left px-2 py-1.5 hover:bg-gray-700" onClick={() => findSong(song.id)}>
                                        {song.title} <span className="text-gray-400">- {song.artist}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                <InstrumentalFilter value={vocalMode} onChange={changeVocalMode} compact />
                <button type="button" onClick={() => load(vocalMode)} className={`${TOOL} border-gray-500 text-gray-400 bg-gray-500/10 hover:bg-gray-500/20`}>Refresh</button>
                {touch && (
                    <button
                        type="button"
                        aria-pressed={lasso}
                        onClick={toggleLasso}
                        className={`${TOOL} ${lasso ? 'border-teal-500 text-teal-400 bg-teal-500/20' : 'border-gray-500 text-gray-400 bg-gray-500/10'}`}
                    >
                        {lasso ? 'Done selecting' : 'Select area'}
                    </button>
                )}
                <p role="status" className="text-gray-300 text-xs">{status}</p>
            </div>

            <div ref={hostRef} className="music-map" data-testid="music-map">
                {!total && <div className="map-message" aria-hidden="true">{status}</div>}
                <div className="map-buttons">
                    {!touch && (
                        <button type="button" aria-label="Lasso" aria-pressed={lasso} title="Drag on the map to select songs (or hold Shift and drag)" onClick={toggleLasso}>
                            <svg {...ICON}><ellipse cx="12" cy="9" rx="9" ry="6" strokeDasharray="4 3" /><path d="M7 14c-2 1-2 4 0 4s3 1 2 3" /></svg>
                        </button>
                    )}
                    <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => mapRef.current.zoom(1.8)}><svg {...ICON}><path d="M12 5v14M5 12h14" /></svg></button>
                    <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => mapRef.current.zoom(1 / 1.8)}><svg {...ICON}><path d="M5 12h14" /></svg></button>
                    <button type="button" aria-label="Show the whole map" title="Show the whole map" onClick={() => mapRef.current.fit()}><svg {...ICON}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg></button>
                </div>
            </div>
            <p className="mt-1 text-center text-xs text-gray-400">
                {touch
                    ? 'One finger moves the map, two fingers zoom, a tap selects a song.'
                    : 'Drag to move, scroll to zoom, click to select a song. Hold Shift and drag to select an area.'}
            </p>

            <section className="mt-3 bg-gray-800 border border-gray-700 rounded p-3" aria-label="Selected songs">
                <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-semibold text-sm mr-auto">Selected songs ({selection.length})</h2>
                    <button type="button" onClick={play} disabled={busy || !selection.length} className={`${TOOL} border-green-500 text-green-400 bg-green-500/10 hover:bg-green-500/20`}>Play</button>
                    <button type="button" onClick={queue} disabled={busy || !selection.length} className={`${TOOL} border-blue-500 text-blue-400 bg-blue-500/10 hover:bg-blue-500/20`}>Add to queue</button>
                    <button type="button" onClick={buildPath} disabled={busy || !canPath} title="Select 2 to 10 songs" className={`${TOOL} border-yellow-500 text-yellow-400 bg-yellow-500/10 hover:bg-yellow-500/20`}>Path</button>
                    <button type="button" onClick={clear} disabled={busy || !selection.length} className={`${TOOL} border-red-500 text-red-400 bg-red-500/10 hover:bg-red-500/20`}>Clear</button>
                </div>
                {selection.length > 0 && (
                    <ul className="mt-2 max-h-64 overflow-auto text-sm">
                        {selection.map(song => (
                            <li key={song.id} className="flex items-center gap-2 py-0.5">
                                <span className="inline-block w-3 h-3 rounded-full flex-shrink-0" style={{ backgroundColor: mapRef.current?.colorFor(song.genre) }} />
                                <span className="truncate flex-1">{song.title} <span className="text-gray-400">- {song.artist}</span></span>
                                <button type="button" aria-label={`Remove ${song.title}`} disabled={busy} onClick={() => select(selection.filter(other => other !== song))} className="text-gray-400 hover:text-red-400 px-2">&times;</button>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            {genres.length > 0 && (
                <div className="mt-3 bg-gray-800 border border-gray-700 rounded p-2 mb-4">
                    <div className="flex items-center gap-1.5 flex-wrap pb-2 border-b border-gray-700">
                        <button type="button" onClick={() => showGenres(new Set())} className={`${CHIP} border-gray-500 text-gray-300 hover:bg-gray-700`}>Show all</button>
                        <button type="button" onClick={() => showGenres(new Set(genres))} className={`${CHIP} border-gray-500 text-gray-300 hover:bg-gray-700`}>Hide all</button>
                        {OVERLAYS.map(([name, label]) => (
                            <button
                                key={name}
                                type="button"
                                aria-pressed={overlays[name]}
                                onClick={() => toggleOverlay(name)}
                                className={`${CHIP} ${overlays[name] ? 'border-teal-500 text-teal-400 bg-teal-500/10' : 'border-gray-600 text-gray-500 line-through'}`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                    <div className="flex flex-wrap gap-1 pt-2">
                        {genres.slice(0, 50).map(genre => (
                            <button
                                key={genre}
                                type="button"
                                aria-pressed={!hidden.has(genre)}
                                onClick={() => toggleGenre(genre)}
                                className={`flex items-center gap-1.5 px-2 py-1 rounded text-xs text-gray-300 hover:bg-gray-700 ${hidden.has(genre) ? 'opacity-50 line-through' : ''}`}
                            >
                                <span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: mapRef.current?.colorFor(genre) }} />
                                {genre}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
