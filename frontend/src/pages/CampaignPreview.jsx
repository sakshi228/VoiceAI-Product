import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { deleteSimulation, getPersona, listSimulations, savePersona } from '../api/simulator'
import AudioPlayer from '../components/AudioPlayer'
import CampaignPicker from '../components/CampaignPicker'
import { FileDrop, checkFile, formatSize } from '../components/FileDrop'
import { Badge, Button, Card, ErrorBox, Meter, Skeleton } from '../components/ui'
import { formatHours, hoursProblem } from '../lib/callingHours'
import { DIALERS, formatDate, formatDateTime, formatMs, formatNumber, localToday } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'brand' },
  running: { label: 'Running', tone: 'solid' },
  completed: { label: 'Completed', tone: 'neutral' },
}
const SCRIPT_TYPES = ['.txt', '.md', '.json', '.pdf', '.docx']
const inputCls = 'w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm focus:border-brand-500'
const errorText = (e, fallback) => {
  const d = e?.data
  return (d && typeof d === 'object' && (d.detail || Object.values(d).flat()[0])) || fallback
}

/* ------------------------------------------------------------------ building blocks */

/** One card per part of the campaign: title, the value, and an Edit button (or why it's locked). */
function Section({ title, edit, locked, children }) {
  return (
    <Card className="p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{title}</h2>
        {edit ? (
          <button type="button" onClick={edit} className="rounded-md px-2 py-1 text-sm font-medium text-brand-700 hover:bg-brand-50" aria-label={`Edit ${title.toLowerCase()}`}>
            ✎ Edit
          </button>
        ) : locked ? (
          <Badge tone="neutral">Locked</Badge>
        ) : null}
      </div>
      {children}
      {locked && <p className="mt-2 text-xs text-slate-400">{locked}</p>}
    </Card>
  )
}

function SaveBar({ busy, onSave, onCancel, error }) {
  return (
    <>
      {error && <p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
      <div className="mt-3 flex gap-2">
        <Button onClick={onSave} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
        <Button variant="secondary" onClick={onCancel} disabled={busy}>Cancel</Button>
      </div>
    </>
  )
}

/** Runs a save, keeps busy/error state, and closes the editor on success. */
function useEditor(onDone) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (fn, fallback) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      setOpen(false)
      onDone()
    } catch (e) {
      setError(errorText(e, fallback))
    } finally {
      setBusy(false)
    }
  }
  return { open, setOpen: (v) => { setError(''); setOpen(v) }, busy, error, run }
}

/* ------------------------------------------------------------------ sections */

function NameSection({ d, reload }) {
  const ed = useEditor(reload)
  const [name, setName] = useState(d.name)
  const save = () => (name.trim() ? ed.run(() => api.updateCampaign(d.id, { name: name.trim() }), 'Could not rename the campaign.') : null)
  return (
    <Section title="Campaign" edit={!ed.open && d.editable.name ? () => { setName(d.name); ed.setOpen(true) } : null}>
      {ed.open ? (
        <>
          <label htmlFor="pv-name" className="sr-only">Campaign name</label>
          <input id="pv-name" className={inputCls} value={name} maxLength={200} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
          <SaveBar busy={ed.busy} error={!name.trim() ? 'Please type a name.' : ed.error} onSave={save} onCancel={() => ed.setOpen(false)} />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-lg font-semibold text-slate-900">{d.name}</span>
          <Badge tone={STATUS[d.status]?.tone}>{STATUS[d.status]?.label ?? d.status}</Badge>
        </div>
      )}
      <p className="mt-1 text-xs text-slate-500">Created {formatDateTime(d.created_at)}</p>
    </Section>
  )
}

