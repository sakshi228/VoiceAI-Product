# 03 · Module: CampaignScript

**App:** `campaigns` · **Wizard step:** 2 (Upload Conversation Script + Test the Persona)

## 1. Purpose

The script is the document that tells the AI voice bot *how to talk* (greeting, questions, objections handling). Each campaign has **exactly one** script. Step 2 of the wizard uploads it and lets the user chat with the bot ("Test the Persona") before going live.

## 1b. The screen flow this backend must support

A non-technical user must always see **what is happening**. The step-2 screen (already built in `frontend/src/components/PersonaStep.jsx`) works like this:

| User action | What they see | What the backend does |
|---|---|---|
| Drops a script file | A progress bar "Uploading your script…" | `POST /api/campaigns/<id>/script/` |
| Upload finishes | A green **"Script uploaded"** card with the file name | script saved |
| (automatic) | A **mandatory loading strip** "Getting your bot ready…" with checklist; the chat box is greyed out and disabled | `POST …/persona/prepare/`, then poll `GET …/persona/status/` until `"ready"` |
| Strip finishes (never shorter than 3 s, even if the backend is instant) | Chat enables; the bot greets first | – |
| Types a message | "Bot is typing…" then the reply | `POST …/test-persona/` |
| Replaces the file | Old chat is cleared; loading strip runs again | upload + prepare again |
| Wrong file type / too big / network error | A plain-English red message | 400 with a clear message |

So besides the upload and the chat, the backend needs the two **persona** endpoints: `prepare` (start getting ready) and `status` (`"ready"` / `"error"`). Today "ready" simply means *a script exists*; later it can mean *the script was loaded into the AI model and tested* — the frontend does not change.

Frontend contract:
```
POST /api/campaigns/<id>/persona/prepare/   -> 200 {"status":"ready","detail":""}   |  409 {"status":"error","detail":"Upload a script first."}
GET  /api/campaigns/<id>/persona/status/    -> 200 {"status":"ready"|"error","detail":"..."}
POST /api/campaigns/<id>/test-persona/      -> 200 {"reply":"..."}   |  409 if no script
```

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `campaign` | `OneToOneField(Campaign, on_delete=CASCADE, related_name="script")` | One campaign ↔ one script. Deleting the campaign deletes the script |
| `file` | `FileField(upload_to="scripts/")` | The uploaded file, stored under `backend/media/scripts/` |
| `content` | `TextField(blank=True)` | Plain-text copy of the script, so the LLM can read it without opening files each time |
| `uploaded_at` | `DateTimeField(auto_now_add=True)` | When uploaded |

## 3. Concepts you need

- **`OneToOneField`**: like a ForeignKey but unique. Reverse access: `campaign.script`.
- **`on_delete=CASCADE`**: when the parent is deleted, delete this too. Other options: `PROTECT` (refuse), `SET_NULL` (needs `null=True`).
- **File uploads**: the frontend sends `multipart/form-data`, not JSON. `MEDIA_ROOT`/`MEDIA_URL` are already in `settings.py` and `config/urls.py` serves them in development.
- **`APIView`**: a plain class where you write `get`/`post` methods yourself. Use it when a ViewSet doesn't fit (nested URLs like `/campaigns/5/script/`).
- **`get_object_or_404`**: fetch a row or return a 404 response.
- **Serializer `validate_<field>`**: a hook that validates one field.

## 4. Your task

1. Add `CampaignScript` to `campaigns/models.py` (below `Campaign`).
2. `makemigrations` → `migrate`.
3. Register in admin.
4. Add `CampaignScriptSerializer` (campaign read-only; validate file extension is one of `.txt .md .json .pdf .docx`).
5. Write `CampaignScriptView(APIView)` with:
   - `GET` → returns the script or 404.
   - `POST` → create **or replace** the script. If the file is plain text (`.txt`, `.md`, `.json`), also read it into `content` (the Campaign Preview page shows it). Refuse (400) once the campaign is `running` or `completed`.
6. Write `TestPersonaView(APIView)` – `POST {"message": "..."}` → `{"reply": "..."}`; **409** if the campaign has no script.
   For now return a **fake** reply (doc 13 plugs in the real model chosen in `ai_models.yaml`).
7. Write `PersonaPrepareView` and `PersonaStatusView` (see section 1b) using one small helper, `persona_state(campaign)`.
8. Add URLs `/<id>/script/`, `/<id>/test-persona/`, `/<id>/persona/prepare/`, `/<id>/persona/status/`.

## 5. Reference solution

<details>
<summary>models.py (append)</summary>

```python
# APPEND: campaigns/models.py
class CampaignScript(models.Model):
    campaign = models.OneToOneField(Campaign, on_delete=models.CASCADE, related_name="script")
    file = models.FileField(upload_to="scripts/")
    content = models.TextField(blank=True)
    uploaded_at = models.DateTimeField(auto_now_add=True)

    def __str__(self):
        return f"Script for {self.campaign.name}"
```
</details>

<details>
<summary>admin.py (replace whole file)</summary>

```python
# FILE: campaigns/admin.py
from django.contrib import admin

from .models import Campaign, CampaignScript


@admin.register(Campaign)
class CampaignAdmin(admin.ModelAdmin):
    list_display = ("name", "status", "dialer", "start_date", "end_date", "created_at")
    list_filter = ("status", "dialer")
    search_fields = ("name",)


@admin.register(CampaignScript)
class CampaignScriptAdmin(admin.ModelAdmin):
    list_display = ("campaign", "file", "uploaded_at")
```
</details>

<details>
<summary>serializers.py (append; put the import at the top of the file)</summary>

