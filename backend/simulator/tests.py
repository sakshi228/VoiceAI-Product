"""Tests for the Simulator backend: recordings API, audio streaming, campaign personas,
per-turn benchmarks (TurnTimer) and the live-call WebSocket (with fake Sarvam/Gemini).

Run:   python manage.py test simulator
Live smoke test against the real Sarvam + Gemini APIs (uses your keys, costs a fraction of a cent):
       set RUN_LIVE_TESTS=1 first (PowerShell:  $env:RUN_LIVE_TESTS = '1').
Tests use a throw-away test database; your real data is never touched.
"""

import asyncio
import json
import os
import time
from unittest import mock, skipUnless

from channels.testing import WebsocketCommunicator
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, TransactionTestCase, override_settings

from voice_engine import session as S
from voice_engine.config import live_models
from voice_engine.llm_gemini import LLMChunk
from voice_engine.turn_timer import TurnTimer

from .models import Agent, CampaignPersona, SimulatorSession

HOST = {'HTTP_HOST': '127.0.0.1'}
# Django runs tests with DEBUG=False, where an empty ALLOWED_HOSTS only allows 'testserver'.
LOCAL_HOSTS = override_settings(ALLOWED_HOSTS=['127.0.0.1', 'localhost', 'testserver'])
AUDIO = b'RIFF' + bytes(range(256)) * 4  # 1028 bytes of "audio"


def upload(name='call.webm', data=AUDIO, mime='audio/webm'):
    return SimpleUploadedFile(name, data, content_type=mime)


# ============================================================== REST: health + recordings

@LOCAL_HOSTS
class HealthTests(TestCase):
    def test_health(self):
        r = self.client.get('/api/health/', **HOST)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json()['status'], 'ok')


@LOCAL_HOSTS
class RecordingApiTests(TestCase):
    def create(self, campaign=1, **extra):
        data = {
            'campaign': str(campaign),
            'source': 'live',
            'audio': upload(),
            'transcript': json.dumps([{'role': 'bot', 'text': 'Hello'}, {'role': 'user', 'text': 'Hi'}]),
            'benchmark': json.dumps({'turns': [{'turn_no': 1, 'status': 'ok'}], 'summary': {'turns': 1, 'response_delay_ms': {'p50': 900.0}}}),
            'started_at': '2026-12-07T10:00:00Z',
            'ended_at': '2026-12-07T10:01:00Z',
            'duration_seconds': '60',
        }
        data.update(extra)
        return self.client.post('/api/simulator/sessions/', data, **HOST)

    def test_create_stores_audio_transcript_and_benchmark_in_db(self):
        r = self.create()
        self.assertEqual(r.status_code, 201, r.content)
        body = r.json()
        self.assertEqual(body['campaign_id'], 1)
        self.assertEqual(body['audio_size'], len(AUDIO))
        self.assertEqual(body['audio_url'], f"/api/simulator/sessions/{body['id']}/audio/")
        self.assertTrue(body['download_url'].endswith('?download=1'))
        self.assertEqual(body['transcript'][1]['text'], 'Hi')
        self.assertEqual(body['benchmark']['summary']['response_delay_ms']['p50'], 900.0)
        self.assertEqual(body['duration_seconds'], 60.0)
        row = SimulatorSession.objects.get(pk=body['id'])
        self.assertEqual(bytes(row.audio), AUDIO)  # the audio itself is inside the database
        self.assertEqual(row.audio_mime, 'audio/webm')

    def test_create_without_audio(self):
        r = self.client.post('/api/simulator/sessions/', {'campaign': '2'}, **HOST)
        self.assertEqual(r.status_code, 201)
        self.assertIsNone(r.json()['audio_url'])

    def test_create_requires_campaign(self):
        r = self.client.post('/api/simulator/sessions/', {'source': 'live'}, **HOST)
        self.assertEqual(r.status_code, 400)
        self.assertIn('campaign', r.json())

    def test_create_rejects_bad_json(self):
        r = self.create(benchmark='{not json')
        self.assertEqual(r.status_code, 400)
        self.assertIn('benchmark', r.json())

    def test_create_rejects_too_large_audio(self):
        with mock.patch('simulator.views.MAX_AUDIO_BYTES', 100):
            r = self.create()
        self.assertEqual(r.status_code, 400)
        self.assertIn('audio', r.json())

    def test_unknown_source_falls_back_to_live(self):
        r = self.create(source='hacked')
        self.assertEqual(r.json()['source'], 'live')

    def test_list_filters_by_campaign_newest_first(self):
        a = self.create(campaign=1).json()['id']
        b = self.create(campaign=1).json()['id']
        self.create(campaign=2)
        r = self.client.get('/api/simulator/sessions/?campaign=1', **HOST)
        self.assertEqual(r.status_code, 200)
        self.assertEqual([x['id'] for x in r.json()], [b, a])
        self.assertNotIn('audio', r.json()[0])  # list never ships the audio bytes

    def test_list_limit(self):
        for _ in range(3):
            self.create()
        self.assertEqual(len(self.client.get('/api/simulator/sessions/?campaign=1&limit=2', **HOST).json()), 2)

    def test_detail_and_404(self):
        pk = self.create().json()['id']
        self.assertEqual(self.client.get(f'/api/simulator/sessions/{pk}/', **HOST).json()['id'], pk)
        self.assertEqual(self.client.get('/api/simulator/sessions/999999/', **HOST).status_code, 404)

    def test_delete(self):
        pk = self.create().json()['id']
        self.assertEqual(self.client.delete(f'/api/simulator/sessions/{pk}/', **HOST).status_code, 204)
        self.assertFalse(SimulatorSession.objects.filter(pk=pk).exists())
        self.assertEqual(self.client.delete(f'/api/simulator/sessions/{pk}/', **HOST).status_code, 404)


