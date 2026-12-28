# 00 · Start Here

This guide teaches you to build the backend **one module at a time**. You write the code; the guide tells you *what* to build, *why*, and gives a reference answer to check yourself against.

## 1. What are we building? (the product in plain words)

From the wireframe, a user can:

| Screen | What the user does | What the backend must provide |
|---|---|---|
| **Campaign list** | Sees all campaigns in a table; clicks *Create Campaign* | List of campaigns with call counts, days, avg duration, lead status |
| **New Campaign – Step 1** | Types a campaign name | Create a campaign (draft) |
| **Step 2 – Create Agent** | Names the agent, uploads its script, then talks or chats with it to "Test the Persona" | Store script file; an endpoint that replies as the bot |
| **Step 3 – Add Contacts** | Uploads a CSV of people to call, picks start/end date | Parse CSV → contacts; save dates; a downloadable CSV template |
| **Step 4 – Select Dialer** | Picks *Live in browser / Twilio / Dialmio* | Save dialer on campaign |
| **Step 5 – Scheduling** | Sees a table (date, contacts to dial, enable/disable), clicks Submit | Generate the schedule; toggle rows; launch campaign |
| **Campaign Analytics** | Sees totals, cost/call, avg duration, lead vs not-lead, picked-up vs hung-up, conversion %, pending | One endpoint returning aggregated numbers |
| **AI Performance & Usage** | Sees avg tokens/call, avg latency, failed calls, lead rate + 3 charts | Aggregated numbers + time-series + error breakdown |
| **AI Settings** | Chooses Speech-to-Text, Text-to-Speech, LLM (defaults: Sarvam AI, Sarvam AI, GPT-4.0-mini) | Get/update settings |

> ⚠️ **Wireframe quirk to confirm with your team:** in the campaign-list table the column "No of calls Completed" shows durations like `2 min 30 sec`, and "Pending" shows `Lead / Not Lead`. This looks like mislabelled columns. This guide assumes the *intended* meaning: **avg call duration** and **lead status**. Calls completed / pending counts are computed from the `Call` table anyway, so you can relabel without changing the database.

## 2. The big picture

```
 React (browser)  ──/api/...──▶  Django REST Framework  ──▶  Database (SQLite for now)
   fetch()  JSON                  urls → views → serializers → models
```

Every feature follows the **same 5-step pattern**. Practise it until it is automatic:

1. **Model** (`models.py`) – a Python class = a database table.
2. **Migration** – `python manage.py makemigrations` then `migrate` – creates the table.
3. **Serializer** (`serializers.py`) – converts model ⇄ JSON and validates incoming data.
4. **View** (`views.py`) – handles the request (list, create, retrieve, update, delete).
5. **URL** (`urls.py`) – connects a web address to the view.

Plus two habits: register the model in **`admin.py`** (instant UI to see your data) and **test the endpoint** (curl / browser / Postman) before touching the frontend.

## 3. Folder map of the backend

```
backend/
├── manage.py                 ← command runner (runserver, makemigrations, migrate, shell…)
├── config/                   ← project-wide settings and the root URL file
│   ├── settings.py           ← already configured (DRF, CORS, media files)
│   └── urls.py               ← already wires /api/campaigns/, /api/calls/, ...
├── campaigns/                ← Campaign, CampaignScript, Contact, CallSchedule
├── calls/                    ← Call  (each individual phone call)
├── ai_settings/              ← AISetting (per-campaign override) + the YAML model registry (config/ai_models.yaml)
├── analytics/                ← NO models: only views that calculate numbers
├── conversations/            ← Conversation, Turn, StageMetric (stored dialogs + per-model metrics)
├── benchmarks/               ← NO models: model / pipeline leaderboards
└── voice_engine/             ← plain Python (not an app): STT→LLM→TTS pipeline, timers, concurrent runner
```

Every app has `models.py`, `admin.py`, `views.py`, `urls.py` already. You will **add** `serializers.py` yourself in each app (create the file).

## 4. Setup check (do this first)

```powershell
cd backend
.\venv\Scripts\Activate.ps1
python manage.py check          # should say: no issues
python manage.py runserver
```
Open http://127.0.0.1:8000/api/health/ . If you see JSON, you're ready.

Create an admin login so you can view data in the browser:
```powershell
python manage.py createsuperuser
```
Admin lives at http://127.0.0.1:8000/admin/

## 5. Order of work (follow it — each module depends on the earlier ones)

| # | Module | File | Depends on |
|---|---|---|---|
| 1 | Database design (read, no code) | `01-database-design.md` | – |
| 2 | **Campaign** | `02-module-campaign.md` | – |
| 3 | **CampaignScript** | `03-module-script.md` | Campaign |
| 4 | **Contact** | `04-module-contacts.md` | Campaign |
| 5 | **CallSchedule** | `05-module-call-schedule.md` | Campaign, Contact |
| 6 | **Call** | `06-module-call.md` | Campaign, Contact |
| 7 | **AISetting** | `07-module-ai-settings.md` | Campaign |
| 8 | **Analytics** (no model) | `08-module-analytics.md` | Call |
| 9 | API cheat-sheet | `09-api-reference.md` | – |
| 10 | Practice & testing routine | `10-practice-and-testing.md` | – |
| 11 | **Model registry (YAML)**: switch STT / LLM / TTS models live, prices | `11-module-model-registry-yaml.md` | AISetting |
| 12 | **Conversation, Turn, StageMetric** (stored dialogs + measurements) | `12-module-conversations.md` | Campaign, Call, Registry |
| 13 | **Voice pipeline + Benchmarks** (first-token, cost per conversation) | `13-module-pipeline-and-benchmarks.md` | Conversations |
| 14 | **Concurrent calls** (dispatcher, limits, recovery) | `14-module-concurrency.md` | Call, Conversations |

Modules 11–14 are the **cascading-model extension**: benchmark the three models (STT → LLM → TTS), store every conversation, and run many calls at once. Do 02–08 first; the extension builds on them.

## 6. How to use each module doc

Each module doc has the same sections so the pattern sticks:

1. **Purpose** – why the table exists.
2. **Fields** – a table of every column, its Django field type, and why.
3. **Your task** – what to write, in order (model → migrate → admin → serializer → view → url).
4. **Hints** – the Django concepts you need, explained.
5. **Reference solution** *(collapsed)* – **try first**, then compare.
6. **Test it** – exact requests to run.
7. **Exercises** – small extensions to cement the skill.

**Rule:** don't copy the reference. Type it from the field table, get stuck, check the hint, and only then peek.

## 7. Glossary (entry level)

- **Model** – Python class describing a table. One instance = one row.
- **Field** – a column (`CharField`, `IntegerField`, `ForeignKey`…).
- **ForeignKey** – "belongs to": a Call belongs to one Campaign.
- **OneToOneField** – "exactly one": a Campaign has at most one Script.
- **Migration** – a file recording a database change.
- **Serializer** – translator between Python objects and JSON, also the validator.
- **ViewSet** – DRF class giving you list/create/retrieve/update/delete in one class.
- **Router** – auto-generates the URLs for a ViewSet.
- **QuerySet** – a lazy database query: `Campaign.objects.filter(status="draft")`.
- **Aggregate** – a database calculation: `Count`, `Sum`, `Avg`.
