from django.contrib import admin
from django.http import JsonResponse
from django.urls import include, path


def health(request):
    return JsonResponse({"service": "call-service", "status": "ok"})


urlpatterns = [
    path("admin/", admin.site.urls),
    path("health/", health),
    # PUBLIC api: reachable from the browser through the gateway
    path("api/calls/", include("calls.urls")),
    # INTERNAL api: only for other services (token protected, never routed by the gateway)
    path("internal/", include("calls.internal_urls")),
]
