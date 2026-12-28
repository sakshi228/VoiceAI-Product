from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health(request):
    return JsonResponse({"service": "ai-settings-service", "status": "ok"})


urlpatterns = [
    path("admin/", admin.site.urls),
    path("health/", health),
    # PUBLIC api: reachable from the browser through the gateway
    path("api/ai-settings/", include("ai_settings.urls")),
    # INTERNAL api: only for other services (token protected, never routed by the gateway)
    path("internal/", include("ai_settings.internal_urls")),
]
