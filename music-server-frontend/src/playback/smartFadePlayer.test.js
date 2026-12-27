import { requestPiece, requestTransition } from './smartFade'
import { createSmartFadePlayer, crossfadeCurves } from './smartFadePlayer'
import { travelled, warpPiece } from './warp'

jest.mock('./smartFade', () => ({ requestPiece: jest.fn(), requestTransition: jest.fn() }))

const RATE = 1000

function makeBuffer(channels, length) {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return { numberOfChannels: channels, length, sampleRate: RATE, duration: length / RATE, getChannelData: channel => data[channel] }
}

function fakeContext() {
    const param = () => ({ value: 1, setValueCurveAtTime: jest.fn(), setValueAtTime: jest.fn(), setTargetAtTime: jest.fn() })
    const node = extra => ({ connect: jest.fn(), disconnect: jest.fn(), ...extra })
    const context = {
        sampleRate: RATE, state: 'running', destination: node(), sources: [], clock: 0, since: Date.now(),
        get currentTime() { return context.clock + (context.state === 'running' ? (Date.now() - context.since) / 1000 : 0) },
        async resume() {
            if (context.state !== 'running') Object.assign(context, { state: 'running', since: Date.now() })
        },
        async suspend() {
            Object.assign(context, { clock: context.currentTime, state: 'suspended' })
        },
        createGain: () => node({ gain: param() }),
        createBiquadFilter: () => node({ gain: param(), frequency: param(), Q: param() }),
        createBuffer: makeBuffer,
        createBufferSource: () => {
            const source = node({ playbackRate: param(), start: jest.fn(), stop: jest.fn() })
            context.sources.push(source)
            return source
        },
        decodeAudioData: async seconds => makeBuffer(2, Math.round(seconds * RATE)),
    }
    return context
}

async function pass(seconds) {
    for (let i = 0; i < seconds * 10; i++) {
        jest.advanceTimersByTime(100)
        for (let turn = 0; turn < 12; turn++) await Promise.resolve()
    }
}

const song = (id, cue) => ({ song: { id, duration: 60 }, cue: cue || null })

