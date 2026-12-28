import json
import re

from django.db import transaction
from django.db.models import Count
from django.http import Http404, HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import Agent, CampaignPersona, SimulatorSession

MAX_AUDIO_BYTES = 25 * 1024 * 1024  # 25 MB


class SessionSerializer(serializers.ModelSerializer):
    audio_url = serializers.SerializerMethodField()
    download_url = serializers.SerializerMethodField()

    class Meta:
        model = SimulatorSession
        fields = (
            'id', 'campaign_id', 'source', 'started_at', 'ended_at', 'duration_seconds',
            'audio_name', 'audio_mime', 'audio_size', 'audio_url', 'download_url',
            'transcript', 'benchmark', 'created_at',
        )

    def get_audio_url(self, obj):
        return f'/api/simulator/sessions/{obj.pk}/audio/' if obj.audio_size else None

    def get_download_url(self, obj):
        return f'/api/simulator/sessions/{obj.pk}/audio/?download=1' if obj.audio_size else None


def _json_field(data, name, default):
    raw = data.get(name)
    if raw in (None, ''):
        return default
    if isinstance(raw, (list, dict)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError):
        raise serializers.ValidationError({name: ['Must be valid JSON.']})


class SessionListCreate(APIView):
    """GET  /api/simulator/sessions/?campaign=1   -> newest first
    POST /api/simulator/sessions/  (multipart)  campaign, audio, transcript, benchmark, ..."""

    parser_classes = (MultiPartParser, FormParser, JSONParser)

    def get(self, request):
        qs = SimulatorSession.objects.defer('audio')
        campaign = request.query_params.get('campaign')
        if campaign:
            qs = qs.filter(campaign_id=campaign)
        limit = min(int(request.query_params.get('limit', 20) or 20), 100)
        return Response(SessionSerializer(qs[:limit], many=True).data)

    def post(self, request):
        data = request.data
        try:
            campaign_id = int(data.get('campaign'))
        except (TypeError, ValueError):
            return Response({'campaign': ['A campaign id is required.']}, status=status.HTTP_400_BAD_REQUEST)

        upload = request.FILES.get('audio')
        if upload and upload.size > MAX_AUDIO_BYTES:
            return Response({'audio': ['Audio must be 25 MB or smaller.']}, status=status.HTTP_400_BAD_REQUEST)

        ts = serializers.DateTimeField(required=False, allow_null=True)
        try:
            session = SimulatorSession.objects.create(
                campaign_id=campaign_id,
                source=data.get('source') if data.get('source') in SimulatorSession.Source.values else SimulatorSession.Source.LIVE,
                started_at=ts.to_internal_value(data['started_at']) if data.get('started_at') else None,
                ended_at=ts.to_internal_value(data['ended_at']) if data.get('ended_at') else None,
                duration_seconds=float(data['duration_seconds']) if data.get('duration_seconds') else None,
                audio=upload.read() if upload else None,
                audio_name=(upload.name if upload else '')[:200],
                audio_mime=(upload.content_type if upload else '')[:100],
                audio_size=upload.size if upload else 0,
                transcript=_json_field(data, 'transcript', []),
                benchmark=_json_field(data, 'benchmark', {}),
            )
        except serializers.ValidationError as e:
            return Response(e.detail, status=status.HTTP_400_BAD_REQUEST)
        return Response(SessionSerializer(session).data, status=status.HTTP_201_CREATED)


