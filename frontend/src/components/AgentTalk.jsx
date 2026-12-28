import { useEffect, useRef, useState } from 'react'
import { SarvamCallController } from '../simulator/SarvamCallController'
import { Button } from './ui'

export const talkSupported = () => Boolean(navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode && window.MediaRecorder && window.WebSocket)

const clock = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
const PHASE_LABEL = { waiting: 'Connected. The agent will greet you…', hearing: 'Listening to you…', thinking: 'Thinking…', speaking: 'Agent is speaking…', listening: 'Your turn, just talk' }

const MicIcon = ({ className }) => (
  <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>
)

/**
 * "Talk" mode of the Create Agent step: the same live call as the Simulator (mic -> STT -> LLM -> TTS),
 * without saving a recording. Unmounting this component hangs up and lets go of the microphone.
 */
export default function AgentTalk({ campaignId, agentName, greeting, onUseChat }) {
  const [status, setStatus] = useState('idle') // idle | connecting | live
  const [phase, setPhase] = useState('waiting')
  const [lines, setLines] = useState([])
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const call = useRef(null) // the current controller; anything else is stale
  const ring = useRef(null)
  const log = useRef(null)

  function hangUp() {
    const c = call.current
    call.current = null
    c?.dispose()
  }

  function end() {
    hangUp()
    setStatus('idle')
  }

  useEffect(() => hangUp, [])

  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight })
  }, [lines])

  // call timer + a ring that grows with the microphone level
  useEffect(() => {
    if (status !== 'live') return
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 500)
    let frame
    const data = new Uint8Array(128)
    const draw = () => {
      const analyser = call.current?.analyser
      if (analyser && ring.current) {
        analyser.getByteFrequencyData(data)
        const level = data.reduce((sum, v) => sum + v, 0) / data.length / 255
        ring.current.style.transform = `scale(${1 + Math.min(0.6, level * 2)})`
      }
      frame = requestAnimationFrame(draw)
    }
    draw()
    return () => {
      clearInterval(timer)
      cancelAnimationFrame(frame)
    }
  }, [status])

  async function start() {
    if (call.current) return
    setError('')
    setLines([])
    setSeconds(0)
    setPhase('waiting')
    setStatus('connecting')
    const c = new SarvamCallController({
      campaignId,
      campaignName: agentName,
      greeting,
      lang: 'en-IN',
      onState: (patch) => call.current === c && patch.phase && setPhase(patch.phase),
      onLines: (next) => call.current === c && setLines(next),
      onError: (message) => {
        if (call.current !== c || !c.running) return // errors while connecting are thrown by start()
        setError(message)
        if (c.ws?.readyState !== WebSocket.OPEN) end()
      },
    })
    call.current = c
    try {
      await c.start()
      if (call.current !== c) return c.dispose() // cancelled while the browser was asking for the microphone
      setStatus('live')
    } catch (e) {
      c.dispose()
      if (call.current !== c) return
      call.current = null
      setStatus('idle')
      const denied = e?.name === 'NotAllowedError' || e?.name === 'NotFoundError'
      setError(denied ? 'Could not open the microphone. Allow microphone access for this site and try again.' : e?.message || 'Could not start the call.')
    }
  }

  const live = status === 'live'

  return (
    <div>
      <div className="flex flex-col items-center px-4 py-8 text-center">
        <div className="relative grid h-20 w-20 place-items-center">
          <span ref={ring} className={`absolute inset-0 rounded-full bg-brand-100 ${live ? '' : 'hidden'}`} aria-hidden="true" />
          <button
            type="button"
            onClick={status === 'idle' ? start : end}
            aria-label={live ? 'End the test call' : status === 'connecting' ? 'Cancel connecting' : 'Start talking to the agent'}
            className={`relative grid h-20 w-20 cursor-pointer place-items-center rounded-full text-white transition-colors ${live ? 'bg-red-600 hover:bg-red-700' : 'bg-brand-600 hover:bg-brand-700'}`}
          >
            {live ? (
              <svg viewBox="0 0 24 24" className="h-7 w-7" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
            ) : status === 'connecting' ? (
              <span className="h-7 w-7 animate-spin rounded-full border-2 border-brand-300 border-t-white" aria-hidden="true" />
            ) : (
              <MicIcon className="h-8 w-8" />
            )}
          </button>
        </div>
        <p className="mt-4 font-medium text-slate-900" role="status">
          {live ? PHASE_LABEL[phase] ?? PHASE_LABEL.listening : status === 'connecting' ? 'Connecting…' : lines.length ? 'Call ended. Tap to talk again' : 'Tap the mic and start talking'}
        </p>
        <p className="mt-1 text-sm text-slate-500">
          {live ? <><span className="tabular-nums">{clock(seconds)}</span> · tap the button to end</> : status === 'connecting' ? 'Allow the microphone if your browser asks. Tap to cancel.' : 'It works like a real call: the agent listens and answers out loud.'}
        </p>
      </div>

      {error && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-red-100 bg-red-50 px-4 py-2 text-sm text-red-700" role="alert">
          <span>{error}</span>
          {!live && <Button variant="secondary" className="!px-3 !py-1" onClick={onUseChat}>Use chat instead</Button>}
        </div>
      )}

      {lines.length > 0 && (
        <div ref={log} className="max-h-48 space-y-2 overflow-y-auto border-t border-brand-100 px-4 py-3 text-sm" aria-live="polite" aria-label="What was said" tabIndex={0}>
          {lines.map((l) => (
            <p key={l.id} className="text-slate-700">
              <span className={`mr-2 font-medium ${l.role === 'user' ? 'text-slate-900' : 'text-brand-700'}`}>{l.role === 'user' ? 'You' : 'Agent'}</span>
              {l.text}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}
