// One live call in the Simulator, modelled on valu-e-nable's call/CallController.ts + call/session.py:
//
//   microphone ─┬─ VAD (speech start / sustained / end, barge-in)
//               ├─ Speech-to-Text (browser, continuous)  → final transcript = next turn
//               └─ recorder (whole call)
//   turn: LLM (streamed, first token timed) → TTS (browser voice, first audio timed)
//
// Rules (same as valu-e-nable):
//   • After Start, if the user says nothing for 2 s the bot greets. If they talk first, the bot answers.
//   • Barge-in: while the bot is audible, once a 300 ms guard has passed and the user keeps talking
//     (sustained speech), the bot stops at once, its answer is dropped from the history and the turn
//     is saved as "interrupted". Only one interrupt per answer.
//   • A new final transcript replaces an answer that is still being generated.
//   • Every answer that was not a greeting is benchmarked with TurnTimer.
import { readRms, VoiceActivityDetector } from './vad'
import { estimateTokens, TurnTimer } from './turnTimer'

export const BARGE_IN_GUARD_MS = 300
export const GREETING_DELAY_MS = 2000
const VAD_OPTIONS = { silenceDuration: 700, calibrationDuration: 1000, speechConfirmationDuration: 150 }
const SpeechRecognition = typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition : null

export const isLiveSupported = () => Boolean(SpeechRecognition && navigator.mediaDevices?.getUserMedia && window.MediaRecorder)

export class CallController {
  /**
   * @param {object} o
   * @param {(history:Array, opts:{signal:AbortSignal}) => AsyncIterable<{text?:string,input_tokens?:number,output_tokens?:number}>} o.streamReply
   * @param {(text:string) => string} o.fallbackReply   used when streamReply fails (no persona endpoint)
   * @param {string} o.greeting                          the bot's opening line
   * @param {string} o.systemPrompt                      the campaign script
   * @param {string} o.lang                              e.g. "en-IN"
   * @param {{llm:string}} o.models                      label of the LLM used by streamReply
   * @param {{llm?:object}} o.pricing                    AI Settings pricing of that LLM
   * @param {(patch:object) => void} o.onState
   * @param {(lines:Array) => void} o.onLines
   * @param {(turns:Array) => void} o.onTurns
   * @param {(msg:string) => void} o.onError
   */
  constructor(o) {
    this.o = o
    this.running = false
    this.lines = []
    this.turns = []
    this.history = []
    this.queue = Promise.resolve()
    this.active = null // the answer in flight
    this.turnNo = 0
    this.lineSeq = 0
    // barge-in state (changes every 20 ms, so not React state)
    this.botAudible = false
    this.guardUntil = 0
    this.interruptionTriggered = false
    this.userSpoke = false
  }

  /* ------------------------------------------------------------ helpers */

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

  removeLine(id) {
    this.lines = this.lines.filter((l) => l.id !== id)
    this.o.onLines?.(this.lines)
  }

  dropFromHistory(entry) {
    if (entry) this.history = this.history.filter((h) => h !== entry)
  }

  /* ------------------------------------------------------------ barge-in */

  /** Stop the answer in flight (generation and/or speech). Returns true if there was one. */
  cancelActive() {
    const a = this.active
    if (!a || a.cancelled) return false
    a.cancelled = true
    a.timer.mark('interrupted')
    a.abort.abort()
    if (a.speaking || this.botAudible) window.speechSynthesis?.cancel()
    this.botAudible = false
    this.dropFromHistory(a.assistantEntry) // the user never heard the whole answer
    if (a.botLineId) this.updateLine(a.botLineId, { status: 'interrupted' })
    return true
  }

  bargeIn() {
    if (this.interruptionTriggered) return
    this.interruptionTriggered = true
    this.cancelActive()
    this.set({ speechStatus: 'Bot interrupted - listening...', phase: 'hearing' })
    // start a clean recognition segment so the bot's echo isn't mixed into what the user says
    this.restartRecognition()
  }

  /** Barge in if the bot is audible, the guard time is over and the user keeps talking. */
  maybeBargeIn() {
    if (this.interruptionTriggered || !this.botAudible) return
    if (performance.now() < this.guardUntil) return
    if (!this.vad?.isSustained()) return
    this.bargeIn()
  }

  /* ------------------------------------------------------------ speech-to-text */

