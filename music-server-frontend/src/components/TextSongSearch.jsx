// Suggested path: music-server-frontend/src/components/TextSongSearch.jsx
import React, { useEffect, useRef, useState } from 'react';
import { clapSearch, getClapTopQueries, getLyricsThemes, getSearchConcepts, lyricsThemeSearch, semanticSearch } from '../api';
import ConceptPicker from './ConceptPicker.jsx';
import InstrumentalFilter from './InstrumentalFilter.jsx';

const PANEL = 'bg-dark-700 rounded-xl p-4 sm:p-6 mb-8 shadow-xl border border-dark-600';
const PRIMARY = 'px-6 py-3 bg-accent-500 hover:bg-accent-600 disabled:bg-dark-600 disabled:text-gray-500 text-white font-semibold rounded-lg transition-all duration-300 shadow-md hover:shadow-lg disabled:cursor-not-allowed';
const TABS = {
    clap: {
        label: 'DCLAP Text Search',
        placeholder: 'e.g., dreamy chant indie pop, groovy falsetto funk, sad blues raspy...',
        help: [
            'Combine genres, moods, vocal styles, and instruments to find specific songs',
            'Examples: "happy energetic pop", "dark atmospheric metal", "slow jazz piano"',
            'Click any example above to try it out',
        ],
    },
    semantic: {
        label: 'Semantic Text Search',
        placeholder: 'e.g., lyrics about love, sad breakup song, happy morning song...',
        help: ['Finds songs with matching themes, emotions, and messages in their lyrics'],
    },
    themes: {
        label: 'Lyrics Themes',
        help: ['Pick one or more: the more you pick, the more specific the search'],
    },
};

