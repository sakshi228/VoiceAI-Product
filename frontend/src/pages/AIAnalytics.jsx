import { useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { BarChart, ChartCard, DonutChart, LineChart, topWithOther } from '../components/charts'
import { ErrorBox, Segmented, Skeleton, StatCard, Toolbar } from '../components/ui'
import { ERROR_LABELS, formatCompact, formatDate, formatDay, formatMs, formatNumber, formatPercent, localToday } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const PERIODS = [
  { value: '7', label: '7 Days' },
  { value: '30', label: '30 Days' },
  { value: '90', label: '90 Days' },
]

/** "1 Dec – 7 Dec 2026" for the last `days` days, today included. */
function rangeText(days) {
  const end = localToday()
  const start = new Date(Date.parse(`${end}T00:00:00Z`) - (days - 1) * 86_400_000).toISOString().slice(0, 10)
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  return `${formatDate(start, sameYear ? { day: 'numeric', month: 'short' } : undefined)} – ${formatDate(end)}`
}

const CalendarIcon = () => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <rect x="3" y="4.5" width="14" height="12.5" rx="2" /><path d="M3 8.5h14M7 2.5v4M13 2.5v4" strokeLinecap="round" />
  </svg>
)

/** "AI Analytics" tab: how fast and how hard the AI worked, and why calls failed. */
export default function AIAnalytics() {
  const [params, setParams] = useSearchParams()
  const days = params.get('days') ?? '7'
  const campaign = params.get('campaign') ?? ''
  const set = (key, value) => {
    const next = new URLSearchParams(params)
    value ? next.set(key, value) : next.delete(key)
    setParams(next, { replace: true })
  }

  const campaigns = useAsync(() => api.listCampaigns(1, { pageSize: 100 }), [])
  const { data, error, loading, reload } = useAsync(() => api.getAIPerformance({ days: Number(days), campaign: campaign || undefined }), [days, campaign])

  const latency = data?.latency_trend.map((d) => ({ label: formatDay(d.day), latency: d.avg_latency_ms })) ?? []
  const tokens = data?.token_trend.map((d) => ({ label: formatDay(d.day), tokens: d.total_tokens })) ?? []
  const errors = topWithOther((data?.error_distribution ?? []).map((e) => ({ label: ERROR_LABELS[e.error_type] ?? e.error_type, value: e.count })), 3)

  return (
    <div>
      {/* left: which campaign · right: which period */}
      <Toolbar
        title="AI Analytics"
        left={
          <label className="flex items-center gap-2 text-sm text-slate-600">
            <span className="whitespace-nowrap">Campaign</span>
            <select value={campaign} onChange={(e) => set('campaign', e.target.value)}
              className="h-10 w-64 max-w-full rounded-lg border border-brand-200 bg-white px-3 text-sm text-slate-800">
              <option value="">All campaigns</option>
              {campaigns.data?.results.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        }
        right={
          <>
            <span className="flex h-10 items-center gap-1.5 rounded-lg border border-brand-100 bg-white px-3 text-sm text-slate-600" aria-live="polite">
              <CalendarIcon />
              {rangeText(Number(days))}
            </span>
            <Segmented label="Time period" options={PERIODS} value={days} onChange={(v) => set('days', v)} />
          </>
        }
      />

      {error && <ErrorBox message="Could not load the AI analytics." onRetry={reload} />}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {loading || !data ? (
          Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)
        ) : (
          <>
            <StatCard label="Avg. Tokens per Call" value={formatNumber(data.avg_tokens_per_call)} hint="Words the AI read + wrote" />
            <StatCard label="Avg. Response Latency" value={`${data.avg_response_latency_sec} sec`} hint="Caller stops talking → hears the reply" />
            <StatCard label="Failed Calls" value={formatNumber(data.failed_calls)} hint={`Last ${data.days} days`} />
            <StatCard label="Lead Generation Rate" value={formatPercent(data.lead_generation_rate)} hint="Leads out of picked-up calls" />
          </>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <ChartCard title="AI Response Latency Trend" subtitle="Time interval vs avg response latency"
          table={data && { columns: [{ key: 'label', label: 'Day' }, { key: 'value', label: 'Avg latency', align: 'right' }], rows: latency.map((d) => ({ label: d.label, value: formatMs(d.latency) })) }}>
          {loading || !data ? <Skeleton className="h-48" /> : (
            <LineChart data={latency} series={[{ key: 'latency', label: 'Avg response latency' }]} format={(ms) => `${(ms / 1000).toFixed(2)} sec`} ariaLabel="Average response latency per day" />
          )}
        </ChartCard>

        <ChartCard title="AI Token Consumption Trend" subtitle="Time interval vs total tokens consumed"
          table={data && { columns: [{ key: 'label', label: 'Day' }, { key: 'value', label: 'Tokens', align: 'right' }], rows: tokens.map((d) => ({ label: d.label, value: formatNumber(d.tokens) })) }}>
          {loading || !data ? <Skeleton className="h-48" /> : (
            <BarChart data={tokens} series={[{ key: 'tokens', label: 'Tokens' }]} format={formatCompact} ariaLabel="Total tokens consumed per day" />
          )}
        </ChartCard>

        <ChartCard title="Call Error Distribution" subtitle="Error type vs number of failed calls"
          table={data && { columns: [{ key: 'label', label: 'Error type' }, { key: 'value', label: 'Failed calls', align: 'right' }], rows: (data.error_distribution ?? []).map((e) => ({ label: ERROR_LABELS[e.error_type] ?? e.error_type, value: e.count })) }}>
          {loading || !data ? <Skeleton className="h-48" /> : errors.length === 0 ? (
            <p className="py-10 text-center text-sm text-slate-500">No failed calls in this period.</p>
          ) : (
            <DonutChart slices={errors} size={130} centerLabel="failed" legend="below" ariaLabel="Failed calls by error type" />
          )}
        </ChartCard>
      </div>
    </div>
  )
}
