# product-va — Technical Summary (context for an LLM)

Read this before working on the repo. It states what EXISTS vs what is PLANNED, because the docs
describe more than the code implements.

## 1. What the product is
A **Voice AI Campaign Platform**: operators create outbound AI voice-calling campaigns
(upload a call script, upload contacts, pick a dialer, schedule calls), test the bot in a
browser **Simulator**, and view campaign + AI performance analytics (latency, cost per turn).
Target languages: Hindi / English / Hinglish (India). Real telephony is not built yet.

## 2. Stack
| Layer | Tech |
|---|---|
| Backend | Django 6.1, DRF 3.18, Channels 4 + Daphne (ASGI, WebSockets), SQLite |
| Voice pipeline | Cascading STT → LLM → TTS in `backend/voice_engine/` (async Python) |
| STT | Sarvam `saaras:v4` streaming WebSocket, language auto-detect, Sarvam server-side VAD |
| LLM | Google Gemini `gemini-2.5-flash` via `google-genai`, streamed, `thinking_budget: 0` |
| TTS | Sarvam `bulbul:v4-flash`, `en-IN`, 24 kHz PCM, streamed |
| Frontend | React 19, Vite 8, Tailwind 4, react-router 7, plain JS (no TS), oxlint |
| Secrets | `backend/.env`: `SARVAM_API_KEY`, `LLM_API_KEY` (Gemini) |

## 3. Repo layout
```
product-va/
├── backend/                 single Django project (the real one)
│   ├── config/              settings, urls, asgi (HTTP + /ws/simulator/), pagination, ai_models.yaml
│   ├── simulator/           ✅ IMPLEMENTED: models, REST views, WS consumer, persona chat, tests
│   ├── voice_engine/        ✅ IMPLEMENTED: live-call pipeline (session, stt, llm, tts, turn timer)
│   ├── campaigns/ calls/ analytics/ ai_settings/ conversations/ benchmarks/
│   │                        ⚪ EMPTY STUBS (3-line models/views; urls wired at /api/<app>/)
│   └── db.sqlite3
├── frontend/                React app; every screen built
├── services/                ⚪ 4 Django microservice stubs (campaign/call/analytics/ai_settings) with
│                            service_client.py + X-Internal-Token auth. UNUSED experiment — ignore.
└── docs/backend-guide/      00–14: step-by-step guide for building the stub apps (the PLAN)
    docs/dialer-discovery-brief.md   plan for moving the bot onto real phone calls
```

## 4. What actually works today
1. **Live Simulator call** (browser mic ⇄ server ⇄ Sarvam/Gemini) over WebSocket.
2. **Persona** = uploaded campaign script (txt/md/json/pdf/docx → text), stored per campaign.
3. **Text/voice "Test the Persona" chat** over plain HTTP (stateless; client resends history).
4. **Recording storage**: each simulator session saved with audio (BinaryField in DB),
   transcript and per-turn benchmark JSON; audio served with HTTP Range support.
5. Everything else in the UI (campaign list, wizard, schedule, analytics, AI settings) runs on
   **mock data** (`frontend/src/api/mock.js`) because the backend apps are stubs.

## 5. Data model (implemented — `backend/simulator/models.py`)
| Model | Key fields | Notes |
|---|---|---|
| `SimulatorSession` | `campaign_id` (int, not FK), `source` live/upload, `audio` (bytes) + name/mime/size, `transcript` JSON `[{role,text,at_ms}]`, `benchmark` JSON `{turns:[...], summary}`, timestamps | ordered newest first |
| `CampaignPersona` | `campaign_id` (unique int), `campaign_name`, `file_name`, `content` (plain text) | the bot's system-prompt source |

Planned (docs only, not in code): `Campaign`, `CampaignScript`, `Contact`, `CallSchedule`, `Call`,
`AISetting`, `Conversation`, `Turn`, `StageMetric`. `campaign_id` ints will become FKs to `Campaign`.

## 6. API surface (implemented)
Base `/api/` (DRF, pagination `?page=&page_size=` default 10, max 100).
| Method + path | Purpose |
|---|---|
| `GET /api/health/` | liveness |
| `GET/POST /api/simulator/sessions/` | list (filter by campaign, limit) / create recording (multipart: audio + JSON transcript/benchmark) |
| `GET/DELETE /api/simulator/sessions/<pk>/` | detail / delete |
| `GET /api/simulator/sessions/<pk>/audio/` | stream audio, Range requests, `?download` → attachment |
| `GET/PUT/DELETE /api/simulator/personas/<campaign_id>/` | campaign script (file upload or text) |
| `POST .../personas/<id>/prepare/` | returns greeting; 409 no script, 503 keys missing |
| `POST .../personas/<id>/chat/` | `{message, history}` → `{reply}` (Gemini, last 12 turns) |
| `POST .../personas/<id>/transcribe/` | 16 kHz WAV clip → `{text, language}` (Sarvam REST) |
| `WS /ws/simulator/` | live call (protocol below) |

## 7. Live call pipeline (core logic)
Files: `simulator/consumers.py` → `voice_engine/session.py` (`CallSession`) →
`stt_sarvam.py`, `llm_gemini.py`, `tts_sarvam.py`, `turn_timer.py`; models from
`voice_engine/live_models.yaml` (hot-reloaded on file mtime change, prices in USD).

