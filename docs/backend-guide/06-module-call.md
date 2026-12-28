# 06 · Module: Call (+ Launch + richer Campaign list)

**App:** `calls` · **Wizard step:** 5 → *Submit* · **Screens:** Campaign list, Analytics (data source)

## 1. Purpose

`Call` is the **most important table in the analytics**. One row = one call attempt to one contact. *Every number on the two analytics screens is calculated from these rows* (see doc 01).

In this module you will:
1. Build the `Call` model + a read/write API.
2. Build the **launch** endpoint (wizard Submit) that creates one `pending` Call per contact.
3. Create a **seed command** that fills the database with realistic fake calls so you can develop analytics before any real dialer exists.
4. Upgrade the campaign list to show *No of Calls, Avg duration, Leads*.

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `campaign` | `ForeignKey(Campaign, CASCADE, related_name="calls")` | Which campaign |
| `contact` | `ForeignKey(Contact, CASCADE, related_name="calls")` | Who was called |
| `status` | `CharField(choices, default="pending")` | pending / completed / hung_up / failed |
| `is_lead` | `BooleanField(null=True, blank=True)` | `True`=lead, `False`=not lead, `NULL`=unknown (not answered yet). **Three states** → needs `null=True` |
| `duration_seconds` | `PositiveIntegerField(default=0)` | Avg duration |
| `cost` | `DecimalField(max_digits=8, decimal_places=2, default=0)` | Money → **Decimal, never float** |
| `tokens_used` | `PositiveIntegerField(default=0)` | LLM tokens (AI Performance) |
| `avg_latency_ms` | `PositiveIntegerField(null=True, blank=True)` | Response latency in milliseconds |
| `error_type` | `CharField(choices, blank=True)` | Only for failed calls (Error Distribution donut) |
| `transcript` | `TextField(blank=True)` | The conversation text |
| `started_at` | `DateTimeField(null=True, blank=True)` | When it was dialled; NULL while pending |
| `scheduled_for` | `DateField(null=True, blank=True)` | The **planned** day, taken from the campaign's schedule at launch / reschedule. NULL = its day was switched off. The Campaign Detail page shows it as "when it will happen" |
| `created_at` | `DateTimeField(auto_now_add=True)` | |

Status meaning (mapped to wireframe): `completed` = **Picked Up**, `hung_up` = **Hung Up**, `pending` = **Pending Call**, `failed` = **Failed Calls**.

Also add `Meta.indexes = [Index(fields=["campaign","status"])]`: analytics always filters by those, so an index makes them fast.

## 3. Concepts you need

- **Importing across apps**: `from campaigns.models import Campaign, Contact`.
- **Circular imports**: `campaigns.services.launch_campaign` needs `Call`, and `calls.models` imports `campaigns.models`. To avoid a loop, import `Call` *inside the function*.
- **`DecimalField`** and why not float (`0.1 + 0.2 != 0.3` in float).
- **`select_related("contact")`**: join the contact in the same query → avoids the N+1 query problem when listing calls.
- **`QuerySet.filter(...)` from query params**: `request.query_params.get("campaign")`.
- **Custom exception** (`LaunchError`) to carry a *list of problems* back to the view.
- **`save(update_fields=[...])`**: saves only those columns. ⚠️ `auto_now` fields (like `updated_at`) are only refreshed if you include them in `update_fields`.
- **Management command**: a script run as `python manage.py <name>`.
- **Aggregation with `annotate`** (Count/Avg with `filter=Q(...)`) — used in section 7.

## 4. Your task, part A — the Call model and API

1. `calls/models.py` → `Call` (with `Status` and `ErrorType` choices) → `makemigrations calls` → `migrate`.
2. Admin.
3. `calls/serializers.py` → `CallSerializer` (add read-only `contact_name`, `contact_phone` via `source=`).
4. `CallViewSet` (ModelViewSet) with `get_queryset` that supports `?campaign=<id>` and `?status=<value>`.
5. URLs with a router.

## 5. Your task, part B — launch

6. In `campaigns/services.py` write `launch_campaign(campaign)`:
   - Check: draft, has script, has contacts, dialer chosen, dates set, at least one enabled schedule day.
   - If any check fails raise `LaunchError(problems_list)`.
   - Otherwise (in a transaction) create a pending `Call` per contact and set status to `scheduled`.
7. `LaunchView` at `POST /api/campaigns/<id>/launch/`.

## 6. Your task, part C — seed command

8. `calls/management/commands/seed_demo.py` (create the folders **and** an empty `__init__.py` in `management/` and `commands/`).

## 7. Your task, part D — richer campaign list

