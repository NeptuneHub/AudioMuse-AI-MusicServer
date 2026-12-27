import React, { useState, useEffect, useCallback } from 'react';
import { apiFetch, subsonicFetch } from '../../api';

const SIMILAR_SONGS = [
    ['musicnn', 'Similar songs (standard, MusiCNN)'],
    ['dclap', 'DCLAP similar songs'],
    ['hyperbolic', 'Hyperbolic search'],
    ['semgrove', 'SemGrove search'],
];

function AIConfigManagement({ onConfigChange }) {
    const [audiomuseUrl, setAudiomuseUrl] = useState('');
    const [apiToken, setApiToken] = useState('');
    const [serverName, setServerName] = useState('');
    const [servers, setServers] = useState([]);
    const [similarSongs, setSimilarSongs] = useState('musicnn');
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');

    const subsonicApiRequest = useCallback(async (endpoint, params = {}) => {
        // Use shared helper; credentials not required here because server-side JWT auth will be used
        return await subsonicFetch(endpoint, params);
    }, []);

    const fetchConfig = useCallback(async () => {
        try {
            const data = await subsonicApiRequest('getConfiguration.view');
            const configList = data?.configurations?.configuration || [];
            const allConfigs = Array.isArray(configList) ? configList : [configList].filter(Boolean);
            const urlConfig = allConfigs.find(c => c.name === 'audiomuse_ai_core_url');
            const tokenConfig = allConfigs.find(c => c.name === 'audiomuse_ai_api_token');
            setAudiomuseUrl(urlConfig?.value || '');
            setApiToken(tokenConfig?.value || '');
            setServerName(allConfigs.find(c => c.name === 'audiomuse_ai_server_name')?.value || '');
            setSimilarSongs(allConfigs.find(c => c.name === 'audiomuse_ai_similar_songs')?.value || 'musicnn');
            if (!urlConfig?.value) return;
            const answer = await apiFetch('/api/v1/admin/audiomuse/servers');
            setServers(answer.ok ? (await answer.json()).servers || [] : []);
        } catch (err) {
            setError(err.message || 'Failed to fetch configuration');
        }
    }, [subsonicApiRequest]);

    useEffect(() => {
        fetchConfig();
    }, [fetchConfig]);

    const handleSave = async () => {
        setError('');
        setMessage('');
        try {
            await subsonicApiRequest('setConfiguration.view', { key: 'audiomuse_ai_core_url', value: audiomuseUrl });
            await subsonicApiRequest('setConfiguration.view', { key: 'audiomuse_ai_api_token', value: apiToken });
            await subsonicApiRequest('setConfiguration.view', { key: 'audiomuse_ai_server_name', value: serverName });
            await subsonicApiRequest('setConfiguration.view', { key: 'audiomuse_ai_similar_songs', value: similarSongs });
            await fetchConfig();
            setMessage('Configuration saved successfully!');
            onConfigChange();
            setTimeout(() => setMessage(''), 3000);
        } catch (err) {
            setError(err.message || 'Failed to save configuration.');
        }
    };

    return (
        <div className="bg-gray-800 p-4 sm:p-6 rounded-lg">
            <h3 className="text-xl font-bold mb-4">AudioMuse-AI Core Integration</h3>
            <div className="space-y-2">
                <label htmlFor="audiomuse-url" className="block text-sm font-medium text-gray-300">Core Service URL</label>
                <input
                    type="text"
                    id="audiomuse-url"
                    value={audiomuseUrl}
                    onChange={(e) => setAudiomuseUrl(e.target.value)}
                    placeholder="http://localhost:8000"
                    className="w-full p-2 bg-gray-700 rounded border border-gray-600"
                />
            </div>
            <div className="space-y-2 mt-4">
                <label htmlFor="audiomuse-token" className="block text-sm font-medium text-gray-300">AudioMuse-AI API Token (optional)</label>
                <input
                    type="password"
                    id="audiomuse-token"
                    value={apiToken}
                    onChange={(e) => setApiToken(e.target.value)}
                    placeholder="Leave blank if not required"
                    className="w-full p-2 bg-gray-700 rounded border border-gray-600"
                />
            </div>
            <div className="space-y-2 mt-4">
                <label htmlFor="audiomuse-server" className="block text-sm font-medium text-gray-300">Name of this music server in AudioMuse-AI</label>
                {servers.length > 0 ? (
                    <select
                        id="audiomuse-server"
                        value={serverName}
                        onChange={(e) => setServerName(e.target.value)}
                        className="w-full p-2 bg-gray-700 rounded border border-gray-600"
                    >
                        <option value="">AudioMuse-AI default ({servers.find(s => s.is_default)?.name || 'not set'})</option>
                        {servers.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                        {serverName && !servers.some(s => s.name === serverName) && <option value={serverName}>{serverName} (not found)</option>}
                    </select>
                ) : (
                    <input
                        type="text"
                        id="audiomuse-server"
                        value={serverName}
                        onChange={(e) => setServerName(e.target.value)}
                        placeholder="Leave blank for the AudioMuse-AI default server"
                        className="w-full p-2 bg-gray-700 rounded border border-gray-600"
                    />
                )}
            </div>
            <div className="space-y-2 mt-4">
                <label htmlFor="audiomuse-similar" className="block text-sm font-medium text-gray-300">Similar songs search</label>
                <select
                    id="audiomuse-similar"
                    value={similarSongs}
                    onChange={(e) => setSimilarSongs(e.target.value)}
                    className="w-full p-2 bg-gray-700 rounded border border-gray-600"
                >
                    {SIMILAR_SONGS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
            </div>
            <div className="mt-4 flex justify-end">
                <button onClick={handleSave} className="border-2 border-teal-500 text-teal-400 bg-teal-500/10 hover:bg-teal-500/20 hover:scale-105 transition-all font-bold py-2 px-4 rounded-lg">Save</button>
            </div>
            {message && <p className="text-green-400 mt-2">{message}</p>}
            {error && <p className="text-red-500 mt-2">{error}</p>}
        </div>
    );
}

export default AIConfigManagement;