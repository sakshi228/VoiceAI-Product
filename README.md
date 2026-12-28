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

<img width="1358" height="594" alt="image" src="https://github.com/user-attachments/assets/88541dcd-fdd9-4d01-b336-bd8dc02a698e" />