function DialerSection({ d, reload }) {
  const ed = useEditor(reload)
  const [dialer, setDialer] = useState(d.dialer)
  const current = DIALERS.find((x) => x.value === d.dialer)
  return (
    <Section title="Dialer" edit={!ed.open && d.editable.dialer ? () => { setDialer(d.dialer); ed.setOpen(true) } : null}
      locked={!d.editable.dialer ? 'The dialer can’t change once calling has started.' : null}>
      {ed.open ? (
        <>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Dialer">
            {DIALERS.map((x) => (
              <button key={x.value} type="button" role="radio" aria-checked={dialer === x.value} onClick={() => setDialer(x.value)}
                className={`rounded-lg border-2 px-3 py-2 text-sm ${dialer === x.value ? 'border-brand-600 bg-brand-50 font-medium text-brand-900' : 'border-brand-100 hover:border-brand-300'}`}>
                {x.label}
              </button>
            ))}
          </div>
          <SaveBar busy={ed.busy} error={ed.error} onCancel={() => ed.setOpen(false)}
            onSave={() => ed.run(() => api.updateCampaign(d.id, { dialer }), 'Could not change the dialer.')} />
        </>
      ) : current ? (
        <>
          <div className="font-medium text-slate-900">{current.label}</div>
          <p className="text-xs text-slate-500">{current.hint}</p>
        </>
      ) : (
        <p className="text-sm text-slate-500">No dialer chosen yet.</p>
      )}
    </Section>
  )
}

function DatesSection({ d, reload }) {
  const navigate = useNavigate()
  const ed = useEditor(reload)
  const initial = () => ({ start: d.start_date ?? '', end: d.end_date ?? '', startTime: d.start_time ?? '', endTime: d.end_time ?? '' })
  const [dates, setDates] = useState(initial)
  const mode = d.editable.dates
  const edit = ed.open ? null
    : mode === 'edit' ? () => { setDates(initial()); ed.setOpen(true) }
      : mode === 'reschedule' ? () => navigate(`/campaigns/${d.id}/reschedule`)
        : null
  const problem = !dates.start || !dates.end ? 'Choose both dates.' : dates.end < dates.start ? 'The end date must be on or after the start date.' : hoursProblem(dates.startTime, dates.endTime, dates.start)
  return (
    <Section title="Schedule" edit={edit} locked={!mode ? 'Dates can’t change once calling has started.' : null}>
      {ed.open ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-medium text-slate-600">Start Date
              <input type="date" className={`${inputCls} mt-1`} min={localToday()} value={dates.start} onChange={(e) => setDates((x) => ({ ...x, start: e.target.value }))} />
            </label>
            <label className="text-xs font-medium text-slate-600">End Date
              <input type="date" className={`${inputCls} mt-1`} min={dates.start || localToday()} value={dates.end} onChange={(e) => setDates((x) => ({ ...x, end: e.target.value }))} />
            </label>
            <label className="text-xs font-medium text-slate-600">Start Time
              <input type="time" className={`${inputCls} mt-1`} value={dates.startTime} onChange={(e) => setDates((x) => ({ ...x, startTime: e.target.value }))} />
            </label>
            <label className="text-xs font-medium text-slate-600">End Time
              <input type="time" className={`${inputCls} mt-1`} value={dates.endTime} onChange={(e) => setDates((x) => ({ ...x, endTime: e.target.value }))} />
            </label>
          </div>
          <SaveBar busy={ed.busy} error={problem || ed.error} onCancel={() => ed.setOpen(false)}
            onSave={() => !problem && ed.run(() => api.updateCampaign(d.id, { start_date: dates.start, end_date: dates.end, start_time: dates.startTime, end_time: dates.endTime }), 'Could not save the dates and hours.')} />
        </>
      ) : (
        <>
          <dl className="grid grid-cols-3 gap-3 text-sm">
            <div><dt className="text-xs text-slate-500">Start Date</dt><dd className="font-medium text-slate-900">{formatDate(d.start_date)}</dd></div>
            <div><dt className="text-xs text-slate-500">End Date</dt><dd className="font-medium text-slate-900">{formatDate(d.end_date)}</dd></div>
            <div><dt className="text-xs text-slate-500">Days</dt><dd className="font-medium text-slate-900">{d.days ?? '—'}</dd></div>
          </dl>
          <dl className="mt-3 text-sm">
            <dt className="text-xs text-slate-500">Calling hours</dt>
            <dd className="font-medium text-slate-900">{formatHours(d.start_time, d.end_time)}</dd>
          </dl>
          {d.schedule.days_total > 0 && (
            <p className="mt-2 text-xs text-slate-500">
              {d.schedule.days_on} of {d.schedule.days_total} days on · {formatNumber(d.schedule.calls_planned)} calls planned
            </p>
          )}
          {mode === 'reschedule' && <p className="mt-1 text-xs text-slate-400">Edit opens “Schedule it early”.</p>}
        </>
      )}
    </Section>
  )
}

