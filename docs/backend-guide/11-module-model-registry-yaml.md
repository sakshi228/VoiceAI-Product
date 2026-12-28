# 11 · Module: Model registry (switch STT / LLM / TTS models from a YAML file)

**App:** `ai_settings` · **File:** `backend/config/ai_models.yaml` (already created for you) · **Needed for:** docs 12–14

## 0. The new big picture: a cascading voice pipeline

Your product is a **cascade of three separate models**, one after the other, for every sentence the person speaks:

```
 person speaks ──▶ [ STT ] ──text──▶ [ LLM ] ──text──▶ [ TTS ] ──audio──▶ person hears
                  speech→text      thinks / replies    text→speech
```

You want to **benchmark each of the three models** on **first-token time**, **cost per token** (or per second / character) and **cost per conversation**; to **store every conversation**; and to **handle many calls at once**. And you want to be able to **switch any of the three models without touching code**.

| Doc | App | What it adds |
|---|---|---|
| **11 (this)** | `ai_settings` | the YAML model registry: which model is active, what exists, what it costs |
| 12 | `conversations` | `Conversation`, `Turn`, `StageMetric` – stored dialogs + per-model measurements |
| 13 | `voice_engine/`, `benchmarks` | the pipeline that measures, and the leaderboard endpoints |
| 14 | `calls`, `voice_engine/` | running many calls concurrently and safely |

> No dialer yet? **"Live in browser"** is your test bench: you talk to the bot yourself and every turn produces measurements. The same code will later serve phone calls.

## 1. Purpose

`backend/config/ai_models.yaml` is the **single place** that says:
- **`active:`** – the model used right now for each stage.
- **`models:`** – every model we know about: label, which Python adapter talks to it, **its price**, extra parameters.

**To switch a model: change one line under `active:` and save.** The next call (or chat message) uses it. No restart, no code, no database.

```yaml
active:
  stt: fake/stt-fast
  llm: fake/llm-fast      # change to  fake/llm-big  and save → next call uses the big brain
  tts: fake/tts-fast
```

### Why YAML and not the database?
| | YAML file | Database |
|---|---|---|
| Change a model | edit a line (reviewable in git, like code) | click in an admin screen |
| History of changes | `git log` | you must build it |
| Needs a deploy? | no (just save the file on the server) | no |
| Per-campaign choice | no (global) | yes → that's why `AISetting` (doc 07) exists as an *optional override* |

The cost of every model call is **calculated once and stored on the measurement row** (doc 12). So changing a price in the YAML never rewrites past conversations.

