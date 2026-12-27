import { getRadioSongs, runAlchemy, saveRadio, searchByRecording } from './api'

const answer = (body, status = 200) => ({ ok: status < 400, status, statusText: '', json: async () => body })

beforeEach(() => {
    global.fetch = jest.fn()
    jest.spyOn(console, 'debug').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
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
