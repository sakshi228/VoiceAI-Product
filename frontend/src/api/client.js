// One place for all backend calls. Vite proxies /api -> Django (see vite.config.js).
// Every function here matches an endpoint in docs/backend-guide/09-api-reference.md.
//
// MOCK MODE: until your Django endpoints exist, the screens run on fake answers from ./mock.js.
// When the backend is ready, create  frontend/.env  with  VITE_USE_MOCK=false  and restart `npm run dev`.
import { ApiError } from './errors'
import * as mock from './mock'

export const USE_MOCK = import.meta.env.VITE_USE_MOCK !== 'false'

export { ApiError }

async function request(path, options = {}) {
  const res = await fetch(`/api${path}`, {
    headers: options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' },
    ...options,
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  if (!res.ok) throw new ApiError(res.status, data)
  return data
}

const qs = (params) => {
  const p = new URLSearchParams(Object.entries(params).filter(([, v]) => v != null && v !== ''))
  return p.toString() ? `?${p}` : ''
}

// fetch() cannot report upload progress, XMLHttpRequest can.
function uploadWithProgress(path, file, onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', `/api${path}`)
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100))
    xhr.onload = () => {
      let data = null
      try {
        data = JSON.parse(xhr.responseText)
      } catch {
        data = xhr.responseText
      }
      xhr.status >= 200 && xhr.status < 300 ? resolve(data) : reject(new ApiError(xhr.status, data))
    }
    xhr.onerror = () => reject(new ApiError(0, 'Network error'))
    const body = new FormData()
    body.append('file', file)
    xhr.send(body)
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const json = (method, body) => ({ method, body: body === undefined ? undefined : JSON.stringify(body) })

const real = {
  // ---- campaigns (docs 02–06)
  // ?page= &page_size= (10/20/50/100) &status= &search= (campaign name contains, any case)
  listCampaigns: (page = 1, { status, search, pageSize } = {}) => request(`/campaigns/${qs({ page, page_size: pageSize, status, search })}`),
  getCampaign: (id) => request(`/campaigns/${id}/`),
  createCampaign: (data) => request('/campaigns/', json('POST', data)),
  updateCampaign: (id, data) => request(`/campaigns/${id}/`, json('PATCH', data)),
  uploadScript: (id, file, onProgress) => uploadWithProgress(`/campaigns/${id}/script/`, file, onProgress),
  async preparePersona(id) {
    await request(`/campaigns/${id}/persona/prepare/`, { method: 'POST' })
    for (let i = 0; i < 60; i++) {
      const s = await request(`/campaigns/${id}/persona/status/`)
      if (s.status === 'ready') return s
      if (s.status === 'error') throw new ApiError(409, s)
      await sleep(1000)
    }
    throw new ApiError(504, 'The bot took too long to get ready')
  },
  chatPersona: (id, message) => request(`/campaigns/${id}/test-persona/`, json('POST', { message })),
  /**
   * Live calls (Simulator): the bot's reply as it is generated, so the first token can be timed.
   * Yields { text } pieces, and optionally { input_tokens, output_tokens } at the end.
   * Works with a streaming endpoint (text/event-stream or text/plain chunks) or a plain JSON { reply }.
   */
  async *streamPersona(id, history, { signal } = {}) {
    const message = [...history].reverse().find((h) => h.role === 'user')?.content ?? ''
    const res = await fetch(`/api/campaigns/${id}/test-persona/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
      body: JSON.stringify({ message, history, stream: true }),
      signal,
    })
    if (!res.ok) throw new ApiError(res.status, await res.text().catch(() => null))
    const type = res.headers.get('content-type') ?? ''
    if (type.includes('application/json')) {
      const d = await res.json()
      yield { text: d.reply ?? '', input_tokens: d.input_tokens ?? null, output_tokens: d.output_tokens ?? null }
      return
    }
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    const sse = type.includes('text/event-stream')
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = decoder.decode(value, { stream: true })
      if (!sse) {
        yield { text: chunk }
        continue
      }
      buffer += chunk
      const events = buffer.split('\n\n')
      buffer = events.pop()
      for (const ev of events) {
        const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')
        if (!data || data === '[DONE]') continue
        try {
          const j = JSON.parse(data)
          yield { text: j.text ?? '', input_tokens: j.input_tokens ?? null, output_tokens: j.output_tokens ?? null }
        } catch {
          yield { text: data }
        }
      }
    }
  },
  uploadContacts: (id, file, onProgress) => uploadWithProgress(`/campaigns/${id}/contacts/upload/`, file, onProgress),
  contactsTemplateUrl: () => '/api/campaigns/contacts-template/',
  generateSchedule: (id) => request(`/campaigns/${id}/schedule/`, { method: 'POST' }),
  setScheduleRow: (rowId, isEnabled) => request(`/campaigns/schedule/${rowId}/`, json('PATCH', { is_enabled: isEnabled })),
  // Step 5 "Edit": change how many contacts are dialled that day. 400 if the days would add up to more than the contacts.
  setScheduleRowCount: (rowId, contactsToDial) => request(`/campaigns/schedule/${rowId}/`, json('PATCH', { contacts_to_dial: contactsToDial })),
  launchCampaign: (id) => request(`/campaigns/${id}/launch/`, { method: 'POST' }),
  getSchedule: (id) => request(`/campaigns/${id}/schedule/`),
  // Campaign Preview page: two calls (doc 06, part F)
  getCampaignDetails: (id) => request(`/campaigns/${id}/details/`),
  getScript: (id) => request(`/campaigns/${id}/script/`), // 404 = no script uploaded
  listContacts: (id, { page = 1, pageSize } = {}) => request(`/campaigns/${id}/contacts/${qs({ page, page_size: pageSize })}`),
  // Schedule tab: move a scheduled (not yet calling) campaign to new dates.
  // body: { start_date, end_date, disabled_dates, contacts_per_day? }  (contacts_per_day: { 'YYYY-MM-DD': n } from the Edit counts)
  rescheduleCampaign: (id, body) => request(`/campaigns/${id}/reschedule/`, json('POST', body)),

  // ---- analytics (doc 08)
  getCampaignAnalytics: (id) => request(`/analytics/campaigns/${id}/`),
  // Campaign Detail tab: one campaign's calls in date order (doc 06, part G)
  listCalls: ({ campaign, status, page = 1, pageSize } = {}) => request(`/calls/${qs({ campaign, status, page, page_size: pageSize })}`),
  getAIPerformance: ({ days, campaign } = {}) => request(`/analytics/ai-performance/${qs({ days, campaign })}`),

  // ---- AI models (docs 07, 11)
  getAIConfig: () => request('/ai-settings/'),

  // ---- conversations & benchmarks (docs 12, 13)
  listConversations: ({ page = 1, source, campaign } = {}) => request(`/conversations/${qs({ page, source, campaign })}`),
  getConversation: (id) => request(`/conversations/${id}/`),
  getConversationSummary: (id) => request(`/conversations/${id}/summary/`),
  getModelBenchmarks: ({ stage, days }) => request(`/benchmarks/models/${qs({ stage, days })}`),
  getPipelineBenchmarks: ({ days }) => request(`/benchmarks/pipelines/${qs({ days })}`),

  // ---- live calls (doc 14, exercise 5)
  getLiveCalls: () => request('/calls/live/'),
}

export const api = USE_MOCK ? { ...real, ...mock.api } : real
