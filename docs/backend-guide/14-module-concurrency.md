# 14 · Module: Concurrent calls

**Apps:** `calls` (dispatcher), `voice_engine/` (runner), small edits to `Call` and `Campaign`

## 1. Purpose

A campaign has hundreds of contacts. You don't call them one by one, but you can't call all of them at once either. This module makes the backend:

1. **Run many calls at the same time** (each one a live STT → LLM → TTS conversation).
2. **Never exceed a limit** (platform-wide, per campaign).
3. **Never call the same contact twice**, even with several workers.
4. **Recover** when a worker crashes mid-call.

Without a dialer you can test all of this with the fake providers: each fake call "talks" for a second or two, so 50 of them genuinely overlap.

## 2. Where the limits come from

| Layer | Limit | How we respect it |
|---|---|---|
| Dialer account (Twilio, Dialmio) | max simultaneous calls, new calls per second | `MAX_CONCURRENT_CALLS` setting |
| AI providers | requests/min, simultaneous streams, tokens/min | per-provider semaphore + retry (Exercise 2) |
| Your server | CPU, memory, sockets | runner's `asyncio.Semaphore` |
| Your budget | every live call spends money | per-campaign `max_concurrent_calls` |

A voice call is mostly **waiting** (for the network and the AI), so one asynchronous (`asyncio`) process can juggle many calls — far more than one thread per call could.

## 3. Architecture

```
 Call table (status = pending)
        │   1. dispatch(): atomically CLAIM up to N pending calls  ──▶ status = in_progress
        ▼
 ┌────────────────────────┐        2. one asyncio task per claimed call
 │  Dispatcher loop       │───────────────────────────────┐
 │  (run_dialer command)  │                               ▼
 │  every ~1 s:           │              ┌──────────────────────────────┐
 │   - reap stale calls   │              │ CallRunner  (Semaphore = max) │
 │   - dispatch()         │              │  call 1: STT→LLM→TTS→…        │
 └────────────────────────┘              │  call 2: STT→LLM→TTS→…        │
                                         │  heartbeat every 10 s ───────▶ Call.last_heartbeat_at
                                         └──────────────────────────────┘
 Reaper: in_progress + heartbeat older than 60 s  ──▶ failed (timeout)
```

## 4. The problems concurrency creates (and the fix for each)

| Problem | Example | Fix used here |
|---|---|---|
| **Double claim** | Two workers read "contact 7 is pending" and both dial | `select_for_update(skip_locked=True)` inside `transaction.atomic()`: rows locked by one worker are skipped by the others |
| **Limit overrun** | Two dispatchers each see 4 free slots and claim 4 → 8 calls | Dispatcher locks the active campaign rows (`select_for_update`) so dispatchers run one at a time |
| **Lost update** | Two turns both do `total_cost = total_cost + x` in Python | `F("total_cost") + x` (done in doc 12) |
| **Crashed worker** | Process killed; call stuck `in_progress` forever | Heartbeat + reaper |
| **Duplicate webhooks** | Twilio sends "call ended" twice | `provider_call_id` is **unique**; handlers must be idempotent (safe to run twice) |
| **Blocking the event loop** | A slow DB call freezes every live call | Async ORM (`aupdate`) or `sync_to_async` |
| **Cost surprise** | A bug dials 5,000 contacts at once | Hard ceiling `MAX_CONCURRENT_CALLS` |

> ⚠️ **SQLite cannot lock rows.** `select_for_update` is silently ignored there. The logic and tests below still run on SQLite, but the *protection against double claims is only real on **PostgreSQL***. Switch to PostgreSQL before you connect a real dialer.

## 5. Concepts you need

- **`asyncio.Semaphore(n)`**: at most `n` tasks inside `async with sem:` at once; the rest wait their turn.
- **`asyncio.create_task`** / **`asyncio.gather`**: start coroutines concurrently / wait for all.
- **Keep a reference to every task** you create (a set), otherwise Python may garbage-collect it mid-run.
- **Cancellation**: `task.cancel()` raises `CancelledError` at the next `await` — used to stop the heartbeat.
- **Transaction + row lock**: `select_for_update()` only works inside `transaction.atomic()`.
- **Idempotency**: running an operation twice has the same effect as once.
- **Heartbeat**: a worker periodically writes "I'm alive"; anything silent too long is presumed dead.
- **Race condition**: a bug that only appears when two things happen at the same moment — you can't see it by testing one request at a time.

## 6. Your task

### Part A – small model changes (then `makemigrations` + `migrate`)

Edit existing files; the code block shows what to add / replace:

