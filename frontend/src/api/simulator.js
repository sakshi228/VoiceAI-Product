// Simulator recordings: audio + transcript + benchmark for one campaign.
// These always talk to the real Django backend (backend/simulator/), even in mock mode,
// because the recording must be kept in the database.
// If Django can't be reached (not running, or another server sits on port 8000), the
// recording is kept in this browser (IndexedDB) instead, so nothing is lost; `stored_in`
// on every row tells the screen which one happened.
import { ApiError } from './errors'

/* ---------------------------------------------------------------- backend */

async function backend(path, options = {}) {
  const res = await fetch(`/api/simulator${path}`, options)
  const isJson = (res.headers.get('content-type') ?? '').includes('application/json')
  const data = isJson ? await res.json().catch(() => null) : null
  // A 404 on the list itself (or a non-JSON answer) means the simulator API isn't there.
  if (!isJson && res.status !== 204) throw new ApiError(0, 'Simulator API not reachable')
  if (!res.ok) throw new ApiError(res.status, data)
  return data
}
const unreachable = (e) => e instanceof TypeError || e?.status === 0 || e?.status === 404 || e?.status === 405 || e?.status >= 500

/* ---------------------------------------------------------------- browser fallback (IndexedDB) */

const DB = 'voice-ai-simulator'
const STORE = 'sessions'
function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true })
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function tx(mode, fn) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode)
    const out = fn(t.objectStore(STORE))
    t.oncomplete = () => resolve(out.result ?? out)
    t.onerror = () => reject(t.error)
  })
}
const objectUrls = new Map()
function localRow(r) {
  if (r.audio && !objectUrls.has(r.id)) objectUrls.set(r.id, URL.createObjectURL(r.audio))
  const url = objectUrls.get(r.id) ?? null
  const { audio, ...rest } = r // eslint-disable-line no-unused-vars
  return { ...rest, audio_url: url, download_url: url, stored_in: 'browser' }
}

/* ---------------------------------------------------------------- public api */

/**
 * Save one simulation.
 * @param {{campaign:number|string, source?:'live'|'upload', audio?:Blob, audioName?:string,
 *          transcript?:Array, benchmark?:object, startedAt?:string, endedAt?:string, durationSeconds?:number}} s
 */
export async function saveSimulation(s) {
  const body = new FormData()
  body.append('campaign', String(s.campaign))
  body.append('source', s.source ?? 'live')
  if (s.audio) body.append('audio', s.audio, s.audioName ?? 'simulation.webm')
  body.append('transcript', JSON.stringify(s.transcript ?? []))
  body.append('benchmark', JSON.stringify(s.benchmark ?? {}))
  if (s.startedAt) body.append('started_at', s.startedAt)
  if (s.endedAt) body.append('ended_at', s.endedAt)
  if (s.durationSeconds != null) body.append('duration_seconds', String(s.durationSeconds))
  try {
    return { ...(await backend('/sessions/', { method: 'POST', body })), stored_in: 'database' }
  } catch (e) {
    if (!unreachable(e)) throw e
    const row = {
      campaign_id: Number(s.campaign), source: s.source ?? 'live', started_at: s.startedAt ?? null, ended_at: s.endedAt ?? null,
      duration_seconds: s.durationSeconds ?? null, audio: s.audio ?? null, audio_name: s.audioName ?? '',
      audio_mime: s.audio?.type ?? '', audio_size: s.audio?.size ?? 0, transcript: s.transcript ?? [],
      benchmark: s.benchmark ?? {}, created_at: new Date().toISOString(),
    }
    const id = await tx('readwrite', (st) => st.add(row))
    return localRow({ ...row, id })
  }
}

/** Newest first. Rows from the database and (if any) rows kept in this browser. */
export async function listSimulations(campaign, { limit = 20 } = {}) {
  let rows = []
  try {
    rows = (await backend(`/sessions/?campaign=${encodeURIComponent(campaign)}&limit=${limit}`)).map((r) => ({ ...r, stored_in: 'database' }))
  } catch (e) {
    if (!unreachable(e)) throw e
  }
  let local = []
  try {
    local = (await tx('readonly', (st) => st.getAll())).filter((r) => r.campaign_id === Number(campaign)).map(localRow)
  } catch {
    /* IndexedDB blocked: ignore */
  }
  return [...rows, ...local].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit)
}