9. Annotate the campaign queryset with `total_calls, completed_calls, pending_calls, lead_count, avg_duration_seconds` and use a second serializer for `list`.

## 8. Reference solution

<details>
<summary>calls/models.py</summary>

```python
# FILE: calls/models.py
from django.db import models

from campaigns.models import Campaign, Contact


class Call(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        COMPLETED = "completed", "Completed (picked up)"
        HUNG_UP = "hung_up", "Hung up"
        FAILED = "failed", "Failed"

    class ErrorType(models.TextChoices):
        NO_ANSWER = "no_answer", "No answer"
        INVALID_NUMBER = "invalid_number", "Invalid number"
        NETWORK = "network", "Network error"
        TIMEOUT = "timeout", "Timeout"
        STT_ERROR = "stt_error", "Speech-to-text error"
        TTS_ERROR = "tts_error", "Text-to-speech error"
        LLM_ERROR = "llm_error", "LLM error"

    campaign = models.ForeignKey(Campaign, on_delete=models.CASCADE, related_name="calls")
    contact = models.ForeignKey(Contact, on_delete=models.CASCADE, related_name="calls")
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    is_lead = models.BooleanField(null=True, blank=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    cost = models.DecimalField(max_digits=8, decimal_places=2, default=0)
    tokens_used = models.PositiveIntegerField(default=0)
    avg_latency_ms = models.PositiveIntegerField(null=True, blank=True)
    error_type = models.CharField(max_length=20, choices=ErrorType.choices, blank=True)
    transcript = models.TextField(blank=True)
    started_at = models.DateTimeField(null=True, blank=True)
    scheduled_for = models.DateField(null=True, blank=True)  # planned day, from the schedule
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["campaign", "status"])]

    def __str__(self):
        return f"Call #{self.pk} · {self.campaign.name} · {self.status}"
```
</details>

<details>
<summary>calls/admin.py</summary>

```python
# FILE: calls/admin.py
from django.contrib import admin

from .models import Call


@admin.register(Call)
class CallAdmin(admin.ModelAdmin):
    list_display = ("id", "campaign", "contact", "status", "is_lead", "duration_seconds", "cost")
    list_filter = ("status", "is_lead", "campaign")
```
</details>

<details>
<summary>calls/serializers.py</summary>

```python
# FILE: calls/serializers.py
from rest_framework import serializers

from .models import Call


class CallSerializer(serializers.ModelSerializer):
    contact_name = serializers.CharField(source="contact.name", read_only=True)
    contact_phone = serializers.CharField(source="contact.phone", read_only=True)

    class Meta:
        model = Call
        fields = [
            "id", "campaign", "contact", "contact_name", "contact_phone", "status", "is_lead",
            "duration_seconds", "cost", "tokens_used", "avg_latency_ms", "error_type",
            "transcript", "started_at", "scheduled_for", "created_at",
        ]
        read_only_fields = ["created_at"]
```
</details>

<details>
<summary>calls/views.py</summary>

```python
# FILE: calls/views.py
from django.db.models import F
from django.db.models.functions import Coalesce, TruncDate
from rest_framework import viewsets

from .models import Call
from .serializers import CallSerializer


class CallViewSet(viewsets.ModelViewSet):
    serializer_class = CallSerializer

    def get_queryset(self):
        # "when" = the day it happened (dialled) or the day it is planned for -> list in time order
        qs = Call.objects.select_related("contact").annotate(
            when=Coalesce(TruncDate("started_at"), "scheduled_for")
        ).order_by(F("when").asc(nulls_last=True), "id")
        campaign = self.request.query_params.get("campaign")
        status = self.request.query_params.get("status")
        if campaign:
            qs = qs.filter(campaign_id=campaign)
        if status:
            qs = qs.filter(status=status)
        return qs
```
</details>

<details>
<summary>calls/urls.py</summary>

```python
# FILE: calls/urls.py
from rest_framework.routers import SimpleRouter

from .views import CallViewSet

router = SimpleRouter()
router.register("", CallViewSet, basename="call")

urlpatterns = router.urls
```
</details>

<details>
<summary>campaigns/services.py (append) — launch</summary>

