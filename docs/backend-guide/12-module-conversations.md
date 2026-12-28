# 12 · Module: Conversation, Turn, StageMetric

**App:** `conversations` · **Stores:** every dialog + the measurements of the three models for each exchange

## 1. Purpose

Three tables answer "what was said, by which models, how fast, and what did it cost?":

```
Conversation  (one whole dialog: browser test session or one phone call)
   └── Turn   (one exchange: person speaks → bot answers)
         └── StageMetric  (3 rows per turn: one each for STT, LLM, TTS)
```

- **Conversation** – who/what pipeline, start/end, **total cost**.
- **Turn** – the text said by each side + **end-to-end latency** (the person stops speaking → they hear the first sound of the reply).
- **StageMetric** – one row per model call: units used, **first-token time**, total time, **cost**.

This design stores *facts per model call*, so every benchmark in doc 13 is just a `GROUP BY` on `StageMetric`.

### Why `campaign` and `call` are optional
With no dialer, your "Live in browser" test sessions have **no campaign and no contact**. Benchmarks must still be recorded. So both links are nullable, and `source` says where the conversation came from (`browser` / `dialer`). Later, phone calls fill in `call` (one-to-one with `Call`) and `campaign`.

## 2. Fields

### Conversation
| Field | Type | Why |
|---|---|---|
| `campaign` | `ForeignKey("campaigns.Campaign", null=True, SET_NULL)` | Optional. `SET_NULL`: deleting a campaign keeps the benchmark history |
| `call` | `OneToOneField("calls.Call", null=True, SET_NULL)` | Set for phone calls |
| `source` | `CharField(choices)` | `browser` / `dialer` |
| `stt_model`, `llm_model`, `tts_model` | `CharField(max_length=150, blank=True)` | Snapshot like `"sarvam/saarika"`. Lets you compare whole **pipelines** (the combination) |
| `started_at` | `DateTimeField(auto_now_add=True)` | |
| `ended_at` | `DateTimeField(null=True)` | NULL while live |
| `end_reason` | `CharField(choices, blank=True)` | completed / user_hung_up / error / timeout |
| `total_cost` | `DecimalField(12, 6, default=0)` | Running sum, updated with every turn |

### Turn
| Field | Type | Why |
|---|---|---|
| `conversation` | `ForeignKey(Conversation, CASCADE, related_name="turns")` | |
| `index` | `PositiveIntegerField` | 1, 2, 3… order inside the dialog |
| `user_text` | `TextField(blank=True)` | What the STT heard |
| `assistant_text` | `TextField(blank=True)` | What the LLM said (and TTS spoke) |
| `e2e_latency_ms` | `PositiveIntegerField(null=True)` | **The number users feel** |
| `created_at` | `DateTimeField(auto_now_add=True)` | |

Unique `(conversation, index)`.

### StageMetric
| Field | Type | Why |
|---|---|---|
| `turn` | `ForeignKey(Turn, CASCADE, related_name="metrics")` | |
| `stage` | `CharField(choices=Stage.choices)` | stt / llm / tts (`Stage` comes from `ai_settings/registry.py`, doc 11) |
| `provider`, `model_name` | `CharField` | Snapshot of what was used |
| `input_units`, `output_units` | `DecimalField(12, 3, default=0)` | Meaning depends on stage (table in doc 11) |
| `first_token_ms` | `PositiveIntegerField(null=True)` | **First-token release** (definition below) |
| `total_ms` | `PositiveIntegerField(default=0)` | Time until the stage finished |
| `cost` | `DecimalField(12, 6, default=0)` | Snapshot of the calculated cost |
| `error` | `TextField(blank=True)` | Non-empty = this model call failed |
| `created_at` | `DateTimeField(auto_now_add=True)` | |

Index on `(stage, provider, model_name)` — every benchmark query filters on these.

