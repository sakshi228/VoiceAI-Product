/** First "Bot: ..." line of the script, or a generic opener. Shared by the Simulator and the wizard's persona chat. */
export function greetingFrom(script, campaignName) {
  const line = script?.match(/^\s*Bot:\s*(.+)$/m)?.[1]
  return (line ?? `Hello! I'm calling about ${campaignName || 'our offer'}. Is this a good time to talk?`)
    .replace(/speaking (with|to) \{name\}/gi, 'speaking with the right person')
    .replace(/,?\s*\{name\}/g, '')
}