```python
# APPEND: campaigns/services.py
from .models import Campaign, CampaignScript


class LaunchError(Exception):
    """Raised when a campaign is not ready to launch. `problems` is a list of messages."""

    def __init__(self, problems):
        super().__init__("; ".join(problems))
        self.problems = problems


def assign_call_dates(campaign):
    """Give every pending call its planned day: walk the ENABLED schedule days in order and hand
    each day `contacts_to_dial` calls. Calls left over (their day was switched off) get no date."""
    from calls.models import Call  # imported here to avoid a circular import

    pending = list(
        Call.objects.filter(campaign=campaign, status=Call.Status.PENDING).order_by("id").values_list("id", flat=True)
    )
    Call.objects.filter(id__in=pending).update(scheduled_for=None)
    position = 0
    for day in campaign.schedule.filter(is_enabled=True).order_by("date"):
        ids = pending[position:position + day.contacts_to_dial]
        if ids:
            Call.objects.filter(id__in=ids).update(scheduled_for=day.date)
        position += day.contacts_to_dial


def launch_campaign(campaign):
    from calls.models import Call  # imported here to avoid a circular import

    problems = []
    if campaign.status != Campaign.Status.DRAFT:
        problems.append("Campaign has already been launched.")
    if not CampaignScript.objects.filter(campaign=campaign).exists():
        problems.append("Upload a conversation script (step 2).")
    if not campaign.contacts.exists():
        problems.append("Upload contacts (step 3).")
    if not (campaign.start_date and campaign.end_date):
        problems.append("Choose start and end dates (step 3).")
    if not campaign.dialer:
        problems.append("Select a dialer (step 4).")
    if not campaign.schedule.filter(is_enabled=True).exists():
        problems.append("Generate the schedule and enable at least one day (step 5).")
    if problems:
        raise LaunchError(problems)

    with transaction.atomic():
        Call.objects.bulk_create([Call(campaign=campaign, contact=c) for c in campaign.contacts.all()])
        assign_call_dates(campaign)
        campaign.status = Campaign.Status.SCHEDULED
        campaign.save(update_fields=["status", "updated_at"])
    return campaign
```
</details>

<details>
<summary>campaigns/views.py (append) — LaunchView</summary>

```python
# APPEND: campaigns/views.py
from .services import LaunchError, launch_campaign


class LaunchView(APIView):
    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        try:
            launch_campaign(campaign)
        except LaunchError as exc:
            return Response({"problems": exc.problems}, status=http.HTTP_400_BAD_REQUEST)
        return Response(CampaignSerializer(campaign).data)
```
</details>

<details>
<summary>campaigns/urls.py (replace whole file)</summary>

```python
# FILE: campaigns/urls.py
from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import (
    CampaignScriptView,
    CampaignViewSet,
    ContactListView,
    ContactUploadView,
    LaunchView,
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
    path("<int:campaign_id>/launch/", LaunchView.as_view()),
] + router.urls
```
</details>

<details>
<summary>calls/management/commands/seed_demo.py</summary>

```python
# FILE: calls/management/__init__.py
```

```python
# FILE: calls/management/commands/__init__.py
```

```python
# FILE: calls/management/commands/seed_demo.py
import random
from datetime import timedelta
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.utils import timezone

from calls.models import Call
from campaigns.models import Campaign, Contact


class Command(BaseCommand):
    help = "Create a demo campaign with fake contacts and calls so the analytics have data."

    def add_arguments(self, parser):
        parser.add_argument("--calls", type=int, default=200, help="how many calls to create")

    def handle(self, *args, **options):
        n = options["calls"]
        today = timezone.localdate()
        campaign = Campaign.objects.create(
            name="Demo Campaign",
            status=Campaign.Status.RUNNING,
            dialer=Campaign.Dialer.TWILIO,
            start_date=today - timedelta(days=6),
            end_date=today + timedelta(days=8),
        )
        contacts = Contact.objects.bulk_create(
            [Contact(campaign=campaign, name=f"Person {i}", phone=f"+9190000{i:05d}") for i in range(n)]
        )

        calls = []
        for contact in contacts:
            call = Call(campaign=campaign, contact=contact)
            roll = random.random()
            if roll < 0.20:
                call.status = Call.Status.PENDING
            elif roll < 0.28:
                call.status = Call.Status.FAILED
                call.error_type = random.choice(Call.ErrorType.values)
            elif roll < 0.42:
                call.status = Call.Status.HUNG_UP
                call.duration_seconds = random.randint(3, 20)
            else:
                call.status = Call.Status.COMPLETED
                call.duration_seconds = random.randint(60, 240)
                call.is_lead = random.random() < 0.30

            if call.status != Call.Status.PENDING:
                call.started_at = timezone.now() - timedelta(days=random.randint(0, 6), hours=random.randint(0, 23))
                call.tokens_used = random.randint(300, 2200) if call.status != Call.Status.FAILED else 0
                call.avg_latency_ms = random.randint(900, 2800)
                call.cost = Decimal(call.duration_seconds) * Decimal("0.08")
            calls.append(call)

        Call.objects.bulk_create(calls)
        self.stdout.write(self.style.SUCCESS(f"Created campaign #{campaign.pk} with {len(calls)} calls."))
```
</details>