### What "first token" means per stage
| Stage | `first_token_ms` = time from request start until… |
|---|---|
| STT | the **first partial transcript** arrives |
| LLM | the **first output token** arrives (TTFT) |
| TTS | the **first audio byte** arrives |

If a provider has no streaming mode, first-token equals total time — that itself is a useful benchmark result.

## 3. Concepts you need

- **String references** in FKs (`"campaigns.Campaign"`) avoid circular imports between apps.
- **`F()` expressions**: `update(total_cost=F("total_cost") + x)` makes the *database* do the addition atomically. The naive way (`conv.total_cost += x; conv.save()`) loses updates when two things write at once — the exact bug concurrency creates (doc 14).
- **`transaction.atomic`**: a turn and its 3 metrics are saved together or not at all.
- **`bulk_create`**: insert the 3 metric rows in one query.
- **Nested serializers**: a turn's JSON contains its metrics list.
- **Input vs output serializers**: the shape you *accept* (POST) differs from the shape you *return*.
- **`prefetch_related("turns__metrics")`**: loads children in 2 extra queries instead of one query per row (the N+1 problem).
- **`@action`** on a ViewSet for custom endpoints (`/conversations/5/summary/`).
- **Aggregation names must not equal field names** (the doc 08 gotcha): `input_units` and `cost` are fields, so name sums `sum_input`, `sum_cost`.

## 4. Your task

1. Models → `makemigrations conversations` → `migrate` → admin.
2. `conversations/services.py`: `record_turn(...)` and `end_conversation(...)`.
3. Serializers (read: metric, turn, conversation list/detail; write: turn input with nested metrics).
4. `ConversationViewSet` with:
   - `POST /api/conversations/` – start one.
   - `GET /api/conversations/?source=browser&campaign=1` – list.
   - `GET /api/conversations/<id>/` – full transcript with metrics.
   - `POST /api/conversations/<id>/turns/` – log one exchange + its 3 metrics (cost is calculated by the server).
   - `POST /api/conversations/<id>/end/` – close it.
   - `GET /api/conversations/<id>/summary/` – cost and speed per stage.
5. URLs.

## 5. Reference solution

<details>
<summary>models.py</summary>

```python
# FILE: conversations/models.py
from django.db import models

from ai_settings.registry import Stage


class Conversation(models.Model):
    class Source(models.TextChoices):
        BROWSER = "browser", "Live in browser"
        DIALER = "dialer", "Dialer (phone call)"

    class EndReason(models.TextChoices):
        COMPLETED = "completed", "Completed"
        USER_HUNG_UP = "user_hung_up", "User hung up"
        ERROR = "error", "Error"
        TIMEOUT = "timeout", "Timeout"

    campaign = models.ForeignKey(
        "campaigns.Campaign", null=True, blank=True, on_delete=models.SET_NULL, related_name="conversations"
    )
    call = models.OneToOneField(
        "calls.Call", null=True, blank=True, on_delete=models.SET_NULL, related_name="conversation"
    )
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.BROWSER)
    stt_model = models.CharField(max_length=150, blank=True)
    llm_model = models.CharField(max_length=150, blank=True)
    tts_model = models.CharField(max_length=150, blank=True)
    started_at = models.DateTimeField(auto_now_add=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    end_reason = models.CharField(max_length=20, choices=EndReason.choices, blank=True)
    total_cost = models.DecimalField(max_digits=12, decimal_places=6, default=0)

    class Meta:
        ordering = ["-started_at"]

    def __str__(self):
        return f"Conversation #{self.pk} ({self.source})"


class Turn(models.Model):
    conversation = models.ForeignKey(Conversation, on_delete=models.CASCADE, related_name="turns")
    index = models.PositiveIntegerField()
    user_text = models.TextField(blank=True)
    assistant_text = models.TextField(blank=True)
    e2e_latency_ms = models.PositiveIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["index"]
        constraints = [
            models.UniqueConstraint(fields=["conversation", "index"], name="unique_turn_index"),
        ]

    def __str__(self):
        return f"Turn {self.index} of conversation {self.conversation_id}"


class StageMetric(models.Model):
    turn = models.ForeignKey(Turn, on_delete=models.CASCADE, related_name="metrics")
    stage = models.CharField(max_length=10, choices=Stage.choices)
    provider = models.CharField(max_length=50)
    model_name = models.CharField(max_length=100)
    input_units = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    output_units = models.DecimalField(max_digits=12, decimal_places=3, default=0)
    first_token_ms = models.PositiveIntegerField(null=True, blank=True)
    total_ms = models.PositiveIntegerField(default=0)
    cost = models.DecimalField(max_digits=12, decimal_places=6, default=0)
    error = models.TextField(blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        indexes = [models.Index(fields=["stage", "provider", "model_name"])]

    def __str__(self):
        return f"{self.stage} {self.provider}/{self.model_name}"
```
</details>

