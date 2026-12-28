from django.conf import settings
from rest_framework.permissions import BasePermission


class InternalOnly(BasePermission):
    """Allow a request only if it carries the shared internal token.

    Use on every view under /internal/. The API gateway never forwards /internal/,
    so browsers can't reach these endpoints; other services can, with the token.
    """

    def has_permission(self, request, view):
        return request.headers.get("X-Internal-Token") == settings.INTERNAL_TOKEN