class SessionDetail(APIView):
    def get(self, request, pk):
        return Response(SessionSerializer(get_object_or_404(SimulatorSession.objects.defer('audio'), pk=pk)).data)

    def delete(self, request, pk):
        get_object_or_404(SimulatorSession, pk=pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


def session_audio(request, pk):
    """Serves the stored audio bytes (with Range support so the player can seek); ?download=1 saves it."""
    session = get_object_or_404(SimulatorSession, pk=pk)
    if not session.audio:
        raise Http404('No audio stored for this simulation.')
    data = bytes(session.audio)
    size = len(data)
    mime = session.audio_mime or 'audio/webm'
    name = session.audio_name or f'simulation_{session.pk}.webm'

    status_code, start, end = 200, 0, size - 1
    match = re.match(r'bytes=(\d*)-(\d*)', request.headers.get('Range', ''))
    if match and (match.group(1) or match.group(2)):
        if match.group(1):
            start = int(match.group(1))
            end = min(int(match.group(2)), size - 1) if match.group(2) else size - 1
        else:  # suffix range: last N bytes
            start = max(0, size - int(match.group(2)))
        if start > end or start >= size:
            resp = HttpResponse(status=416)
            resp['Content-Range'] = f'bytes */{size}'
            return resp
        status_code = 206

    resp = HttpResponse(data[start:end + 1], content_type=mime, status=status_code)
    if status_code == 206:
        resp['Content-Range'] = f'bytes {start}-{end}/{size}'
    disposition = 'attachment' if request.GET.get('download') else 'inline'
    resp['Content-Disposition'] = f'{disposition}; filename="{name}"'
    resp['Content-Length'] = str(end - start + 1)
    resp['Accept-Ranges'] = 'bytes'
    return resp


# ------------------------------------------------------------------ campaign persona (= uploaded script)

class PersonaSerializer(serializers.ModelSerializer):
    class Meta:
        model = CampaignPersona
        fields = ('campaign_id', 'agent_id', 'campaign_name', 'file_name', 'content', 'uploaded_at')


class PersonaDetail(APIView):
    """GET /api/simulator/personas/<campaign_id>/  -> the script text the bot uses as its persona
    PUT  (multipart: file, campaign_name)  or  (JSON: content, file_name, campaign_name)
         optional `agent`: 'new' = add a new agent to the library, <id> = update that agent.
         `agent`=<id> without a script = use that existing agent for this campaign.
         Without `agent`, the campaign's own agent is updated, or a new one is added if other
         campaigns use it too.
    DELETE -> forget it."""

    parser_classes = (MultiPartParser, FormParser, JSONParser)

    def get(self, request, campaign_id):
        return Response(PersonaSerializer(get_object_or_404(CampaignPersona, campaign_id=campaign_id)).data)

    def put(self, request, campaign_id):
        from .script_text import ScriptError, extract_text

        upload = request.FILES.get('file')
        choice = str(request.data.get('agent') or '')
        agent = None
        if choice and choice != 'new':
            agent = Agent.objects.filter(pk=int(choice)).first() if choice.isdecimal() else None
            if agent is None:
                return Response({'agent': ['This agent no longer exists.']}, status=status.HTTP_400_BAD_REQUEST)
            if not upload and not request.data.get('content'):
                return Response(PersonaSerializer(self._assign(campaign_id, agent)).data)
        try:
            if upload:
                file_name = upload.name
                content = extract_text(upload.name, upload.read())
            else:
                file_name = str(request.data.get('file_name') or 'script.txt')
                content = str(request.data.get('content') or '').strip()
                if not content:
                    raise ScriptError('Send a script file or its text.')
        except ScriptError as e:
            return Response({'file': [str(e)]}, status=status.HTTP_400_BAD_REQUEST)

        name = str(request.data.get('campaign_name') or '').strip()[:200]
        with transaction.atomic():
            if not choice:
                linked = CampaignPersona.objects.filter(campaign_id=campaign_id).select_related('agent').first()
                if linked and linked.agent and linked.agent.personas.count() == 1:
                    agent = linked.agent
            if agent is None:
                agent = Agent(name=name or file_name.rsplit('.', 1)[0][:200] or 'Agent')
            elif choice and name:  # replacing a script elsewhere keeps the agent's own name
                agent.name = name
            agent.file_name = file_name[:255]
            agent.content = content
            agent.save()
            persona = self._assign(campaign_id, agent, name)
        return Response(PersonaSerializer(persona).data)

    @staticmethod
    def _assign(campaign_id, agent, name=None):
        persona, _ = CampaignPersona.objects.update_or_create(
            campaign_id=campaign_id,
            defaults={
                'agent': agent,
                'file_name': agent.file_name,
                'content': agent.content,
                'campaign_name': agent.name if name is None else name,
            },
        )
        return persona

    post = put

    def delete(self, request, campaign_id):
        CampaignPersona.objects.filter(campaign_id=campaign_id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class AgentSerializer(serializers.ModelSerializer):
    campaigns = serializers.IntegerField(read_only=True)  # how many campaigns use this agent

    class Meta:
        model = Agent
        fields = ('id', 'name', 'file_name', 'content', 'campaigns', 'created_at', 'updated_at')


class AgentList(APIView):
    """GET /api/simulator/agents/  -> every agent, newest first (with its script)"""

    def get(self, request):
        return Response(AgentSerializer(Agent.objects.annotate(campaigns=Count('personas')).order_by('-updated_at', '-id'), many=True).data)
