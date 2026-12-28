# 04 · Module: Contact

**App:** `campaigns` · **Wizard step:** 3 (Add Contacts: "Who should the bot call?")

## 1. Purpose

A `Contact` is one person the bot will call. The user uploads a **CSV**; your backend parses it and creates one `Contact` per valid row. Step 3 also has a **"Download the CSV"** link (a template) and the **Start/End date** pickers (those are just `PATCH /api/campaigns/<id>/` from module 02 — nothing new to build).

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `campaign` | `ForeignKey(Campaign, CASCADE, related_name="contacts")` | Which campaign this person belongs to |
| `name` | `CharField(max_length=200, blank=True)` | Optional |
| `phone` | `CharField(max_length=20)` | **CharField, not number**: keeps `+` and leading zeros |
| `extra` | `JSONField(default=dict, blank=True)` | Any other CSV columns (city, policy no…), so the script can personalise |
| `status` | `CharField(choices, default="pending")` | pending → called → failed |
| `created_at` | `DateTimeField(auto_now_add=True)` | |

Constraint: the **same phone can't appear twice in one campaign** → `UniqueConstraint(fields=["campaign","phone"])`.

## 3. Concepts you need

- **ForeignKey** (many-to-one): many contacts → one campaign. Reverse: `campaign.contacts.all()`.
- **`JSONField(default=dict)`**: pass the *function* `dict`, never `{}` (a shared mutable default is a classic bug).
- **`Meta.constraints`**: rules enforced by the database.
- **`csv.DictReader`**: reads a CSV and yields each row as a dict keyed by header names.
- **`bulk_create`**: insert many rows in one query (fast). `ignore_conflicts=True` silently skips duplicates.
- **`transaction.atomic()`**: all-or-nothing; if something fails halfway, nothing is saved.
- **`HttpResponse` with `content_type="text/csv"`**: how to send a downloadable file.
- **Paginating by hand** in an APIView: `StandardPagination().paginate_queryset(...)` — the project's paginator in `config/pagination.py` (already written for you: `?page=` and `?page_size=` up to 100).

## 4. CSV format we agree on

```csv
name,phone,city
Asha Rao,+919876543210,Pune
Vikram Shah,9123456780,Mumbai
```
- `phone` column is **required**; `name` optional; every other column goes into `extra`.
- A phone is valid if it matches `^\+?\d{7,15}$` after removing spaces and dashes.
- Invalid rows are **skipped and reported** (row number + reason) — the upload doesn't fail entirely.

## 5. Your task

1. Add `Contact` model → migrate → admin.
2. `ContactSerializer` (all fields, `campaign` read-only).
3. Put CSV parsing in a **function** `parse_contacts_csv(uploaded_file)` in a new file `campaigns/services.py` — returns `(valid_rows, errors)`. (Keeping logic out of views makes it testable.)
4. Views:
   - `ContactUploadView` `POST /<id>/contacts/upload/` — only while campaign `status == draft`. **Replaces** previous contacts. Returns `{"created": 48, "skipped": 2, "errors": [...]}`.
   - `ContactListView` `GET /<id>/contacts/` — paginated.
   - `contacts_template` `GET /contacts-template/` — returns a sample CSV download.
5. URLs.

## 6. Reference solution

<details>
<summary>models.py (append)</summary>

```python
# APPEND: campaigns/models.py
class Contact(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        CALLED = "called", "Called"
        FAILED = "failed", "Failed"

    campaign = models.ForeignKey(Campaign, on_delete=models.CASCADE, related_name="contacts")
    name = models.CharField(max_length=200, blank=True)
    phone = models.CharField(max_length=20)
    extra = models.JSONField(default=dict, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.PENDING)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["id"]
        constraints = [
            models.UniqueConstraint(fields=["campaign", "phone"], name="unique_phone_per_campaign"),
        ]

    def __str__(self):
        return f"{self.name or 'Unknown'} ({self.phone})"
```
</details>

<details>
<summary>admin.py (replace whole file)</summary>

```python
# FILE: campaigns/admin.py
from django.contrib import admin

from .models import Campaign, CampaignScript, Contact


@admin.register(Campaign)
class CampaignAdmin(admin.ModelAdmin):
    list_display = ("name", "status", "dialer", "start_date", "end_date", "created_at")
    list_filter = ("status", "dialer")
    search_fields = ("name",)


@admin.register(CampaignScript)
class CampaignScriptAdmin(admin.ModelAdmin):
    list_display = ("campaign", "file", "uploaded_at")


@admin.register(Contact)
class ContactAdmin(admin.ModelAdmin):
    list_display = ("name", "phone", "campaign", "status")
    list_filter = ("status", "campaign")
    search_fields = ("name", "phone")
```
</details>

<details>
<summary>services.py (new file)</summary>

