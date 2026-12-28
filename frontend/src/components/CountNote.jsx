import { formatNumber } from '../lib/format'

/**
 * Short alert under the schedule table when the edited day counts don't add up to the contacts.
 * total = every day's number (switched-off days keep theirs), selected = contacts uploaded.
 */
export default function CountNote({ total, selected }) {
  const diff = selected - total
  if (diff === 0) return null
  return (
    <p className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900" role="alert">
      {diff > 0 ? `Add ${formatNumber(diff)} more ${diff === 1 ? 'call' : 'calls'} to continue.` : `Remove ${formatNumber(-diff)} ${diff === -1 ? 'call' : 'calls'} to continue.`}
    </p>
  )
}
