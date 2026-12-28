# 13 · Module: Voice pipeline (measuring) + Benchmarks (comparing)

**Where:** `voice_engine/` (plain Python package, no models) and the `benchmarks` app (read-only, like `analytics`)

## 1. Purpose

Two jobs:
1. **Measure** – run one exchange through STT → LLM → TTS, time every stage, and save the numbers with `record_turn` (doc 12).
2. **Compare** – endpoints that rank models and whole pipelines on first-token speed and cost.

You can build and test **everything here without any API keys**, using *fake providers* that sleep for a realistic amount of time. When you are ready, you write real adapters (Sarvam, OpenAI…) that follow the same small interface — nothing else changes.

## 2. Folder map

```
backend/voice_engine/
├── timing.py        StageTimer: stopwatch with "first token" marker
├── providers.py     the interface + fake STT / LLM / TTS for offline testing
├── factory.py       reads ai_models.yaml (doc 11) and builds the right adapter for each stage
├── pipeline.py      run_turn(): STT → LLM → TTS, returns the saved Turn
backend/benchmarks/
├── services.py      percentile(), model_leaderboard(), pipeline_leaderboard()
├── views.py / urls.py
backend/conversations/management/commands/run_pipeline_demo.py
```

## 3. How we measure

```
t0 ──────────────────────────────────────────────────────────────▶ time
     [ STT ......]  [ LLM .........................]  [ TTS ..........]
      │first partial │first token                    │first audio byte
      └ stt.first_ms └ llm.first_ms                    └ tts.first_ms

e2e_latency_ms = time from t0 (user stopped speaking) to the first TTS audio byte
```
- Use **`time.perf_counter()`** (a monotonic stopwatch). Never `time.time()` or `datetime.now()` — the system clock can jump.
- Start the stopwatch right **before** sending the request; call `mark_first()` when the first piece of output arrives; stop when the stream ends.
- **Streaming matters.** Measure on the streaming API of each provider, otherwise first-token = total time.
- Run each model many times: one sample is noise. Compare **p50** (typical) and **p95** (the bad 1-in-20 case) — callers hang up on the p95.
- Voice-call experience is dominated by **e2e latency**. As a rough, commonly used guide, replies feeling "instant" need well under ~1 second; treat that as a target to tune against, not a spec.

> This first version runs the three stages **one after another** (simple, clean per-stage numbers). Production voice bots *overlap* them (start TTS on the first sentence while the LLM is still writing). That is Exercise 3.

## 4. Concepts you need

- **`async` / `await`**: lets one process wait for many network calls at once. A function defined with `async def` is a *coroutine*; you `await` it.
- **Async generators** (`async for x in provider.stream(...)`): data arrives piece by piece — this is how "first token" can be observed.
- **`asyncio.run(main())`**: start the event loop from normal code.
- **`sync_to_async`** (from `asgiref.sync`): run a normal blocking Django function (like `record_turn`) from async code without freezing the loop.
- **Async ORM**: `await Model.objects.acreate(...)`, `aget`, `aupdate` (Django ≥ 4.2).
- **Context manager** (`with StageTimer() as t:`) — set-up and tear-down around a block.
- **Dataclass**: a tidy class for plain data.
- **Percentiles**: p50 = median, p95 = value 95% of samples are below. SQLite/Django can't compute them natively, so collect the numbers and compute in Python (nearest-rank method).

## 5. Your task, part A — voice_engine

1. `timing.py` – `StageTimer` with `mark_first()`, `first_ms`, `total_ms`.
2. `providers.py` – dataclasses `AudioInput`, `LLMChunk`, `TTSChunk`; fake `FakeSTT`, `FakeLLM`, `FakeTTS` with configurable delays and `provider` / `model_name` attributes.
3. `pipeline.py` – `async def run_turn(...)`.
4. `factory.py` – `build_adapter(spec)` and `build_pipeline(campaign=None)`: **this is what makes model switching dynamic** — it asks the YAML registry (doc 11) which model is active *right now* and builds the adapter, passing the YAML `params:` to it.
5. `run_pipeline_demo` command – creates N conversations using *different* simulated models from the YAML so the leaderboards have something to rank.

