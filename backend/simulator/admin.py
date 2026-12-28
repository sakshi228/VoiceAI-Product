from django.contrib import admin

from .models import Agent, SimulatorSession


@admin.register(SimulatorSession)
class SimulatorSessionAdmin(admin.ModelAdmin):
    list_display = ('id', 'campaign_id', 'source', 'duration_seconds', 'audio_size', 'created_at')
    list_filter = ('source',)
    exclude = ('audio',)


@admin.register(Agent)
class AgentAdmin(admin.ModelAdmin):
    list_display = ('id', 'name', 'file_name', 'updated_at')
    search_fields = ('name', 'file_name')
