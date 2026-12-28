// A live Simulator call through the server pipeline (backend/voice_engine):
//   mic → 16 kHz PCM → WebSocket → Sarvam STT (Sarvam VAD on) → Gemini (streamed) → Sarvam TTS → back
// Port of valu-e-nable's call/CallController.ts. Two VADs work together:
//   • browser VAD (energy, ./vad.js) – instant barge-in: stops the bot's audio and tells the server
//   • Sarvam VAD (START_SPEECH / END_SPEECH from the STT) – end of speech for the turn and its timing
// The server times every turn (first token, TTS first audio, response delay…) and sends the row here.
import workletUrl from './capture-worklet.js?url'
import { PCMPlayer } from './pcmPlayer'
import { VoiceActivityDetector } from './vad'

export const TTS_SAMPLE_RATE = 24000
export const BARGE_IN_GUARD_MS = 300 // after the first chunk of a reply, ignore barge-in this long (echo)
export const GREETING_DELAY_MS = 2000
const VAD_OPTIONS = { silenceDuration: 700, calibrationDuration: 1000, speechConfirmationDuration: 150 }

const wsUrl = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/simulator/`

function rmsOf(frame) {
  const s = new Int16Array(frame)
  let sum = 0
  for (let i = 0; i < s.length; i++) {
    const v = s[i] / 32768
    sum += v * v
  }
  return s.length ? Math.sqrt(sum / s.length) : 0
}

export class SarvamCallController {
  constructor(o) {
    this.o = o
    this.o.models = { stt: 'sarvam', llm: 'gemini', tts: 'sarvam' }
    this.lines = []
    this.turns = []
    this.lineSeq = 0
    this.running = false
    this.interruptionTriggered = false
    this.guardUntil = 0
    this.armGuardOnNextChunk = false
    this.userSpoke = false
    this.pendingBot = null // { lineId, done }
    this.lastPhase = ''
  }

  set(patch) {
    this.o.onState?.(patch)
  }

  addLine(role, text, extra = {}) {
    const line = { id: ++this.lineSeq, role, text, at_ms: Math.round(performance.now() - this.t0), ...extra }
    this.lines = [...this.lines, line]
    this.o.onLines?.(this.lines)
    return line.id
  }

  updateLine(id, patch) {
    this.lines = this.lines.map((l) => (l.id === id ? { ...l, ...patch } : l))
    this.o.onLines?.(this.lines)
  }

  sendJson(data) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(data))
  }

  /* ------------------------------------------------------------ barge-in (browser VAD) */

  bargeIn() {
    if (this.interruptionTriggered) {
      this.player?.interrupt()
      return
    }
    this.interruptionTriggered = true
    this.armGuardOnNextChunk = false
    this.player?.interrupt()
    this.sendJson({ type: 'interrupt' })
    this.markBotInterrupted()
    this.set({ speechStatus: 'Bot interrupted - listening...', phase: 'hearing' })
  }

  maybeBargeIn() {
    if (this.interruptionTriggered) return
    if (!this.player?.isOutputActive()) return
    if (performance.now() < this.guardUntil) return
    if (!this.vad?.isSustained()) return
    this.bargeIn()
  }

  /** The user cut the bot off. Sarvam makes audio faster than it plays, so the server may already have
   *  finished this answer (tts_complete) while it is still playing here: mark it from what was heard. */
  markBotInterrupted() {
    const b = this.pendingBot
    if (!b || b.done) return
    b.done = true
    this.updateLine(b.lineId, { status: 'interrupted' })
    const row = this.turns.find((t) => t.turn_no === b.turnNo)
    if (b.generated && row && row.status === 'ok') {
      this.turns = this.turns.map((t) => (t === row ? { ...t, playback_interrupted: true } : t))
      this.o.onTurns?.(this.turns)
    }
  }

  /* ------------------------------------------------------------ server messages */

  onMessage(ev) {
    if (typeof ev.data !== 'string') {
      if (this.armGuardOnNextChunk) {
        this.armGuardOnNextChunk = false
        this.guardUntil = performance.now() + BARGE_IN_GUARD_MS
      }
      this.player?.play(ev.data)
      return
    }
    let m
    try {
      m = JSON.parse(ev.data)
    } catch {
      return
    }
    switch (m.type) {
      case 'status':
        this.set({ connection: m.message })
        break
      case 'ready':
        this.o.models = m.models
        this.set({ connection: 'Connected', models: m.models, sarvamVad: m.vad?.sarvam ? 'silence' : 'off' })
        this.readyResolve?.()
        break
      case 'speech_start':
        this.userSpoke = true
        clearTimeout(this.greetTimer)
        this.set({ sarvamVad: 'speech' })
        break
      case 'speech_end':
        this.set({ sarvamVad: 'silence' })
        break
      case 'final':
        this.userSpoke = true
        clearTimeout(this.greetTimer)
        this.addLine('user', m.text, m.language ? { language: m.language } : {})
        this.set({ partial: '', phase: 'thinking', speechStatus: 'Bot is thinking' })
        if (this.player?.isOutputActive()) {
          this.player.interrupt() // a final transcript cuts the playback
          this.interruptionTriggered = true
          this.markBotInterrupted()
        }
        break
      case 'llm_response':
        this.interruptionTriggered = false
        this.armGuardOnNextChunk = true
        this.guardUntil = Number.POSITIVE_INFINITY
        this.player?.resume()
        this.pendingBot = { lineId: this.addLine('bot', m.text), done: false }
        break
      case 'tts_complete':
        if (this.pendingBot) this.pendingBot.generated = true // still playing here
        break
      case 'interrupted':
        this.player?.interrupt()
        this.interruptionTriggered = true
        this.armGuardOnNextChunk = false
        this.markBotInterrupted()
        break
      case 'benchmark':
        if (this.pendingBot && this.pendingBot.turnNo == null && m.row.assistant_text === this.lines.find((l) => l.id === this.pendingBot.lineId)?.text) {
          this.pendingBot.turnNo = m.row.turn_no
        }
        this.turns = [...this.turns, m.row]
        this.o.onTurns?.(this.turns)
        break
      case 'pipeline_error':
      case 'error':
        this.o.onError?.(m.message || 'Pipeline error')
        this.readyReject?.(new Error(m.message || 'Pipeline error'))
        this.armGuardOnNextChunk = false
        break
      default:
        break
    }
  }

  /* ------------------------------------------------------------ start / stop */

  async start() {
    this.set({ connection: 'Connecting...', speechStatus: 'Starting...', sarvamVad: '–', browserVad: 'calibrating' })
    this.t0 = performance.now()

    // 1. socket + server pipeline (Sarvam STT/TTS connect on the server)
    this.ws = new WebSocket(wsUrl())
    this.ws.binaryType = 'arraybuffer'
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('The live-call server did not answer. Is Django running?')), 8000)
      this.ws.onopen = () => {
        clearTimeout(t)
        resolve()
      }
      this.ws.onerror = () => {
        clearTimeout(t)
        reject(new Error('Could not connect to the live-call server (/ws/simulator/). Is Django running with this version?'))
      }
    })
    this.ws.onmessage = (ev) => this.onMessage(ev)
    this.ws.onclose = () => {
      if (this.running) this.o.onError?.('The live call was disconnected by the server.')
      this.readyReject?.(new Error('The live-call server closed the connection.'))
    }
    const ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject
    })
    this.sendJson({ type: 'start', campaign: this.o.campaignId, campaign_name: this.o.campaignName, system_prompt: this.o.systemPrompt, greeting: this.o.greeting, language: this.o.lang })
    await Promise.race([ready, new Promise((_, rej) => setTimeout(() => rej(new Error('Sarvam did not connect in time.')), 20000))])
    this.readyResolve = this.readyReject = null

    // 2. bot audio player
    this.player = new PCMPlayer(TTS_SAMPLE_RATE)
    await this.player.start()

    // 3. microphone: 16 kHz PCM frames → browser VAD + server
    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    })
    this.ctx = new AudioContext()
    await this.ctx.resume().catch(() => {})
    await this.ctx.audioWorklet.addModule(workletUrl)
    const source = this.ctx.createMediaStreamSource(this.micStream)
    this.worklet = new AudioWorkletNode(this.ctx, 'capture-processor')
    const mute = this.ctx.createGain()
    mute.gain.value = 0
    source.connect(this.worklet)
    this.worklet.connect(mute)
    mute.connect(this.ctx.destination)
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 256
    source.connect(this.analyser)

    this.vad = new VoiceActivityDetector({
      ...VAD_OPTIONS,
      onCalibrationComplete: () => this.set({ speechStatus: 'Listening...', browserVad: 'silence' }),
      onSpeechStart: () => {
        this.userSpoke = true
        clearTimeout(this.greetTimer)
        this.set({ speechStatus: 'Speech detected', browserVad: 'speech', phase: 'hearing' })
        this.maybeBargeIn()
      },
      onSustainedSpeech: () => this.maybeBargeIn(),
      onSpeechEnd: () => this.set({ speechStatus: 'Silence detected', browserVad: 'silence' }),
    })
    this.worklet.port.onmessage = (e) => {
      this.vad.process(rmsOf(e.data))
      this.maybeBargeIn()
      if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(e.data)
      const phase = this.player?.isOutputActive() ? 'speaking' : null
      if (phase !== this.lastPhase) {
        this.lastPhase = phase
        if (phase) this.set({ phase: 'speaking', speechStatus: 'Bot speaking' })
        else {
          if (this.pendingBot?.generated) this.pendingBot.done = true // heard to the end
          if (this.running) this.set({ phase: 'listening', speechStatus: 'Listening...' })
        }
      }
    }

    // 4. record the whole call: microphone + bot audio
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? ''
    this.chunks = []
    this.recorder = new MediaRecorder(this.player.createRecordingStream(this.micStream), mime ? { mimeType: mime } : undefined)
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data)
    this.recorder.start(1000)

    this.running = true
    this.t0 = performance.now()
    this.startedAt = new Date().toISOString()
    this.userSpoke = false
    clearTimeout(this.greetTimer)
    this.greetTimer = setTimeout(() => {
      if (this.running && !this.userSpoke) this.sendJson({ type: 'greet' })
    }, GREETING_DELAY_MS)
    this.set({ recording: true, phase: 'waiting', speechStatus: 'Calibrating microphone...' })
  }

  async stop() {
    if (!this.running) {
      this.dispose()
      return null
    }
    this.running = false
    clearTimeout(this.greetTimer)
    // give the server a moment to send the benchmark of a turn that just finished
    await new Promise((r) => setTimeout(r, 300))
    const recorder = this.recorder
    const blob = await new Promise((resolve) => {
      if (!recorder || recorder.state === 'inactive') return resolve(null)
      recorder.onstop = () => resolve(new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' }))
      recorder.stop()
    })
    this.release()
    const endedAt = new Date().toISOString()
    this.set({ connection: 'Disconnected', recording: false, phase: 'idle', speechStatus: 'Stopped', partial: '', browserVad: '–', sarvamVad: '–' })
    return blob && { blob, startedAt: this.startedAt, endedAt, durationSec: Math.round((Date.parse(endedAt) - Date.parse(this.startedAt)) / 100) / 10 }
  }

  release() {
    this.worklet?.port && (this.worklet.port.onmessage = null)
    this.worklet?.disconnect()
    this.worklet = null
    this.micStream?.getTracks().forEach((t) => t.stop())
    this.micStream = null
    this.analyser = null
    this.ctx?.close().catch(() => {})
    this.ctx = null
    this.player?.stop()
    this.player = null
    if (this.ws) {
      this.ws.onclose = null
      try {
        this.ws.close()
      } catch {
        /* closed */
      }
    }
    this.ws = null
    this.recorder = null
  }

  dispose() {
    this.running = false
    clearTimeout(this.greetTimer)
    try {
      if (this.recorder?.state === 'recording') this.recorder.stop()
    } catch {
      /* stopped */
    }
    this.release()
  }
}
