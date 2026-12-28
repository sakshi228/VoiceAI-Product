from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health(request):
    return JsonResponse({"service": "campaign-service", "status": "ok"})


urlpatterns = [
    path("admin/", admin.site.urls),
    path("health/", health),
    # PUBLIC api: reachable from the browser through the gateway
    path("api/campaigns/", include("campaigns.urls")),
    # INTERNAL api: only for other services (token protected, never routed by the gateway)
    path("internal/", include("campaigns.internal_urls")),
] + static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
