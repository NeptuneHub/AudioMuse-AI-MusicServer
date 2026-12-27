import React, { useEffect, useRef, useState } from 'react';
import { apiFetch, getRadioSeed, runAlchemy, saveRadio, searchMusic, subsonicFetch } from '../api';
import AlchemyPreview from './AlchemyPreview.jsx';
import InstrumentalFilter from './InstrumentalFilter.jsx';

const TYPES = [['song', 'Song'], ['artist', 'Artist'], ['playlist', 'Playlist'], ['mood', 'Mood'], ['anchor', 'Anchor']];
const SEARCHED = ['song', 'artist'];
const FIELD = 'border border-gray-600 bg-gray-900 text-gray-100 rounded px-3 py-2';
const ACTION = 'border-2 hover:scale-105 transition-all px-6 py-2 rounded-lg font-semibold disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:scale-100';

let lastRow = 0;
const newRow = (item = {}) => ({ key: ++lastRow, type: 'song', op: 'ADD', id: '', label: '', ...item });
const songLabel = song => [song.title, song.artist].filter(Boolean).join(' - ');

async function fetchJson(path) {
  const response = await apiFetch(path);
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `HTTP ${response.status}`);
  return data;
}

const SEARCHES = {
  async song(text) {
    const data = await searchMusic(text, { songCount: 12 });
    const songs = [].concat(data.searchResult3?.song || data.searchResult2?.song || []);
    return songs.map(song => ({ id: String(song.id), label: songLabel(song) }));
  },
  async artist(text) {
    const artists = await fetchJson(`/api/alchemy/search_artists?query=${encodeURIComponent(text)}`);
    return (artists || []).map(({ artist, artist_id, track_count }) => ({
      id: String(artist_id || artist), label: artist, detail: `${track_count} tracks`,
    }));
  },
};

const CHOICES = {
  async playlist() {
    const data = await subsonicFetch('getPlaylists.view');
    const playlists = [].concat(data.playlists?.playlist || []).filter(playlist => playlist.public !== false);
    return [{ label: '', options: playlists.map(({ id, name, songCount }) => ({ id: String(id), label: `${name} (${songCount} songs)`, name })) }];
  },
  async mood() {
    const moods = await fetchJson('/api/alchemy/moods');
    return Object.entries(moods || {}).map(([mood, groups]) => ({
      label: mood,
      options: groups.map(({ index, top_tags, n_songs }) => {
        const tags = (top_tags || []).slice(0, 4).join(', ');
        return { id: `${mood}:${index}`, label: `${tags} (${n_songs} songs)`, name: `${mood}: ${tags}` };
      }),
    }));
  },
  async anchor() {
    const { anchors } = await fetchJson('/api/alchemy/anchors');
    return [{ label: '', options: (anchors || []).map(({ id, name }) => ({ id: String(id), label: name, name })) }];
  },
};

