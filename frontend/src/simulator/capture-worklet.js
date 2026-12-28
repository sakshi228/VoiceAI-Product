// Runs on the audio thread: turns the microphone into 20 ms frames of 16 kHz mono 16-bit PCM
// (what Sarvam STT expects) and posts each frame's ArrayBuffer to the page.
// Same maths as valu-e-nable's audio-worklet.ts + resampler.ts (linear interpolation).
const TARGET_RATE = 16000
const FRAME = 320 // 20 ms

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ratio = sampleRate / TARGET_RATE
    this.input = new Float32Array(4096)
    this.len = 0
    this.pos = 0
    this.frame = new Int16Array(FRAME)
    this.fpos = 0
  }

  process(inputs) {
    const samples = inputs[0]?.[0]
    if (!samples) return true
    const need = this.len + samples.length
    if (need > this.input.length) {
      const bigger = new Float32Array(Math.max(need, this.input.length * 2))
      bigger.set(this.input.subarray(0, this.len))
      this.input = bigger
    }
    this.input.set(samples, this.len)
    this.len = need
    while (this.pos + 1 < this.len) {
      const i = Math.floor(this.pos)
      const f = this.pos - i
      const s = Math.max(-1, Math.min(1, this.input[i] * (1 - f) + this.input[i + 1] * f))
      this.frame[this.fpos++] = s < 0 ? s * 32768 : s * 32767
      this.pos += this.ratio
      if (this.fpos === FRAME) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer])
        this.frame = new Int16Array(FRAME)
        this.fpos = 0
      }
    }
    const used = Math.floor(this.pos)
    const kept = Math.max(0, this.len - used)
    this.input.copyWithin(0, this.len - kept, this.len)
    this.len = kept
    this.pos -= used
    return true
  }
}

registerProcessor('capture-processor', CaptureProcessor)
