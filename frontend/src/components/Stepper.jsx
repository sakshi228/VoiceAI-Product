// The 5-step progress bar of the "New Campaign" wizard (also used by "Schedule it early").
export const STEPS = ['Campaign Name', 'Create Agent', 'Add Contacts', 'Select Dialer', 'View Contact List Scheduling']

export default function Stepper({ step, skipped = new Set() }) {
  return (
    <ol className="mt-4 grid grid-cols-5 gap-2" aria-label="Progress">
      {STEPS.map((label, i) => {
        const n = i + 1
        const state = n === step ? 'current' : n < step ? (skipped.has(n) ? 'skipped' : 'done') : 'todo'
        return (
          <li key={label} aria-current={state === 'current' ? 'step' : undefined}>
            <div className={`h-1.5 rounded-full ${state === 'todo' ? 'bg-brand-100' : state === 'skipped' ? 'bg-brand-300' : 'bg-brand-600'}`} />
            <div className={`mt-1.5 hidden text-xs sm:block ${state === 'current' ? 'font-medium text-brand-800' : state === 'done' ? 'text-brand-700' : 'text-slate-400'}`}>
              {state === 'done' ? '✓ ' : ''}{label}{state === 'skipped' ? ' (skipped)' : ''}
            </div>
          </li>
        )
      })}
    </ol>
  )
}
