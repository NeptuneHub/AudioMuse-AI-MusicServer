import { recordClip, recordingNotice } from './recorder'

let track
let ask

class Recorder {
    static isTypeSupported(type) { return type === 'audio/mp4' }
    constructor(stream, { mimeType }) {
        this.mimeType = mimeType
        this.state = 'inactive'
    }
    start() { this.state = 'recording' }
    stop() {
        this.state = 'inactive'
        this.ondataavailable({ data: new Blob(['sound']) })
        this.onstop()
    }
}

beforeEach(() => {
    jest.useFakeTimers()
    track = { stop: jest.fn() }
    ask = jest.fn(async () => ({ getTracks: () => [track] }))
    window.isSecureContext = true
    window.MediaRecorder = global.MediaRecorder = Recorder
    navigator.mediaDevices = { getUserMedia: ask }
    navigator.audioSession = { type: 'playback' }
})

afterEach(() => jest.useRealTimers())

const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

test('a recording counts down, stops by itself and frees the microphone', async () => {
    const seconds = []
    const recording = recordClip(3, second => seconds.push(second), new AbortController().signal)
    await settle()
    expect(navigator.audioSession.type).toBe('play-and-record')
    jest.advanceTimersByTime(3000)
    const clip = await recording
    expect(clip.name).toBe('recording.mp4')
    expect(seconds).toEqual([3, 2, 1, 0])
    expect(track.stop).toHaveBeenCalledTimes(1)
    expect(navigator.audioSession.type).toBe('playback')
})

test('stopping early keeps what was recorded, stopping before the microphone opens keeps nothing', async () => {
    const stop = new AbortController()
    const recording = recordClip(20, () => {}, stop.signal)
    await settle()
    stop.abort()
    expect((await recording).size).toBeGreaterThan(0)
    expect(await recordClip(20, () => {}, stop.signal)).toBeNull()
    expect(track.stop).toHaveBeenCalledTimes(2)
})

test('a refused microphone and a plain HTTP page are explained', async () => {
    ask.mockImplementation(async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }) })
    await expect(recordClip(20, () => {}, new AbortController().signal)).rejects.toThrow('refused the microphone')
    expect(recordingNotice()).toBe('')
    window.isSecureContext = false
    expect(recordingNotice()).toContain('HTTPS')
})