export async function deleteSimulation(row) {
  if (row.stored_in === 'browser') {
    await tx('readwrite', (st) => st.delete(row.id))
    const url = objectUrls.get(row.id)
    if (url) URL.revokeObjectURL(url)
    objectUrls.delete(row.id)
    return
  }
  await backend(`/sessions/${row.id}/`, { method: 'DELETE' })
}

/* ---------------------------------------------------------------- campaign persona (= uploaded script) */
// Every campaign's uploaded script is that campaign's bot persona. It is saved in the database
// (simulator.CampaignPersona, text pulled out of .txt/.md/.json/.pdf/.docx) so the Simulator tab,
// which is a separate page, always gets the right script for the campaign it was opened for.
// If Django can't be reached, plain-text scripts are kept in this browser (localStorage) instead.

const personaKey = (campaign) => `voice-ai-persona:${campaign}`
const TEXT_SCRIPT = /\.(txt|md|json)$/i

/** Save the uploaded script as the campaign's persona. `agent`: 'new' adds it to the agent library, an id updates that agent.
 *  Returns {campaign_id, agent_id, file_name, content, uploaded_at, stored_in}. */
export async function savePersona(campaign, file, { campaignName = '', agent = null } = {}) {
  const body = new FormData()
  body.append('file', file, file.name)
  if (campaignName) body.append('campaign_name', campaignName)
  if (agent) body.append('agent', String(agent))
  try {
    return { ...(await backend(`/personas/${encodeURIComponent(campaign)}/`, { method: 'PUT', body })), stored_in: 'database' }
  } catch (e) {
    if (!unreachable(e)) throw e
    if (!TEXT_SCRIPT.test(file.name)) throw new ApiError(0, { detail: 'Start the Django backend to read PDF / Word scripts.' })
    const row = { campaign_id: Number(campaign), campaign_name: campaignName, file_name: file.name, content: (await file.text()).trim(), uploaded_at: new Date().toISOString() }
    localStorage.setItem(personaKey(campaign), JSON.stringify(row))
    return { ...row, stored_in: 'browser' }
  }
}

/* ---------------------------------------------------------------- agent library (Agents tab) */

/** Every agent created so far, newest first: [{id, name, file_name, content, campaigns, updated_at}]. */
export const listAgents = () => backend('/agents/')

/** Give a campaign its own copy of an existing agent's script. */
export const assignAgent = (campaign, agentId) =>
  backend(`/personas/${encodeURIComponent(campaign)}/`, { ...postJson({ agent: agentId }), method: 'PUT' })

/* ---------------------------------------------------------------- persona chat (wizard step 2 "Test the Persona") */
// Same persona + LLM as the live Simulator call (backend/simulator/persona_chat.py); no mock, no fallback:
// a test chat that isn't answered by the real bot would be misleading.

const personaUrl = (campaign, action) => `/personas/${encodeURIComponent(campaign)}/${action}/`
const postJson = (body) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

/** Checks the saved script + API keys. Resolves {status:'ready', greeting, voice_input}; rejects with the reason. */
export const preparePersonaChat = (campaign) => backend(personaUrl(campaign, 'prepare'), { method: 'POST' })

/** history = earlier turns [{role:'user'|'assistant', content}] (the greeting may be left out). */
export const chatWithPersona = (campaign, message, history = []) => backend(personaUrl(campaign, 'chat'), postJson({ message, history }))

/** A recorded clip (16 kHz mono WAV Blob) -> {text, language}. */
export function transcribeClip(campaign, wav) {
  const body = new FormData()
  body.append('audio', wav, 'clip.wav')
  return backend(personaUrl(campaign, 'transcribe'), { method: 'POST', body })
}

/** Human-readable reason from a failed persona call. */
export const personaError = (e, fallback) => (e?.status === 0 ? 'The server could not be reached. Is Django running?' : e?.data?.detail || fallback)

/** The persona saved for this campaign, or null if none was saved yet. */
export async function getPersona(campaign) {
  try {
    return { ...(await backend(`/personas/${encodeURIComponent(campaign)}/`)), stored_in: 'database' }
  } catch (e) {
    if (e?.status !== 404 && !unreachable(e)) throw e
  }
  try {
    const row = JSON.parse(localStorage.getItem(personaKey(campaign)) ?? 'null')
    return row?.content ? { ...row, stored_in: 'browser' } : null
  } catch {
    return null
  }
}
