// Push-to-talk recording for the chat box's mic button.
// Reuses the Simulator's capture worklet (mic -> 16 kHz mono PCM16 frames) and wraps the frames in a WAV,
// which the backend sends to Sarvam STT (POST /api/simulator/personas/<id>/transcribe/). No re-encoding,
// no ffmpeg: the clip is already in the format the STT wants.
import workletUrl from './capture-worklet.js?url'

const RATE = 16000
export const MAX_CLIP_SECONDS = 28 // Sarvam's REST speech-to-text takes clips under 30 s

export const micSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode)

function wav(frames) {
  const bytes = frames.reduce((n, f) => n + f.byteLength, 0)
  const out = new DataView(new ArrayBuffer(44 + bytes))
  const text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); out.setUint32(4, 36 + bytes, true); text(8, 'WAVE'); text(12, 'fmt ')
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, 1, true) // PCM, mono
  out.setUint32(24, RATE, true); out.setUint32(28, RATE * 2, true); out.setUint16(32, 2, true); out.setUint16(34, 16, true)
  text(36, 'data'); out.setUint32(40, bytes, true)
  let at = 44
  for (const f of frames) {
    new Uint8Array(out.buffer, at, f.byteLength).set(new Uint8Array(f))
    at += f.byteLength
  }
  return new Blob([out], { type: 'audio/wav' })
}

export class MicClip {
  /** @param {{onLevel?:(rms:number)=>void, onLimit?:()=>void}} o  onLimit fires when MAX_CLIP_SECONDS is reached (call stop()). */
  constructor(o = {}) {
    this.o = o
    this.frames = []
  }

  async start() {
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    try {
      this.ctx = new AudioContext()
      await this.ctx.resume().catch(() => {})
      await this.ctx.audioWorklet.addModule(workletUrl)
      const source = this.ctx.createMediaStreamSource(this.stream)
      this.node = new AudioWorkletNode(this.ctx, 'capture-processor')
      const mute = this.ctx.createGain() // the worklet must be connected to the graph to run, but must not play
      mute.gain.value = 0
      source.connect(this.node)
      this.node.connect(mute)
      mute.connect(this.ctx.destination)
      this.node.port.onmessage = (e) => {
        this.frames.push(e.data)
        if (this.o.onLevel) {
          const s = new Int16Array(e.data)
          let sum = 0
          for (let i = 0; i < s.length; i++) sum += (s[i] / 32768) ** 2
          this.o.onLevel(Math.sqrt(sum / s.length))
        }
      }
      this.limit = setTimeout(() => this.o.onLimit?.(), MAX_CLIP_SECONDS * 1000)
    } catch (e) {
      this.release()
      throw e
    }
  }

  /** Stops listening. Returns the WAV Blob, or null if nothing was captured. */
  stop() {
    const frames = this.frames
    this.release()
    this.frames = []
    return frames.length ? wav(frames) : null
  }

  release() {
    clearTimeout(this.limit)
    if (this.node?.port) this.node.port.onmessage = null
    this.node?.disconnect()
    this.stream?.getTracks().forEach((t) => t.stop())
    this.ctx?.close().catch(() => {})
    this.node = this.stream = this.ctx = null
  }
}