<details>
<summary>campaigns/serializers.py (append) — list serializer</summary>

```python
# APPEND: campaigns/serializers.py
class CampaignListSerializer(CampaignSerializer):
    """Used only for the list screen; the extra numbers come from annotate() in the view."""

    total_calls = serializers.IntegerField(read_only=True)
    completed_calls = serializers.IntegerField(read_only=True)
    pending_calls = serializers.IntegerField(read_only=True)
    lead_count = serializers.IntegerField(read_only=True)
    avg_duration_seconds = serializers.FloatField(read_only=True)

    class Meta(CampaignSerializer.Meta):
        fields = CampaignSerializer.Meta.fields + [
            "total_calls", "completed_calls", "pending_calls", "lead_count", "avg_duration_seconds",
        ]
```
</details>

<details>
<summary>campaigns/views.py — REPLACE the CampaignViewSet class with this</summary>

```python
# REPLACE-CLASS: campaigns/views.py CampaignViewSet
from django.db.models import Avg, Count, Q

from .serializers import CampaignListSerializer


class CampaignViewSet(viewsets.ModelViewSet):
    def get_queryset(self):
        qs = Campaign.objects.annotate(
            total_calls=Count("calls"),
            completed_calls=Count("calls", filter=Q(calls__status="completed")),
            pending_calls=Count("calls", filter=Q(calls__status="pending")),
            lead_count=Count("calls", filter=Q(calls__is_lead=True)),
            avg_duration_seconds=Avg("calls__duration_seconds", filter=Q(calls__status="completed")),
        )
        search = self.request.query_params.get("search", "").strip()  # ?search=loan (Schedule tab search bar)
        if search:
            qs = qs.filter(name__icontains=search)
        status = self.request.query_params.get("status")  # ?status=scheduled feeds the Schedule tab
        if status:
            qs = qs.filter(status=status)
            if status == Campaign.Status.SCHEDULED:
                return qs.order_by("start_date", "id")  # soonest first
        return qs.order_by("-created_at")  # annotate+aggregate drops Meta.ordering, so order explicitly

    def get_serializer_class(self):
        return CampaignListSerializer if self.action == "list" else CampaignSerializer
```
</details>

How it works: `Campaign.objects.annotate(total_calls=Count("calls"))` asks the database to attach a computed column to every campaign row. `Count("calls", filter=Q(...))` is a *conditional* count — the SQL equivalent of `COUNT(*) FILTER (WHERE status='completed')`. **Why `.order_by(...)`?** Annotating with aggregates groups rows in SQL, and Django then ignores `Meta.ordering`; without an explicit order, pagination warns and may show rows in inconsistent order.

A `read_only` serializer field is simply skipped if the attribute is missing (e.g. right after `create`), so the same serializer is safe everywhere.

## 8b. Your task, part E — reschedule ("Schedule it early")

The **Schedule** tab lists campaigns that are `scheduled` (launched, but not calling yet), soonest first, via `GET /api/campaigns/?status=scheduled&search=loan&page_size=20&page=1` (the filters are in the `CampaignViewSet` above):

| Query param | Does | Where |
|---|---|---|
| `status` | only campaigns in that state | `get_queryset` |
| `search` | name contains the text, ignoring case (`name__icontains`) | `get_queryset` |
| `page`, `page_size` | which page, and 10 / 20 / 50 / 100 rows per page (max 100) | `config/pagination.py`, already set up in `settings.py` |

> Why search on the **server** and not in the browser? The browser only has the current page. Filtering there would miss matches on page 2. `icontains` runs in the database across all rows. Its **"Schedule it early?"** button opens the wizard's scheduling step for that campaign, where the user picks new dates, previews the spread, switches days off, and launches again.

The normal path can't do this: `POST …/schedule/` and `POST …/launch/` only accept **draft** campaigns (on purpose: they create the calls). So add one endpoint that does the whole change in one transaction:

```
POST /api/campaigns/<id>/reschedule/   {"start_date": "2026-12-08", "end_date": "2026-12-12", "disabled_dates": ["2026-12-10"]}
  -> 200 campaign          |  400 {"problems": ["The start date cannot be in the past."]}
```

Rules (`reschedule_campaign` in `services.py`):
- Only `scheduled` campaigns. Once calling has started (`running`) the plan is live: refuse.
- Start date not in the past; end date on/after start date.
- Save the dates, regenerate the schedule (same `generate_schedule` as step 5), switch off `disabled_dates`.
- At least one day must stay on — otherwise **roll everything back** (raise inside `transaction.atomic()`).
- The pending `Call` rows created at launch stay as they are: rescheduling changes *when*, not *who*.

