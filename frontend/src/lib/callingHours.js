// Calling hours: every campaign has a daily window (start time – end time). The dialer only
// places calls inside that window, on each switched-on day between the start and end dates.
// Times are "HH:MM" (24-hour), in the campaign's local time (India).

/** "14:30" -> "2:30 pm" */
export function formatTime(hhmm) {
  if (!hhmm) return '—'
  const [h, m] = hhmm.split(':').map(Number)
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`
}

/** "10:00 am – 6:00 pm" */
export const formatHours = (start, end) => (start && end ? `${formatTime(start)} – ${formatTime(end)}` : '—')

/** Problem with the chosen hours, or '' when they're fine. */
export function hoursProblem(startTime, endTime, startDate) {
  if (!startTime || !endTime) return 'Choose a start time and an end time.'
  if (endTime <= startTime) return 'The end time must be after the start time.'
  const today = new Date().toLocaleDateString('en-CA')
  const now = new Date().toTimeString().slice(0, 5)
  if (startDate === today && endTime <= now) return "Today's calling hours are already over. Pick a later end time or start tomorrow."
  return ''
}
