// Small hand-made SVG charts (no chart library). All colours come from ONE blue family.
// Palettes below were checked with the data-viz validator (ordinal ramp: one hue,
// clearly separated light→dark steps, lightest step still visible on white).
// Colour is never the only cue: every chart with 2+ series has a legend, and every
// chart can be switched to a table.
import { useEffect, useRef, useState } from 'react'
import { formatCompact } from '../lib/format'

export const BLUES = {
  1: ['#2370cd'],
  2: ['#1757ac', '#84b9f3'],
  3: ['#0e3d7e', '#2370cd', '#84b9f3'],
  4: ['#0e3d7e', '#1b64be', '#519ced', '#84b9f3'],
}
export const blues = (n) => BLUES[Math.min(Math.max(n, 1), 4)]

const GRID = '#e8eef8' // hairline grid, one step off the white surface
const INK_2 = '#64748b' // secondary text (axis ticks)

function niceMax(v) {
  if (!v || v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  const n = v / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

/** Measure the real width of the chart box, so 1 SVG unit = 1 screen pixel (text stays 11px). */
function useWidth(ref, fallback = 480) {
  const [width, setWidth] = useState(fallback)
  useEffect(() => {
    if (!ref.current) return undefined
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(200, Math.round(entry.contentRect.width))))
    ro.observe(ref.current)
    return () => ro.disconnect()
  }, [ref])
  return width
}

/** Axis range that fits the data (lines don't need to start at zero; bars always do). */
function niceRange(values, fromZero) {
  const hi = Math.max(0, ...values)
  const lo = fromZero ? 0 : Math.min(...values)
  const step = niceMax((hi - lo || hi || 1) / 4)
  const y0 = fromZero ? 0 : Math.max(0, Math.floor(lo / step) * step)
  const y1 = Math.max(y0 + step, Math.ceil(hi / step) * step)
  const ticks = []
  for (let t = y0; t <= y1 + step / 2; t += step) ticks.push(t)
  return { y0, y1, ticks }
}

/** Every nth x-axis label plus the last one, but never a label crowding the last. */
const showTick = (i, n, every) => i === n - 1 || (i % every === 0 && n - 1 - i >= every)

/* ---------------------------------------------------------------- tooltip */
function useTooltip() {
  const box = useRef(null)
  const [tip, setTip] = useState(null) // { x, y, content }
  const show = (event, content) => {
    const r = box.current.getBoundingClientRect()
    setTip({ x: event.clientX - r.left, y: event.clientY - r.top, content })
  }
  const hide = () => setTip(null)
  const node = tip && (
    <div
      className="pointer-events-none absolute z-10 min-w-28 whitespace-nowrap -translate-x-1/2 -translate-y-full rounded-lg border border-brand-100 bg-white px-3 py-2 text-xs text-slate-700 shadow-lg"
      style={{ left: tip.x, top: tip.y - 12 }}
      role="tooltip"
    >
      {tip.content}
    </div>
  )
  return { box, show, hide, node }
}

const TipRow = ({ color, label, value }) => (
  <div className="flex items-center justify-between gap-4">
    <span className="flex items-center gap-1.5">
      {color && <span className="h-2.5 w-2.5 rounded-sm" style={{ background: color }} />}
      {label}
    </span>
    <span className="font-medium tabular-nums text-slate-900">{value}</span>
  </div>
)

export function Legend({ items }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
      {items.map((it) => (
        <li key={it.label} className="flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: it.color }} aria-hidden="true" />
          {it.label}
          {it.value != null && <span className="font-medium text-slate-900">{it.value}</span>}
        </li>
      ))}
    </ul>
  )
}

/* ---------------------------------------------------------------- card with chart/table switch */
export function ChartCard({ title, subtitle, table, children, className = '' }) {
  const [asTable, setAsTable] = useState(false)
  return (
    <div className={`rounded-xl border border-brand-100 bg-white p-4 shadow-sm shadow-brand-100/40 ${className}`}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h3 className="font-medium text-slate-900">{title}</h3>
          {subtitle && <p className="text-xs text-slate-500">{subtitle}</p>}
        </div>
        {table && (
          <button type="button" onClick={() => setAsTable((v) => !v)} className="shrink-0 rounded-md px-2 py-1 text-xs text-brand-700 hover:bg-brand-50">
            {asTable ? 'Show chart' : 'Show table'}
          </button>
        )}
      </div>
      {asTable && table ? <DataTable {...table} /> : children}
    </div>
  )
}

