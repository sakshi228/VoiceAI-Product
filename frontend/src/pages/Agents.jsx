import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { listAgents } from '../api/simulator'
import { AgentAvatar, agentMeta, filterAgents } from '../components/AgentPicker'
import { Button, EmptyState, ErrorBox, FillPage, SearchInput, TableBox, TableSkeleton, Toolbar } from '../components/ui'
import { formatNumber } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const campaignLink = (a) => ({ to: `/campaigns/new?agent=${a.id}`, state: { agentName: a.name } })

function ScriptDialog({ agent, onClose }) {
  const dialog = useRef(null)
  useEffect(() => {
    dialog.current?.showModal()
  }, [])
  return (
    <dialog ref={dialog} onClose={onClose} onClick={(e) => e.target === dialog.current && dialog.current.close()} aria-labelledby="script-title"
      className="m-auto w-[min(44rem,calc(100vw-2rem))] rounded-xl bg-white p-0 shadow-xl backdrop:bg-slate-900/40">
      <div className="flex max-h-[80dvh] flex-col">
        <div className="flex items-center gap-3 border-b border-brand-100 px-5 py-4">
          <AgentAvatar name={agent.name} />
          <div className="min-w-0">
            <h2 id="script-title" className="truncate font-semibold text-slate-900">{agent.name}</h2>
            <p className="truncate text-xs text-slate-500">{agent.file_name}</p>
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words px-5 py-4 text-sm leading-relaxed text-slate-700" tabIndex={0}>{agent.content}</div>
        <div className="flex justify-end gap-2 border-t border-brand-100 px-5 py-3">
          <Button variant="secondary" onClick={() => dialog.current.close()}>Close</Button>
          <Button as={Link} {...campaignLink(agent)}>Use in a campaign</Button>
        </div>
      </div>
    </dialog>
  )
}

/** Agents tab: every agent created so far (= every uploaded script), ready to be reused. */
export default function Agents() {
  const { data, error, loading, reload } = useAsync(listAgents, [])
  const [search, setSearch] = useState('')
  const [open, setOpen] = useState(null)
  const shown = filterAgents(data ?? [], search)
  const create = <Button as={Link} to="/campaigns/new" className="h-10">+ Create Campaign</Button>

  return (
    <FillPage>
      <Toolbar
        title="Agents"
        left={<SearchInput value={search} onChange={setSearch} placeholder="Search by agent or script name" label="Search agents" />}
        right={create}
      />
      <TableBox>
        {loading && !data && <TableSkeleton />}
        {error && <div className="p-4"><ErrorBox message="Could not load your agents. Check that the server is running." onRetry={reload} /></div>}
        {data?.length === 0 && <EmptyState title="No agents yet" text="An agent is created when you upload a script in step 2 of a new campaign. It is then saved here to reuse." action={create} />}
        {data?.length > 0 && (
          <>
            <p className="border-b border-brand-100 px-5 py-3 text-sm text-slate-500" aria-live="polite">
              {search.trim() ? `${formatNumber(shown.length)} of ${formatNumber(data.length)} agents` : `${formatNumber(data.length)} agent${data.length === 1 ? '' : 's'}`}
            </p>
            {shown.length === 0 ? (
              <EmptyState title={`No agent matches "${search.trim()}"`} text="Check the spelling, or search for part of the name." action={<Button variant="secondary" onClick={() => setSearch('')}>Clear search</Button>} />
            ) : (
              <ul className="grid min-h-0 flex-1 auto-rows-max gap-4 overflow-y-auto p-5 sm:grid-cols-2 lg:grid-cols-3">
                {shown.map((a) => (
                  <li key={a.id} className="flex min-w-0 flex-col rounded-xl border border-brand-100 bg-white p-4">
                    <div className="flex items-center gap-3">
                      <AgentAvatar name={a.name} />
                      <div className="min-w-0">
                        <h2 className="truncate font-medium text-slate-900" title={a.name}>{a.name}</h2>
                        <p className="truncate text-xs text-slate-500" title={a.file_name}>{a.file_name}</p>
                      </div>
                    </div>
                    <p className="mt-3 line-clamp-2 min-h-10 break-words text-sm text-slate-600">{a.content.slice(0, 300)}</p>
                    <p className="mt-3 text-xs text-slate-500">{agentMeta(a)}</p>
                    <div className="mt-4 flex gap-2">
                      <Button variant="secondary" className="flex-1" onClick={() => setOpen(a)} aria-label={`View the script of ${a.name}`}>View script</Button>
                      <Button as={Link} className="flex-1" {...campaignLink(a)} aria-label={`Use ${a.name} in a new campaign`}>Use agent</Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </TableBox>
      {open && <ScriptDialog agent={open} onClose={() => setOpen(null)} />}
    </FillPage>
  )
}
