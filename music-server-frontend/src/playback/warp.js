const ZEROS = 16
const TAPS = 2 * ZEROS
const PHASES = 512
const BETA = 8.6
const CUTOFF = 0.97
const SLICE = 32768
const EXTRA = 0.1

export function travelled(speed, step) {
    let seconds = 0
    for (let k = 1; k < speed.length; k++) seconds += (speed[k - 1] + speed[k]) / 2 * step
    return seconds
}

function besselI0(x) {
    let sum = 1
    let term = 1
    for (let k = 1; k < 40 && term > 1e-12 * sum; k++) {
        term *= (x / (2 * k)) ** 2
        sum += term
    }
    return sum
}

function sincTable(cutoff) {
    const table = new Float32Array((PHASES + 1) * TAPS)
    const norm = besselI0(BETA)
    for (let phase = 0; phase <= PHASES; phase++) {
        let total = 0
        for (let j = 0; j < TAPS; j++) {
            const x = j - ZEROS + 1 - phase / PHASES
            const ratio = x / ZEROS
            const taper = Math.abs(ratio) >= 1 ? 0 : besselI0(BETA * Math.sqrt(1 - ratio * ratio)) / norm
            const value = (Math.abs(x) < 1e-9 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x)) * taper
            table[phase * TAPS + j] = value
            total += value
        }
        for (let j = 0; j < TAPS; j++) table[phase * TAPS + j] /= total
    }
    return table
}

function readTimes(second, speed, span, count, rate) {
    const step = span / (speed.length - 1)
    const reached = new Float64Array(speed.length)
    for (let k = 1; k < speed.length; k++) reached[k] = reached[k - 1] + (speed[k - 1] + speed[k]) / 2 * step
    const reads = new Float64Array(count)
    for (let n = 0; n < count; n++) {
        const time = n / rate
        const k = Math.min(speed.length - 1, Math.floor(time / step))
        const inside = time - k * step
        const slope = k < speed.length - 1 ? (speed[k + 1] - speed[k]) / step : 0
        reads[n] = second + reached[k] + speed[k] * inside + slope * inside * inside / 2
    }
    return reads
}

function nextTurn() {
    return new Promise(resolve => {
        const channel = new MessageChannel()
        channel.port1.onmessage = () => {
            channel.port1.close()
            resolve()
        }
        channel.port2.postMessage(0)
    })
}

export async function warpPiece(context, piece, second, speed, span) {
    const rate = context.sampleRate
    const source = piece.buffer
    const count = Math.round((span + EXTRA) * rate)
    const reads = readTimes(second - piece.start, speed, span, count, rate)
    const table = sincTable(CUTOFF * Math.min(1, 1 / Math.max(...speed)))
    const buffer = context.createBuffer(source.numberOfChannels, count, rate)
    for (let channel = 0; channel < source.numberOfChannels; channel++) {
        const input = source.getChannelData(channel)
        const output = buffer.getChannelData(channel)
        for (let from = 0; from < count; from += SLICE) {
            const until = Math.min(count, from + SLICE)
            for (let n = from; n < until; n++) {
                const at = reads[n] * source.sampleRate
                const base = Math.floor(at)
                const row = Math.round((at - base) * PHASES) * TAPS
                const first = base - ZEROS + 1
                let sum = 0
                if (first >= 0 && first + TAPS <= input.length) {
                    for (let j = 0; j < TAPS; j++) sum += input[first + j] * table[row + j]
                } else {
                    for (let j = 0; j < TAPS; j++) {
                        const k = first + j
                        if (k >= 0 && k < input.length) sum += input[k] * table[row + j]
                    }
                }
                output[n] = sum
            }
            await nextTurn()
        }
    }
    const end = second + count / rate
    return { key: 'warped', start: second, buffer, end, last: true, until: end }
}
