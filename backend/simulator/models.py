from django.db import models


class SimulatorSession(models.Model):
    """One test conversation run in the green Simulator page for a campaign.

    The recorded audio is kept *inside the database* (BinaryField), together with
    the transcript and the per-turn benchmark numbers (STT / LLM / TTS timings).
    `campaign_id` is a plain integer for now; switch it to a ForeignKey to
    campaigns.Campaign once that model exists.
    """

    class Source(models.TextChoices):
        LIVE = 'live', 'Live conversation'
        UPLOAD = 'upload', 'Uploaded audio'

    campaign_id = models.PositiveIntegerField(db_index=True)
    source = models.CharField(max_length=10, choices=Source.choices, default=Source.LIVE)
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    duration_seconds = models.FloatField(null=True, blank=True)

    audio = models.BinaryField(null=True, blank=True)
    audio_name = models.CharField(max_length=200, blank=True)
    audio_mime = models.CharField(max_length=100, blank=True)
    audio_size = models.PositiveIntegerField(default=0)

    # [{"role": "user"|"bot", "text": "...", "at_ms": 1234}, ...]
    transcript = models.JSONField(default=list, blank=True)
    # {"turns": [{index, user_text, assistant_text, e2e_latency_ms, metrics: [{stage, provider,
    #   model_name, first_token_ms, total_ms}]}], "summary": {...}}
    benchmark = models.JSONField(default=dict, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f'Simulation #{self.pk} (campaign {self.campaign_id})'


class Agent(models.Model):
    """The agent library (Agents tab): every agent created so far, kept apart from campaigns so it can be reused.

    A campaign that uses an agent gets its own copy of the script in CampaignPersona, so changing or
    replacing a script in one campaign never changes what another campaign's bot says.
    """

    name = models.CharField(max_length=200)
    file_name = models.CharField(max_length=255, blank=True)
    content = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['-updated_at', '-id']

    def __str__(self):
        return f'{self.name} ({self.file_name})'


class CampaignPersona(models.Model):
    """The call script uploaded for a campaign: this text IS the bot's persona for that campaign.

    One row per campaign. The Simulator (and later the live caller) reads it before every call, so
    each campaign's bot only knows and says what its own script says. `content` is the plain text
    pulled out of the uploaded file (.txt / .md / .json / .pdf / .docx).
    """

    campaign_id = models.PositiveIntegerField(unique=True)
    agent = models.ForeignKey(Agent, null=True, blank=True, on_delete=models.SET_NULL, related_name='personas')
    campaign_name = models.CharField(max_length=200, blank=True)
    file_name = models.CharField(max_length=255, blank=True)
    content = models.TextField(blank=True)
    uploaded_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return f'Persona for campaign {self.campaign_id} ({self.file_name})'