```python
# FILE: campaigns/services.py
import csv
import io
import re

PHONE_RE = re.compile(r"^\+?\d{7,15}$")


def parse_contacts_csv(uploaded_file):
    """Read an uploaded CSV. Returns (valid_rows, errors).

    valid_rows: list of {"name", "phone", "extra"}
    errors:     list of {"row": <number>, "error": "<reason>"}
    """
    text = io.TextIOWrapper(uploaded_file.file, encoding="utf-8-sig", newline="")
    reader = csv.DictReader(text)
    # Normalise header names: " Phone " -> "phone"
    reader.fieldnames = [(h or "").strip().lower() for h in (reader.fieldnames or [])]

    if "phone" not in reader.fieldnames:
        return [], [{"row": 1, "error": "CSV must have a 'phone' column."}]

    valid, errors, seen = [], [], set()
    for row_number, row in enumerate(reader, start=2):  # row 1 is the header
        phone = re.sub(r"[\s\-()]", "", (row.get("phone") or ""))
        if not PHONE_RE.match(phone):
            errors.append({"row": row_number, "error": f"Invalid phone '{row.get('phone')}'."})
            continue
        if phone in seen:
            errors.append({"row": row_number, "error": f"Duplicate phone {phone} in file."})
            continue
        seen.add(phone)
        extra = {k: v for k, v in row.items() if k not in ("name", "phone") and k}
        valid.append({"name": (row.get("name") or "").strip(), "phone": phone, "extra": extra})
    return valid, errors
```
</details>

<details>
<summary>serializers.py (append)</summary>

```python
# APPEND: campaigns/serializers.py
from .models import Contact


class ContactSerializer(serializers.ModelSerializer):
    class Meta:
        model = Contact
        fields = ["id", "campaign", "name", "phone", "extra", "status", "created_at"]
        read_only_fields = ["campaign", "status", "created_at"]
```
</details>

<details>
<summary>views.py (append)</summary>

```python
# APPEND: campaigns/views.py
from django.db import transaction
from django.http import HttpResponse

from config.pagination import StandardPagination

from .models import Contact
from .serializers import ContactSerializer
from .services import parse_contacts_csv


class ContactUploadView(APIView):
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        if campaign.status != Campaign.Status.DRAFT:
            return Response({"detail": "Contacts can only be changed while the campaign is a draft."},
                            status=http.HTTP_400_BAD_REQUEST)
        uploaded = request.FILES.get("file")
        if not uploaded:
            return Response({"file": ["No file was submitted."]}, status=http.HTTP_400_BAD_REQUEST)

        valid_rows, errors = parse_contacts_csv(uploaded)
        with transaction.atomic():  # delete + insert succeed or fail together
            campaign.contacts.all().delete()
            Contact.objects.bulk_create(
                [Contact(campaign=campaign, **row) for row in valid_rows],
                ignore_conflicts=True,
            )
        return Response({"created": len(valid_rows), "skipped": len(errors), "errors": errors[:50]},
                        status=http.HTTP_201_CREATED)


class ContactListView(APIView):
    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        paginator = StandardPagination()
        page = paginator.paginate_queryset(campaign.contacts.all(), request)
        return paginator.get_paginated_response(ContactSerializer(page, many=True).data)


def contacts_template(request):
    response = HttpResponse("name,phone,city\nAsha Rao,+919876543210,Pune\n", content_type="text/csv")
    response["Content-Disposition"] = 'attachment; filename="contacts_template.csv"'
    return response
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
    PersonaPrepareView,
    PersonaStatusView,
    TestPersonaView,
    contacts_template,
)

router = SimpleRouter()
router.register("", CampaignViewSet, basename="campaign")

urlpatterns = [
    path("contacts-template/", contacts_template),
    path("<int:campaign_id>/script/", CampaignScriptView.as_view()),
    path("<int:campaign_id>/test-persona/", TestPersonaView.as_view()),
    path("<int:campaign_id>/persona/prepare/", PersonaPrepareView.as_view()),
    path("<int:campaign_id>/persona/status/", PersonaStatusView.as_view()),
    path("<int:campaign_id>/contacts/", ContactListView.as_view()),
    path("<int:campaign_id>/contacts/upload/", ContactUploadView.as_view()),
] + router.urls
```
</details>

## 7. Test it

Create `contacts.csv` on your Desktop (include one bad phone `abc` on purpose), then:

```powershell
curl.exe -X POST -F "file=@C:\Users\Admin\Desktop\contacts.csv" http://127.0.0.1:8000/api/campaigns/1/contacts/upload/
Invoke-RestMethod http://127.0.0.1:8000/api/campaigns/1/contacts/
curl.exe -O http://127.0.0.1:8000/api/campaigns/contacts-template/
```
Expect `created` = good rows, `skipped` = bad rows with row numbers. Upload again → count doesn't double (replace behaviour).

## 8. Exercises
1. Add a `?status=pending` filter to `ContactListView`.
2. Reject a CSV with more than 10,000 rows.
3. Write a unit test for `parse_contacts_csv` with a phone like `98 765-43210` (see doc 10).

➡️ Next: [`05-module-call-schedule.md`](05-module-call-schedule.md)
