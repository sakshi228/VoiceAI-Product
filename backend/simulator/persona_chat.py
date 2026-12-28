"""Text/voice chat with a campaign's bot persona (wizard step 2, "Test the Persona").

Same brain as the live Simulator call (voice_engine/session.py): the script saved in
simulator.CampaignPersona becomes the system prompt through build_persona_prompt(), and the same
Gemini model/settings from live_models.yaml answer. Only the transport differs: plain JSON over HTTP.

POST /api/simulator/personas/<id>/prepare/     -> 200 {status, greeting} | 409 no script | 503 keys missing
POST /api/simulator/personas/<id>/chat/        {message, history?[{role, content}]} -> {reply}
POST /api/simulator/personas/<id>/transcribe/  multipart `audio` (16 kHz mono WAV) -> {text, language}

The server keeps no chat state: the page sends the last turns back with every message.
"""

import json
import logging
import re

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from voice_engine.config import live_models, secret
from voice_engine.llm_gemini import GeminiLLM
from voice_engine.session import build_persona_prompt, load_campaign_persona
from voice_engine.stt_sarvam import transcribe_clip

log = logging.getLogger(__name__)

MAX_HISTORY = 12            # turns sent to the model (keeps the prompt small and the reply fast)
MAX_MESSAGE_CHARS = 1000
MAX_CLIP_BYTES = 2 * 1024 * 1024  # ~60 s of 16 kHz mono 16-bit; Sarvam's REST endpoint takes < 30 s anyway

NO_SCRIPT = 'Upload a script first: the bot uses it as its persona.'


def _error(message, status):
    return JsonResponse({'detail': message}, status=status)


def _greeting(script: str, campaign: str) -> str:
    """First "Bot: ..." line of the script (as the Simulator page does), else a generic opener."""
    line = re.search(r'^\s*Bot:\s*(.+)$', script, re.M)
    text = line.group(1) if line else f"Hello! I'm calling about {campaign or 'our offer'}. Is this a good time to talk?"
    text = re.sub(r'speaking (with|to) \{name\}', 'speaking with the right person', text, flags=re.I)
    return re.sub(r',?\s*\{name\}', '', text).strip()


def _missing_keys(*names):
    for name in names:
        try:
            secret(name)
        except RuntimeError as e:
            return str(e)
    return ''


@csrf_exempt
@require_POST
async def prepare(request, campaign_id):
    """Everything that can fail is checked here, once, so the chat itself can just work."""
    persona = await load_campaign_persona(campaign_id)
    if not persona:
        return _error(NO_SCRIPT, 409)
    problem = _missing_keys('LLM_API_KEY')
    if problem:
        return _error(problem, 503)
    return JsonResponse({
        'status': 'ready',
        'file_name': persona['file_name'],
        'greeting': _greeting(persona['content'], persona['campaign_name']),
        'voice_input': not _missing_keys('SARVAM_API_KEY'),
    })


def _history(raw) -> list[dict]:
    """Keep only well-formed user/assistant turns, newest MAX_HISTORY of them."""
    turns = []
    for item in raw if isinstance(raw, list) else []:
        role = item.get('role') if isinstance(item, dict) else None
        content = str(item.get('content') or '').strip()[:MAX_MESSAGE_CHARS] if role in ('user', 'assistant') else ''
        if content:
            turns.append({'role': role, 'content': content})
    turns = turns[-MAX_HISTORY:]
    while turns and turns[0]['role'] != 'user':  # the model wants to start with the customer's turn
        turns.pop(0)
    return turns


@csrf_exempt
@require_POST
async def chat(request, campaign_id):
    try:
        body = json.loads(request.body or b'{}')
    except ValueError:
        return _error('Send JSON: {"message": "..."}.', 400)
    message = str(body.get('message') or '').strip()[:MAX_MESSAGE_CHARS]
    if not message:
        return _error('Type a message first.', 400)

    persona = await load_campaign_persona(campaign_id)
    if not persona:
        return _error(NO_SCRIPT, 409)

    prompt = build_persona_prompt(persona['campaign_name'] or 'this campaign', persona['content'].strip())
    messages = [{'role': 'system', 'content': prompt}, *_history(body.get('history')), {'role': 'user', 'content': message}]

    try:
        llm = GeminiLLM(live_models().get('llm', {}))
    except RuntimeError as e:  # LLM_API_KEY missing
        return _error(str(e), 503)
    try:
        reply = await llm.reply(messages)
    except Exception:  # noqa: BLE001 - provider error, quota, network...
        log.exception('Persona chat failed')
        return _error('The bot could not answer just now. Please try again.', 502)
    finally:
        await llm.close()
    if not reply:
        return _error('The bot gave an empty answer. Please try again.', 502)
    return JsonResponse({'reply': reply})


@csrf_exempt
@require_POST
async def transcribe(request, campaign_id):
    upload = request.FILES.get('audio')
    if not upload:
        return _error('Send the recording as the "audio" file.', 400)
    if upload.size > MAX_CLIP_BYTES:
        return _error('That recording is too long. Keep it under 30 seconds.', 413)
    problem = _missing_keys('SARVAM_API_KEY')
    if problem:
        return _error(problem, 503)
    try:
        result = await transcribe_clip(live_models().get('stt', {}), upload.read())
    except Exception:  # noqa: BLE001
        log.exception('Persona transcription failed')
        return _error('Could not turn the recording into text. Please try again.', 502)
    if not result['text']:
        return _error("I couldn't hear anything. Please try again.", 422)
    return JsonResponse(result)
