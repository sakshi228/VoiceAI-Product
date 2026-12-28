// Shared building blocks. Every screen is made of these, so the look stays consistent:
// white cards on a very light blue page, blue for actions, light blue tints for secondary things.
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'

export function Card({ className = '', children, ...rest }) {
  return (
    <div className={`rounded-xl border border-brand-100 bg-white shadow-sm shadow-brand-100/40 ${className}`} {...rest}>
      {children}
    </div>
  )
}

/** Big page title like the wireframe ("Campaign Analytics"), optional subtitle and buttons on the right. */
export function PageHeader({ title, subtitle, actions, back }) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div>
        {back && (
          <Link to={back.to} className="mb-1 inline-block text-sm text-brand-700 hover:underline">
            ← {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

const BUTTON = {
  primary: 'bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-200 disabled:text-white',
  secondary: 'border border-brand-200 bg-white text-brand-700 hover:bg-brand-50 disabled:text-brand-300',
  ghost: 'text-brand-700 hover:bg-brand-50 disabled:text-brand-300',
}

export function Button({ variant = 'primary', className = '', as: As = 'button', ...rest }) {
  const props = As === 'button' ? { type: 'button', ...rest } : rest
  return (
    <As
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-medium transition-colors disabled:cursor-not-allowed ${BUTTON[variant]} ${className}`}
      {...props}
    />
  )
}

export function Badge({ tone = 'brand', children }) {
  const tones = {
    brand: 'bg-brand-50 text-brand-800 ring-brand-200',
    solid: 'bg-brand-600 text-white ring-brand-600',
    neutral: 'bg-slate-100 text-slate-700 ring-slate-200',
    danger: 'bg-red-50 text-red-800 ring-red-200',
  }
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${tones[tone]}`}>{children}</span>
}

/** Stat tile: label · big value · optional hint. */
export function StatCard({ label, value, hint, className = '', children }) {
  return (
    <Card className={`p-4 ${className}`}>
      <div className="text-sm text-slate-500">{label}</div>
      <div className="mt-2 text-2xl font-semibold text-slate-900">{value}</div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
      {children}
    </Card>
  )
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-slate-500" role="status">
      <span className="h-4 w-4 animate-spin rounded-full border-2 border-brand-200 border-t-brand-600" aria-hidden="true" />
      {label}
    </span>
  )
}

export function Skeleton({ className = '' }) {
  return <div className={`animate-pulse rounded bg-brand-50 ${className}`} aria-hidden="true" />
}

export function ErrorBox({ message = 'Something went wrong while loading this.', onRetry }) {
  return (
    <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800" role="alert">
      {message}{' '}
      {onRetry && (
        <button type="button" onClick={onRetry} className="font-medium underline">
          Try again
        </button>
      )}
    </div>
  )
}

export function EmptyState({ title, text, action }) {
  return (
    <div className="px-6 py-12 text-center">
      <div className="font-medium text-slate-800">{title}</div>
      {text && <p className="mx-auto mt-1 max-w-md text-sm text-slate-500">{text}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

/** On/off switch (used for Enable / Disable in the call schedule). */
export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${checked ? 'bg-brand-600' : 'bg-brand-100'}`}
    >
      <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-5' : 'translate-x-0.5'}`} />
    </button>
  )
}

/** A row of mutually exclusive buttons (period / stage pickers). */
export function Segmented({ options, value, onChange, label }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-10 items-center gap-1 rounded-xl bg-brand-50 p-1 ring-1 ring-brand-100">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={`h-8 rounded-lg px-3.5 text-sm font-medium transition-all ${value === o.value ? 'bg-brand-600 text-white shadow-sm shadow-brand-600/30' : 'text-slate-600 hover:bg-white hover:text-brand-700'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** A thin progress bar; the track is a lighter step of the same blue. */
export function Meter({ value, max = 100, label }) {
  const pct = max ? Math.min(100, (value / max) * 100) : 0
  return (
    <div className="h-2 w-full overflow-hidden rounded-full bg-brand-100" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
      <div className="h-full rounded-full bg-brand-600 transition-[width] duration-300" style={{ width: `${pct}%` }} />
    </div>
  )
}

/**
 * Table with clickable column headers to sort (the wireframe's ◇ icons).
 * columns: [{ key, label, align?, sortValue?(row), render?(row, index) }]
 */
export function SortableTable({ columns, rows, rowKey = 'id', initialSort, caption, onRowClick, scroll = false }) {
  const [sort, setSort] = useState(initialSort ?? null) // { key, dir: 'asc' | 'desc' }

  const sorted = useMemo(() => {
    if (!sort) return rows
    const col = columns.find((c) => c.key === sort.key)
    const get = col?.sortValue ?? ((r) => r[sort.key])
    return [...rows].sort((a, b) => {
      const x = get(a)
      const y = get(b)
      const cmp = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''))
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [rows, sort, columns])

  const toggle = (key) => setSort((s) => (s?.key === key ? { key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: 'asc' }))

  return (
    // scroll = true: the table fills its box and only the rows scroll; the header row stays put
    <div className={scroll ? 'h-full overflow-auto overscroll-contain' : 'overflow-x-auto'}>
      <table className="w-full text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-brand-200 bg-brand-50 text-brand-900">
            {columns.map((c) => {
              const active = sort?.key === c.key
              return (
                <th key={c.key} scope="col" aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} className={`px-4 py-2.5 font-medium ${scroll ? 'sticky top-0 z-[1] bg-brand-50 shadow-[inset_0_-1px_0_var(--color-brand-200)]' : ''} ${c.align === 'right' ? 'text-right' : c.align === 'center' ? 'text-center' : 'text-left'}`}>
                  {c.sortable === false ? (
                    c.label
                  ) : (
                    <button type="button" onClick={() => toggle(c.key)} className="inline-flex items-center gap-1 hover:text-brand-700">
                      {c.label}
                      <span aria-hidden="true" className={active ? 'text-brand-700' : 'text-brand-300'}>
                        {active ? (sort.dir === 'asc' ? '▲' : '▼') : '◇'}
                      </span>
                    </button>
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, i) => (
            <tr
              key={row[rowKey]}
              onClick={onRowClick ? () => onRowClick(row) : undefined}
              className={`border-b border-brand-50 last:border-0 ${i % 2 ? 'bg-brand-25' : 'bg-white'} ${onRowClick ? 'cursor-pointer hover:bg-brand-50' : ''}`}
            >
              {columns.map((c) => (
                <td key={c.key} className={`px-4 py-2.5 ${c.align === 'right' ? 'text-right tabular-nums' : c.align === 'center' ? 'text-center' : ''}`}>
                  {c.render ? c.render(row, i) : row[c.key]}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Table placeholder rows while loading. */
export function TableSkeleton({ rows = 6 }) {
  return (
    <div className="space-y-2 p-4">
      {Array.from({ length: rows }, (_, i) => (
        <Skeleton key={i} className="h-8 w-full" />
      ))}
    </div>
  )
}

/** Search box with a magnifier and a clear (×) button. */
export function SearchInput({ value, onChange, placeholder = 'Search…', label = 'Search' }) {
  return (
    <div className="relative w-full sm:w-80">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-brand-400" aria-hidden="true">
        <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="9" cy="9" r="6" /><path d="m14 14 4 4" strokeLinecap="round" /></svg>
      </span>
      <input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        className="h-10 w-full rounded-lg border border-brand-200 bg-white pl-9 pr-9 text-sm placeholder:text-slate-400 focus:border-brand-500 [&::-webkit-search-cancel-button]:hidden"
      />
      {value && (
        <button type="button" onClick={() => onChange('')} aria-label="Clear search"
          className="absolute inset-y-0 right-2 my-auto h-6 w-6 rounded-md text-slate-400 hover:bg-brand-50 hover:text-brand-700">
          ×
        </button>
      )}
    </div>
  )
}

export const PAGE_SIZES = [10, 20, 50, 100]

/** "Showing 1–10 of 34   Page 1 of 4 · (Previous) · Next · Rows per page [10▾]"  — Previous is hidden on page 1. */
export function Pagination({ page, pageSize, count, onPage, onPageSize, sizes = PAGE_SIZES }) {
  const pages = Math.max(1, Math.ceil(count / pageSize))
  const from = count ? (page - 1) * pageSize + 1 : 0
  const to = Math.min(count, page * pageSize)
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-brand-100 px-4 py-3 text-sm text-slate-500">
      <span aria-live="polite">Showing {from}–{to} of {count}</span>
      <div className="flex flex-wrap items-center gap-3">
        <span className="whitespace-nowrap tabular-nums">Page {page} of {pages}</span>
        {page > 1 && <Button variant="secondary" onClick={() => onPage(page - 1)}>Previous</Button>}
        <Button variant="secondary" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
        <label className="flex items-center gap-2">
          Rows per page
          <select value={pageSize} onChange={(e) => onPageSize(Number(e.target.value))}
            className="rounded-lg border border-brand-200 bg-white px-2 py-1.5 text-sm text-slate-700">
            {sizes.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
    </div>
  )
}

/**
 * A page that exactly fills the window under the top bar, so the page itself never scrolls:
 * put the scrolling part (e.g. a table) in a child with `min-h-0 flex-1`.
 * 6.5rem = top bar (4rem) + main padding (1rem top, 1.5rem bottom), see Layout.jsx.
 */
export function FillPage({ children }) {
  return <div className="flex h-[calc(100dvh-6.5rem-2px)] min-h-[26rem] flex-col">{children}</div>
}

/** Fixed-height table box: rows scroll inside, header row and pagination stay put. */
export function TableBox({ children }) {
  return <Card className="flex min-h-0 flex-1 flex-col overflow-hidden">{children}</Card>
}

/**
 * The control row at the top of every tab. No visible heading (the highlighted tab already says where you are):
 *   left  = what you're looking at (search box, campaign picker)
 *   right = actions and time filters (Create, Preview, 7/30/90 days)
 * The title is still given to screen readers and shown in the browser tab.
 */
export function Toolbar({ title, left, right }) {
  useEffect(() => {
    document.title = `${title} · Voice AI`
  }, [title])
  return (
    <>
      <h1 className="sr-only">{title}</h1>
      {(left || right) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-3">{left}</div>
          {right && <div className="flex flex-wrap items-center gap-3">{right}</div>}
        </div>
      )}
    </>
  )
}

/** "+ 20 −": a number with buttons that add or take away one. Hold Shift to step by 10.
 *  onChange(next, delta): use delta when several clicks can land before the next render. */
export function CountStepper({ value, onChange, min = 0, max = Infinity, disabled, label }) {
  const step = (dir) => (e) => {
    const by = e.shiftKey ? 10 : 1
    const next = Math.max(min, Math.min(max, value + dir * by))
    onChange(next, next - value)
  }
  const btn = 'grid h-7 w-7 place-items-center rounded-md border border-brand-200 bg-white text-base font-semibold leading-none text-brand-700 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-40'
  return (
    <span className="inline-flex items-center gap-2" role="group" aria-label={label}>
      <button type="button" className={btn} onClick={step(1)} disabled={disabled || value >= max} aria-label={`Add one call${label ? ` (${label})` : ''}`} title="Add a call (Shift: 10)">+</button>
      <span className="min-w-[2.5rem] text-center tabular-nums font-medium text-slate-900" aria-live="polite">{value}</span>
      <button type="button" className={btn} onClick={step(-1)} disabled={disabled || value <= min} aria-label={`Remove one call${label ? ` (${label})` : ''}`} title="Remove a call (Shift: 10)">−</button>
    </span>
  )
}
