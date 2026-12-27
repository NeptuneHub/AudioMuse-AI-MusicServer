import { requestPiece, requestTransition } from './smartFade'
import { travelled, warpPiece } from './warp'

const CROSSFADE = 7.5
const JOIN = 0.023
const START_WAIT = 600
const PIECE = 30
const PAD = 1
const FIRST_PIECE = 8
const JOIN_LEAD = 5
const COMMIT_LEAD = 5
const GLIDE = 0.3
const RETRY = 1000
const POINTS = 64
const HIGHPASS_Q = -10 * Math.log10(2)
const finite = value => Number.isFinite(value)
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const fadeIn = Float32Array.from({ length: POINTS }, (_, k) => 0.5 - 0.5 * Math.cos(Math.PI * k / (POINTS - 1)))
const fadeOut = fadeIn.slice().reverse()

let shared = null
let players = 0

export function playbackContext() {
    const Context = window.AudioContext || window.webkitAudioContext
    if (!shared && Context) {
        if (navigator.audioSession) navigator.audioSession.type = 'playback'
        shared = new Context()
    }
    return shared
}

export async function unlockPlayback() {
    const context = playbackContext()
    if (!context) return
    await context.resume()
    if (!players) await context.suspend()
}

export function crossfadeCurves(fromPeak, toPeak) {
    if (fromPeak === null || toPeak === null) return [fadeOut, fadeIn]
    const fall = new Float32Array(POINTS)
    const rise = new Float32Array(POINTS)
    for (let k = 0; k < POINTS; k++) {
        const angle = Math.PI * k / (2 * (POINTS - 1))
        const x = Math.cos(angle)
        const y = Math.sin(angle)
        const headroom = Math.max(1, fromPeak * x + toPeak * y)
        fall[k] = x / headroom
        rise[k] = y / headroom
    }
    return [fall, rise]
}