  startRecognition() {
    if (!this.running || this.rec) return
    const r = new SpeechRecognition()
    r.lang = this.o.lang
    r.continuous = true
    r.interimResults = true
    r.maxAlternatives = 1
    r.onresult = (e) => this.onRecognition(e)
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        this.o.onError?.('Microphone or speech recognition was blocked. Allow the microphone for this site and try again.')
        this.stop()
      } else if (e.error === 'network') {
        this.o.onError?.('Speech recognition needs an internet connection (the browser sends audio to its speech service).')
      }
    }
    r.onend = () => {
      if (this.rec === r) this.rec = null
      if (this.running) setTimeout(() => this.startRecognition(), 50) // it stops by itself now and then
    }
    this.rec = r
    try {
      r.start()
    } catch {
      this.rec = null
      setTimeout(() => this.startRecognition(), 300)
    }
  }

  restartRecognition() {
    const r = this.rec
    this.rec = null
    try {
      r?.abort()
    } catch {
      /* already stopped */
    }
    this.startRecognition()
  }

  onRecognition(e) {
    // while the bot talks (and nobody barged in) what we hear is the bot itself
    if (this.botAudible && !this.interruptionTriggered) return
    let interim = ''
    const finals = []
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const res = e.results[i]
      if (res.isFinal) finals.push(res[0].transcript)
      else interim += res[0].transcript
    }
    if (interim.trim()) {
      this.userSpoke = true
      clearTimeout(this.greetTimer)
      this.set({ partial: interim, phase: 'hearing' })
    }
    const text = finals.join(' ').trim()
    if (text) this.onFinal(text)
  }

  onFinal(text) {
    const finalAt = performance.now()
    this.userSpoke = true
    clearTimeout(this.greetTimer)
    const v = this.vad
    // the real end of speech: start of the silence the VAD saw (not when it confirmed it)
    let speechEndAt = v?.isSpeaking ? (v.silenceStart ?? finalAt) : (v?.lastSpeechEndAt ?? finalAt)
    if (v?.lastSpeechStartAt != null && speechEndAt < v.lastSpeechStartAt) speechEndAt = finalAt
    speechEndAt = Math.min(speechEndAt, finalAt)
    let speechStartAt = v?.lastSpeechStartAt ?? null

    const a = this.active
    if (a && !a.cancelled && !a.isGreeting && !a.firstAudio) {
      // the user went on talking before the bot answered: one turn with the whole sentence
      a.merged = true
      this.cancelActive()
      this.dropFromHistory(a.userEntry)
      this.removeLine(a.userLineId)
      text = `${a.text} ${text}`
      speechStartAt = a.speechStartAt ?? speechStartAt
    } else if (a && !a.cancelled) {
      this.cancelActive() // a completed utterance replaces the answer in flight
    }

    this.set({ partial: '' })
    const userLineId = this.addLine('user', text)
    this.enqueue({ text, userLineId, speechStartAt, speechEndAt, finalAt })
  }

  /* ------------------------------------------------------------ text-to-speech */

  speak(text, a) {
    return new Promise((resolve) => {
      const synth = window.speechSynthesis
      if (!synth || a.cancelled) return resolve()
      const u = new SpeechSynthesisUtterance(text)
      u.lang = this.o.lang
      const voices = synth.getVoices()
      const voice = voices.find((v) => v.lang === this.o.lang) ?? voices.find((v) => v.lang?.startsWith(this.o.lang.slice(0, 2)))
      if (voice) u.voice = voice
      let done = false
      const finish = () => {
        if (done) return
        done = true
        clearTimeout(guard)
        a.timer.mark('tts_done')
        this.botAudible = false
        resolve()
      }
      const guard = setTimeout(finish, 5000 + text.length * 100) // some systems never fire onend
      u.onstart = () => {
        if (a.cancelled) return synth.cancel()
        a.firstAudio = true
        a.timer.mark('first_audio_sent')
        this.interruptionTriggered = false
        this.botAudible = true
        this.guardUntil = performance.now() + BARGE_IN_GUARD_MS
        this.set({ phase: 'speaking', speechStatus: 'Bot speaking' })
      }
      u.onend = finish
      u.onerror = finish
      a.timer.mark('tts_start')
      a.speaking = true
      synth.speak(u)
    })
  }

  /* ------------------------------------------------------------ one turn */

  enqueue(item) {
    this.queue = this.queue.then(() => this.answerTurn(item)).catch(() => {})
  }

  async answerTurn({ text, userLineId, speechStartAt, speechEndAt, finalAt, isGreeting = false }) {
    if (!this.running) return
    const timer = new TurnTimer({
      turnId: isGreeting ? 0 : this.turnNo + 1,
      models: this.o.models,
      speechStartAt,
      speechEndAt,
      sttFinalAt: finalAt,
      pricing: this.pricing,
      language: this.o.lang,
    })
    timer.skip = isGreeting // greetings are not benchmarked
    const a = { text, userLineId, speechStartAt, isGreeting, timer, cancelled: false, firstAudio: false, abort: new AbortController() }
    this.active = a
    let response = ''
    try {
      if (isGreeting) {
        this.history.push({ role: 'user', content: '[Call connected]' })
        response = this.o.greeting
      } else {
        a.userEntry = { role: 'user', content: text }
        this.history.push(a.userEntry)
        this.set({ phase: 'thinking', speechStatus: 'Bot is thinking' })
        response = await this.generate(a)
      }
      if (a.cancelled) return

      a.assistantEntry = { role: 'assistant', content: response }
      this.history.push(a.assistantEntry)
      a.botLineId = this.addLine('bot', response)
      timer.ttsChars = response.length
      await this.speak(response, a)
      if (a.cancelled) return

      // drop the bot's own echo still in the recognizer, then listen for the reply
      this.restartRecognition()
      this.set({ phase: 'listening', speechStatus: 'Listening...' })
    } catch (error) {
      if (!a.cancelled) {
        timer.error = error?.message || String(error)
        this.o.onError?.(`Unable to generate the voice response. ${timer.error}`)
        this.set({ phase: 'listening', speechStatus: 'Listening...' })
      }
    } finally {
      if (this.active === a) this.active = null
      if (!isGreeting && !a.merged) {
        const status = a.cancelled ? 'interrupted' : timer.error ? 'error' : 'ok'
        const row = timer.finish(status, { userText: text, assistantText: response })
        if (row) {
          this.turnNo = row.turn_no
          this.turns = [...this.turns, row]
          this.o.onTurns?.(this.turns)
        }
      }
    }
  }

  /** LLM step: stream the reply, timing the first token. Falls back to the script rules. */
  async generate(a) {
    const { timer } = a
    timer.mark('llm_start')
    const pieces = []
    try {
      for await (const chunk of this.o.streamReply(this.history, { signal: a.abort.signal })) {
        if (a.cancelled) return ''
        if (chunk.text) {
          timer.mark('llm_first_token') // only the first one counts
          timer.llmChunks += 1
          pieces.push(chunk.text)
        }
        if (chunk.input_tokens != null) timer.inputTokens = chunk.input_tokens
        if (chunk.output_tokens != null) timer.outputTokens = chunk.output_tokens
      }
    } catch (error) {
      if (a.cancelled) return ''
      // persona endpoint not there yet: answer from the script, still timed
      pieces.length = 0
      pieces.push(this.o.fallbackReply(a.text))
      timer.mark('llm_first_token')
      timer.llmChunks = 1
      timer.models = { ...timer.models, llm: 'local/script-rules' }
      timer.pricing = { ...timer.pricing, llm: { unit: 'free' } }
      console.info('[Simulator] persona endpoint unavailable, using script rules:', error?.message ?? error)
    }
    if (a.cancelled) return ''
    const response = pieces.join('').trim()
    if (!response) throw new Error('The LLM returned an empty response.')
    timer.mark('llm_done')
    const prompt = this.history.map((h) => h.content).join('\n')
    timer.inputTokens ??= estimateTokens(prompt)
    timer.outputTokens ??= estimateTokens(response)
    return response
  }

  /* ------------------------------------------------------------ start / stop */

  async start() {
    this.set({ connection: 'Connecting...', speechStatus: 'Starting...' })
    // echo-cancelled stream for listening (VAD); a raw one for the recording so the bot's voice
    // from the speakers is in it too. Falls back to one stream.
    this.listenStream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: false },
    })
    try {
      this.recordStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
    } catch {
      this.recordStream = this.listenStream
    }

    this.ctx = new AudioContext()
    await this.ctx.resume().catch(() => {})
    this.analyser = this.ctx.createAnalyser()
    this.analyser.fftSize = 1024
    this.ctx.createMediaStreamSource(this.listenStream).connect(this.analyser)
    const buf = new Float32Array(this.analyser.fftSize)

    this.vad = new VoiceActivityDetector({
      ...VAD_OPTIONS,
      onCalibrationComplete: () => this.set({ browserVad: 'silence', ...(!this.active ? { speechStatus: 'Listening...' } : {}) }),
      onSpeechStart: () => {
        this.userSpoke = true
        clearTimeout(this.greetTimer)
        this.set({ browserVad: 'speech', ...(!this.botAudible ? { speechStatus: 'Speech detected', phase: 'hearing' } : {}) })
        this.maybeBargeIn()
      },
      onSustainedSpeech: () => this.maybeBargeIn(),
      onSpeechEnd: () => this.set({ browserVad: 'silence', ...(!this.botAudible && !this.active ? { speechStatus: 'Silence detected' } : {}) }),
    })
    this.vadTimer = setInterval(() => {
      if (!this.analyser) return
      this.vad.process(readRms(this.analyser, buf))
      this.maybeBargeIn()
    }, 20)

    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported?.(m)) ?? ''
    this.chunks = []
    this.recorder = new MediaRecorder(this.recordStream, mime ? { mimeType: mime } : undefined)
    this.recorder.ondataavailable = (e) => e.data.size && this.chunks.push(e.data)
    this.recorder.start(1000)

    this.history = [{ role: 'system', content: this.o.systemPrompt ?? '' }]
    this.pricing = { llm: this.o.pricing?.llm ?? null, stt: { unit: 'free' }, tts: { unit: 'free' } }
    this.running = true
    this.t0 = performance.now()
    this.startedAt = new Date().toISOString()
    this.startRecognition()

    this.userSpoke = false
    clearTimeout(this.greetTimer)
    this.greetTimer = setTimeout(() => {
      if (this.running && !this.userSpoke && !this.active && !this.lines.length) {
        this.enqueue({ text: '', isGreeting: true })
      }
    }, GREETING_DELAY_MS)

    this.set({ connection: 'Connected', recording: true, phase: 'waiting', speechStatus: 'Calibrating microphone...', browserVad: 'calibrating', models: this.o.models })
  }

  /** Ends the call. Resolves with the recording ({ blob, durationSec, startedAt, endedAt }) or null. */
  async stop() {
    if (!this.running) return null
    this.running = false
    clearTimeout(this.greetTimer)
    clearInterval(this.vadTimer)
    this.cancelActive()
    window.speechSynthesis?.cancel()
    const r = this.rec
    this.rec = null
    try {
      r?.abort()
    } catch {
      /* already stopped */
    }
    await this.queue // let the last turn record its row

    const recorder = this.recorder
    const blob = await new Promise((resolve) => {
      if (!recorder || recorder.state === 'inactive') return resolve(null)
      recorder.onstop = () => resolve(new Blob(this.chunks, { type: recorder.mimeType || 'audio/webm' }))
      recorder.stop()
    })
    this.release()
    const endedAt = new Date().toISOString()
    this.set({ connection: 'Disconnected', recording: false, phase: 'idle', speechStatus: 'Stopped', partial: '', browserVad: '–' })
    return blob && { blob, startedAt: this.startedAt, endedAt, durationSec: Math.round((Date.parse(endedAt) - Date.parse(this.startedAt)) / 100) / 10 }
  }

  release() {
    for (const s of new Set([this.listenStream, this.recordStream])) s?.getTracks().forEach((t) => t.stop())
    this.listenStream = this.recordStream = null
    this.analyser = null
    this.ctx?.close().catch(() => {})
    this.ctx = null
    this.recorder = null
  }

  /** Page closing: release everything without saving. */
  dispose() {
    this.running = false
    clearTimeout(this.greetTimer)
    clearInterval(this.vadTimer)
    window.speechSynthesis?.cancel()
    try {
      this.rec?.abort()
    } catch {
      /* already stopped */
    }
    this.rec = null
    try {
      if (this.recorder?.state === 'recording') this.recorder.stop()
    } catch {
      /* already stopped */
    }
    this.release()
  }
}
