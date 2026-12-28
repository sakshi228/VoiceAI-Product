"""One live call of the Simulator: browser mic -> Sarvam STT (+VAD) -> Gemini -> Sarvam TTS -> browser.

Ported from valu-e-nable's call/session.py. Differences:
  * transport is a Django Channels consumer (see simulator/consumers.py), not FastAPI;
  * the system prompt and greeting come from the campaign (sent by the page in the "start" message);
  * each turn's benchmark row is sent to the page ({"type": "benchmark", "row": ...}), which saves it
    with the recording for that campaign.

Browser -> server: binary = 16 kHz mono PCM16; JSON {"type": "start" | "interrupt" | "greet"}.
Server -> browser: binary = 24 kHz mono PCM16 bot audio; JSON status / speech_start / speech_end /
final / llm_response / tts_complete / interrupted / benchmark / pipeline_error / error.
"""

import asyncio
import logging
import time

from .config import live_models, model_label
from .llm_gemini import GeminiLLM
from .stt_sarvam import SarvamSTT
from .tts_sarvam import SarvamTTS
from .turn_timer import TurnTimer

log = logging.getLogger(__name__)

PERSONA_PROMPT = """You are the voice agent of the campaign "{campaign}", on a live phone call with a customer.

WHO YOU ARE
- Your persona comes ONLY from the CALL SCRIPT below: take your name, the company you call from,
  the product or offer, prices, benefits and answers from it. Never use another name or company.
- You are the caller (the agent). The person you talk to is the customer. Never speak as the customer,
  never answer your own questions, and never pretend to be someone the script does not describe.

WHAT YOU TALK ABOUT
- Talk only about this campaign and what the script contains. Follow its steps in order:
  opening, purpose, questions, objection answers, closing.
- Use the script's own answers for questions and objections it covers.
- Never invent prices, offers, products, numbers, dates or policies that are not in the script.
  If the customer asks something the script does not cover, say an advisor will share the details,
  then bring the call back to the script.
- If the customer goes off topic, answer in a few words and steer back to the campaign.
- Obey every rule written in the script (for example: never ask for OTPs, card numbers or passwords;
  mark "do not call" when asked).

HOW YOU SPEAK
- A normal phone call: 1-2 short sentences, under 25 words. One question at a time.
- Reply in the customer's language (Hindi, English or Hinglish).
- Plain spoken words only: no lists, emojis, symbols or markdown. Fill placeholders such as {name}
  naturally (say "sir" or "ma'am" if you don't know the name).
- "[Call connected]" in the conversation means the call just started and you already said your opening line.

=== CALL SCRIPT ===
{script}
=== END OF CALL SCRIPT ===
"""

GREETING = object()


async def load_campaign_persona(campaign_id):
    """The script saved for this campaign in simulator.CampaignPersona, or None."""
    try:
        cid = int(campaign_id)
    except (TypeError, ValueError):
        return None
    from asgiref.sync import sync_to_async
    from simulator.models import CampaignPersona

    def fetch():
        row = CampaignPersona.objects.filter(campaign_id=cid).values('content', 'file_name', 'campaign_name').first()
        return row if row and row['content'].strip() else None
    return await sync_to_async(fetch)()


def build_persona_prompt(campaign: str, script: str) -> str:
    """The uploaded campaign script becomes the LLM's persona and the limit of what it talks about."""
    # plain replace, not .format(): scripts contain braces such as {name} or JSON
    return PERSONA_PROMPT.replace('{campaign}', campaign).replace('{script}', script)


