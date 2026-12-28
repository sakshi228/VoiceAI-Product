import { api } from '../api/client'
import { useAsync } from '../lib/useAsync'

/** "Campaign: [ name ▾ ]" dropdown. Lists up to 100 campaigns (the API's largest page). */
export default function CampaignPicker({ value, onChange }) {
  const { data } = useAsync(() => api.listCampaigns(1, { pageSize: 100 }), [])
  const options = data?.results ?? []
  return (
    <label className="flex items-center gap-2 text-sm text-slate-600">
      <span className="whitespace-nowrap">Campaign</span>
      <select
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value)}
        disabled={!data}
        className="h-10 w-64 max-w-full rounded-lg border border-brand-200 bg-white px-3 text-sm text-slate-800 disabled:bg-brand-25"
      >
        {!data && <option value={value ?? ''}>Loading…</option>}
        {options.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
  )
}

/** The first campaign, for when the tab is opened without one chosen. */
export async function firstCampaignId() {
  const { results } = await api.listCampaigns(1, { pageSize: 1 })
  return results[0]?.id ?? null
}