> Concept: raising an exception inside `with transaction.atomic():` undoes every database change made inside the block — the date change and the new schedule disappear together, so a half-finished reschedule can never be saved.

<details>
<summary>campaigns/services.py (append)</summary>

```python
# APPEND: campaigns/services.py
from django.utils import timezone


def reschedule_campaign(campaign, start_date, end_date, disabled_dates=()):
    """Move a scheduled (not yet calling) campaign to new dates and rebuild its day-by-day plan."""
    problems = []
    if campaign.status != Campaign.Status.SCHEDULED:
        problems.append("Only campaigns that have not started calling yet can be rescheduled.")
    if start_date < timezone.localdate():
        problems.append("The start date cannot be in the past.")
    if end_date < start_date:
        problems.append("The end date must be on or after the start date.")
    if problems:
        raise LaunchError(problems)

    with transaction.atomic():
        campaign.start_date, campaign.end_date = start_date, end_date
        campaign.save(update_fields=["start_date", "end_date", "updated_at"])
        generate_schedule(campaign)
        if disabled_dates:
            campaign.schedule.filter(date__in=disabled_dates).update(is_enabled=False)
        if not campaign.schedule.filter(is_enabled=True).exists():
            raise LaunchError(["Keep at least one day switched on."])  # rolls back the new dates too
        assign_call_dates(campaign)  # move each pending call to its new day
    return campaign
```
</details>

<details>
<summary>campaigns/serializers.py (append)</summary>

```python
# APPEND: campaigns/serializers.py
class RescheduleSerializer(serializers.Serializer):
    start_date = serializers.DateField()
    end_date = serializers.DateField()
    disabled_dates = serializers.ListField(child=serializers.DateField(), required=False, default=list)
```
</details>

<details>
<summary>campaigns/views.py (append)</summary>

```python
# APPEND: campaigns/views.py
from .serializers import RescheduleSerializer
from .services import reschedule_campaign


class RescheduleView(APIView):
    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        serializer = RescheduleSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            reschedule_campaign(campaign, **serializer.validated_data)
        except LaunchError as exc:
            return Response({"problems": exc.problems}, status=http.HTTP_400_BAD_REQUEST)
        return Response(CampaignSerializer(campaign).data)
```
</details>

<details>
<summary>campaigns/urls.py — add two lines</summary>

```python
# INSERT-AFTER: campaigns/urls.py |     LaunchView,
    RescheduleView,
```

```python
# INSERT-AFTER: campaigns/urls.py | path("<int:campaign_id>/launch/", LaunchView.as_view()),
    path("<int:campaign_id>/reschedule/", RescheduleView.as_view()),
```
</details>

<details>
<summary>campaigns/test_reschedule.py (new file — Django finds every test*.py)</summary>

