import { useEffect } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import CampaignPicker, { firstCampaignId } from '../components/CampaignPicker'
import { Badge, Button, EmptyState, ErrorBox, FillPage, PAGE_SIZES, Pagination, SortableTable, TableBox, TableSkeleton, Toolbar } from '../components/ui'
import { daysFromToday, formatDate, formatDateTime } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const CALL_STATUS = {
  completed: { label: 'Completed', tone: 'solid' },
  pending: { label: 'Pending', tone: 'brand' },
  in_progress: { label: 'On a call', tone: 'solid' },
  hung_up: { label: 'Hung up', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'danger' },
}

function when(n) {
  if (n === 0) return 'today'
  if (n === 1) return 'tomorrow'
  if (n > 1) return `in ${n} days`
  return n === -1 ? 'yesterday' : `${-n} days ago`
}

/** "Campaign Detail" tab: /details/:id — every call of one campaign, with its date. */
export default function CampaignDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const pageSize = PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : 10
  const page = Math.max(1, Number(params.get('page')) || 1)

  // Opened from the menu without a campaign: show the first one.
  useEffect(() => {
    if (!id) firstCampaignId().then((first) => first && navigate(`/details/${first}`, { replace: true }))
  }, [id, navigate])

  const { data, error, loading, reload } = useAsync(
    () => (id ? api.listCalls({ campaign: id, page, pageSize }) : new Promise(() => {})),
    [id, page, pageSize],
  )

  const update = (changes) => {
    const next = new URLSearchParams(params)
    Object.entries(changes).forEach(([k, v]) => ((k === 'page' && v === 1) || (k === 'size' && v === 10) ? next.delete(k) : next.set(k, String(v))))
    setParams(next, { replace: true })
  }

  const columns = [
    { key: 'contact_name', label: 'Name', render: (r) => <span className="font-medium text-slate-900">{r.contact_name || '—'}</span> },
    { key: 'contact_phone', label: 'Number', render: (r) => <span className="tabular-nums">{r.contact_phone}</span> },
    {
      key: 'status', label: 'Status',
      sortValue: (r) => CALL_STATUS[r.status]?.label ?? r.status,
      render: (r) => <Badge tone={CALL_STATUS[r.status]?.tone ?? 'neutral'}>{CALL_STATUS[r.status]?.label ?? r.status}</Badge>,
    },
    {
      key: 'date', label: 'Date',
      sortValue: (r) => r.started_at ?? r.scheduled_for ?? '9999',
      render: (r) =>
        r.started_at ? (
          <div>
            <div>{formatDateTime(r.started_at)}</div>
            <div className="text-xs text-slate-500">Happened {when(daysFromToday(new Date(r.started_at).toLocaleDateString('en-CA')))}</div>
          </div>
        ) : r.scheduled_for ? (
          <div>
            <div>{formatDate(r.scheduled_for)}</div>
            <div className="text-xs text-slate-500">Planned {when(daysFromToday(r.scheduled_for))}</div>
          </div>
        ) : (
          <span className="text-slate-400" title="This call's day was switched off in the schedule.">Not scheduled</span>
        ),
    },
  ]

  return (
    <FillPage>
      <Toolbar
        title="Campaign Detail"
        left={<CampaignPicker value={id} onChange={(v) => navigate(`/details/${v}`)} />}
      />

      <TableBox>
        {(loading && !data) || !id ? <TableSkeleton /> : null}
        {error && <div className="p-4"><ErrorBox message="Could not load this campaign's calls." onRetry={reload} /></div>}
        {data && (data.count === 0 ? (
          <EmptyState
            title="No calls yet"
            text="Calls are created when the campaign is launched. Finish and launch it to see every contact here with its date."
            action={<Button as={Link} variant="secondary" to={`/analytics/${id}/preview`}>Open Campaign Preview</Button>}
          />
        ) : (
          <>
            <div className={`min-h-0 flex-1 ${loading ? 'opacity-60 transition-opacity' : ''}`}>
              <SortableTable key={`${id}-${page}-${pageSize}`} scroll columns={columns} rows={data.results} caption="Calls in this campaign" />
            </div>
            <Pagination
              page={page}
              pageSize={pageSize}
              count={data.count}
              onPage={(p) => update({ page: p })}
              onPageSize={(n) => update({ size: n, page: 1 })}
            />
          </>
        ))}
      </TableBox>
    </FillPage>
  )
}
