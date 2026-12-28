from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health(request):
    return JsonResponse({"status": "ok", "service": "voice-ai-backend"})


urlpatterns = [
    path('admin/', admin.site.urls),
    path('api/health/', health),
    path('api/campaigns/', include('campaigns.urls')),
    path('api/calls/', include('calls.urls')),
    path('api/analytics/', include('analytics.urls')),
    path('api/ai-settings/', include('ai_settings.urls')),
    path('api/conversations/', include('conversations.urls')),
    path('api/benchmarks/', include('benchmarks.urls')),
    path('api/simulator/', include('simulator.urls')),
] + static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
