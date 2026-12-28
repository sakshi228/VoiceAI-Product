# 02 · Module: Campaign

**App:** `campaigns` · **Wizard steps:** 1 (name), 3 (dates), 4 (dialer) · **Screen:** Campaign list

This is your **first full module**, so it explains the pattern in the most detail. Every later module repeats it.

## 1. Purpose

A `Campaign` is the central object. Everything else (script, contacts, schedule, calls) hangs off it. The 5-step wizard simply **fills in a Campaign one piece at a time**, so a campaign starts life as a `draft` and becomes `scheduled` when the user clicks Submit on step 5.

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `name` | `CharField(max_length=200)` | Step 1: "What are we calling this campaign?" |
| `status` | `CharField(choices=Status.choices, default="draft")` | draft → scheduled → running → completed |
| `dialer` | `CharField(choices=Dialer.choices, blank=True)` | Step 4. Empty until chosen, so `blank=True` |
| `start_date` | `DateField(null=True, blank=True)` | Step 3. Unknown until user picks |
| `end_date` | `DateField(null=True, blank=True)` | Step 3 |
| `start_time` | `TimeField(null=True, blank=True)` | Step 3: calling starts at this time each day |
| `end_time` | `TimeField(null=True, blank=True)` | Step 3: no new calls after this time |
| `created_at` | `DateTimeField(auto_now_add=True)` | Set once, automatically |
| `updated_at` | `DateTimeField(auto_now=True)` | Updated on every save |

Extra pieces on the model:
- `class Status(models.TextChoices)` – the allowed status values.
- `class Dialer(models.TextChoices)` – `browser`, `twilio`, `dialmio` (the three buttons in step 4).
- `class Meta: ordering = ["-created_at"]` – newest first.
- `__str__` – returns the name.
- `days` property – number of days between start and end (wireframe column "No of Days").

## 3. Concepts you need

- **`null` vs `blank`**: `null=True` → the *database* may store NULL. `blank=True` → *forms/serializers* may leave it empty. For dates you need both. For text fields use `blank=True` only (empty string, not NULL).
- **`TextChoices`**: `DRAFT = "draft", "Draft"` → first value is stored in the DB, second is the human label.
- **`auto_now_add`** vs **`auto_now`**: set on creation only vs on every save.
- **Property**: a method used like an attribute (`campaign.days`), not stored in DB.
- **ModelSerializer**: builds validation + JSON conversion from your model. You list `fields`.
- **ModelViewSet**: one class → list, create, retrieve, update, partial_update, destroy.
- **SimpleRouter**: turns a ViewSet into URLs automatically.

## 4. Your task (do in this order)