## 6. Reference solution — voice_engine

<details>
<summary>voice_engine/timing.py</summary>

```python
# FILE: voice_engine/timing.py
import time


class StageTimer:
    """Stopwatch for one model call.

        with StageTimer() as t:
            async for piece in provider.stream(...):
                t.mark_first()            # only the first call is recorded
        print(t.first_ms, t.total_ms)
    """

    def __enter__(self):
        self._start = time.perf_counter()
        self.first_ms = None
        self.total_ms = 0
        return self

    def mark_first(self):
        if self.first_ms is None:
            self.first_ms = round((time.perf_counter() - self._start) * 1000)

    def __exit__(self, exc_type, exc, tb):
        self.total_ms = round((time.perf_counter() - self._start) * 1000)
        return False  # never swallow exceptions
```
</details>

<details>
<summary>voice_engine/providers.py</summary>

```python
# FILE: voice_engine/providers.py
"""The interface every STT / LLM / TTS adapter must follow, plus fakes for offline testing.

A REAL adapter (Sarvam, OpenAI, ...) is a class with the same attributes and the same
async-generator method. Read the provider's streaming API docs to write it.
"""
import asyncio
import random
from dataclasses import dataclass


@dataclass
class AudioInput:
    seconds: float            # length of the caller's speech
    data: bytes = b""         # raw audio (real adapters use this)
    transcript_hint: str = ""  # only the fake STT reads this


@dataclass
class LLMChunk:
    text: str = ""
    input_tokens: int | None = None   # usually only present on the LAST chunk
    output_tokens: int | None = None


@dataclass
class TTSChunk:
    data: bytes
    seconds: float            # duration of audio in this chunk


async def _sleep_ms(ms):
    await asyncio.sleep(ms * random.uniform(0.85, 1.15) / 1000)  # +-15% jitter


class FakeSTT:
    provider = "fake"

    def __init__(self, model_name="fake-stt", first_ms=180, step_ms=40):
        self.model_name, self.first_ms, self.step_ms = model_name, first_ms, step_ms

    async def transcribe(self, audio):
        """Yield growing partial transcripts; the last one is the final text."""
        words = (audio.transcript_hint or "hello there").split()
        await _sleep_ms(self.first_ms)
        for i in range(1, len(words) + 1):
            yield " ".join(words[:i])
            if i < len(words):
                await _sleep_ms(self.step_ms)


class FakeLLM:
    provider = "fake"

    def __init__(self, model_name="fake-llm", ttft_ms=400, token_ms=15, reply=None):
        self.model_name, self.ttft_ms, self.token_ms = model_name, ttft_ms, token_ms
        self.reply = reply or "Thanks for your time. I am calling about a great insurance offer for you."

    async def stream(self, messages):
        words = self.reply.split()
        await _sleep_ms(self.ttft_ms)  # time to first token
        for w in words:
            yield LLMChunk(text=w + " ")
            await _sleep_ms(self.token_ms)
        prompt_words = sum(len(m["content"].split()) for m in messages)
        yield LLMChunk(input_tokens=round(prompt_words * 1.3), output_tokens=round(len(words) * 1.3))


class FakeTTS:
    provider = "fake"

    def __init__(self, model_name="fake-tts", first_ms=220, chunk_ms=30):
        self.model_name, self.first_ms, self.chunk_ms = model_name, first_ms, chunk_ms

    async def stream(self, text):
        chunks = max(1, len(text) // 40)
        seconds_each = (len(text) / 15) / chunks  # ~15 characters spoken per second
        await _sleep_ms(self.first_ms)
        for _ in range(chunks):
            yield TTSChunk(data=b"\x00" * 320, seconds=seconds_each)
            await _sleep_ms(self.chunk_ms)
```
</details>

<details>
<summary>voice_engine/pipeline.py</summary>