<details>
<summary>admin.py</summary>

```python
# FILE: conversations/admin.py
from django.contrib import admin

from .models import Conversation, StageMetric, Turn


class TurnInline(admin.TabularInline):
    model = Turn
    extra = 0


@admin.register(Conversation)
class ConversationAdmin(admin.ModelAdmin):
    list_display = ("id", "source", "stt_model", "llm_model", "tts_model", "total_cost", "started_at")
    list_filter = ("source", "end_reason")
    inlines = [TurnInline]


@admin.register(StageMetric)
class StageMetricAdmin(admin.ModelAdmin):
    list_display = ("turn", "stage", "provider", "model_name", "first_token_ms", "total_ms", "cost")
    list_filter = ("stage", "provider", "model_name")
```
</details>

<details>
<summary>services.py</summary>

```python
# FILE: conversations/services.py
from decimal import Decimal

from django.db import transaction
from django.db.models import F, Max
from django.utils import timezone

from ai_settings.registry import calculate_cost, get_pricing

from .models import Conversation, StageMetric, Turn


@transaction.atomic
def record_turn(conversation, user_text, assistant_text, e2e_latency_ms=None, metrics=()):
    """Save one exchange and its model measurements; update the conversation's running cost.

    `metrics` is a list of dicts with keys: stage, provider, model_name, input_units,
    output_units, first_token_ms, total_ms, error  (cost is calculated here, not trusted from outside).
    """
    last_index = conversation.turns.aggregate(m=Max("index"))["m"] or 0
    turn = Turn.objects.create(
        conversation=conversation,
        index=last_index + 1,
        user_text=user_text,
        assistant_text=assistant_text,
        e2e_latency_ms=e2e_latency_ms,
    )

    rows, turn_cost = [], Decimal("0")
    for m in metrics:
        pricing = get_pricing(m["stage"], m["provider"], m["model_name"])
        cost = calculate_cost(pricing, m.get("input_units", 0), m.get("output_units", 0))
        turn_cost += cost
        rows.append(StageMetric(turn=turn, cost=cost, **m))
    StageMetric.objects.bulk_create(rows)

    # F(): the database adds, so two simultaneous writers can't overwrite each other.
    Conversation.objects.filter(pk=conversation.pk).update(total_cost=F("total_cost") + turn_cost)
    return turn


def end_conversation(conversation, reason=Conversation.EndReason.COMPLETED):
    Conversation.objects.filter(pk=conversation.pk, ended_at__isnull=True).update(
        ended_at=timezone.now(), end_reason=reason
    )
```
</details>

<details>
<summary>serializers.py</summary>

