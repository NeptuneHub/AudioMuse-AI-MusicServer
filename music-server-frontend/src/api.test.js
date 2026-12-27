import { clapSearch, getLyricsThemes, getRadioSongs, getSearchConcepts, getSimilarSongs, getSongPath, getSonicFingerprint, lyricsThemeSearch, runAlchemy, saveRadio, searchByRecording, semanticSearch } from './api'

const answer = (body, status = 200) => ({ ok: status < 400, status, statusText: '', json: async () => body })

beforeEach(() => {
    global.fetch = vi.fn()
    localStorage.setItem('token', 'test')
    vi.spyOn(console, 'debug').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
})

test('a station plays its saved items with its own settings', async () => {
    const items = [{ id: 's', op: 'ADD', type: 'song', label: 'Song 1' }, { id: '3', op: 'ADD', type: 'anchor', label: 'Anchor 1' }]
    global.fetch
        .mockResolvedValueOnce(answer({ seed_songs: JSON.stringify(items), temperature: 0.5, subtract_distance: 0.3, vocal_mode: 'instrumental' }))
        .mockResolvedValueOnce(answer({
            results: [{ item_id: 'a', title: 'Song 2', author: 'Artist A' }], requested: 200, shortfall: 199,
            ignored_anchors: [{ name: 'Anchor 1', problem: 'it is empty' }],
        }))
    const { songs, notes } = await getRadioSongs(4, 'Station 1')

    expect(JSON.parse(global.fetch.mock.calls[1][1].body)).toEqual({
        items: [{ id: 's', op: 'ADD', type: 'song' }, { id: '3', op: 'ADD', type: 'anchor' }],
        n: 200, temperature: 0.5, subtract_distance: 0.3, vocal_mode: 'instrumental',
    })
    expect(songs).toEqual([{ id: 'a', title: 'Song 2', artist: 'Artist A', _radioId: 4, _radioName: 'Station 1', _isRadioSong: true }])
    expect(notes).toEqual(['Anchor "Anchor 1" was ignored: it is empty.', '1 of 200 songs qualified.'])
})

test('alchemy sends nothing for the mixed mode and shows the reason of a failure', async () => {
    global.fetch.mockResolvedValueOnce(answer({ error: 'Add at least one item' }, 400))
    await expect(runAlchemy({ items: [], temperature: 1, subtractDistance: 0.2, vocalMode: 'mixed' })).rejects.toThrow('Add at least one item')
    expect(JSON.parse(global.fetch.mock.calls[0][1].body)).not.toHaveProperty('vocal_mode')
})

test('saving a station creates it or changes the existing one', async () => {
    const station = { name: 'Station 1', items: [], temperature: 1, subtractDistance: 0.2, vocalMode: 'mixed' }
    global.fetch.mockResolvedValue(answer({ id: 4 }))
    await saveRadio(undefined, station)
    await saveRadio(4, station)
    expect(global.fetch.mock.calls.map(([url, { method }]) => [url, method])).toEqual([['/api/radios', 'POST'], ['/api/radios/4', 'PUT']])
})

test('a recording is uploaded as a form and a failure keeps its reason', async () => {
    const clip = new File(['sound'], 'clip.webm', { type: 'audio/webm' })
    global.fetch.mockResolvedValueOnce(answer({ songs: [] })).mockResolvedValueOnce(answer({ error: 'The clip is too short' }, 400))
    await searchByRecording(clip, 50)
    const { body, headers } = global.fetch.mock.calls[0][1]
    expect(body.get('clip').name).toBe('clip.webm')
    expect(body.get('n_results')).toBe('50')
    expect(headers).not.toHaveProperty('Content-Type')
    await expect(searchByRecording(clip, 50)).rejects.toThrow('The clip is too short')
})

const subsonic = (body, status = 200) => answer({ 'subsonic-response': { status: status < 400 ? 'ok' : 'failed', ...body } }, status)
const called = index => new URL(global.fetch.mock.calls[index][0], 'http://server')

