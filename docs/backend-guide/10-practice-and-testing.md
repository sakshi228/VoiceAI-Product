# 10 · Practice Routine, Testing & Troubleshooting

## 1. The loop to repeat for every new model

```
1. Write the model            (models.py)
2. makemigrations → read the file → migrate
3. Register in admin → add a row by hand in /admin/
4. Serializer                 (serializers.py)
5. View                       (views.py)
6. URL                        (urls.py)
7. Test it with Invoke-RestMethod / the browsable API
8. Write 1–2 automated tests  (tests.py)
9. git commit                 (small, frequent)
```
Do the loop **by typing**, not copy-pasting. After a week the 9 steps become muscle memory.

## 2. Weekly plan (suggested)

| Day | Do |
|---|---|
| 1 | Read docs 00–01. Build **Campaign** (02). |
| 2 | **CampaignScript** (03). Exercises 1–2. |
| 3 | **Contact** + CSV parsing (04). |
| 4 | **CallSchedule** (05). Write the unit test for the algorithm. |
| 5 | **Call** + launch + seed (06). |
| 6 | **AISetting** (07). |
| 7 | **Analytics** (08). Then connect one React screen. |

## 3. Commands you'll use daily

```powershell
python manage.py runserver
python manage.py makemigrations      # after changing models.py
python manage.py migrate             # apply migrations
python manage.py createsuperuser
python manage.py shell               # a Python prompt with Django loaded
python manage.py test                # run all tests
python manage.py seed_demo --calls 300
```

### The Django shell is your best learning tool
```python
>>> from campaigns.models import Campaign
>>> Campaign.objects.all()
>>> c = Campaign.objects.create(name="Shell test")
>>> c.contacts.count()
>>> Campaign.objects.filter(status="draft").count()
>>> print(Campaign.objects.filter(name__icontains="loan").query)   # see the SQL!
```

## 4. Automated tests

Put tests in `<app>/tests.py`. Django creates a **temporary empty database** for each run, so tests never touch your real data.

<details>
<summary>campaigns/tests.py — starter tests</summary>

```python
# FILE: campaigns/tests.py
import datetime

from django.core.files.uploadedfile import SimpleUploadedFile
from rest_framework.test import APITestCase

from .models import Campaign, Contact
from .services import generate_schedule, parse_contacts_csv


class CampaignAPITests(APITestCase):
    def test_create_campaign_starts_as_draft(self):
        response = self.client.post("/api/campaigns/", {"name": "Loan Eligibility"}, format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["status"], "draft")

    def test_client_cannot_set_status(self):
        response = self.client.post("/api/campaigns/", {"name": "X", "status": "running"}, format="json")
        self.assertEqual(response.data["status"], "draft")  # read-only field ignored

    def test_end_date_before_start_is_rejected(self):
        response = self.client.post(
            "/api/campaigns/",
            {"name": "X", "start_date": "2026-12-10", "end_date": "2026-12-01"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("end_date", response.data)


class ContactCsvTests(APITestCase):
    def test_parse_valid_and_invalid_rows(self):
        csv_bytes = b"name,phone,city\nAsha,98 765-43210,Pune\nBad,abc,Pune\n"
        valid, errors = parse_contacts_csv(SimpleUploadedFile("c.csv", csv_bytes))
        self.assertEqual(len(valid), 1)
        self.assertEqual(valid[0]["phone"], "9876543210")
        self.assertEqual(valid[0]["extra"], {"city": "Pune"})
        self.assertEqual(errors[0]["row"], 3)


class ScheduleTests(APITestCase):
    def test_contacts_are_spread_evenly(self):
        campaign = Campaign.objects.create(
            name="S", start_date=datetime.date(2026, 12, 1), end_date=datetime.date(2026, 12, 15)
        )
        Contact.objects.bulk_create(
            [Contact(campaign=campaign, phone=f"+9190000{i:05d}") for i in range(50)]
        )
        rows = generate_schedule(campaign)
        self.assertEqual(len(rows), 15)
        self.assertEqual(sum(r.contacts_to_dial for r in rows), 50)
        self.assertEqual(rows[0].contacts_to_dial, 4)
        self.assertEqual(rows[-1].contacts_to_dial, 3)
```
</details>

Run: `python manage.py test`. A test has 3 parts — **Arrange** (set up data), **Act** (call the code/API), **Assert** (check the result). Always write the failing case too (bad input → 400).

## 5. Troubleshooting

| Symptom | Cause / fix |
|---|---|
| `ModuleNotFoundError: No module named 'rest_framework'` | venv not active → `.\venv\Scripts\Activate.ps1` |
| `no such table: campaigns_campaign` | You forgot `makemigrations` and/or `migrate` |
| Changed a model, nothing happens | Run `makemigrations` then `migrate` |
| `It is impossible to add a non-nullable field…` | New required field on a table with rows → give a `default=` or `null=True` |
| `IntegrityError: UNIQUE constraint failed` | Duplicate violating your constraint (e.g. same phone in a campaign) |
| `404` on a URL you just added | Check `urls.py` order — explicit `path()`s must be **before** `router.urls`; check trailing slash |
| `405 Method not allowed` | The view doesn't define that method (e.g. `post`) |
| `CSRF` error | You're using plain Django views; DRF `APIView`s are exempt. Use them |
| Upload returns 400 "No file was submitted" | Field name must be exactly `file`; request must be `multipart/form-data` |
| `AttributeError: Got AttributeError when attempting to get a value for field …` | Serializer lists a field the object doesn't have |
| `The annotation 'x' conflicts with a field on the model` | Rename the annotation (see doc 08) |
| Frontend: CORS error | Use relative `/api/...` URLs (proxied) or check `CORS_ALLOWED_ORIGINS` in `settings.py` |
| `Reset the database` (dev only) | Delete `backend/db.sqlite3`, then `migrate` again and re-create the superuser |

## 6. Where to go next (after the 8 modules)
1. **Authentication** – users own campaigns (`owner = ForeignKey(User)`), JWT login (`djangorestframework-simplejwt`).
2. **Filtering & search** with `django-filter`.
3. **Background jobs** (Celery or Django-Q) to actually place the calls on schedule.
4. **Real dialer + AI integrations** — Twilio/Dialmio webhooks that create/update `Call` rows; Sarvam AI STT/TTS; the LLM for Test Persona.
5. **PostgreSQL** instead of SQLite for production.
6. API docs with `drf-spectacular` (auto Swagger page).