```python
# APPEND: campaigns/serializers.py
import os

from .models import CampaignScript


class CampaignScriptSerializer(serializers.ModelSerializer):
    ALLOWED_EXTENSIONS = {".txt", ".md", ".json", ".pdf", ".docx"}

    class Meta:
        model = CampaignScript
        fields = ["id", "campaign", "file", "content", "uploaded_at"]
        read_only_fields = ["campaign", "content", "uploaded_at"]

    def validate_file(self, value):
        ext = os.path.splitext(value.name)[1].lower()
        if ext not in self.ALLOWED_EXTENSIONS:
            raise serializers.ValidationError(f"Unsupported file type {ext}. Allowed: {sorted(self.ALLOWED_EXTENSIONS)}")
        return value
```
</details>

<details>
<summary>views.py (append; imports to the top)</summary>

```python
# APPEND: campaigns/views.py
from django.shortcuts import get_object_or_404
from rest_framework import status as http
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import CampaignScript
from .serializers import CampaignScriptSerializer


class CampaignScriptView(APIView):
    parser_classes = [MultiPartParser, FormParser]  # accept file uploads

    def get(self, request, campaign_id):
        script = get_object_or_404(CampaignScript, campaign_id=campaign_id)
        return Response(CampaignScriptSerializer(script).data)

    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        if campaign.status in (Campaign.Status.RUNNING, Campaign.Status.COMPLETED):
            return Response({"detail": "The script can't be changed once calling has started."},
                            status=http.HTTP_400_BAD_REQUEST)
        existing = CampaignScript.objects.filter(campaign=campaign).first()  # None -> create
        serializer = CampaignScriptSerializer(existing, data=request.data)
        serializer.is_valid(raise_exception=True)
        script = serializer.save(campaign=campaign)

        if script.file.name.lower().endswith((".txt", ".md", ".json")):  # text formats: keep a readable copy
            with script.file.open("rb") as f:
                script.content = f.read().decode("utf-8", errors="ignore")
            script.save(update_fields=["content"])

        code = http.HTTP_200_OK if existing else http.HTTP_201_CREATED
        return Response(CampaignScriptSerializer(script).data, status=code)


class TestPersonaView(APIView):
    """Step 2 'Test the Persona' chat box. Fake reply for now."""

    def post(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        if persona_state(campaign)["status"] != "ready":
            return Response({"detail": "Upload a script first."}, status=http.HTTP_409_CONFLICT)
        message = (request.data.get("message") or "").strip()
        if not message:
            return Response({"message": ["This field is required."]}, status=http.HTTP_400_BAD_REQUEST)
        # TODO (module 07): read AISetting + campaign.script.content and call the real LLM.
        reply = f"[{campaign.name} bot] You said: '{message}'. Hello! I'm calling about our offer."
        return Response({"reply": reply})


def persona_state(campaign):
    """What the loading strip on step 2 asks about. Real warm-up (loading the script into the AI) comes later."""
    if not CampaignScript.objects.filter(campaign=campaign).exists():
        return {"status": "error", "detail": "Upload a script first."}
    return {"status": "ready", "detail": ""}


class PersonaPrepareView(APIView):
    """POST: 'get the bot ready'. Safe to call again after the script is replaced."""

    def post(self, request, campaign_id):
        state = persona_state(get_object_or_404(Campaign, pk=campaign_id))
        code = http.HTTP_200_OK if state["status"] == "ready" else http.HTTP_409_CONFLICT
        return Response(state, status=code)


class PersonaStatusView(APIView):
    def get(self, request, campaign_id):
        return Response(persona_state(get_object_or_404(Campaign, pk=campaign_id)))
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
    PersonaPrepareView,
    PersonaStatusView,
    TestPersonaView,
)

router = SimpleRouter()
router.register("", CampaignViewSet, basename="campaign")

# Explicit paths FIRST, router last (router's "<pk>/" would otherwise grab things).
urlpatterns = [
    path("<int:campaign_id>/script/", CampaignScriptView.as_view()),
    path("<int:campaign_id>/test-persona/", TestPersonaView.as_view()),
    path("<int:campaign_id>/persona/prepare/", PersonaPrepareView.as_view()),
    path("<int:campaign_id>/persona/status/", PersonaStatusView.as_view()),
] + router.urls
```
</details>

## 6. Test it

```powershell
# upload (use curl.exe, not curl, in PowerShell). Make a small script.txt first.
curl.exe -X POST -F "file=@C:\Users\Admin\Desktop\script.txt" http://127.0.0.1:8000/api/campaigns/1/script/
curl.exe http://127.0.0.1:8000/api/campaigns/1/script/
# get the bot ready (what the loading strip calls), then chat
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/campaigns/1/persona/prepare/
Invoke-RestMethod http://127.0.0.1:8000/api/campaigns/1/persona/status/
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:8000/api/campaigns/1/test-persona/ -ContentType "application/json" -Body '{"message":"Hi"}'
```
For a campaign with **no** script, `prepare` and `test-persona` must both answer 409.
Check the file landed in `backend/media/scripts/`. Upload a `.exe` → expect a 400 error.

## 7. Exercises
1. Reject files over 2 MB in `validate_file` (`value.size`).
2. Delete the script (`DELETE`) — add a `delete` method.
3. Why do we store `content` separately from `file`? (Write 2 sentences in your own words.)
4. Make `persona_state` check that the **active LLM** from `ai_models.yaml` has a working adapter (doc 13) and return `"error"` with a plain-English reason if not — so the user sees it in the loading strip instead of a broken chat.
5. Run the React app with `VITE_USE_MOCK=false` (see `frontend/src/api/client.js`) and walk through step 2 against your real endpoints.

➡️ Next: [`04-module-contacts.md`](04-module-contacts.md)