**WebSocket protocol**
- Browser → server: binary = 16 kHz mono PCM16 mic audio; JSON `{"type":"start", campaign, campaign_name, system_prompt, greeting}`, `{"type":"interrupt"}`, `{"type":"greet"}`.
- Server → browser: binary = 24 kHz mono PCM16 bot audio; JSON `persona`, `status`, `ready`,
  `speech_start`, `speech_end`, `final`, `llm_response`, `tts_complete`, `interrupted`,
  `benchmark` (one row per turn), `pipeline_error`, `error`.

**Execution flow**
```
start msg → load CampaignPersona from DB (fallback: script sent by page)
          → system prompt = PERSONA_PROMPT(campaign, script)   (strict: only talk from script, ≤25 words)
          → connect Sarvam STT + TTS in parallel → send "ready"
          → 3 concurrent asyncio tasks:
              receive_from_browser : audio → STT; "interrupt" → cancel; "greet" → queue greeting
              receive_transcripts  : STT events; "final" text → transcripts queue
                                     (a new final utterance cancels the answer in flight)
              answer_turns         : per turn: Gemini stream → full text → TTS stream → audio chunks
```
**Turn-taking rules**
- Greeting: if user is silent ~2 s after start, client sends `greet`; greeting text is fixed (not LLM), not benchmarked.
- Barge-in: browser energy VAD detects sustained speech while bot audio plays (after 300 ms echo guard) → stops playback + sends `interrupt`; server bumps `turn_id`, sets the turn's cancel `Event`, removes the dropped answer from history.
- Stale-turn protection: every send checks `cancel_event.is_set() or turn_id != self.turn_id`.
- Note: LLM output is fully collected before TTS starts (not sentence-streamed into TTS).
- STT socket auto-reconnects on drops; gives up after too many consecutive drops.

**Per-turn benchmark (`TurnTimer`)** — fields: `stt_ms`, `llm_ttft_ms`, `llm_total_ms`,
`llm_tokens_per_sec`, `tts_first_audio_ms`, `tts_total_ms`, `response_delay_ms`
(end of user speech → first bot audio), token counts, per-stage cost, `status`
(ok | interrupted | error | no_audio). Same schema as the sibling product "valu-e-nable" so numbers compare.

## 8. Frontend
- Routes (`src/App.jsx`): `/` campaign list, `/campaigns/new` 5-step wizard (script, persona test,
  contacts, dialer, schedule), `/analytics/:id`, `/analytics/:id/preview`, `/details/:id`,
  `/campaigns/:id/reschedule`, `/schedule`, `/ai-analytics`, `/ai-settings`, `/simulator/:id` (full-screen).
- `src/api/client.js`: all REST calls; `USE_MOCK` is true unless `VITE_USE_MOCK=false` (currently mock).
- `src/api/simulator.js`: always hits the real backend; falls back to **IndexedDB** if Django is unreachable.
- Two call engines in the Simulator:
  - `SarvamCallController.js` — real server pipeline (AudioWorklet 16 kHz capture → WS, `PCMPlayer` for 24 kHz).
  - `CallController.js` — offline: browser Web Speech API STT + speechSynthesis TTS, client-side `turnTimer.js`.
- Dev proxy (`vite.config.js`): `/api` and `/ws` → `BACKEND_URL` (frontend/.env = `http://127.0.0.1:8001`).

## 9. Config files — two different systems (easy to confuse)
| File | Used by | Status |
|---|---|---|
| `backend/voice_engine/live_models.yaml` | live Simulator + persona chat | ✅ in use (Sarvam/Gemini, USD) |
| `backend/config/ai_models.yaml` | planned `ai_settings` / benchmarks modules | ⚪ not wired; `fake_*` adapters, real adapters "NOT written yet", INR placeholder prices |

## 10. Run & test
```
backend:  cd backend; .\venv\Scripts\Activate.ps1; python manage.py migrate; python manage.py runserver 127.0.0.1:8001
frontend: cd frontend; npm install; npm run dev -- --port 5174
tests:    cd backend; python manage.py test simulator
```
`simulator/tests.py` (~700 lines): REST, Range audio, persona upload, persona chat (fake LLM),
TurnTimer, WebSocket call with fake STT/LLM/TTS (barge-in, stale turns, DB persona), STT reconnect,
plus live-provider smoke tests that need real keys.

## 11. Known gaps / caveats
- 6 backend apps are empty; the guide in `docs/backend-guide/` is the build plan.
- No auth, no users, no multi-tenancy; consumers and persona views are CSRF-exempt/open.
- SQLite + audio blobs in DB: fine for dev, not for production (move to S3/object storage).
- CORS lists ports 5173 only; dev works via the Vite proxy.
- No telephony yet: dialer choice (`browser` / `twilio` / `dialmio`) is UI-only; see `docs/dialer-discovery-brief.md`
  (telephony usually needs 8 kHz μ-law ⇄ 16/24 kHz PCM resampling).
- No deployment config (no Docker, CI, or cloud infra).
