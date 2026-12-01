import { apiFetch } from '../api'

const API = '/api/v1/smart-fade'
const CHUNK = 30
const JOIN = 0.025
const LEAD = 2
const CROSSFADE = 7.5
const finite = value => Number.isFinite(value)
const cueIn = entry => Math.max(0, entry.cue?.fade_in_seconds ?? 0)

async function request(path, options) {
    const response = await apiFetch(API + path, options)
    if (!response.ok) {
        const { error } = await response.json().catch(() => ({}))
        throw new Error(typeof error === 'string' ? error : 'AudioMuse-AI could not prepare SmartFade.')
    }
    return response
}

export async function smartFadeConfigured() {
    const response = await request('')
    const { configured } = await response.json()
    return configured === true
}

export async function orderSmartFadeQueue(songs, signal) {
    if (!songs.length) return []
    const response = await request('/order', {
        method: 'POST',
        body: JSON.stringify({ item_ids: songs.map(song => String(song.id)) }),
        signal,
    })
    const { results } = await response.json()
    if (!Array.isArray(results)) throw new Error('AudioMuse-AI returned an invalid SmartFade order.')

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
    ordered.push(...original.filter(entry => !used.has(entry)))

    // The current track stays in place even when Core sends it back as unanalysed.
    const current = original[0]
    return [current, ...ordered.filter(entry => entry !== current)]
}

function validPlan(plan) {
    if (!plan || ![plan.start, plan.duration, plan.middle, plan.to?.start, plan.to?.continue_from].every(finite) ||
        plan.start < 0 || plan.duration <= 0 || plan.middle < 0 || plan.middle > plan.duration ||
        plan.to.start < 0 || plan.to.continue_from < plan.to.start) return false
    const count = plan.from?.speed?.length
    return count >= 2 && ['bass_hz', 'mid_hz', 'mid_q', 'high_hz'].every(key => finite(plan.filters?.[key])) &&
        [plan.from, plan.to].every(side => finite(side?.gain) &&
            ['speed', 'volume', 'bass_db', 'mid_db', 'high_db'].every(key =>
                Array.isArray(side[key]) && side[key].length === count && side[key].every(finite))) &&
        (plan.to.highpass_hz == null || (Array.isArray(plan.to.highpass_hz) &&
            plan.to.highpass_hz.length === count && plan.to.highpass_hz.every(finite)))
}

async function requestTransition(from, to, signal) {
    const out = from.cue?.fade_out_seconds
    const entry = to.cue?.fade_in_seconds
    if (!finite(out) || !finite(entry)) return null
    const query = new URLSearchParams({ from_id: from.song.id, to_id: to.song.id, out, in: entry })
    const plan = await (await request('/transition?' + query, { signal })).json()
    return validPlan(plan) ? plan : null
}

function curve(param, values, start, duration) {
    param.setValueCurveAtTime(Float32Array.from(values), start, duration)
}

function distance(rate, duration) {
    const sum = rate.reduce((total, speed, i) => total + speed * (i === 0 || i === rate.length - 1 ? 0.5 : 1), 0)
    return sum * duration / (rate.length - 1)
}

const fadeIn = Float32Array.from({ length: 64 }, (_, i) => Math.sin(Math.PI * i / 126))
const fadeOut = fadeIn.slice().reverse()
const joinIn = Float32Array.from({ length: 64 }, (_, i) => (1 - Math.cos(Math.PI * i / 63)) / 2)
const joinOut = joinIn.slice().reverse()