```python
# FILE: voice_engine/pipeline.py
import time

from asgiref.sync import sync_to_async

from ai_settings.registry import Stage
from conversations.services import record_turn

from .timing import StageTimer


def estimate_tokens(text):
    """Rough fallback when a provider doesn't report usage: ~1.3 tokens per word."""
    return max(1, round(len(text.split()) * 1.3))


async def run_turn(conversation, stt, llm, tts, audio, history, system_prompt="You are a polite phone agent."):
    """One exchange: caller audio -> text -> reply text -> reply audio. Saves and returns the Turn.

    `history` is the list of earlier {"role","content"} messages; this function appends to it.
    """
    turn_start = time.perf_counter()
    metrics = []

    # ---- 1. speech to text ------------------------------------------------
    user_text = ""
    with StageTimer() as t:
        async for partial in stt.transcribe(audio):
            t.mark_first()
            user_text = partial
    metrics.append(dict(
        stage=Stage.STT, provider=stt.provider, model_name=stt.model_name,
        input_units=audio.seconds, output_units=len(user_text),
        first_token_ms=t.first_ms, total_ms=t.total_ms,
    ))

    # ---- 2. language model --------------------------------------------------
    messages = [{"role": "system", "content": system_prompt}, *history, {"role": "user", "content": user_text}]
    parts, in_tok, out_tok = [], None, None
    with StageTimer() as t:
        async for chunk in llm.stream(messages):
            if chunk.text:
                t.mark_first()
                parts.append(chunk.text)
            if chunk.output_tokens is not None:
                in_tok, out_tok = chunk.input_tokens, chunk.output_tokens
    reply = "".join(parts).strip()
    if out_tok is None:  # provider gave no usage numbers
        in_tok = sum(estimate_tokens(m["content"]) for m in messages)
        out_tok = estimate_tokens(reply)
    metrics.append(dict(
        stage=Stage.LLM, provider=llm.provider, model_name=llm.model_name,
        input_units=in_tok, output_units=out_tok,
        first_token_ms=t.first_ms, total_ms=t.total_ms,
    ))

    # ---- 3. text to speech --------------------------------------------------
    e2e_ms, audio_seconds = None, 0.0
    with StageTimer() as t:
        async for piece in tts.stream(reply):
            if t.first_ms is None:  # first audio byte: the caller starts hearing the reply NOW
                e2e_ms = round((time.perf_counter() - turn_start) * 1000)
            t.mark_first()
            audio_seconds += piece.seconds
    metrics.append(dict(
        stage=Stage.TTS, provider=tts.provider, model_name=tts.model_name,
        input_units=len(reply), output_units=round(audio_seconds, 3),
        first_token_ms=t.first_ms, total_ms=t.total_ms,
    ))

    # ---- 4. save (blocking DB code, so run it in a worker thread) ------------
    turn = await sync_to_async(record_turn)(
        conversation, user_text=user_text, assistant_text=reply, e2e_latency_ms=e2e_ms, metrics=metrics
    )
    history.extend([{"role": "user", "content": user_text}, {"role": "assistant", "content": reply}])
    return turn
```
</details>

<details>
<summary>voice_engine/factory.py — turns the YAML into live adapters (this is where switching happens)</summary>