1. `Campaign.max_concurrent_calls` (default 5) + expose it in `CampaignSerializer`.
2. `Call.Status.IN_PROGRESS`.
3. `Call.provider_call_id` (unique, nullable) and `Call.last_heartbeat_at`.
4. `Call.cost` → more decimal places. A call costing `0.000270` would be stored as `0.00` with 2 decimals, hiding exactly what you are benchmarking.
5. Add `MAX_CONCURRENT_CALLS = 20` to `settings.py` (already present in the starter project).

<details>
<summary>Model edits</summary>

```python
# INSERT-AFTER: campaigns/models.py | end_date = models.DateField(null=True, blank=True)
    max_concurrent_calls = models.PositiveIntegerField(default=5)  # simultaneous calls allowed for this campaign
```

```python
# REPLACE-LINE: campaigns/serializers.py | fields = ["id", "name", "status", "dialer", "start_date", "end_date", "days", "created_at"]
        fields = [
            "id", "name", "status", "dialer", "start_date", "end_date",
            "max_concurrent_calls", "days", "created_at",
        ]
```

```python
# INSERT-AFTER: calls/models.py | PENDING = "pending", "Pending"
        IN_PROGRESS = "in_progress", "In progress"
```

```python
# INSERT-AFTER: calls/models.py | started_at = models.DateTimeField(null=True, blank=True)
    provider_call_id = models.CharField(max_length=100, null=True, blank=True, unique=True)  # Twilio CallSid etc.
    last_heartbeat_at = models.DateTimeField(null=True, blank=True)
```

```python
# REPLACE-LINE: calls/models.py | cost = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    cost = models.DecimalField(max_digits=12, decimal_places=6, default=0)
```
</details>

### Part B – the dispatcher (`calls/dispatcher.py`)

- `active_count(campaign=None)` – number of `in_progress` calls.
- `dispatch(max_total=None)` – inside one transaction: lock active campaigns (ordered by id → no deadlocks), compute free slots (global and per campaign), claim pending calls with `skip_locked`, mark them `in_progress`, flip the campaign `scheduled → running`, return the claimed ids.
- `reap_stale_calls(max_age_seconds=60)` – mark silent `in_progress` calls as failed/timeout.

### Part C – the runner (`voice_engine/runner.py`)

`CallRunner(max_concurrent, turns, providers)` with `run_call(call_id)` and `run_many(ids)`. It holds a semaphore, tracks `running` and `peak`, starts a heartbeat task, runs the conversation with `run_turn` (doc 13), then copies the conversation's numbers into the `Call` row (duration, cost, tokens, latency).

### Part D – the loop command (`run_dialer`)

`python manage.py run_dialer` – poll → reap → dispatch → start tasks. `--once` stops when nothing is left; `--limit N` overrides the ceiling.

## 7. Reference solution

<details>
<summary>calls/dispatcher.py</summary>

```python
# FILE: calls/dispatcher.py
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.utils import timezone

from campaigns.models import Campaign

from .models import Call

ACTIVE_CAMPAIGN_STATUSES = [Campaign.Status.SCHEDULED, Campaign.Status.RUNNING]


def active_count(campaign=None):
    qs = Call.objects.filter(status=Call.Status.IN_PROGRESS)
    if campaign is not None:
        qs = qs.filter(campaign=campaign)
    return qs.count()


@transaction.atomic
def dispatch(max_total=None):
    """Claim pending calls without exceeding the global or per-campaign limit.

    Returns the ids of the calls this invocation claimed (now `in_progress`).
    Safe to run from several workers on PostgreSQL (row locks); see doc 14, section 4.
    """
    max_total = settings.MAX_CONCURRENT_CALLS if max_total is None else max_total

    # Lock the campaign rows so two dispatchers can't both think "there is room".
    # Ordering by id means every dispatcher locks in the same order -> no deadlock.
    campaigns = list(
        Campaign.objects.select_for_update().filter(status__in=ACTIVE_CAMPAIGN_STATUSES).order_by("id")
    )

    global_free = max_total - active_count()
    now = timezone.now()
    claimed = []

    for campaign in campaigns:
        if global_free <= 0:
            break
        # Calling hours: only dial between the campaign's start_time and end_time,
        # and only on switched-on schedule days (doc 02 "Calling hours", doc 05).
        if not campaign.in_calling_hours(now) or not campaign.schedule.filter(date=timezone.localdate(), is_enabled=True).exists():
            continue
        room = min(global_free, campaign.max_concurrent_calls - active_count(campaign))
        if room <= 0:
            continue

        ids = list(
            Call.objects.select_for_update(skip_locked=True)
            .filter(campaign=campaign, status=Call.Status.PENDING)
            .order_by("id")
            .values_list("id", flat=True)[:room]
        )
        if not ids:
            continue

        Call.objects.filter(id__in=ids).update(
            status=Call.Status.IN_PROGRESS, started_at=now, last_heartbeat_at=now
        )
        if campaign.status == Campaign.Status.SCHEDULED:
            Campaign.objects.filter(pk=campaign.pk).update(status=Campaign.Status.RUNNING)
        claimed.extend(ids)
        global_free -= len(ids)

    return claimed


def reap_stale_calls(max_age_seconds=60):
    """Calls whose worker stopped sending heartbeats are presumed dead: mark them failed."""
    cutoff = timezone.now() - timedelta(seconds=max_age_seconds)
    return Call.objects.filter(
        status=Call.Status.IN_PROGRESS, last_heartbeat_at__lt=cutoff
    ).update(status=Call.Status.FAILED, error_type=Call.ErrorType.TIMEOUT)
```
</details>