```python
# FILE: conversations/serializers.py
from rest_framework import serializers

from ai_settings.registry import Stage

from .models import Conversation, StageMetric, Turn


# ---------- output (what we return) ----------
class StageMetricSerializer(serializers.ModelSerializer):
    class Meta:
        model = StageMetric
        fields = [
            "id", "stage", "provider", "model_name", "input_units", "output_units",
            "first_token_ms", "total_ms", "cost", "error",
        ]


class TurnSerializer(serializers.ModelSerializer):
    metrics = StageMetricSerializer(many=True, read_only=True)

    class Meta:
        model = Turn
        fields = ["id", "index", "user_text", "assistant_text", "e2e_latency_ms", "created_at", "metrics"]


class ConversationSerializer(serializers.ModelSerializer):
    turn_count = serializers.IntegerField(read_only=True)  # comes from annotate() in the view

    class Meta:
        model = Conversation
        fields = [
            "id", "campaign", "call", "source", "stt_model", "llm_model", "tts_model",
            "started_at", "ended_at", "end_reason", "total_cost", "turn_count",
        ]
        read_only_fields = ["started_at", "ended_at", "end_reason", "total_cost"]


class ConversationDetailSerializer(ConversationSerializer):
    turns = TurnSerializer(many=True, read_only=True)

    class Meta(ConversationSerializer.Meta):
        fields = ConversationSerializer.Meta.fields + ["turns"]


# ---------- input (what we accept when logging a turn) ----------
class MetricInputSerializer(serializers.Serializer):
    stage = serializers.ChoiceField(choices=Stage.choices)
    provider = serializers.CharField(max_length=50)
    model_name = serializers.CharField(max_length=100)
    input_units = serializers.DecimalField(max_digits=12, decimal_places=3, default=0, min_value=0)
    output_units = serializers.DecimalField(max_digits=12, decimal_places=3, default=0, min_value=0)
    first_token_ms = serializers.IntegerField(required=False, allow_null=True, min_value=0)
    total_ms = serializers.IntegerField(min_value=0)
    error = serializers.CharField(required=False, allow_blank=True, default="")


class TurnInputSerializer(serializers.Serializer):
    user_text = serializers.CharField(allow_blank=True)
    assistant_text = serializers.CharField(allow_blank=True)
    e2e_latency_ms = serializers.IntegerField(required=False, allow_null=True, min_value=0)
    metrics = MetricInputSerializer(many=True)
```
</details>

<details>
<summary>views.py</summary>

```python
# FILE: conversations/views.py
from django.db.models import Avg, Count, Sum
from rest_framework import mixins, viewsets
from rest_framework import status as http
from rest_framework.decorators import action
from rest_framework.response import Response

from .models import Conversation, StageMetric
from .serializers import (
    ConversationDetailSerializer,
    ConversationSerializer,
    TurnInputSerializer,
    TurnSerializer,
)
from .services import end_conversation, record_turn


class ConversationViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    viewsets.GenericViewSet,
):
    def get_queryset(self):
        qs = Conversation.objects.annotate(turn_count=Count("turns")).order_by("-started_at")
        params = self.request.query_params
        if params.get("campaign"):
            qs = qs.filter(campaign_id=params["campaign"])
        if params.get("source"):
            qs = qs.filter(source=params["source"])
        if self.action == "retrieve":
            qs = qs.prefetch_related("turns__metrics")
        return qs

    def get_serializer_class(self):
        return ConversationDetailSerializer if self.action == "retrieve" else ConversationSerializer

    @action(detail=True, methods=["post"])
    def turns(self, request, pk=None):
        conversation = self.get_object()
        if conversation.ended_at:
            return Response({"detail": "Conversation already ended."}, status=http.HTTP_400_BAD_REQUEST)
        serializer = TurnInputSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        turn = record_turn(conversation, **serializer.validated_data)
        return Response(TurnSerializer(turn).data, status=http.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def end(self, request, pk=None):
        conversation = self.get_object()
        reason = request.data.get("reason", Conversation.EndReason.COMPLETED)
        if reason not in Conversation.EndReason.values:
            return Response({"reason": [f"Must be one of {Conversation.EndReason.values}"]},
                            status=http.HTTP_400_BAD_REQUEST)
        end_conversation(conversation, reason)
        conversation.refresh_from_db()
        return Response(ConversationSerializer(conversation).data)

    @action(detail=True, methods=["get"])
    def summary(self, request, pk=None):
        conversation = self.get_object()
        stages = (
            StageMetric.objects.filter(turn__conversation=conversation)
            .values("stage", "provider", "model_name")
            .annotate(
                calls=Count("id"),
                avg_first_token=Avg("first_token_ms"),
                avg_total=Avg("total_ms"),
                sum_input=Sum("input_units"),
                sum_output=Sum("output_units"),
                sum_cost=Sum("cost"),
            )
            .order_by("stage")
        )
        turns = conversation.turns.aggregate(n=Count("id"), avg_e2e=Avg("e2e_latency_ms"))
        total_cost = float(conversation.total_cost)
        return Response({
            "conversation_id": conversation.id,
            "turns": turns["n"],
            "avg_e2e_latency_ms": round(turns["avg_e2e"] or 0),
            "total_cost": total_cost,
            "cost_per_turn": round(total_cost / turns["n"], 6) if turns["n"] else 0.0,
            "stages": [
                {
                    "stage": s["stage"],
                    "model": f'{s["provider"]}/{s["model_name"]}',
                    "calls": s["calls"],
                    "avg_first_token_ms": round(s["avg_first_token"] or 0),
                    "avg_total_ms": round(s["avg_total"] or 0),
                    "input_units": float(s["sum_input"] or 0),
                    "output_units": float(s["sum_output"] or 0),
                    "cost": float(s["sum_cost"] or 0),
                }
                for s in stages
            ],
        })
```
</details>

