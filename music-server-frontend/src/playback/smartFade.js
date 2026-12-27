import { apiFetch } from '../api'

const API = '/api/v1/smart-fade'
const TYPES = ['beat_mix', 'beat_rise', 'percussion_mix', 'eq_blend', 'filter_rise', 'vocal_handoff', 'crossfade']
const finite = value => Number.isFinite(value)

async function request(path, options) {
    const response = await apiFetch(API + path, options)
    if (!response.ok) {
        const { error } = await response.json().catch(() => ({}))
        throw new Error(typeof error === 'string' ? error : 'AudioMuse-AI could not prepare Smart Fade.')
    }
    return response
}

export async function smartFadeConfigured() {
    const response = await request('')
    const { configured } = await response.json()
    return configured === true
}

export function warmSmartFade() {
    request('/warmup', { method: 'POST' }).catch(error => console.warn('Smart Fade did not warm up:', error))
}

export async function orderSmartFadeQueue(songs, signal, keepOrder = false) {
    if (!songs.length) return []
    const body = { item_ids: songs.map(song => String(song.id)) }
    if (keepOrder) body.keep_order = true
    const response = await request('/order', { method: 'POST', body: JSON.stringify(body), signal })
    const { results } = await response.json()
    if (!Array.isArray(results)) throw new Error('AudioMuse-AI returned an invalid Smart Fade order.')

    // Match occurrences in the response to queue entries, including repeated song IDs.
    const waiting = new Map()
    const original = songs.map(song => ({ song, cue: null }))
    for (const entry of original) {
        const id = String(entry.song.id)
        if (!waiting.has(id)) waiting.set(id, [])
        waiting.get(id).push(entry)
    }
    const ordered = []
    const used = new Set()
    for (const cue of results) {
        const entry = waiting.get(String(cue?.item_id))?.shift()
        if (!entry) continue
        entry.cue = cue
        used.add(entry)
        ordered.push(entry)
    }
    if (keepOrder) return original
    ordered.push(...original.filter(entry => !used.has(entry)))

    // The current track stays in place even when Core sends it back as unanalysed.
    const current = original[0]
    return [current, ...ordered.filter(entry => entry !== current)]
}

export function linkQueue(entries) {
    return new Map(entries.map((entry, index) => [entry.song, { cue: entry.cue, following: entries[index + 1] || null }]))
}

export function validPlan(plan) {
    if (!plan || !TYPES.includes(plan.type) || !(plan.duration > 0) || !(plan.step > 0)) return false
    const times = [plan.start, plan.duration, plan.middle, plan.step, plan.to?.start, plan.to?.continue_from]
    const filters = ['bass_hz', 'mid_hz', 'mid_q', 'high_hz']
    if (!times.every(finite) || !filters.every(key => finite(plan.filters?.[key]))) return false
    const count = plan.from?.speed?.length
    return count >= 2 && [plan.from, plan.to].every(side => finite(side?.gain) &&
        ['speed', 'volume', 'bass_db', 'mid_db', 'high_db'].every(key =>
            Array.isArray(side[key]) && side[key].length === count && side[key].every(finite)))
}

export async function requestTransition(from, to, signal) {
    const out = from.cue?.fade_out_seconds
    const entry = to.cue?.fade_in_seconds
    if (!finite(out) || !finite(entry)) return null
    const query = new URLSearchParams({ from_id: from.song.id, to_id: to.song.id, out, in: entry })
    const plan = await (await request('/transition?' + query, { signal })).json()
    return validPlan(plan) ? plan : null
}

export async function requestPiece(id, start, seconds, signal) {
    const query = new URLSearchParams({ start, seconds })
    const response = await request(`/audio/${encodeURIComponent(id)}?${query}`, { signal })
    return { length: Number(response.headers.get('X-Song-Seconds')), data: await response.arrayBuffer() }
}