<details>
<summary>voice_engine/runner.py</summary>

```python
# FILE: voice_engine/runner.py
import asyncio
import random
from decimal import Decimal

from asgiref.sync import sync_to_async
from django.db.models import Avg, Sum
from django.utils import timezone

from calls.models import Call
from conversations.models import Conversation, StageMetric, Turn
from conversations.services import end_conversation

from .factory import build_pipeline
from .pipeline import run_turn
from .providers import AudioInput


class CallRunner:
    """Runs many calls concurrently inside ONE asyncio event loop."""

    def __init__(self, max_concurrent, turns=3, heartbeat_seconds=10, providers=None):
        self._slots = asyncio.Semaphore(max_concurrent)
        self.turns = turns
        self.heartbeat_seconds = heartbeat_seconds
        self.providers = providers  # None = read the models from ai_models.yaml at the start of EVERY call
        self.running = 0  # calls inside the semaphore right now
        self.peak = 0     # highest `running` ever seen (proves the limit held)

    async def run_many(self, call_ids):
        await asyncio.gather(*(self.run_call(cid) for cid in call_ids))

    async def run_call(self, call_id):
        async with self._slots:
            self.running += 1
            self.peak = max(self.peak, self.running)
            heartbeat = asyncio.create_task(self._heartbeat(call_id))
            try:
                await self._converse(call_id)
            except Exception:
                # TODO: classify real errors (STT / LLM / TTS / network) instead of one bucket
                await Call.objects.filter(pk=call_id).aupdate(
                    status=Call.Status.FAILED, error_type=Call.ErrorType.NETWORK
                )
            finally:
                heartbeat.cancel()
                self.running -= 1

    async def _heartbeat(self, call_id):
        while True:
            await asyncio.sleep(self.heartbeat_seconds)
            await Call.objects.filter(pk=call_id, status=Call.Status.IN_PROGRESS).aupdate(
                last_heartbeat_at=timezone.now()
            )

    async def _converse(self, call_id):
        call = await Call.objects.select_related("campaign", "contact").aget(pk=call_id)
        # Models are chosen here, per call: edit ai_models.yaml and the NEXT call uses the new model.
        stt, llm, tts = self.providers or await sync_to_async(build_pipeline)(call.campaign)
        conversation = await Conversation.objects.acreate(
            campaign=call.campaign,
            call=call,
            source=Conversation.Source.DIALER,
            stt_model=f"{stt.provider}/{stt.model_name}",
            llm_model=f"{llm.provider}/{llm.model_name}",
            tts_model=f"{tts.provider}/{tts.model_name}",
        )

        history, spoken_seconds = [], 0.0
        for _ in range(self.turns):
            audio = AudioInput(seconds=random.uniform(1.5, 5), transcript_hint="yes tell me more")
            await run_turn(conversation, stt, llm, tts, audio, history)
            spoken_seconds += audio.seconds
        await sync_to_async(end_conversation)(conversation)

        # Copy the conversation's numbers into the Call row the analytics screens read.
        tokens = await StageMetric.objects.filter(
            turn__conversation=conversation, stage="llm"
        ).aaggregate(tin=Sum("input_units"), tout=Sum("output_units"))
        latency = await Turn.objects.filter(conversation=conversation).aaggregate(avg=Avg("e2e_latency_ms"))
        await conversation.arefresh_from_db()

        await Call.objects.filter(pk=call_id).aupdate(
            status=Call.Status.COMPLETED,
            duration_seconds=round(spoken_seconds),
            cost=conversation.total_cost,
            tokens_used=int((tokens["tin"] or Decimal(0)) + (tokens["tout"] or Decimal(0))),
            avg_latency_ms=round(latency["avg"] or 0),
            is_lead=random.random() < 0.3,  # TODO: decide with an LLM classification at the end of the call
            transcript="\n".join(f'{m["role"]}: {m["content"]}' for m in history),
        )
```
</details>

