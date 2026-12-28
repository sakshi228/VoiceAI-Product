# 08 · Module: Analytics (no model!)

**App:** `analytics` · **Screens:** *Campaign Analytics*, *AI Performance & Usage Analytics*

## 1. Purpose

The two dashboards are **read-only**. They don't need new tables; they *summarise* the `Call` table. This module teaches the most valuable Django skill after models: **aggregation** — asking the database to count, average and group instead of looping in Python.

> Prerequisite: run `python manage.py seed_demo --calls 300` (module 06) so you have data to look at.

## 2. The two endpoints

| URL | Screen |
|---|---|
| `GET /api/analytics/campaigns/<id>/` | Campaign Analytics |
| `GET /api/analytics/ai-performance/?campaign=<id>&days=7` | AI Performance & Usage (both query params optional) |

### 2a. Campaign analytics — response shape (matches the wireframe boxes)

```json
{
  "campaign": {"id": 2, "name": "Demo Campaign"},
  "total_calls": 1000,
  "cost_per_call": 12.4,
  "avg_duration_seconds": 155,
  "leads": 186,
  "not_leads": 434,
  "picked_up": 620,
  "hung_up": 180,
  "pending_calls": 200,
  "failed_calls": 0,
  "conversion_percent": 30.0
}
```
Definitions (agree these with your team — they are *business rules*):
- **picked_up** = calls with status `completed`; **hung_up** = status `hung_up`.
- **conversion %** = `leads ÷ picked_up × 100` (the wireframe: 186 ÷ 620 = 30% ✔).
- **avg duration / cost per call** = averages over *answered* calls (completed + hung up), because pending calls have 0.

### 2b. AI performance — response shape

```json
{
  "avg_tokens_per_call": 1250,
  "avg_response_latency_sec": 1.8,
  "failed_calls": 25,
  "lead_generation_rate": 30.0,
  "latency_trend": [{"day": "2026-12-01", "avg_latency_ms": 1800.0}],
  "token_trend":   [{"day": "2026-12-01", "total_tokens": 54000}],
  "error_distribution": [{"error_type": "timeout", "count": 9}]
}
```
This feeds: 4 stat boxes + *AI Response Latency Trend* (line) + *AI Token Consumption Trend* (bars) + *Call Error Distribution* (donut).

## 3. Concepts you need

| Concept | Meaning | Example |
|---|---|---|
| `aggregate()` | One summary dict for the whole queryset | `qs.aggregate(total=Count("id"))` → `{"total": 7}` |
| `annotate()` | Add a computed column to **each row** | used in module 06 |
| `values("x").annotate(...)` | **GROUP BY x** — one output row per distinct x | calls per error type |
| `Count / Sum / Avg` | SQL aggregate functions | |
| `filter=Q(...)` inside an aggregate | Conditional aggregate | `Count("id", filter=Q(status="failed"))` |
| `TruncDate("started_at")` | Cuts a datetime down to its date → group per day | line charts |
| `Q` object | Reusable condition, can combine with `&`, `|`, `~` | |
| Don't divide by zero | `percent(part, whole)` helper returns 0 if `whole` is 0 | |

⚠️ **Gotcha:** an `annotate()` name can't equal a real field name on the model (`avg_latency_ms` is a field of `Call`, so name the aggregate `avg_latency`).

## 4. Your task

1. Create `analytics/views.py` with helpers `percent()` and `rounded()`.
2. `CampaignAnalyticsView` using **one** `aggregate()` call with conditional counts.
3. `AIPerformanceView`:
   - Read & validate `days` (default 7, clamp 1–90) and optional `campaign`.
   - One `aggregate()` for the 4 boxes.
   - Three grouped queries for the charts.
4. `analytics/urls.py`.
5. Compare your numbers to the Django admin (filter Calls by campaign and status).

## 5. Reference solution

<details>
<summary>views.py</summary>