```python
# FILE: campaigns/test_reschedule.py
from datetime import timedelta

from django.utils import timezone
from rest_framework.test import APITestCase

from .models import Campaign, Contact


class RescheduleTests(APITestCase):
    def setUp(self):
        self.today = timezone.localdate()
        self.campaign = Campaign.objects.create(
            name="Later", status=Campaign.Status.SCHEDULED, dialer="twilio",
            start_date=self.today + timedelta(days=10), end_date=self.today + timedelta(days=14),
        )
        Contact.objects.bulk_create([Contact(campaign=self.campaign, phone=f"+9190000{i:05d}") for i in range(20)])
        self.url = f"/api/campaigns/{self.campaign.id}/reschedule/"
        self.day = lambda n: str(self.today + timedelta(days=n))

    def test_move_the_campaign_earlier(self):
        r = self.client.post(self.url, {"start_date": self.day(1), "end_date": self.day(4), "disabled_dates": [self.day(2)]}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.data["start_date"], self.day(1))
        rows = list(self.campaign.schedule.all())
        self.assertEqual(len(rows), 4)
        self.assertEqual(sum(x.contacts_to_dial for x in rows), 20)
        self.assertEqual([x.is_enabled for x in rows], [True, False, True, True])

    def test_start_in_the_past_is_refused(self):
        r = self.client.post(self.url, {"start_date": self.day(-1), "end_date": self.day(3)}, format="json")
        self.assertEqual(r.status_code, 400)
        self.assertIn("The start date cannot be in the past.", r.data["problems"])

    def test_all_days_off_rolls_back_the_new_dates(self):
        r = self.client.post(self.url, {"start_date": self.day(1), "end_date": self.day(1), "disabled_dates": [self.day(1)]}, format="json")
        self.assertEqual(r.status_code, 400)
        self.campaign.refresh_from_db()
        self.assertEqual(self.campaign.start_date, self.today + timedelta(days=10))  # unchanged

    def test_only_scheduled_campaigns(self):
        self.campaign.status = Campaign.Status.RUNNING
        self.campaign.save()
        r = self.client.post(self.url, {"start_date": self.day(1), "end_date": self.day(2)}, format="json")
        self.assertEqual(r.status_code, 400)

    def test_schedule_tab_search_and_page_size(self):
        for i in range(25):
            Campaign.objects.create(name=f"Loan wave {i}", status=Campaign.Status.SCHEDULED,
                                    start_date=self.today + timedelta(days=20 + i), end_date=self.today + timedelta(days=30 + i))
        page = self.client.get("/api/campaigns/?status=scheduled&search=LOAN&page_size=20").data
        self.assertEqual(page["count"], 25)  # "Later" doesn't match; search ignores case
        self.assertEqual(len(page["results"]), 20)
        self.assertIsNotNone(page["next"])
        capped = self.client.get("/api/campaigns/?status=scheduled&page_size=500").data
        self.assertEqual(len(capped["results"]), 26)  # 500 is capped to 100; only 26 exist

    def test_schedule_tab_list_shows_only_scheduled_soonest_first(self):
        Campaign.objects.create(name="Draft one")
        Campaign.objects.create(name="Sooner", status=Campaign.Status.SCHEDULED, start_date=self.today + timedelta(days=2), end_date=self.today + timedelta(days=3))
        names = [c["name"] for c in self.client.get("/api/campaigns/?status=scheduled").data["results"]]
        self.assertEqual(names, ["Sooner", "Later"])
```
</details>

## 8c. Your task, part F — Campaign Preview (details + edit rules)

The **Campaign Preview** page (button on Campaign Analytics) shows everything about one campaign and lets the user edit each part. It makes **two** calls:

| # | Call | Gives |
|---|---|---|
| 1 | `GET /api/campaigns/<id>/details/` | name, status, dialer, dates, script *file info*, contacts count + first 5, schedule summary, and **which parts may be edited now** |
| 2 | `GET /api/campaigns/<id>/script/` (doc 03) | the script **text** for the right-hand panel |

Two calls, not one, because the script text can be long: the details card appears at once and the script panel fills in separately.

### What can be edited, and when

Editing must follow the campaign's life. The backend decides and tells the frontend (`editable`), and **also enforces it**, because a page could be stale or someone could call the API directly:

| Part | draft | scheduled | running / completed | How |
|---|---|---|---|---|
| Name | ✓ | ✓ | ✓ | `PATCH /campaigns/<id>/` |
| Script | ✓ | ✓ | ✗ | `POST /campaigns/<id>/script/` (replace) |
| Contacts | ✓ | ✗ (calls already created at launch) | ✗ | `POST /campaigns/<id>/contacts/upload/` |
| Dialer | ✓ | ✓ | ✗ | `PATCH /campaigns/<id>/` |
| Dates | ✓ `"edit"` | `"reschedule"` (part E, keeps the schedule in sync) | ✗ | `PATCH` / `POST …/reschedule/` |

<details>
<summary>campaigns/services.py (append)</summary>

```python
# APPEND: campaigns/services.py
def editable_fields(campaign):
    """Which parts of a campaign may change right now (the Campaign Preview page shows Edit buttons from this)."""
    S = Campaign.Status
    status = campaign.status
    return {
        "name": True,
        "script": status in (S.DRAFT, S.SCHEDULED),
        "contacts": status == S.DRAFT,
        "dialer": status in (S.DRAFT, S.SCHEDULED),
        "dates": "edit" if status == S.DRAFT else "reschedule" if status == S.SCHEDULED else None,
    }
```
</details>

<details>
<summary>campaigns/serializers.py — enforce the rules on PATCH (add inside <code>CampaignSerializer.validate</code>)</summary>

```python
# INSERT-AFTER: campaigns/serializers.py | end = attrs.get("end_date", getattr(self.instance, "end_date", None))
        status = getattr(self.instance, "status", Campaign.Status.DRAFT)  # creating = draft
        if status != Campaign.Status.DRAFT and {"start_date", "end_date"} & set(attrs):
            raise serializers.ValidationError({"start_date": "A launched campaign's dates change through 'Schedule it early'."})
        if status in (Campaign.Status.RUNNING, Campaign.Status.COMPLETED) and "dialer" in attrs:
            raise serializers.ValidationError({"dialer": "The dialer can't change once calling has started."})
```
</details>