```python
# FILE: voice_engine/factory.py
from ai_settings.registry import Stage, active_model

from .providers import FakeLLM, FakeSTT, FakeTTS

# The `adapter:` name used in ai_models.yaml  ->  the Python class that talks to that provider.
# When you write a real adapter (section 10), add one line here.
ADAPTERS = {
    "fake_stt": FakeSTT,
    "fake_llm": FakeLLM,
    "fake_tts": FakeTTS,
}


class AdapterNotAvailable(Exception):
    """The YAML lists a model whose adapter has not been written yet."""


def build_adapter(spec):
    """ModelSpec (one entry of ai_models.yaml) -> a ready-to-use adapter object."""
    adapter_class = ADAPTERS.get(spec.adapter)
    if adapter_class is None:
        raise AdapterNotAvailable(
            f"'{spec.id}' needs the adapter '{spec.adapter}', which has not been written yet. "
            "Keep it 'enabled: false' in ai_models.yaml until it exists."
        )
    adapter = adapter_class(model_name=spec.model_name, **spec.params)  # `params:` from the YAML
    adapter.provider = spec.provider
    return adapter


def build_pipeline(campaign=None):
    """(stt, llm, tts) for NOW: the campaign's override if any, else the `active:` lines of the YAML.

    Call this at the START OF EVERY CALL (not once at server start) and a model switch in the YAML
    reaches the very next call, while calls already running keep the model they started with.
    """
    return tuple(build_adapter(active_model(stage, campaign)) for stage in (Stage.STT, Stage.LLM, Stage.TTS))
```
</details>

<details>
<summary>voice_engine/tests.py — proves the switch works</summary>

```python
# FILE: voice_engine/tests.py
import tempfile
from pathlib import Path

from django.test import SimpleTestCase, override_settings

from ai_settings.tests import write

from .factory import AdapterNotAvailable, build_pipeline


def make_yaml(llm_active):
    return f"""
active: {{stt: fake/s, llm: {llm_active}, tts: fake/t}}
models:
  stt:
    - {{id: fake/s, adapter: fake_stt, pricing: {{unit: per_audio_minute, input: 0.006}}, params: {{first_ms: 1}}}}
  llm:
    - {{id: fake/quick, adapter: fake_llm, pricing: {{unit: per_1m_tokens, input: 0.1, output: 0.2}}, params: {{ttft_ms: 250}}}}
    - {{id: fake/heavy, adapter: fake_llm, pricing: {{unit: per_1m_tokens, input: 1, output: 2}}, params: {{ttft_ms: 700}}}}
    - {{id: real/unwritten, adapter: not_written, pricing: {{unit: per_1m_tokens, input: 1, output: 2}}}}
  tts:
    - {{id: fake/t, adapter: fake_tts, pricing: {{unit: per_1k_chars, input: 0.01}}, params: {{first_ms: 1}}}}
"""


class SwitchingTests(SimpleTestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.path = Path(folder.name) / "ai_models.yaml"
        override = override_settings(AI_MODELS_FILE=self.path)
        override.enable()
        self.addCleanup(override.disable)

    def test_editing_the_yaml_changes_the_next_pipeline(self):
        write(self.path, make_yaml("fake/quick"), 1)
        _stt, llm, _tts = build_pipeline()
        self.assertEqual((llm.model_name, llm.ttft_ms, llm.provider), ("quick", 250, "fake"))

        write(self.path, make_yaml("fake/heavy"), 2)  # an admin switches the LLM
        _stt, llm, _tts = build_pipeline()
        self.assertEqual((llm.model_name, llm.ttft_ms), ("heavy", 700))

    def test_a_model_without_an_adapter_gives_a_clear_error(self):
        write(self.path, make_yaml("real/unwritten"), 1)
        with self.assertRaisesMessage(AdapterNotAvailable, "not_written"):
            build_pipeline()
```
</details>

<details>
<summary>conversations/management/commands/run_pipeline_demo.py</summary>

```python
# FILE: conversations/management/__init__.py
```

```python
# FILE: conversations/management/commands/__init__.py
```

