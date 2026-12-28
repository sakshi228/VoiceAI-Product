# 05 · Module: CallSchedule

**App:** `campaigns` · **Wizard step:** 5 ("View Contact List Scheduling" → *Call Schedule (50 Contacts Selected)*)

## 1. Purpose

Between the start and end date, the bot should not call everyone on day 1. The **schedule** is a list of days; each day says *how many contacts to dial*, and the user can **enable/disable** individual days (e.g. skip a holiday). The wireframe table has exactly these columns: **Date · Contact to Dial · Enable / Disable**.

When the user reaches step 5, the frontend asks the backend to **generate** the schedule from the contacts + dates. Then the user toggles days and presses **Submit** (launch — built in module 06).

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `campaign` | `ForeignKey(Campaign, CASCADE, related_name="schedule")` | Which campaign |
| `date` | `DateField()` | One row per day |
| `contacts_to_dial` | `PositiveIntegerField(default=0)` | How many contacts that day |
| `is_enabled` | `BooleanField(default=True)` | The Enable/Disable toggle |

Constraint: one row per `(campaign, date)`.

## 3. The algorithm (the interesting part)

Spread contacts as evenly as possible over the days.

- `total = number of contacts`, `days = campaign.days`
- `base, extra = divmod(total, days)` → every day gets `base`; the first `extra` days get 1 more.
- Example: 50 contacts over 15 days → `divmod(50, 15) = (3, 5)` → first 5 days dial 4, the other 10 days dial 3. Check: `5×4 + 10×3 = 50` ✔

Keep this in `campaigns/services.py` as `generate_schedule(campaign)` so you can unit test it without HTTP.

## 4. Concepts you need

- **`divmod(a, b)`** → `(a // b, a % b)`.
- **`timedelta(days=i)`**: add days to a date → `start_date + timedelta(days=i)`.
- **`generics.UpdateAPIView`**: ready-made "update one row" view (we restrict it to PATCH).
- **Idempotent regenerate**: delete old rows, insert new ones, in one `transaction.atomic()`.
- **Why `read_only` on `date`**: the date belongs to the plan. `contacts_to_dial` is editable (the + / − buttons on step 5), but validate it: a whole number ≥ 0, and refuse launch / reschedule unless all the days' numbers add up exactly to the campaign's contacts.

## 5. Your task

1. Model → migrate → admin.
2. `CallScheduleSerializer`.
3. `generate_schedule(campaign)` in `services.py`; raise `ValueError` if dates are missing.
4. `ScheduleView` (APIView) at `/<id>/schedule/`:
   - `GET` → `{"contacts_selected": 50, "rows": [...]}`
   - `POST` → (re)generate, only for draft campaigns, returns same shape with 201.
5. `ScheduleRowView` (UpdateAPIView, PATCH only) at `/schedule/<row_id>/`.
6. URLs.

## 6. Reference solution

<details>
<summary>models.py (append)</summary>

```python
# APPEND: campaigns/models.py
class CallSchedule(models.Model):
    campaign = models.ForeignKey(Campaign, on_delete=models.CASCADE, related_name="schedule")
    date = models.DateField()
    contacts_to_dial = models.PositiveIntegerField(default=0)
    is_enabled = models.BooleanField(default=True)

    class Meta:
        ordering = ["date"]
        constraints = [
            models.UniqueConstraint(fields=["campaign", "date"], name="unique_schedule_day"),
        ]

    def __str__(self):
        return f"{self.campaign.name} · {self.date} · {self.contacts_to_dial}"
```
</details>

<details>
<summary>admin.py (append)</summary>

```python
# APPEND: campaigns/admin.py
from .models import CallSchedule


@admin.register(CallSchedule)
class CallScheduleAdmin(admin.ModelAdmin):
    list_display = ("campaign", "date", "contacts_to_dial", "is_enabled")
    list_filter = ("is_enabled", "campaign")
```
</details>

<details>
<summary>services.py (append)</summary>

