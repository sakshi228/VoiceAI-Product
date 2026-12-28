// Fake backend so every screen works before Django does. Same response shapes as the real
// endpoints (docs/backend-guide), same cost formulas, same validation messages.
// Delays are on purpose: they show the real loading states a user will see.
import { ApiError } from './errors'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const DAY = 86_400_000
const iso = (t) => new Date(t).toISOString()
const isoDate = (t) => iso(t).slice(0, 10)

// Deterministic random numbers, so the demo data is the same on every reload.
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const percentile = (values, pct) => {
  if (!values.length) return null
  const s = [...values].sort((a, b) => a - b)
  return s[Math.max(1, Math.ceil((pct / 100) * s.length)) - 1]
}
const avg = (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : null)
const r6 = (n) => Math.round(n * 1e6) / 1e6

/* ================================================================ campaigns */
const WIREFRAME = [
  ['Insurance Lead Generation', 500, 15, 150, true],
  ['Customer Feedback', 350, 30, 105, false],
  ['Loan Eligibility', 750, 45, 190, true],
  ['Product Promotion', 600, 60, 135, true],
  ['Policy Renewal', 400, 15, 110, false],
  ['Customer Onboarding', 900, 30, 160, true],
  ['Payment Reminder', 260, 45, 200, false],
  ['Health Insurance', 1200, 60, 175, true],
  ['Service Follow Up', 550, 15, 95, false],
  ['Credit Card Offer', 800, 30, 140, true],
]
const STATUSES = ['running', 'completed', 'running', 'scheduled', 'completed', 'running', 'completed', 'running', 'completed', 'scheduled']

const now = Date.now()
const campaigns = WIREFRAME.map(([name, calls, days, avgSec, leadHeavy], i) => {
  const status = STATUSES[i]
  const start = status === 'scheduled' ? now + (i === 3 ? 6 : 13) * DAY : now - (i + 2) * 3 * DAY
  const done = status === 'scheduled' ? 0 : status === 'completed' ? 0.8 : 0.62
  const completed = Math.round(calls * done)
  return {
    id: i + 1, name, status, dialer: i % 2 ? 'twilio' : 'dialmio',
    start_date: isoDate(start), end_date: isoDate(start + (days - 1) * DAY), days,
    start_time: '10:00', end_time: '18:00',
    max_concurrent_calls: 5, created_at: iso(now - (i + 2) * 3 * DAY - DAY), // keeps the wireframe order in the list,
    total_calls: calls,
    completed_calls: completed,
    pending_calls: status === 'completed' ? 0 : calls - completed - Math.round(calls * (status === 'scheduled' ? 0 : 0.18)),
    lead_count: Math.round(completed * (leadHeavy ? 0.3 : 0.08)),
    avg_duration_seconds: status === 'scheduled' ? null : avgSec,
  }
})
// More upcoming campaigns, so the Schedule tab has enough rows to search and page through.
;[
  'Diwali Offer', 'Home Loan Top-up', 'Car Insurance Renewal', 'Gold Loan', 'Mutual Fund SIP', 'Term Plan',
  'Credit Card Upgrade', 'Personal Loan', 'Travel Insurance', 'Fixed Deposit',
].forEach((theme, t) => {
  ;['Mumbai', 'Pune'].forEach((city, k) => {
    const n = campaigns.length + 1
    const start = now + (3 + t * 3 + k) * DAY
    const days = 10 + ((t + k) % 3) * 5
    const calls = 200 + ((t * 7 + k * 3) % 9) * 50
    campaigns.push({
      id: n, name: `${theme} – ${city}`, status: 'scheduled', dialer: k ? 'dialmio' : 'twilio',
      start_date: isoDate(start), end_date: isoDate(start + (days - 1) * DAY), days,
      start_time: k ? '09:30' : '11:00', end_time: k ? '17:30' : '19:00',
      max_concurrent_calls: 5, created_at: iso(now - (40 + t * 2 + k) * DAY), // older than the wireframe rows
      total_calls: calls, completed_calls: 0, pending_calls: calls, lead_count: 0, avg_duration_seconds: null,
    })
  })
})

const wizard = {} // per new campaign: { script, contacts, schedule: [] }
let nextRowId = 1

function findCampaign(id) {
  const c = campaigns.find((x) => x.id === Number(id))
  if (!c) throw new ApiError(404, { detail: 'Not found.' })
  return c
}
const publicCampaign = (c) => ({ ...c })

const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')

function sampleScript(name) {
  return `CALL SCRIPT — ${name}

1. Opening
Bot: Namaste! This is Priya calling from ACME Financial Services. Am I speaking with {name}?
• Right person → continue.
• Wrong person → apologise, thank them and end the call.

2. Purpose of the call
Bot: I'm calling about our ${name} offer. It takes less than two minutes — is this a good time?
• "Yes" → go to 3.
• "Busy" → ask for a better time, note it, end politely.

3. Qualifying questions
• Are you currently using a similar product?
• What matters most to you: price, speed or service?
• Would you like the details on WhatsApp or by email?

4. Handling objections
• "How much does it cost?" → Plans start at ₹499 a month, with no joining fee.
• "I'm not interested." → No problem. May I ask what would make it useful for you?
• "Is this a scam?" → We never ask for OTPs, card numbers or passwords. You can verify us on our website.

5. Closing
Bot: Thank you, {name}. I've noted your interest; an advisor will call you within 24 hours.

Rules for the bot
• Never ask for OTPs, card numbers, PINs or passwords.
• Reply in the customer's language (Hindi or English).
• Keep every reply under two sentences.
• If the customer asks to stop calling, apologise and mark them "do not call".`
}