function DataTable({ columns, rows }) {
  return (
    <table className="w-full text-sm">
      <thead>
        <tr className="bg-brand-50 text-left text-brand-900">
          {columns.map((c) => (
            <th key={c.key} className={`px-3 py-1.5 font-medium ${c.align === 'right' ? 'text-right' : ''}`}>{c.label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((r, i) => (
          <tr key={i} className="border-b border-brand-50 last:border-0">
            {columns.map((c) => (
              <td key={c.key} className={`px-3 py-1.5 ${c.align === 'right' ? 'text-right tabular-nums' : ''}`}>{r[c.key]}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

/* ---------------------------------------------------------------- line chart */
/**
 * data:   [{ label: 'Dec 1', <seriesKey>: number, ... }]
 * series: [{ key, label }]   colours are assigned in order from BLUES
 */
export function LineChart({ data, series, format = formatCompact, height = 200, ariaLabel }) {
  const tt = useTooltip()
  const W = useWidth(tt.box)
  const H = height
  const m = { l: 52, r: 16, t: 16, b: 28 }
  const colors = blues(series.length)
  const { y0, y1, ticks } = niceRange(data.flatMap((d) => series.map((s) => d[s.key] ?? 0)), false)
  const x = (i) => m.l + (data.length <= 1 ? 0 : (i * (W - m.l - m.r)) / (data.length - 1))
  const y = (v) => H - m.b - ((v - y0) / (y1 - y0)) * (H - m.t - m.b)
  const [hover, setHover] = useState(null)

  const onMove = (e) => {
    const svg = e.currentTarget.ownerSVGElement ?? e.currentTarget
    const r = svg.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * W
    const i = Math.max(0, Math.min(data.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (data.length - 1))))
    setHover(i)
    tt.show(e, (
      <>
        <div className="mb-1 font-medium text-slate-900">{data[i].label}</div>
        {series.map((s, k) => <TipRow key={s.key} color={colors[k]} label={s.label} value={format(data[i][s.key])} />)}
      </>
    ))
  }

  if (!data.length) return <div ref={tt.box}><p className="py-10 text-center text-sm text-slate-500">No data for this period yet.</p></div>
  const last = data.length - 1
  return (
    <div ref={tt.box} className="relative">
      {series.length > 1 && <div className="mb-2"><Legend items={series.map((s, k) => ({ label: s.label, color: colors[k] }))} /></div>}
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={ariaLabel}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" />
            <text x={m.l - 6} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize="11" fill={INK_2}>{format(t)}</text>
          </g>
        ))}
        {data.map((d, i) => (
          showTick(i, data.length, Math.max(1, Math.ceil(data.length / Math.floor((W - m.l) / 56)))) && (
            <text key={i} x={x(i)} y={H - 8} textAnchor="middle" fontSize="11" fill={INK_2}>{d.label}</text>
          )
        ))}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={H - m.b} stroke="#bfd4f2" strokeWidth="1" />}
        {series.map((s, k) => (
          <g key={s.key}>
            <polyline fill="none" stroke={colors[k]} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
              points={data.map((d, i) => `${x(i)},${y(d[s.key] ?? 0)}`).join(' ')} />
            <circle cx={x(last)} cy={y(data[last][s.key] ?? 0)} r="4" fill={colors[k]} stroke="#fff" strokeWidth="2" />
            {hover != null && <circle cx={x(hover)} cy={y(data[hover][s.key] ?? 0)} r="4.5" fill={colors[k]} stroke="#fff" strokeWidth="2" />}
          </g>
        ))}
        {series.length === 1 && (
          // end value goes on the side AWAY from the incoming line, so they never overlap
          <text x={x(last) - 8} y={y(data[last][series[0].key] ?? 0) + ((data[last - 1]?.[series[0].key] ?? 0) > (data[last][series[0].key] ?? 0) ? 18 : -10)} textAnchor="end" fontSize="11" fontWeight="600" fill="#0f172a">
            {format(data[last][series[0].key])}
          </text>
        )}
        <rect x={m.l} y={m.t} width={W - m.l - m.r} height={H - m.t - m.b} fill="transparent"
          onMouseMove={onMove} onMouseLeave={() => { setHover(null); tt.hide() }} />
      </svg>
      {tt.node}
    </div>
  )
}

/* ---------------------------------------------------------------- vertical (grouped) bar chart */
export function BarChart({ data, series, format = formatCompact, height = 200, ariaLabel }) {
  const tt = useTooltip()
  const W = useWidth(tt.box)
  const H = height
  const m = { l: 48, r: 12, t: 18, b: 28 }
  const colors = blues(series.length)
  const { y1: max, ticks } = niceRange(data.flatMap((d) => series.map((s) => d[s.key] ?? 0)), true)
  const band = (W - m.l - m.r) / Math.max(1, data.length)
  const barW = Math.min(24, (band * 0.7 - 2 * (series.length - 1)) / series.length)
  const y = (v) => H - m.b - (v / max) * (H - m.t - m.b)
  const everyNth = Math.max(1, Math.ceil(data.length / Math.floor((W - m.l) / 48)))

  if (!data.length) return <div ref={tt.box}><p className="py-10 text-center text-sm text-slate-500">No data for this period yet.</p></div>
  const maxIndex = data.reduce((best, d, i) => ((d[series[0].key] ?? 0) > (data[best][series[0].key] ?? 0) ? i : best), 0)
  return (
    <div ref={tt.box} className="relative">
      {series.length > 1 && <div className="mb-2"><Legend items={series.map((s, k) => ({ label: s.label, color: colors[k] }))} /></div>}
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block max-w-full" role="img" aria-label={ariaLabel}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={m.l} x2={W - m.r} y1={y(t)} y2={y(t)} stroke={GRID} strokeWidth="1" />
            <text x={m.l - 6} y={y(t)} textAnchor="end" dominantBaseline="middle" fontSize="11" fill={INK_2}>{format(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const groupW = series.length * barW + (series.length - 1) * 2
          const x0 = m.l + i * band + (band - groupW) / 2
          return (
            <g key={i}>
              {showTick(i, data.length, everyNth) && <text x={m.l + i * band + band / 2} y={H - 8} textAnchor="middle" fontSize="11" fill={INK_2}>{d.label}</text>}
              {series.map((s, k) => {
                const v = d[s.key] ?? 0
                const top = y(v)
                const h = H - m.b - top
                const bx = x0 + k * (barW + 2)
                const r = Math.min(4, h)
                // 4px rounded data-end, square at the baseline
                const path = `M${bx},${H - m.b} V${top + r} Q${bx},${top} ${bx + r},${top} H${bx + barW - r} Q${bx + barW},${top} ${bx + barW},${top + r} V${H - m.b} Z`
                return <path key={s.key} d={path} fill={colors[k]} />
              })}
              {/* one hover target per group, bigger than the bars */}
              <rect x={m.l + i * band} y={m.t} width={band} height={H - m.t - m.b} fill="transparent"
                onMouseMove={(e) => tt.show(e, (
                  <>
                    <div className="mb-1 font-medium text-slate-900">{d.label}</div>
                    {series.map((s2, k2) => <TipRow key={s2.key} color={colors[k2]} label={s2.label} value={format(d[s2.key])} />)}
                  </>
                ))}
                onMouseLeave={tt.hide} />
              {series.length === 1 && i === maxIndex && (
                <text x={x0 + barW / 2} y={y(d[series[0].key] ?? 0) - 5} textAnchor="middle" fontSize="10" fontWeight="600" fill="#0f172a">
                  {format(d[series[0].key])}
                </text>
              )}
            </g>
          )
        })}
      </svg>
      {tt.node}
    </div>
  )
}

/* ---------------------------------------------------------------- donut / pie */
function arcPath(cx, cy, r, r0, a0, a1) {
  if (a1 - a0 >= Math.PI * 2) a1 = a0 + Math.PI * 2 - 0.0001
  const large = a1 - a0 > Math.PI ? 1 : 0
  const pt = (rr, a) => [cx + rr * Math.cos(a), cy + rr * Math.sin(a)]
  const [x0, y0] = pt(r, a0)
  const [x1, y1] = pt(r, a1)
  if (r0 <= 0) return `M${cx},${cy} L${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} Z`
  const [x2, y2] = pt(r0, a1)
  const [x3, y3] = pt(r0, a0)
  return `M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} A${r0},${r0} 0 ${large} 0 ${x3},${y3} Z`
}

/**
 * slices: [{ label, value }]  (max 4 — fold the rest into "Other" before passing them in)
 * pie = true draws a full pie (wireframe "Lead / Not Lead"); otherwise a donut with the total in the middle.
 */
export function DonutChart({ slices, pie = false, size = 140, centerLabel, format = (v) => v.toLocaleString('en-IN'), ariaLabel, legend = 'right' }) {
  const colors = blues(slices.length)
  const total = slices.reduce((s, x) => s + x.value, 0)
  const r = size / 2 - 2
  const r0 = pie ? 0 : r * 0.62
  const tt = useTooltip()
  let angle = -Math.PI / 2

  return (
    <div ref={tt.box} className={`relative flex items-center gap-4 ${legend === 'below' ? 'flex-col' : 'flex-wrap'}`}>
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={ariaLabel} className="shrink-0">
        {total === 0 ? (
          <circle cx={size / 2} cy={size / 2} r={r - (pie ? 0 : (r - r0) / 2)} fill={pie ? '#eff6ff' : 'none'} stroke="#dbeafe" strokeWidth={pie ? 0 : r - r0} />
        ) : (
          slices.map((s, i) => {
            const a0 = angle
            const a1 = angle + (s.value / total) * Math.PI * 2
            angle = a1
            if (s.value === 0) return null
            return (
              <path key={s.label} d={arcPath(size / 2, size / 2, r, r0, a0, a1)} fill={colors[i]} stroke="#fff" strokeWidth="2"
                onMouseMove={(e) => tt.show(e, <TipRow color={colors[i]} label={s.label} value={`${format(s.value)} (${Math.round((s.value / total) * 100)}%)`} />)}
                onMouseLeave={tt.hide} />
            )
          })
        )}
        {!pie && (
          <>
            <text x={size / 2} y={size / 2 - 4} textAnchor="middle" fontSize="18" fontWeight="600" fill="#0f172a">{format(total)}</text>
            <text x={size / 2} y={size / 2 + 14} textAnchor="middle" fontSize="11" fill={INK_2}>{centerLabel ?? 'Total'}</text>
          </>
        )}
      </svg>
      <ul className="min-w-0 flex-1 space-y-1.5 text-sm">
        {slices.map((s, i) => (
          <li key={s.label} className="flex items-center justify-between gap-3">
            <span className="flex min-w-0 items-center gap-2 text-slate-600">
              <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: colors[i] }} aria-hidden="true" />
              <span className="truncate">{s.label}</span>
            </span>
            <span className="font-medium tabular-nums text-slate-900">{format(s.value)}</span>
          </li>
        ))}
      </ul>
      {tt.node}
    </div>
  )
}

/** Fold a long list into the top `keep` items + "Other" so a one-hue donut stays readable. */
export function topWithOther(items, keep = 3) {
  const sorted = [...items].sort((a, b) => b.value - a.value)
  if (sorted.length <= keep + 1) return sorted
  const rest = sorted.slice(keep).reduce((s, x) => s + x.value, 0)
  return [...sorted.slice(0, keep), { label: 'Other', value: rest }]
}

/* ---------------------------------------------------------------- horizontal bars (rankings) */
/** rows: [{ label, value, note? }]  single series, value written at the bar tip. */
export function HBarChart({ rows, format = (v) => v, ariaLabel }) {
  const max = Math.max(0, ...rows.map((r) => r.value ?? 0)) || 1
  const tt = useTooltip()
  return (
    <div ref={tt.box} className="relative space-y-2.5" role="img" aria-label={ariaLabel}>
      {rows.map((r) => (
        <div key={r.label} className="grid grid-cols-[minmax(7rem,11rem)_1fr] items-center gap-3 text-sm"
          onMouseMove={(e) => tt.show(e, (
            <>
              <div className="mb-1 font-medium text-slate-900">{r.label}</div>
              <TipRow label="Typical (p50)" value={format(r.value)} />
              {r.note && <div className="mt-1 text-slate-500">{r.note}</div>}
            </>
          ))}
          onMouseLeave={tt.hide}>
          <span className="truncate text-slate-600">{r.label}</span>
          <div className="flex items-center gap-2">
            <div className="h-5 rounded-r bg-[#2370cd]" style={{ width: `${Math.max(2, ((r.value ?? 0) / max) * 85)}%` }} />
            <span className="shrink-0 text-xs font-medium tabular-nums text-slate-900">{format(r.value)}</span>
          </div>
        </div>
      ))}
      {tt.node}
    </div>
  )
}