```python
# APPEND: campaigns/services.py
from datetime import timedelta

from django.db import transaction

from .models import CallSchedule


def generate_schedule(campaign):
    """Spread the campaign's contacts evenly over its days. Replaces any old schedule."""
    days = campaign.days
    if not days:
        raise ValueError("Set a start date and end date before creating a schedule.")

    total = campaign.contacts.count()
    base, extra = divmod(total, days)

    rows = [
        CallSchedule(
            campaign=campaign,
            date=campaign.start_date + timedelta(days=i),
            contacts_to_dial=base + (1 if i < extra else 0),
        )
        for i in range(days)
    ]
    with transaction.atomic():
        campaign.schedule.all().delete()
        CallSchedule.objects.bulk_create(rows)
    return rows
```
</details>

<details>
<summary>serializers.py (append)</summary>

```python
# APPEND: campaigns/serializers.py
from .models import CallSchedule


class CallScheduleSerializer(serializers.ModelSerializer):
    class Meta:
        model = CallSchedule
        fields = ["id", "date", "contacts_to_dial", "is_enabled"]
        read_only_fields = ["date", "contacts_to_dial"]
```
</details>

<details>
<summary>views.py (append)</summary>

```python
# APPEND: campaigns/views.py
from rest_framework import generics

from .models import CallSchedule
from .serializers import CallScheduleSerializer
from .services import generate_schedule


class ScheduleView(APIView):
    @staticmethod
    def _payload(campaign):
        return {
            "contacts_selected": campaign.contacts.count(),
            "rows": CallScheduleSerializer(campaign.schedule.all(), many=True).data,
        }

    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        return Response(self._payload(campaign))

    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        if campaign.status != Campaign.Status.DRAFT:
            return Response({"detail": "Only draft campaigns can be rescheduled."},
                            status=http.HTTP_400_BAD_REQUEST)
        try:
            generate_schedule(campaign)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=http.HTTP_400_BAD_REQUEST)
        return Response(self._payload(campaign), status=http.HTTP_201_CREATED)


class ScheduleRowView(generics.UpdateAPIView):
    """PATCH /schedule/<row_id>/  {"is_enabled": false}"""
    queryset = CallSchedule.objects.all()
    serializer_class = CallScheduleSerializer
    http_method_names = ["patch"]
```
</details>

<details>
<summary>urls.py (replace whole file)</summary>

```python
# FILE: campaigns/urls.py
from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import (
    CampaignScriptView,
    CampaignViewSet,
    ContactListView,
    ContactUploadView,
    ScheduleRowView,
    ScheduleView,
    PersonaPrepareView,
    PersonaStatusView,
    TestPersonaView,
    contacts_template,
)

router = SimpleRouter()
router.register("", CampaignViewSet, basename="campaign")

urlpatterns = [
    path("contacts-template/", contacts_template),
    path("schedule/<int:pk>/", ScheduleRowView.as_view()),
    path("<int:campaign_id>/script/", CampaignScriptView.as_view()),
    path("<int:campaign_id>/test-persona/", TestPersonaView.as_view()),
    path("<int:campaign_id>/persona/prepare/", PersonaPrepareView.as_view()),
    path("<int:campaign_id>/persona/status/", PersonaStatusView.as_view()),
    path("<int:campaign_id>/contacts/", ContactListView.as_view()),
    path("<int:campaign_id>/contacts/upload/", ContactUploadView.as_view()),
    path("<int:campaign_id>/schedule/", ScheduleView.as_view()),
] + router.urls
```
</details>

## 7. Test it

```powershell
# campaign 1 needs start/end date + uploaded contacts first
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/campaigns/1/schedule/
Invoke-RestMethod http://127.0.0.1:8000/api/campaigns/1/schedule/
# disable the first row (use a real row id from the output)
Invoke-RestMethod -Method Patch -Uri http://127.0.0.1:8000/api/campaigns/schedule/1/ -ContentType "application/json" -Body '{"is_enabled":false}'
```
Verify the `contacts_to_dial` values add up to `contacts_selected`.

## 8. Exercises
1. Skip Sundays when generating (`date.weekday() == 6`).
2. Allow editing `contacts_to_dial` (remove from `read_only_fields`) and validate the sum doesn't exceed total contacts.
3. Write a unit test: 50 contacts / 15 days → first row 4, last row 3, sum 50.

➡️ Next: [`06-module-call.md`](06-module-call.md)