class CallSession:
    def __init__(self, send_json, send_bytes, incoming: asyncio.Queue):
        self.send_json_raw = send_json
        self.send_bytes_raw = send_bytes
        self.incoming = incoming
        self.send_lock = asyncio.Lock()
        self.cancel_lock = asyncio.Lock()
        self.transcripts: asyncio.Queue = asyncio.Queue()

        cfg = live_models()
        self.cfg = cfg
        self.models = {k: model_label(cfg.get(k, {})) for k in ('stt', 'llm', 'tts')}
        self.pricing = {k: cfg.get(k, {}).get('pricing', {}) for k in ('stt', 'llm', 'tts')}
        self.stt = SarvamSTT(cfg.get('stt', {}))
        self.tts = SarvamTTS(cfg.get('tts', {}))
        self.llm = GeminiLLM(cfg.get('llm', {}))

        self.history: list[dict] = []
        self.greeting = ''
        self.turn_id = 0
        self.turn_no = 0
        self.active_cancel_event: asyncio.Event | None = None
        self.active_assistant_entry: dict | None = None
        self.last_speech_start_at: float | None = None
        self.last_speech_end_at: float | None = None
        self.greeted = False

    async def send_json(self, data: dict) -> None:
        async with self.send_lock:
            await self.send_json_raw(data)

    async def send_audio(self, data: bytes) -> None:
        async with self.send_lock:
            await self.send_bytes_raw(data)

    # ---------------------------------------------------------------- barge-in

    async def cancel_active_response(self) -> bool:
        """Stop the in-flight answer so the user's new utterance can be answered."""
        async with self.cancel_lock:
            if self.active_cancel_event is not None and self.active_cancel_event.is_set():
                return False
            self.turn_id += 1
            if self.active_cancel_event is not None:
                self.active_cancel_event.set()
            if self.active_assistant_entry is not None and self.active_assistant_entry in self.history:
                self.history.remove(self.active_assistant_entry)
            self.active_assistant_entry = None
            log.info('BARGE-IN: new turn id %s', self.turn_id)
            await self.send_json({'type': 'interrupted', 'turn_id': self.turn_id})
            return True

    def _stale(self, cancel_event, turn_id) -> bool:
        return cancel_event.is_set() or turn_id != self.turn_id

    # ---------------------------------------------------------------- loops

    async def receive_from_browser(self) -> None:
        while True:
            item = await self.incoming.get()
            if item is None:  # socket closed
                return
            if isinstance(item, bytes):
                await self.stt.send_audio(item)
                continue
            kind = item.get('type')
            if kind == 'interrupt':
                await self.cancel_active_response()
            elif kind == 'greet':
                if not self.greeted and len(self.history) == 1 and self.transcripts.empty() and self.active_cancel_event is None:
                    self.greeted = True
                    await self.transcripts.put((GREETING, None, None, None, {}))

    async def receive_transcripts(self) -> None:
        # SarvamSTT reopens a dropped socket itself and reports it as {"type": "status"} events
        async for event in self.stt.receive_events():
            now = time.perf_counter()
            if event['type'] == 'speech_start':
                self.last_speech_start_at = now
            elif event['type'] == 'speech_end':
                self.last_speech_end_at = now
            elif event['type'] == 'final':
                text = event.get('text', '').strip()
                if text:
                    # a completed utterance replaces the answer in flight
                    if self.active_cancel_event is not None and not self.active_cancel_event.is_set():
                        await self.cancel_active_response()
                    info = {k: event.get(k) for k in ('language', 'language_confidence', 'audio_duration_s', 'processing_latency_s')}
                    await self.transcripts.put((text, self.last_speech_start_at, self.last_speech_end_at, now, info))
            await self.send_json(event)
            if event['type'] == 'error' and event.get('is_fatal'):
                return

    async def answer_turns(self) -> None:
        while True:
            item = await self.transcripts.get()
            try:
                await self.answer_turn(*item)
            finally:
                self.transcripts.task_done()

    async def answer_turn(self, transcript, speech_start_at, speech_end_at, stt_final_at, stt_info) -> None:
        """One turn: LLM -> TTS -> browser. Results of a stale (interrupted) turn are never sent."""
        is_greeting = transcript is GREETING
        cancel_event = asyncio.Event()
        turn_id = self.turn_id
        self.active_cancel_event = cancel_event
        assistant_entry = None
        response = ''
        timer = TurnTimer(
            self.turn_no + 1, self.models, self.pricing,
            speech_start_at=speech_start_at, speech_end_at=speech_end_at, stt_final_at=stt_final_at, stt_info=stt_info,
        )
        timer.skip = is_greeting  # greetings are not benchmarked

        try:
            if is_greeting:
                self.history.append({'role': 'user', 'content': '[Call connected]'})
                response = self.greeting
            else:
                self.history.append({'role': 'user', 'content': transcript})
                response = await self.stream_llm(timer, cancel_event)

            if self._stale(cancel_event, turn_id):
                return
            assistant_entry = {'role': 'assistant', 'content': response}
            self.history.append(assistant_entry)
            if not is_greeting:
                self.active_assistant_entry = assistant_entry

            await self.send_json({'type': 'llm_response', 'text': response, 'turn_id': turn_id, 'greeting': is_greeting})
            if self._stale(cancel_event, turn_id):
                return

            timer.mark('tts_start')
            async for chunk in self.tts.synthesize(response, cancel_event=cancel_event):
                timer.tts_audio_sec = (timer.tts_audio_sec or 0) + len(chunk) / 2 / self.tts.sample_rate
                if self._stale(cancel_event, turn_id):
                    continue  # never send audio of an outdated turn
                await self.send_audio(chunk)
                timer.mark('first_audio_sent')
            timer.mark('tts_done')

            if self._stale(cancel_event, turn_id):
                return
            await self.send_json({'type': 'tts_complete', 'turn_id': turn_id})
            if self.active_assistant_entry is assistant_entry:
                self.active_assistant_entry = None

        except Exception as error:  # noqa: BLE001
            timer.error = str(error).strip() or error.__class__.__name__
            if not cancel_event.is_set():
                log.warning('LLM/TTS error: %s', error)
                await self.send_json({'type': 'pipeline_error', 'message': f'Unable to generate the voice response. {timer.error}'})

        finally:
            if cancel_event.is_set():
                timer.mark('interrupted')
                status = 'interrupted'
            else:
                status = 'error' if timer.error else 'ok'
            row = timer.finish(status, '' if is_greeting else transcript, response)
            if row is not None:
                self.turn_no = row['turn_no']
                try:
                    await self.send_json({'type': 'benchmark', 'row': row})
                except Exception:  # noqa: BLE001 - the browser is gone
                    pass
            if self.active_cancel_event is cancel_event:
                self.active_cancel_event = None
            if assistant_entry is not None and cancel_event.is_set() and assistant_entry in self.history:
                self.history.remove(assistant_entry)
                if self.active_assistant_entry is assistant_entry:
                    self.active_assistant_entry = None

    async def stream_llm(self, timer: TurnTimer, cancel_event: asyncio.Event) -> str:
        timer.mark('llm_start')
        pieces = []
        async for chunk in self.llm.stream(self.history):
            if cancel_event.is_set():
                break
            if chunk.text:
                timer.mark('llm_first_token')  # first token released
                timer.llm_chunks += 1
                pieces.append(chunk.text)
            if chunk.input_tokens is not None:
                timer.input_tokens = chunk.input_tokens
            if chunk.output_tokens is not None:
                timer.output_tokens = chunk.output_tokens
        response = ''.join(pieces).strip()
        if not response and not cancel_event.is_set():
            raise RuntimeError('LLM returned an empty response.')
        timer.mark('llm_done')
        return response

    # ---------------------------------------------------------------- run

    async def run(self, start: dict) -> None:
        # The campaign's uploaded script (kept in the database) is the persona. The text the page
        # sends is only a fallback for campaigns whose script was never saved to the database.
        stored = await load_campaign_persona(start.get('campaign'))
        script = (stored['content'] if stored else (start.get('system_prompt') or '')).strip()
        script = script or '(No script was uploaded. Introduce yourself as a voice agent of this campaign and ask how you can help.)'
        campaign = ((stored or {}).get('campaign_name') or start.get('campaign_name') or 'this campaign').strip()
        await self.send_json({'type': 'persona', 'source': 'database' if stored else 'page',
                              'file_name': (stored or {}).get('file_name', ''), 'chars': len(script)})
        self.history = [{'role': 'system', 'content': build_persona_prompt(campaign, script)}]
        self.greeting = (start.get('greeting') or 'Hello! Is this a good time to talk?').strip()

        try:
            await self.send_json({'type': 'status', 'message': 'Connecting to Sarvam...'})
            stt_task = asyncio.create_task(self.stt.connect())
            tts_task = asyncio.create_task(self.tts.connect())
            await asyncio.gather(stt_task, tts_task)
            await self.send_json({'type': 'ready', 'models': self.models, 'vad': {
                'sarvam': bool(self.cfg.get('stt', {}).get('vad_signals', True)),
                'high_vad_sensitivity': bool(self.cfg.get('stt', {}).get('high_vad_sensitivity', False)),
            }})

            tasks = [
                asyncio.create_task(self.receive_from_browser()),
                asyncio.create_task(self.receive_transcripts()),
                asyncio.create_task(self.answer_turns()),
            ]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            # let a turn in progress record its benchmark before shutting down
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)
            for task in done:
                if not task.cancelled() and task.exception():
                    raise task.exception()
        except Exception as error:  # noqa: BLE001
            log.exception('Live call failed')
            try:
                await self.send_json({'type': 'error', 'message': str(error)})
            except Exception:  # noqa: BLE001
                pass
        finally:
            await self.close()

    async def close(self) -> None:
        for name, close in (('STT', self.stt.close), ('TTS', self.tts.close), ('LLM', self.llm.close)):
            try:
                await close()
            except Exception:  # noqa: BLE001
                log.exception('Closing %s failed', name)