const FIRST = ['Asha', 'Vikram', 'Neha', 'Rahul', 'Priya', 'Arjun', 'Sneha', 'Karan', 'Pooja', 'Rohit', 'Anjali', 'Sanjay']
const LAST = ['Rao', 'Shah', 'Patil', 'Iyer', 'Gupta', 'Nair', 'Desai', 'Kulkarni', 'Mehta', 'Joshi']
const CITIES = ['Pune', 'Mumbai', 'Nashik', 'Nagpur', 'Thane']
const contactAt = (c, i) => ({
  id: c.id * 100_000 + i + 1, campaign: c.id,
  name: `${FIRST[(i * 7 + c.id) % FIRST.length]} ${LAST[(i * 3 + c.id) % LAST.length]}`,
  phone: `+919${String(810_000_000 + c.id * 1_000 + i).slice(-9)}`,
  extra: { city: CITIES[(i + c.id) % CITIES.length] },
  status: c.status === 'completed' || i < c.completed_calls ? 'called' : 'pending',
  created_at: c.created_at,
})

/** Per-campaign data the list endpoint doesn't carry (script, contacts, schedule). */
function stateOf(id) {
  const c = findCampaign(id)
  if (!wizard[c.id]) {
    const content = sampleScript(c.name)
    wizard[c.id] = {
      script: true,
      scriptFile: { name: `${slug(c.name)}_script.txt`, size: new Blob([content]).size, uploaded_at: c.created_at, content },
      contacts: c.total_calls,
      contactRows: null, // null = generate on the fly with contactAt()
      schedule: [],
    }
  }
  return wizard[c.id]
}
const DIALER_LABELS = { browser: 'Live in browser', twilio: 'Twilio', dialmio: 'Dialmio' }
const LOCKED = ['running', 'completed']

/* ================================================================ AI models (mirror of backend/config/ai_models.yaml) */
const MODELS = {
  stt: [
    { id: 'fake/stt-fast', label: 'Test voice listener (fast)', unit: 'per_audio_minute', input: 0.008, output: 0, first: 120, step: 40 },
    { id: 'fake/stt-slow', label: 'Test voice listener (slow)', unit: 'per_audio_minute', input: 0.004, output: 0, first: 300, step: 40 },
  ],
  llm: [
    { id: 'fake/llm-fast', label: 'Test brain (fast, cheap)', unit: 'per_1m_tokens', input: 0.15, output: 0.6, first: 250, step: 15 },
    { id: 'fake/llm-big', label: 'Test brain (slow, expensive)', unit: 'per_1m_tokens', input: 2.5, output: 10, first: 700, step: 25 },
  ],
  tts: [
    { id: 'fake/tts-fast', label: 'Test voice speaker (fast)', unit: 'per_1k_chars', input: 0.03, output: 0, first: 150, step: 30 },
    { id: 'fake/tts-slow', label: 'Test voice speaker (slow)', unit: 'per_1k_chars', input: 0.015, output: 0, first: 350, step: 30 },
  ],
}
function cost(m, inp, out = 0) {
  if (m.unit === 'per_1m_tokens') return r6((inp / 1e6) * m.input + (out / 1e6) * m.output)
  if (m.unit === 'per_audio_minute') return r6((inp / 60) * m.input)
  return r6((inp / 1000) * m.input)
}
const split = (id) => ({ provider: id.split('/')[0], model_name: id.split('/')[1] })

/* ================================================================ conversations (generated once) */
const USER_LINES = ['Hello, who is this?', 'I am interested in a loan', 'What is the premium per month?', 'Can you call me tomorrow?', 'How long does approval take?', 'Not interested, thanks']
const BOT_LINES = [
  'Hi! I am calling from ACME Insurance about a plan that could save you money. Is now a good time?',
  'Great. The plan starts at 499 rupees a month and covers your whole family.',
  'Approval usually takes two working days once we have your documents.',
  'Of course. I will schedule a call for tomorrow morning. Thank you for your time!',
]