<details>
<summary>urls.py</summary>

```python
# FILE: conversations/urls.py
from rest_framework.routers import SimpleRouter

from .views import ConversationViewSet

router = SimpleRouter()
router.register("", ConversationViewSet, basename="conversation")

urlpatterns = router.urls
```
</details>

## 6. Test it

```powershell
# 1. start a browser test session
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations/ -ContentType "application/json" -Body '{"source":"browser","stt_model":"sarvam/saarika","llm_model":"openai/gpt-4o-mini","tts_model":"sarvam/bulbul"}'
# 2. log one exchange with its 3 measurements
$body = '{"user_text":"Hello","assistant_text":"Hi, how can I help?","e2e_latency_ms":820,"metrics":[
 {"stage":"stt","provider":"sarvam","model_name":"saarika","input_units":3.2,"output_units":5,"first_token_ms":180,"total_ms":420},
 {"stage":"llm","provider":"openai","model_name":"gpt-4o-mini","input_units":120,"output_units":18,"first_token_ms":310,"total_ms":650},
 {"stage":"tts","provider":"sarvam","model_name":"bulbul","input_units":19,"output_units":1.4,"first_token_ms":240,"total_ms":500}]}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations/1/turns/ -ContentType "application/json" -Body $body
# 3. read it back
Invoke-RestMethod http://127.0.0.1:8000/api/conversations/1/
Invoke-RestMethod http://127.0.0.1:8000/api/conversations/1/summary/
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/conversations/1/end/ -ContentType "application/json" -Body '{"reason":"completed"}'
```
Verify by hand: each metric's `cost` equals the formula from doc 11, and the conversation's `total_cost` equals the sum of the three. Logging a turn after `end` must return 400.

## 7. Exercises
1. Add `?ended=true|false` filter to the list.
2. Reject a turn whose metrics don't contain exactly one `stt`, one `llm` and one `tts` entry.
3. Add `GET /api/conversations/<id>/transcript/` that returns plain text (`User: … / Bot: …`) — useful for LLM prompts and for QA review.
4. Privacy thought: transcripts contain personal data (names, phone numbers). Where would you add a retention rule (auto-delete after N days)? Write down one idea.

➡️ Next: [`13-module-pipeline-and-benchmarks.md`](13-module-pipeline-and-benchmarks.md)
