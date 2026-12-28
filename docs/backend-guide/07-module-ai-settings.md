# 07 · Module: AISetting (per-campaign model override)

**App:** `ai_settings` · **Screen:** AI Settings ("AI Model Selection": Speech-to-Text, Text-to-Speech, Large Language Model)

## 1. Purpose — and what changed

Which models run the three stages (STT, LLM, TTS) is decided in **one YAML file**, `backend/config/ai_models.yaml` (see doc 11). Editing one line there switches the model for **every** campaign, instantly, with no code change.

This table is therefore **small and optional**: it lets one campaign use a *different* model than the global default (for example, run the expensive LLM only for the "Loan Eligibility" campaign).

```
resolution order for "which LLM does this call use?":
   1. this campaign's AISetting.llm_model   (if not blank and still valid)
   2. the `active: llm:` line in ai_models.yaml
```
A blank value means **"use the default from the YAML"**.

> The **AI Settings screen** itself is fed by `GET /api/ai-settings/` — built in doc 11, because it reads the YAML. In this module you only build the table and its per-campaign endpoint.

## 2. Fields

| Field | Django type | Why |
|---|---|---|
| `campaign` | `OneToOneField(Campaign, CASCADE, related_name="ai_setting")` | One override row per campaign |
| `stt_model` | `CharField(max_length=150, blank=True)` | A model id from the YAML, e.g. `fake/stt-slow`. Blank = default |
| `llm_model` | `CharField(max_length=150, blank=True)` | e.g. `openai/gpt-4o-mini` |
| `tts_model` | `CharField(max_length=150, blank=True)` | |
| `updated_at` | `DateTimeField(auto_now=True)` | |

> We **don't** use `choices=` here. The list of valid models lives in the YAML and can change while the server runs; a Python `choices` list would be fixed at startup. Validation happens in the serializer (doc 11) by asking the YAML registry.

## 3. Concepts you need

- **`blank=True` on text fields** = "empty string allowed".
- **`get_or_create`**: fetch a row or create it → `(object, created_bool)`.
- **Partial update** (`partial=True`): a PATCH with only `llm_model` must not fail on the other fields.
- **Why config belongs outside the database** when it should be reviewable, versioned and switchable by an admin (doc 11, section 1).

## 4. Your task

1. `AISetting` model → `makemigrations ai_settings` → `migrate` → admin.
2. `AISettingSerializer` (`campaign`, `updated_at` read-only). *(Doc 11 adds the validation against the YAML.)*
3. `CampaignAISettingView` — `GET` returns the override row (or `null`); `PATCH` creates/updates it.
4. URL `campaign/<id>/`.

## 5. Reference solution

<details>
<summary>models.py</summary>

```python
# FILE: ai_settings/models.py
from django.db import models

from campaigns.models import Campaign


class AISetting(models.Model):
    """Optional per-campaign override. Blank field = use the default from config/ai_models.yaml."""

    campaign = models.OneToOneField(Campaign, on_delete=models.CASCADE, related_name="ai_setting")
    stt_model = models.CharField(max_length=150, blank=True)
    llm_model = models.CharField(max_length=150, blank=True)
    tts_model = models.CharField(max_length=150, blank=True)
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f"AI override for {self.campaign.name}"
```
</details>

<details>
<summary>admin.py</summary>

```python
# FILE: ai_settings/admin.py
from django.contrib import admin

from .models import AISetting


@admin.register(AISetting)
class AISettingAdmin(admin.ModelAdmin):
    list_display = ("campaign", "stt_model", "llm_model", "tts_model", "updated_at")
```
</details>

<details>
<summary>serializers.py</summary>

```python
# FILE: ai_settings/serializers.py
from rest_framework import serializers

from .models import AISetting


class AISettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = AISetting
        fields = ["id", "campaign", "stt_model", "llm_model", "tts_model", "updated_at"]
        read_only_fields = ["campaign", "updated_at"]
```
</details>

<details>
<summary>views.py</summary>

```python
# FILE: ai_settings/views.py
from django.shortcuts import get_object_or_404
from rest_framework.response import Response
from rest_framework.views import APIView

from campaigns.models import Campaign

from .models import AISetting
from .serializers import AISettingSerializer


class CampaignAISettingView(APIView):
    def get(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        row = AISetting.objects.filter(campaign=campaign).first()
        return Response({"overrides": AISettingSerializer(row).data if row else None})

    def patch(self, request, campaign_id):
        campaign = get_object_or_404(Campaign, pk=campaign_id)
        row, _created = AISetting.objects.get_or_create(campaign=campaign)
        serializer = AISettingSerializer(row, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response({"overrides": serializer.data})
```
</details>

<details>
<summary>urls.py</summary>

```python
# FILE: ai_settings/urls.py
from django.urls import path

from .views import CampaignAISettingView

urlpatterns = [
    path("campaign/<int:campaign_id>/", CampaignAISettingView.as_view()),
]
```
</details>

## 6. Test it

```powershell
Invoke-RestMethod -Method Patch -Uri http://127.0.0.1:8000/api/ai-settings/campaign/1/ -ContentType "application/json" -Body '{"llm_model":"fake/llm-big"}'
Invoke-RestMethod http://127.0.0.1:8000/api/ai-settings/campaign/1/
```
(Right now *any* text is accepted — doc 11 adds the check against the YAML. Try `{"llm_model":"banana"}` before and after doc 11 and compare.)

## 7. Exercises
1. Add `DELETE` on the campaign endpoint to remove an override.
2. The wireframe has a **Skip** button in wizard steps 2 and 3. What does "skip" mean for the backend? (Hint: which things are optional until launch? What should `launch` say if the script was skipped?)
3. Why `OneToOneField` rather than a `ForeignKey` here?

➡️ Next: [`08-module-analytics.md`](08-module-analytics.md) (then the cascading-model extension, docs 11–14)