<details>
<summary>campaigns/views.py (append)</summary>

```python
# APPEND: campaigns/views.py
import os

from .services import editable_fields


def _script_info(script):
    """File facts only. The text comes from GET …/script/ (second call)."""
    if script is None:
        return None
    try:
        size = script.file.size
    except (OSError, ValueError):  # file missing on disk
        size = None
    return {
        "file_name": os.path.basename(script.file.name),
        "file_url": script.file.url,
        "uploaded_at": script.uploaded_at,
        "size_bytes": size,
    }


class CampaignDetailView(APIView):
    """GET /api/campaigns/<id>/details/ — everything the Campaign Preview page shows, except the script text."""

    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        rows = list(campaign.schedule.all())
        days_on = [r for r in rows if r.is_enabled]
        return Response({
            **CampaignSerializer(campaign).data,
            "dialer_label": campaign.get_dialer_display() if campaign.dialer else "",
            "script": _script_info(CampaignScript.objects.filter(campaign=campaign).first()),
            "contacts": {
                "count": campaign.contacts.count(),
                "preview": ContactSerializer(campaign.contacts.all()[:5], many=True).data,
            },
            "schedule": {
                "days_total": len(rows),
                "days_on": len(days_on),
                "calls_planned": sum(r.contacts_to_dial for r in days_on),
            },
            "editable": editable_fields(campaign),
        })
```
</details>

<details>
<summary>campaigns/urls.py — add two lines</summary>

```python
# INSERT-AFTER: campaigns/urls.py |     RescheduleView,
    CampaignDetailView,
```

```python
# INSERT-AFTER: campaigns/urls.py | path("<int:campaign_id>/reschedule/", RescheduleView.as_view()),
    path("<int:campaign_id>/details/", CampaignDetailView.as_view()),
```
</details>

<details>
<summary>campaigns/test_details.py (new file)</summary>

```python
# FILE: campaigns/test_details.py
import tempfile
from datetime import date

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework.test import APITestCase

from .models import CallSchedule, Campaign, Contact

MEDIA = tempfile.mkdtemp()  # uploaded test files go here, not into backend/media


@override_settings(MEDIA_ROOT=MEDIA)
class CampaignDetailTests(APITestCase):
    def setUp(self):
        self.c = Campaign.objects.create(name="Preview me", dialer="twilio", start_date=date(2030, 1, 1), end_date=date(2030, 1, 3))
        Contact.objects.bulk_create([Contact(campaign=self.c, name=f"P{i}", phone=f"+9190000{i:05d}") for i in range(8)])
        CallSchedule.objects.bulk_create([
            CallSchedule(campaign=self.c, date=date(2030, 1, d), contacts_to_dial=3 if d < 3 else 2, is_enabled=d != 2)
            for d in (1, 2, 3)
        ])
        self.client.post(f"/api/campaigns/{self.c.id}/script/", {"file": SimpleUploadedFile("pitch.md", b"# Hello\nI am the bot.")}, format="multipart")

    def test_details_has_everything_the_page_needs(self):
        d = self.client.get(f"/api/campaigns/{self.c.id}/details/").data
        self.assertEqual(d["name"], "Preview me")
        self.assertEqual(d["dialer_label"], "Twilio")
        self.assertEqual(d["script"]["file_name"], "pitch.md")
        self.assertEqual(d["contacts"]["count"], 8)
        self.assertEqual(len(d["contacts"]["preview"]), 5)
        self.assertEqual(d["schedule"], {"days_total": 3, "days_on": 2, "calls_planned": 5})
        self.assertEqual(d["editable"], {"name": True, "script": True, "contacts": True, "dialer": True, "dates": "edit"})

    def test_markdown_script_text_is_readable(self):
        self.assertIn("I am the bot.", self.client.get(f"/api/campaigns/{self.c.id}/script/").data["content"])

    def test_rules_once_scheduled(self):
        self.c.status = Campaign.Status.SCHEDULED
        self.c.save()
        url = f"/api/campaigns/{self.c.id}/"
        self.assertEqual(self.client.patch(url, {"end_date": "2030-01-09"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(url, {"dialer": "dialmio"}, format="json").status_code, 200)
        editable = self.client.get(f"/api/campaigns/{self.c.id}/details/").data["editable"]
        self.assertEqual((editable["contacts"], editable["dates"]), (False, "reschedule"))

    def test_rules_once_running(self):
        self.c.status = Campaign.Status.RUNNING
        self.c.save()
        url = f"/api/campaigns/{self.c.id}/"
        self.assertEqual(self.client.patch(url, {"dialer": "dialmio"}, format="json").status_code, 400)
        self.assertEqual(self.client.patch(url, {"name": "Renamed"}, format="json").status_code, 200)
        upload = self.client.post(f"/api/campaigns/{self.c.id}/script/", {"file": SimpleUploadedFile("new.txt", b"x")}, format="multipart")
        self.assertEqual(upload.status_code, 400)
```
</details>

