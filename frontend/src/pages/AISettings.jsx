import { api } from '../api/client'
import { Badge, Card, ErrorBox, Skeleton, Toolbar } from '../components/ui'
import { formatMoney } from '../lib/format'
import { useAsync } from '../lib/useAsync'

const STAGES = [
  { key: 'stt', title: 'Speech-to-Text', hint: 'Listens to the customer' },
  { key: 'tts', title: 'Text-to-Speech', hint: 'Speaks the reply' },
  { key: 'llm', title: 'Large Language Model', hint: 'Decides what to say' },
]

const priceText = (p) =>
  p.unit === 'per_1m_tokens'
    ? `${formatMoney(p.input)} in · ${formatMoney(p.output)} out per 1M tokens`
    : p.unit === 'per_audio_minute'
      ? `${formatMoney(p.input, 3)} per audio minute`
      : `${formatMoney(p.input, 3)} per 1,000 characters`

export default function AISettings() {
  const { data, error, loading, reload } = useAsync(() => api.getAIConfig(), [])

  return (
    <div>
      <Toolbar title="AI Settings" />

      {error && <ErrorBox message="Could not load the AI settings." onRetry={reload} />}
      {data?.config_error && (
        <div className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900" role="alert">
          The settings file has a mistake, so the last working settings are still in use: {data.config_error}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        {STAGES.map(({ key, title, hint }) => {
          if (loading || !data) return <Skeleton key={key} className="h-36" />
          const active = data.active[key]
          return (
            <Card key={key} className="p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-slate-900">{title}</h2>
                  <p className="text-xs text-slate-500">{hint}</p>
                </div>
                <Badge tone="solid">Default</Badge>
              </div>
              <div className="mt-4 rounded-lg bg-brand-50 px-3 py-2.5">
                <div className="font-medium text-brand-900">{active.label}</div>
                <div className="text-xs text-brand-800">{active.id}</div>
              </div>
              <div className="mt-3 text-xs text-slate-500">Cost: {priceText(active.pricing)}</div>
            </Card>
          )
        })}
      </div>

    </div>
  )
}
