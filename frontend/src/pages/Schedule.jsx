import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { api } from '../api/client'
import { Button, EmptyState, ErrorBox, FillPage, PAGE_SIZES, Pagination, SearchInput, SortableTable, TableBox, TableSkeleton, Toolbar } from '../components/ui'
import { formatHours } from '../lib/callingHours'
import { daysFromToday, formatDate, formatNumber } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const SEARCH_DELAY_MS = 300 // wait until the user pauses typing before asking the server

const startsIn = (ymd) => {
  const n = daysFromToday(ymd)
  return n <= 0 ? 'starts today' : n === 1 ? 'starts tomorrow' : `starts in ${n} days`
}

/** Campaigns that are launched but not calling yet, soonest first. Search + page size live in the URL (?q=&size=&page=). */
export default function Schedule() {
  const navigate = useNavigate()
  const notice = useLocation().state?.notice
  const [params, setParams] = useSearchParams()
  const search = params.get('q') ?? ''
  const pageSize = PAGE_SIZES.includes(Number(params.get('size'))) ? Number(params.get('size')) : 10
  const page = Math.max(1, Number(params.get('page')) || 1)
  const [typed, setTyped] = useState(search)

  const update = (changes) => {
    const next = new URLSearchParams(params)
    Object.entries(changes).forEach(([k, v]) => (v === '' || v == null || (k === 'page' && v === 1) || (k === 'size' && v === 10) ? next.delete(k) : next.set(k, String(v))))
    setParams(next, { replace: true })
  }

  // Debounce: only search after the user stops typing for a moment; always restart at page 1.
  useEffect(() => {
    if (typed.trim() === search) return undefined
    const t = setTimeout(() => update({ q: typed.trim(), page: 1 }), SEARCH_DELAY_MS)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [typed])

  const { data, error, loading, reload } = useAsync(
    () => api.listCampaigns(page, { status: 'scheduled', search, pageSize }),
    [page, search, pageSize],
  )

  // If the current page no longer exists (e.g. after a bigger page size), jump to the last page.
  useEffect(() => {
    if (data && page > 1 && data.results.length === 0 && data.count > 0) update({ page: Math.ceil(data.count / pageSize) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data])

  const columns = [
    {
      key: 'name', label: 'Campaign Name',
      render: (r) => (
        <div>
          <Link to={`/analytics/${r.id}`} className="font-medium text-brand-700 hover:underline">{r.name}</Link>
          <div className="text-xs text-slate-500">{formatNumber(r.total_calls)} contacts</div>
        </div>
      ),
    },
    {
      key: 'start_date', label: 'Start Date',
      render: (r) => (
        <div>
          <div>{formatDate(r.start_date)}</div>
          <div className="text-xs text-slate-500">{startsIn(r.start_date)}</div>
        </div>
      ),
    },
    { key: 'end_date', label: 'End Date', render: (r) => formatDate(r.end_date) },
    { key: 'start_time', label: 'Calling Hours', render: (r) => <span className="whitespace-nowrap">{formatHours(r.start_time, r.end_time)}</span> },
    {
      key: 'action', label: 'Schedule it Early?', sortable: false, align: 'right',
      render: (r) => (
        <Button variant="secondary" onClick={() => navigate(`/campaigns/${r.id}/reschedule`)} aria-label={`Schedule ${r.name} early`}>
          Schedule it early
        </Button>
      ),
    },
  ]

  return (
    // Fits the window: title, search and pagination stay visible; only the table rows scroll.
    <FillPage>
      {/* one row: title on the left, search on the right — no extra row above the table */}
      <Toolbar
        title="Schedule"
        left={<SearchInput value={typed} onChange={setTyped} placeholder="Search by campaign name" label="Search by campaign name" />}
      />

      {notice && (
        <div className="mb-4 rounded-lg border border-brand-200 bg-brand-50 px-4 py-3 text-sm text-brand-900" role="status">✓ {notice}</div>
      )}


      <TableBox>
        {loading && !data && <TableSkeleton rows={4} />}
        {error && <div className="p-4"><ErrorBox message="Could not load the schedule." onRetry={reload} /></div>}
        {data && (data.count === 0 ? (
          search ? (
            <EmptyState
              title={`No scheduled campaign matches "${search}"`}
              text="Check the spelling, or search for part of the name."
              action={<Button variant="secondary" onClick={() => { setTyped(''); update({ q: '', page: 1 }) }}>Clear search</Button>}
            />
          ) : (
            <EmptyState
              title="Nothing scheduled"
              text="Campaigns appear here after you launch them and before they start calling."
              action={<Button onClick={() => navigate('/campaigns/new')}>+ Create Campaign</Button>}
            />
          )
        ) : (
          <>
            <div className={`min-h-0 flex-1 ${loading ? 'opacity-60 transition-opacity' : ''}`}>
              <SortableTable key={`${page}-${pageSize}-${search}`} scroll columns={columns} rows={data.results} caption="Scheduled campaigns" initialSort={{ key: 'start_date', dir: 'asc' }} />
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