@LOCAL_HOSTS
class AudioStreamingTests(TestCase):
    def setUp(self):
        self.pk = self.client.post('/api/simulator/sessions/', {'campaign': '1', 'audio': upload('rec.webm')}, **HOST).json()['id']
        self.url = f'/api/simulator/sessions/{self.pk}/audio/'

    def test_full_audio_inline(self):
        r = self.client.get(self.url, **HOST)
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.content, AUDIO)
        self.assertEqual(r['Content-Type'], 'audio/webm')
        self.assertTrue(r['Content-Disposition'].startswith('inline'))
        self.assertEqual(r['Accept-Ranges'], 'bytes')

    def test_download_is_attachment(self):
        r = self.client.get(self.url + '?download=1', **HOST)
        self.assertEqual(r['Content-Disposition'], 'attachment; filename="rec.webm"')

    def test_range_request_for_seeking(self):
        r = self.client.get(self.url, HTTP_RANGE='bytes=10-19', **HOST)
        self.assertEqual(r.status_code, 206)
        self.assertEqual(r.content, AUDIO[10:20])
        self.assertEqual(r['Content-Range'], f'bytes 10-19/{len(AUDIO)}')

    def test_open_and_suffix_ranges(self):
        self.assertEqual(self.client.get(self.url, HTTP_RANGE='bytes=1000-', **HOST).content, AUDIO[1000:])
        self.assertEqual(self.client.get(self.url, HTTP_RANGE='bytes=-5', **HOST).content, AUDIO[-5:])

    def test_range_past_end_is_416(self):
        r = self.client.get(self.url, HTTP_RANGE=f'bytes={len(AUDIO) + 10}-', **HOST)
        self.assertEqual(r.status_code, 416)

    def test_no_audio_is_404(self):
        pk = self.client.post('/api/simulator/sessions/', {'campaign': '1'}, **HOST).json()['id']
        self.assertEqual(self.client.get(f'/api/simulator/sessions/{pk}/audio/', **HOST).status_code, 404)


# ============================================================== REST: campaign personas

@LOCAL_HOSTS
class PersonaApiTests(TestCase):
    url = '/api/simulator/personas/7/'

    def test_put_text_then_get(self):
        r = self.client.put(self.url, json.dumps({'content': 'Bot: Hi, I am Asha.', 'file_name': 's.txt', 'campaign_name': 'Gold Loan'}),
                            content_type='application/json', **HOST)
        self.assertEqual(r.status_code, 200, r.content)
        g = self.client.get(self.url, **HOST).json()
        self.assertEqual((g['content'], g['campaign_name'], g['file_name']), ('Bot: Hi, I am Asha.', 'Gold Loan', 's.txt'))

    def test_upload_txt_file_and_replace(self):
        self.client.post(self.url, {'file': upload('a.txt', b'first script', 'text/plain')}, **HOST)
        r = self.client.post(self.url, {'file': upload('b.txt', b'second script', 'text/plain')}, **HOST)
        self.assertEqual(r.json()['content'], 'second script')
        self.assertEqual(CampaignPersona.objects.filter(campaign_id=7).count(), 1)  # one per campaign

    def test_upload_json_is_pretty_printed(self):
        r = self.client.post(self.url, {'file': upload('s.json', b'{"greeting":"Namaste"}', 'application/json')}, **HOST)
        self.assertIn('\n  "greeting": "Namaste"', r.json()['content'])

    def test_rejects_unknown_type_and_empty(self):
        self.assertEqual(self.client.post(self.url, {'file': upload('x.exe', b'MZ', 'application/octet-stream')}, **HOST).status_code, 400)
        r = self.client.put(self.url, json.dumps({'content': '   '}), content_type='application/json', **HOST)
        self.assertEqual(r.status_code, 400)

    def test_missing_is_404_and_delete(self):
        self.assertEqual(self.client.get('/api/simulator/personas/999/', **HOST).status_code, 404)
        self.client.put(self.url, json.dumps({'content': 'x'}), content_type='application/json', **HOST)
        self.assertEqual(self.client.delete(self.url, **HOST).status_code, 204)
        self.assertEqual(self.client.get(self.url, **HOST).status_code, 404)


