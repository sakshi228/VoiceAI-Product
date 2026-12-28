"""Per-turn benchmark of a live call (same fields as valu-e-nable's core/turn_timer.py).

  stt_ms              Sarvam VAD end of speech   -> final transcript
  llm_ttft_ms         prompt sent                -> first token released
  llm_total_ms        prompt sent                -> whole answer
  tts_first_audio_ms  text sent to Sarvam TTS    -> first audio chunk sent to the browser
  tts_total_ms        text sent to Sarvam TTS    -> all audio generated
  response_delay_ms   end of speech              -> first audio chunk sent (what the user waits)
"""

import time


def _ms(start, end):
    return None if start is None or end is None else round((end - start) * 1000, 1)


def _per_minute(pricing, seconds):
    rate = (pricing or {}).get('per_minute_usd')
    return None if rate is None or not seconds else seconds / 60.0 * float(rate)


def _llm_cost(pricing, tokens_in, tokens_out):
    p_in, p_out = (pricing or {}).get('input_per_1m'), (pricing or {}).get('output_per_1m')
    if p_in is None or p_out is None or (tokens_in is None and tokens_out is None):
        return None
    return ((tokens_in or 0) * float(p_in) + (tokens_out or 0) * float(p_out)) / 1_000_000


class TurnTimer:
    def __init__(self, turn_no, models, pricing, speech_start_at=None, speech_end_at=None, stt_final_at=None, stt_info=None):
        self.turn_no = turn_no
        self.models = models
        self.pricing = pricing or {}
        self.speech_start_at = speech_start_at
        self.speech_end_at = speech_end_at
        self.stt_final_at = stt_final_at
        self.stt_info = stt_info or {}
        self.marks: dict[str, float] = {}
        self.input_tokens = None
        self.output_tokens = None
        self.llm_chunks = 0
        self.tts_audio_sec = None
        self.error = None
        self.skip = False

    def mark(self, name):
        """Only the FIRST call per name counts."""
        self.marks.setdefault(name, time.perf_counter())

    def finish(self, status, user_text='', assistant_text=''):
        if self.skip:
            return None
        m = self.marks
        if status == 'ok' and 'first_audio_sent' not in m:
            status = 'no_audio'
        reference = self.speech_end_at or self.stt_final_at

        gen = (m['llm_done'] - m['llm_first_token']) if 'llm_done' in m and 'llm_first_token' in m else None
        tps = round(self.output_tokens / gen, 1) if self.output_tokens and gen and gen >= 0.05 and self.llm_chunks > 1 else None

        stt_audio = self.stt_info.get('audio_duration_s')
        if stt_audio is None and self.speech_start_at and self.speech_end_at:
            stt_audio = max(0.0, self.speech_end_at - self.speech_start_at)
        llm_cost = _llm_cost(self.pricing.get('llm'), self.input_tokens, self.output_tokens)
        stt_cost = _per_minute(self.pricing.get('stt'), stt_audio)
        tts_cost = _per_minute(self.pricing.get('tts'), self.tts_audio_sec)
        known = [c for c in (llm_cost, stt_cost, tts_cost) if c is not None]
        latency = self.stt_info.get('processing_latency_s')

        return {
            'ts': time.strftime('%Y-%m-%dT%H:%M:%S'),
            'turn_no': self.turn_no,
            'status': status,
            'error': self.error,
            'models': self.models,
            'user_text': user_text,
            'assistant_text': assistant_text,
            'stt_ms': _ms(self.speech_end_at, self.stt_final_at) if self.speech_end_at else None,
            'stt_processing_ms': round(latency * 1000, 1) if latency is not None else None,
            'llm_ttft_ms': _ms(m.get('llm_start'), m.get('llm_first_token')),
            'llm_total_ms': _ms(m.get('llm_start'), m.get('llm_done')),
            'llm_tokens_per_sec': tps,
            'input_tokens': self.input_tokens,
            'output_tokens': self.output_tokens,
            'tts_first_audio_ms': _ms(m.get('tts_start'), m.get('first_audio_sent')),
            'tts_total_ms': _ms(m.get('tts_start'), m.get('tts_done')),
            'response_delay_ms': _ms(reference, m.get('first_audio_sent')),
            'interrupted_after_ms': _ms(m.get('first_audio_sent') or m.get('llm_start'), m.get('interrupted')) if status == 'interrupted' else None,
            'language': self.stt_info.get('language'),
            'language_confidence': self.stt_info.get('language_confidence'),
            'stt_audio_sec': round(stt_audio, 2) if stt_audio else None,
            'tts_audio_sec': round(self.tts_audio_sec, 2) if self.tts_audio_sec else None,
            'llm_cost_usd': llm_cost,
            'stt_cost_usd': stt_cost,
            'tts_cost_usd': tts_cost,
            'total_cost_usd': sum(known) if known else None,
        }