export function createSmartFadePlayer(context, { onUpdate, onAdvance, onEnded, onError }) {
    const master = context.createGain()
    master.connect(context.destination)
    const voices = new Set()
    let session = null
    let current = null
    let view = null
    let queued = null
    let resting = null
    let audible = false
    let disposed = false
    players++

    const onGrid = seconds => Math.round(seconds * context.sampleRate) / context.sampleRate
    const entryOf = item => Math.max(0, item.cue?.fade_in_seconds ?? 0)

    function atTime(timers, time, action) {
        const fire = () => {
            const left = time - context.currentTime
            if (left > 0.02) timers.push(setTimeout(fire, Math.max(context.state === 'running' ? 10 : 250, left * 1000)))
            else action()
        }
        timers.push(setTimeout(fire, Math.max(0, (time - context.currentTime) * 1000)))
    }

    function makeTrack(item) {
        const seconds = item.cue?.duration_seconds || Number(item.song.duration)
        return { item, seconds: seconds > 0 ? seconds : null, gain: 1, pieces: new Map(), ready: new Map(), onLength: null }
    }

    function learnLength(track, seconds) {
        if (!(seconds > 0) || (track.seconds !== null && Math.abs(track.seconds - seconds) < 0.01)) return
        track.seconds = seconds
        track.onLength?.()
    }

    function loadPiece(track, start, seconds) {
        const key = `${start}/${seconds}`
        if (!track.pieces.has(key)) {
            const { signal } = session.controller
            const fetchPiece = () => requestPiece(track.item.song.id, start, seconds, signal)
            const loading = fetchPiece().catch(async error => {
                if (signal.aborted) throw error
                await wait(RETRY)
                return fetchPiece()
            }).then(async ({ length, data }) => {
                const buffer = await context.decodeAudioData(data)
                const end = start + buffer.duration
                const last = buffer.length < Math.round(seconds * context.sampleRate) - 1
                const piece = { key, start, buffer, end, last, until: last ? end : start + seconds - PAD }
                track.ready.set(key, piece)
                learnLength(track, length > 0 ? length : last ? end : null)
                return piece
            })
            loading.catch(() => { if (track.pieces.get(key) === loading) track.pieces.delete(key) })
            track.pieces.set(key, loading)
        }
        return track.pieces.get(key)
    }

    function pieceAt(track, second) {
        const index = Math.floor(second / PIECE)
        const start = Math.max(0, index * PIECE - PAD)
        return loadPiece(track, start, (index + 1) * PIECE + PAD - start)
    }

    function pieceAround(track, from, to) {
        const start = Math.max(0, Math.floor(from) - PAD)
        return loadPiece(track, start, Math.ceil(to) + PAD - start)
    }

    function coveringPiece(track, second) {
        let best = null
        track.ready.forEach(piece => {
            if (piece.start <= second && second < piece.end - 0.5 && (!best || piece.until > best.until)) best = piece
        })
        return best
    }

    function prune(track, second) {
        track.ready.forEach((piece, key) => {
            if (piece.until > second) return
            track.ready.delete(key)
            track.pieces.delete(key)
        })
    }

    function makeVoice(track, filter, when, offset) {
        const [tone, mid, high] = [filter, 'peaking', 'highshelf'].map(type => {
            const node = context.createBiquadFilter()
            node.type = type
            return node
        })
        const chain = context.createGain()
        const gain = context.createGain()
        const level = context.createGain()
        level.gain.value = track.gain
        chain.connect(tone)
        tone.connect(mid)
        mid.connect(high)
        high.connect(gain)
        gain.connect(level)
        level.connect(master)
        const voice = {
            track, tone, mid, high, chain, gain, level, when: onGrid(when), offset: onGrid(Math.max(0, offset)),
            feeds: [], timers: [], chained: null, pending: false, halted: false,
            stopAt: Infinity, noJoinAfter: Infinity, busyUntil: 0, onMove: null,
        }
        voices.add(voice)
        return voice
    }

    function dropVoice(voice) {
        voices.delete(voice)
        voice.level.disconnect()
    }

    function endFeed(item, at) {
        item.end = Math.min(item.end, at)
        item.source.stop(Math.max(item.end, item.when))
    }

    function feed(voice, piece, when, second, blend, input = voice.tone) {
        const source = context.createBufferSource()
        const fader = context.createGain()
        const item = { source, fader, when, end: Infinity }
        source.buffer = piece.buffer
        source.connect(fader)
        fader.connect(input)
        if (blend) fader.gain.setValueCurveAtTime(fadeIn, when, blend)
        source.onended = () => {
            fader.disconnect()
            voice.feeds = voice.feeds.filter(other => other !== item)
            if (!voice.feeds.length && !voice.pending && !voice.halted) dropVoice(voice)
        }
        source.start(when, onGrid(Math.max(0, second - piece.start)))
        voice.feeds.push(item)
        if (voice.stopAt < Infinity) endFeed(item, voice.stopAt)
        return item
    }

    function chain(voice, piece, when, second, blend) {
        const item = feed(voice, piece, when, second, blend, voice.chain)
        voice.chained = item
        voice.pending = !piece.last
        if (piece.last) return
        const joinAt = onGrid(when + piece.until - second)
        const following = pieceAt(voice.track, piece.until)
        following.catch(() => {})
        const needed = () => {
            if (voice.halted || voice.chained !== item) return false
            if (joinAt < voice.stopAt && joinAt < voice.noJoinAfter) return true
            voice.pending = false
            return false
        }
        atTime(voice.timers, joinAt - JOIN_LEAD, () => following.then(next => {
            if (!needed()) return
            const at = Math.max(joinAt, onGrid(context.currentTime + 0.05))
            if (at + JOIN <= when + piece.end - second) {
                item.fader.gain.setValueCurveAtTime(fadeOut, at, JOIN)
                endFeed(item, at + JOIN)
                chain(voice, next, at, second + at - when, JOIN)
            } else {
                voice.when = onGrid(context.currentTime + 0.05)
                voice.offset = onGrid(piece.end)
                chain(voice, next, voice.when, voice.offset, JOIN)
                voice.onMove?.()
            }
            prune(voice.track, piece.until)
        }).catch(error => {
            if (!needed()) return
            atTime(voice.timers, when + piece.end - second, () => { if (needed()) fail(error, piece.end) })
        }))
    }

    function startVoice(track, when, offset, blend, curve = fadeIn) {
        const voice = makeVoice(track, 'lowshelf', when, offset)
        if (blend) {
            voice.gain.gain.setValueCurveAtTime(curve, voice.when, blend)
            voice.busyUntil = voice.when + blend + 0.01
        }
        const ready = coveringPiece(track, voice.offset)
        if (ready) {
            chain(voice, ready, voice.when, voice.offset, 0)
            return voice
        }
        voice.pending = true
        pieceAt(track, voice.offset).then(piece => {
            if (voice.halted) return
            voice.when = Math.max(voice.when, onGrid(context.currentTime + 0.05))
            chain(voice, piece, voice.when, voice.offset, 0)
            voice.onMove?.()
        }).catch(error => { if (!voice.halted) fail(error, voice.offset) })
        return voice
    }

    function switchToPiece(voice, piece, at) {
        const second = voice.offset + at - voice.when
        voice.timers.forEach(clearTimeout)
        voice.timers = []
        voice.chained = null
        voice.chain.gain.setValueCurveAtTime(fadeOut, at, JOIN)
        voice.feeds.forEach(item => endFeed(item, item.when < at ? at + JOIN : item.when))
        voice.pending = false
        return feed(voice, piece, at, second, JOIN).source
    }

    function stopVoice(voice, at) {
        voice.stopAt = Math.min(voice.stopAt, at)
        voice.feeds.forEach(item => endFeed(item, voice.stopAt))
    }

    function halt(voice) {
        voice.halted = true
        voice.timers.forEach(clearTimeout)
        dropVoice(voice)
        voice.feeds.forEach(item => {
            try { item.source.stop() } catch (_) { item.source.disconnect() }
        })
    }

    function cancelTimers(state) {
        state.timers.forEach(clearTimeout)
        state.timers = []
    }

    function haltAll() {
        [...voices].forEach(halt)
        if (!current) return
        cancelTimers(current)
        current.committed = false
    }

    function stop() {
        haltAll()
        session?.controller.abort()
        session?.planController?.abort()
        session = current = view = null
    }

    function fail(error, position) {
        const item = shownTrack()?.item
        const playing = audible
        stop()
        resting = item ? { item, position } : null
        onUpdate({ position, playing, loading: true })
        onError(error, item)
    }

    function peakOf(track, start, seconds) {
        const piece = coveringPiece(track, start)
        if (!piece || piece.end < start + seconds) return null
        const { buffer } = piece
        const first = Math.max(0, Math.floor((start - piece.start) * buffer.sampleRate))
        const last = Math.min(buffer.length, first + Math.ceil(seconds * buffer.sampleRate) + 1)
        let peak = 0
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
            const samples = buffer.getChannelData(channel)
            for (let i = first; i < last; i++) peak = Math.max(peak, Math.abs(samples[i]))
        }
        return peak * track.gain
    }

    function glide(track, gain) {
        if (track.gain === gain) return
        track.gain = gain
        voices.forEach(voice => {
            if (voice.track === track) voice.level.gain.setTargetAtTime(gain, context.currentTime, GLIDE)
        })
    }

    function advance(track, position) {
        queued = null
        view = position ? { track, position } : null
        onAdvance(track.item)
    }

    function scheduleMix(state, after) {
        const { mix, pieces, next, handoverAt } = state
        const resume = onGrid(handoverAt + mix.duration)
        const span = resume - handoverAt
        const sample = 1 / context.sampleRate
        const outgoing = state.voice
        const outgoingSource = switchToPiece(outgoing, pieces.from, handoverAt)
        stopVoice(outgoing, resume)
        const blend = makeVoice(next, mix.to.highpass_hz ? 'highpass' : 'lowshelf', handoverAt, mix.to.start)
        const blendSource = feed(blend, pieces.to, blend.when, blend.offset, 0).source
        stopVoice(blend, resume + JOIN)
        const follow = (param, values) => { if (values) param.setValueCurveAtTime(Float32Array.from(values), handoverAt, span) }
        for (const [voice, side, source] of [[outgoing, mix.from, outgoingSource], [blend, mix.to, blendSource]]) {
            voice.tone.frequency.value = mix.filters.bass_hz
            voice.mid.frequency.value = mix.filters.mid_hz
            voice.mid.Q.value = mix.filters.mid_q
            voice.high.frequency.value = mix.filters.high_hz
            if (!pieces.warped) follow(source.playbackRate, side.speed)
            follow(voice.gain.gain, side.volume)
            follow(voice.high.gain, side.high_db)
            follow(voice.mid.gain, side.mid_db)
            follow(voice.tone.gain, side.bass_db)
        }
        if (mix.to.highpass_hz) blend.tone.Q.value = HIGHPASS_Q
        follow(blend.tone.frequency, mix.to.highpass_hz)
        outgoing.gain.gain.setValueAtTime(0, resume + sample)
        blend.gain.gain.setValueCurveAtTime(fadeOut, resume + sample, JOIN)
        const entry = startVoice(next, resume, mix.to.continue_from, JOIN)
        const played = mix.to.continue_from - mix.to.start
        after(handoverAt + mix.middle, () => advance(next, now =>
            mix.to.start + played * Math.min(1, Math.max(0, (now - handoverAt) / span))))
        after(resume, () => begin(next, entry, queued))
    }

    function scheduleCrossfade(state, after, span) {
        const { next, voice, handoverAt } = state
        const offset = entryOf(next.item)
        const [fall, rise] = crossfadeCurves(
            peakOf(state.track, voice.offset + handoverAt - voice.when, span), peakOf(next, offset, span))
        voice.gain.gain.setValueCurveAtTime(fall, handoverAt, span)
        stopVoice(voice, handoverAt + span)
        const entry = startVoice(next, handoverAt, offset, span, rise)
        after(handoverAt + span / 2, () => {
            advance(next, null)
            begin(next, entry, null)
        })
    }

    function plan(state) {
        if (state !== current || !state.ready || state.committed) return
        const after = (time, action) => atTime(state.timers, time, () => { if (state === current) action() })
        cancelTimers(state)
        const { voice, mix, next, track } = state
        voice.noJoinAfter = Infinity
        const now = Math.max(context.currentTime, voice.busyUntil - 0.05)
        const at = second => onGrid(voice.when + second - voice.offset)
        const length = track.seconds
        let commit
        if (next && mix && state.pieces && at(mix.start) > now + 0.1) {
            state.handoverAt = at(mix.start)
            voice.noJoinAfter = state.handoverAt - 2 * JOIN
            commit = () => scheduleMix(state, after)
        } else if (!length) {
            state.handoverAt = Infinity
            return
        } else if (next) {
            const cue = track.item.cue?.fade_out_seconds
            const played = voice.offset + Math.max(0, now - voice.when)
            const end = Math.min(length, finite(cue) && played < cue - 1 ? cue : length - Math.min(2, length / 10))
            const span = Math.min(CROSSFADE, Math.max(0.1, end - played - 0.05))
            state.handoverAt = Math.max(now + 0.05, at(end - span))
            commit = () => scheduleCrossfade(state, after, span)
        } else {
            state.handoverAt = at(length)
            commit = () => after(state.handoverAt, finish)
        }
        after(state.handoverAt - COMMIT_LEAD, () => {
            state.committed = Boolean(next)
            try { commit() } catch (error) { fail(error, positionNow()) }
        })
    }

    function finish() {
        const { item } = current.track
        stop()
        resting = { item, position: 0 }
        audible = false
        context.suspend().catch(() => {})
        onUpdate({ position: 0, playing: false, loading: false })
        onEnded()
    }

    async function loadMix(state, next, mix) {
        const ending = mix.start + travelled(mix.from.speed, mix.step)
        const [from, to] = await Promise.all([
            pieceAround(state.track, mix.start, ending),
            pieceAround(next, mix.to.start, mix.to.continue_from),
            pieceAt(next, mix.to.continue_from),
        ])
        if ([mix.from.speed, mix.to.speed].every(speed => speed.every(value => value === 1))) return { from, to }
        try {
            return {
                from: await warpPiece(context, from, mix.start, mix.from.speed, mix.duration),
                to: await warpPiece(context, to, mix.to.start, mix.to.speed, mix.duration),
                warped: true,
            }
        } catch (error) {
            console.warn('The browser plays the Smart Fade mix at its own speed:', error)
            return { from, to }
        }
    }

    function transitionFor(from, to) {
        const key = JSON.stringify([from.song.id, to.song.id, from.cue?.fade_out_seconds, to.cue?.fade_in_seconds])
        if (session.plan?.key !== key) {
            session.planController?.abort()
            session.planController = new AbortController()
            const promise = requestTransition(from, to, session.planController.signal).catch(() => null)
            session.plan = { key, promise }
        }
        return session.plan.promise
    }

    function prepare(state, item) {
        const turn = state.turn = {}
        const live = () => state === current && state.turn === turn && !state.committed
        const track = state.upcoming?.item.song === item.song ? state.upcoming : makeTrack(item)
        track.item = item
        cancelTimers(state)
        Object.assign(state, { wanted: item, upcoming: track, next: null, mix: null, pieces: null, ready: false })
        const opening = pieceAt(track, entryOf(item))
        opening.then(() => {
            if (!live()) return
            state.next = track
            state.ready = true
            plan(state)
        }, error => {
            if (!live()) return
            console.warn('Smart Fade could not load the next song:', error)
            state.ready = true
            plan(state)
        })
        transitionFor(state.track.item, item).then(async mix => {
            if (!mix || !live()) return
            glide(state.track, mix.from.gain)
            track.gain = mix.to.gain
            const [pieces] = await Promise.all([loadMix(state, track, mix), opening])
            if (!live()) return
            Object.assign(state, { mix, pieces })
            plan(state)
        }).catch(error => { if (live()) console.warn('Smart Fade plays its default crossfade:', error) })
    }

    function begin(track, voice, next) {
        view = null
        const state = {
            track, voice, wanted: null, upcoming: null, next: null, mix: null, pieces: null, ready: true,
            committed: false, handoverAt: Infinity, timers: [], turn: null, target: null,
        }
        if (current) cancelTimers(current)
        current = state
        voice.onMove = track.onLength = () => plan(state)
        if (next) prepare(state, next)
        plan(state)
        tick()
    }

    function shownTrack() {
        return view?.track || current?.track || session?.track || null
    }

    function tick() {
        if (disposed || !session) return
        const playing = audible && context.state === 'running'
        if (!current) {
            onUpdate({ position: session.entry, duration: session.track.seconds || 0, playing, loading: true })
            return
        }
        const now = context.currentTime
        const { track, voice, target } = current
        const shown = view?.track || track
        const second = view ? view.position(now) : target ?? voice.offset + Math.max(0, now - voice.when)
        const position = shown.seconds ? Math.min(second, shown.seconds) : second
        const loading = !view && (target !== null || (!voice.feeds.length && voice.pending))
        onUpdate({ position, duration: shown.seconds || 0, playing, loading })
    }
    const ticker = setInterval(tick, 250)

    function setPlaying(playing) {
        audible = playing
        const changed = playing ? context.resume() : context.suspend()
        changed.then(tick, () => {})
    }

    async function start(item, next, offset, playing) {
        const known = [view?.track, current?.track, current?.upcoming].find(track => track?.item.song === item.song)
        stop()
        resting = null
        const track = known || makeTrack(item)
        const length = track.seconds
        const entry = Math.max(0, length ? Math.min(offset || 0, length - 0.5) : offset || 0)
        const turn = session = { controller: new AbortController(), track, entry, plan: null, planController: null }
        for (const key of [...track.pieces.keys()]) if (!track.ready.has(key)) track.pieces.delete(key)
        track.item = item
        track.onLength = null
        queued = next
        setPlaying(playing)
        tick()
        const clicked = performance.now()
        try {
            const planned = next && transitionFor(item, next)
            if (!coveringPiece(track, entry)) await pieceAround(track, entry, entry + FIRST_PIECE)
            if (session !== turn) return
            const left = Math.max(0, START_WAIT - (performance.now() - clicked))
            const mix = planned && await Promise.race([planned, wait(left)])
            if (session !== turn) return
            if (mix) track.gain = mix.from.gain
            begin(track, startVoice(track, context.currentTime + 0.05, entry, 0), queued)
        } catch (error) {
            if (session === turn) fail(error, entry)
        }
    }

    function sameItem(a, b) {
        return a?.song === b?.song && a?.cue?.fade_in_seconds === b?.cue?.fade_in_seconds &&
            a?.cue?.fade_out_seconds === b?.cue?.fade_out_seconds
    }

    function positionNow() {
        const { voice, track } = current
        return Math.min(voice.offset + Math.max(0, context.currentTime - voice.when), track.seconds || Infinity)
    }

    return {
        load(item, next, offset, playing = true) {
            if (disposed) return
            const shown = shownTrack() || resting
            if (shown?.item.song !== item.song) {
                start(item, next, offset, playing)
                return
            }
            const fadeOutAt = shown.item.cue?.fade_out_seconds
            queued = next
            shown.item = item
            if (view || !current) return
            const unchanged = sameItem(current.wanted, next) && fadeOutAt === item.cue?.fade_out_seconds
            if (unchanged) return
            if (current.committed) {
                start(item, next, positionNow(), audible)
            } else if (next) {
                prepare(current, next)
            } else {
                Object.assign(current, { turn: null, wanted: null, upcoming: null, next: null, mix: null, pieces: null, ready: true })
                plan(current)
            }
        },
        play() {
            if (!session && resting) start(resting.item, queued, resting.position, true)
            else setPlaying(true)
        },
        pause() { setPlaying(false) },
        seek(second) {
            if (view || !current) {
                const item = shownTrack()?.item || resting?.item
                if (item) start(item, queued, second, audible)
                return
            }
            const state = current
            const target = Math.max(0, state.track.seconds ? Math.min(second, state.track.seconds - 0.5) : second)
            state.target = target
            pieceAt(state.track, target).then(() => {
                if (state !== current || state.target !== target) return
                if (view) {
                    start(view.track.item, queued, target, audible)
                    return
                }
                state.target = null
                haltAll()
                state.voice = startVoice(state.track, context.currentTime + 0.05, target, 0)
                state.voice.onMove = () => plan(state)
                plan(state)
                tick()
            }).catch(error => { if (state === current && state.target === target) fail(error, target) })
            tick()
        },
        setVolume(volume) { master.gain.value = volume },
        dispose() {
            stop()
            disposed = true
            clearInterval(ticker)
            master.disconnect()
            players--
            if (!players) context.suspend().catch(() => {})
        },
    }
}