@LOCAL_HOSTS
class AgentApiTests(TestCase):
    def put(self, campaign, **data):
        return self.client.put(f'/api/simulator/personas/{campaign}/', json.dumps(data), content_type='application/json', **HOST)

    def agents(self):
        return self.client.get('/api/simulator/agents/', **HOST).json()

    def test_new_agent_never_overwrites_an_older_one(self):
        self.put(7, content='Bot: One', campaign_name='One', agent='new')
        self.put(7, content='Bot: Two', campaign_name='Two', agent='new')  # same campaign id again
        self.assertEqual({(a['name'], a['campaigns']) for a in self.agents()}, {('One', 0), ('Two', 1)})

    def test_rename_updates_the_same_agent(self):
        agent = self.put(7, content='Bot: Hi', campaign_name='Old', agent='new').json()['agent_id']
        self.put(7, content='Bot: Hi', campaign_name='New', agent=agent)
        self.assertEqual([a['name'] for a in self.agents()], ['New'])

    def test_use_existing_agent(self):
        agent = self.put(7, content='Bot: Hi', campaign_name='Priya', agent='new').json()['agent_id']
        r = self.put(8, agent=agent)
        self.assertEqual((r.status_code, r.json()['content'], r.json()['campaign_name']), (200, 'Bot: Hi', 'Priya'))
        self.assertEqual([a['campaigns'] for a in self.agents()], [2])

    def test_replacing_a_script_leaves_other_campaigns_alone(self):
        agent = self.put(7, content='Bot: Hi', campaign_name='Priya', agent='new').json()['agent_id']
        self.put(8, agent=agent)
        self.put(8, content='Bot: Changed', campaign_name='Campaign 8')
        self.assertEqual(CampaignPersona.objects.get(campaign_id=7).content, 'Bot: Hi')
        self.assertEqual(Agent.objects.get(pk=agent).content, 'Bot: Hi')
        self.assertEqual(Agent.objects.count(), 2)

    def test_replacing_an_unshared_script_updates_its_agent(self):
        self.put(7, content='Bot: Hi', campaign_name='Priya', agent='new')
        self.put(7, content='Bot: Changed', campaign_name='Campaign 7')
        self.assertEqual([(a['name'], a['content']) for a in self.agents()], [('Priya', 'Bot: Changed')])

    def test_unknown_agent(self):
        for bad in (999, 'abc'):
            self.assertEqual(self.put(7, agent=bad).status_code, 400)


# ============================================================== REST: persona chat (wizard "Test the Persona")

class FakeChatLLM:
    """Stands in for GeminiLLM: records the messages it was given and answers with a fixed reply."""
    seen = None
    text = 'Namaste! This is Asha from Gold Loan.'

    def __init__(self, cfg):
        pass

    async def reply(self, messages):
        type(self).seen = messages
        return type(self).text

    async def close(self):
        pass


