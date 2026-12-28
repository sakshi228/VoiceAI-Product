import { useState } from 'react'
import { formatDate } from '../lib/format'
import { SearchInput } from './ui'

const SEARCH_FROM = 6 // a short list needs no search box

export function AgentAvatar({ name, active = true }) {
  return (
    <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full text-sm font-semibold ${active ? 'bg-brand-600 text-white' : 'bg-brand-100 text-brand-800'}`} aria-hidden="true">
      {[...name.trim()][0]?.toUpperCase() ?? '?'}
    </span>
  )
}

const usage = (n) => (n ? `Used in ${n} campaign${n === 1 ? '' : 's'}` : 'Not in use')
/** "Used in 2 campaigns · Updated 27 Dec 2026" (the viewer's own date) */
export const agentMeta = (a) => `${usage(a.campaigns)} · Updated ${formatDate(new Date(a.updated_at).toLocaleDateString('en-CA'))}`

/** Agents whose name or script file contains the text (any case). */
export function filterAgents(agents, text) {
  const q = text.trim().toLowerCase()
  return q ? agents.filter((a) => `${a.name} ${a.file_name}`.toLowerCase().includes(q)) : agents
}

/** Pick one agent from the library (Create Agent step, "Use existing agent"). */
export default function AgentPicker({ agents, selectedId, onPick }) {
  const [search, setSearch] = useState('')
  const shown = filterAgents(agents, search)
  return (
    <div>
      {agents.length >= SEARCH_FROM && (
        <div className="mb-3"><SearchInput value={search} onChange={setSearch} placeholder="Search agents" label="Search agents" /></div>
      )}
      <fieldset className="max-h-72 min-w-0 divide-y divide-brand-100 overflow-y-auto rounded-xl border border-brand-200">
        <legend className="sr-only">Choose an agent</legend>
        {shown.map((a) => {
          const selected = a.id === selectedId
          return (
            <label key={a.id} className={`flex cursor-pointer items-center gap-3 px-4 py-3 focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-brand-500 ${selected ? 'bg-brand-50' : 'bg-white hover:bg-brand-25'}`}>
              <AgentAvatar name={a.name} active={selected} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{a.name}</span>
                <span className="block truncate text-xs text-slate-500">{agentMeta(a)}</span>
              </span>
              <input type="radio" name="existing-agent" className="h-4 w-4 shrink-0 accent-brand-600" checked={selected} onChange={() => onPick(a)} />
            </label>
          )
        })}
        {shown.length === 0 && <p className="px-4 py-8 text-center text-sm text-slate-500">No agent matches "{search}".</p>}
      </fieldset>
    </div>
  )
}