<details>
<summary>run_dialer command</summary>

```python
# FILE: calls/management/__init__.py
```

```python
# FILE: calls/management/commands/__init__.py
```

```python
# FILE: calls/management/commands/run_dialer.py
import asyncio

from asgiref.sync import sync_to_async
from django.conf import settings
from django.core.management.base import BaseCommand

from calls.dispatcher import dispatch, reap_stale_calls
from voice_engine.runner import CallRunner


class Command(BaseCommand):
    help = "Dispatch pending calls and run them concurrently (fake providers until real ones are plugged in)."

    def add_arguments(self, parser):
        parser.add_argument("--poll", type=float, default=1.0, help="seconds between dispatch rounds")
        parser.add_argument("--limit", type=int, default=None, help="override MAX_CONCURRENT_CALLS")
        parser.add_argument("--turns", type=int, default=2, help="exchanges per fake call")
        parser.add_argument("--once", action="store_true", help="stop when nothing is left to do")

    def handle(self, *args, **options):
        asyncio.run(self.main(options["poll"], options["limit"], options["turns"], options["once"]))

    async def main(self, poll, limit, turns, once):
        limit = limit or settings.MAX_CONCURRENT_CALLS
        runner = CallRunner(max_concurrent=limit, turns=turns)
        tasks = set()  # keep references so running tasks aren't garbage-collected
        while True:
            await sync_to_async(reap_stale_calls)()
            ids = await sync_to_async(dispatch)(limit)
            for call_id in ids:
                task = asyncio.create_task(runner.run_call(call_id))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
            if once and not ids and not tasks:
                break
            await asyncio.sleep(poll)
        self.stdout.write(self.style.SUCCESS(f"Done. Peak simultaneous calls: {runner.peak} (limit {limit})."))
```
</details>

<details>
<summary>calls/tests.py</summary>

```python
# FILE: calls/tests.py
from datetime import timedelta

from asgiref.sync import sync_to_async
from django.test import TestCase, TransactionTestCase
from django.utils import timezone

from campaigns.models import Campaign, Contact
from voice_engine.providers import FakeLLM, FakeSTT, FakeTTS
from voice_engine.runner import CallRunner

from .dispatcher import dispatch, reap_stale_calls
from .models import Call


def make_campaign(name, n_calls, limit=5):
    campaign = Campaign.objects.create(
        name=name, status=Campaign.Status.SCHEDULED, max_concurrent_calls=limit
    )
    contacts = Contact.objects.bulk_create(
        [Contact(campaign=campaign, phone=f"+9190000{i:05d}") for i in range(n_calls)]
    )
    Call.objects.bulk_create([Call(campaign=campaign, contact=c) for c in contacts])
    return campaign


class DispatchTests(TestCase):
    def test_respects_campaign_limit(self):
        campaign = make_campaign("A", 10, limit=3)
        self.assertEqual(len(dispatch(max_total=100)), 3)
        self.assertEqual(len(dispatch(max_total=100)), 0)  # the 3 slots are still busy
        self.assertEqual(Call.objects.filter(campaign=campaign, status="in_progress").count(), 3)

    def test_respects_global_limit(self):
        a, b = make_campaign("A", 10, limit=5), make_campaign("B", 10, limit=5)
        claimed = dispatch(max_total=7)
        self.assertEqual(len(claimed), 7)
        self.assertEqual(Call.objects.filter(campaign=a, status="in_progress").count(), 5)
        self.assertEqual(Call.objects.filter(campaign=b, status="in_progress").count(), 2)

    def test_never_claims_the_same_call_twice(self):
        make_campaign("A", 6, limit=10)
        first, second = dispatch(max_total=4), dispatch(max_total=100)
        self.assertFalse(set(first) & set(second))
        self.assertEqual(len(first) + len(second), 6)

    def test_campaign_becomes_running(self):
        campaign = make_campaign("A", 2)
        dispatch(max_total=10)
        campaign.refresh_from_db()
        self.assertEqual(campaign.status, Campaign.Status.RUNNING)

    def test_reaper_fails_silent_calls_only(self):
        campaign = make_campaign("A", 2, limit=10)
        dispatch(max_total=10)
        stale, fresh = Call.objects.filter(campaign=campaign).order_by("id")
        Call.objects.filter(pk=stale.pk).update(last_heartbeat_at=timezone.now() - timedelta(minutes=5))
        self.assertEqual(reap_stale_calls(max_age_seconds=60), 1)
        stale.refresh_from_db()
        fresh.refresh_from_db()
        self.assertEqual((stale.status, stale.error_type), ("failed", "timeout"))
        self.assertEqual(fresh.status, "in_progress")


class RunnerTests(TransactionTestCase):
    async def test_runner_never_exceeds_its_limit(self):
        campaign = await sync_to_async(make_campaign)("C", 12, limit=100)
        ids = await sync_to_async(dispatch)(max_total=100)
        self.assertEqual(len(ids), 12)

        fast = (FakeSTT(first_ms=5, step_ms=1), FakeLLM(ttft_ms=5, token_ms=1), FakeTTS(first_ms=5, chunk_ms=1))
        runner = CallRunner(max_concurrent=4, turns=1, providers=fast)
        await runner.run_many(ids)

        self.assertEqual(runner.peak, 4)  # 12 calls, but never more than 4 at once
        done = await Call.objects.filter(campaign=campaign, status=Call.Status.COMPLETED).acount()
        self.assertEqual(done, 12)
```
</details>