@LOCAL_HOSTS
class PersonaChatApiTests(TransactionTestCase):
    base = '/api/simulator/personas/7/'

    def setUp(self):
        FakeChatLLM.seen, FakeChatLLM.text = None, 'Namaste! This is Asha from Gold Loan.'
        CampaignPersona.objects.create(campaign_id=7, campaign_name='Gold Loan', file_name='s.txt',
                                       content='Bot: Hello, am I speaking with {name}?\nPrice: 499 rupees.')

    def post(self, action, body):
        return self.client.post(self.base + action + '/', json.dumps(body), content_type='application/json', **HOST)

    def test_prepare_returns_greeting_from_the_script(self):
        with mock.patch.dict(os.environ, {'LLM_API_KEY': 'k', 'SARVAM_API_KEY': 'k'}):
            r = self.client.post(self.base + 'prepare/', **HOST)
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual((r.json()['status'], r.json()['greeting'], r.json()['voice_input']), ('ready', 'Hello, am I speaking with the right person?', True))

    def test_prepare_without_script_or_key(self):
        self.assertEqual(self.client.post('/api/simulator/personas/999/prepare/', **HOST).status_code, 409)
        with mock.patch.dict(os.environ, {'LLM_API_KEY': ''}):
            self.assertEqual(self.client.post(self.base + 'prepare/', **HOST).status_code, 503)

    def test_chat_uses_the_script_as_system_prompt_and_sends_history(self):
        history = [{'role': 'assistant', 'content': 'Hello!'}, {'role': 'user', 'content': 'Hi'},
                   {'role': 'assistant', 'content': 'How can I help?'}, {'role': 'bogus', 'content': 'x'}]
        with mock.patch('simulator.persona_chat.GeminiLLM', FakeChatLLM):
            r = self.post('chat', {'message': 'What is the price?', 'history': history})
        self.assertEqual(r.status_code, 200, r.content)
        self.assertEqual(r.json(), {'reply': FakeChatLLM.text})
        roles = [m['role'] for m in FakeChatLLM.seen]
        self.assertEqual(roles, ['system', 'user', 'assistant', 'user'])  # leading bot greeting + bad role dropped
        self.assertIn('Price: 499 rupees.', FakeChatLLM.seen[0]['content'])
        self.assertIn('Gold Loan', FakeChatLLM.seen[0]['content'])
        self.assertEqual(FakeChatLLM.seen[-1]['content'], 'What is the price?')

    def test_chat_validation(self):
        self.assertEqual(self.post('chat', {'message': '  '}).status_code, 400)
        self.assertEqual(self.client.post(self.base + 'chat/', 'not json', content_type='application/json', **HOST).status_code, 400)
        self.assertEqual(self.client.post('/api/simulator/personas/999/chat/', json.dumps({'message': 'hi'}), content_type='application/json', **HOST).status_code, 409)

    def test_chat_provider_failure_is_502(self):
        class Boom(FakeChatLLM):
            async def reply(self, messages):
                raise RuntimeError('quota')
        with mock.patch('simulator.persona_chat.GeminiLLM', Boom):
            self.assertEqual(self.post('chat', {'message': 'hi'}).status_code, 502)

    def test_transcribe_returns_text(self):
        async def fake(cfg, wav):
            return {'text': 'what is the price', 'language': 'en-IN'}
        with mock.patch.dict(os.environ, {'SARVAM_API_KEY': 'k'}), mock.patch('simulator.persona_chat.transcribe_clip', fake):
            r = self.client.post(self.base + 'transcribe/', {'audio': upload('clip.wav', b'RIFF....', 'audio/wav')}, **HOST)
        self.assertEqual((r.status_code, r.json()['text']), (200, 'what is the price'))

    def test_transcribe_errors(self):
        self.assertEqual(self.client.post(self.base + 'transcribe/', {}, **HOST).status_code, 400)
        big = upload('clip.wav', b'0' * (2 * 1024 * 1024 + 1), 'audio/wav')
        self.assertEqual(self.client.post(self.base + 'transcribe/', {'audio': big}, **HOST).status_code, 413)

        async def silence(cfg, wav):
            return {'text': '', 'language': None}
        with mock.patch.dict(os.environ, {'SARVAM_API_KEY': 'k'}), mock.patch('simulator.persona_chat.transcribe_clip', silence):
            r = self.client.post(self.base + 'transcribe/', {'audio': upload('clip.wav', b'RIFF', 'audio/wav')}, **HOST)
        self.assertEqual(r.status_code, 422)


# ============================================================== benchmarks (TurnTimer)