export function createSmartFadePlayer(context, { onUpdate, onAdvance, onEnded, onError }) {
    const master = context.createGain()
    master.connect(context.destination)
    let session = null
    let disposed = false
    let position = 0
    let audible = false
    let entry = null
    let next = null

    function stopSession() {
        if (!session) return
        session.controller.abort()
        for (const timer of session.timers) clearTimeout(timer)
        session.bus.disconnect()
        for (const node of session.sources) {
            try { node.stop() } catch (_) { /* Already stopped. */ }
            node.disconnect()
        }
        session = null
    }

    function after(run, at, action) {
        if (run !== session || run.controller.signal.aborted) return
        const delay = Math.max(0, at - context.currentTime)
        const timer = setTimeout(() => {
            run.timers.delete(timer)
            if (run !== session || run.controller.signal.aborted) return
            if (context.currentTime + 0.01 < at) return after(run, at, action)
            action()
        }, Math.max(context.state === 'running' ? 8 : 200, delay * 1000))
        run.timers.add(timer)
    }

    function makeTrack(item) {
        return {
            item,
            length: item.cue?.duration_seconds || Number(item.song.duration) || 0,
            pieces: new Map(),
            gain: 1,
        }
    }

    function piece(run, track, from, until) {
        const start = Math.max(0, Math.floor(from) - 1)
        const seconds = Math.max(1, Math.ceil(until) + 1 - start)
        const key = `${start}/${seconds}`
        if (!track.pieces.has(key)) {
            const loading = (async () => {
                const query = new URLSearchParams({ start, seconds })
                const audio = await request(`/audio/${encodeURIComponent(track.item.song.id)}?${query}`, { signal: run.controller.signal })
                const length = Number(audio.headers.get('X-Song-Seconds'))
                const buffer = await context.decodeAudioData(await audio.arrayBuffer())
                const end = start + buffer.duration
                if (length > 0) track.length = length
                else if (buffer.duration < seconds - 0.05) track.length = end
                return { buffer, start, end, key }
            })()
            loading.catch(() => track.pieces.delete(key))
            track.pieces.set(key, loading)
        }
        return track.pieces.get(key)
    }

    function regularPiece(run, track, offset) {
        const boundary = (Math.floor((offset + 0.001) / CHUNK) + 1) * CHUNK
        return piece(run, track, offset, boundary).then(audio => ({ ...audio, boundary }))
    }

    function source(run, audio, output, when, second) {
        const node = context.createBufferSource()
        node.buffer = audio.buffer
        node.connect(output)
        run.sources.add(node)
        node.onended = () => {
            node.disconnect()
            run.sources.delete(node)
        }
        node.start(when, Math.max(0, second - audio.start))
        return node
    }

    function regularVoice(run, track, audio, offset, when, gain, fade = 0, curveIn = fadeIn) {
        const output = context.createGain()
        output.gain.value = gain
        output.connect(run.bus)
        if (fade) curve(output.gain, curveIn.map(value => value * gain), when, fade)
        const voice = { output, offset, when, gain, stopAt: Infinity, joinedAt: when + fade, nodes: new Set() }
        function chain(part, second, at, join) {
            if (run !== session || at >= voice.stopAt) return
            const fader = context.createGain()
            fader.connect(output)
            if (join) curve(fader.gain, joinIn, at, JOIN)
            const node = source(run, part, fader, at, second)
            voice.nodes.add(node)
            node.addEventListener('ended', () => {
                voice.nodes.delete(node)
                fader.disconnect()
            }, { once: true })
            const hasNext = part.end > part.boundary + JOIN && (!track.length || part.boundary < track.length - JOIN)
            if (!hasNext) return
            const joinAt = at + part.boundary - second
            after(run, Math.max(at, joinAt - 6), () => {
                if (joinAt >= voice.stopAt) return
                regularPiece(run, track, part.boundary).then(following => {
                    if (run !== session || joinAt >= voice.stopAt) return
                    const joinTime = Math.max(joinAt, context.currentTime + 0.015)
                    if (joinTime + JOIN > at + part.end - second) {
                        fail(run, new Error('SmartFade could not keep the audio buffered.'))
                        return
                    }
                    curve(fader.gain, joinOut, joinTime, JOIN)
                    node.stop(joinTime + JOIN)
                    chain(following, part.boundary + joinTime - joinAt, joinTime, true)
                    track.pieces.delete(part.key)
                }).catch(error => fail(run, error))
            })
        }
        chain(audio, offset, when, false)
        return voice
    }

    function fadeVoice(run, voice, at, duration, values = fadeOut) {
        voice.stopAt = at + duration
        curve(voice.output.gain, values.map(value => value * voice.gain), at, duration)
        for (const node of voice.nodes) node.stop(voice.stopAt)
        after(run, voice.stopAt, () => voice.output.disconnect())
    }

    function mixVoice(run, audio, when, offset, duration, side, filters, incoming) {
        const tone = context.createBiquadFilter()
        const mid = context.createBiquadFilter()
        const high = context.createBiquadFilter()
        const gain = context.createGain()
        const highpass = incoming && side.highpass_hz
        tone.type = highpass ? 'highpass' : 'lowshelf'
        tone.frequency.value = filters.bass_hz
        if (highpass) tone.Q.value = -10 * Math.log10(2)
        mid.type = 'peaking'
        mid.frequency.value = filters.mid_hz
        mid.Q.value = filters.mid_q
        high.type = 'highshelf'
        high.frequency.value = filters.high_hz
        tone.connect(mid)
        mid.connect(high)
        high.connect(gain)
        gain.connect(run.bus)

        const input = context.createGain()
        input.connect(tone)
        if (!incoming) curve(input.gain, joinIn, when, JOIN)
        const node = source(run, audio, input, when, offset)
        curve(node.playbackRate, side.speed, when, duration)
        curve(gain.gain, side.volume.map(value => value * side.gain), when, duration)
        curve(high.gain, side.high_db, when, duration)
        curve(mid.gain, side.mid_db, when, duration)
        if (highpass) curve(tone.frequency, highpass, when, duration)
        else curve(tone.gain, side.bass_db, when, duration)
        if (incoming) curve(input.gain, joinOut, when + duration, JOIN)
        node.stop(when + duration + (incoming ? JOIN : 0))
        node.addEventListener('ended', () => {
            for (const part of [input, tone, mid, high, gain]) part.disconnect()
        }, { once: true })
    }

    function fail(run, error) {
        if (run !== session || run.controller.signal.aborted) return
        const offset = position
        const playing = audible
        stopSession()
        onError(error, offset, playing)
    }

    function watch(run, track, voice) {
        if (track.item.key === entry?.key) track.item = entry
        run.track = track
        run.voice = voice
        run.prepared = null
        run.committed = false
        prepare(run)
    }

    function prepare(run) {
        if (!next || !run.track || run.committed || next.key === run.track.item.key) return
        const version = ++run.planVersion
        run.prepared = null
        run.planController?.abort()
        run.planController = new AbortController()
        const track = run.track
        const following = makeTrack(next)
        const offset = cueIn(next)
        const signal = run.planController.signal
        const opening = regularPiece(run, following, offset)
        opening.then(audio => {
            if (run === session && version === run.planVersion) run.prepared = { following, audio, offset }
        }).catch(() => {})
        requestTransition(track.item, following.item, signal).then(async plan => {
            if (!plan || run !== session || signal.aborted) return
            const fromEnd = plan.start + distance(plan.from.speed, plan.duration)
            const [from, to, continuation, audio] = await Promise.all([
                piece(run, track, plan.start, fromEnd),
                piece(run, following, plan.to.start, plan.to.continue_from + JOIN),
                regularPiece(run, following, plan.to.continue_from),
                opening,
            ])
            if (run !== session || signal.aborted || run.committed) return
            if (from.end + 0.05 < fromEnd || to.end + 0.05 < plan.to.continue_from ||
                continuation.end <= plan.to.continue_from) return
            track.gain = plan.from.gain
            if (run.voice) {
                const voice = run.voice
                voice.gain = track.gain
                voice.output.gain.setTargetAtTime(track.gain, Math.max(context.currentTime, voice.joinedAt + 0.01), 0.1)
            }
            run.prepared = { following, audio, offset, plan, from, to, continuation }
        }).catch(() => {
            // The order cues still allow a crossfade when a detailed plan is unavailable.
        })
    }

    function switchTrack(run, following, when, voice, displayAt, displayOffset) {
        run.swap = { following, when: displayAt, offset: displayOffset }
        after(run, displayAt, () => {
            entry = following.item
            onAdvance(entry)
        })
        after(run, when, () => {
            run.swap = null
            watch(run, following, voice)
        })
    }

    function transition(run, now) {
        const { track, voice, prepared } = run
        const plan = prepared?.plan
        const at = second => voice.when + second - voice.offset
        if (plan && at(plan.start) > now + 0.05) {
            const from = at(plan.start)
            if (from - now > LEAD) return
            run.committed = true
            fadeVoice(run, voice, from, JOIN, joinOut)
            mixVoice(run, prepared.from, from, plan.start, plan.duration, plan.from, plan.filters, false)
            mixVoice(run, prepared.to, from, plan.to.start, plan.duration, plan.to, plan.filters, true)
            const resume = from + plan.duration
            const following = regularVoice(run, prepared.following, prepared.continuation, plan.to.continue_from, resume, plan.to.gain, JOIN, joinIn)
            const middle = from + plan.middle
            switchTrack(run, prepared.following, resume, following, middle, plan.to.start + (plan.to.continue_from - plan.to.start) * plan.middle / plan.duration)
            return
        }

        const end = Math.min(track.item.cue?.fade_out_seconds ?? track.length, track.length)
        if (prepared && end > 0 && at(end - CROSSFADE) - now <= 0.25) {
            const start = Math.max(now + 0.04, at(end - CROSSFADE))
            const span = Math.min(CROSSFADE, at(end) - start, prepared.following.length ? prepared.following.length - prepared.offset : CROSSFADE)
            if (span > 0.1) {
                run.committed = true
                fadeVoice(run, voice, start, span)
                const following = regularVoice(run, prepared.following, prepared.audio, prepared.offset, start, 1, span)
                switchTrack(run, prepared.following, start + span, following, start + span / 2, prepared.offset + span / 2)
                return
            }
        }

        if (track.length > 0 && now >= at(track.length)) {
            stopSession()
            setPlaying(false)
            onEnded()
        }
    }

    function tick() {
        if (!session?.voice || disposed) return
        const run = session
        const now = context.currentTime
        const showing = run.swap && now >= run.swap.when ? run.swap : null
        const length = showing ? showing.following.length : run.track.length
        position = Math.max(0, showing ? showing.offset + now - showing.when : run.voice.offset + now - run.voice.when)
        if (length) position = Math.min(position, length)
        onUpdate({ position, duration: length, playing: audible && context.state === 'running', loading: false })
        if (!run.committed && audible && context.state === 'running') {
            try { transition(run, now) } catch (error) { fail(run, error) }
        }
    }
    const timer = setInterval(tick, 100)

    function setPlaying(playing) {
        audible = playing
        const action = playing ? context.resume() : context.suspend()
        action.catch(() => {})
        onUpdate({ position, playing: playing && context.state === 'running', loading: Boolean(session && !session.voice) })
    }

    function start(item, following, offset, playing) {
        stopSession()
        entry = item
        next = following
        const length = item.cue?.duration_seconds || Number(item.song.duration)
        const requested = offset ?? cueIn(item)
        position = Math.max(0, length > 0 ? Math.min(requested, length - 0.05) : requested)
        const run = {
            controller: new AbortController(), planController: null, planVersion: 0,
            sources: new Set(), timers: new Set(), bus: context.createGain(),
        }
        run.controller.signal.addEventListener('abort', () => run.planController?.abort(), { once: true })
        run.bus.connect(master)
        session = run
        const track = makeTrack(item)
        setPlaying(playing)
        // Prepare the transition while the opening audio buffers.
        run.track = track
        prepare(run)
        regularPiece(run, track, position).then(audio => {
            if (run !== session) return
            run.voice = regularVoice(run, track, audio, position, context.currentTime + 0.06, track.gain)
            tick()
        }).catch(error => fail(run, error))
    }

    return {
        load(item, following, offset, playing) {
            if (entry?.key !== item.key || !session) {
                start(item, following, offset, playing)
                return
            }
            if (session.committed && session.track.item.key === item.key && next?.key !== following?.key) {
                start(item, following, position, audible)
                return
            }
            if (next?.key === following?.key && next?.cue === following?.cue && entry.cue === item.cue) return
            entry = item
            next = following
            if (!session.committed && session.track) {
                session.track.item = item
                session.planVersion++
                session.planController?.abort()
                session.prepared = null
                prepare(session)
            }
        },
        play() {
            if (!session && entry) start(entry, next, undefined, true)
            else setPlaying(true)
        },
        pause() { setPlaying(false) },
        seek(second) { if (entry) start(entry, next, second, audible) },
        setVolume(volume) { master.gain.value = volume },
        dispose() {
            disposed = true
            clearInterval(timer)
            stopSession()
            master.disconnect()
        },
    }
}
