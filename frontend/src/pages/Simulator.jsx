// Simulator: /simulator/:id — opened in a new tab from Campaign Preview.
// A live voice call with the campaign's bot, run like valu-e-nable's live call. Two engines:
//   • Sarvam (server, default): mic → Django /ws/simulator/ → Sarvam STT (Sarvam VAD on) → Gemini →
//     Sarvam TTS → back (src/simulator/SarvamCallController.js, backend/voice_engine/)
//   • Browser (offline): browser speech recognition + voice (src/simulator/CallController.js)
// Both: the browser VAD handles barge-in, the bot greets after 2 s of silence, and every turn is
// benchmarked (STT time, LLM first token, LLM total, TTS first audio, response delay, tokens, cost).
// On Stop, the recording, transcript and benchmark are saved for this campaign.
import { Fragment, useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { api } from '../api/client'
import { getPersona, saveSimulation } from '../api/simulator'
import AudioPlayer from '../components/AudioPlayer'
import { greetingFrom } from '../lib/persona'
import { CallController, GREETING_DELAY_MS, isLiveSupported } from '../simulator/CallController'
import { SarvamCallController } from '../simulator/SarvamCallController'
import { benchmarkSummary } from '../simulator/turnTimer'

const BARS = 40
const IDLE_BARS = Array.from({ length: BARS }, (_, i) => 0.35 + 0.55 * Math.abs(Math.sin(i * 0.55)) * (0.6 + 0.4 * Math.cos(i * 0.21)))
const LANGS = [
  { value: 'en-IN', label: 'English (India)' },
  { value: 'hi-IN', label: 'Hindi' },
  { value: 'en-US', label: 'English (US)' },
]
const ENGINES = [
  { value: 'sarvam', label: 'Sarvam (server)' },
  { value: 'browser', label: 'Browser (offline)' },
]
const sarvamSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode && window.MediaRecorder && window.WebSocket)
const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`
const show = (v, d = 0) => (v == null ? '–' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: d }))
const usd = (v) => (v == null ? '–' : v === 0 ? '$0' : `$${v < 0.01 ? Number(v).toFixed(5) : Number(v).toFixed(4)}`)

/** The campaign's persona: the script saved for it (database), else the script the campaign API returns. */
async function loadPersona(id) {
  const saved = await getPersona(id).catch(() => null)
  if (saved?.content?.trim()) return saved
  const s = await api.getScript(id).catch(() => null)
  return s?.content?.trim() ? { content: s.content, file_name: s.file?.split('/').pop() ?? 'script', stored_in: 'campaign' } : null
}

/** Used only when the persona endpoint isn't available. Picks an answer from the script's objection list. */
function localReply(text, script) {
  const m = text.toLowerCase()
  const fromScript = (re) => script?.match(re)?.[1]?.trim()
  if (/^\s*(hi|hello|hey|namaste)\b/.test(m)) return greetingFrom(script)
  if (/price|cost|premium|much|kitna|fees?/.test(m)) return fromScript(/cost\?"\s*→\s*(.+)$/im) ?? 'Plans start at 499 rupees a month, with no joining fee.'
  if (/not interested|no thanks|nahi/.test(m)) return fromScript(/not interested\.?"\s*→\s*(.+)$/im) ?? 'No problem. May I ask what would make it useful for you?'
  if (/scam|fraud|fake/.test(m)) return fromScript(/scam\?"\s*→\s*(.+)$/im) ?? 'We never ask for OTPs, card numbers or passwords.'
  if (/stop calling|don't call|do not call/.test(m)) return "I'm sorry for the trouble. I've marked you as do not call. Goodbye!"
  if (/busy|later|call back/.test(m)) return 'Of course. When would be a better time to call you?'
  if (/\b(yes|sure|okay|ok|haan|go ahead)\b/.test(m)) return 'Great! Are you currently using a similar product?'
  return 'Thanks for sharing that. Would you like the details on WhatsApp or by email?'
}

/* ------------------------------------------------------------------ small UI pieces (green theme) */

function Pill({ on, tone = 'green', children }) {
  const dot = on ? (tone === 'red' ? 'bg-red-400' : tone === 'amber' ? 'bg-amber-300' : 'bg-emerald-400') : 'bg-slate-500'
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] ${on ? 'border-emerald-700/60 bg-emerald-950/60 text-emerald-200' : 'border-[#1f2d27] bg-[#0f1714] text-slate-400'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${dot} ${on ? 'animate-pulse' : ''}`} aria-hidden="true" />
      {children}
    </span>
  )
}

