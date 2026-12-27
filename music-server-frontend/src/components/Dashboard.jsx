// Suggested path: music-server-frontend/src/components/Dashboard.jsx
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { Songs, AddToPlaylistModal } from './MusicViews.jsx';
import RadioPage from './RadioPage.jsx';
import TextSongSearch from './TextSongSearch.jsx';
import RecordingSearch from './RecordingSearch.jsx';
import Map from './Map.jsx';
import Playlists from './Playlists.jsx';
import AdminPanel from './AdminPanel.jsx';
import UserSettings from './UserSettings.jsx';
import CustomAudioPlayer from './AudioPlayer.jsx';
import PlayQueueView from './PlayQueueView.jsx';
import { subsonicFetch, getRadioSongs, getSimilarSongs, getSongPath } from '../api';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { linkQueue, orderSmartFadeQueue, smartFadeConfigured, warmSmartFade } from '../playback/smartFade';

function Dashboard({ onLogout, isAdmin, credentials }) {
    // Initialize navigation from localStorage or default to artists
    const [navigation, setNavigation] = useState(() => {
        try {
            const savedNavigation = localStorage.getItem('currentNavigation');
            if (savedNavigation) {
                const parsed = JSON.parse(savedNavigation);
                // Validate the parsed navigation structure
                if (Array.isArray(parsed) && parsed.length > 0 && parsed[0].page && parsed[0].title) {
                    // Check if user has access to admin page if that's where they were
                    const hasAdminPage = parsed.some(nav => nav.page === 'admin');
                    if (hasAdminPage && !isAdmin) {
                        // User was on admin page but is no longer admin, reset to songs
                        return [{ page: 'songs', title: 'Songs' }];
                    }
                    return parsed;
                }
            }
        } catch (error) {
            console.warn('Failed to restore navigation from localStorage:', error);
        }
        return [{ page: 'songs', title: 'Songs' }];
    });
    const [playQueue, setPlayQueue] = useState([]);
    const [currentTrackIndex, setCurrentTrackIndex] = useState(0);
    const [playMode, setPlayMode] = useState('sequential'); // 'sequential' or 'shuffle'
    const [originalQueue, setOriginalQueue] = useState([]); // Store original order for unshuffle
    const [isMenuOpen, setIsMenuOpen] = useState(false);
    const [isQueueViewOpen, setQueueViewOpen] = useState(false);
    const [audioMuseUrl, setAudioMuseUrl] = useState('');
    const [similarSongsEngine, setSimilarSongsEngine] = useState('');
    const [selectedSongForPlaylist, setSelectedSongForPlaylist] = useState(null);
    const [mixMessage, setMixMessage] = useState('');
    const [isAudioPlaying, setIsAudioPlaying] = useState(false);
    const [smartFadeAvailable, setSmartFadeAvailable] = useState(false);
    const [smartFadeWanted, setSmartFadeWanted] = useState(() => localStorage.getItem('smartFade') !== 'off');
    const [smartFadePaused, setSmartFadePaused] = useState(false);
    const [smartFadeOrder, setSmartFadeOrder] = useState(null);
    const [smartFadeSkipped, setSmartFadeSkipped] = useState([]);
    const [smartFadeMessage, setSmartFadeMessage] = useState('');
    const smartFadeFailures = useRef(0);
    const smartFadeWarm = useRef(false);
    const freeQueue = useRef(null);
    const mixRun = useRef(0);
    const textSearch = useRef({});
    const playerRef = useRef(null);
    
    const currentView = useMemo(() => navigation[navigation.length - 1], [navigation]);
    const viewRef = useRef(currentView);
    viewRef.current = currentView;
    const currentSong = useMemo(() => {
        const song = playQueue.length > 0 ? playQueue[currentTrackIndex] : null;
        if (song) {
            console.log('📀 currentSong changed:', song.title, '(id:', song.id, ') index:', currentTrackIndex, 'queue length:', playQueue.length);
        }
        return song;
    }, [playQueue, currentTrackIndex]);

    const fetchConfig = useCallback(async () => {
        smartFadeConfigured().then(setSmartFadeAvailable).catch(() => setSmartFadeAvailable(false));
        try {
            const dataResponse = await subsonicFetch('getConfiguration.view', { f: 'json' });
            if (dataResponse && dataResponse.status === 'ok') {
                const configList = [].concat(dataResponse?.configurations?.configuration || []);
                const setting = name => configList.find(c => c.name === name)?.value || '';

                setAudioMuseUrl(setting('audiomuse_ai_core_url'));
                setSimilarSongsEngine(setting('audiomuse_ai_similar_songs'));
            }
        } catch (e) {
            console.error("Failed to fetch AudioMuse URL config", e);
        }
    }, []);

    useEffect(() => {
        fetchConfig();
    }, [fetchConfig]);

    // Scroll to top when component mounts (after login)
    useEffect(() => {
        window.scrollTo(0, 0);
    }, []);

    const isSmartFadeEnabled = smartFadeWanted && !smartFadePaused;
    const isSmartFadeOn = isSmartFadeEnabled && smartFadeAvailable;

    const handleToggleSmartFade = useCallback(() => {
        localStorage.setItem('smartFade', isSmartFadeEnabled ? 'off' : 'on');
        setSmartFadeWanted(!isSmartFadeEnabled);
        setSmartFadePaused(false);
        setSmartFadeSkipped([]);
        setSmartFadeMessage('');
        smartFadeFailures.current = 0;
    }, [isSmartFadeEnabled]);

    useEffect(() => {
        if (!smartFadePaused) setSmartFadeMessage('');
    }, [currentSong, smartFadePaused]);

    useEffect(() => {
        if (!isSmartFadeOn || (smartFadeOrder?.queue === playQueue && smartFadeOrder.from <= currentTrackIndex)) return;
        const upcoming = playQueue.slice(currentTrackIndex);
        if (upcoming.length < 2) return;
        if (!smartFadeWarm.current) {
            smartFadeWarm.current = true;
            warmSmartFade();
        }
        const controller = new AbortController();
        const keepOrder = freeQueue.current !== playQueue;
        const applyOrder = entries => {
            const queue = keepOrder ? playQueue : [...playQueue.slice(0, currentTrackIndex), ...entries.map(entry => entry.song)];
            setSmartFadeOrder({ queue, from: currentTrackIndex, links: linkQueue(entries) });
            setPlayQueue(current => current === playQueue ? queue : current);
        };
        orderSmartFadeQueue(upcoming, controller.signal, keepOrder).then(entries => {
            if (!controller.signal.aborted) applyOrder(entries);
        }).catch(error => {
            if (controller.signal.aborted) return;
            console.warn('Smart Fade could not prepare the queue:', error);
            applyOrder(upcoming.map(song => ({ song, cue: null })));
            setSmartFadeMessage('Smart Fade could not prepare this queue: it plays with the default crossfade.');
        });
        return () => controller.abort();
    }, [isSmartFadeOn, smartFadeOrder, playQueue, currentTrackIndex]);

    const smartFadeTrack = useMemo(() => {
        if (!isSmartFadeOn || !currentSong || smartFadeSkipped.includes(currentSong)) return null;
        return { song: currentSong, cue: smartFadeOrder?.links.get(currentSong)?.cue || null };
    }, [isSmartFadeOn, currentSong, smartFadeOrder, smartFadeSkipped]);

    const smartFadeNext = useMemo(() => {
        const following = smartFadeOrder?.links.get(currentSong)?.following;
        const isNext = following && following.song === playQueue[currentTrackIndex + 1];
        return isNext && !smartFadeSkipped.includes(following.song) ? following : null;
    }, [currentSong, playQueue, currentTrackIndex, smartFadeOrder, smartFadeSkipped]);

    const handleSmartFadeAdvance = useCallback(entry => {
        const index = playQueue.indexOf(entry.song);
        if (index >= 0) setCurrentTrackIndex(index);
    }, [playQueue]);

    const handleSmartFadePlaying = useCallback(() => { smartFadeFailures.current = 0; }, []);

    const handleSmartFadeError = useCallback((error, entry) => {
        console.warn('Smart Fade could not play a song:', error);
        smartFadeFailures.current += 1;
        if (entry && smartFadeFailures.current < 2) {
            setSmartFadeSkipped(songs => [...songs, entry.song]);
            setSmartFadeMessage('This song plays without Smart Fade.');
        } else {
            setSmartFadePaused(true);
            setSmartFadeMessage(`Smart Fade is off: ${error.message}`);
        }
    }, []);

    // Save navigation state to localStorage whenever it changes
    useEffect(() => {
        try {
            localStorage.setItem('currentNavigation', JSON.stringify(navigation));
        } catch (error) {
            console.warn('Failed to save navigation to localStorage:', error);
        }
    }, [navigation]);

    const handleNavigate = (newView, replace = false) => {
        setNavigation(prev => [...(replace ? prev.slice(0, -1) : prev), newView]);
        setIsMenuOpen(false);
    };
    const handleBack = () => navigation.length > 1 && setNavigation(prev => prev.slice(0, -1));
    const handleResetNavigation = (page, title) => {
        setNavigation([{ page, title, filter: null }]); // Reset with null filter to clear all
        setIsMenuOpen(false);
    }

    // --- Queue Management ---
    const handlePlaySong = useCallback((song, songList, { arrange = false } = {}) => {
        const queue = songList || [song];
        freeQueue.current = arrange ? queue : null;
        const songIndex = queue.findIndex(s => s.id === song.id);
        setPlayQueue(queue);
        setCurrentTrackIndex(songIndex >= 0 ? songIndex : 0);
    }, []);

    const handleAddToQueue = useCallback((song) => {
        setPlayQueue(prevQueue => {
            if (prevQueue.find(s => s.id === song.id)) return prevQueue;
            if (prevQueue.length === 0) setCurrentTrackIndex(0);
            return [...prevQueue, song];
        });
    }, []);

    const handleRemoveFromQueue = useCallback((indexToRemove) => {
        setPlayQueue(prevQueue => {
            const newQueue = prevQueue.filter((_, index) => index !== indexToRemove);
            if (newQueue.length === 0) {
                setCurrentTrackIndex(0);
                return [];
            }
            if (indexToRemove < currentTrackIndex) {
                setCurrentTrackIndex(prev => prev - 1);
            } else if (indexToRemove === currentTrackIndex && currentTrackIndex >= newQueue.length) {
                setCurrentTrackIndex(0); 
            }
            return newQueue;
        });
    }, [currentTrackIndex]);

    const handleClearQueue = useCallback(() => {
        setPlayQueue([]);
        setCurrentTrackIndex(0);
    }, []);
    
    const handleReorderQueue = useCallback((oldIndex, newIndex) => {
        if (newIndex < 0 || newIndex >= playQueue.length) return;

        setPlayQueue(prevQueue => {
            const newQueue = [...prevQueue];
            const [movedItem] = newQueue.splice(oldIndex, 1);
            newQueue.splice(newIndex, 0, movedItem);

            const currentSongId = prevQueue[currentTrackIndex]?.id;
            if (currentSongId) {
                const newPlayingIndex = newQueue.findIndex(s => s.id === currentSongId);
                if (newPlayingIndex !== -1) {
                    setCurrentTrackIndex(newPlayingIndex);
                }
            }
            return newQueue;
        });
    }, [playQueue, currentTrackIndex]);

    const handleRemoveSongById = useCallback((songId) => {
        const indexToRemove = playQueue.findIndex(s => s.id === songId);
        if (indexToRemove > -1) handleRemoveFromQueue(indexToRemove);
    }, [playQueue, handleRemoveFromQueue]);

    const handleSelectTrack = useCallback((index) => {
        setCurrentTrackIndex(index);
        setQueueViewOpen(false);
    }, []);

    const handlePlayNext = useCallback(async () => {
        console.log('🎵 handlePlayNext called - currentTrackIndex:', currentTrackIndex, 'queueLength:', playQueue.length);
        if (playQueue.length === 0) return;

        const currentSong = playQueue[currentTrackIndex];
        const isLastSong = currentTrackIndex === playQueue.length - 1;
        console.log('🎵 isLastSong:', isLastSong, 'currentSong:', currentSong?.title);

        // If on last song of a radio station, auto-rerun the alchemy
        if (isLastSong && currentSong?._isRadioSong && currentSong?._radioId) {
            console.log('🔄 Last song of radio reached, fetching 200 more songs...');
            try {
                const { songs } = await getRadioSongs(currentSong._radioId, currentSong._radioName);
                if (songs.length > 0) {
                    freeQueue.current = songs;
                    setPlayQueue(songs);
                    setCurrentTrackIndex(0);
                    return;
                }
            } catch (error) {
                console.error('❌ Failed to auto-rerun radio:', error);
            }
        }

        // Normal next behavior - advance to next track if not at end
        // If at last song, loop back to beginning (continuous playback)
        const nextIndex = (currentTrackIndex + 1) % playQueue.length;
        console.log('🎵 Moving to next track - nextIndex:', nextIndex);
        setCurrentTrackIndex(nextIndex);
    }, [playQueue, currentTrackIndex]);

    const handlePlayPrevious = useCallback(() => {
        if (playQueue.length > 0) setCurrentTrackIndex(prev => (prev - 1 + playQueue.length) % playQueue.length);
    }, [playQueue.length]);

    const handleTogglePlayMode = useCallback(() => {
        if (playQueue.length === 0) return;
        
        console.log('🔀 Toggling play mode from:', playMode, 'currentIndex:', currentTrackIndex);
        
        if (playMode === 'sequential') {
            // Switch to shuffle - save original order and randomize
            console.log('🔀 Switching to shuffle mode');
            setOriginalQueue([...playQueue]);
            const currentSong = playQueue[currentTrackIndex];
            console.log('🔀 Current song:', currentSong?.title, 'at index:', currentTrackIndex);
            
            // Fisher-Yates shuffle
            const shuffled = [...playQueue];
            for (let i = shuffled.length - 1; i > 0; i--) {
                const j = Math.floor(Math.random() * (i + 1));
                [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
            }
            
            // Find where current song ended up in shuffled queue
            const newIndex = shuffled.findIndex(s => s.id === currentSong?.id);
            console.log('🔀 Current song found at shuffled index:', newIndex, '-> moving to index:', currentTrackIndex);
            
            if (newIndex !== -1 && newIndex !== currentTrackIndex) {
                // Move current song to keep it at the same index position
                const [current] = shuffled.splice(newIndex, 1);
                shuffled.splice(currentTrackIndex, 0, current);
            }
            
            setPlayQueue(shuffled);
            setPlayMode('shuffle');
            // Don't call setCurrentTrackIndex - keep it the same
            console.log('🔀 ✅ Shuffled queue, current track stays at index:', currentTrackIndex);
        } else {
            // Switch back to sequential - restore original order
            console.log('🔀 Switching back to sequential mode');
            if (originalQueue.length > 0) {
                const currentSong = playQueue[currentTrackIndex];
                console.log('🔀 Current song:', currentSong?.title, 'restoring original order');
                
                // Find current song in original queue
                const originalIndex = originalQueue.findIndex(s => s.id === currentSong?.id);
                console.log('🔀 Current song in original queue at index:', originalIndex);
                
                setPlayQueue(originalQueue);
                setPlayMode('sequential');
                
                if (originalIndex !== -1 && originalIndex !== currentTrackIndex) {
                    console.log('🔀 Updating index from', currentTrackIndex, 'to', originalIndex);
                    setCurrentTrackIndex(originalIndex);
                }
                setOriginalQueue([]);
                console.log('🔀 ✅ Restored sequential order');
            }
        }
    }, [playQueue, currentTrackIndex, originalQueue, playMode]);

    const buildMix = async (message, load, replace) => {
        const run = ++mixRun.current;
        const view = currentView;
        setMixMessage(message);
        setQueueViewOpen(false);
        try {
            const { songs, title, filter, arrange } = await load();
            if (run !== mixRun.current) return;
            if (replace && viewRef.current !== view) return setMixMessage('');
            handlePlaySong(songs[0], songs, { arrange });
            handleNavigate({ page: 'songs', title, filter: { ...filter, preloadedSongs: songs } }, replace);
            setMixMessage('');
        } catch (error) {
            if (run !== mixRun.current) return;
            console.error('Failed to create the mix:', error);
            setMixMessage(error.message);
            setTimeout(() => run === mixRun.current && setMixMessage(''), 6000);
        }
    };

    const handleInstantMix = (song, vocalMode = 'mixed', replace = false) => {
        if (!audioMuseUrl) return;
        buildMix(`Generating Instant Mix for "${song.title}"...`, async () => {
            const similar = await getSimilarSongs(song.id, 20, vocalMode);
            if (!similar.length && vocalMode !== 'mixed') throw new Error('No similar songs with this Instrumental filter.');
            return {
                songs: [song, ...similar],
                title: `Instant Mix: ${song.title}`,
                filter: { similarToSongId: song.id, mix: { song, vocalMode } },
                arrange: true,
            };
        }, replace);
    };

    const handleCreateSongPath = (startId, endId, vocalMode = 'mixed', replace = false) => {
        if (!audioMuseUrl) return;
        buildMix('Creating Song Path...', async () => {
            const songs = await getSongPath(startId, endId, vocalMode);
            if (!songs.length) throw new Error(`No path found between the selected songs${vocalMode === 'mixed' ? '' : ' with this Instrumental filter'}.`);
            return { songs, title: 'Song Path', filter: { mix: { startId, endId, vocalMode } } };
        }, replace);
    };

    const handleChangeMix = ({ song, startId, endId }, vocalMode) => {
        if (song) handleInstantMix(song, vocalMode, true);
        else handleCreateSongPath(startId, endId, vocalMode, true);
    };

    const handleTogglePlayPause = useCallback(() => playerRef.current?.toggle(), []);

    useKeyboardShortcuts({
        onPlayPause: handleTogglePlayPause,
        onPrevious: handlePlayPrevious,
        onNext: handlePlayNext,
        onVolumeUp: () => playerRef.current?.adjustVolume(0.1),
        onVolumeDown: () => playerRef.current?.adjustVolume(-0.1),
    });

    // --- Navigation ---
	const NavLink = ({ page, title, children, disabled = false }) => {
		const isActive = currentView.page === page;
		return (
			<button 
				onClick={() => !disabled && handleResetNavigation(page, title)} 
				disabled={disabled}
				title={disabled ? 'AudioMuse-AI Core must be configured to use this feature' : ''}
				className={`relative w-full md:w-auto text-left px-3 lg:px-4 py-2 rounded-lg font-semibold transition-all duration-300 text-sm lg:text-base ${
					disabled
						? 'text-gray-600 cursor-not-allowed'
						: isActive 
							? 'bg-gradient-accent text-white shadow-glow' 
							: 'text-gray-300 hover:bg-dark-700 hover:text-white'
				}`}
			>
				{children}
				{isActive && !disabled && (
					<span className="absolute bottom-0 left-1/2 transform -translate-x-1/2 w-1/2 h-0.5 bg-accent-400"></span>
				)}
			</button>
		);
	};	return (
		<div className="bg-dark-800 min-h-screen">
			{/* Enhanced Navigation Bar */}
			<nav className="glass fixed top-0 left-0 right-0 z-20 border-b border-dark-600">
				<div className="container mx-auto px-4 sm:px-6 py-2 sm:py-3 flex justify-between items-center">
					{/* Title only */}
					<h1 className="text-lg sm:text-xl font-bold bg-gradient-to-r from-accent-400 to-accent-600 bg-clip-text text-transparent">
						AudioMuse-AI
					</h1>
						
					{/* Desktop Navigation */}
					<div className="hidden md:flex items-center space-x-1 lg:space-x-2">
																		<NavLink page="songs" title="Songs">Songs</NavLink>
						<NavLink page="text-search" title="Text Search" disabled={!audioMuseUrl}>Text Search</NavLink>
						<NavLink page="recording-search" title="Search by Recording" disabled={!audioMuseUrl}>Recording</NavLink>
						<NavLink page="radio" title="Radio" disabled={!audioMuseUrl}>Radio</NavLink>
						<NavLink page="map" title="Map" disabled={!audioMuseUrl}>Map</NavLink>
						<NavLink page="playlists" title="Playlists">Playlists</NavLink>
						{isAdmin && <NavLink page="admin" title="Admin Panel">Admin</NavLink>}
						
					{/* User Settings button */}
					<button 
						onClick={() => handleResetNavigation('settings', 'Settings')}
						title="User Settings"
						className="px-2 py-2 text-gray-400 hover:text-accent-400 transition-colors rounded-lg"
					>
						<svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"></path>
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"></path>
						</svg>
						
						</button>
						<button 
							onClick={onLogout} 
							className="ml-2 px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold transition-all duration-300 shadow-md hover:shadow-lg text-sm lg:text-base"
						>
							Logout
						</button>
					</div>
					
					{/* Mobile Menu Button */}
					<div className="md:hidden">
						<button 
							onClick={() => setIsMenuOpen(!isMenuOpen)} 
							className="text-gray-300 hover:text-white focus:outline-none p-2 rounded-lg hover:bg-dark-700 transition-all"
						>
							<svg className={`w-6 h-6 transition-transform ${isMenuOpen ? 'rotate-90' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
								{isMenuOpen ? (
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12"></path>
								) : (
									<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M4 6h16M4 12h16m-7 6h7"></path>
								)}
							</svg>
						</button>
					</div>
				</div>
				
				{/* Mobile Navigation Menu */}
				{isMenuOpen && (
					<div className="md:hidden px-4 pt-2 pb-4 space-y-2 border-t border-dark-600 bg-dark-750 animate-slide-up">
																		<NavLink page="songs" title="Songs">Songs</NavLink>
						<NavLink page="text-search" title="Text Search" disabled={!audioMuseUrl}>Text Search</NavLink>
						<NavLink page="recording-search" title="Search by Recording" disabled={!audioMuseUrl}>Recording</NavLink>
						<NavLink page="radio" title="Radio" disabled={!audioMuseUrl}>Radio</NavLink>
						<NavLink page="map" title="Map" disabled={!audioMuseUrl}>Map</NavLink>
						<NavLink page="playlists" title="Playlists">Playlists</NavLink>
						{isAdmin && <NavLink page="admin" title="Admin Panel">Admin</NavLink>}
						<NavLink page="settings" title="Settings">Settings</NavLink>
						<button 
							onClick={onLogout} 
							className="w-full text-left px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white font-semibold transition-all duration-300"
						>
							Logout
						</button>
					</div>
				)}
			</nav>
			
			{/* Main Content - optimized padding for navbar and audio bar */}
			{/* Mobile: pb-32 (128px) to account for waveform timeline + player controls */}
			{/* Desktop: pb-28 (112px) for standard player height */}
			<main className="px-3 sm:px-6 pt-16 sm:pt-20 pb-32 sm:pb-28 bg-dark-800 min-h-screen">
				{navigation.length > 1 && (
					<button 
						onClick={handleBack} 
						className="flex items-center gap-2 text-accent-400 hover:text-accent-300 font-semibold mb-6 transition-all group"
					>
						<svg className="w-5 h-5 group-hover:-translate-x-1 transition-transform" fill="none" stroke="currentColor" viewBox="0 0 24 24">
							<path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M15 19l-7-7 7-7"></path>
						</svg>
						Back
					</button>
				)}
				{mixMessage && (
					<div className="max-w-2xl mx-auto mb-6 p-4 bg-accent-500/10 border border-accent-500/50 rounded-lg text-center animate-fade-in">
						<p className="text-accent-400 font-medium">{mixMessage}</p>
					</div>
				)}
                    {currentView.page === 'songs' && <Songs credentials={credentials} filter={currentView.filter} onPlay={handlePlaySong} onTogglePlayPause={handleTogglePlayPause} onAddToQueue={handleAddToQueue} onRemoveFromQueue={handleRemoveSongById} playQueue={playQueue} currentSong={currentSong} isAudioPlaying={isAudioPlaying} onNavigate={handleNavigate} audioMuseUrl={audioMuseUrl} onInstantMix={handleInstantMix} onChangeMix={handleChangeMix} canFilterMix={similarSongsEngine !== 'semgrove'} onAddToPlaylist={setSelectedSongForPlaylist} />}
                    {currentView.page === 'playlists' && <Playlists credentials={credentials} isAdmin={isAdmin} onNavigate={handleNavigate} />}
                    {currentView.page === 'text-search' && <TextSongSearch onNavigate={handleNavigate} memory={textSearch.current} />}
                    {currentView.page === 'recording-search' && <RecordingSearch onNavigate={handleNavigate} onPlay={handlePlaySong} onAddToQueue={handleAddToQueue} onRecord={() => isAudioPlaying && handleTogglePlayPause()} />}
                    {currentView.page === 'radio' && <RadioPage onNavigate={handleNavigate} onAddToQueue={handleAddToQueue} onPlay={handlePlaySong} />}
                    {currentView.page === 'map' && <Map onNavigate={handleNavigate} onAddToQueue={handleAddToQueue} onPlay={handlePlaySong} />}
                    {currentView.page === 'admin' && isAdmin && <AdminPanel onConfigChange={fetchConfig} />}
                    {currentView.page === 'settings' && <UserSettings credentials={credentials} />}
				</main>

            <CustomAudioPlayer
                ref={playerRef}
                song={currentSong}
                onPlayingChange={setIsAudioPlaying}
                smartFadeOn={isSmartFadeOn}
                smartFadeMessage={smartFadeMessage}
                smartFadeTrack={smartFadeTrack}
                smartFadeNext={smartFadeNext}
                onSmartFadeAdvance={handleSmartFadeAdvance}
                onSmartFadeError={handleSmartFadeError}
                onSmartFadePlaying={handleSmartFadePlaying}
                onPlayNext={handlePlayNext}
                onPlayPrevious={handlePlayPrevious}
                onEnded={handlePlayNext}
                credentials={credentials}
                hasQueue={playQueue.length > 1}
                onToggleQueueView={() => setQueueViewOpen(true)}
                queueCount={playQueue.length}
                playMode={playMode}
                onTogglePlayMode={handleTogglePlayMode}
            />

            <PlayQueueView
                isOpen={isQueueViewOpen}
                onClose={() => setQueueViewOpen(false)}
                queue={playQueue}
                currentIndex={currentTrackIndex}
                onRemove={handleRemoveFromQueue}
                onSelect={handleSelectTrack}
                onTogglePlayPause={handleTogglePlayPause}
                onAddToPlaylist={setSelectedSongForPlaylist}
                onInstantMix={handleInstantMix}
                audioMuseUrl={audioMuseUrl}
                onClearQueue={handleClearQueue}
                onReorder={handleReorderQueue}
                onCreateSongPath={handleCreateSongPath}
                smartFadeAvailable={smartFadeAvailable}
                smartFadeEnabled={isSmartFadeEnabled}
                onToggleSmartFade={handleToggleSmartFade}
            />
            {selectedSongForPlaylist && (
                <AddToPlaylistModal
                    song={selectedSongForPlaylist}
                    credentials={credentials}
                    onClose={() => setSelectedSongForPlaylist(null)}
                    onAdded={() => {}}
                />
            )}
		</div>
	);
}

export default Dashboard;

