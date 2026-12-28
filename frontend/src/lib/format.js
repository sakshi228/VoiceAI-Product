// Number / money / time formatting used on every screen. Indian formatting (₹, 1,00,000).
export const CURRENCY = '₹'
const LOCALE = 'en-IN'

export const formatNumber = (n) => (n == null ? '—' : Number(n).toLocaleString(LOCALE))

// Tiny AI costs (₹0.000045) show 2 significant digits so they never collapse to ₹0.00.
export function formatMoney(value, digits = 2) {
  if (value == null) return '—'
  const n = Number(value)
  if (n !== 0 && Math.abs(n) < 0.01) return `${CURRENCY}${n.toLocaleString(LOCALE, { maximumSignificantDigits: 2 })}`
  return `${CURRENCY}${n.toLocaleString(LOCALE, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

export function formatDuration(seconds) {
  if (seconds == null) return '—'
  const s = Math.round(seconds)
  const m = Math.floor(s / 60)
  return m ? `${m} min ${s % 60} sec` : `${s} sec`
}

export const formatMs = (ms) => (ms == null ? '—' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} sec` : `${Math.round(ms)} ms`)

export const formatPercent = (p) => (p == null ? '—' : `${Number.isInteger(Number(p)) ? p : Number(p).toFixed(1)}%`)

/** Today as YYYY-MM-DD in the user's own time zone (toISOString would give the UTC date). */
export const localToday = () => new Date().toLocaleDateString('en-CA')

/** Whole days from today until a YYYY-MM-DD date. */
export const daysFromToday = (ymd) => Math.round((Date.parse(ymd) - Date.parse(localToday())) / 86_400_000)

/** Format a YYYY-MM-DD date without time-zone shifts. */
export const formatDate = (ymd, opts = { day: 'numeric', month: 'short', year: 'numeric' }) =>
  ymd ? new Date(`${ymd}T00:00:00Z`).toLocaleDateString(LOCALE, { timeZone: 'UTC', ...opts }) : '—'

export const formatDay = (iso) => new Date(iso).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' })

export const formatDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(LOCALE, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

// Axis ticks: full under 10,000, compact above (10K, 1.2M).
export function formatCompact(n) {
  if (n >= 1e6) return `${+(n / 1e6).toFixed(1)}M`
  if (n >= 1e4) return `${+(n / 1e3).toFixed(1)}K`
  return formatNumber(n)
}

export const STAGE_LABELS = { stt: 'Speech-to-Text', llm: 'Language model', tts: 'Text-to-Speech' }

export const ERROR_LABELS = {
  no_answer: 'No answer',
  invalid_number: 'Invalid number',
  network: 'Network error',
  timeout: 'Timeout',
  stt_error: 'Speech-to-text error',
  tts_error: 'Text-to-speech error',
  llm_error: 'Language model error',
}

export const DIALERS = [
  { value: 'browser', label: 'Live in browser', hint: 'Talk to the bot yourself from this computer' },
  { value: 'twilio', label: 'Twilio', hint: 'Place real phone calls through Twilio' },
  { value: 'dialmio', label: 'Dialmio', hint: 'Place real phone calls through Dialmio' },
]