```python
# FILE: analytics/views.py
from datetime import timedelta

from django.db.models import Avg, Count, Q, Sum
from django.db.models.functions import TruncDate
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status as http
from rest_framework.response import Response
from rest_framework.views import APIView

from calls.models import Call
from campaigns.models import Campaign


def percent(part, whole):
    return round(part * 100 / whole, 1) if whole else 0.0


def rounded(value, digits=2):
    return round(float(value), digits) if value is not None else 0.0


class CampaignAnalyticsView(APIView):
    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        answered = Q(status__in=[Call.Status.COMPLETED, Call.Status.HUNG_UP])

        agg = Call.objects.filter(campaign=campaign).aggregate(
            total=Count("id"),
            picked_up=Count("id", filter=Q(status=Call.Status.COMPLETED)),
            hung_up=Count("id", filter=Q(status=Call.Status.HUNG_UP)),
            pending=Count("id", filter=Q(status=Call.Status.PENDING)),
            failed=Count("id", filter=Q(status=Call.Status.FAILED)),
            leads=Count("id", filter=Q(is_lead=True)),
            not_leads=Count("id", filter=Q(is_lead=False)),
            avg_duration=Avg("duration_seconds", filter=answered),
            avg_cost=Avg("cost", filter=answered),
        )
        return Response({
            "campaign": {"id": campaign.id, "name": campaign.name},
            "total_calls": agg["total"],
            "cost_per_call": rounded(agg["avg_cost"]),
            "avg_duration_seconds": round(agg["avg_duration"] or 0),
            "leads": agg["leads"],
            "not_leads": agg["not_leads"],
            "picked_up": agg["picked_up"],
            "hung_up": agg["hung_up"],
            "pending_calls": agg["pending"],
            "failed_calls": agg["failed"],
            "conversion_percent": percent(agg["leads"], agg["picked_up"]),
        })


class AIPerformanceView(APIView):
    def get(self, request):
        try:
            days = int(request.query_params.get("days", 7))
        except ValueError:
            return Response({"days": ["Must be a whole number."]}, status=http.HTTP_400_BAD_REQUEST)
        days = max(1, min(days, 90))

        calls = Call.objects.exclude(status=Call.Status.PENDING).filter(
            started_at__gte=timezone.now() - timedelta(days=days)
        )
        campaign_id = request.query_params.get("campaign")
        if campaign_id:
            calls = calls.filter(campaign_id=campaign_id)

        agg = calls.aggregate(
            avg_tokens=Avg("tokens_used"),
            avg_latency=Avg("avg_latency_ms"),
            failed=Count("id", filter=Q(status=Call.Status.FAILED)),
            leads=Count("id", filter=Q(is_lead=True)),
            picked_up=Count("id", filter=Q(status=Call.Status.COMPLETED)),
        )

        latency_trend = (
            calls.exclude(avg_latency_ms=None)
            .annotate(day=TruncDate("started_at"))
            .values("day")
            .annotate(avg_latency=Avg("avg_latency_ms"))
            .order_by("day")
        )
        token_trend = (
            calls.annotate(day=TruncDate("started_at"))
            .values("day")
            .annotate(total_tokens=Sum("tokens_used"))
            .order_by("day")
        )
        errors = (
            calls.filter(status=Call.Status.FAILED)
            .exclude(error_type="")
            .values("error_type")
            .annotate(count=Count("id"))
            .order_by("-count")
        )

        return Response({
            "days": days,
            "avg_tokens_per_call": round(agg["avg_tokens"] or 0),
            "avg_response_latency_sec": rounded((agg["avg_latency"] or 0) / 1000, 2),
            "failed_calls": agg["failed"],
            "lead_generation_rate": percent(agg["leads"], agg["picked_up"]),
            "latency_trend": [{"day": r["day"], "avg_latency_ms": round(r["avg_latency"])} for r in latency_trend],
            "token_trend": [{"day": r["day"], "total_tokens": r["total_tokens"]} for r in token_trend],
            "error_distribution": list(errors),
        })
```
</details>

<details>
<summary>urls.py</summary>

```python
# FILE: analytics/urls.py
from django.urls import path

from .views import AIPerformanceView, CampaignAnalyticsView

urlpatterns = [
    path("campaigns/<int:campaign_id>/", CampaignAnalyticsView.as_view()),
    path("ai-performance/", AIPerformanceView.as_view()),
]
```
</details>

## 6. Test it

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/analytics/campaigns/2/
Invoke-RestMethod "http://127.0.0.1:8000/api/analytics/ai-performance/?days=7"
Invoke-RestMethod "http://127.0.0.1:8000/api/analytics/ai-performance/?campaign=2&days=abc"   # expect 400
```
Sanity checks: `picked_up + hung_up + pending + failed == total_calls`; error counts add up to `failed_calls`.

## 7. Exercises
1. Return `avg_duration_display`: `"2 min 35 sec"` (use `divmod(seconds, 60)`).
2. Add a `?campaign=` filter to nothing else — instead add `GET /api/analytics/overview/` with totals across all campaigns.
3. Add `calls_per_day` (Count grouped by `TruncDate`) and think about which chart would use it.
4. Time zones: `TruncDate` uses the current time zone (UTC now). Where in `settings.py` would you change it to `Asia/Kolkata`?

➡️ Next: [`09-api-reference.md`](09-api-reference.md)
