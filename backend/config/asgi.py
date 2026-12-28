"""
ASGI config: normal Django HTTP + the Simulator's live-call WebSocket (/ws/simulator/).
`python manage.py runserver` serves both (daphne is in INSTALLED_APPS).
"""

import os

from django.core.asgi import get_asgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')

django_app = get_asgi_application()  # set Django up before importing consumers

from channels.routing import ProtocolTypeRouter, URLRouter  # noqa: E402
from channels.security.websocket import AllowedHostsOriginValidator  # noqa: E402
from django.urls import path  # noqa: E402

from simulator.consumers import SimulatorCallConsumer  # noqa: E402

application = ProtocolTypeRouter({
    'http': django_app,
    'websocket': AllowedHostsOriginValidator(URLRouter([
        path('ws/simulator/', SimulatorCallConsumer.as_asgi()),
    ])),
})