## 8d. Part G — Campaign Detail page (every call, with its date)

The **Campaign Detail** tab lists one campaign's calls: **Name | Number | Status | Date**, paginated. It uses the calls endpoint you already have:

```
GET /api/calls/?campaign=7&page=1&page_size=20
-> results[]: contact_name, contact_phone, status, started_at, scheduled_for, ...
```

- **Date** = `started_at` when the call has happened, otherwise `scheduled_for` (when it *will* happen).
- `scheduled_for` is filled by `assign_call_dates(campaign)` (in the launch code above), which runs at **launch** and again at **reschedule**, so the planned days always match the schedule.
- The list is sorted by that date (`Coalesce(TruncDate("started_at"), "scheduled_for")` in `CallViewSet.get_queryset`), with undated calls last.

> Concept: `Coalesce(a, b)` = "use `a`, and if it is NULL use `b`" — computed by the database, so sorting still works across pages.

<details>
<summary>campaigns/test_call_dates.py (new file)</summary>

```python
# FILE: campaigns/test_call_dates.py
import tempfile
from datetime import date

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework.test import APITestCase

from calls.models import Call

from .models import Campaign, CampaignScript, Contact
from .services import generate_schedule, launch_campaign, reschedule_campaign


@override_settings(MEDIA_ROOT=tempfile.mkdtemp())
class CallDateTests(APITestCase):
    def setUp(self):
        self.c = Campaign.objects.create(name="Dates", dialer="twilio", start_date=date(2030, 1, 1), end_date=date(2030, 1, 3))
        CampaignScript.objects.create(campaign=self.c, file=SimpleUploadedFile("s.txt", b"hi"))
        Contact.objects.bulk_create([Contact(campaign=self.c, name=f"P{i}", phone=f"+9190000{i:05d}") for i in range(5)])
        generate_schedule(self.c)  # 5 contacts over 3 days -> 2, 2, 1
        self.c.schedule.filter(date=date(2030, 1, 2)).update(is_enabled=False)  # switch day 2 off
        launch_campaign(self.c)

    def dates(self):
        return list(Call.objects.filter(campaign=self.c).order_by("id").values_list("scheduled_for", flat=True))

    def test_launch_gives_each_call_its_planned_day(self):
        self.assertEqual(self.dates(), [date(2030, 1, 1), date(2030, 1, 1), date(2030, 1, 3), None, None])

    def test_reschedule_moves_the_calls(self):
        reschedule_campaign(self.c, date(2030, 2, 1), date(2030, 2, 5))  # 5 days, 1 call each
        self.assertEqual(self.dates(), [date(2030, 2, d) for d in range(1, 6)])

    def test_detail_list_has_name_number_status_date_in_time_order(self):
        rows = self.client.get(f"/api/calls/?campaign={self.c.id}&page_size=10").data["results"]
        first = rows[0]
        self.assertEqual((first["contact_name"], first["contact_phone"], first["status"], first["scheduled_for"]),
                         ("P0", "+919000000000", "pending", "2030-01-01"))
        self.assertEqual([r["scheduled_for"] for r in rows][-2:], [None, None])  # undated last
```
</details>

## 9. Test it

```powershell
python manage.py seed_demo --calls 200          # fake data
Invoke-RestMethod "http://127.0.0.1:8000/api/calls/?campaign=2&status=failed"
Invoke-RestMethod http://127.0.0.1:8000/api/campaigns/    # now includes total_calls, lead_count ...

# full wizard path on a fresh draft campaign: name → script → contacts → dialer+dates → schedule → launch
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/campaigns/1/launch/   # try early: expect {"problems":[...]}
```
Launch before finishing the wizard and check each problem message disappears as you complete a step. After a successful launch: status = `scheduled` and `/api/calls/?campaign=1&status=pending` lists one call per contact. Launching again must fail.

## 10. Exercises
1. Calls whose day was switched off get no date. Change `assign_call_dates` to spread those leftovers over the remaining enabled days instead, and update the test.
2. `DELETE` should be refused for campaigns that are `running` (override `destroy`).
3. Add `?ordering=-total_calls` support to the list.

➡️ Next: [`07-module-ai-settings.md`](07-module-ai-settings.md)