### Rules the loader enforces (so a typo can't break live calls)
1. The file is **re-read automatically when it changes** (it compares the file's modified time on each use — a very cheap check).
2. The new file is **validated first**. If it has a mistake (bad YAML, `active` pointing to a model that doesn't exist or is disabled, wrong price unit…), the **last good configuration stays in use** and the error is shown at `GET /api/ai-settings/`.
3. **Don't delete a model that was ever used** — set `enabled: false`. A call that is already running keeps its model, and its cost lookup must still find it.
4. Each stage has exactly one valid price unit:

| Stage | `unit` | `input_units` means | `output_units` means | Formula |
|---|---|---|---|---|
| `stt` | `per_audio_minute` | seconds of audio | characters transcribed | `input_units / 60 × input` |
| `llm` | `per_1m_tokens` | prompt tokens | completion tokens | `input_units / 1,000,000 × input + output_units / 1,000,000 × output` |
| `tts` | `per_1k_chars` | characters synthesised | seconds of audio produced | `input_units / 1000 × input` |

> ⚠️ **The prices in the shipped YAML are placeholders.** Replace them with each provider's current price list before trusting any cost number. Real models (`sarvam/…`, `openai/…`) ship with `enabled: false` because their adapters aren't written yet (doc 13, section 10); the system runs today on built-in simulators (`fake/…`).

## 2. Concepts you need

- **YAML**: human-friendly config format. Indentation matters (spaces, never tabs); `- ` starts a list item; `key: value` pairs. Parse it with `yaml.safe_load` (never `yaml.load`).
- **`Decimal`** for money: build from strings (`Decimal(str(0.15))`).
- **Frozen dataclass**: an immutable record — `ModelSpec` can't be changed by accident.
- **Modified-time hot reload**: `path.stat().st_mtime_ns` changes whenever the file is saved.
- **Thread lock** (`threading.Lock`): Django serves requests on several threads; the lock stops two of them reloading at once.
- **Keep-last-good** pattern: validate before replacing; on failure log and keep the old data.
- **Settings**: `AI_MODELS_FILE` in `config/settings.py` (already added).
- **Override resolution**: campaign override (DB, `AISetting`) → YAML `active`.

## 3. Your task

1. `ai_settings/registry.py`:
   - `Stage` and `Unit` choices (plain `TextChoices`, no table).
   - `ModelSpec` dataclass, `ConfigError`.
   - `parse_config(raw)` → validated catalogue + active; raise `ConfigError` with a **plain-English** message.
   - `Registry` class with hot reload and keep-last-good.
   - Helpers: `get_registry()`, `get_pricing()`, `calculate_cost()`, `active_model(stage, campaign=None)`.
2. `serializers.py` – `AISettingSerializer` that **rejects model ids not in the YAML** (replaces the version from doc 07).
3. `views.py` / `urls.py`:
   - `GET /api/ai-settings/` – active models, available models, prices, any config error (this feeds the **AI Settings** screen).
   - `POST /api/ai-settings/reload/` – force a re-read and report errors.
   - `GET/PATCH /api/ai-settings/campaign/<id>/` – optional per-campaign override, with the *effective* models.
4. Tests (hot reload, keep-last-good, validation, cost, API).

## 4. Reference solution

<details>
<summary>registry.py</summary>

```python
# FILE: ai_settings/registry.py
"""Reads backend/config/ai_models.yaml: which AI model runs each stage, and what it costs."""
import logging
import threading
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path

import yaml
from django.conf import settings
from django.db import models
from django.utils import timezone

logger = logging.getLogger(__name__)
PRECISION = Decimal("0.000001")  # money is rounded to 6 decimals


class Stage(models.TextChoices):
    STT = "stt", "Speech-to-Text"
    LLM = "llm", "Large Language Model"
    TTS = "tts", "Text-to-Speech"


class Unit(models.TextChoices):
    PER_1M_TOKENS = "per_1m_tokens", "Per 1M tokens"
    PER_AUDIO_MINUTE = "per_audio_minute", "Per audio minute"
    PER_1K_CHARS = "per_1k_chars", "Per 1K characters"


UNIT_FOR_STAGE = {"stt": "per_audio_minute", "llm": "per_1m_tokens", "tts": "per_1k_chars"}


class ConfigError(Exception):
    """The YAML file has a mistake. The message is written for a non-technical person."""


@dataclass(frozen=True)
class ModelSpec:
    stage: str
    id: str  # "provider/model_name"
    label: str
    adapter: str  # which Python class talks to this provider (see voice_engine/factory.py)
    enabled: bool
    unit: str
    input_price: Decimal
    output_price: Decimal
    params: dict = field(default_factory=dict)

    @property
    def provider(self):
        return self.id.split("/", 1)[0]

    @property
    def model_name(self):
        return self.id.split("/", 1)[1]


# ---------------------------------------------------------------- parsing + validation
def _parse_entry(stage, entry):
    where = f"models.{stage}"
    if not isinstance(entry, dict):
        raise ConfigError(f"{where}: every model must be a block with id, label, adapter and pricing.")
    model_id = str(entry.get("id", ""))
    if "/" not in model_id or model_id.startswith("/") or model_id.endswith("/"):
        raise ConfigError(f"{where}: id '{model_id}' must look like provider/model-name.")
    if not entry.get("adapter"):
        raise ConfigError(f"{where} '{model_id}': 'adapter' is missing.")

    pricing = entry.get("pricing") or {}
    if pricing.get("unit") != UNIT_FOR_STAGE[stage]:
        raise ConfigError(f"{where} '{model_id}': pricing.unit must be '{UNIT_FOR_STAGE[stage]}' for {stage}.")
    try:
        input_price = Decimal(str(pricing.get("input", 0)))
        output_price = Decimal(str(pricing.get("output", 0)))
    except InvalidOperation:
        raise ConfigError(f"{where} '{model_id}': prices must be numbers.") from None
    if input_price < 0 or output_price < 0:
        raise ConfigError(f"{where} '{model_id}': prices cannot be negative.")

    return ModelSpec(
        stage=stage,
        id=model_id,
        label=str(entry.get("label", model_id)),
        adapter=str(entry["adapter"]),
        enabled=bool(entry.get("enabled", True)),
        unit=pricing["unit"],
        input_price=input_price,
        output_price=output_price,
        params=dict(entry.get("params") or {}),
    )


def parse_config(raw):
    """YAML data -> (catalogue, active). catalogue = {stage: {model_id: ModelSpec}}, active = {stage: model_id}."""
    if not isinstance(raw, dict) or not isinstance(raw.get("models"), dict) or not isinstance(raw.get("active"), dict):
        raise ConfigError("The file must have an 'active:' section and a 'models:' section.")

    catalogue = {}
    for stage in Stage.values:
        entries = raw["models"].get(stage)
        if not entries:
            raise ConfigError(f"models.{stage}: add at least one model.")
        catalogue[stage] = {}
        for entry in entries:
            spec = _parse_entry(stage, entry)
            if spec.id in catalogue[stage]:
                raise ConfigError(f"models.{stage}: the id '{spec.id}' appears twice.")
            catalogue[stage][spec.id] = spec

    active = {}
    for stage in Stage.values:
        wanted = raw["active"].get(stage)
        spec = catalogue[stage].get(wanted)
        if spec is None:
            raise ConfigError(f"active.{stage}: '{wanted}' is not listed under models.{stage}.")
        if not spec.enabled:
            raise ConfigError(f"active.{stage}: '{wanted}' is switched off (enabled: false).")
        active[stage] = wanted
    return catalogue, active


# ---------------------------------------------------------------- the hot-reloading registry
class Registry:
    def __init__(self, path):
        self.path = Path(path)
        self._lock = threading.Lock()
        self._mtime = None
        self._catalogue = None
        self._active = None
        self.loaded_at = None
        self.last_error = None  # text of the latest problem, or None

    def _refresh(self, force=False):
        try:
            mtime = self.path.stat().st_mtime_ns
        except FileNotFoundError:
            self.last_error = f"Config file not found: {self.path}"
            if self._catalogue is None:
                raise ConfigError(self.last_error) from None
            return  # keep using the last good version

        def up_to_date():
            return not force and self._catalogue is not None and mtime == self._mtime

        if up_to_date():
            return
        with self._lock:
            if up_to_date():  # another thread reloaded while we waited for the lock
                return
            try:
                catalogue, active = parse_config(yaml.safe_load(self.path.read_text(encoding="utf-8")))
            except (yaml.YAMLError, ConfigError) as exc:
                self.last_error = str(exc).replace("\n", " ")
                self._mtime = mtime
                logger.error("ai_models.yaml was NOT reloaded: %s", self.last_error)
                if self._catalogue is None:
                    raise ConfigError(self.last_error) from exc
                return  # keep the last good version
            self._catalogue, self._active, self._mtime = catalogue, active, mtime
            self.loaded_at, self.last_error = timezone.now(), None
            logger.info("ai_models.yaml loaded: active=%s", self._active)

    def reload(self):
        self._refresh(force=True)

    def active(self, stage):
        self._refresh()
        return self._catalogue[stage][self._active[stage]]

    def get(self, stage, model_id):
        self._refresh()
        return self._catalogue[stage].get(model_id)

    def models(self, stage, enabled_only=True):
        self._refresh()
        return [s for s in self._catalogue[stage].values() if s.enabled or not enabled_only]

    def snapshot(self):
        """Everything the AI Settings screen needs, as plain JSON-friendly data."""
        self._refresh()

        def row(s):
            return {
                "id": s.id, "label": s.label, "provider": s.provider, "model_name": s.model_name,
                "adapter": s.adapter, "enabled": s.enabled,
                "pricing": {"unit": s.unit, "input": float(s.input_price), "output": float(s.output_price)},
            }

        return {
            "active": {st: row(self._catalogue[st][self._active[st]]) for st in Stage.values},
            "available": {st: [row(s) for s in self.models(st)] for st in Stage.values},
            "config_error": self.last_error,
            "loaded_at": self.loaded_at,
        }


# ---------------------------------------------------------------- module-level helpers
_registry = None


def get_registry():
    global _registry
    path = Path(settings.AI_MODELS_FILE)
    if _registry is None or _registry.path != path:  # (tests point this at a temporary file)
        _registry = Registry(path)
    return _registry


def get_pricing(stage, provider, model_name):
    """The ModelSpec (it holds the price) for a model that was used, or None if it is unknown."""
    return get_registry().get(Stage(stage).value, f"{provider}/{model_name}")


def active_model(stage, campaign=None):
    """The model to use NOW: the campaign's override if it has a valid one, else the YAML `active:` line."""
    stage = Stage(stage).value
    registry = get_registry()
    if campaign is not None:
        from .models import AISetting  # imported here to avoid a circular import

        override = AISetting.objects.filter(campaign=campaign).values_list(f"{stage}_model", flat=True).first()
        if override:
            spec = registry.get(stage, override)
            if spec is not None and spec.enabled:
                return spec
    return registry.active(stage)


def calculate_cost(spec, input_units, output_units=0):
    """Cost of ONE model call. `spec` is a ModelSpec (or None -> 0, so a missing price never breaks a live call)."""
    if spec is None:
        return Decimal("0")
    inp, out = Decimal(str(input_units or 0)), Decimal(str(output_units or 0))
    if spec.unit == Unit.PER_1M_TOKENS:
        cost = inp / 1_000_000 * spec.input_price + out / 1_000_000 * spec.output_price
    elif spec.unit == Unit.PER_AUDIO_MINUTE:
        cost = inp / 60 * spec.input_price
    elif spec.unit == Unit.PER_1K_CHARS:
        cost = inp / 1000 * spec.input_price
    else:
        raise ValueError(f"Unknown pricing unit: {spec.unit}")
    return cost.quantize(PRECISION)
```
</details>

<details>
<summary>serializers.py (replaces the doc 07 version)</summary>

```python
# FILE: ai_settings/serializers.py
from rest_framework import serializers

from .models import AISetting
from .registry import Stage, get_registry


class AISettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = AISetting
        fields = ["id", "campaign", "stt_model", "llm_model", "tts_model", "updated_at"]
        read_only_fields = ["campaign", "updated_at"]

    def validate(self, attrs):
        for stage in Stage.values:
            value = attrs.get(f"{stage}_model")
            if value:  # blank = "use the default from ai_models.yaml"
                spec = get_registry().get(stage, value)
                if spec is None or not spec.enabled:
                    raise serializers.ValidationError(
                        {f"{stage}_model": f"'{value}' is not an available {stage} model. See GET /api/ai-settings/."}
                    )
        return attrs
```
</details>

<details>
<summary>views.py</summary>

```python
# FILE: ai_settings/views.py
from django.shortcuts import get_object_or_404
from rest_framework import status as http
from rest_framework.response import Response
from rest_framework.views import APIView

from campaigns.models import Campaign

from .models import AISetting
from .registry import ConfigError, Stage, active_model, get_registry
from .serializers import AISettingSerializer


class AIConfigView(APIView):
    """GET /api/ai-settings/  -> what the AI Settings screen shows (read from ai_models.yaml)."""

    def get(self, request):
        try:
            return Response(get_registry().snapshot())
        except ConfigError as exc:  # the file has never loaded successfully
            return Response({"config_error": str(exc)}, status=http.HTTP_503_SERVICE_UNAVAILABLE)


class ReloadView(APIView):
    """POST /api/ai-settings/reload/  -> force a re-read now and report any mistake in the file."""

    def post(self, request):
        registry = get_registry()
        try:
            registry.reload()
        except ConfigError as exc:
            return Response({"config_error": str(exc)}, status=http.HTTP_503_SERVICE_UNAVAILABLE)
        code = http.HTTP_400_BAD_REQUEST if registry.last_error else http.HTTP_200_OK
        return Response(registry.snapshot(), status=code)


class CampaignAISettingView(APIView):
    """Optional per-campaign override. A blank value means 'use the default from the YAML'."""

    @staticmethod
    def _payload(campaign):
        row = AISetting.objects.filter(campaign=campaign).first()
        return {
            "overrides": AISettingSerializer(row).data if row else None,
            "effective": {stage: active_model(stage, campaign).id for stage in Stage.values},
        }

    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        return Response(self._payload(campaign))

    def patch(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        row, _created = AISetting.objects.get_or_create(campaign=campaign)
        serializer = AISettingSerializer(row, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(self._payload(campaign))
```
</details>

<details>
<summary>urls.py</summary>

```python
# FILE: ai_settings/urls.py
from django.urls import path

from .views import AIConfigView, CampaignAISettingView, ReloadView

urlpatterns = [
    path("", AIConfigView.as_view()),
    path("reload/", ReloadView.as_view()),
    path("campaign/<int:campaign_id>/", CampaignAISettingView.as_view()),
]
```
</details>

<details>
<summary>tests.py</summary>

```python
# FILE: ai_settings/tests.py
import os
import tempfile
from decimal import Decimal
from pathlib import Path

from django.test import SimpleTestCase, override_settings
from rest_framework.test import APITestCase

from campaigns.models import Campaign

from .registry import ConfigError, Registry, calculate_cost


def make_yaml(llm_active="a/llm-one", stt_enabled=True):
    return f"""
active: {{stt: a/stt-one, llm: {llm_active}, tts: a/tts-one}}
models:
  stt:
    - {{id: a/stt-one, adapter: x, enabled: {str(stt_enabled).lower()}, pricing: {{unit: per_audio_minute, input: 0.006}}}}
  llm:
    - {{id: a/llm-one, adapter: x, pricing: {{unit: per_1m_tokens, input: 0.15, output: 0.60}}}}
    - {{id: a/llm-two, adapter: x, pricing: {{unit: per_1m_tokens, input: 2.50, output: 10.00}}}}
  tts:
    - {{id: a/tts-one, adapter: x, pricing: {{unit: per_1k_chars, input: 0.015}}}}
"""


def write(path, text, bump):
    """Write the file and force a different modified-time (two quick writes can share one timestamp)."""
    path.write_text(text, encoding="utf-8")
    stamp = 1_700_000_000_000_000_000 + bump * 1_000_000_000
    os.utime(path, ns=(stamp, stamp))


class RegistryTests(SimpleTestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "ai_models.yaml"

    def test_switching_the_active_model_needs_no_restart(self):
        write(self.path, make_yaml("a/llm-one"), 1)
        registry = Registry(self.path)
        self.assertEqual(registry.active("llm").id, "a/llm-one")
        write(self.path, make_yaml("a/llm-two"), 2)  # someone edits the file...
        self.assertEqual(registry.active("llm").id, "a/llm-two")  # ...same Registry object, new model

    def test_a_mistake_keeps_the_last_good_config(self):
        write(self.path, make_yaml("a/llm-two"), 1)
        registry = Registry(self.path)
        registry.active("llm")
        write(self.path, make_yaml("a/does-not-exist"), 2)
        self.assertEqual(registry.active("llm").id, "a/llm-two")  # still working
        self.assertIn("a/does-not-exist", registry.last_error)
        write(self.path, make_yaml("a/llm-one"), 3)  # mistake fixed
        self.assertEqual(registry.active("llm").id, "a/llm-one")
        self.assertIsNone(registry.last_error)

    def test_broken_yaml_is_reported_not_crashed(self):
        write(self.path, make_yaml("a/llm-one"), 1)
        registry = Registry(self.path)
        registry.active("llm")
        write(self.path, "active: [unclosed", 2)
        self.assertEqual(registry.active("llm").id, "a/llm-one")
        self.assertIsNotNone(registry.last_error)

    def test_first_load_with_a_mistake_raises(self):
        write(self.path, make_yaml(stt_enabled=False), 1)  # active stt is switched off
        with self.assertRaises(ConfigError):
            Registry(self.path).active("stt")

    def test_cost_for_each_unit(self):
        write(self.path, make_yaml(), 1)
        registry = Registry(self.path)
        self.assertEqual(calculate_cost(registry.active("llm"), 1000, 200), Decimal("0.000270"))
        self.assertEqual(calculate_cost(registry.active("stt"), 30), Decimal("0.003000"))  # 30 s = 0.5 min
        self.assertEqual(calculate_cost(registry.active("tts"), 2000), Decimal("0.030000"))
        self.assertEqual(calculate_cost(None, 5), Decimal("0"))


class AISettingsAPITests(APITestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / "ai_models.yaml"
        write(self.path, make_yaml("a/llm-one"), 1)
        override = override_settings(AI_MODELS_FILE=self.path)
        override.enable()
        self.addCleanup(override.disable)

    def test_screen_data_comes_from_the_yaml(self):
        data = self.client.get("/api/ai-settings/").json()
        self.assertEqual(data["active"]["llm"]["id"], "a/llm-one")
        self.assertEqual(len(data["available"]["llm"]), 2)
        self.assertIsNone(data["config_error"])

    def test_switching_in_the_file_shows_up_in_the_api(self):
        self.client.get("/api/ai-settings/")
        write(self.path, make_yaml("a/llm-two"), 2)
        self.assertEqual(self.client.get("/api/ai-settings/").json()["active"]["llm"]["id"], "a/llm-two")

    def test_campaign_override_is_validated_and_used(self):
        campaign = Campaign.objects.create(name="C")
        url = f"/api/ai-settings/campaign/{campaign.id}/"
        bad = self.client.patch(url, {"llm_model": "banana"}, format="json")
        self.assertEqual(bad.status_code, 400)
        ok = self.client.patch(url, {"llm_model": "a/llm-two"}, format="json").json()
        self.assertEqual(ok["effective"]["llm"], "a/llm-two")  # override wins...
        self.assertEqual(ok["effective"]["stt"], "a/stt-one")  # ...only for the stage it sets

    def test_reload_reports_a_mistake(self):
        self.client.get("/api/ai-settings/")
        write(self.path, make_yaml("a/nope"), 2)
        response = self.client.post("/api/ai-settings/reload/")
        self.assertEqual(response.status_code, 400)
        self.assertIn("a/nope", response.json()["config_error"])
```
</details>

## 5. Test it

```powershell
python manage.py test ai_settings
python manage.py runserver
Invoke-RestMethod http://127.0.0.1:8000/api/ai-settings/          # active + available + prices
```
**Live switch demo** (keep the server running):
1. Open `backend/config/ai_models.yaml`, change `llm: fake/llm-fast` to `llm: fake/llm-big`, save.
2. `Invoke-RestMethod http://127.0.0.1:8000/api/ai-settings/` → `active.llm.id` is now `fake/llm-big`. No restart.
3. Make a deliberate typo (`llm: fake/llm-bigg`), save, call again → `config_error` explains it, and `active` still shows the last good model. Fix the typo → error clears.

## 6. Exercises
1. Make `GET /api/ai-settings/` also return `loaded_at` formatted nicely, and show it on the AI Settings screen ("Last updated 2 min ago").
2. Add a check: warn (not fail) when the active model has all prices at `0`.
3. The `params:` of each model are passed to its adapter (doc 13). Add a `timeout_seconds` param and use it.
4. Write a unit test: two threads call `registry.active("llm")` while the file changes; nothing crashes.
5. Think: should the *API* be allowed to write the YAML (a "Switch model" button)? What could go wrong (comments lost, two admins editing, a bad value)? Write down your answer.

➡️ Next: [`12-module-conversations.md`](12-module-conversations.md)