function ContactsSection({ d, reload }) {
  const ed = useEditor(reload)
  const [upload, setUpload] = useState({ status: 'idle', progress: 0, file: null, error: '' })
  const [showAll, setShowAll] = useState(false)
  const [note, setNote] = useState('') // which rows of the last CSV were skipped, in plain words
  const [page, setPage] = useState(1)
  const all = useAsync(() => (showAll ? api.listContacts(d.id, { page, pageSize: 10 }) : Promise.resolve(null)), [showAll, page, d.contacts.count])
  const rows = showAll ? all.data?.results ?? [] : d.contacts.preview
  const pages = Math.max(1, Math.ceil(d.contacts.count / 10))

  async function replace(file) {
    if (!file) return
    const problem = checkFile(file, ['.csv'], 5)
    if (problem) return setUpload((u) => ({ ...u, error: problem }))
    setUpload({ status: 'uploading', progress: 0, file, error: '' })
    await ed.run(async () => {
      const r = await api.uploadContacts(d.id, file, (p) => setUpload((u) => ({ ...u, progress: p })))
      if (!r.created) throw new Error(r.errors?.[0]?.error ?? 'No contacts found in this file.')
      setNote(r.skipped ? `${r.skipped} row${r.skipped === 1 ? '' : 's'} skipped: ${r.errors.slice(0, 2).map((x) => `row ${x.row}, ${x.error}`).join(' ')}` : '')
    }, 'The upload did not finish.')
    setUpload({ status: 'idle', progress: 0, file: null, error: '' })
  }

  const locked = !d.editable.contacts
    ? d.status === 'scheduled' ? 'Calls were created for these contacts at launch, so the list is fixed.' : 'Contacts can’t change once calling has started.'
    : null

  return (
    <Section title="Contacts" edit={!ed.open && d.editable.contacts ? () => ed.setOpen(true) : null} locked={locked}>
      <div className="flex items-baseline gap-2">
        <span className="text-2xl font-semibold text-slate-900">{formatNumber(d.contacts.count)}</span>
        <span className="text-sm text-slate-500">contacts added</span>
      </div>
      {note && <p className="mt-1 text-xs text-amber-700" role="status">{note}</p>}

      {ed.open && (
        <div className="mt-3">
          <FileDrop title="Drop a new CSV to replace the list" accept={['.csv']} maxMb={5} status={upload.status} progress={upload.progress}
            file={upload.file} doneLabel="Contacts replaced" error={upload.error || ed.error} onFile={replace} />
          <div className="mt-2 flex items-center gap-3">
            <a href={api.contactsTemplateUrl()} download="contacts_template.csv" className="text-sm text-brand-700 hover:underline">↓ CSV template</a>
            <Button variant="secondary" onClick={() => ed.setOpen(false)}>Cancel</Button>
          </div>
        </div>
      )}

      {d.contacts.count > 0 && (
        <div className="mt-3 overflow-hidden rounded-lg border border-brand-100">
          <div className={showAll ? 'max-h-72 overflow-auto' : ''}>
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-brand-50 text-left text-xs text-brand-900">
                  <th scope="col" className="sticky top-0 bg-brand-50 px-3 py-2 font-medium">Name</th>
                  <th scope="col" className="sticky top-0 bg-brand-50 px-3 py-2 font-medium">Phone</th>
                  <th scope="col" className="sticky top-0 bg-brand-50 px-3 py-2 font-medium">City</th>
                </tr>
              </thead>
              <tbody className={all.loading && showAll ? 'opacity-60' : ''}>
                {rows.map((c, i) => (
                  <tr key={c.id} className={i % 2 ? 'bg-brand-25' : 'bg-white'}>
                    <td className="px-3 py-1.5">{c.name || '—'}</td>
                    <td className="px-3 py-1.5 tabular-nums">{c.phone}</td>
                    <td className="px-3 py-1.5 text-slate-500">{c.extra?.city ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-brand-100 px-3 py-2 text-xs text-slate-500">
            {showAll ? (
              <>
                <span>Page {page} of {pages}</span>
                <span className="flex gap-1">
                  {page > 1 && <Button variant="ghost" className="px-2 py-1" onClick={() => setPage(page - 1)}>Previous</Button>}
                  <Button variant="ghost" className="px-2 py-1" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
                  <Button variant="ghost" className="px-2 py-1" onClick={() => { setShowAll(false); setPage(1) }}>Show less</Button>
                </span>
              </>
            ) : (
              <>
                <span>Showing {rows.length} of {formatNumber(d.contacts.count)}</span>
                {d.contacts.count > rows.length && <Button variant="ghost" className="px-2 py-1" onClick={() => setShowAll(true)}>View all</Button>}
              </>
            )}
          </div>
        </div>
      )}
    </Section>
  )
}

/* ------------------------------------------------------------------ simulator recordings */

const clock = (s) => (s == null ? '—' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`)

/** Recordings saved by the Simulator tab: audio player, download, and the benchmark numbers of that run. */
/**
 * The campaign's simulator recordings, refreshed as soon as the Simulator tab saves one
 * (it announces it on a BroadcastChannel) and again whenever you come back to this tab.
 */
function useSimulations(campaignId) {
  const sims = useAsync(() => listSimulations(campaignId), [campaignId])
  const reload = sims.reload
  useEffect(() => {
    let ch = null
    if (typeof BroadcastChannel !== 'undefined') {
      ch = new BroadcastChannel('voice-ai-simulator')
      ch.onmessage = (e) => String(e.data?.campaign) === String(campaignId) && reload()
    }
    const onVisible = () => document.visibilityState === 'visible' && reload()
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      ch?.close()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [campaignId, reload])
  return sims
}

function SimulationsSection({ sims }) {
  const [openId, setOpenId] = useState(null)
  const [busyId, setBusyId] = useState(null)
  const reload = sims.reload

  async function remove(row) {
    if (!window.confirm('Delete this recording and its benchmark? This cannot be undone.')) return
    setBusyId(row.id)
    try {
      await deleteSimulation(row)
      reload()
    } finally {
      setBusyId(null)
    }
  }

  const rows = sims.data ?? []
  return (
    <Section title="Simulator recordings">
      {sims.loading && !sims.data ? (
        <Skeleton className="h-16" />
      ) : sims.error ? (
        <ErrorBox message="Could not load the recordings." onRetry={reload} />
      ) : !rows.length ? (
        <p className="text-sm text-slate-500">No recordings yet. Use <span className="font-medium text-brand-700">Simulator</span> to talk to the bot; the audio and its benchmark are saved here.</p>
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => {
            const sum = r.benchmark?.summary
            const open = openId === r.id
            return (
              <li key={`${r.stored_in}-${r.id}`} className="rounded-lg border border-brand-100 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-800">
                    {r.source === 'upload' ? 'Uploaded audio' : 'Live conversation'} · {formatDateTime(r.created_at)}
                  </span>
                  <span className="flex items-center gap-2 text-slate-500">
                    {r.duration_seconds != null && <span>{clock(r.duration_seconds)}</span>}
                    {r.stored_in === 'browser' && <Badge tone="neutral">This browser only</Badge>}
                  </span>
                </div>
                {r.audio_url ? <AudioPlayer src={r.audio_url} /> : <p className="text-xs text-slate-400">No audio stored.</p>}
                {sum?.turns > 0 && (
                  <>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs sm:grid-cols-5">
                      <div><dt className="text-slate-500">Response delay</dt><dd className="font-semibold tabular-nums text-slate-900">{formatMs(sum.response_delay_ms?.p50)}</dd></div>
                      <div><dt className="text-slate-500">STT time</dt><dd className="tabular-nums text-slate-800">{formatMs(sum.stt_ms?.p50)}</dd></div>
                      <div><dt className="text-slate-500">LLM first token</dt><dd className="tabular-nums text-slate-800">{formatMs(sum.llm_ttft_ms?.p50)}</dd></div>
                      <div><dt className="text-slate-500">LLM total</dt><dd className="tabular-nums text-slate-800">{formatMs(sum.llm_total_ms?.p50)}</dd></div>
                      <div><dt className="text-slate-500">TTS first audio</dt><dd className="tabular-nums text-slate-800">{formatMs(sum.tts_first_audio_ms?.p50)}</dd></div>
                    </dl>
                    <p className="mt-1 text-[11px] text-slate-500">
                      {sum.turns} turn{sum.turns === 1 ? '' : 's'} · {sum.ok} ok · {sum.interrupted} interrupted · {sum.errors} errors · typical (p50) values
                    </p>
                  </>
                )}
                {open && r.transcript?.length > 0 && (
                  <div className="mt-2 max-h-48 space-y-1 overflow-auto rounded-md bg-brand-25 p-2 text-xs">
                    {r.transcript.map((l, i) => (
                      <p key={i}><span className={`font-semibold ${l.role === 'bot' ? 'text-emerald-700' : 'text-brand-700'}`}>{l.role === 'bot' ? 'Bot' : 'You'}:</span> {l.text}</p>
                    ))}
                  </div>
                )}
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {r.download_url && (
                    <Button as="a" variant="secondary" className="px-3 py-1.5" href={r.download_url} download={r.audio_name || `simulation_${r.id}.webm`}>↓ Download audio</Button>
                  )}
                  {r.transcript?.length > 0 && (
                    <Button variant="ghost" className="px-3 py-1.5" onClick={() => setOpenId(open ? null : r.id)}>{open ? 'Hide transcript' : `Transcript (${sum?.turns ?? 0} turns)`}</Button>
                  )}
                  <Button variant="ghost" className="ml-auto px-3 py-1.5 text-red-700 hover:bg-red-50" disabled={busyId === r.id} onClick={() => remove(r)}>Delete</Button>
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </Section>
  )
}

/* ------------------------------------------------------------------ script panel (call 2) */

function ScriptPanel({ d, script, reloadAll }) {
  const input = useRef(null)
  const [upload, setUpload] = useState({ busy: false, progress: 0, error: '' })
  const info = d.script
  const text = script.data?.content ?? ''
  const notFound = script.error?.status === 404

  async function replace(file) {
    if (!file) return
    const problem = checkFile(file, SCRIPT_TYPES, 2)
    if (problem) return setUpload({ busy: false, progress: 0, error: problem })
    setUpload({ busy: true, progress: 0, error: '' })
    try {
      await api.uploadScript(d.id, file, (p) => setUpload((u) => ({ ...u, progress: p })))
    } catch (e) {
      return setUpload({ busy: false, progress: 0, error: errorText(e, 'The upload did not finish.') })
    }
    // this script is now the campaign's bot persona (read by the Simulator and the live caller)
    try {
      await savePersona(d.id, file, { campaignName: d.name })
      setUpload({ busy: false, progress: 0, error: '' })
    } catch (e) {
      setUpload({ busy: false, progress: 0, error: errorText(e, 'The script was uploaded, but it could not be saved as the bot persona.') })
    }
    reloadAll()
  }

  const download = text ? `data:text/plain;charset=utf-8,${encodeURIComponent(text)}` : info?.file_url

  return (
    <Card className="flex min-h-[24rem] flex-col overflow-hidden lg:min-h-0 lg:flex-1">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-brand-100 bg-brand-25 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Script</h2>
          {info ? (
            <p className="truncate text-sm text-slate-800">
              <span className="font-medium">{info.file_name}</span>
              <span className="text-slate-500"> · {info.size_bytes != null ? formatSize(info.size_bytes) : '—'} · uploaded {formatDateTime(info.uploaded_at)}</span>
            </p>
          ) : (
            <p className="text-sm text-slate-500">No script uploaded</p>
          )}
        </div>
        <div className="flex items-center gap-2">
          {info && download && <Button as="a" variant="ghost" href={download} download={info.file_name}>↓ Download</Button>}
          {d.editable.script ? (
            <>
              <Button variant="secondary" disabled={upload.busy} onClick={() => input.current?.click()}>{info ? '✎ Replace' : 'Upload script'}</Button>
              <input ref={input} type="file" accept={SCRIPT_TYPES.join(',')} className="sr-only" onChange={(e) => { replace(e.target.files[0]); e.target.value = '' }} />
            </>
          ) : (
            <span className="text-xs text-slate-400">Locked — calling has started</span>
          )}
        </div>
      </div>

      {upload.busy && <div className="px-4 pt-3"><Meter value={upload.progress} label="Uploading script" /></div>}
      {upload.error && <p className="px-4 pt-3 text-sm text-red-700" role="alert">{upload.error}</p>}

      <div className="min-h-0 flex-1 overflow-auto px-5 py-4">
        {script.loading ? (
          <div className="space-y-2">{['w-11/12', 'w-3/4', 'w-5/6', 'w-3/5', 'w-4/5', 'w-2/3'].map((w) => <Skeleton key={w} className={`h-4 ${w}`} />)}</div>
        ) : notFound || !info ? (
          <p className="py-10 text-center text-sm text-slate-500">Upload a script to see it here.</p>
        ) : script.error ? (
          <ErrorBox message="Could not load the script." onRetry={script.reload} />
        ) : text ? (
          <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-slate-800">{text}</pre>
        ) : (
          <p className="py-10 text-center text-sm text-slate-500">A preview isn’t available for PDF or Word files. Use Download to open it.</p>
        )}
      </div>
    </Card>
  )
}

/* ------------------------------------------------------------------ page */

/** Campaign Preview: /analytics/:id/preview. Two API calls: details (left) and script text (right). */
export default function CampaignPreview() {
  const { id } = useParams()
  const navigate = useNavigate()
  const details = useAsync(() => api.getCampaignDetails(id), [id])
  // show the text the bot actually uses as its persona (for PDF/Word scripts: the text pulled out of the file)
  const script = useAsync(async () => {
    const [s, persona] = await Promise.all([api.getScript(id), getPersona(id).catch(() => null)])
    return persona?.content ? { ...s, content: persona.content } : s
  }, [id])
  const d = details.data
  const sims = useSimulations(id)
  const reloadAll = () => {
    details.reload()
    script.reload()
  }

  return (
    <div className="flex flex-col lg:h-[calc(100dvh-6.5rem-2px)]">
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link to={`/analytics/${id}`} className="mb-1 inline-block text-sm text-brand-700 hover:underline">← Campaign Analytics</Link>
          <h1 className="text-2xl font-semibold text-slate-900">Campaign Preview</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button as="a" variant="secondary" href={`/simulator/${id}`} target="_blank" rel="noopener">
            Simulator
            <span className="sr-only">(opens in a new tab)</span>
            <span aria-hidden="true">↗</span>
          </Button>
          <CampaignPicker value={id} onChange={(v) => navigate(`/analytics/${v}/preview`)} />
        </div>
      </div>

      {details.error && <ErrorBox message="Could not load this campaign." onRetry={details.reload} />}

      <div className="grid grid-cols-1 gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-12">
        {/* left: one card per part, each with its own Edit */}
        <div className="min-w-0 space-y-4 lg:col-span-5 lg:min-h-0 lg:overflow-auto lg:pr-1">
          {!d ? (
            ['h-24', 'h-24', 'h-28', 'h-56'].map((h, i) => <Skeleton key={i} className={h} />)
          ) : (
            // key = campaign + last change, so editors reset after a save or when switching campaign
            <div key={`${d.id}-${d.name}-${d.dialer}-${d.start_date}-${d.end_date}-${d.start_time}-${d.end_time}-${d.contacts.count}`} className="space-y-4">
              <NameSection d={d} reload={details.reload} />
              <DialerSection d={d} reload={details.reload} />
              <DatesSection d={d} reload={details.reload} />
              <ContactsSection d={d} reload={details.reload} />
            </div>
          )}
          {d && <SimulationsSection sims={sims} />}
        </div>

        {/* right: the uploaded script */}
        <div className="flex min-w-0 lg:col-span-7 lg:min-h-0">
          {d ? <ScriptPanel d={d} script={script} reloadAll={reloadAll} /> : <Skeleton className="h-96 w-full lg:h-full" />}
        </div>
      </div>
    </div>
  )
}