@LOCAL_HOSTS
class TurnTimerTests(TestCase):
    PRICING = {'stt': {'per_minute_usd': 0.006}, 'llm': {'input_per_1m': 0.3, 'output_per_1m': 2.5}, 'tts': {'per_minute_usd': 0.02}}

    def timer(self, **kw):
        t = TurnTimer(1, {'stt': 's', 'llm': 'l', 'tts': 't'}, self.PRICING, speech_start_at=9.0, speech_end_at=10.0, stt_final_at=10.2,
                      stt_info={'audio_duration_s': 1.0, 'language': 'hi-IN', 'processing_latency_s': 0.15}, **kw)
        t.marks = {'llm_start': 10.2, 'llm_first_token': 10.6, 'llm_done': 11.2, 'tts_start': 11.2, 'first_audio_sent': 11.3, 'tts_done': 12.0}
        t.input_tokens, t.output_tokens, t.llm_chunks, t.tts_audio_sec = 500, 30, 5, 3.0
        return t

    def test_all_metrics(self):
        r = self.timer().finish('ok', 'hello', 'hi there')
        self.assertEqual(r['status'], 'ok')
        self.assertAlmostEqual(r['stt_ms'], 200.0, places=0)
        self.assertEqual(r['stt_processing_ms'], 150.0)
        self.assertAlmostEqual(r['llm_ttft_ms'], 400.0, places=0)  # first token released
        self.assertAlmostEqual(r['llm_total_ms'], 1000.0, places=0)
        self.assertEqual(r['llm_tokens_per_sec'], 50.0)  # 30 tokens / 0.6 s
        self.assertAlmostEqual(r['tts_first_audio_ms'], 100.0, places=0)
        self.assertAlmostEqual(r['tts_total_ms'], 800.0, places=0)
        self.assertAlmostEqual(r['response_delay_ms'], 1300.0, places=0)  # end of speech -> first audio
        self.assertEqual(r['language'], 'hi-IN')
        self.assertAlmostEqual(r['llm_cost_usd'], (500 * 0.3 + 30 * 2.5) / 1e6)
        self.assertAlmostEqual(r['stt_cost_usd'], 1.0 / 60 * 0.006)
        self.assertAlmostEqual(r['tts_cost_usd'], 3.0 / 60 * 0.02)
        self.assertAlmostEqual(r['total_cost_usd'], r['llm_cost_usd'] + r['stt_cost_usd'] + r['tts_cost_usd'])

    def test_greeting_is_not_benchmarked(self):
        t = self.timer()
        t.skip = True
        self.assertIsNone(t.finish('ok'))

    def test_no_audio_and_interrupted(self):
        t = self.timer()
        del t.marks['first_audio_sent']
        self.assertEqual(t.finish('ok')['status'], 'no_audio')
        t = self.timer()
        t.marks['interrupted'] = 11.8
        r = t.finish('interrupted')
        self.assertAlmostEqual(r['interrupted_after_ms'], 500.0, places=0)

    def test_mark_keeps_first_time_only(self):
        t = TurnTimer(1, {}, {})
        t.mark('x')
        first = t.marks['x']
        time.sleep(0.01)
        t.mark('x')
        self.assertEqual(t.marks['x'], first)


@LOCAL_HOSTS
class LiveModelsConfigTests(TestCase):
    def test_sarvam_vad_on_and_models_set(self):
        cfg = live_models()
        self.assertEqual(cfg['stt']['provider'], 'sarvam')
        self.assertTrue(cfg['stt']['vad_signals'], 'Sarvam VAD must be enabled')
        self.assertEqual(cfg['tts']['provider'], 'sarvam')
        self.assertEqual(cfg['llm']['provider'], 'gemini')
        for stage in ('stt', 'llm', 'tts'):
            self.assertTrue(cfg[stage]['pricing'], f'{stage} pricing missing')


# ============================================================== live call WebSocket (fake providers)

class FakeSTT:
    instances = []

    def __init__(self, cfg):
        self.q = asyncio.Queue()
        self.audio_frames = 0
        FakeSTT.instances.append(self)

    async def connect(self):
        pass

    async def send_audio(self, chunk):
        self.audio_frames += 1

    async def receive_events(self):
        while True:
            yield await self.q.get()

    async def close(self):
        pass


class FakeLLM:
    histories = []

    def __init__(self, cfg):
        pass

    async def stream(self, history):
        FakeLLM.histories.append([dict(h) for h in history])
        await asyncio.sleep(0.1)
        for word in 'Plans start at 499 rupees a month.'.split(' '):
            yield LLMChunk(text=word + ' ')
            await asyncio.sleep(0.01)
        yield LLMChunk(input_tokens=200, output_tokens=9)

    async def close(self):
        pass


class FakeTTS:
    sample_rate = 24000

    def __init__(self, cfg):
        pass

    async def connect(self):
        pass

    async def synthesize(self, text, cancel_event=None):
        await asyncio.sleep(0.05)
        for _ in range(int(os.environ.get('FAKE_TTS_CHUNKS', '6'))):
            if cancel_event is not None and cancel_event.is_set():
                return
            yield b'\x00\x01' * 2400  # 0.1 s of audio
            await asyncio.sleep(0.05)

    async def close(self):
        pass


