# 01 · Database Design

Read this once before writing any code. It is the blueprint every module follows.

## Tables at a glance

| Table (Model) | App | One row means… |
|---|---|---|
| `Campaign` | campaigns | one calling campaign (e.g. "Insurance Lead Generation") |
| `CampaignScript` | campaigns | the conversation script uploaded for a campaign |
| `Contact` | campaigns | one person to be called in a campaign |
| `CallSchedule` | campaigns | one day's plan: "on this date, dial N contacts" |
| `Call` | calls | one actual phone call made to one contact |
| `AISetting` | ai_settings | optional per-campaign override of the STT / LLM / TTS models (the defaults live in `config/ai_models.yaml`) |
| `Conversation` | conversations | one whole dialog (browser test or phone call) |
| `Turn` | conversations | one exchange: caller speaks, bot answers |
| `StageMetric` | conversations | one measured model call (stage, first-token ms, units, cost) |

## Relationship diagram

```
                     ┌───────────────┐
                     │   Campaign    │
                     └───────┬───────┘
     1─1 ┌──────────────┬────┴─────┬───────────────┬─────────────────┐ 1─1 (override)
         ▼              ▼ 1─many   ▼ 1─many        ▼ 1─many          ▼
 ┌────────────────┐ ┌─────────┐ ┌──────────────┐ ┌────────┐   ┌────────────┐
 │CampaignScript  │ │ Contact │ │ CallSchedule │ │  Call  │   │ AISetting  │
 └────────────────┘ └────┬────┘ └──────────────┘ └───┬────┘   └────────────┘
                         │   1─many                  │
                         └───────────────────────────┘
                          (a Contact can have many Calls; each Call → one Contact)
```

Reading the arrows:
- A **Campaign** has **one** script, **many** contacts, **many** schedule rows, **many** calls.
- A **Contact** belongs to one campaign and can receive several **Calls** (retries).
- A **Call** belongs to one campaign *and* one contact.
- **AISetting** is an optional per-campaign override (blank field = use the default from `config/ai_models.yaml`).

## Cascading-model extension (docs 11–14)

```
Campaign ─0..1─ Conversation ─1..n─ Turn ─3─ StageMetric   (STT row, LLM row, TTS row)
Call     ─0..1─ Conversation          (prices come from config/ai_models.yaml, not a table)
```
- `Conversation.campaign` and `.call` are **optional**: "Live in browser" test sessions have neither.
- Cost is **calculated once** (units × the model's price in `config/ai_models.yaml`) and stored on `StageMetric.cost`; `Conversation.total_cost` is the running sum.
- Which model runs each stage — and what it costs — lives in **`backend/config/ai_models.yaml`**, not in the database: edit one line, save, and the next call uses the new model (doc 11). `AISetting` is only an optional per-campaign override.
- Benchmarks (first-token p50/p95, cost per 1K tokens, cost per conversation) are `GROUP BY` queries over `StageMetric` — no extra tables.
- `Call` gains `in_progress` status, `provider_call_id` (unique) and `last_heartbeat_at`; `Campaign` gains `max_concurrent_calls` (doc 14).

## Mapping wireframe numbers → database

Almost nothing on the analytics screens is stored. It is **calculated from `Call` rows**:

| Wireframe number | How to get it |
|---|---|
| No of Calls / Total no of Calls | `Count` of Call rows (or Contact rows planned) |
| Completed / Hung Up / Pending | `Count` of Calls grouped by `status` |
| Picked Up / Hung Up (`620/180`) | Count where status = completed vs hung_up |
| Avg Duration | `Avg('duration_seconds')` |
| Cost / Calls | `Avg('cost')` |
| Lead / Not Lead (`186 / 434`) | Count where `is_lead` = True / False |
| Conversion % | leads ÷ answered calls × 100 |
| Failed Calls | Count where status = failed |
| Avg tokens per call | `Avg('tokens_used')` |
| Avg response latency | `Avg('avg_latency_ms')` |
| Latency / Token trend charts | Group by hour/day (`TruncDate`) then Avg/Sum |
| Call Error Distribution | Group failed calls by `error_type`, Count |

**Design rule:** *store facts, calculate summaries.* Never store "total calls" on the campaign – it would go out of date. (Keep `total_contacts` only if you can keep it correct; calculating is safer.)

## Naming conventions (follow them everywhere)

- Models: singular, `PascalCase` → `Campaign`, `CallSchedule`.
- Fields: `snake_case` → `start_date`, `is_lead`.
- Booleans start with `is_`/`has_` → `is_enabled`.
- Every model gets `created_at = DateTimeField(auto_now_add=True)`.
- Choices use `TextChoices` (shown in each module).
- Always add `__str__` so admin shows something readable.
- Use `related_name` on every ForeignKey so you can write `campaign.contacts.all()`.

## Build order and why

`Campaign` first because everything points at it (you can't have a Contact without a Campaign). `Call` after `Contact` because it points at both. `Analytics` last because it only *reads* data.

➡️ Next: [`02-module-campaign.md`](02-module-campaign.md)