const conversations = []
{
  const rand = rng(42)
  const pick = (list) => list[Math.floor(rand() * list.length)]
  const jitter = () => 0.85 + rand() * 0.3
  for (let id = 1; id <= 40; id++) {
    const [stt, llm, tts] = [pick(MODELS.stt), pick(MODELS.llm), pick(MODELS.tts)]
    const source = id % 3 === 0 ? 'browser' : 'dialer'
    const started = now - id * 3.7 * 3_600_000
    const nTurns = 2 + Math.floor(rand() * 3)
    const turns = []
    let history = 40
    for (let t = 0; t < nTurns; t++) {
      const user = t === 0 ? USER_LINES[0] : pick(USER_LINES.slice(1))
      const reply = BOT_LINES[Math.min(t, BOT_LINES.length - 1)]
      const audio = 1.5 + rand() * 3.5
      const sttFirst = Math.round(stt.first * jitter())
      const sttTotal = sttFirst + stt.step * user.split(' ').length
      const outTok = Math.round(reply.split(' ').length * 1.3)
      history += Math.round(user.split(' ').length * 1.3)
      const llmFirst = Math.round(llm.first * jitter())
      const llmTotal = llmFirst + llm.step * outTok
      const ttsFirst = Math.round(tts.first * jitter())
      const ttsTotal = ttsFirst + tts.step * Math.max(1, Math.floor(reply.length / 40))
      const metric = (stage, m, inp, out, first, total, idx) => ({
        id: id * 100 + t * 3 + idx, stage, ...split(m.id), input_units: inp.toFixed(3), output_units: out.toFixed(3),
        first_token_ms: first, total_ms: total, cost: cost(m, inp, out).toFixed(6), error: '',
      })
      const metrics = [
        metric('stt', stt, audio, user.length, sttFirst, sttTotal, 0),
        metric('llm', llm, history, outTok, llmFirst, llmTotal, 1),
        metric('tts', tts, reply.length, reply.length / 15, ttsFirst, ttsTotal, 2),
      ]
      history += outTok
      turns.push({
        id: id * 100 + t, index: t + 1, user_text: user, assistant_text: reply,
        e2e_latency_ms: sttTotal + llmTotal + ttsFirst, created_at: iso(started + t * 20_000), metrics,
      })
    }
    const total = turns.flatMap((t) => t.metrics).reduce((s, m) => s + Number(m.cost), 0)
    conversations.push({
      id, campaign: source === 'dialer' ? (id % 6) + 1 : null, call: source === 'dialer' ? 1000 + id : null, source,
      stt_model: stt.id, llm_model: llm.id, tts_model: tts.id,
      started_at: iso(started), ended_at: id === 1 ? null : iso(started + nTurns * 20_000),
      end_reason: id === 1 ? '' : id % 7 === 0 ? 'user_hung_up' : 'completed',
      total_cost: r6(total).toFixed(6), turn_count: nTurns, turns,
    })
  }
}
const listRow = ({ turns, ...rest }) => rest // eslint-disable-line no-unused-vars