function Panel({ title, right, className = '', children }) {
  return (
    <section className={`rounded-xl border border-[#1c2a24] bg-[#0c1411] p-4 ${className}`}>
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">{title}</h2>
        {right}
      </div>
      {children}
    </section>
  )
}

const btn = 'rounded-lg px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed'

function Stat({ label, value, unit = 'ms', text, sub }) {
  return (
    <div className="rounded-lg border border-[#1c2a24] bg-[#0f1915] px-3 py-2">
      <div className="text-[11px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className="mt-0.5 text-lg font-semibold tabular-nums text-emerald-300">
        {text ?? show(value)}
        {text == null && value != null && unit && <span className="ml-1 text-xs font-normal text-slate-500">{unit}</span>}
      </div>
      {sub && <div className="truncate text-[11px] text-slate-500" title={sub}>{sub}</div>}
    </div>
  )
}

const STATUS_STYLE = {
  ok: 'bg-emerald-950 text-emerald-300 ring-emerald-800',
  interrupted: 'bg-amber-950/60 text-amber-300 ring-amber-800',
  error: 'bg-red-950/60 text-red-300 ring-red-800',
  no_audio: 'bg-red-950/60 text-red-300 ring-red-800',
}
const STATUS_HINTS = {
  ok: 'The bot answered with audio',
  interrupted: 'The user spoke over the bot (or a newer question arrived), so this answer was dropped',
  error: 'A step failed (STT, LLM or TTS)',
  no_audio: 'The LLM answered but no audio was produced',
}

/** The per-turn columns, grouped like valu-e-nable's benchmark table. */
const COLUMNS = [
  { group: '', label: 'Turn', unit: '#', hint: 'Turn number in this call', cell: (t) => t.turn_no },
  {
    group: '', label: 'Status', unit: '', hint: 'How the turn ended',
    cell: (t) => (
      <span className="whitespace-nowrap">
        <span title={STATUS_HINTS[t.status]} className={`rounded px-1.5 py-0.5 text-[10px] ring-1 ring-inset ${STATUS_STYLE[t.status] ?? ''}`}>{t.status}</span>
        {t.playback_interrupted && <span title="The answer was fully generated, but the user talked over it while it was playing" className="ml-1 text-[10px] text-amber-300">cut off</span>}
      </span>
    ),
  },
  { group: '', label: 'You said', unit: '', hint: 'Final transcript of the turn', cell: (t) => <span className="block max-w-[14rem] truncate" title={t.user_text}>{t.user_text}</span> },
  { group: 'STT', label: 'Time', unit: 'ms', hint: 'From the user finishing speaking to the final transcript', cell: (t) => show(t.stt_ms) },
  { group: 'STT', label: 'Audio', unit: 'sec', hint: 'Seconds of speech the STT listened to', cell: (t) => show(t.stt_audio_sec, 2) },
  { group: 'LLM', label: 'First token', unit: 'ms', hint: 'From sending the prompt to the first token of the answer', cell: (t) => show(t.llm_ttft_ms) },
  { group: 'LLM', label: 'Generate output', unit: 'ms', hint: 'From sending the prompt until the whole answer was generated', cell: (t) => show(t.llm_total_ms) },
  { group: 'LLM', label: 'Speed', unit: 'tok/s', hint: 'Output tokens per second after the first token', cell: (t) => show(t.llm_tokens_per_sec, 1) },
  { group: 'LLM', label: 'Tokens', unit: 'in / out', hint: 'Prompt tokens / answer tokens (estimated at ~4 characters per token when the model does not report them)', cell: (t) => `${show(t.input_tokens)} / ${show(t.output_tokens)}` },
  { group: 'TTS', label: 'First audio', unit: 'ms', hint: 'From sending the text to the first audio of the reply', cell: (t) => show(t.tts_first_audio_ms) },
  { group: 'TTS', label: 'Total', unit: 'ms', hint: 'Until all of the reply audio was played', cell: (t) => show(t.tts_total_ms) },
  {
    group: 'Overall', label: 'Response delay', unit: 'ms', hint: 'What the user waits: end of speech to the first audio of the reply',
    cell: (t, max) => (
      <span className="whitespace-nowrap">
        <span className="mr-2 inline-block h-1.5 rounded bg-gradient-to-r from-emerald-700 to-emerald-300 align-middle" style={{ width: `${Math.round(((t.response_delay_ms || 0) / max) * 60)}px` }} />
        <b className="text-emerald-300">{show(t.response_delay_ms)}</b>
      </span>
    ),
  },
  { group: 'Overall', label: 'Cost', unit: 'USD', hint: 'STT + LLM + TTS cost of this turn (browser speech is free)', cell: (t) => usd(t.total_cost_usd) },
]
const GROUPS = COLUMNS.reduce((g, c) => {
  const last = g[g.length - 1]
  if (last && last.name === c.group) last.span += 1
  else g.push({ name: c.group, span: 1 })
  return g
}, [])
const GROUP_COLORS = { STT: 'text-sky-300', LLM: 'text-emerald-300', TTS: 'text-amber-300', Overall: 'text-fuchsia-300' }

