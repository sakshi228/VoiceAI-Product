"""Tiny helper for calling OTHER services over HTTP (service-to-service).

Rules every call follows:
  * always a timeout  - never wait forever for a sick neighbour
  * always the shared internal token header
  * network problems become ONE exception type: ServiceUnavailable
"""
import requests
from django.conf import settings


class ServiceUnavailable(Exception):
    """The other service is down, too slow, or returned a 5xx error."""


def call_service(service, method, path, *, params=None, json=None, timeout=3):
    """Send a request to another service and return the `requests` Response.

    service: key in settings.SERVICE_URLS ("campaign", "call", "analytics", "ai")
    path:    e.g. "/internal/calls/bulk/"
    4xx responses are returned to the caller (they are a normal answer);
    5xx and network errors raise ServiceUnavailable.
    """
    url = settings.SERVICE_URLS[service].rstrip("/") + path
    try:
        response = requests.request(
            method, url, params=params, json=json, timeout=timeout,
            headers={"X-Internal-Token": settings.INTERNAL_TOKEN},
        )
    except requests.RequestException as exc:
        raise ServiceUnavailable(f"{service} service unreachable: {exc}") from exc
    if response.status_code >= 500:
        raise ServiceUnavailable(f"{service} service error {response.status_code}")
    return response