function personaReply(message) {
  const m = message.toLowerCase()
  if (/price|cost|premium|much|kitna/.test(m)) return 'Our plan starts at 499 rupees a month, with no joining fee. Would you like me to send you the details?'
  if (/not interested|no thanks|nahi/.test(m)) return 'No problem at all. May I ask what would make it useful for you?'
  if (/busy|later|call back/.test(m)) return 'Of course. When would be a better time to call you?'
  if (/scam|fraud|fake/.test(m)) return 'We never ask for OTPs, card numbers or passwords. You can verify us on our website.'
  if (/stop calling|do not call|don't call/.test(m)) return "I'm sorry for the trouble. I've marked you as do not call. Goodbye!"
  if (/^\s*(hi|hello|hey|namaste)\b/.test(m)) return 'Namaste! This is Priya from ACME Financial Services. Is this a good time to talk for two minutes?'
  if (/\b(yes|sure|okay|ok|haan|go ahead)\b/.test(m)) return 'Great! Are you currently using a similar product?'
  return 'Thanks for sharing that. Would you like the details on WhatsApp or by email?'
}

/* ================================================================ the API */
export const api = {
  /* ---------- campaigns */
  /** Same query params as the backend: ?page= &page_size= (max 100) &status= &search= (name contains, any case). */
  async listCampaigns(page = 1, { status, search, pageSize = 10 } = {}) {
    await sleep(350)
    const q = (search ?? '').trim().toLowerCase()
    const rows = campaigns
      .filter((c) => (!status || c.status === status) && (!q || c.name.toLowerCase().includes(q)))
      .sort((a, b) => (status === 'scheduled' ? a.start_date.localeCompare(b.start_date) || a.id - b.id : b.created_at.localeCompare(a.created_at)))
    const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
    return {
      count: rows.length,
      next: page * size < rows.length ? `?page=${page + 1}` : null,
      previous: page > 1 ? `?page=${page - 1}` : null,
      results: rows.slice((page - 1) * size, page * size).map(publicCampaign),
    }
  },

  async getCampaign(id) {
    await sleep(150)
    return publicCampaign(findCampaign(id))
  },

  async createCampaign({ name }) {
    await sleep(300)
    if (!name?.trim()) throw new ApiError(400, { name: ['This field may not be blank.'] })
    const c = {
      id: Math.max(...campaigns.map((x) => x.id)) + 1, name: name.trim(), status: 'draft', dialer: '',
      start_date: null, end_date: null, days: null, start_time: null, end_time: null, max_concurrent_calls: 5, created_at: iso(Date.now()),
      total_calls: 0, completed_calls: 0, pending_calls: 0, lead_count: 0, avg_duration_seconds: null,
    }
    campaigns.push(c)
    wizard[c.id] = { script: false, scriptFile: null, contacts: 0, contactRows: [], schedule: [] }
    return publicCampaign(c)
  },

  async updateCampaign(id, data) {
    await sleep(250)
    const c = findCampaign(id)
    if (c.status !== 'draft' && ['start_date', 'end_date', 'start_time', 'end_time'].some((k) => k in data)) {
      throw new ApiError(400, { start_date: ["A launched campaign's dates and hours change through 'Schedule it early'."] })
    }
    if (LOCKED.includes(c.status) && 'dialer' in data) throw new ApiError(400, { dialer: ["The dialer can't change once calling has started."] })
    const next = { ...c, ...data }
    for (const k of ['start_time', 'end_time']) {
      if (k in data && data[k] !== null && !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(data[k])) throw new ApiError(400, { [k]: ['Enter a time like 09:30.'] })
    }
    if (next.start_time && next.end_time && next.end_time <= next.start_time) {
      throw new ApiError(400, { end_time: ['End time must be after the start time.'] })
    }
    if (next.start_date && next.end_date && next.end_date < next.start_date) {
      throw new ApiError(400, { end_date: ['End date must be on or after the start date.'] })
    }
    if (next.start_date && next.end_date) next.days = Math.round((Date.parse(next.end_date) - Date.parse(next.start_date)) / DAY) + 1
    Object.assign(c, next)
    return publicCampaign(c)
  },

  async uploadScript(id, file, onProgress = () => {}) {
    for (let p = 0; p <= 100; p += 20) {
      onProgress(p)
      await sleep(150)
    }
    const c = findCampaign(id)
    if (LOCKED.includes(c.status)) throw new ApiError(400, { detail: "The script can't be changed once calling has started." })
    const isText = /\.(txt|md|json)$/i.test(file.name)
    const w = stateOf(id)
    w.script = true
    w.scriptFile = { name: file.name, size: file.size, uploaded_at: iso(Date.now()), content: isText ? await file.text() : '' }
    return { id: 1, campaign: Number(id), file: `/media/scripts/${file.name}`, content: w.scriptFile.content, uploaded_at: w.scriptFile.uploaded_at }
  },

  async preparePersona(id) {
    await sleep(1500) // pretend the backend needs a moment
    if (!wizard[id]?.script) throw new ApiError(409, { status: 'error', detail: 'Upload a script first.' })
    return { status: 'ready', detail: '' }
  },

  async chatPersona(_id, message) {
    await sleep(900)
    return { reply: personaReply(message) }
  },

  /** Streams the reply word by word with the active (fake) LLM's timing, so first-token time is measurable. */
  async *streamPersona(_id, history, { signal } = {}) {
    const message = [...history].reverse().find((h) => h.role === 'user')?.content ?? ''
    const reply = personaReply(message)
    const llm = MODELS.llm[0]
    const jitter = () => 0.85 + Math.random() * 0.3
    await sleep(llm.first * jitter()) // time to first token
    const words = reply.split(' ')
    for (let i = 0; i < words.length; i++) {
      if (signal?.aborted) return
      if (i) await sleep(llm.step * 1.3 * jitter())
      yield { text: (i ? ' ' : '') + words[i] }
    }
    const promptChars = history.reduce((n, h) => n + (h.content?.length ?? 0), 0)
    yield { text: '', input_tokens: Math.round(promptChars / 4), output_tokens: Math.round(reply.length / 4) }
  },

  /** Reads the CSV in the browser with the same rules as the backend (doc 04). */
  async uploadContacts(id, file, onProgress = () => {}) {
    if (findCampaign(id).status !== 'draft') throw new ApiError(400, { detail: 'Contacts can only be changed while the campaign is a draft.' })
    for (let p = 0; p <= 100; p += 25) {
      onProgress(p)
      await sleep(120)
    }
    const lines = (await file.text()).replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim())
    const header = (lines[0] ?? '').split(',').map((h) => h.trim().toLowerCase())
    const phoneCol = header.indexOf('phone')
    const nameCol = header.indexOf('name')
    const rows = []
    if (phoneCol < 0) return { created: 0, skipped: 0, errors: [{ row: 1, error: "CSV must have a 'phone' column." }] }
    const seen = new Set()
    const errors = []
    let created = 0
    lines.slice(1).forEach((line, i) => {
      const raw = line.split(',')[phoneCol] ?? ''
      const phone = raw.replace(/[\s\-()]/g, '')
      if (!/^\+?\d{7,15}$/.test(phone)) errors.push({ row: i + 2, error: `Invalid phone '${raw.trim()}'.` })
      else if (seen.has(phone)) errors.push({ row: i + 2, error: `Duplicate phone ${phone} in file.` })
      else {
        seen.add(phone)
        created++
        const cells = line.split(',')
        rows.push({
          id: Number(id) * 100_000 + created, campaign: Number(id), name: nameCol >= 0 ? (cells[nameCol] ?? '').trim() : '', phone,
          extra: Object.fromEntries(header.map((h, k) => [h, (cells[k] ?? '').trim()]).filter(([h]) => h && h !== 'name' && h !== 'phone')),
          status: 'pending', created_at: iso(Date.now()),
        })
      }
    })
    const w = stateOf(id)
    w.contacts = created
    w.contactRows = rows
    return { created, skipped: errors.length, errors: errors.slice(0, 50) }
  },

  contactsTemplateUrl: () => `data:text/csv;charset=utf-8,${encodeURIComponent('name,phone,city\nAsha Rao,+919876543210,Pune\n')}`,

  async generateSchedule(id) {
    await sleep(500)
    const c = findCampaign(id)
    const w = stateOf(id)
    if (!c.start_date || !c.end_date) throw new ApiError(400, { detail: 'Set a start date and end date before creating a schedule.' })
    const days = c.days
    const base = Math.floor(w.contacts / days)
    const extra = w.contacts % days
    w.schedule = Array.from({ length: days }, (_, i) => ({
      id: nextRowId++, date: isoDate(Date.parse(c.start_date) + i * DAY),
      contacts_to_dial: base + (i < extra ? 1 : 0), is_enabled: true,
    }))
    return { contacts_selected: w.contacts, rows: w.schedule.map((r) => ({ ...r })) }
  },

  async setScheduleRow(rowId, isEnabled) {
    await sleep(200)
    const row = Object.values(wizard).flatMap((w) => w.schedule).find((r) => r.id === rowId)
    if (!row) throw new ApiError(404, { detail: 'Not found.' })
    row.is_enabled = isEnabled
    return { ...row }
  },

  async setScheduleRowCount(rowId, contactsToDial) {
    await sleep(200)
    const w = Object.values(wizard).find((x) => x.schedule.some((r) => r.id === rowId))
    const row = w?.schedule.find((r) => r.id === rowId)
    if (!row) throw new ApiError(404, { detail: 'Not found.' })
    const n = Number(contactsToDial)
    if (!Number.isInteger(n) || n < 0) throw new ApiError(400, { contacts_to_dial: ['Enter a whole number of 0 or more.'] })
    row.contacts_to_dial = n
    return { ...row }
  },

  async launchCampaign(id) {
    await sleep(600)
    const c = findCampaign(id)
    const w = wizard[id] ?? { script: false, contacts: 0, schedule: [] }
    const problems = []
    if (c.status !== 'draft') problems.push('Campaign has already been launched.')
    if (!w.script) problems.push('Upload a conversation script (step 2).')
    if (!w.contacts) problems.push('Upload contacts (step 3).')
    if (!(c.start_date && c.end_date)) problems.push('Choose start and end dates (step 3).')
    if (!(c.start_time && c.end_time)) problems.push('Choose the calling start and end time (step 3).')
    if (!c.dialer) problems.push('Select a dialer (step 4).')
    if (!w.schedule.some((r) => r.is_enabled)) problems.push('Generate the schedule and enable at least one day (step 5).')
    const total = w.schedule.reduce((n, r) => n + r.contacts_to_dial, 0)
    if (w.schedule.length && total !== w.contacts) problems.push(`The days add up to ${total} calls but ${w.contacts} contacts are selected (step 5).`)
    if (problems.length) throw new ApiError(400, { problems })
    Object.assign(c, { status: 'scheduled', total_calls: w.contacts, pending_calls: w.contacts })
    return publicCampaign(c)
  },

  async getSchedule(id) {
    await sleep(300)
    const c = findCampaign(id)
    const w = stateOf(id)
    if (!w.schedule.length && c.start_date) await api.generateSchedule(id)
    return { contacts_selected: w.contacts, rows: w.schedule.map((r) => ({ ...r })) }
  },

  /** Same rules as reschedule_campaign() in the guide (doc 06, part E). */
  async rescheduleCampaign(id, { start_date, end_date, start_time, end_time, disabled_dates = [], contacts_per_day = null }) {
    await sleep(600)
    const c = findCampaign(id)
    const problems = []
    if (c.status !== 'scheduled') problems.push('Only campaigns that have not started calling yet can be rescheduled.')
    if (start_date < new Date().toLocaleDateString('en-CA')) problems.push('The start date cannot be in the past.')
    if (end_date < start_date) problems.push('The end date must be on or after the start date.')
    const hours = { start_time: start_time ?? c.start_time, end_time: end_time ?? c.end_time }
    if (!hours.start_time || !hours.end_time) problems.push('Choose a start time and an end time.')
    else if (hours.end_time <= hours.start_time) problems.push('The end time must be after the start time.')
    if (problems.length) throw new ApiError(400, { problems })
    const before = { start_date: c.start_date, end_date: c.end_date, days: c.days, start_time: c.start_time, end_time: c.end_time }
    Object.assign(c, { ...hours, start_date, end_date, days: Math.round((Date.parse(end_date) - Date.parse(start_date)) / DAY) + 1 })
    const w = stateOf(id)
    await api.generateSchedule(id)
    w.schedule.forEach((r) => { if (disabled_dates.includes(r.date)) r.is_enabled = false })
    if (contacts_per_day) {
      w.schedule.forEach((r) => { if (r.date in contacts_per_day) r.contacts_to_dial = Math.max(0, Math.floor(Number(contacts_per_day[r.date]) || 0)) })
      const total = w.schedule.reduce((s, r) => s + r.contacts_to_dial, 0)
      if (total !== w.contacts) {
        Object.assign(c, before)
        await api.generateSchedule(id)
        throw new ApiError(400, { problems: [`The days add up to ${total} calls but ${w.contacts} contacts are selected.`] })
      }
    }
    if (!w.schedule.some((r) => r.is_enabled)) {
      Object.assign(c, before) // roll back, like the transaction in the backend
      throw new ApiError(400, { problems: ['Keep at least one day switched on.'] })
    }
    return publicCampaign(c)
  },

  /** Campaign Preview, call 1: everything except the script text (doc 06, part F). */
  async getCampaignDetails(id) {
    await sleep(350)
    const c = findCampaign(id)
    const w = stateOf(id)
    const on = w.schedule.filter((r) => r.is_enabled)
    const S = c.status
    return {
      ...publicCampaign(c),
      dialer_label: DIALER_LABELS[c.dialer] ?? '',
      script: w.scriptFile ? { file_name: w.scriptFile.name, file_url: `/media/scripts/${w.scriptFile.name}`, uploaded_at: w.scriptFile.uploaded_at, size_bytes: w.scriptFile.size } : null,
      contacts: { count: w.contacts, preview: (await api.listContacts(id, { pageSize: 5, quick: true })).results },
      schedule: { days_total: w.schedule.length, days_on: on.length, calls_planned: on.reduce((t, r) => t + r.contacts_to_dial, 0) },
      editable: {
        name: true,
        script: S === 'draft' || S === 'scheduled',
        contacts: S === 'draft',
        dialer: S === 'draft' || S === 'scheduled',
        dates: S === 'draft' ? 'edit' : S === 'scheduled' ? 'reschedule' : null,
      },
    }
  },

  /** Campaign Preview, call 2: the script itself (404 when none was uploaded). */
  async getScript(id) {
    await sleep(500)
    const f = stateOf(id).scriptFile
    if (!f) throw new ApiError(404, { detail: 'Not found.' })
    return { id: Number(id), campaign: Number(id), file: `/media/scripts/${f.name}`, content: f.content, uploaded_at: f.uploaded_at }
  },

  async listContacts(id, { page = 1, pageSize = 10, quick = false } = {}) {
    if (!quick) await sleep(300)
    const c = findCampaign(id)
    const w = stateOf(id)
    const count = w.contacts
    const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
    const from = (page - 1) * size
    const results = w.contactRows
      ? w.contactRows.slice(from, from + size)
      : Array.from({ length: Math.max(0, Math.min(size, count - from)) }, (_, k) => contactAt(c, from + k))
    return { count, next: from + size < count ? `?page=${page + 1}` : null, previous: page > 1 ? `?page=${page - 1}` : null, results }
  },

  /**
   * Campaign Detail tab: one campaign's calls in date order (same shape as GET /api/calls/?campaign=).
   * Date = started_at when it happened, scheduled_for when it is planned (null = its day was switched off).
   */
  async listCalls({ campaign, page = 1, pageSize = 10 } = {}) {
    await sleep(350)
    const c = findCampaign(campaign)
    const w = stateOf(campaign)
    const total = c.status === 'draft' ? 0 : w.contacts // calls are created at launch
    const live = c.status === 'running' || c.status === 'completed'
    const picked = c.completed_calls
    const hung = live ? Math.round(c.total_calls * 0.18) : 0
    const failed = live ? Math.max(0, c.total_calls - picked - hung - c.pending_calls) : 0
    const doneCount = picked + hung + failed

    // planned days for pending calls: the enabled schedule rows, else spread evenly over the remaining days
    const days = []
    if (w.schedule.length) w.schedule.filter((r) => r.is_enabled).forEach((r) => days.push([r.date, r.contacts_to_dial]))
    else if (c.start_date && c.end_date) {
      const first = Math.max(Date.parse(c.start_date), Date.parse(new Date().toLocaleDateString('en-CA')))
      const n = Math.max(1, Math.round((Date.parse(c.end_date) - first) / DAY) + 1)
      const pending = total - doneCount
      for (let k = 0; k < n; k++) days.push([isoDate(first + k * DAY), Math.floor(pending / n) + (k < pending % n ? 1 : 0)])
    }
    const plannedDay = (j) => { // j-th pending call
      let pos = 0
      for (const [day, count] of days) { if (j < pos + count) return day; pos += count }
      return null
    }
    // finished calls only happened between the start date and today, never in the future
    const elapsedDays = c.start_date ? Math.max(1, Math.min(c.days || 1, Math.floor((Date.now() - Date.parse(c.start_date)) / DAY) + 1)) : 1
    const perDay = Math.max(1, Math.ceil(doneCount / elapsedDays))
    // calls only happen inside the campaign's calling hours (minutes after midnight)
    const mins = (t, fallback) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : fallback)
    const windowStart = mins(c.start_time, 9 * 60)
    const windowLen = Math.max(1, mins(c.end_time, 17 * 60) - windowStart)

    const size = Math.min(100, Math.max(1, Number(pageSize) || 10))
    const from = (page - 1) * size
    const results = Array.from({ length: Math.max(0, Math.min(size, total - from)) }, (_, k) => {
      const i = from + k
      const contact = w.contactRows ? w.contactRows[i] : contactAt(c, i)
      const status = i < picked ? 'completed' : i < picked + hung ? 'hung_up' : i < doneCount ? 'failed' : 'pending'
      const started = status === 'pending' ? null
        : iso(Math.min(Date.now() - ((i * 7) % 600) * 60_000, Date.parse(`${c.start_date}T00:00`) + Math.floor(i / perDay) * DAY + (windowStart + ((i * 37) % windowLen)) * 60_000))
      return {
        id: c.id * 100_000 + i + 1, campaign: c.id, contact: contact.id,
        contact_name: contact.name, contact_phone: contact.phone, status,
        started_at: started, scheduled_for: status === 'pending' ? plannedDay(i - doneCount) : null,
      }
    })
    return { count: total, next: from + size < total ? `?page=${page + 1}` : null, previous: page > 1 ? `?page=${page - 1}` : null, results }
  },

  /* ---------- analytics */
  async getCampaignAnalytics(id) {
    await sleep(400)
    const c = findCampaign(id)
    const total = c.total_calls
    const pickedUp = c.completed_calls
    const pending = c.pending_calls
    const hungUp = c.status === 'scheduled' || c.status === 'draft' ? 0 : Math.round(total * 0.18)
    const failed = Math.max(0, total - pickedUp - hungUp - pending)
    const leads = c.lead_count
    return {
      campaign: { id: c.id, name: c.name },
      total_calls: total,
      cost_per_call: c.avg_duration_seconds ? Math.round((2.4 * c.avg_duration_seconds) / 155 * 100) / 100 : 0,
      avg_duration_seconds: c.avg_duration_seconds ?? 0,
      leads, not_leads: Math.max(0, pickedUp - leads),
      picked_up: pickedUp, hung_up: hungUp, pending_calls: pending, failed_calls: failed,
      conversion_percent: pickedUp ? Math.round((leads / pickedUp) * 1000) / 10 : 0,
    }
  },

  async getAIPerformance({ days = 7, campaign } = {}) {
    await sleep(450)
    const rand = rng(days * 31 + Number(campaign || 0))
    const scale = campaign ? 0.15 : 1
    const daysShown = Math.min(days, 14)
    const step = days / daysShown
    const series = Array.from({ length: daysShown }, (_, i) => isoDate(now - (daysShown - 1 - i) * step * DAY))
    const latency_trend = series.map((day, i) => ({ day, avg_latency_ms: Math.round(1950 - i * 25 + rand() * 260) }))
    const token_trend = series.map((day) => ({ day, total_tokens: Math.round((42000 + rand() * 18000) * scale * step) }))
    const errors = { no_answer: 9, timeout: 6, network: 4, llm_error: 3, invalid_number: 2, stt_error: 1 }
    const error_distribution = Object.entries(errors).map(([error_type, n]) => ({ error_type, count: Math.max(1, Math.round(n * scale * (days / 7))) }))
    return {
      days,
      avg_tokens_per_call: 1250,
      avg_response_latency_sec: 1.8,
      failed_calls: error_distribution.reduce((s, e) => s + e.count, 0),
      lead_generation_rate: 30.0,
      latency_trend, token_trend, error_distribution,
    }
  },

  /* ---------- AI models */
  async getAIConfig() {
    await sleep(300)
    const row = (m) => ({ id: m.id, label: m.label, ...split(m.id), pricing: { unit: m.unit, input: m.input, output: m.output } })
    return {
      active: { stt: row(MODELS.stt[0]), llm: row(MODELS.llm[0]), tts: row(MODELS.tts[0]) },
      available: { stt: MODELS.stt.map(row), llm: MODELS.llm.map(row), tts: MODELS.tts.map(row) },
      config_error: null,
      loaded_at: iso(now),
    }
  },

  /* ---------- conversations */
  async listConversations({ page = 1, source, campaign } = {}) {
    await sleep(350)
    const rows = conversations.filter((c) => (!source || c.source === source) && (!campaign || c.campaign === Number(campaign)))
    const size = 10
    return {
      count: rows.length,
      next: page * size < rows.length ? `?page=${page + 1}` : null,
      previous: page > 1 ? `?page=${page - 1}` : null,
      results: rows.slice((page - 1) * size, page * size).map(listRow),
    }
  },

  async getConversation(id) {
    await sleep(300)
    const c = conversations.find((x) => x.id === Number(id))
    if (!c) throw new ApiError(404, { detail: 'Not found.' })
    return structuredClone(c)
  },

  async getConversationSummary(id) {
    await sleep(250)
    const c = conversations.find((x) => x.id === Number(id))
    if (!c) throw new ApiError(404, { detail: 'Not found.' })
    const metrics = c.turns.flatMap((t) => t.metrics)
    const stages = ['llm', 'stt', 'tts'].map((stage) => {
      const ms = metrics.filter((m) => m.stage === stage)
      return {
        stage, model: `${ms[0].provider}/${ms[0].model_name}`, calls: ms.length,
        avg_first_token_ms: Math.round(avg(ms.map((m) => m.first_token_ms))),
        avg_total_ms: Math.round(avg(ms.map((m) => m.total_ms))),
        input_units: ms.reduce((s, m) => s + Number(m.input_units), 0),
        output_units: ms.reduce((s, m) => s + Number(m.output_units), 0),
        cost: r6(ms.reduce((s, m) => s + Number(m.cost), 0)),
      }
    })
    const total = Number(c.total_cost)
    return {
      conversation_id: c.id, turns: c.turns.length,
      avg_e2e_latency_ms: Math.round(avg(c.turns.map((t) => t.e2e_latency_ms))),
      total_cost: total, cost_per_turn: r6(total / c.turns.length), stages,
    }
  },

  /* ---------- benchmarks (computed from the conversations above, like the backend does) */
  async getModelBenchmarks({ stage, days = 7 }) {
    await sleep(400)
    const since = now - days * DAY
    const convs = conversations.filter((c) => Date.parse(c.started_at) >= since)
    const groups = {}
    for (const c of convs) {
      for (const t of c.turns) {
        for (const m of t.metrics.filter((x) => x.stage === stage)) {
          const key = `${m.provider}/${m.model_name}`
          const g = (groups[key] ??= { provider: m.provider, model_name: m.model_name, first: [], total: [], cost: 0, tokens: 0, convs: new Set(), errors: 0 })
          g.first.push(m.first_token_ms)
          g.total.push(m.total_ms)
          g.cost += Number(m.cost)
          g.tokens += Number(m.input_units) + Number(m.output_units)
          g.convs.add(c.id)
          if (m.error) g.errors++
        }
      }
    }
    const models = Object.values(groups).map((g) => ({
      provider: g.provider, model_name: g.model_name, samples: g.first.length, conversations: g.convs.size,
      first_token_ms: { avg: Math.round(avg(g.first) * 10) / 10, p50: percentile(g.first, 50), p95: percentile(g.first, 95) },
      avg_total_ms: Math.round(avg(g.total) * 10) / 10,
      total_cost: r6(g.cost),
      avg_cost_per_turn: r6(g.cost / g.first.length),
      cost_per_conversation: r6(g.cost / g.convs.size),
      cost_per_1k_tokens: stage === 'llm' ? r6((g.cost / g.tokens) * 1000) : null,
      error_rate_percent: Math.round((g.errors * 1000) / g.first.length) / 10,
    }))
    return { stage, days, models }
  },

  async getPipelineBenchmarks({ days = 7 }) {
    await sleep(400)
    const since = now - days * DAY
    const groups = {}
    for (const c of conversations.filter((x) => x.ended_at && Date.parse(x.started_at) >= since)) {
      const key = `${c.stt_model}|${c.llm_model}|${c.tts_model}`
      const g = (groups[key] ??= { stt_model: c.stt_model, llm_model: c.llm_model, tts_model: c.tts_model, costs: [], e2e: [] })
      g.costs.push(Number(c.total_cost))
      g.e2e.push(...c.turns.map((t) => t.e2e_latency_ms))
    }
    const pipelines = Object.values(groups)
      .map((g) => ({
        stt_model: g.stt_model, llm_model: g.llm_model, tts_model: g.tts_model, conversations: g.costs.length,
        avg_cost_per_conversation: r6(avg(g.costs)),
        e2e_latency_ms: { avg: Math.round(avg(g.e2e) * 10) / 10, p50: percentile(g.e2e, 50), p95: percentile(g.e2e, 95) },
      }))
      .sort((a, b) => a.avg_cost_per_conversation - b.avg_cost_per_conversation)
    return { days, pipelines }
  },

  /* ---------- live calls: a gentle random walk so the screen visibly updates */
  async getLiveCalls() {
    await sleep(200)
    const running = campaigns.filter((c) => c.status === 'running')
    const per_campaign = running.map((c) => {
      const prev = liveState[c.id] ?? Math.floor(Math.random() * 4)
      const active = Math.max(0, Math.min(c.max_concurrent_calls, prev + Math.round(Math.random() * 2 - 1)))
      liveState[c.id] = active
      return { campaign_id: c.id, name: c.name, active, limit: c.max_concurrent_calls, pending: c.pending_calls }
    })
    return { active: per_campaign.reduce((s, c) => s + c.active, 0), limit: 20, per_campaign, updated_at: iso(Date.now()) }
  },
}
const liveState = {}