1. Write `Campaign` in `campaigns/models.py`.
2. `python manage.py makemigrations campaigns` → read the generated file in `campaigns/migrations/`. Then `python manage.py migrate`.
3. Register in `campaigns/admin.py`; open `/admin/`, add a campaign by hand.
4. Create `campaigns/serializers.py` with `CampaignSerializer`.
   - `status` and `created_at` must be **read-only** (clients can't set status directly).
   - Include `days` (read-only).
   - Add validation: **`end_date` must not be before `start_date`**.
5. Write `CampaignViewSet` in `campaigns/views.py`.
6. Wire it in `campaigns/urls.py` using a router.
7. Test (section 6).

## 5. Reference solution (try first!)

<details>
<summary>models.py</summary>

```python
# FILE: campaigns/models.py
from django.db import models


class Campaign(models.Model):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SCHEDULED = "scheduled", "Scheduled"
        RUNNING = "running", "Running"
        COMPLETED = "completed", "Completed"

    class Dialer(models.TextChoices):
        BROWSER = "browser", "Live in browser"
        TWILIO = "twilio", "Twilio"
        DIALMIO = "dialmio", "Dialmio"

    name = models.CharField(max_length=200)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.DRAFT)
    dialer = models.CharField(max_length=20, choices=Dialer.choices, blank=True)
    start_date = models.DateField(null=True, blank=True)
    end_date = models.DateField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return self.name

    @property
    def days(self):
        """Number of days the campaign runs (inclusive). None until dates are set."""
        if self.start_date and self.end_date:
            return (self.end_date - self.start_date).days + 1
        return None
```
</details>

<details>
<summary>admin.py</summary>

```python
# FILE: campaigns/admin.py
from django.contrib import admin

from .models import Campaign


@admin.register(Campaign)
class CampaignAdmin(admin.ModelAdmin):
    list_display = ("name", "status", "dialer", "start_date", "end_date", "created_at")
    list_filter = ("status", "dialer")
    search_fields = ("name",)
```
</details>

<details>
<summary>serializers.py</summary>

```python
# FILE: campaigns/serializers.py
from rest_framework import serializers

from .models import Campaign


class CampaignSerializer(serializers.ModelSerializer):
    days = serializers.IntegerField(read_only=True)

    class Meta:
        model = Campaign
        fields = ["id", "name", "status", "dialer", "start_date", "end_date", "days", "created_at"]
        read_only_fields = ["status", "created_at"]

    def validate(self, attrs):
        # On PATCH only some fields arrive, so fall back to the saved values.
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        if start and end and end < start:
            raise serializers.ValidationError({"end_date": "End date must be on or after the start date."})
        return attrs
```
</details>

<details>
<summary>views.py</summary>

```python
# FILE: campaigns/views.py
from rest_framework import viewsets

from .models import Campaign
from .serializers import CampaignSerializer


class CampaignViewSet(viewsets.ModelViewSet):
    queryset = Campaign.objects.all()
    serializer_class = CampaignSerializer
```
</details>

<details>
<summary>urls.py</summary>

```python
# FILE: campaigns/urls.py
from rest_framework.routers import SimpleRouter

from .views import CampaignViewSet

router = SimpleRouter()
router.register("", CampaignViewSet, basename="campaign")

urlpatterns = router.urls
```
</details>

## 6. Test it

Start the server, then (PowerShell):

```powershell
# create
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/campaigns/ -ContentType "application/json" -Body '{"name":"Insurance Lead Generation"}'
# list
Invoke-RestMethod http://127.0.0.1:8000/api/campaigns/
# update only dates (PATCH = partial update)
Invoke-RestMethod -Method Patch -Uri http://127.0.0.1:8000/api/campaigns/1/ -ContentType "application/json" -Body '{"start_date":"2026-12-10","end_date":"2026-12-24","dialer":"twilio"}'
# should FAIL with 400 (end before start)
Invoke-RestMethod -Method Patch -Uri http://127.0.0.1:8000/api/campaigns/1/ -ContentType "application/json" -Body '{"end_date":"2026-12-01"}'
```

Easier: open http://127.0.0.1:8000/api/campaigns/ in the browser — DRF shows a form you can use.

**Expected list shape** (pagination wraps results: 10 per page by default, `?page_size=20` up to 100 — set up in `config/pagination.py`):
```json
{ "count": 1, "next": null, "previous": null,
  "results": [ { "id": 1, "name": "...", "status": "draft", "days": 15, ... } ] }
```
So React reads `data.results`.

### What the URLs became
| Method | URL | Action |
|---|---|---|
| GET | `/api/campaigns/` | list |
| POST | `/api/campaigns/` | create |
| GET | `/api/campaigns/1/` | retrieve |
| PUT / PATCH | `/api/campaigns/1/` | update / partial update |
| DELETE | `/api/campaigns/1/` | delete |

### Calling hours (`start_time` / `end_time`)
Step 3 also asks for a **start time** and an **end time**. Calls are placed only inside that window, on every switched-on day from `start_date` to `end_date` (the dialer in [14](14-module-concurrency.md) checks it).

```python
# campaigns/models.py  (add under end_date, then makemigrations + migrate)
    start_time = models.TimeField(null=True, blank=True)
    end_time = models.TimeField(null=True, blank=True)

    def in_calling_hours(self, when=None):
        """True when `when` (default: now, local time) is a calling day inside the calling hours."""
        from django.utils import timezone
        when = timezone.localtime(when)
        if not (self.start_date and self.end_date and self.start_time and self.end_time):
            return False
        return self.start_date <= when.date() <= self.end_date and self.start_time <= when.time() < self.end_time
```

In `CampaignSerializer`: add `"start_time", "end_time"` to `fields`, and in `validate`:

```python
        st = attrs.get("start_time", getattr(self.instance, "start_time", None))
        et = attrs.get("end_time", getattr(self.instance, "end_time", None))
        if st and et and et <= st:
            raise serializers.ValidationError({"end_time": "End time must be after the start time."})
```

DRF reads and writes `TimeField` as `"HH:MM:SS"` and also accepts `"HH:MM"`, which is what the React time inputs send. The launch check (doc 06) must also refuse a campaign without both times: `"Choose the calling start and end time (step 3)."`

## 7. Exercises
1. Add `validate_name` that strips whitespace and rejects names shorter than 3 characters.
2. Add `?status=draft` filtering: override `get_queryset` and read `self.request.query_params.get("status")`.
3. Add `?search=loan` (hint: `name__icontains`).
4. Make `name` unique per day? (Think: is that a good rule? Discuss with your team.)

> 🔁 **Come back later:** after module 06 (`Call`) you will upgrade the list endpoint to include *No of Calls, Avg duration, Leads* using annotations.

➡️ Next: [`03-module-script.md`](03-module-script.md)
