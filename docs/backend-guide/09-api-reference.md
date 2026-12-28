# 09 · API Reference & Connecting React

The complete list of endpoints you will have built after module 08, mapped to the wireframe screens. Keep this open while wiring the frontend.

Base URL (dev): `/api` (Vite proxies to `http://127.0.0.1:8000`).

## Endpoint table

| Screen / step | Method | URL | Body → Response |
|---|---|---|---|
| Campaign list | GET | `/api/campaigns/?page=1` | → `{count, next, previous, results:[campaign…]}` |
| Step 1 name | POST | `/api/campaigns/` | `{name}` → campaign (status `draft`) |
| Step 2 upload script | POST | `/api/campaigns/<id>/script/` | multipart `file` → script |
| Step 2 view script | GET | `/api/campaigns/<id>/script/` | → script / 404 |
| Step 2 test persona | POST | `/api/campaigns/<id>/test-persona/` | `{message}` → `{reply}` |
| Step 3 upload CSV | POST | `/api/campaigns/<id>/contacts/upload/` | multipart `file` → `{created, skipped, errors}` |
| Step 3 CSV template | GET | `/api/campaigns/contacts-template/` | → CSV download |
| Step 3 dates + calling hours / Step 4 dialer | PATCH | `/api/campaigns/<id>/` | `{start_date, end_date, start_time, end_time}` (times `"HH:MM"`) / `{dialer}` → campaign |
| Contacts list | GET | `/api/campaigns/<id>/contacts/` | → paginated contacts |
| Step 5 generate schedule | POST | `/api/campaigns/<id>/schedule/` | → `{contacts_selected, rows[]}` |
| Step 5 show schedule | GET | `/api/campaigns/<id>/schedule/` | → same shape |
| Step 5 toggle a day | PATCH | `/api/campaigns/schedule/<rowId>/` | `{is_enabled}` → row |
| Step 5 Edit (+ / −) | PATCH | `/api/campaigns/schedule/<rowId>/` | `{contacts_to_dial}` → row (launch / reschedule return 400 unless all days add up to the contacts) |
| Step 5 Submit | POST | `/api/campaigns/<id>/launch/` | → campaign / 400 `{problems[]}` |
| Schedule tab | GET | `/api/campaigns/?status=scheduled&search=&page=&page_size=` | → scheduled campaigns, soonest start first; `search` = name contains (any case); `page_size` 10/20/50/100 |
| Campaign Preview (1) | GET | `/api/campaigns/<id>/details/` | → name, status, dialer, dates, script file info, contacts count + 5, schedule summary, `editable` |
| Campaign Preview (2) | GET | `/api/campaigns/<id>/script/` | → `{file, content, uploaded_at}` (text shown on the right) |
| Schedule it early | POST | `/api/campaigns/<id>/reschedule/` | `{start_date, end_date, start_time?, end_time?, disabled_dates?, contacts_per_day?}` (`contacts_per_day`: `{"YYYY-MM-DD": n}`) → campaign / 400 `{problems[]}` |
| Campaign Analytics | GET | `/api/analytics/campaigns/<id>/` | → stat object |
| AI Performance | GET | `/api/analytics/ai-performance/?campaign=&days=` | → stats + trends |
| AI Settings screen | GET | `/api/ai-settings/` | → `{active:{stt,llm,tts}, available:{…}, config_error, loaded_at}` read from `config/ai_models.yaml` |
| Campaign Detail tab | GET | `/api/calls/?campaign=&status=&page=&page_size=` | → calls in date order: `contact_name`, `contact_phone`, `status`, `started_at` (happened) / `scheduled_for` (planned) |
| Persona: get ready | POST | `/api/campaigns/<id>/persona/prepare/` | → `{status:"ready"}` / 409 `{status:"error", detail}` (drives the loading strip) |
| Persona: status | GET | `/api/campaigns/<id>/persona/status/` | → `{status, detail}` |
| Reload model YAML | POST | `/api/ai-settings/reload/` | → config or 400 `{config_error}` |
| Campaign model override | GET/PATCH | `/api/ai-settings/campaign/<id>/` | `{stt_model?, llm_model?, tts_model?}` → `{overrides, effective}` |
| Start a conversation | POST | `/api/conversations/` | `{source, stt_model, llm_model, tts_model}` → conversation |
| Log an exchange | POST | `/api/conversations/<id>/turns/` | `{user_text, assistant_text, e2e_latency_ms, metrics[3]}` → turn (cost computed server-side) |
| End a conversation | POST | `/api/conversations/<id>/end/` | `{reason}` |
| Conversation detail | GET | `/api/conversations/<id>/` | transcript + metrics per turn |
| Conversation cost/speed | GET | `/api/conversations/<id>/summary/` | per-stage totals |
| Model leaderboard | GET | `/api/benchmarks/models/?stage=llm&days=7&campaign=` | first-token avg/p50/p95, cost per turn / conversation / 1K tokens |
| Pipeline leaderboard | GET | `/api/benchmarks/pipelines/?days=7` | cost per conversation + e2e latency per STT+LLM+TTS combination |

## The wizard flow, as API calls

```
Step 1  Next → POST  /api/campaigns/            {name}                     → id=7
Step 2  Next → POST  /api/campaigns/7/script/    file
Step 3  Next → POST  /api/campaigns/7/contacts/upload/  file
               PATCH /api/campaigns/7/           {start_date,end_date,start_time,end_time}
Step 4  Next → PATCH /api/campaigns/7/           {dialer}
               POST  /api/campaigns/7/schedule/  (generates rows)
Step 5  toggle → PATCH /api/campaigns/schedule/<row>/ {is_enabled}
        Submit → POST  /api/campaigns/7/launch/
```
The frontend wizard (`frontend/src/pages/NewCampaign.jsx`) currently keeps everything in React state and only `console.log`s on Submit. Once the endpoints exist, call them **at each "Next"** so progress is saved on the server (the user can close the tab and resume the draft).

## Connecting the React app (pattern)

1. Add a function in `frontend/src/api/client.js`:
   ```js
   listCampaigns: () => request('/campaigns/'),
   createCampaign: (data) => request('/campaigns/', { method: 'POST', body: JSON.stringify(data) }),
   uploadScript: (id, file) => {
     const fd = new FormData(); fd.append('file', file)
     return request(`/campaigns/${id}/script/`, { method: 'POST', body: fd })
   },
   ```
   (`FormData` bodies are handled by `request()` — it skips the JSON header so the browser sets the multipart boundary.)
2. In the page, fetch in `useEffect`:
   ```jsx
   const [campaigns, setCampaigns] = useState([])
   useEffect(() => { api.listCampaigns().then((d) => setCampaigns(d.results)) }, [])
   ```
3. Replace `import { campaigns } from '../data/mock'` with that state. Do one screen at a time.

## Error format you will see from DRF

```json
{ "end_date": ["End date must be on or after the start date."] }   // field errors → 400
{ "detail": "Not found." }                                           // 404
{ "problems": ["Upload contacts (step 3)."] }                        // our launch errors → 400
```

➡️ Next: [`10-practice-and-testing.md`](10-practice-and-testing.md)
