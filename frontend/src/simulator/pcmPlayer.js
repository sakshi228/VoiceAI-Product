// Plays the bot's streamed 16-bit mono PCM (Sarvam TTS) and mixes it with the microphone into one
// stream for recording the whole conversation. Port of valu-e-nable's audio/pcm-player.ts.

export class PCMPlayer {
  constructor(sampleRate) {
    this.sampleRate = sampleRate
    this.ctx = null
    this.nextPlayTime = 0
    this.pendingByte = null
    this.sources = new Set()
    this.held = false // after interrupt(), incoming audio is ignored until resume()
    this.recordDest = null
    this.recordMic = null
  }

  async start() {
    this.ctx ??= new AudioContext({ sampleRate: this.sampleRate })
    if (this.ctx.state === 'suspended') await this.ctx.resume()
    this.nextPlayTime = this.ctx.currentTime
  }

  /** One stream with the microphone and everything the player plays. */
  createRecordingStream(micStream) {
    this.recordDest = this.ctx.createMediaStreamDestination()
    if (micStream) {
      this.recordMic = this.ctx.createMediaStreamSource(micStream)
      this.recordMic.connect(this.recordDest)
    }
    return this.recordDest.stream
  }

  play(chunk) {
    if (!this.ctx || this.held) return
    let bytes = new Uint8Array(chunk)
    if (this.pendingByte !== null) {
      const joined = new Uint8Array(bytes.length + 1)
      joined[0] = this.pendingByte
      joined.set(bytes, 1)
      bytes = joined
      this.pendingByte = null
    }
    if (bytes.length % 2) {
      this.pendingByte = bytes[bytes.length - 1]
      bytes = bytes.subarray(0, bytes.length - 1)
    }
    const count = bytes.length / 2
    if (!count) return
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const buffer = this.ctx.createBuffer(1, count, this.sampleRate)
    const data = buffer.getChannelData(0)
    for (let i = 0; i < count; i++) data[i] = view.getInt16(i * 2, true) / 32768

    const src = this.ctx.createBufferSource()
    src.buffer = buffer
    src.connect(this.ctx.destination)
    if (this.recordDest) src.connect(this.recordDest)
    this.sources.add(src)
    src.onended = () => {
      this.sources.delete(src)
      src.disconnect()
    }
    const at = Math.max(this.nextPlayTime, this.ctx.currentTime)
    src.start(at)
    this.nextPlayTime = at + buffer.duration
  }

  /** true while reply audio is playing or scheduled */
  isOutputActive() {
    if (!this.ctx || this.held) return false
    return this.sources.size > 0 || this.nextPlayTime > this.ctx.currentTime + 0.02
  }

  resume() {
    this.held = false
    if (this.ctx) this.nextPlayTime = this.ctx.currentTime
  }

  /** stop everything playing now and ignore audio until resume() */
  interrupt() {
    this.held = true
    for (const s of this.sources) {
      try {
        s.stop()
        s.disconnect()
      } catch {
        /* already stopped */
      }
    }
    this.sources.clear()
    this.pendingByte = null
    if (this.ctx) this.nextPlayTime = this.ctx.currentTime
  }

  stop() {
    this.interrupt()
    this.recordMic?.disconnect()
    this.recordMic = null
    this.recordDest = null
    this.ctx?.close().catch(() => {})
    this.ctx = null
    this.held = false
  }
}
