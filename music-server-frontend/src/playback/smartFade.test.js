import { apiFetch } from '../api'
import { linkQueue, orderSmartFadeQueue, requestTransition } from './smartFade'

jest.mock('../api', () => ({ apiFetch: jest.fn() }))

test('SmartFade reorders upcoming songs without losing repeated or unanalysed entries', async () => {
    const first = { id: 'a', title: 'Current track' }
    const b = { id: 'b' }
    const repeat = { id: 'b', title: 'Second occurrence' }
    const c = { id: 'c' }
    const missing = { id: 'd' }
    const firstCue = { item_id: 'a', fade_in_seconds: null, fade_out_seconds: null }
    const cCue = { item_id: 'c', fade_in_seconds: 4, fade_out_seconds: 176 }
    const bCue = { item_id: 'b', fade_in_seconds: 8, fade_out_seconds: 120 }
    const repeatCue = { item_id: 'b', fade_in_seconds: 2, fade_out_seconds: 114 }
    apiFetch.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ results: [cCue, bCue, repeatCue, firstCue] }),
    })
    const { signal } = new AbortController()

    await expect(orderSmartFadeQueue([first, b, repeat, c, missing], signal)).resolves.toEqual([
        { song: first, cue: firstCue },
        { song: c, cue: cCue },
        { song: b, cue: bCue },
        { song: repeat, cue: repeatCue },
        { song: missing, cue: null },
    ])
    expect(apiFetch).toHaveBeenCalledWith('/api/v1/smart-fade/order', {
        method: 'POST',
        body: JSON.stringify({ item_ids: ['a', 'b', 'b', 'c', 'd'] }),
        signal,
    })
})

test('SmartFade keeps the order of an album and links each song to the next one', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map(id => ({ id }))
    const aCue = { item_id: 'a', fade_in_seconds: 0, fade_out_seconds: 100 }
    const cCue = { item_id: 'c', fade_in_seconds: 3, fade_out_seconds: 90 }
    apiFetch.mockResolvedValueOnce({ ok: true, json: async () => ({ results: [aCue, { item_id: 'b' }, cCue] }) })
    const entries = await orderSmartFadeQueue([a, b, c], undefined, true)

    expect(entries.map(entry => entry.song)).toEqual([a, b, c])
    expect(JSON.parse(apiFetch.mock.calls[0][1].body)).toEqual({ item_ids: ['a', 'b', 'c'], keep_order: true })
    const links = linkQueue(entries)
    expect(links.get(a)).toEqual({ cue: aCue, following: entries[1] })
    expect(links.get(b).following).toEqual({ song: c, cue: cCue })
    expect(links.get(c).following).toBeNull()
})

test('SmartFade ignores a transition it cannot play', async () => {
    const side = { gain: 1, speed: [1, 1], volume: [1, 0], bass_db: [0, 0], mid_db: [0, 0], high_db: [0, 0] }
    const plan = {
        type: 'crossfade', start: 90, duration: 8, middle: 4, step: 8, from: side,
        to: { ...side, start: 2, continue_from: 10 }, filters: { bass_hz: 200, mid_hz: 1000, mid_q: 1, high_hz: 8000 },
    }
    const from = { song: { id: 'a' }, cue: { fade_out_seconds: 98 } }
    const to = { song: { id: 'b' }, cue: { fade_in_seconds: 2 } }
    const answer = async value => {
        apiFetch.mockResolvedValueOnce({ ok: true, json: async () => value })
        return requestTransition(from, to)
    }
    expect(await answer(plan)).toEqual(plan)
    expect(await answer({ ...plan, type: 'unknown' })).toBeNull()
    expect(await answer({ ...plan, from: { ...side, volume: [1] } })).toBeNull()
    expect(await requestTransition(from, { song: { id: 'c' }, cue: null })).toBeNull()
    expect(apiFetch.mock.calls[0][0]).toBe('/api/v1/smart-fade/transition?from_id=a&to_id=b&out=98&in=2')
})