const readable = name => name.replace(/_/g, ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
const themeName = axis => readable(axis.replace(/^AXIS_\d+_/, ''));

function TextSongSearch({ onNavigate, memory }) {
    const [query, setQuery] = useState(memory.query || '');
    const [activeTab, setActiveTab] = useState(memory.activeTab || 'clap');
    const [vocalMode, setVocalMode] = useState(memory.vocalMode || 'mixed');
    const [concepts, setConcepts] = useState(memory.concepts || []);
    const [targets, setTargets] = useState(memory.targets || {});
    const [catalog, setCatalog] = useState(null);
    const [themes, setThemes] = useState(null);
    const [topQueries, setTopQueries] = useState([]);
    const [isLoadingQueries, setIsLoadingQueries] = useState(true);
    const [isSearching, setIsSearching] = useState(false);
    const [error, setError] = useState('');
    const isOpen = useRef(false);

    useEffect(() => {
        Object.assign(memory, { query, activeTab, vocalMode, concepts, targets });
    }, [memory, query, activeTab, vocalMode, concepts, targets]);

    useEffect(() => {
        isOpen.current = true;
        getClapTopQueries()
            .then(({ ready, queries }) => setTopQueries((ready && queries) || []))
            .catch(problem => console.error('Failed to fetch top queries:', problem))
            .finally(() => setIsLoadingQueries(false));
        getSearchConcepts().then(setCatalog).catch(problem => console.warn('Concepts are not available:', problem));
        return () => { isOpen.current = false; };
    }, []);

    useEffect(() => {
        if (activeTab !== 'themes' || themes) return;
        getLyricsThemes().then(setThemes).catch(problem => setError(problem.message));
    }, [activeTab, themes]);

    const chosenThemes = Object.values(targets);
    const canSearch = activeTab === 'themes' ? chosenThemes.length > 0 : Boolean(query.trim());

    const handleSearch = async (text = query) => {
        const words = text.trim();
        setIsSearching(true);
        setError('');
        try {
            let songs = [];
            let warnings = null;
            let title = '';
            if (activeTab === 'themes') {
                ({ songs } = await lyricsThemeSearch(targets));
                title = `Lyrics Themes: ${chosenThemes.map(readable).join(', ')}`;
            } else if (activeTab === 'semantic') {
                ({ songs } = await semanticSearch(words));
                title = `Semantic Search: "${words}"`;
            } else {
                ({ songs, warnings } = await clapSearch(words, { vocalMode, steering: concepts }));
                title = `Text Search: "${words}"`;
            }
            if (!isOpen.current) return;
            if (songs.length) onNavigate({ page: 'songs', title, filter: { preloadedSongs: songs, arrange: true, note: warnings?.join(' ') } });
            else setError('No songs found for this search.');
        } catch (problem) {
            console.error('Text search failed:', problem);
            setError(problem.message);
        } finally {
            setIsSearching(false);
        }
    };

    const submit = event => {
        event.preventDefault();
        if (canSearch && !isSearching) handleSearch();
    };

    const chooseTab = tab => {
        setActiveTab(tab);
        setError('');
    };

    const handleExampleClick = example => {
        setQuery(example);
        handleSearch(example);
    };

    const chooseTheme = (axis, label) => {
        const { [axis]: previous, ...others } = targets;
        setTargets(label ? { ...others, [axis]: label } : others);
    };

    const searchButton = (
        <button type="submit" disabled={isSearching || !canSearch} className={PRIMARY}>
            {isSearching ? 'Searching...' : 'Search'}
        </button>
    );

    return (
        <div className="max-w-5xl mx-auto">
            <div className="mb-8">
                <h1 className="text-3xl font-bold mb-2 bg-gradient-to-r from-accent-400 to-accent-600 bg-clip-text text-transparent">
                    Text Song Search
                </h1>
                <p className="text-gray-400">
                    Describe the music you're looking for using natural language
                </p>
            </div>

            <div className="mb-6 flex flex-wrap gap-2">
                {Object.entries(TABS).map(([tab, { label }]) => (
                    <button
                        key={tab}
                        type="button"
                        aria-pressed={activeTab === tab}
                        onClick={() => chooseTab(tab)}
                        className={`px-4 py-2 rounded-lg font-semibold transition-all ${
                            activeTab === tab
                                ? 'bg-accent-500 text-white'
                                : 'bg-dark-700 text-gray-400 hover:text-white border border-dark-600'
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>

            <form onSubmit={submit} className={PANEL}>
                {activeTab === 'themes' ? (
                    <>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
                            {Object.entries(themes || {}).map(([axis, { labels }]) => (
                                <label key={axis} className="block text-sm text-gray-300">
                                    {themeName(axis)}
                                    <select
                                        value={targets[axis] || ''}
                                        onChange={event => chooseTheme(axis, event.target.value)}
                                        className="mt-1 w-full px-3 py-3 bg-dark-600 text-white rounded-lg border border-dark-500 focus:outline-none focus:ring-2 focus:ring-accent-500"
                                    >
                                        <option value="">Any</option>
                                        {Object.keys(labels).map(label => <option key={label} value={label}>{readable(label)}</option>)}
                                    </select>
                                    <span className="block mt-1 text-xs text-gray-500">{labels[targets[axis]]}</span>
                                </label>
                            ))}
                        </div>
                        {searchButton}
                    </>
                ) : (
                    <div className="flex flex-col sm:flex-row gap-3">
                        <input
                            type="text"
                            aria-label="Describe the music"
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                            placeholder={TABS[activeTab].placeholder}
                            className="flex-1 min-w-0 px-4 py-3 bg-dark-600 text-white rounded-lg focus:outline-none focus:ring-2 focus:ring-accent-500 border border-dark-500 placeholder-gray-500"
                            disabled={isSearching}
                        />
                        {searchButton}
                    </div>
                )}

                {activeTab === 'clap' && (
                    <div className="mt-5 space-y-5">
                        <InstrumentalFilter value={vocalMode} onChange={setVocalMode} />
                        {catalog && <ConceptPicker catalog={catalog} value={concepts} onChange={setConcepts} />}
                    </div>
                )}

                {error && (
                    <p role="alert" className="mt-4 p-3 bg-red-500/10 border border-red-500/50 rounded-lg text-red-400">{error}</p>
                )}
            </form>

            {activeTab === 'clap' && (
                <div className={PANEL}>
                    <h2 className="text-xl font-semibold mb-4 text-gray-200">
                        Example Searches
                    </h2>
                    {isLoadingQueries ? (
                        <p className="text-gray-400 text-center py-4">Loading...</p>
                    ) : topQueries.length > 0 ? (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {topQueries.slice(0, 30).map(example => (
                                <button
                                    key={example}
                                    type="button"
                                    disabled={isSearching}
                                    onClick={() => handleExampleClick(example)}
                                    className="px-3 py-2 bg-dark-600 hover:bg-accent-500/20 hover:border-accent-500/50 text-gray-300 hover:text-accent-400 rounded-lg transition-all duration-200 text-left text-sm border border-dark-500"
                                >
                                    {example}
                                </button>
                            ))}
                        </div>
                    ) : (
                        <p className="text-gray-400 text-center py-4">
                            No example queries available
                        </p>
                    )}
                </div>
            )}

            <div className="bg-dark-700/50 rounded-xl p-4 sm:p-6 border border-dark-600">
                <h3 className="text-lg font-semibold mb-3 text-gray-200">How it works</h3>
                <ul className="list-disc pl-5 space-y-2 text-gray-400 text-sm marker:text-accent-500">
                    {TABS[activeTab].help.map(line => <li key={line}>{line}</li>)}
                </ul>
            </div>
        </div>
    );
}

export default TextSongSearch;