function ItemSearch({ row, onChange }) {
  const [found, setFound] = useState([]);
  const text = row.id ? '' : row.label.trim();

  useEffect(() => {
    let live = true;
    if (text.length < 2) {
      setFound([]);
      return;
    }
    const timer = setTimeout(() => {
      SEARCHES[row.type](text).catch(error => {
        console.warn('The item search failed:', error);
        return [];
      }).then(items => { if (live) setFound(items); });
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [row.type, text]);

  return (
    <div className="relative">
      <input
        type="text"
        value={row.label}
        placeholder={row.type === 'song' ? 'Search by title or artist' : 'Search by artist name'}
        aria-label={row.type === 'song' ? 'Song' : 'Artist'}
        onChange={event => onChange({ id: '', label: event.target.value })}
        className={`${FIELD} w-full ${row.id ? 'border-teal-500' : ''}`}
      />
      {found.length > 0 && (
        <ul className="absolute left-0 right-0 mt-1 bg-gray-800 border border-gray-700 rounded z-50 max-h-48 overflow-auto">
          {found.map(item => (
            <li key={item.id}>
              <button type="button" onClick={() => onChange({ id: item.id, label: item.label })} className="w-full text-left px-3 py-2 hover:bg-gray-700 text-sm">
                {item.label} {item.detail && <span className="text-gray-400 text-xs">{item.detail}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemChoice({ row, onChange }) {
  const [groups, setGroups] = useState(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    let live = true;
    setGroups(null);
    setProblem('');
    CHOICES[row.type]().then(
      list => { if (live) setGroups(list); },
      error => { if (live) setProblem(error.message); },
    );
    return () => { live = false; };
  }, [row.type]);

  if (problem) return <p className="text-sm text-red-400">{problem}</p>;
  if (!groups) return <p className="text-sm text-gray-400">Loading...</p>;
  const options = groups.flatMap(group => group.options);
  if (!options.length && !row.id) return <p className="text-sm text-gray-400">There is no {row.type} to choose yet.</p>;
  const missing = row.id && !options.some(option => option.id === row.id);
  return (
    <select
      value={row.id}
      aria-label={TYPES.find(([type]) => type === row.type)[1]}
      onChange={event => {
        const option = options.find(({ id }) => id === event.target.value);
        onChange({ id: option?.id || '', label: option?.name || '' });
      }}
      className={`${FIELD} w-full`}
    >
      <option value="">Choose...</option>
      {missing && <option value={row.id}>{row.label || row.id}</option>}
      {groups.map(({ label, options: list }) => {
        const entries = list.map(option => <option key={option.id} value={option.id}>{option.label}</option>);
        return label ? <optgroup key={label} label={label}>{entries}</optgroup> : entries;
      })}
    </select>
  );
}

async function withLabel(item) {
  const type = item.type || 'song';
  if (item.label || type !== 'song') return newRow({ ...item, type, label: item.label || String(item.id) });
  const song = await subsonicFetch('getSong.view', { id: item.id }).then(data => data.song, () => null);
  return newRow({ ...item, type, label: song ? songLabel(song) : String(item.id) });
}

export default function SongAlchemy({ station, onNavigate, onPlay, onSaved }) {
  const [rows, setRows] = useState(() => (station ? [] : [newRow(), newRow()]));
  const [name, setName] = useState(station?.name || '');
  const [nResults, setNResults] = useState(100);
  const [temperature, setTemperature] = useState(station?.temperature ?? 1);
  const [subtractDistance, setSubtractDistance] = useState(station?.subtract_distance ?? 0.3);
  const [vocalMode, setVocalMode] = useState(station?.vocal_mode || 'mixed');
  const [busy, setBusy] = useState(station ? 'load' : '');
  const [error, setError] = useState('');
  const [notes, setNotes] = useState([]);
  const [preview, setPreview] = useState(null);
  const previewRef = useRef(null);

  useEffect(() => {
    if (!station) return;
    let live = true;
    const read = async () => {
      const seed = await getRadioSeed(station.id);
      return Promise.all(JSON.parse(seed.seed_songs).map(withLabel));
    };
    read().then(
      list => { if (live) setRows(list); },
      problem => { if (live) setError(problem.message); },
    ).finally(() => { if (live) setBusy(''); });
    return () => { live = false; };
  }, [station]);

  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [preview]);

  const changeRow = (key, change) => setRows(list => list.map(row => (row.key === key ? { ...row, ...change } : row)));

  const run = async (kind, action) => {
    setError('');
    setNotes([]);
    const open = rows.find(row => !row.id && row.label.trim());
    if (open) {
      setError(`Choose "${open.label.trim()}" from the list below its box first.`);
      return;
    }
    const items = rows.filter(row => row.id).map(({ id, op, type, label }) => ({ id, op, type, label }));
    if (!items.some(item => item.op === 'ADD')) {
      setError('Include at least one item.');
      return;
    }
    setBusy(kind);
    try {
      await action({ items, temperature, subtractDistance, vocalMode });
    } catch (problem) {
      console.error('Alchemy failed:', problem);
      setError(problem.message);
    }
    setBusy('');
  };

  const showPreview = event => {
    event.preventDefault();
    run('preview', async settings => {
      const { data, notes: remarks } = await runAlchemy({ ...settings, n: nResults, preview: true });
      setNotes(remarks);
      setPreview(data);
    });
  };

  const playNow = () => run('play', async settings => {
    const { songs, notes: remarks } = await runAlchemy(settings);
    setNotes(remarks);
    if (!songs.length) throw new Error('No songs qualify. Change the items or the filter.');
    onPlay(songs[0], songs, { arrange: true });
    onNavigate({ page: 'songs', title: 'Alchemy: Play Now Results', filter: { preloadedSongs: songs, arrange: true } });
  });

  const save = () => run('save', async settings => {
    if (!name.trim()) throw new Error('Enter a name for the station.');
    await saveRadio(station?.id, { ...settings, name: name.trim() });
    onSaved();
  });

  return (
    <div className="text-gray-100">
      <p className="mb-4 text-gray-300">
        {station ? `Editing "${station.name}".` : 'Include what the station should sound like, and exclude what it should stay away from.'}
      </p>
      <form onSubmit={showPreview} className="space-y-4">
        <fieldset className="border border-gray-700 rounded p-3 sm:p-4 bg-gray-800 min-w-0">
          <legend className="font-semibold text-teal-300">Items</legend>
          {rows.map(row => (
            <div key={row.key} className="flex flex-col gap-2 mb-3 p-3 border border-gray-600 rounded bg-gray-900">
              <div className="flex items-center gap-2">
                <select value={row.op} aria-label="Include or exclude" onChange={event => changeRow(row.key, { op: event.target.value })} className={FIELD}>
                  <option value="ADD">Include</option>
                  <option value="SUBTRACT">Exclude</option>
                </select>
                <select
                  value={row.type}
                  aria-label="Item type"
                  onChange={event => changeRow(row.key, { type: event.target.value, id: '', label: '' })}
                  className={FIELD}
                >
                  {TYPES.map(([type, label]) => <option key={type} value={type}>{label}</option>)}
                </select>
                <button
                  type="button"
                  aria-label="Remove item"
                  onClick={() => setRows(list => list.filter(other => other.key !== row.key))}
                  className="ml-auto text-red-400 hover:text-red-200 text-2xl font-bold px-2"
                >
                  &times;
                </button>
              </div>
              {SEARCHED.includes(row.type)
                ? <ItemSearch row={row} onChange={change => changeRow(row.key, change)} />
                : <ItemChoice row={row} onChange={change => changeRow(row.key, change)} />}
            </div>
          ))}
          <button type="button" onClick={() => setRows(list => [...list, newRow()])} className="border-2 border-blue-500 text-blue-400 bg-blue-500/10 hover:bg-blue-500/20 transition-all px-3 py-1.5 rounded-lg">
            Add another item
          </button>
        </fieldset>

        <fieldset className="border border-gray-700 rounded p-3 sm:p-4 bg-gray-800 min-w-0">
          <legend className="font-semibold text-teal-300">Settings</legend>
          <div className="flex flex-wrap gap-4 items-end">
            <label className="text-gray-300 text-sm">
              Songs in the preview
              <input type="number" min={1} max={200} value={nResults} onChange={event => setNResults(Number(event.target.value))} className={`${FIELD} block w-24 mt-1`} />
            </label>
            <label className="text-gray-300 text-sm">
              Temperature
              <input type="number" step={0.1} min={0} max={10} value={temperature} onChange={event => setTemperature(Number(event.target.value))} className={`${FIELD} block w-24 mt-1`} />
            </label>
            <label className="text-gray-300 text-sm">
              Exclude distance
              <input type="number" step={0.01} min={0} max={1} value={subtractDistance} onChange={event => setSubtractDistance(Number(event.target.value))} className={`${FIELD} block w-24 mt-1`} />
            </label>
            <InstrumentalFilter value={vocalMode} onChange={setVocalMode} />
          </div>
        </fieldset>

        <div className="flex flex-wrap gap-3">
          <button type="submit" disabled={Boolean(busy)} className={`${ACTION} border-blue-500 text-blue-400 bg-blue-500/10 hover:bg-blue-500/20`}>
            {busy === 'preview' ? 'Loading...' : 'Preview'}
          </button>
          <button type="button" onClick={playNow} disabled={Boolean(busy)} className={`${ACTION} border-green-500 text-green-400 bg-green-500/10 hover:bg-green-500/20`}>
            {busy === 'play' ? 'Loading...' : 'Play now (200 songs)'}
          </button>
        </div>
      </form>

      {error && <p role="alert" className="text-red-400 mt-3">{error}</p>}
      {notes.length > 0 && <p role="status" className="text-gray-300 text-sm mt-3">{notes.join(' ')}</p>}
      {preview && <div ref={previewRef}><AlchemyPreview data={preview} onClose={() => setPreview(null)} /></div>}

      <section className="mt-6 border border-gray-700 rounded-lg p-3 sm:p-4 bg-gray-800">
        <h2 className="text-lg font-semibold text-teal-300">{station ? 'Save changes' : 'Save as radio station'}</h2>
        <div className="mt-3 flex flex-wrap gap-3">
          <input
            type="text"
            value={name}
            placeholder="Station name"
            aria-label="Station name"
            onChange={event => setName(event.target.value)}
            className={`${FIELD} flex-1 min-w-0`}
          />
          <button type="button" onClick={save} disabled={Boolean(busy)} className={`${ACTION} border-teal-500 text-teal-400 bg-teal-500/10 hover:bg-teal-500/20`}>
            {busy === 'save' ? 'Saving...' : 'Save'}
          </button>
        </div>
      </section>
    </div>
  );
}
