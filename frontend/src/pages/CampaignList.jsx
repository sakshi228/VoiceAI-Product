import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { Badge, Button, EmptyState, ErrorBox, FillPage, PAGE_SIZES, Pagination, SearchInput, SortableTable, TableBox, TableSkeleton, Toolbar } from '../components/ui'
import { formatDuration, formatNumber } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const STATUS = {
  draft: { label: 'Draft', tone: 'neutral' },
  scheduled: { label: 'Scheduled', tone: 'brand' },
  running: { label: 'Running', tone: 'solid' },
  completed: { label: 'Completed', tone: 'neutral' },
}

/** Campaigns tab. Page and rows-per-page live in the URL (?page=&size=), like the Schedule tab. */
export default function CampaignList() {
  const navigate = useNavigate()
  const notice = useLocation().state?.notice
  const [params, setParams] = useSearchParams()
  const pageSize = PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : 10
  const page = Math.max(1, Number(params.get('page')) || 1)
  const search = params.get('q') ?? ''
  const [typed, setTyped] = useState(search)
  const { data, error, loading, reload } = useAsync(() => api.listCampaigns(page, { pageSize, search }), [page, pageSize, search])

  const update = (changes) => {
    const next = new URLSearchParams(params)
    Object.entries(changes).forEach(([k, v]) => (v === '' || (k === 'page' && v === 1) || (k === 'size' && v === 10) ? next.delete(k) : next.set(k, String(v))))
    setParams(next, { replace: true })
  }

  // Search by name: wait until the user pauses typing, then ask the server (always from page 1).
  useEffect(() => {
    if (typed.trim() === search) return undefined
    const t = setTimeout(() => update({ q: typed.trim(), page: 1 }), 300)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])

  // If the current page no longer exists (e.g. after a bigger page size), jump to the last page.
  useEffect(() => {
    if (data && page > 1 && data.results.length === 0 && data.count > 0) update({ page: Math.ceil(data.count / pageSize) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const columns = [
    { key: 'sr', label: 'Sr', sortable: false, render: (_r, i) => `${(page - 1) * pageSize + i + 1}.` },
    {
      key: 'name', label: 'Campaign Name',
      render: (r) => (
        <Link to={`/analytics/${r.id}`} className="font-medium text-brand-700 hover:underline" onClick={(e) => e.stopPropagation()}>{r.name}</Link>
      ),
    },
    { key: 'total_calls', label: 'No of Calls', align: 'right', render: (r) => formatNumber(r.total_calls) },
    { key: 'days', label: 'No of Days', align: 'right', render: (r) => (r.days ? `${r.days} Days` : '—') },
    { key: 'completed_calls', label: 'Calls Completed', align: 'right', render: (r) => formatNumber(r.completed_calls) },
    { key: 'avg_duration_seconds', label: 'Avg Duration', align: 'right', sortValue: (r) => r.avg_duration_seconds ?? -1, render: (r) => formatDuration(r.avg_duration_seconds) },
    { key: 'pending_calls', label: 'Pending', align: 'right', render: (r) => formatNumber(r.pending_calls) },
    {
      key: 'status', label: 'Status', align: 'center',
      sortValue: (r) => STATUS[r.status]?.label ?? r.status,
      render: (r) => <Badge tone={STATUS[r.status]?.tone}>{STATUS[r.status]?.label ?? r.status}</Badge>,
    },
  ]

  return (
    <FillPage>
      {/* one row: title · search · create (search lives in the header so the table keeps its height) */}
      <Toolbar
        title="Campaigns"
        left={<SearchInput value={typed} onChange={setTyped} placeholder="Search by campaign name" label="Search by campaign name" />}
        right={<Button className="h-10" onClick={() => navigate('/campaigns/new')}>+ Create Campaign</Button>}
      />

      {notice && (
        <div className="mb-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900" role="status">✓ {notice}</div>
      )}

      <TableBox>
        {loading && !data && <TableSkeleton />}
        {error && <div className="p-4"><ErrorBox message="Could not load your campaigns." onRetry={reload} /></div>}
        {data && (data.count === 0 && search ? (
          <EmptyState
            title={`No campaign matches "${search}"`}
            text="Check the spelling, or search for part of the name."
            action={<Button variant="secondary" onClick={() => { setTyped(''); update({ q: '', page: 1 }) }}>Clear search</Button>}
          />
        ) : data.count === 0 ? (
          <EmptyState
            title="No campaigns yet"
            text="Create your first campaign: give it a name, upload a script and a list of contacts, and choose how to call them."
            action={<Button onClick={() => navigate('/campaigns/new')}>+ Create Campaign</Button>}
          />
        ) : (
          <>
            <div className={`min-h-0 flex-1 ${loading ? 'opacity-60 transition-opacity' : ''}`}>
              <SortableTable key={`${page}-${pageSize}-${search}`} scroll columns={columns} rows={data.results} caption="Campaigns" onRowClick={(r) => navigate(`/analytics/${r.id}`)} />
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
