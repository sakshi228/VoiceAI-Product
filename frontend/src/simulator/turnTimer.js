// Per-turn benchmark, with the same fields and meaning as valu-e-nable's core/turn_timer.py
// and services/benchmarks.py, so numbers from both products can be compared side by side.
//
//   stt_ms              end of the user's speech  → final transcript
//   llm_ttft_ms         prompt sent               → first token released by the LLM
//   llm_total_ms        prompt sent               → whole answer generated
//   llm_tokens_per_sec  output tokens / (done − first token)
//   tts_first_audio_ms  text sent to TTS          → first audio heard
//   tts_total_ms        text sent to TTS          → all audio played
//   response_delay_ms   end of the user's speech  → first audio of the reply  (what the user waits)
//   status              ok | interrupted | error | no_audio

const ms = (a, b) => (a == null || b == null ? null : Math.round((b - a) * 10) / 10)
const round = (n, d = 6) => (n == null ? null : Math.round(n * 10 ** d) / 10 ** d)

/** Rough token count (≈4 characters per token) when the LLM doesn't report usage. */
export const estimateTokens = (text) => Math.max(1, Math.round((text ?? '').length / 4))

/** Cost of one stage from AI Settings pricing ({ unit, input, output }). Browser stages are free. */
function stageCost(pricing, { inputTokens, outputTokens, seconds, chars } = {}) {
  if (!pricing) return null
  if (pricing.unit === 'per_1m_tokens') {
    if (inputTokens == null && outputTokens == null) return null
    return round(((inputTokens ?? 0) * pricing.input + (outputTokens ?? 0) * (pricing.output ?? 0)) / 1e6)
  }
  if (pricing.unit === 'per_audio_minute') return seconds ? round((seconds / 60) * pricing.input) : null
  if (pricing.unit === 'per_1k_chars') return chars ? round((chars / 1000) * pricing.input) : null
  if (pricing.unit === 'free') return 0
  return null
}

export class TurnTimer {
  constructor({ turnId, models, speechStartAt = null, speechEndAt = null, sttFinalAt = null, pricing = {}, language = null }) {
    Object.assign(this, { turnId, models, speechStartAt, speechEndAt, sttFinalAt, pricing, language })
    this.marks = {}
    this.inputTokens = null
    this.outputTokens = null
    this.llmChunks = 0
    this.ttsChars = 0
    this.error = null
    this.skip = false
  }

  /** Remember when something happened. Only the FIRST call per name counts. */
  mark(name, at = performance.now()) {
    this.marks[name] ??= at
  }

  finish(status, { userText = '', assistantText = '' } = {}) {
    if (this.skip) return null
    const m = this.marks
    if (status === 'ok' && m.first_audio_sent == null) status = 'no_audio'

    const genSec = m.llm_done != null && m.llm_first_token != null ? (m.llm_done - m.llm_first_token) / 1000 : null
    const tokensPerSec = this.outputTokens && genSec && genSec >= 0.05 && this.llmChunks > 1 ? Math.round((this.outputTokens / genSec) * 10) / 10 : null
    const sttAudioSec = this.speechStartAt != null && this.speechEndAt != null ? Math.max(0, (this.speechEndAt - this.speechStartAt) / 1000) : null
    const ttsAudioSec = m.first_audio_sent != null && m.tts_done != null ? Math.max(0, (m.tts_done - m.first_audio_sent) / 1000) : null

    const llmCost = stageCost(this.pricing.llm, { inputTokens: this.inputTokens, outputTokens: this.outputTokens })
    const sttCost = stageCost(this.pricing.stt, { seconds: sttAudioSec })
    const ttsCost = stageCost(this.pricing.tts, { seconds: ttsAudioSec, chars: this.ttsChars })
    const known = [llmCost, sttCost, ttsCost].filter((x) => x != null)

    return {
      ts: new Date().toISOString(),
      turn_no: this.turnId,
      status,
      error: this.error,
      models: this.models,
      user_text: userText,
      assistant_text: assistantText,
      stt_ms: ms(this.speechEndAt ?? this.sttFinalAt, this.sttFinalAt),
      llm_ttft_ms: ms(m.llm_start, m.llm_first_token),
      llm_total_ms: ms(m.llm_start, m.llm_done),
      llm_tokens_per_sec: tokensPerSec,
      input_tokens: this.inputTokens,
      output_tokens: this.outputTokens,
      tts_first_audio_ms: ms(m.tts_start, m.first_audio_sent),
      tts_total_ms: ms(m.tts_start, m.tts_done),
      response_delay_ms: ms(this.speechEndAt ?? this.sttFinalAt, m.first_audio_sent),
      interrupted_after_ms: status === 'interrupted' ? ms(m.first_audio_sent ?? m.llm_start, m.interrupted) : null,
      language: this.language,
      stt_audio_sec: sttAudioSec == null ? null : Math.round(sttAudioSec * 100) / 100,
      tts_audio_sec: ttsAudioSec == null ? null : Math.round(ttsAudioSec * 100) / 100,
      llm_cost_usd: llmCost,
      stt_cost_usd: sttCost,
      tts_cost_usd: ttsCost,
      total_cost_usd: known.length ? round(known.reduce((a, b) => a + b, 0)) : null,
    }
  }
}

function percentile(values, pct) {
  const v = [...values].sort((a, b) => a - b)
  if (!v.length) return null
  const k = ((v.length - 1) * pct) / 100
  const lo = Math.floor(k)
  const hi = Math.min(lo + 1, v.length - 1)
  return Math.round((v[lo] + (v[hi] - v[lo]) * (k - lo)) * 10) / 10
}

/** Typical (p50) and slow-case (p95) numbers. Only finished (ok) turns count for timings. */
export function benchmarkSummary(turns = []) {
  const ok = turns.filter((t) => t.status === 'ok')
  const stat = (f) => {
    const v = ok.map((t) => t[f]).filter((x) => x != null)
    return { p50: percentile(v, 50), p95: percentile(v, 95) }
  }
  const total = (f) => {
    const v = turns.map((t) => t[f]).filter((x) => x != null)
    return v.length ? round(v.reduce((a, b) => a + b, 0)) : null
  }
  const totalCost = total('total_cost_usd')
  return {
    turns: turns.length,
    ok: ok.length,
    interrupted: turns.filter((t) => t.status === 'interrupted').length,
    errors: turns.filter((t) => t.status === 'error' || t.status === 'no_audio').length,
    input_tokens: total('input_tokens'),
    output_tokens: total('output_tokens'),
    cost_usd: {
      llm: total('llm_cost_usd'),
      stt: total('stt_cost_usd'),
      tts: total('tts_cost_usd'),
      total: totalCost,
      per_turn: totalCost != null && turns.length ? round(totalCost / turns.length) : null,
    },
    stt_ms: stat('stt_ms'),
    llm_ttft_ms: stat('llm_ttft_ms'),
    llm_total_ms: stat('llm_total_ms'),
    llm_tokens_per_sec: stat('llm_tokens_per_sec'),
    tts_first_audio_ms: stat('tts_first_audio_ms'),
    tts_total_ms: stat('tts_total_ms'),
    response_delay_ms: stat('response_delay_ms'),
  }
}
