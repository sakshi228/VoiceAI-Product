import { useEffect, useRef, useState } from 'react'
import { api } from '../api/client'
import { assignAgent, chatWithPersona, listAgents, personaError, preparePersonaChat, savePersona, transcribeClip } from '../api/simulator'
import { MicClip, micSupported } from '../simulator/micClip'
import AgentPicker, { AgentAvatar } from './AgentPicker'
import AgentTalk, { talkSupported } from './AgentTalk'
import { FileDrop, checkFile } from './FileDrop'
import { ErrorBox, Meter, Segmented, Spinner } from './ui'
import { useAsync } from '../lib/useAsync'

const ACCEPT = ['.txt', '.md', '.json', '.pdf', '.docx']
const MAX_SCRIPT_MB = 4 // keep in step with MAX_SCRIPT_BYTES in backend/simulator/script_text.py
const MIN_LOADING_MS = 3000 // the loading strip is ALWAYS shown at least this long, even if the backend is instant
const LOADING_STEPS = ['Reading your script…', 'Teaching the agent its role…', 'Warming up the voice…', 'Almost ready…']
const MODES = [{ value: 'talk', label: 'Talk' }, { value: 'chat', label: 'Chat' }]
const SOURCES = [{ value: 'new', label: 'New agent' }, { value: 'existing', label: 'Existing agent' }]
const STATUS = {
  locked: { label: 'Waiting for script', cls: 'bg-slate-100 text-slate-600' },
  preparing: { label: 'Getting ready', cls: 'bg-brand-50 text-brand-800' },
  ready: { label: 'Ready to test', cls: 'bg-emerald-50 text-emerald-800' },
  error: { label: 'Needs attention', cls: 'bg-red-50 text-red-800' },
}

/**
 * Wizard step 2, "Create Agent": agent name + script, then test the persona by voice (Talk) or text (Chat).
 *   upload:  idle -> uploading -> done | error
 *   persona: locked -> preparing (mandatory loading strip) -> ready (Talk / Chat enabled) | error
 *   name:    starts as the campaign name; saved with the script as the persona's `campaign_name`
 *   source:  a new agent (name + script) or one from the agent library (Agents tab). The test panel always shows
 *            the agent this campaign has now; only an upload or a pick changes it, not the source switch.
 * `onReadyChange(true|false)` tells the wizard whether Next may be pressed.
 * `active` is false while another wizard step is on screen (this one stays mounted): a test call must not go on there.
 */