describe('SmartFade player', () => {
    let player
    let events
    let context

    beforeEach(() => {
        jest.useFakeTimers()
        requestPiece.mockImplementation(async (id, start, seconds) => ({ length: 60, data: Math.min(seconds, 60 - start) }))
        requestTransition.mockResolvedValue(null)
        events = { updates: [], advanced: [], ended: 0, errors: [] }
        context = fakeContext()
        player = createSmartFadePlayer(context, {
            onUpdate: update => events.updates.push(update),
            onAdvance: entry => events.advanced.push(entry.song.id),
            onEnded: () => { events.ended++ },
            onError: (error, entry) => events.errors.push([error.message, entry?.song.id]),
        })
    })

    afterEach(() => {
        player.dispose()
        jest.useRealTimers()
    })

    const last = () => events.updates[events.updates.length - 1]

    test('starts at the beginning, crossfades at the cue and ends the queue once', async () => {
        const a = song('a', { fade_in_seconds: 5, fade_out_seconds: 50 })
        const b = song('b', { fade_in_seconds: 10, fade_out_seconds: 60 })
        player.load(a, b)
        await pass(2)
        expect(last().position).toBeLessThan(3)
        expect(last().playing).toBe(true)
        await pass(42)
        expect(events.advanced).toEqual([])
        await pass(5)
        expect(events.advanced).toEqual(['b'])
        player.load(b, null)
        expect(last().position).toBeGreaterThan(12)
        await pass(55)
        expect(events.ended).toBe(1)
        expect(events.errors).toEqual([])
        const started = context.sources.length
        player.load(b, a)
        await pass(2)
        expect(context.sources.length).toBe(started)
    })

    test('a queue edit changes the next song without touching the current one', async () => {
        const [a, b, c] = ['a', 'b', 'c'].map(id => song(id))
        player.load(a, b)
        await pass(20)
        const started = context.sources.length
        player.load(a, c)
        await pass(5)
        expect(context.sources.length).toBe(started)
        expect(last().position).toBeGreaterThan(24)
        await pass(33)
        expect(events.advanced).toEqual(['c'])
    })

    test('a planned mix uses its own times and gains', async () => {
        const side = { gain: 0.5, speed: [1, 1], volume: [1, 1], bass_db: [0, 0], mid_db: [0, 0], high_db: [0, 0] }
        requestTransition.mockResolvedValue({
            type: 'eq_blend', start: 30, duration: 10, middle: 5, step: 10, from: side,
            to: { ...side, start: 20, continue_from: 30 }, filters: { bass_hz: 200, mid_hz: 300, mid_q: 1, high_hz: 400 },
        })
        const a = song('a', { fade_in_seconds: 0, fade_out_seconds: 40 })
        const b = song('b', { fade_in_seconds: 20, fade_out_seconds: 60 })
        player.load(a, b)
        await pass(34)
        expect(events.advanced).toEqual([])
        await pass(2)
        expect(events.advanced).toEqual(['b'])
        player.load(b, null)
        await pass(6)
        expect(last().position).toBeGreaterThan(30)
        expect(last().position).toBeLessThan(33)
        expect(events.errors).toEqual([])
    })

    test('pause holds the position and a song past its cue plays to the end', async () => {
        const a = song('a', { fade_in_seconds: 0, fade_out_seconds: 30 })
        player.load(a, song('b'))
        await pass(3)
        player.pause()
        await pass(30)
        const held = last().position
        expect(held).toBeLessThan(4)
        expect(last().playing).toBe(false)
        player.play()
        player.seek(40)
        await pass(5)
        expect(last().position).toBeGreaterThan(43)
        expect(events.advanced).toEqual([])
        await pass(15)
        expect(events.advanced).toEqual(['b'])
    })

    test('a song that cannot load is reported, and an unplayable next song waits its turn', async () => {
        const load = requestPiece.getMockImplementation()
        requestPiece.mockImplementation(async (id, ...rest) => {
            if (id === 'bad') throw new Error('No audio')
            return load(id, ...rest)
        })
        player.load(song('a'), song('bad'))
        await pass(62)
        expect(events.ended).toBe(1)
        expect(events.errors).toEqual([])
        player.load(song('bad'), null)
        await pass(3)
        expect(events.errors).toEqual([['No audio', 'bad']])
    })
})

test('the default crossfade never adds up past full scale', () => {
    const [fall, rise] = crossfadeCurves(0.9, 0.95)
    fall.forEach((value, k) => expect(value * 0.9 + rise[k] * 0.95).toBeLessThanOrEqual(1.000001))
    expect(fall[0]).toBeCloseTo(1)
    expect(rise[63]).toBeCloseTo(1)
})

test('a beat mix is resampled along its speed', async () => {
    const OriginalChannel = global.MessageChannel
    global.MessageChannel = class {
        constructor() {
            this.port1 = { close() {} }
            this.port2 = { postMessage: () => setTimeout(() => this.port1.onmessage(), 0) }
        }
    }
    try {
        const buffer = makeBuffer(1, 12 * RATE)
        const wave = second => Math.sin(2 * Math.PI * 40 * second)
        buffer.getChannelData(0).forEach((_, n, samples) => { samples[n] = wave(n / RATE) })
        const speed = [1, 1.05, 1.1]
        const warped = await warpPiece({ sampleRate: RATE, createBuffer: makeBuffer }, { start: 2, buffer }, 4, speed, 4)
        const samples = warped.buffer.getChannelData(0)
        for (let n = 0; n < 4 * RATE; n += 37) {
            const time = n / RATE
            expect(samples[n]).toBeCloseTo(wave(2 + time + 0.0125 * time * time), 2)
        }
        expect(travelled(speed, 2)).toBeCloseTo(4.2)
    } finally {
        global.MessageChannel = OriginalChannel
    }
})
