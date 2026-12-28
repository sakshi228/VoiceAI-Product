# Backend Flow — product-va

Legend: 🟢 implemented · ⚪ stub (URL wired, no code yet)

---

## 1. Eagle-eye architecture (who talks to whom)

```mermaid
flowchart LR
    subgraph Browser["Browser (React, :5174)"]
        UI["Pages<br/>CampaignList / Wizard / Analytics"]
        MOCK["api/client.js<br/>(mock.js while VITE_USE_MOCK != false)"]
        SIMAPI["api/simulator.js<br/>(falls back to IndexedDB)"]
        CALL["SarvamCallController.js<br/>mic 16 kHz PCM · player 24 kHz"]
    end

    VITE["Vite dev proxy<br/>/api and /ws → :8001"]

    subgraph Django["Django ASGI (Daphne, :8001) — config/asgi.py"]
        ROUTER{"ProtocolTypeRouter"}
        URLS["config/urls.py<br/>HTTP routes"]
        CONSUMER["simulator/consumers.py<br/>SimulatorCallConsumer"]
        VIEWS["simulator/views.py<br/>sessions + personas"]
        PCHAT["simulator/persona_chat.py<br/>prepare / chat / transcribe"]
        STUBS["⚪ campaigns · calls · analytics<br/>ai_settings · conversations · benchmarks"]
        subgraph VE["voice_engine/"]
            SESSION["session.py<br/>CallSession (orchestrator)"]
            STT["stt_sarvam.py"]
            LLM["llm_gemini.py"]
            TTS["tts_sarvam.py"]
            TIMER["turn_timer.py"]
            CFG["config.py + live_models.yaml<br/>(hot reload)"]
        end
    end

    DB[("SQLite<br/>SimulatorSession<br/>CampaignPersona")]
    SARVAM["Sarvam API<br/>STT saaras:v4 · TTS bulbul:v4-flash"]
    GEMINI["Google Gemini<br/>gemini-2.5-flash"]

    UI --> MOCK
    UI --> SIMAPI
    UI --> CALL
    MOCK -->|"/api/*"| VITE
    SIMAPI -->|"/api/simulator/*"| VITE
    CALL -->|"WS /ws/simulator/"| VITE
    VITE --> ROUTER
    ROUTER -->|http| URLS
    ROUTER -->|websocket| CONSUMER
    URLS --> VIEWS
    URLS --> PCHAT
    URLS --> STUBS
    CONSUMER --> SESSION
    SESSION --> STT
    SESSION --> LLM
    SESSION --> TTS
    SESSION --> TIMER
    SESSION --> CFG
    PCHAT --> LLM
    PCHAT --> STT
    SESSION -->|load persona| DB
    VIEWS --> DB
    PCHAT -->|load persona| DB
    STT <-->|WebSocket| SARVAM
    TTS <-->|WebSocket| SARVAM
    LLM -->|stream| GEMINI
```

---

## 2. API skeleton

```mermaid
flowchart LR
    ROOT["/"] --> ADMIN["/admin/ 🟢"]
    ROOT --> API["/api/"]
    ROOT --> WS["/ws/simulator/ 🟢<br/>WebSocket live call"]

    API --> H["health/ 🟢 GET"]
    API --> SIM["simulator/"]
    API --> C["campaigns/ ⚪"]
    API --> CA["calls/ ⚪"]
    API --> AN["analytics/ ⚪"]
    API --> AI["ai-settings/ ⚪"]
    API --> CO["conversations/ ⚪"]
    API --> BE["benchmarks/ ⚪"]

    SIM --> S1["sessions/<br/>GET list · POST create"]
    SIM --> S2["sessions/&lt;pk&gt;/<br/>GET · DELETE"]
    SIM --> S3["sessions/&lt;pk&gt;/audio/<br/>GET (Range, ?download)"]
    SIM --> P1["personas/&lt;campaign_id&gt;/<br/>GET · PUT · DELETE"]
    SIM --> P2["personas/&lt;id&gt;/prepare/<br/>POST → greeting"]
    SIM --> P3["personas/&lt;id&gt;/chat/<br/>POST {message, history} → reply"]
    SIM --> P4["personas/&lt;id&gt;/transcribe/<br/>POST WAV → text"]
```