@mock.patch.multiple(S, SarvamSTT=FakeSTT, GeminiLLM=FakeLLM, SarvamTTS=FakeTTS)
@LOCAL_HOSTS
class LiveCallWebSocketTests(TransactionTestCase):
    async def open_call(self, **start):
        from config.asgi import application
        FakeSTT.instances.clear()
        FakeLLM.histories.clear()
        c = WebsocketCommunicator(application, '/ws/simulator/', headers=[(b'origin', b'http://localhost:5174'), (b'host', b'localhost')])
        ok, _ = await c.connect()
        self.assertTrue(ok)
        await c.send_json_to({'type': 'start', 'campaign': 5, 'greeting': 'Namaste!', 'system_prompt': 'Page script', **start})
        msgs = await self.collect(c, 0.3)
        self.assertIn('ready', [m['type'] for m in msgs if m != 'audio'])
        return c, msgs

    async def collect(self, c, seconds):
        out, end = [], time.monotonic() + seconds
        while time.monotonic() < end:
            if await c.receive_nothing(timeout=0.02, interval=0.01):
                continue
            o = await c.receive_output(timeout=1)
            out.append('audio' if o.get('bytes') else json.loads(o['text']))
        return out

    async def say(self, text):
        stt = FakeSTT.instances[-1]
        await stt.q.put({'type': 'speech_start'})
        await asyncio.sleep(0.05)
        await stt.q.put({'type': 'speech_end'})
        await asyncio.sleep(0.05)
        await stt.q.put({'type': 'final', 'text': text, 'language': 'en-IN', 'audio_duration_s': 0.6})

    @staticmethod
    def types(msgs):
        return [m if m == 'audio' else m['type'] for m in msgs]

    async def test_ready_reports_models_and_sarvam_vad(self):
        c, msgs = await self.open_call()
        ready = next(m for m in msgs if m != 'audio' and m['type'] == 'ready')
        self.assertTrue(ready['vad']['sarvam'])
        self.assertIn('sarvam', ready['models']['stt'])
        persona = next(m for m in msgs if m != 'audio' and m['type'] == 'persona')
        self.assertEqual(persona['source'], 'page')  # no script saved for campaign 5
        await c.disconnect()

    async def test_mic_audio_reaches_stt(self):
        c, _ = await self.open_call()
        for _ in range(5):
            await c.send_to(bytes_data=b'\x00' * 640)
        await self.collect(c, 0.2)
        self.assertEqual(FakeSTT.instances[-1].audio_frames, 5)
        await c.disconnect()

    async def test_greeting_after_silence_is_not_benchmarked(self):
        c, _ = await self.open_call()
        await c.send_json_to({'type': 'greet'})
        msgs = await self.collect(c, 0.8)
        resp = [m for m in msgs if m != 'audio' and m['type'] == 'llm_response']
        self.assertEqual(resp[0]['text'], 'Namaste!')
        self.assertTrue(resp[0]['greeting'])
        self.assertIn('audio', msgs)
        self.assertNotIn('benchmark', self.types(msgs))
        await c.disconnect()

    async def test_full_turn_streams_reply_and_sends_benchmark(self):
        c, _ = await self.open_call()
        await self.say('how much does it cost')
        msgs = await self.collect(c, 1.5)
        t = self.types(msgs)
        for kind in ('speech_start', 'speech_end', 'final', 'llm_response', 'audio', 'tts_complete', 'benchmark'):
            self.assertIn(kind, t)
        self.assertLess(t.index('final'), t.index('llm_response'))
        row = next(m for m in msgs if m != 'audio' and m['type'] == 'benchmark')['row']
        self.assertEqual(row['status'], 'ok')
        self.assertEqual(row['user_text'], 'how much does it cost')
        for f in ('stt_ms', 'llm_ttft_ms', 'llm_total_ms', 'tts_first_audio_ms', 'tts_total_ms', 'response_delay_ms', 'total_cost_usd'):
            self.assertIsNotNone(row[f], f)
        self.assertGreaterEqual(row['llm_ttft_ms'], 90)  # fake LLM waits 100 ms before the first token
        self.assertLess(row['llm_ttft_ms'], row['llm_total_ms'])
        self.assertEqual((row['input_tokens'], row['output_tokens']), (200, 9))
        await c.disconnect()

    async def test_barge_in_interrupts_and_drops_answer(self):
        with mock.patch.dict(os.environ, {'FAKE_TTS_CHUNKS': '40'}):  # a long answer
            c, _ = await self.open_call()
            await self.say('tell me everything')
            first = await self.collect(c, 0.5)
            self.assertIn('audio', first)
            await c.send_json_to({'type': 'interrupt'})  # browser VAD heard the user
            after = await self.collect(c, 0.6)
        t = self.types(after)
        self.assertIn('interrupted', t)
        self.assertNotIn('tts_complete', t)
        row = next(m for m in after if m != 'audio' and m['type'] == 'benchmark')['row']
        self.assertEqual(row['status'], 'interrupted')
        self.assertLess(t.count('audio'), 5, 'audio kept flowing after the interrupt')
        # the next question must not see the interrupted answer in the history
        await self.say('ok what is the price')
        await self.collect(c, 1.2)
        last_history = FakeLLM.histories[-1]
        self.assertNotIn('Plans start at 499 rupees a month.', [h['content'] for h in last_history if h['role'] == 'assistant'])
        await c.disconnect()

    async def test_new_utterance_replaces_answer_in_flight(self):
        c, _ = await self.open_call()
        await self.say('first question')
        await asyncio.sleep(0.03)  # still waiting for the LLM
        await self.say('second question')
        msgs = await self.collect(c, 1.5)
        rows = [m['row'] for m in msgs if m != 'audio' and m['type'] == 'benchmark']
        self.assertEqual([r['status'] for r in rows], ['interrupted', 'ok'])
        self.assertEqual(rows[-1]['user_text'], 'second question')
        await c.disconnect()

    async def test_persona_from_database_is_the_system_prompt(self):
        from asgiref.sync import sync_to_async
        await sync_to_async(CampaignPersona.objects.create)(campaign_id=5, campaign_name='Gold Loan', file_name='gold.txt',
                                                            content='Bot: I am Meera from Gold Finance. Gold loan at 9% interest.')
        c, msgs = await self.open_call()
        persona = next(m for m in msgs if m != 'audio' and m['type'] == 'persona')
        self.assertEqual((persona['source'], persona['file_name']), ('database', 'gold.txt'))
        await self.say('who are you')
        await self.collect(c, 1.0)
        system = FakeLLM.histories[-1][0]
        self.assertEqual(system['role'], 'system')
        self.assertIn('Meera from Gold Finance', system['content'])
        self.assertNotIn('Page script', system['content'])
        await c.disconnect()

    async def test_missing_api_key_reports_error(self):
        from config.asgi import application
        with mock.patch.object(S, 'SarvamSTT', side_effect=RuntimeError('SARVAM_API_KEY is not set.')):
            c = WebsocketCommunicator(application, '/ws/simulator/', headers=[(b'origin', b'http://localhost:5174'), (b'host', b'localhost')])
            await c.connect()
            await c.send_json_to({'type': 'start', 'campaign': 1})
            msg = await c.receive_json_from(timeout=2)
        self.assertEqual(msg['type'], 'error')
        self.assertIn('SARVAM_API_KEY', msg['message'])