## 8. Test it

```powershell
python manage.py makemigrations; python manage.py migrate
python manage.py test calls
```
Then a visible demo (no dialer, no API keys).```powershell
python manage.py shell
```
```python
>>> from calls.tests import make_campaign
>>> c = make_campaign("Load test", 40, limit=10)       # 40 pending calls, 10 at a time
>>> exit()
python manage.py run_dialer --once --limit 10 --turns 2
# -> "Done. Peak simultaneous calls: 10 (limit 10)."
```
**Live model switch:** while it is running, open `config/ai_models.yaml`, change `llm: fake/llm-fast` to `fake/llm-big` and save. Calls that start after the save record `fake/llm-big` (check `GET /api/conversations/` → `llm_model`); calls already in progress finish on the model they started with.

While it runs, open `/admin/` → Calls and refresh: you'll see ≤ 10 rows `in_progress`, the rest `pending`, finished ones `completed`. Afterwards `GET /api/analytics/campaigns/<id>/` and `/api/benchmarks/pipelines/` include the new calls.

## 9. Scaling beyond one process

| Need | Approach |
|---|---|
| More calls than one process handles | Several `run_dialer` processes. **Needs PostgreSQL** (row locks) and a shared limit — the dispatcher's campaign locks already serialise them |
| A limit shared by many servers | Redis counter (`INCR`/`DECR`) or a PostgreSQL advisory lock instead of counting rows |
| Live browser / phone audio streams | WebSockets (Django Channels or a small async service); each call = one connection pinned to one worker |
| Scheduled dispatch & retries | Celery beat / a task queue, instead of the polling loop |
| Provider outages | Retry with backoff; circuit breaker; fall back to a second STT/LLM/TTS |

**Benchmark honesty:** latency rises when many calls share a worker and the providers' rate limits. A model that looks fast with 1 call may be slow with 50. Record the load: add `active_calls_at_start` to `Conversation` (Exercise 3) and compare leaderboards *per load level*.

> What is verified: the dispatcher logic and the runner's limit on SQLite with fake providers (tests above). What is **not**: row-lock behaviour (needs PostgreSQL), real provider rate limits, and large scale (hundreds of calls).

## 10. Exercises
1. `dispatch` fills campaigns in id order, so campaign 1 can starve campaign 2. Make it fair (round-robin: one call per campaign per pass).
2. Add a **per-provider semaphore** (e.g. at most 10 simultaneous OpenAI requests) and retry once on failure with exponential backoff (`await asyncio.sleep(0.5 * 2**attempt)`).
3. Add `Conversation.active_calls_at_start` and fill it in `CallRunner` (use `self.running`); extend `model_leaderboard` with `?min_active=` / `?max_active=` filters.
4. Respect the **`CallSchedule`**: only dispatch calls for contacts of enabled days, and not more than `contacts_to_dial` per day.
5. Add `GET /api/calls/live/` returning `{"active": 7, "limit": 20, "per_campaign": [...]}` for a live dashboard.
6. Implement an idempotent Twilio-style webhook `POST /api/calls/webhook/` that looks up `provider_call_id` and ignores repeats.

➡️ Back to: [`00-start-here.md`](00-start-here.md)