```python
# FILE: conversations/management/commands/run_pipeline_demo.py
import asyncio
import random

from asgiref.sync import sync_to_async
from django.core.management.base import BaseCommand

from ai_settings.registry import Stage, get_registry
from conversations.models import Conversation
from conversations.services import end_conversation
from voice_engine.factory import build_adapter
from voice_engine.pipeline import run_turn
from voice_engine.providers import AudioInput

SENTENCES = ["I am interested in a loan", "please call me tomorrow", "what is the premium", "not interested thanks"]


def pick(stage):
    """A random built-in simulator ('fake/...') for this stage, taken from ai_models.yaml."""
    simulators = [spec for spec in get_registry().models(stage) if spec.provider == "fake"]
    return build_adapter(random.choice(simulators))


class Command(BaseCommand):
    help = "Run fake conversations through the cascading pipeline, mixing the simulated models listed in ai_models.yaml."

    def add_arguments(self, parser):
        parser.add_argument("--conversations", type=int, default=8)
        parser.add_argument("--turns", type=int, default=3)

    def handle(self, *args, **options):
        asyncio.run(self.main(options["conversations"], options["turns"]))

    async def main(self, n_conversations, n_turns):
        for _ in range(n_conversations):
            stt, llm, tts = pick(Stage.STT), pick(Stage.LLM), pick(Stage.TTS)
            conversation = await Conversation.objects.acreate(
                source=Conversation.Source.BROWSER,
                stt_model=f"{stt.provider}/{stt.model_name}",
                llm_model=f"{llm.provider}/{llm.model_name}",
                tts_model=f"{tts.provider}/{tts.model_name}",
            )
            history = []
            for _turn in range(n_turns):
                audio = AudioInput(seconds=random.uniform(1.5, 5), transcript_hint=random.choice(SENTENCES))
                await run_turn(conversation, stt, llm, tts, audio, history)
            await sync_to_async(end_conversation)(conversation)
        self.stdout.write(self.style.SUCCESS(f"{n_conversations} conversations x {n_turns} turns saved."))
```
</details>

## 7. Your task, part B — benchmarks

6. `benchmarks/services.py`:
   - `percentile(values, pct)` (nearest-rank).
   - `model_leaderboard(stage, days, campaign_id=None)` → one row per `(provider, model_name)`: samples, conversations, first-token **avg / p50 / p95**, avg total ms, **total cost**, **avg cost per turn**, **cost per conversation**, error rate, and for the LLM stage **cost per 1K tokens**.
   - `pipeline_leaderboard(days, campaign_id=None)` → one row per `(stt_model, llm_model, tts_model)` combination: conversations, **avg cost per conversation**, avg / p50 / p95 **e2e latency**.
7. Views + URLs:
   - `GET /api/benchmarks/models/?stage=llm&days=7&campaign=`
   - `GET /api/benchmarks/pipelines/?days=7&campaign=`

Hints: the `values(...).annotate(...)` GROUP BY pattern from doc 08; get raw numbers with `values_list(..., flat=False)` and group them with `collections.defaultdict(list)` for percentiles; divide only after checking for zero.

## 8. Reference solution — benchmarks

<details>
<summary>benchmarks/services.py</summary>