# ============================================================== live smoke test (real Sarvam + Gemini)

@skipUnless(os.environ.get('RUN_LIVE_TESTS') == '1', 'set RUN_LIVE_TESTS=1 to call the real Sarvam and Gemini APIs')
@LOCAL_HOSTS
class LiveProviderSmokeTests(TestCase):
    """Real network calls with the keys in backend/.env. Proves keys, models and VAD settings work."""

    def test_gemini_streams_first_token(self):
        async def run():
            llm = S.GeminiLLM(live_models()['llm'])
            start, first, text, usage = time.perf_counter(), None, '', None
            async for chunk in llm.stream([{'role': 'system', 'content': 'Reply in five words.'}, {'role': 'user', 'content': 'Say hello.'}]):
                if chunk.text:
                    first = first or time.perf_counter()
                    text += chunk.text
                if chunk.output_tokens is not None:
                    usage = (chunk.input_tokens, chunk.output_tokens)
            await llm.close()
            return text, (first - start) * 1000, usage
        text, ttft, usage = asyncio.run(run())
        print(f'\n  Gemini: "{text.strip()}"  first token {ttft:.0f} ms  tokens {usage}')
        self.assertTrue(text.strip())

    def test_sarvam_tts_then_stt_with_vad(self):
        async def run():
            tts = S.SarvamTTS(live_models()['tts'])
            t0, first, pcm = time.perf_counter(), None, b''
            async for chunk in tts.synthesize('Hello, I would like to know the price of the insurance plan.'):
                first = first or time.perf_counter()
                pcm += chunk
            await tts.close()
            # resample 24 kHz -> 16 kHz for STT (take 2 of every 3 samples is fine for a smoke test)
            import array
            s24 = array.array('h', pcm[: len(pcm) // 2 * 2])
            s16 = array.array('h', (s24[i] for i in range(len(s24)) if i % 3 != 2))
            silence = array.array('h', [0] * 16000)  # 1 s of silence so Sarvam VAD ends the speech
            audio = (s16 + silence + silence).tobytes()

            stt = S.SarvamSTT(live_models()['stt'])
            await stt.connect()
            events = []

            async def listen():
                async for e in stt.receive_events():
                    events.append(e)
                    if e['type'] == 'final':
                        return

            task = asyncio.create_task(listen())
            for i in range(0, len(audio), 640):  # 20 ms frames, in real time-ish
                await stt.send_audio(audio[i:i + 640])
                await asyncio.sleep(0.005)
            try:
                await asyncio.wait_for(task, timeout=20)
            finally:
                await stt.close()
            return (first - t0) * 1000, len(pcm) / 2 / 24000, events
        tts_first_ms, seconds, events = asyncio.run(run())
        kinds = [e['type'] for e in events]
        final = next(e for e in events if e['type'] == 'final')
        print(f'\n  Sarvam TTS: first audio {tts_first_ms:.0f} ms, {seconds:.1f} s of speech')
        print(f'  Sarvam STT events: {kinds}  ->  "{final["text"]}" ({final.get("language")})')
        self.assertIn('speech_start', kinds, 'Sarvam VAD did not report START_SPEECH')
        self.assertIn('price', final['text'].lower())


# ============================================================== Sarvam STT: reconnect after a dropped socket

class FlakySocket:
    """Yields the given messages, then ends the way a dropped socket does (`drop`) or cleanly (None)."""

    def __init__(self, messages, drop=None):
        self.messages, self.drop = list(messages), drop

    async def transcribe(self, **_):
        if self.drop:
            raise self.drop

    def __aiter__(self):
        return self._iter()

    async def _iter(self):
        for m in self.messages:
            yield m
        if self.drop:
            raise self.drop


def final_msg(text):
    return mock.Mock(type='data', data=mock.Mock(transcript=text, language_code='en-IN', language_probability=1, metrics=None))


class SttReconnectTests(TestCase):
    def make(self, sockets):
        from voice_engine import stt_sarvam
        stt = stt_sarvam.SarvamSTT.__new__(stt_sarvam.SarvamSTT)
        stt.client, stt.cfg, stt.sample_rate = None, {}, 16000
        stt._options, stt._reconnecting, stt._closed = {}, False, False
        stt._stack = stt_sarvam.AsyncExitStack()
        queue = list(sockets)

        async def fake_open():
            stt._stack = stt_sarvam.AsyncExitStack()
            item = queue.pop(0)
            if isinstance(item, Exception):
                raise item
            stt._ws = item
        stt._open = fake_open
        return stt

    def collect(self, stt):
        async def run():
            await stt._open()
            with mock.patch('voice_engine.stt_sarvam.asyncio.sleep', mock.AsyncMock()):
                return [e async for e in stt.receive_events()]
        return asyncio.run(run())

    def test_dropped_socket_is_reopened_and_the_call_goes_on(self):
        reset = ConnectionResetError(10054, 'forcibly closed by the remote host')
        stt = self.make([FlakySocket([final_msg('hello')], drop=reset), FlakySocket([final_msg('price please')])])
        stt._closed = False

        async def run():
            await stt._open()
            out = []
            with mock.patch('voice_engine.stt_sarvam.asyncio.sleep', mock.AsyncMock()):
                async for e in stt.receive_events():
                    out.append(e)
                    if e.get('text') == 'price please':
                        stt._closed = True
                        break
            return out
        events = asyncio.run(run())
        self.assertEqual([e['type'] for e in events], ['final', 'status', 'status', 'final'])
        self.assertEqual(events[-1]['text'], 'price please')

    def test_gives_up_after_too_many_drops_in_a_row(self):
        from voice_engine.stt_sarvam import MAX_RECONNECTS
        reset = ConnectionResetError(10054, 'reset')
        stt = self.make([FlakySocket([], drop=reset) for _ in range(MAX_RECONNECTS + 1)])
        with self.assertRaises(ConnectionResetError):
            self.collect(stt)

    def test_audio_sent_while_dropped_does_not_end_the_call(self):
        stt = self.make([FlakySocket([], drop=ConnectionResetError('reset'))])

        async def run():
            await stt._open()
            await stt.send_audio(b'\0' * 640)  # must not raise
            stt._ws, stt._reconnecting = None, True
            await stt.send_audio(b'\0' * 640)  # dropped quietly while reopening
        asyncio.run(run())

    def test_close_ends_the_stream_without_reconnecting(self):
        stt = self.make([FlakySocket([final_msg('bye')], drop=ConnectionResetError('reset'))])

        async def run():
            await stt._open()
            out = []
            async for e in stt.receive_events():
                out.append(e)
                stt._closed = True  # the call is hanging up
            return out
        self.assertEqual([e['type'] for e in asyncio.run(run())], ['final'])
