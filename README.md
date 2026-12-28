# Voice AI Campaign Platform

A web app to create AI voice-calling campaigns (upload a script, upload contacts, pick a dialer, schedule calls) and watch how they perform. Built from the Balsamiq wireframe `Your First Project (1).pdf`.

```
product-va/
├── backend/     Django + Django REST Framework  (YOU build models/serializers/views here)
├── frontend/    React (Vite) + Tailwind CSS      (screens already laid out with mock data)
└── docs/
    └── backend-guide/   Step-by-step guide, one module (model) at a time
```

## Run it (two terminals)

**Backend** (http://127.0.0.1:8000)
```powershell
cd backend
.\venv\Scripts\Activate.ps1
python manage.py migrate
python manage.py runserver 127.0.0.1:8000
```
Check: open http://127.0.0.1:8000/api/health/ → `{"status": "ok", ...}`

**Frontend** (http://localhost:5174)
```powershell
cd frontend
npm install        # first time only
npm run dev -- --port 5174
```
The frontend forwards every `/api/...` request (and the `/ws/...` live-call WebSocket) to Django (see `frontend/vite.config.js`); which Django port is set by `BACKEND_URL` in `frontend/.env` (now `http://127.0.0.1:8000`).

**Live calls in the Simulator** (Sarvam STT/TTS + Gemini) need `SARVAM_API_KEY` and `LLM_API_KEY` in `backend/.env` (see `backend/.env.example`). Models and Sarvam VAD settings: `backend/voice_engine/live_models.yaml`.

## What is already done
- Django project `config` with Django REST Framework + CORS configured.
- Six empty Django apps: `campaigns`, `calls`, `analytics`, `ai_settings`, `conversations`, `benchmarks` (models/urls are stubs for you), plus an empty `voice_engine/` package for the STT → LLM → TTS pipeline.
- React app with every wireframe screen (campaign list, 5-step wizard, campaign analytics, AI performance, AI settings) plus Conversations, Benchmarks and Live calls in the same blue style.
  It runs on **demo data** (`frontend/src/api/mock.js`) until the backend exists; then create `frontend/.env` with `VITE_USE_MOCK=false`. All API calls live in `frontend/src/api/client.js`.
  The colour family is set in one place: the `@theme` block in `frontend/src/index.css`.

## What is yours to do
Open [`docs/backend-guide/00-start-here.md`](docs/backend-guide/00-start-here.md) and follow the modules in order.

Modules 11–14 cover the **cascading voice pipeline**: benchmarking STT / LLM / TTS (first-token time, cost per token, cost per conversation), storing conversations, and running concurrent calls. `backend/voice_engine/` is where the pipeline code goes. **Which model runs STT / LLM / TTS is set in [`backend/config/ai_models.yaml`](backend/config/ai_models.yaml)**: change one line under `active:` and save; the next call uses it (no restart).

> `services/` (4 Django microservice stubs) is a separate, currently unused experiment; the guide targets the single `backend/` project.