```python
# FILE: benchmarks/services.py
import math
from collections import defaultdict
from datetime import timedelta

from django.db.models import Avg, Count, Q, Sum
from django.utils import timezone

from conversations.models import Conversation, StageMetric, Turn


def percentile(values, pct):
    """Nearest-rank percentile. percentile([1,2,3,4], 50) -> 2"""
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(pct / 100 * len(ordered)))
    return ordered[rank - 1]


def _since(days):
    return timezone.now() - timedelta(days=days)


def _round(value, digits=1):
    return round(value, digits) if value is not None else None


def model_leaderboard(stage, days=7, campaign_id=None):
    """Compare every model used for one stage (stt / llm / tts)."""
    qs = StageMetric.objects.filter(stage=stage, created_at__gte=_since(days))
    if campaign_id:
        qs = qs.filter(turn__conversation__campaign_id=campaign_id)

    groups = (
        qs.values("provider", "model_name")
        .annotate(
            samples=Count("id"),
            conversations=Count("turn__conversation", distinct=True),
            avg_first=Avg("first_token_ms"),
            avg_total=Avg("total_ms"),
            sum_cost=Sum("cost"),
            sum_in=Sum("input_units"),
            sum_out=Sum("output_units"),
            errors=Count("id", filter=~Q(error="")),
        )
        .order_by("provider", "model_name")
    )

    first_tokens = defaultdict(list)  # raw numbers, for percentiles
    for provider, model, first in qs.exclude(first_token_ms=None).values_list(
        "provider", "model_name", "first_token_ms"
    ):
        first_tokens[(provider, model)].append(first)

    rows = []
    for g in groups:
        samples, convs = g["samples"], g["conversations"]
        total_cost = float(g["sum_cost"] or 0)
        samples_ms = first_tokens[(g["provider"], g["model_name"])]
        tokens = float((g["sum_in"] or 0) + (g["sum_out"] or 0))
        rows.append({
            "provider": g["provider"],
            "model_name": g["model_name"],
            "samples": samples,
            "conversations": convs,
            "first_token_ms": {
                "avg": _round(g["avg_first"]),
                "p50": percentile(samples_ms, 50),
                "p95": percentile(samples_ms, 95),
            },
            "avg_total_ms": _round(g["avg_total"]),
            "total_cost": round(total_cost, 6),
            "avg_cost_per_turn": round(total_cost / samples, 6) if samples else 0.0,
            "cost_per_conversation": round(total_cost / convs, 6) if convs else 0.0,
            "cost_per_1k_tokens": round(total_cost / tokens * 1000, 6) if stage == "llm" and tokens else None,
            "error_rate_percent": round(g["errors"] * 100 / samples, 1) if samples else 0.0,
        })
    return rows


def pipeline_leaderboard(days=7, campaign_id=None):
    """Compare whole STT+LLM+TTS combinations on cost per conversation and end-to-end latency."""
    since = _since(days)
    convs = Conversation.objects.filter(started_at__gte=since, ended_at__isnull=False)
    turns = Turn.objects.filter(conversation__started_at__gte=since, conversation__ended_at__isnull=False)
    if campaign_id:
        convs = convs.filter(campaign_id=campaign_id)
        turns = turns.filter(conversation__campaign_id=campaign_id)

    cost_groups = (
        convs.values("stt_model", "llm_model", "tts_model")
        .annotate(n=Count("id"), avg_cost=Avg("total_cost"))
        .order_by("stt_model", "llm_model", "tts_model")
    )

    latency = defaultdict(list)
    for stt, llm, tts, e2e in turns.exclude(e2e_latency_ms=None).values_list(
        "conversation__stt_model", "conversation__llm_model", "conversation__tts_model", "e2e_latency_ms"
    ):
        latency[(stt, llm, tts)].append(e2e)

    rows = []
    for g in cost_groups:
        key = (g["stt_model"], g["llm_model"], g["tts_model"])
        values = latency[key]
        rows.append({
            "stt_model": key[0], "llm_model": key[1], "tts_model": key[2],
            "conversations": g["n"],
            "avg_cost_per_conversation": round(float(g["avg_cost"] or 0), 6),
            "e2e_latency_ms": {
                "avg": _round(sum(values) / len(values)) if values else None,
                "p50": percentile(values, 50),
                "p95": percentile(values, 95),
            },
        })
    return sorted(rows, key=lambda r: r["avg_cost_per_conversation"])
```
</details>

<details>
<summary>benchmarks/views.py</summary>

```python
# FILE: benchmarks/views.py
from rest_framework import status as http
from rest_framework.response import Response
from rest_framework.views import APIView

from ai_settings.registry import Stage

from .services import model_leaderboard, pipeline_leaderboard


def _days(request):
    """Returns (days, error_response). days is clamped to 1..365."""
    try:
        days = int(request.query_params.get("days", 7))
    except ValueError:
        return None, Response({"days": ["Must be a whole number."]}, status=http.HTTP_400_BAD_REQUEST)
    return max(1, min(days, 365)), None


class ModelBenchmarkView(APIView):
    def get(self, request):
        stage = request.query_params.get("stage")
        if stage not in Stage.values:
            return Response({"stage": [f"Required. One of {Stage.values}"]},
                            status=http.HTTP_400_BAD_REQUEST)
        days, error = _days(request)
        if error:
            return error
        rows = model_leaderboard(stage, days, request.query_params.get("campaign"))
        return Response({"stage": stage, "days": days, "models": rows})


class PipelineBenchmarkView(APIView):
    def get(self, request):
        days, error = _days(request)
        if error:
            return error
        rows = pipeline_leaderboard(days, request.query_params.get("campaign"))
        return Response({"days": days, "pipelines": rows})
```
</details>