test('mixes read the standard answers and send the filter only when it is chosen', async () => {
    const song = { id: 'a', title: 'Song 1' }
    global.fetch
        .mockResolvedValueOnce(subsonic({ similarSongs: { song: [song] } }))
        .mockResolvedValueOnce(subsonic({ directory: { song } }))
        .mockResolvedValueOnce(subsonic({ directory: {} }))
        .mockResolvedValueOnce(subsonic({}))
    expect(await getSimilarSongs('s', 20, 'mixed')).toEqual([song])
    expect(await getSongPath('s', 'e', 'instrumental_only')).toEqual([song])
    expect(await getSonicFingerprint('vocals_only')).toEqual([])
    expect(await getSimilarSongs('s', 20)).toEqual([])
    expect([0, 1, 2, 3].map(index => called(index).searchParams.get('vocal_mode'))).toEqual([null, 'instrumental_only', 'vocals_only', null])
    expect(called(1).searchParams.get('startId')).toBe('s')
    expect(called(1).searchParams.get('endId')).toBe('e')
})

test('a failed call shows the message of the server', async () => {
    global.fetch
        .mockResolvedValueOnce(subsonic({ error: { code: 0, message: 'This song is not analyzed yet' } }, 500))
        .mockResolvedValueOnce({ ok: false, status: 502, statusText: 'Bad Gateway', json: async () => { throw new Error('not JSON') } })
    await expect(getSimilarSongs('s', 20)).rejects.toThrow('This song is not analyzed yet')
    await expect(getSimilarSongs('s', 20)).rejects.toThrow('Server error: 502')
})

test('text searches send only what was chosen', async () => {
    global.fetch.mockResolvedValue(answer({ songs: [] }))
    const steering = [{ term: 'techno', direction: 'more', weight: 5 }]
    await clapSearch('piano')
    await clapSearch('piano', { vocalMode: 'vocals_only', steering })
    await semanticSearch('love')
    await lyricsThemeSearch({ AXIS_1_SETTING: 'URBAN' })
    expect(global.fetch.mock.calls.map(([url, { body }]) => [url, JSON.parse(body)])).toEqual([
        ['/api/clap/search', { limit: 50, query: 'piano' }],
        ['/api/clap/search', { limit: 50, query: 'piano', vocal_mode: 'vocals_only', steering }],
        ['/api/semantic-search', { limit: 50, query: 'love' }],
        ['/api/lyrics/search/axes', { limit: 50, targets: { AXIS_1_SETTING: 'URBAN' } }],
    ])
})

test('concepts and lyrics themes are offered only when the server has them', async () => {
    const categories = [{ category: 'genre', label: 'Genre', terms: [{ term: 'techno' }] }]
    global.fetch
        .mockResolvedValueOnce(answer({ available: true, categories, alpha_steps: [1, 2, 3, 5, 10] }))
        .mockResolvedValueOnce(answer({ available: false, categories: [], alpha_steps: [] }))
        .mockResolvedValueOnce(answer({ axes: { AXIS_1_SETTING: { labels: { URBAN: 'City life' } } } }))
        .mockResolvedValueOnce(answer({ axes: {} }))
    expect(await getSearchConcepts()).toEqual({ categories, steps: [1, 2, 3, 5, 10], start: 3, max: 10 })
    expect(await getSearchConcepts()).toBeNull()
    expect(await getLyricsThemes()).toEqual({ AXIS_1_SETTING: { labels: { URBAN: 'City life' } } })
    await expect(getLyricsThemes()).rejects.toThrow('Lyrics search is not available')
})

test('a recording search carries the filter in the address', async () => {
    const clip = new File(['sound'], 'clip.webm', { type: 'audio/webm' })
    global.fetch.mockResolvedValue(answer({ songs: [] }))
    await searchByRecording(clip, 50, undefined, 'mixed')
    await searchByRecording(clip, 50, undefined, 'instrumental_only')
    expect(global.fetch.mock.calls.map(([url]) => url)).toEqual(['/api/v1/recording/search', '/api/v1/recording/search?vocal_mode=instrumental_only'])
})