| Endpoint | Handler | Reads / writes | External call |
|---|---|---|---|
| `GET /api/health/` | `config/urls.health` | — | — |
| `GET/POST /api/simulator/sessions/` | `views.SessionListCreate` | `SimulatorSession` | — |
| `GET/DELETE …/sessions/<pk>/` | `views.SessionDetail` | `SimulatorSession` | — |
| `GET …/sessions/<pk>/audio/` | `views.session_audio` | `SimulatorSession.audio` | — |
| `GET/PUT/DELETE …/personas/<id>/` | `views.PersonaDetail` (+ `script_text.extract_text`) | `CampaignPersona` | — |
| `GET …/agents/` | `views.AgentList` | `Agent` | — |
| `POST …/personas/<id>/prepare/` | `persona_chat.prepare` | `CampaignPersona` | — |
| `POST …/personas/<id>/chat/` | `persona_chat.chat` | `CampaignPersona` | Gemini |
| `POST …/personas/<id>/transcribe/` | `persona_chat.transcribe` | — | Sarvam STT (REST) |
| `WS /ws/simulator/` | `SimulatorCallConsumer` → `CallSession` | `CampaignPersona` | Sarvam STT + TTS, Gemini |

---

## 3. Live call orchestration (the core flow)

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser<br/>SarvamCallController
    participant C as Consumer
    participant S as CallSession
    participant DB as SQLite
    participant STT as Sarvam STT
    participant L as Gemini
    participant T as Sarvam TTS

    B->>C: WS connect
    B->>C: {"type":"start", campaign, greeting}
    C->>S: create task run(start)
    S->>DB: load CampaignPersona(campaign)
    S->>S: system prompt = PERSONA_PROMPT + script
    par connect in parallel
        S->>STT: connect
        S->>T: connect
    end
    S-->>B: {"type":"ready", models}

    Note over S: 3 tasks run together:<br/>receive_from_browser · receive_transcripts · answer_turns

    opt user silent for 2 s
        B->>C: {"type":"greet"}
        S->>T: fixed greeting text
        T-->>B: 24 kHz audio (not benchmarked)
    end

    loop every turn
        B->>STT: 16 kHz PCM audio (via consumer → session)
        STT-->>B: speech_start / speech_end
        STT->>S: final transcript
        S->>L: history + transcript (stream)
        L-->>S: tokens (first token timed)
        S-->>B: {"type":"llm_response"}
        S->>T: full answer text
        T-->>B: audio chunks (first audio timed)
        S-->>B: {"type":"tts_complete"}
        S-->>B: {"type":"benchmark", row}
    end

    alt barge-in (user talks over bot)
        B->>B: browser VAD stops playback
        B->>C: {"type":"interrupt"}
        S->>S: turn_id++, cancel event, drop answer from history
        S-->>B: {"type":"interrupted"}
    end

    B->>C: WS close
    S->>STT: close
    S->>T: close
```

---

## 4. One turn inside `CallSession.answer_turn`

```mermaid
flowchart TD
    A["transcript from queue"] --> B{"greeting?"}
    B -- yes --> C["response = fixed greeting"]
    B -- no --> D["history.append(user)<br/>stream_llm() → Gemini"]
    D --> E{"stale?<br/>cancelled or turn_id changed"}
    C --> E
    E -- yes --> X["stop: send nothing"]
    E -- no --> F["history.append(assistant)<br/>send llm_response"]
    F --> G["tts.synthesize() → audio chunks"]
    G --> H{"stale?"}
    H -- yes --> X
    H -- no --> I["send audio + tts_complete"]
    X --> Z["finally: TurnTimer.finish()<br/>status ok / interrupted / error"]
    I --> Z
    Z --> Y["send benchmark row"]
```

---

## 5. After the call: saving the recording

```mermaid
sequenceDiagram
    participant B as Browser (simulator.js)
    participant V as SessionListCreate
    participant DB as SQLite
    participant IDB as IndexedDB

    B->>V: POST /api/simulator/sessions/<br/>multipart: audio + transcript + benchmark
    alt backend reachable
        V->>DB: insert SimulatorSession (audio as bytes)
        V-->>B: 201 row (audio_url, download_url)
    else unreachable / 5xx
        B->>IDB: save locally (stored_in = "browser")
    end
    B->>V: GET /sessions/<pk>/audio/ (Range)
    V-->>B: 206 partial audio for seeking
```
