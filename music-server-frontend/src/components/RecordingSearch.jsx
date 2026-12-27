import React, { useEffect, useRef, useState } from 'react';
import { searchByRecording, warmRecordingSearch } from '../api';
import { recordClip, recordingNotice } from '../playback/recorder';
import InstrumentalFilter from './InstrumentalFilter.jsx';

const SECONDS = 20;
const RESULTS = 50;
const PRIMARY = 'px-5 py-3 bg-accent-500 hover:bg-accent-600 disabled:bg-dark-600 disabled:text-gray-500 text-white font-semibold rounded-lg transition-all';
const GHOST = 'px-5 py-3 bg-dark-600 hover:bg-dark-500 text-gray-200 font-semibold rounded-lg border border-dark-500 transition-all';

function scoreColor({ identified, score }) {
  if (identified) return 'bg-green-500/20 text-green-300';
  return score >= 0.4 ? 'bg-yellow-500/20 text-yellow-300' : 'bg-dark-600 text-gray-400';
}

export default function RecordingSearch({ onNavigate, onPlay, onAddToQueue, onRecord }) {
  const [left, setLeft] = useState(null);
  const [searching, setSearching] = useState('');
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState(null);
  const [vocalMode, setVocalMode] = useState('mixed');
  const clipRef = useRef(null);
  const stopRef = useRef(null);
  const runRef = useRef(null);
  const notice = recordingNotice();
  const recording = left !== null;

  useEffect(() => {
    warmRecordingSearch().catch(() => {});
    return () => {
      stopRef.current?.abort();
      runRef.current?.abort();
    };
  }, []);

  const search = async (clip, mode = vocalMode) => {
    clipRef.current = clip;
    runRef.current?.abort();
    const run = new AbortController();
    runRef.current = run;
    setError('');
    setAnswer(null);
    setSearching(clip.name);
    try {
      const found = await searchByRecording(clip, RESULTS, run.signal, mode);
      if (!run.signal.aborted) setAnswer(found);
    } catch (problem) {
      if (!run.signal.aborted) setError(problem.message);
    } finally {
      if (!run.signal.aborted) setSearching('');
    }
  };

  const record = async () => {
    const stop = new AbortController();
    const run = new AbortController();
    runRef.current?.abort();
    runRef.current = run;
    stopRef.current = stop;
    setError('');
    setSearching('');
    setAnswer(null);
    setLeft(SECONDS);
    onRecord();
    let clip = null;
    try {
      clip = await recordClip(SECONDS, setLeft, stop.signal);
    } catch (problem) {
      if (!run.signal.aborted) setError(problem.message);
    }
    if (run.signal.aborted) return;
    setLeft(null);
    if (clip) search(clip);
  };

  const upload = (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) search(file);
  };

  const changeVocalMode = (mode) => {
    setVocalMode(mode);
    if (clipRef.current && !recording) search(clipRef.current, mode);
  };

  const songs = answer?.songs || [];
  const identified = songs.filter(song => song.identified).length;

  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-8">
        <h1 className="text-3xl font-bold mb-2 bg-gradient-to-r from-accent-400 to-accent-600 bg-clip-text text-transparent">
          Search by Recording
        </h1>
        <p className="text-gray-400">
          Record {SECONDS} seconds of what is playing around you, or upload a clip, and find the song in your library.
        </p>
      </div>

      <div className="bg-dark-700 rounded-xl p-4 sm:p-6 mb-8 shadow-xl border border-dark-600">
        <div className="flex flex-wrap items-center gap-3">
          {recording ? (
            <button type="button" onClick={() => stopRef.current.abort()} className="px-5 py-3 bg-red-600 hover:bg-red-700 text-white font-semibold rounded-lg transition-all">
              Stop and search ({left}s)
            </button>
          ) : (
            <button type="button" onClick={record} disabled={Boolean(notice)} className={PRIMARY}>Record {SECONDS} s</button>
          )}
          {!recording && (
            <label className={`${GHOST} cursor-pointer`}>
              Upload a clip
              <input type="file" accept="audio/*,video/*" onChange={upload} className="sr-only" />
            </label>
          )}
        </div>
        <div className="mt-4">
          <InstrumentalFilter value={vocalMode} onChange={changeVocalMode} />
        </div>
        {notice && <p className="mt-4 text-sm text-gray-400">{notice}</p>}
        {searching && <p role="status" className="mt-4 text-accent-400 break-words">Listening to {searching}...</p>}
        {error && <p role="alert" className="mt-4 p-3 bg-red-500/10 border border-red-500/50 rounded-lg text-red-400">{error}</p>}
      </div>

      {answer && songs.length === 0 && <p className="text-gray-400 text-center">No songs found for this clip{vocalMode === 'mixed' ? '' : ' with this Instrumental filter'}.</p>}

      {songs.length > 0 && (
        <section className="bg-dark-700 rounded-xl p-3 sm:p-6 shadow-xl border border-dark-600">
          <div className="flex flex-wrap items-center gap-3 mb-4">
            <p className="flex-1 min-w-full sm:min-w-0 text-gray-300">
              {identified ? 'Found it.' : 'No sure match, these are the closest songs.'} {songs.length} songs for a {Math.round(answer.clip_seconds)} s clip.
            </p>
            <button type="button" onClick={() => onPlay(songs[0], songs, { arrange: true })} className={PRIMARY}>Play all</button>
            <button
              type="button"
              onClick={() => onNavigate({ page: 'songs', title: 'Search by Recording', filter: { preloadedSongs: songs, arrange: true } })}
              className={GHOST}
            >
              Open as a list
            </button>
          </div>
          <ol className="divide-y divide-dark-600">
            {songs.map((song, index) => (
              <li key={song.id} className="flex items-center gap-3 py-2">
                <span className="w-6 text-right text-sm text-gray-500">{index + 1}</span>
                <button type="button" onClick={() => onPlay(song, songs, { arrange: true })} title={`Play ${song.title}`} className="flex-1 min-w-0 text-left hover:text-accent-400 text-white">
                  <span className="block truncate font-medium">{song.title}</span>
                  <span className="block truncate text-sm text-gray-400">{[song.artist, song.album].filter(Boolean).join(' - ')}</span>
                </button>
                <span title={song.identified ? 'Same recording' : 'How close it sounds'} className={`px-2 py-1 rounded text-sm font-semibold ${scoreColor(song)}`}>
                  {song.score.toFixed(2)}
                </span>
                <button type="button" onClick={() => onAddToQueue(song)} title="Add to queue" aria-label={`Add ${song.title} to the queue`} className="p-2 text-gray-400 hover:text-accent-400">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 5v14M5 12h14" />
                  </svg>
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
