import { useMemo, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import Stepper, { STEPS } from '../components/Stepper'
import CountNote from '../components/CountNote'
import { Button, Card, CountStepper, ErrorBox, Skeleton, Toggle } from '../components/ui'
import { formatHours, hoursProblem } from '../lib/callingHours'
import { formatDate, formatNumber, localToday } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const DAY = 86_400_000
const inputCls = 'mt-1 w-full rounded-lg border border-brand-200 bg-white px-3 py-2 text-sm focus:border-brand-500'

/** Same spread as the backend's generate_schedule(): contacts evenly over the days, first days get the remainder. */
function previewRows(start, end, contacts) {
  if (!start || !end || end < start) return []
  const days = Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1
  if (days > 366) return []
  const base = Math.floor(contacts / days)
  const extra = contacts % days
  return Array.from({ length: days }, (_, i) => ({
    date: new Date(Date.parse(`${start}T00:00:00Z`) + i * DAY).toISOString().slice(0, 10),
    contacts_to_dial: base + (i < extra ? 1 : 0),
  }))
}

/**
 * "Schedule it early": the wizard's step 5 for a campaign that is already scheduled.
 * Steps 1–4 are done; only the dates (and which days are on) can change here.
 */
export default function Reschedule() {
  const { id } = useParams()
  const navigate = useNavigate()
  const loaded = useAsync(() => Promise.all([api.getCampaign(id), api.getSchedule(id)]), [id])
  const [campaign, schedule] = loaded.data ?? []

  const [dates, setDates] = useState(null) // null = not edited yet (use the campaign's dates)
  const [offDays, setOffDays] = useState(null) // Set of YYYY-MM-DD that are switched off
  const [counts, setCounts] = useState(null) // { 'YYYY-MM-DD': n } edited with + / −; null = not edited
  const [editCounts, setEditCounts] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problems, setProblems] = useState([])

  const start = dates?.start ?? campaign?.start_date ?? ''
  const end = dates?.end ?? campaign?.end_date ?? ''
  const [hours, setHours] = useState(null) // { start, end } "HH:MM"; null = not edited
  const startTime = hours?.start ?? campaign?.start_time ?? ''
  const endTime = hours?.end ?? campaign?.end_time ?? ''
  const off = useMemo(() => offDays ?? new Set((schedule?.rows ?? []).filter((r) => !r.is_enabled).map((r) => r.date)), [offDays, schedule])
  const rows = useMemo(() => {
    const plan = previewRows(start, end, schedule?.contacts_selected ?? 0)
    // same dates as now: start from the saved numbers (they may have been edited before)
    const saved = campaign && start === campaign.start_date && end === campaign.end_date ? new Map((schedule?.rows ?? []).map((r) => [r.date, r.contacts_to_dial])) : null
    return plan.map((r) => ({ ...r, contacts_to_dial: counts?.[r.date] ?? saved?.get(r.date) ?? r.contacts_to_dial }))
  }, [start, end, schedule, campaign, counts])
  const onRows = rows.filter((r) => !off.has(r.date))
  const planned = onRows.reduce((s, r) => s + r.contacts_to_dial, 0)
  const selected = schedule?.contacts_selected ?? 0
  const total = rows.reduce((s, r) => s + r.contacts_to_dial, 0) // must equal selected to launch

  const today = localToday()
  const dateError =
    !start || !end ? 'Choose a start date and an end date.'
      : start < today ? 'The start date cannot be in the past.'
        : end < start ? 'The end date must be on or after the start date.'
          : rows.length === 0 ? 'Please choose a shorter period (up to one year).'
            : onRows.length === 0 ? 'Keep at least one day switched on.'
              : hoursProblem(startTime, endTime, start) ? hoursProblem(startTime, endTime, start)
              : total !== selected ? ' ' // CountNote under the table says what to fix
              : ''
  const changed = campaign && (start !== campaign.start_date || end !== campaign.end_date || (offDays !== null) || (counts !== null) || startTime !== campaign.start_time || endTime !== campaign.end_time)

  const toggle = (date, on) => {
    const next = new Set(off)
    on ? next.delete(date) : next.add(date)
    setOffDays(next)
  }

  async function launch() {
    if (dateError) return
    setBusy(true)
    setProblems([])
    try {
      await api.rescheduleCampaign(id, {
        start_date: start, end_date: end, start_time: startTime, end_time: endTime,
        disabled_dates: rows.filter((r) => off.has(r.date)).map((r) => r.date),
        contacts_per_day: Object.fromEntries(rows.map((r) => [r.date, r.contacts_to_dial])),
      })
      navigate('/schedule', { state: { notice: `"${campaign.name}" now starts on ${formatDate(start)} and ends on ${formatDate(end)}.` } })
    } catch (e) {
      setProblems(e?.data?.problems ?? [e?.data && typeof e.data === 'object' ? Object.values(e.data).flat()[0] : 'The campaign could not be rescheduled. Please try again.'])
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <h1 className="text-2xl font-semibold text-slate-900">Schedule it early{campaign && `: ${campaign.name}`}</h1>
        <p className="mt-1 text-slate-600">Step 5 of 5: {STEPS[4]}</p>
        <Stepper step={5} />
      </div>

      <Card className="p-6">
        {loaded.error && <ErrorBox message="Could not load this campaign." onRetry={loaded.reload} />}
        {loaded.loading && <Skeleton className="h-64" />}

        {campaign && campaign.status !== 'scheduled' && (
          <ErrorBox message={`"${campaign.name}" is ${campaign.status}, so its dates can no longer be changed here.`} />
        )}

        {campaign && campaign.status === 'scheduled' && (
          <>
            <div className="mb-4 rounded-lg bg-brand-50 px-4 py-3 text-sm text-brand-900">
              Currently planned: <b>{formatDate(campaign.start_date)}</b> to <b>{formatDate(campaign.end_date)}</b>, calling <b>{formatHours(campaign.start_time, campaign.end_time)}</b>. Pick earlier dates to start calling sooner.
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium text-slate-700">
                Start Date
                <input type="date" className={inputCls} min={today} value={start}
                  onChange={(e) => { setDates({ start: e.target.value, end }); setCounts(null) }} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                End Date
                <input type="date" className={inputCls} min={start || today} value={end}
                  onChange={(e) => { setDates({ start, end: e.target.value }); setCounts(null) }} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                Start Time
                <input type="time" className={inputCls} value={startTime} onChange={(e) => setHours({ start: e.target.value, end: endTime })} />
              </label>
              <label className="text-sm font-medium text-slate-700">
                End Time
                <input type="time" className={inputCls} value={endTime} onChange={(e) => setHours({ start: startTime, end: e.target.value })} />
              </label>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-900">Call Schedule ({formatNumber(schedule.contacts_selected)} Contacts Selected)</h2>
              {rows.length > 0 && (
                <Button variant="secondary" className="!px-3 !py-1.5" onClick={() => setEditCounts((v) => !v)} aria-pressed={editCounts}>
                  {editCounts ? '✓ Done' : '✎ Edit'}
                </Button>
              )}
            </div>
            <p className="mb-3 text-sm text-slate-500">Preview with the new dates. Switch off any day you don't want calls, or press Edit to change how many calls each day gets.</p>

            {rows.length > 0 && (
              <>
                <div className="max-h-80 overflow-auto rounded-xl border border-brand-100">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0">
                      <tr className="bg-brand-50 text-brand-900">
                        <th scope="col" className="px-4 py-2.5 text-left font-medium">Date</th>
                        <th scope="col" className="px-4 py-2.5 text-right font-medium">Contacts to Dial</th>
                        <th scope="col" className="px-4 py-2.5 text-center font-medium">Enable / Disable</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((r, i) => {
                        const on = !off.has(r.date)
                        return (
                          <tr key={r.date} className={`${i % 2 ? 'bg-brand-25' : 'bg-white'} ${on ? '' : 'text-slate-400'}`}>
                            <td className="px-4 py-2">{formatDate(r.date, { weekday: 'short', day: 'numeric', month: 'short' })}</td>
                            <td className="px-4 py-2 text-right tabular-nums">
                              {editCounts ? (
                                <CountStepper value={r.contacts_to_dial} disabled={!on} label={`Calls on ${r.date}`}
                                  onChange={(_, delta) => setCounts((prev) => {
                                    const now = { ...Object.fromEntries(rows.map((x) => [x.date, x.contacts_to_dial])), ...prev }
                                    return { ...now, [r.date]: Math.max(0, now[r.date] + delta) }
                                  })} />
                              ) : r.contacts_to_dial}
                            </td>
                            <td className="px-4 py-2 text-center"><Toggle checked={on} onChange={(v) => toggle(r.date, v)} label={`Calls on ${r.date}`} /></td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-sm text-slate-500">
                  {onRows.length} of {rows.length} days on · {formatNumber(planned)} calls planned
                </p>
                <CountNote total={total} selected={selected} />
              </>
            )}

            {dateError.trim() && <p className="mt-3 text-sm text-red-700" role="alert">{dateError}</p>}
            {problems.length > 0 && (
              <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
                {problems.map((p) => <div key={p}>• {p}</div>)}
              </div>
            )}
          </>
        )}

        <div className="mt-8 flex items-center justify-between border-t border-brand-100 pt-5">
          <Button variant="secondary" onClick={() => navigate('/schedule')} disabled={busy}>Back</Button>
          {campaign?.status === 'scheduled' && (
            <Button onClick={launch} disabled={busy || !!dateError || !changed} title={!changed ? 'Change the dates or days first' : undefined}>
              {busy ? 'Launching…' : 'Launch'}
            </Button>
          )}
        </div>
      </Card>
    </div>
  )
}
