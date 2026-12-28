import { useCallback, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { FileDrop, checkFile } from '../components/FileDrop'
import PersonaStep from '../components/PersonaStep'
import Stepper, { STEPS } from '../components/Stepper'
import CountNote from '../components/CountNote'
import { Button, Card, CountStepper, ErrorBox, Spinner, Toggle } from '../components/ui'
import { formatHours, formatTime, hoursProblem } from '../lib/callingHours'
import { DIALERS, formatDay, formatNumber, localToday as today } from '../lib/format'

const inputCls = 'w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm focus:border-brand-500'

export default function NewCampaign() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const presetAgent = Number(params.get('agent')) || null // came from Agents > Use agent
  const presetName = useLocation().state?.agentName
  const [step, setStep] = useState(1)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const [campaign, setCampaign] = useState(null) // created on the server at the end of step 1
  const [name, setName] = useState('')
  const [personaReady, setPersonaReady] = useState(false)
  const onPersonaReady = useCallback((v) => setPersonaReady(v), [])
  const [contacts, setContacts] = useState({ status: 'idle', progress: 0, file: null, result: null, error: '' })
  const [dates, setDates] = useState({ start: '', end: '', startTime: '', endTime: '' })
  const [dialer, setDialer] = useState('')
  const [schedule, setSchedule] = useState({ loading: false, error: '', data: null })
  const [editCounts, setEditCounts] = useState(false) // step 5: show + / − next to each day's number
  const countSeq = useRef({}) // rowId -> latest request number, so an older answer can't overwrite a newer click
  const [problems, setProblems] = useState([])
  const [skipped, setSkipped] = useState(() => new Set())
  const markSkipped = (n, value) => setSkipped((old) => { const s2 = new Set(old); value ? s2.add(n) : s2.delete(n); return s2 })

  const go = (n) => {
    if (n === step + 1) markSkipped(step, false) // moving forward with Next = this step is done
    setError('')
    setProblems([])
    setStep(n)
  }

  async function withBusy(fn) {
    setBusy(true)
    setError('')
    try {
      await fn()
    } catch (e) {
      const d = e?.data
      setError((d && typeof d === 'object' && Object.values(d).flat()[0]) || 'Something went wrong. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  // ---- step 3: contacts
  async function handleContacts(file) {
    if (!file) return
    const problem = checkFile(file, ['.csv'], 5)
    if (problem) return setContacts((c) => ({ ...c, error: problem }))
    setContacts({ status: 'uploading', progress: 0, file, result: null, error: '' })
    try {
      const result = await api.uploadContacts(campaign.id, file, (p) => setContacts((c) => ({ ...c, progress: p })))
      if (!result.created) {
        setContacts({ status: 'idle', progress: 0, file: null, result, error: result.errors[0]?.error ? `No contacts could be added. ${result.errors[0].error}` : 'No contacts found in this file.' })
      } else {
        setContacts({ status: 'done', progress: 100, file, result, error: '' })
      }
    } catch {
      setContacts({ status: 'idle', progress: 0, file: null, result: null, error: 'The upload did not finish. Please try again.' })
    }
  }

  async function loadSchedule() {
    setSchedule({ loading: true, error: '', data: null })
    try {
      setSchedule({ loading: false, error: '', data: await api.generateSchedule(campaign.id) })
    } catch (e) {
      setSchedule({ loading: false, error: e?.data?.detail || 'The schedule could not be created.', data: null })
    }
  }

  async function toggleRow(row, value) {
    const set = (v) => setSchedule((s) => ({ ...s, data: { ...s.data, rows: s.data.rows.map((r) => (r.id === row.id ? { ...r, is_enabled: v } : r)) } }))
    set(value) // optimistic
    try {
      await api.setScheduleRow(row.id, value)
    } catch {
      set(!value)
      setError('Could not save that change. Please try again.')
    }
  }

  // Step 5 "Edit": + / − changes how many contacts are dialled that day (saved right away).
  const latestRows = useRef([])
  latestRows.current = schedule.data?.rows ?? []
  async function changeCount(row, delta) {
    const before = latestRows.current.find((r) => r.id === row.id)?.contacts_to_dial ?? row.contacts_to_dial
    const value = Math.max(0, before + delta)
    const set = (v) => setSchedule((s) => ({ ...s, data: { ...s.data, rows: s.data.rows.map((r) => (r.id === row.id ? { ...r, contacts_to_dial: v } : r)) } }))
    latestRows.current = latestRows.current.map((r) => (r.id === row.id ? { ...r, contacts_to_dial: value } : r))
    const seq = (countSeq.current[row.id] = (countSeq.current[row.id] ?? 0) + 1)
    set(value) // optimistic
    setError('')
    try {
      await api.setScheduleRowCount(row.id, value)
    } catch (e) {
      if (seq !== countSeq.current[row.id]) return
      set(before)
      const d = e?.data
      setError((d && typeof d === 'object' && Object.values(d).flat()[0]) || 'Could not save that change. Please try again.')
    }
  }

  // ---- Next button for each step
  async function next() {
    if (step === 1) {
      if (!name.trim()) return setError('Please type a campaign name.')
      return withBusy(async () => {
        const c = campaign ? await api.updateCampaign(campaign.id, { name: name.trim() }) : await api.createCampaign({ name: name.trim() })
        setCampaign(c)
        go(2)
      })
    }
    if (step === 2) return go(3)
    if (step === 3) {
      if (contacts.status !== 'done') return setError('Please upload a CSV of contacts, or press Skip.')
      if (!dates.start || !dates.end) return setError('Please choose a start date and an end date.')
      if (dates.end < dates.start) return setError('The end date must be on or after the start date.')
      const timeError = hoursProblem(dates.startTime, dates.endTime, dates.start)
      if (timeError) return setError(timeError)
      return withBusy(async () => {
        setCampaign(await api.updateCampaign(campaign.id, { start_date: dates.start, end_date: dates.end, start_time: dates.startTime, end_time: dates.endTime }))
        go(4)
      })
    }
    if (step === 4) {
      if (!dialer) return setError('Please choose how the calls should be placed.')
      return withBusy(async () => {
        setCampaign(await api.updateCampaign(campaign.id, { dialer }))
        go(5)
        loadSchedule()
      })
    }
  }

  async function submit() {
    setBusy(true)
    setProblems([])
    setError('')
    try {
      await api.launchCampaign(campaign.id)
      navigate('/', { state: { notice: `"${campaign.name}" is scheduled. Calls will start on ${formatDay(campaign.start_date)} at ${formatTime(campaign.start_time)}.` } })
    } catch (e) {
      if (e?.data?.problems) setProblems(e.data.problems)
      else setError('The campaign could not be scheduled. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  const canSkip = step === 2 || step === 3
  const nextDisabled = busy || (step === 2 && !personaReady) || (step === 3 && contacts.status === 'uploading')
  const enabledRows = schedule.data?.rows.filter((r) => r.is_enabled) ?? []
  const planned = enabledRows.reduce((s, r) => s + r.contacts_to_dial, 0)
  const selected = schedule.data?.contacts_selected ?? 0
  const total = schedule.data?.rows.reduce((s, r) => s + r.contacts_to_dial, 0) ?? 0 // must equal selected to submit

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-slate-900">New Campaign</h1>
        <p className="mt-1 text-slate-600">Step {step} of 5: {STEPS[step - 1]}</p>
        <Stepper step={step} skipped={skipped} />
      </div>

      <Card className="p-6">
        {step === 1 && (
          <div>
            <label htmlFor="cname" className="block font-semibold text-slate-900">What are we calling this campaign?</label>
            <p className="mb-3 text-sm text-slate-500">Pick a name your team will recognise, e.g. "Health Insurance – December".</p>
            <input id="cname" className={inputCls} placeholder="Campaign name" value={name} maxLength={200} autoFocus
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && next()} />
            {presetAgent && presetName && <p className="mt-3 text-sm text-slate-600">This campaign will use the agent <b>{presetName}</b>. You can test or change it in the next step.</p>}
          </div>
        )}

        {/* kept mounted (only hidden) so going Back to step 2 still shows the uploaded script and the chat */}
        {campaign && (
          <div hidden={step !== 2}>
            <PersonaStep campaignId={campaign.id} campaignName={campaign.name} active={step === 2} initialAgentId={presetAgent} onReadyChange={onPersonaReady} />
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <div>
              <h2 className="font-semibold text-slate-900">Who should the bot call?</h2>
              <p className="mb-3 text-sm text-slate-500">Drag &amp; drop a CSV of contacts. It needs a <b>phone</b> column; <b>name</b> and any other columns are optional.</p>
              <FileDrop
                title="Drag & Drop the Contacts here"
                accept={['.csv']}
                maxMb={5}
                status={contacts.status}
                progress={contacts.progress}
                file={contacts.file}
                doneLabel={contacts.result ? `${formatNumber(contacts.result.created)} contacts added` : 'Contacts added'}
                doneDetail={contacts.result?.skipped ? `${contacts.result.skipped} row${contacts.result.skipped === 1 ? '' : 's'} skipped` : null}
                error={contacts.error}
                onFile={handleContacts}
              />
              {contacts.result?.errors?.length > 0 && contacts.status === 'done' && (
                <details className="mt-2 text-sm text-slate-600">
                  <summary className="cursor-pointer text-brand-700">Why {contacts.result.skipped === 1 ? 'was 1 row' : `were ${contacts.result.skipped} rows`} skipped?</summary>
                  <ul className="mt-1 list-inside list-disc">
                    {contacts.result.errors.map((e) => <li key={e.row}>Row {e.row}: {e.error}</li>)}
                  </ul>
                </details>
              )}
              <a href={api.contactsTemplateUrl()} download="contacts_template.csv" className="mt-3 inline-flex rounded-lg border border-brand-200 px-3 py-1.5 text-sm text-brand-700 hover:bg-brand-50">
                ↓ Download the CSV template
              </a>
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium text-slate-700">
                Start Date
                <input type="date" className={`${inputCls} mt-1`} min={today()} value={dates.start} onChange={(e) => setDates((d) => ({ ...d, start: e.target.value }))} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                End Date
                <input type="date" className={`${inputCls} mt-1`} min={dates.start || today()} value={dates.end} onChange={(e) => setDates((d) => ({ ...d, end: e.target.value }))} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Start Time
                <input type="time" className={`${inputCls} mt-1`} value={dates.startTime} onChange={(e) => setDates((d) => ({ ...d, startTime: e.target.value }))} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                End Time
                <input type="time" className={`${inputCls} mt-1`} min={dates.startTime || undefined} value={dates.endTime} onChange={(e) => setDates((d) => ({ ...d, endTime: e.target.value }))} />
              </label>
            </div>
            <p className="mt-2 text-sm text-slate-500">
              {dates.startTime && dates.endTime && dates.endTime > dates.startTime
                ? <>Calls are placed only between <b>{formatHours(dates.startTime, dates.endTime)}</b> on each calling day.</>
                : 'Calls are placed only between the start time and end time on each calling day.'}
            </p>
          </div>
        )}

        {step === 4 && (
          <div>
            <h2 className="mb-1 font-semibold text-slate-900">Which dialer places the calls?</h2>
            <p className="mb-4 text-sm text-slate-500">No phone provider yet? Choose <b>Live in browser</b> to talk to the bot yourself.</p>
            <div className="grid gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Dialer">
              {DIALERS.map((d) => (
                <button key={d.value} type="button" role="radio" aria-checked={dialer === d.value} onClick={() => setDialer(d.value)}
                  className={`rounded-xl border-2 px-4 py-6 text-left transition-colors ${dialer === d.value ? 'border-brand-600 bg-brand-50' : 'border-brand-100 bg-white hover:border-brand-300'}`}>
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-900">{d.label}</span>
                    <span className={`grid h-5 w-5 place-items-center rounded-full border-2 ${dialer === d.value ? 'border-brand-600 bg-brand-600' : 'border-brand-200'}`} aria-hidden="true">
                      {dialer === d.value && <span className="h-2 w-2 rounded-full bg-white" />}
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-slate-500">{d.hint}</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 5 && (
          <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">
                Call Schedule {schedule.data && `(${formatNumber(schedule.data.contacts_selected)} Contacts Selected)`}
              </h2>
              {schedule.data && (
                <Button variant="secondary" className="!px-3 !py-1.5" onClick={() => setEditCounts((v) => !v)} aria-pressed={editCounts}>
                  {editCounts ? '✓ Done' : '✎ Edit'}
                </Button>
              )}
            </div>
            <p className="mb-4 text-sm text-slate-500">Contacts are spread evenly over the days. Switch off any day you don't want calls (for example a holiday), or press Edit to change how many calls each day gets.
              {campaign?.start_time && <> Calling hours: <b>{formatHours(campaign.start_time, campaign.end_time)}</b>.</>}</p>
            {schedule.loading && <Spinner label="Planning the calls…" />}
            {schedule.error && <ErrorBox message={`${schedule.error} Go back to step 3 to add contacts and dates.`} />}
            {schedule.data && (
              <>
                <div className="max-h-96 overflow-auto rounded-xl border border-brand-100">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0">
                      <tr className="bg-brand-50 text-brand-900">
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">Date</th>
                        <th scope="col" className="px-4 py-2.5 text-right font-medium">Contacts to Dial</th>
                        <th scope="col" className="px-4 py-2.5 text-center font-medium">Enable / Disable</th>
                      </tr>
                    </thead>
                    <tbody>
                      {schedule.data.rows.map((r, i) => (
                        <tr key={r.id} className={`${i % 2 ? 'bg-brand-25' : 'bg-white'} ${r.is_enabled ? '' : 'text-slate-400'}`}>
                          <td className="px-4 py-2">{new Date(r.date).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                          <td className="px-4 py-2 text-right tabular-nums">
                            {editCounts ? (
                              <CountStepper value={r.contacts_to_dial} onChange={(_, delta) => changeCount(r, delta)} disabled={!r.is_enabled} label={`Calls on ${r.date}`} />
                            ) : r.contacts_to_dial}
                          </td>
                          <td className="px-4 py-2 text-center"><Toggle checked={r.is_enabled} onChange={(v) => toggleRow(r, v)} label={`Calls on ${r.date}`} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-sm text-slate-500">
                  {enabledRows.length} of {schedule.data.rows.length} days on · {formatNumber(planned)} calls planned
                </p>
                <CountNote total={total} selected={selected} />
              </>
            )}
            {problems.length > 0 && (
              <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
                <div className="mb-1 font-medium">Almost there — a few things are missing:</div>
                <ul className="space-y-1">
                  {problems.map((p) => {
                    const target = Number(p.match(/step (\d)/)?.[1])
                    return (
                      <li key={p} className="flex flex-wrap items-center gap-2">
                        • {p}
                        {target && target !== 5 && <button type="button" className="font-medium underline" onClick={() => go(target)}>Go to step {target}</button>}
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        {error && <p className="mt-4 text-sm text-red-700" role="alert">{error}</p>}

        <div className="mt-8 flex items-center justify-between border-t border-brand-100 pt-5">
          <Button variant="secondary" onClick={() => (step === 1 ? navigate('/') : go(step - 1))} disabled={busy}>
            {step === 1 ? 'Cancel' : 'Back'}
          </Button>
          <div className="flex gap-2">
            {canSkip && <Button variant="secondary" onClick={() => { go(step + 1); markSkipped(step, true) }} disabled={busy}>Skip</Button>}
            {step < 5 ? (
              <Button onClick={next} disabled={nextDisabled} title={step === 2 && !personaReady ? 'Upload a script or choose an existing agent and wait for it to get ready, or press Skip' : undefined}>
                {busy ? 'Saving…' : 'Next'}
              </Button>
            ) : (
              <Button onClick={submit} disabled={busy || schedule.loading || total !== selected}>{busy ? 'Scheduling…' : 'Submit'}</Button>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}