<details>
<summary>benchmarks/urls.py</summary>

```python
# FILE: benchmarks/urls.py
from django.urls import path

from .views import ModelBenchmarkView, PipelineBenchmarkView

urlpatterns = [
    path("models/", ModelBenchmarkView.as_view()),
    path("pipelines/", PipelineBenchmarkView.as_view()),
]
```
</details>

## 9. Test it

```powershell
python manage.py test voice_engine ai_settings         # includes the model-switching tests
python manage.py run_pipeline_demo --conversations 12 --turns 3     # ~1 minute: fake models really "wait"
Invoke-RestMethod "http://127.0.0.1:8000/api/benchmarks/models/?stage=llm"
Invoke-RestMethod "http://127.0.0.1:8000/api/benchmarks/models/?stage=tts&days=1"
Invoke-RestMethod "http://127.0.0.1:8000/api/benchmarks/pipelines/"
Invoke-RestMethod "http://127.0.0.1:8000/api/benchmarks/models/?stage=banana"      # expect 400
```
What you should see: `llm-fast` has a smaller `first_token_ms` than `llm-big` (≈250 vs ≈700) but `llm-big` costs far more per conversation. That trade-off — speed vs cost — is exactly the question your benchmark exists to answer.

Sanity checks: `cost_per_conversation × conversations ≈ total_cost`; pipeline `avg_cost_per_conversation` equals the sum of its three models' per-conversation costs.

## 10. Plugging in the real models (your real work)

For each real model write one adapter class in `voice_engine/` (e.g. `sarvam.py`, `openai_llm.py`) with the **same attributes and method names** as the fakes:

| Adapter | Must have | Must yield |
|---|---|---|
| STT | `provider`, `model_name`, `async transcribe(audio)` | growing partial transcript strings |
| LLM | `provider`, `model_name`, `async stream(messages)` | `LLMChunk(text=…)`, and a last `LLMChunk(input_tokens=…, output_tokens=…)` from the API's usage field |
| TTS | `provider`, `model_name`, `async stream(text)` | `TTSChunk(data=…, seconds=…)` |

Read each provider's streaming documentation for the exact request format — the shapes above are *our* interface; adapting to each API is the work. Keep API keys in environment variables (never in the code or git). Then, in `ai_models.yaml`: write the model's **real price**, set `enabled: true`, and make it `active:` — no other code changes. (Without a price entry its cost would show as 0; a listed-but-unwritten adapter raises `AdapterNotAvailable` with a plain message.) Register the class in `ADAPTERS` in `factory.py`.

**Live in browser:** the browser captures microphone audio and sends it over a **WebSocket** (Django Channels, or a small separate async service) to the same `run_turn`; the reply audio comes back the same way. The measurement logic does not change.

## 11. Exercises
1. Add `?min_samples=5` to the model leaderboard and hide models with fewer samples (small samples mislead).
2. Add a **"cost vs speed" score**: e.g. rank by `p50 e2e latency × cost_per_conversation` and discuss whether that score is fair.
3. **Overlap TTS with the LLM:** inside `run_turn`, split the LLM output at the first `.`/`?`/`!`, start TTS on that sentence while the LLM keeps generating (`asyncio.Queue`), and compare `e2e_latency_ms` before/after with the demo command.
4. Write a unit test for `percentile` (`[1,2,3,4]` → p50 = 2, p95 = 4, empty → `None`).
5. Record a failed model call: wrap each stage in `try/except`, save `error=str(exc)` on that metric, and check `error_rate_percent` rises.

➡️ Next: [`14-module-concurrency.md`](14-module-concurrency.md)
