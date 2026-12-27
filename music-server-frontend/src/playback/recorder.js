const TYPES = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
const PROBLEMS = {
    NotAllowedError: 'The browser refused the microphone. Allow it for this page, then try again.',
    NotFoundError: 'No microphone was found.',
    NotReadableError: 'The microphone is busy or blocked by the system.',
}

export function recordingNotice() {
    if (!window.isSecureContext) return 'Browsers record only over HTTPS. Upload a clip instead, or open the music server over HTTPS.'
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return 'This browser cannot record. Upload a clip instead.'
    return ''
}

function capture(stream, seconds, onSecond, stop) {
    return new Promise((resolve, reject) => {
        const wanted = TYPES.find(type => MediaRecorder.isTypeSupported(type))
        const recorder = new MediaRecorder(stream, wanted ? { mimeType: wanted } : undefined)
        const chunks = []
        let left = seconds
        let timer = null
        const finish = () => {
            clearInterval(timer)
            if (recorder.state !== 'inactive') recorder.stop()
        }
        recorder.ondataavailable = event => event.data?.size && chunks.push(event.data)
        recorder.onerror = event => {
            clearInterval(timer)
            reject(event.error || new Error('The recorder stopped with an error.'))
        }
        recorder.onstop = () => {
            const type = recorder.mimeType || wanted || 'audio/webm'
            const extension = ['mp4', 'ogg'].find(name => type.includes(name)) || 'webm'
            if (chunks.length) resolve(new File(chunks, `recording.${extension}`, { type }))
            else reject(new Error('The recorder produced no audio.'))
        }
        stop.addEventListener('abort', finish, { once: true })
        recorder.start()
        onSecond(left)
        timer = setInterval(() => {
            left -= 1
            onSecond(left)
            if (left <= 0) finish()
        }, 1000)
    })
}

export async function recordClip(seconds, onSecond, stop) {
    const session = navigator.audioSession
    const before = session?.type
    let stream = null
    try {
        if (session) session.type = 'play-and-record'
        stream = await navigator.mediaDevices.getUserMedia({
            audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
        })
        return stop.aborted ? null : await capture(stream, seconds, onSecond, stop)
    } catch (error) {
        throw new Error(PROBLEMS[error.name] || error.message)
    } finally {
        stream?.getTracks().forEach(track => track.stop())
        if (session) session.type = before
    }
}
