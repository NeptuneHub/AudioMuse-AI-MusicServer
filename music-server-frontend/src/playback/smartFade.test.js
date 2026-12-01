import { apiFetch } from '../api'
import { orderSmartFadeQueue } from './smartFade'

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