export default function PersonaStep({ campaignId, campaignName, active, initialAgentId, onReadyChange }) {
  const [upload, setUpload] = useState({ status: 'idle', progress: 0, error: '' })
  const [file, setFile] = useState(null)
  const [editedName, setEditedName] = useState(null) // null = not touched, follow the campaign name
  const [nameState, setNameState] = useState({ saving: false, error: '' })
  const savedName = useRef(null) // the name stored with the script on the server
  const nameInput = useRef(null)
  const [source, setSource] = useState(initialAgentId ? 'existing' : 'new') // new | existing
  const [picked, setPicked] = useState(null) // the library agent in use, null = the one created here
  const [agentId, setAgentId] = useState(null) // library id of the agent created here (a rename or Replace updates it)
  const setup = useRef(null) // work prepare() must do first (assigning a picked agent), kept for "Try again"
  const preset = useRef(initialAgentId)
  const library = useAsync(listAgents, [source])
  const [greeting, setGreeting] = useState('')
  const [mode, setMode] = useState('talk') // talk | chat
  const [persona, setPersona] = useState({ state: 'locked', progress: 0, step: 0, error: '' })
  const [messages, setMessages] = useState([])
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [mic, setMic] = useState({ state: 'idle', error: '' }) // idle | recording | transcribing
  const [voiceInput, setVoiceInput] = useState(true) // false when the server has no speech-to-text key
  const clip = useRef(null)
  const run = useRef(0) // id of the latest upload; stale runs must not touch the screen
  const chatBox = useRef(null)
  const chatInput = useRef(null)

  const agentName = editedName ?? campaignName
  const nameOk = Boolean(picked || agentName.trim())
  const activeName = picked?.name ?? agentName.trim()

  useEffect(() => {
    onReadyChange?.(persona.state === 'ready' && nameOk && !nameState.saving && !nameState.error)
  }, [persona.state, nameOk, nameState, onReadyChange])
  // catch up when the campaign was renamed in step 1 (an untouched agent name follows it) or when the
  // agent was renamed while its script was still uploading
  useEffect(() => {
    if (editedName === null || persona.state === 'ready') saveName(agentName)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [campaignName, persona.state])
  // came from Agents > "Use agent": pick it as soon as the library is loaded
  useEffect(() => {
    const agent = preset.current && library.data?.find((a) => a.id === preset.current)
    if (!agent) return
    preset.current = null
    pickExisting(agent)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library.data])
  useEffect(() => {
    if (active) return
    clip.current?.release()
    clip.current = null
    setMic((m) => (m.state === 'recording' ? { state: 'idle', error: '' } : m))
  }, [active])
  useEffect(() => {
    const current = run
    return () => {
      current.current += 1 // unmount: invalidate running work
      clip.current?.release() // and let go of the microphone
    }
  }, [])
  useEffect(() => {
    chatBox.current?.scrollTo({ top: chatBox.current.scrollHeight, behavior: 'smooth' })
  }, [messages, sending])

  // The name lives next to the script on the server, so a rename after the upload saves both again.
  async function saveName(value) {
    const name = value.trim()
    if (!name) return setNameState({ saving: false, error: 'Please give your agent a name.' })
    if (savedName.current === null || (name === savedName.current && !nameState.error)) return setNameState({ saving: false, error: '' })
    const myRun = run.current
    setNameState({ saving: true, error: '' })
    try {
      await savePersona(campaignId, file, { campaignName: name, agent: agentId })
      if (myRun !== run.current) return
      savedName.current = name
      setNameState({ saving: false, error: '' })
    } catch {
      if (myRun === run.current) setNameState({ saving: false, error: 'The new name could not be saved. Please try again.' })
    }
  }

  // A new script or agent starts a fresh chat: drop the old one and any recording in progress.
  function startOver() {
    savedName.current = null
    setNameState({ saving: false, error: '' })
    setSending(false)
    setMessages([])
    setDraft('')
    clip.current?.release()
    clip.current = null
    setMic({ state: 'idle', error: '' })
    setPersona({ state: 'locked', progress: 0, step: 0, error: '' })
    return ++run.current
  }

  function pickExisting(agent) {
    if (agent.id === picked?.id) return
    const myRun = startOver()
    setAgentId(null)
    setPicked(agent)
    setFile(null)
    setUpload({ status: 'idle', progress: 0, error: '' })
    setup.current = async () => {
      // the campaign keeps its own copy; it is plain text by now, whatever the original file was
      await api.uploadScript(campaignId, new File([agent.content], `${agent.file_name.replace(/\.[^.]*$/, '') || agent.name}.txt`, { type: 'text/plain' }))
      if (myRun === run.current) await assignAgent(campaignId, agent.id)
    }
    prepare(myRun)
  }

  async function handleFile(f) {
    if (!f) return
    const name = agentName.trim()
    if (!name) {
      setNameState({ saving: false, error: 'Please give your agent a name before uploading the script.' })
      nameInput.current?.focus()
      return
    }
    const problem = checkFile(f, ACCEPT, MAX_SCRIPT_MB)
    if (problem) {
      setUpload((u) => ({ ...u, status: u.status === 'done' ? 'done' : 'idle', error: problem }))
      return
    }
    const myRun = startOver()
    setFile(f)
    setPicked(null)
    setup.current = null
    setUpload({ status: 'uploading', progress: 0, error: '' })
    try {
      await api.uploadScript(campaignId, f, (p) => myRun === run.current && setUpload((u) => ({ ...u, progress: p })))
    } catch {
      if (myRun === run.current) setUpload({ status: 'idle', progress: 0, error: 'The upload did not finish. Please check your connection and try again.' })
      return
    }
    // this script is now the campaign's bot persona (read by the Simulator and the live caller)
    try {
      const saved = await savePersona(campaignId, f, { campaignName: name, agent: agentId ?? 'new' })
      if (myRun === run.current) setAgentId(saved.agent_id ?? null)
    } catch (e) {
      const d = e?.data
      const why = (d && typeof d === 'object' && (d.detail || Object.values(d).flat()[0])) || 'Please try again.'
      if (myRun === run.current) setUpload({ status: 'idle', progress: 0, error: `The script was uploaded, but the agent can't use it as its persona: ${why}` })
      return
    }
    if (myRun !== run.current) return
    savedName.current = name
    setUpload({ status: 'done', progress: 100, error: '' })
    prepare(myRun)
  }

  // Runs for at least MIN_LOADING_MS AND until the backend says ready.
  async function prepare(myRun) {
    setPersona({ state: 'preparing', progress: 0, step: 0, error: '' })
    const started = Date.now()
    const timer = setInterval(() => {
      const progress = Math.min(92, ((Date.now() - started) / MIN_LOADING_MS) * 92)
      setPersona((p) => (p.state === 'preparing' ? { ...p, progress, step: Math.min(LOADING_STEPS.length - 1, Math.floor((progress / 92) * LOADING_STEPS.length)) } : p))
    }, 100)
    let ready
    try {
      ;[ready] = await Promise.all([Promise.resolve(setup.current?.()).then(() => preparePersonaChat(campaignId)), new Promise((r) => setTimeout(r, MIN_LOADING_MS))])
    } catch (e) {
      clearInterval(timer)
      if (myRun === run.current) setPersona({ state: 'error', progress: 0, step: 0, error: personaError(e, 'The agent could not get ready.') })
      return
    }
    clearInterval(timer)
    if (myRun !== run.current) return
    setPersona({ state: 'ready', progress: 100, step: LOADING_STEPS.length - 1, error: '' })
    setVoiceInput(ready.voice_input !== false)
    setGreeting(ready.greeting)
    if (ready.voice_input === false || !talkSupported()) setMode('chat')
    // the bot opens the conversation with the script's own greeting, like on a real call
    setMessages([{ from: 'bot', text: ready.greeting }])
  }

  async function send() {
    const text = draft.trim()
    if (!text || sending || persona.state !== 'ready') return
    // earlier turns go back with the message (the server keeps no chat state); error bubbles are not part of the talk
    const history = messages.filter((m) => !m.failed).map((m) => ({ role: m.from === 'you' ? 'user' : 'assistant', content: m.text }))
    const myRun = run.current
    setDraft('')
    setMic((x) => ({ ...x, error: '' }))
    setMessages((m) => [...m, { from: 'you', text }])
    setSending(true)
    try {
      const { reply } = await chatWithPersona(campaignId, text, history)
      if (myRun === run.current) setMessages((m) => [...m, { from: 'bot', text: reply }])
    } catch (e) {
      if (myRun === run.current) setMessages((m) => [...m, { from: 'bot', text: personaError(e, "Sorry, I couldn't answer just now. Please try again."), failed: true }])
    } finally {
      if (myRun === run.current) setSending(false)
    }
  }

  // Mic button: first press records, second press stops, the speech-to-text result lands in the message box
  // (the user can fix it, then press Send). `clip.current` is the single source of truth for "recording".
  async function stopMic() {
    const wav = clip.current?.stop()
    clip.current = null
    if (!wav) return setMic({ state: 'idle', error: "I couldn't hear anything. Please try again." })
    setMic({ state: 'transcribing', error: '' })
    const myRun = run.current
    try {
      const { text } = await transcribeClip(campaignId, wav)
      if (myRun !== run.current) return
      setDraft((d) => (d.trim() ? `${d.trim()} ${text}` : text))
      setMic({ state: 'idle', error: '' })
      setTimeout(() => chatInput.current?.focus(), 0)
    } catch (e) {
      if (myRun === run.current) setMic({ state: 'idle', error: personaError(e, 'Could not turn the recording into text.') })
    }
  }

  async function toggleMic() {
    if (clip.current) return stopMic()
    if (mic.state !== 'idle') return
    const c = new MicClip({ onLimit: stopMic }) // auto-stops at the clip limit
    clip.current = c
    setMic({ state: 'recording', error: '' })
    try {
      await c.start()
    } catch (e) {
      clip.current = null
      const denied = e?.name === 'NotAllowedError' || e?.name === 'NotFoundError'
      setMic({ state: 'idle', error: denied ? 'Could not open the microphone. Allow microphone access for this site and try again.' : 'Could not start the microphone.' })
    }
  }

  const ready = persona.state === 'ready'
  const canTalk = voiceInput && talkSupported()

  function changeMode(next) {
    if (clip.current) {
      clip.current.release()
      clip.current = null
      setMic({ state: 'idle', error: '' })
    }
    setMode(next)
  }

  return (
    <div className="space-y-7">
      {(library.data?.length > 0 || source === 'existing') && <Segmented options={SOURCES} value={source} onChange={setSource} label="Where the agent comes from" />}

      {source === 'existing' ? (
        <section aria-labelledby="existing-h">
          <h2 id="existing-h" className="mb-1 font-semibold text-slate-900">Choose an Agent</h2>
          <p className="mb-3 text-sm text-slate-500">Reuse an agent you have already created. Its script is copied to this campaign.</p>
          {library.error ? <ErrorBox message="Could not load your agents." onRetry={library.reload} />
            : !library.data ? <Spinner label="Loading your agents…" />
            : library.data.length === 0 ? <p className="text-sm text-slate-500">You have no saved agents yet. Create a new one instead.</p>
            : <AgentPicker agents={library.data} selectedId={picked?.id ?? agentId} onPick={pickExisting} />}
        </section>
      ) : (
        <>
          <div>
            <label htmlFor="agent-name" className="block font-semibold text-slate-900">Agent Name</label>
            <p id="agent-name-hint" className="mb-3 text-sm text-slate-500">Starts as your campaign name. Change it if you like.</p>
            <input
              id="agent-name"
              ref={nameInput}
              className="w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm focus:border-brand-500"
              value={agentName}
              maxLength={200}
              placeholder="Agent name"
              aria-describedby="agent-name-hint"
              aria-invalid={Boolean(nameState.error)}
              onChange={(e) => setEditedName(e.target.value)}
              onBlur={() => saveName(agentName)}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            />
            {nameState.error && <p className="mt-2 text-sm text-red-700" role="alert">{nameState.error}</p>}
          </div>

          <section aria-labelledby="upload-h">
            <h2 id="upload-h" className="mb-1 font-semibold text-slate-900">Upload the Script</h2>
            <p className="mb-3 text-sm text-slate-500">The script tells the agent how to greet people, what to say and how to answer questions.</p>
            <FileDrop
              title="Drag & Drop the Script file here"
              accept={ACCEPT}
              maxMb={MAX_SCRIPT_MB}
              status={upload.status}
              progress={upload.progress}
              file={file}
              doneLabel="Script uploaded"
              error={upload.error}
              onFile={handleFile}
            />
          </section>
        </>
      )}

      <section aria-labelledby="persona-h">
        <h2 id="persona-h" className="mb-1 font-semibold text-slate-900">Test the Persona</h2>
        <p className="mb-3 text-sm text-slate-500">Talk or chat with the agent to check it sounds right before it calls anyone.</p>

        <div className="overflow-hidden rounded-xl border border-brand-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-100 bg-brand-25 px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <AgentAvatar name={activeName} active={ready} />
              <div className="min-w-0">
                <div className="truncate text-sm font-medium text-slate-900">{activeName || 'Unnamed agent'}</div>
                <span className={`mt-0.5 inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[persona.state].cls}`}>{STATUS[persona.state].label}</span>
              </div>
            </div>
            {ready && (
              <div className="flex rounded-lg bg-brand-100 p-1" role="group" aria-label="How to test the agent">
                {MODES.map((m) => (
                  <button
                    key={m.value}
                    type="button"
                    aria-pressed={mode === m.value}
                    disabled={m.value === 'talk' && !canTalk}
                    title={m.value === 'talk' && !canTalk ? (voiceInput ? 'This browser does not support voice calls' : 'Voice needs the Sarvam API key on the server') : undefined}
                    onClick={() => changeMode(m.value)}
                    className={`rounded-md px-4 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50 ${mode === m.value ? 'bg-white text-brand-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {persona.state === 'locked' && (
            <p className="px-4 py-12 text-center text-sm text-slate-500">
              {upload.status === 'uploading' ? 'Your script is uploading…' : source === 'existing' ? 'Choose an agent above to test it here.' : 'Upload your script and the agent will be ready to test here.'}
            </p>
          )}

          {persona.state === 'preparing' && (
            <div className="px-4 py-8 sm:px-8" role="status" aria-live="polite" data-testid="loading-strip">
              <div className="mb-3 flex items-center gap-2 text-sm font-medium text-brand-900">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" aria-hidden="true" />
                Creating your agent. This takes a few seconds.
              </div>
              <Meter value={Math.round(persona.progress)} label="Creating the agent" />
              <ul className="mt-4 grid gap-1.5 text-sm sm:grid-cols-2">
                {LOADING_STEPS.map((label, i) => (
                  <li key={label} className={i < persona.step ? 'text-brand-700' : i === persona.step ? 'font-medium text-brand-900' : 'text-slate-400'}>
                    {i < persona.step ? '✓ ' : i === persona.step ? '• ' : '○ '}
                    {label}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {persona.state === 'error' && (
            <div className="bg-red-50 px-4 py-6 text-center text-sm text-red-800" role="alert">
              {persona.error}{' '}
              <button type="button" className="font-medium underline" onClick={() => prepare(run.current)}>Try again</button>
            </div>
          )}

          {ready && mode === 'talk' && active && (
            <AgentTalk campaignId={campaignId} agentName={activeName} greeting={greeting} onUseChat={() => changeMode('chat')} />
          )}

          {ready && mode === 'chat' && (
            <div>
              <div ref={chatBox} className="h-64 space-y-2 overflow-y-auto p-3" aria-live="polite" aria-label="Conversation with the agent">
                {messages.map((m, i) => (
                  <div key={i} className={`flex ${m.from === 'you' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[80%] rounded-2xl px-3 py-2 text-sm ${m.from === 'you' ? 'rounded-br-sm bg-brand-600 text-white' : m.failed ? 'bg-red-50 text-red-800' : 'rounded-bl-sm bg-brand-50 text-slate-800'}`}>
                      {m.text}
                    </div>
                  </div>
                ))}
                {sending && <div className="text-xs text-slate-500">Agent is typing…</div>}
              </div>
              <form className="flex gap-2 border-t border-brand-100 p-2" onSubmit={(e) => { e.preventDefault(); send() }}>
                <input
                  ref={chatInput}
                  className="w-full rounded-lg border border-brand-200 px-3 py-2 text-sm disabled:bg-brand-25"
                  placeholder={mic.state === 'recording' ? 'Listening… press the mic again when you are done' : mic.state === 'transcribing' ? 'Turning your voice into text…' : 'Say something to the agent…'}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  disabled={sending || mic.state !== 'idle'}
                  aria-label="Message to the agent"
                />
                {micSupported() && (
                  <button
                    type="button"
                    onClick={toggleMic}
                    disabled={sending || !voiceInput || mic.state === 'transcribing'}
                    aria-pressed={mic.state === 'recording'}
                    aria-label={mic.state === 'recording' ? 'Stop recording' : 'Speak your message'}
                    title={!voiceInput ? 'Voice input needs the Sarvam API key on the server' : mic.state === 'recording' ? 'Stop recording' : 'Speak your message'}
                    className={`grid w-10 shrink-0 place-items-center rounded-lg border text-sm disabled:cursor-not-allowed disabled:opacity-50 ${mic.state === 'recording' ? 'animate-pulse border-red-300 bg-red-50 text-red-600' : 'border-brand-200 text-brand-700 hover:bg-brand-50'}`}
                  >
                    {mic.state === 'transcribing' ? (
                      <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" aria-hidden="true" />
                    ) : mic.state === 'recording' ? (
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                    ) : (
                      <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
                    )}
                  </button>
                )}
                <button type="submit" disabled={sending || mic.state !== 'idle' || !draft.trim()} className="rounded-lg bg-brand-600 px-4 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:bg-brand-200">
                  Send
                </button>
              </form>
              {mic.error && <p role="alert" className="border-t border-red-100 bg-red-50 px-3 py-1.5 text-xs text-red-700">{mic.error}</p>}
            </div>
          )}
        </div>
      </section>
    </div>
  )
}
