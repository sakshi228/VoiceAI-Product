import { useEffect } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api/client'
import CampaignPicker, { firstCampaignId } from '../components/CampaignPicker'
import { DonutChart } from '../components/charts'
import { Button, Card, ErrorBox, Skeleton, StatCard, Toolbar } from '../components/ui'
import { formatDuration, formatMoney, formatNumber, formatPercent } from '../lib/format'
import { useAsync } from '../lib/useAsync'

/** "Campaign Analytics" tab: /analytics/:id — pick the campaign in the dropdown. */
export default function CampaignAnalytics() {
  const { id } = useParams()
  const navigate = useNavigate()

  // Opened from the menu without a campaign: show the first one.
  useEffect(() => {
    if (!id) firstCampaignId().then((first) => first && navigate(`/analytics/${first}`, { replace: true }))
  }, [id, navigate])

  const { data, error, loading, reload } = useAsync(() => (id ? api.getCampaignAnalytics(id) : new Promise(() => {})), [id])

  const header = (
    <Toolbar
      title="Campaign Analytics"
      left={<CampaignPicker value={id} onChange={(v) => navigate(`/analytics/${v}`)} />}
      right={<Button as={Link} className="h-10" to={`/analytics/${id}/preview`}>Campaign Preview</Button>}
    />
  )

  if (error) return <>{header}<ErrorBox message="Could not load this campaign's numbers." onRetry={reload} /></>
  if (loading || !data) {
    return (
      <>
        {header}
        <div className="grid gap-4 lg:grid-cols-12">
          {Array.from({ length: 9 }, (_, i) => <Skeleton key={i} className={`h-32 ${i < 3 ? 'lg:col-span-2' : 'lg:col-span-3'}`} />)}
        </div>
      </>
    )
  }

  const dialed = data.picked_up + data.hung_up + data.failed_calls
  return (
    <div>
      {header}
      {/* Row 1 (wireframe): No of Calls · Cost/Calls · Avg Duration · Lead/Not Lead · Conversation Status */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-12">
        <StatCard className="lg:col-span-2" label="No of Calls" value={formatNumber(data.total_calls)} hint="Contacts in this campaign" />
        <StatCard className="lg:col-span-2" label="Cost / Call" value={formatMoney(data.cost_per_call)} hint="Average per answered call" />
        <StatCard className="lg:col-span-2" label="Avg Duration" value={formatDuration(data.avg_duration_seconds)} hint="Answered calls" />
        <Card className="p-4 sm:col-span-1 lg:col-span-3">
          <div className="mb-3 text-sm text-slate-500">Lead / Not Lead</div>
          <DonutChart pie size={96}
            slices={[{ label: 'Lead', value: data.leads }, { label: 'Not Lead', value: data.not_leads }]}
            ariaLabel={`Leads ${data.leads}, not leads ${data.not_leads}`} />
        </Card>
        <Card className="p-4 sm:col-span-1 lg:col-span-3">
          <div className="mb-3 text-sm text-slate-500">Conversation Status</div>
          <DonutChart size={96} centerLabel="calls"
            slices={[
              { label: 'Completed', value: data.picked_up },
              { label: 'Hung Up', value: data.hung_up },
              { label: 'Pending', value: data.pending_calls },
            ]}
            ariaLabel={`Completed ${data.picked_up}, hung up ${data.hung_up}, pending ${data.pending_calls}`} />
        </Card>
      </div>

      {/* Row 2 (wireframe): Total no of Calls · PickedUp/Hung Up · Conversion % · Pending Call */}
      <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Calls dialed" value={formatNumber(dialed)} hint={data.failed_calls ? `${formatNumber(data.failed_calls)} could not connect` : 'Picked up + hung up + failed'} />
        <StatCard label="Picked Up / Hung Up" value={`${formatNumber(data.picked_up)} / ${formatNumber(data.hung_up)}`} />
        <StatCard label="Conversion %" value={formatPercent(data.conversion_percent)} hint="Leads out of picked-up calls" />
        <StatCard label="Pending Calls" value={formatNumber(data.pending_calls)} hint="Not dialed yet" />
      </div>
    </div>
  )
}