function BenchmarkPanel({ turns }) {
  const s = benchmarkSummary(turns)
  const max = Math.max(1, ...turns.map((t) => t.response_delay_ms || 0))
  const p = (x) => `p95 ${show(x?.p95)} ms`
  return (
    <Panel title="AI benchmark (this call)" right={<span className="text-[11px] text-slate-500">{s.turns} turn{s.turns === 1 ? '' : 's'} · {s.ok} ok · {s.interrupted} interrupted · {s.errors} errors</span>}>
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
        <Stat label="Response delay (wait)" value={s.response_delay_ms.p50} sub={p(s.response_delay_ms)} />
        <Stat label="STT time" value={s.stt_ms.p50} sub={p(s.stt_ms)} />
        <Stat label="LLM first token" value={s.llm_ttft_ms.p50} sub={p(s.llm_ttft_ms)} />
        <Stat label="LLM generate output" value={s.llm_total_ms.p50} sub={p(s.llm_total_ms)} />
        <Stat label="TTS first audio" value={s.tts_first_audio_ms.p50} sub={p(s.tts_first_audio_ms)} />
        <Stat label="LLM tokens used" text={`${show(s.input_tokens)} / ${show(s.output_tokens)}`} sub="in / out, whole call" />
        <Stat label="Total cost" text={usd(s.cost_usd.total)} sub={`${usd(s.cost_usd.per_turn)} per turn`} />
        <Stat label="Turns" text={show(s.turns)} sub={`${s.ok} ok · ${s.interrupted} interrupted`} />
      </div>
      <p className="mt-2 text-[11px] text-slate-500">Typical (p50) values; timings count finished turns only. Greetings aren’t benchmarked.</p>
      {turns.length > 0 && (
        <div className="mt-3 overflow-auto rounded-lg border border-[#1c2a24]">
          <table className="w-full text-xs">
            <thead className="bg-[#0f1915] text-slate-400">
              <tr>
                {GROUPS.map((g, i) => (
                  <th key={i} colSpan={g.span} scope="colgroup" className={`border-b border-[#1c2a24] px-3 pt-2 text-center text-[10px] font-semibold uppercase tracking-wider ${GROUP_COLORS[g.name] ?? ''}`}>{g.name}</th>
                ))}
              </tr>
              <tr>
                {COLUMNS.map((c) => (
                  <th key={`${c.group}-${c.label}`} scope="col" title={c.hint} className="cursor-help whitespace-nowrap px-3 py-1.5 text-left font-medium">
                    {c.label}{c.unit && <span className="ml-1 text-[10px] font-normal text-slate-600">{c.unit}</span>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {turns.map((t) => (
                <tr key={t.turn_no} className="border-t border-[#16221d] tabular-nums">
                  {COLUMNS.map((c) => <td key={`${c.group}-${c.label}`} className="whitespace-nowrap px-3 py-1.5">{c.cell(t, max)}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  )
}

/* ------------------------------------------------------------------ page */

export default function Simulator() {
  const { id } = useParams()
  const [campaign, setCampaign] = useState(null)
  const [persona, setPersona] = useState(null) // { content, file_name, stored_in } — the campaign's uploaded script
  const script = persona?.content ?? ''
  const [aiConfig, setAiConfig] = useState(null)
  const [lang, setLang] = useState('en-IN')
  const [engine, setEngine] = useState(() => {
    try {
      return localStorage.getItem('simulator-engine') || 'sarvam'
    } catch {
      return 'sarvam'
    }
  })

  const [call, setCall] = useState({ connection: 'Disconnected', recording: false, phase: 'idle', speechStatus: 'Waiting for speech', partial: '', browserVad: '–', sarvamVad: '–' })
  const [lines, setLines] = useState([])
  const [turns, setTurns] = useState([])
  const [error, setError] = useState('')
  const [elapsed, setElapsed] = useState(0)
  const [audio, setAudio] = useState(null) // { url, name }
  const [save, setSave] = useState({ state: 'idle', row: null, error: '' }) // idle | saving | saved | error

  const ctrl = useRef(null)
  const bars = useRef([])
  const raf = useRef(0)
  const t0 = useRef(0)
  const scrollBox = useRef(null)
  const fileInput = useRef(null)
  const live = call.recording

  useEffect(() => {
    api.getCampaign(id).then(setCampaign).catch(() => setCampaign({ id, name: `Campaign #${id}` }))
    loadPersona(id).then(setPersona)
    api.getAIConfig().then(setAiConfig).catch(() => setAiConfig(null))
  }, [id])

  useEffect(() => {
    document.title = `Simulator · ${campaign?.name ?? 'Voice AI'}`
  }, [campaign])

  useEffect(() => {
    scrollBox.current?.scrollTo({ top: scrollBox.current.scrollHeight, behavior: 'smooth' })
  }, [lines, call.partial])

  useEffect(() => {
    if (!live) return
    const t = setInterval(() => setElapsed((performance.now() - t0.current) / 1000), 250)
    return () => clearInterval(t)
  }, [live])

  // release the microphone if the tab closes mid-call
  useEffect(() => () => ctrl.current?.dispose(), [])

  /* ---------------- waveform */
  function drawIdle() {
    bars.current.forEach((b, i) => b && (b.style.height = `${IDLE_BARS[i] * 100}%`))
  }
  function drawLoop() {
    const a = ctrl.current?.analyser
    if (!a) return drawIdle()
    const data = new Uint8Array(a.frequencyBinCount)
    a.getByteFrequencyData(data)
    const step = Math.floor(data.length / 2 / BARS) || 1
    bars.current.forEach((b, i) => {
      if (b) b.style.height = `${Math.max(12, Math.min(100, (data[i * step] / 255) * 130))}%`
    })
    raf.current = requestAnimationFrame(drawLoop)
  }
  useEffect(drawIdle, [])

  /* ---------------- start / stop */
  async function start() {
    setError('')
    if (engine === 'browser' && !isLiveSupported()) {
      setError('This browser has no built-in speech recognition. Open the simulator in Chrome or Edge, or use the Sarvam engine.')
      return
    }
    if (engine === 'sarvam' && !sarvamSupported()) {
      setError('This browser cannot stream microphone audio. Use a recent Chrome, Edge or Firefox.')
      return
    }
    if (audio?.url?.startsWith('blob:')) URL.revokeObjectURL(audio.url)
    setAudio(null)
    setSave({ state: 'idle', row: null, error: '' })
    setLines([])
    setTurns([])
    setElapsed(0)

    // the uploaded script IS the bot's persona: make sure it's loaded before the call starts
    // (re-read every time: the script may have been replaced in the preview tab since this page opened)
    const fresh = await loadPersona(id)
    setPersona(fresh)
    const callScript = fresh?.content ?? ''
    if (!callScript.trim()) {
      setError('This campaign has no readable script. Upload its script on the campaign preview page: the bot uses it as its persona.')
      return
    }

    const active = aiConfig?.active?.llm
    const Engine = engine === 'sarvam' ? SarvamCallController : CallController
    const c = new Engine({
      campaignId: id,
      campaignName: campaign?.name ?? '',
      lang,
      greeting: greetingFrom(callScript, campaign?.name),
      systemPrompt: callScript,
      models: { stt: `browser/web-speech (${lang})`, llm: active?.id ?? 'persona/test-persona', tts: 'browser/speech-synthesis' },
      pricing: { llm: active?.pricing ?? null },
      streamReply: (history, opts) => api.streamPersona(id, history, opts),
      fallbackReply: (text) => localReply(text, callScript),
      onState: (patch) => setCall((s) => ({ ...s, ...patch })),
      onLines: setLines,
      onTurns: setTurns,
      onError: setError,
    })
    ctrl.current = c
    try {
      await c.start()
    } catch (e) {
      c.dispose()
      ctrl.current = null
      setCall((s) => ({ ...s, connection: 'Connection failed', recording: false, phase: 'idle', speechStatus: 'Stopped', browserVad: '–', sarvamVad: '–' }))
      const denied = e?.name === 'NotAllowedError' || e?.name === 'NotFoundError'
      setError(denied ? 'Could not open the microphone. Allow microphone access for this site and try again.' : (e?.message || 'Could not start the call.'))
      return
    }
    t0.current = performance.now()
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(drawLoop)
  }

  async function stop() {
    const c = ctrl.current
    if (!c) return
    cancelAnimationFrame(raf.current)
    drawIdle()
    const rec = await c.stop()
    ctrl.current = null
    if (!rec) return
    const ext = rec.blob.type.includes('ogg') ? 'ogg' : rec.blob.type.includes('mp4') ? 'm4a' : 'webm'
    const name = `simulation_campaign${id}_${rec.startedAt.slice(0, 19).replace(/[:T]/g, '-')}.${ext}`
    setAudio({ url: URL.createObjectURL(rec.blob), name })
    await persist({
      source: 'live', audio: rec.blob, audioName: name,
      transcript: c.lines.map(({ role, text, at_ms, status }) => ({ role, text, at_ms, ...(status ? { status } : {}) })),
      benchmark: { models: c.o.models, turns: c.turns, summary: benchmarkSummary(c.turns) },
      startedAt: rec.startedAt, endedAt: rec.endedAt, durationSeconds: rec.durationSec,
    })
  }

  async function persist(data) {
    setSave({ state: 'saving', row: null, error: '' })
    try {
      const row = await saveSimulation({ campaign: id, ...data })
      setSave({ state: 'saved', row, error: '' })
      try {
        new BroadcastChannel('voice-ai-simulator').postMessage({ campaign: String(id), id: row.id })
      } catch {
        /* not supported */
      }
    } catch (e) {
      setSave({ state: 'error', row: null, error: e?.data?.audio?.[0] ?? e?.data?.detail ?? 'Could not save the recording.' })
    }
  }

  async function onUpload(file) {
    if (!file) return
    if (!file.type.startsWith('audio/') && !/\.(mp3|wav|webm|ogg|m4a|aac|flac)$/i.test(file.name)) {
      setError('Please choose an audio file (mp3, wav, webm, ogg, m4a).')
      return
    }
    if (file.size > 25 * 1024 * 1024) {
      setError('Audio must be 25 MB or smaller.')
      return
    }
    setError('')
    if (audio?.url?.startsWith('blob:')) URL.revokeObjectURL(audio.url)
    setAudio({ url: URL.createObjectURL(file), name: file.name })
    const at = new Date().toISOString()
    await persist({ source: 'upload', audio: file, audioName: file.name, transcript: [], benchmark: {}, startedAt: at, endedAt: at })
  }

  const waiting = live && call.phase === 'waiting'
  const statusText = waiting && !lines.length ? `${call.speechStatus.replace(/\.\.\.$/, '')} — bot greets in ${GREETING_DELAY_MS / 1000} s` : call.speechStatus
  const supported = isLiveSupported()

  return (
    <div className="min-h-screen bg-[#060b09] text-slate-200">
      <header className="border-b border-[#14201b] bg-[#08100d]">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6">
          <span className="grid h-8 w-8 place-items-center rounded-lg bg-emerald-500 text-sm font-bold text-[#04110b]" aria-hidden="true">V</span>
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-wider text-emerald-400">Simulator</div>
            <h1 className="truncate text-base font-semibold text-slate-100">{campaign?.name ?? 'Loading…'}</h1>
            <p className="truncate text-[11px] text-slate-400" title={persona ? `The bot's persona is this campaign's script (${persona.content.length} characters)` : ''}>
              {persona ? <>Persona: <span className="text-emerald-300">{persona.file_name || 'script'}</span></> : 'No script uploaded — the bot has no persona'}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-400">
              Engine
              <select value={engine} disabled={live} onChange={(e) => {
                setEngine(e.target.value)
                try {
                  localStorage.setItem('simulator-engine', e.target.value)
                } catch {
                  /* private mode */
                }
              }}
                className="rounded-md border border-[#1f2d27] bg-[#0f1714] px-2 py-1 text-xs text-slate-200 disabled:opacity-50">
                {ENGINES.map((x) => <option key={x.value} value={x.value}>{x.label}</option>)}
              </select>
            </label>
            <label className={`flex items-center gap-2 text-xs text-slate-400 ${engine === 'sarvam' ? 'hidden' : ''}`}>
              Language
              <select value={lang} disabled={live} onChange={(e) => setLang(e.target.value)}
                className="rounded-md border border-[#1f2d27] bg-[#0f1714] px-2 py-1 text-xs text-slate-200 disabled:opacity-50">
                {LANGS.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
              </select>
            </label>
            <span className={`tabular-nums text-sm ${live ? 'text-emerald-300' : 'text-slate-500'}`} aria-label="Call time">{clock(elapsed)}</span>
          </div>
        </div>
      </header>

      <main className="space-y-4 p-4 sm:p-6">
        {error && (
          <p role="alert" className="flex items-start justify-between gap-3 rounded-lg border border-red-900/60 bg-red-950/40 px-4 py-2 text-sm text-red-200">
            {error}
            <button type="button" onClick={() => setError('')} className="text-red-300 hover:text-red-100" aria-label="Dismiss">✕</button>
          </p>
        )}

        {/* console + live transcript */}
        <section className="grid gap-6 rounded-xl border border-[#1c2a24] bg-[#0c1411] p-4 lg:grid-cols-2">
          <div>
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Call console</h2>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={start} disabled={live}
                className={`${btn} bg-emerald-400 text-[#04110b] hover:bg-emerald-300 disabled:bg-emerald-900 disabled:text-emerald-600`}>
                Start
              </button>
              <button type="button" onClick={() => fileInput.current?.click()} disabled={live}
                className={`${btn} border border-[#2a3a33] bg-[#0f1714] text-slate-100 hover:border-emerald-700 disabled:text-slate-600`}>
                Upload audio
              </button>
              <input ref={fileInput} type="file" accept="audio/*,.mp3,.wav,.webm,.ogg,.m4a" className="sr-only"
                onChange={(e) => { onUpload(e.target.files[0]); e.target.value = '' }} />
              <button type="button" onClick={stop} disabled={!live}
                className={`${btn} border border-red-900/70 bg-red-950/40 text-red-300 hover:bg-red-900/50 disabled:border-[#3a1d1d] disabled:bg-transparent disabled:text-red-900`}>
                Stop
              </button>
            </div>
            <div className="mt-3 flex flex-wrap gap-2" aria-live="polite">
              <Pill on={call.connection === 'Connected'}>{call.connection}</Pill>
              <Pill on={live} tone="red">{live ? 'Recording' : 'Stopped'}</Pill>
              <Pill on={live} tone={call.phase === 'speaking' || call.phase === 'thinking' ? 'amber' : 'green'}>{live ? statusText : 'Waiting for speech'}</Pill>
            </div>
            <div className="mt-2 flex flex-wrap gap-2" aria-live="polite">
              <Pill on={live && call.browserVad === 'speech'}>Browser VAD: {live ? call.browserVad ?? '–' : 'off'}</Pill>
              {engine === 'sarvam' && <Pill on={live && call.sarvamVad === 'speech'}>Sarvam VAD: {live ? call.sarvamVad ?? '–' : 'off'}</Pill>}
              {live && call.models && <span className="self-center text-[11px] text-slate-500">{call.models.stt} · {call.models.llm} · {call.models.tts}</span>}
            </div>
            <div className="mt-4 flex h-10 items-center gap-[3px]" aria-hidden="true">
              {Array.from({ length: BARS }, (_, i) => (
                <span key={i} ref={(el) => (bars.current[i] = el)}
                  className={`w-[5px] rounded-full transition-[height] duration-75 ${live ? 'bg-emerald-400' : 'bg-emerald-500/80'}`} />
              ))}
            </div>
            <p className="mt-3 text-[11px] text-slate-500">
              {engine === 'sarvam'
                ? 'Talk over the bot to interrupt it. Sarvam VAD marks your turns on the server; the browser VAD stops the bot instantly.'
                : supported
                  ? 'Talk over the bot to interrupt it. Headphones give the cleanest interruptions; on speakers the bot may hear itself.'
                  : 'Live conversation needs Chrome or Edge (built-in speech recognition). Upload audio still works.'}
            </p>
          </div>

          <div className="flex min-h-[12rem] flex-col">
            <h2 className="mb-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Live transcript</h2>
            <div ref={scrollBox} className="max-h-80 flex-1 space-y-2 overflow-auto pr-1 text-sm" aria-live="polite">
              {!lines.length && !call.partial && <p className="text-xs text-slate-500">Your words appear here while you speak.</p>}
              {lines.map((l) => (
                <Fragment key={l.id}>
                  <p className="leading-relaxed">
                    <span className={`mr-2 text-[11px] font-semibold uppercase tracking-wide ${l.role === 'bot' ? 'text-emerald-400' : 'text-sky-300'}`}>{l.role === 'bot' ? 'Bot' : 'You'}</span>
                    <span className="text-slate-200">{l.text}</span>
                    <span className="ml-2 text-[10px] tabular-nums text-slate-600">{clock(l.at_ms / 1000)}</span>
                  </p>
                  {l.status === 'interrupted' && <p className="pl-10 text-[11px] text-amber-300">↯ interrupted — bot stopped and is listening</p>}
                </Fragment>
              ))}
              {call.partial && (
                <p className="leading-relaxed">
                  <span className="mr-2 text-[11px] font-semibold uppercase tracking-wide text-sky-300">You</span>
                  <span className="italic text-slate-400">{call.partial}…</span>
                </p>
              )}
            </div>
          </div>
        </section>

        <BenchmarkPanel turns={turns} />

        {/* recording */}
        <Panel title="Audio" right={
          save.state === 'saving' ? <span className="text-[11px] text-slate-400">Saving…</span>
            : save.state === 'saved' ? <span className="text-[11px] text-emerald-400">✓ Saved {save.row.stored_in === 'database' ? `to database (#${save.row.id})` : 'in this browser — backend not reachable'}</span>
              : save.state === 'error' ? <span className="text-[11px] text-red-300">{save.error}</span> : null
        }>
          {audio ? (
            <>
              <AudioPlayer src={audio.url} dark />
              <a href={audio.url} download={audio.name}
                className={`${btn} mt-3 inline-block border border-[#2a3a33] bg-[#0f1714] text-slate-100 hover:border-emerald-700`}>
                Download audio
              </a>
            </>
          ) : (
            <p className="text-xs text-slate-500">{live ? 'Recording… press Stop to finish and save it.' : 'Press Start for a live conversation, or upload an audio file. The recording appears here.'}</p>
          )}
        </Panel>
      </main>
    </div>
  )
}
