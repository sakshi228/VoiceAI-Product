"""WebSocket /ws/simulator/ : one live Simulator call (see voice_engine/session.py)."""

import asyncio
import json
import logging

from channels.generic.websocket import AsyncWebsocketConsumer

from voice_engine.session import CallSession

log = logging.getLogger(__name__)


class SimulatorCallConsumer(AsyncWebsocketConsumer):
    async def connect(self):
        self.incoming: asyncio.Queue = asyncio.Queue()
        self.session_task: asyncio.Task | None = None
        await self.accept()

    async def receive(self, text_data=None, bytes_data=None):
        if bytes_data:
            if self.session_task is not None:
                self.incoming.put_nowait(bytes_data)
            return
        try:
            message = json.loads(text_data or '')
        except ValueError:
            return
        if message.get('type') == 'start':
            if self.session_task is None:
                self.session_task = asyncio.create_task(self._run(message))
            return
        self.incoming.put_nowait(message)

    async def _run(self, start):
        try:
            session = CallSession(self._send_json, self._send_bytes, self.incoming)
        except Exception as error:  # noqa: BLE001 - e.g. a missing API key
            await self._send_json({'type': 'error', 'message': str(error)})
            await self.close()
            return
        await session.run(start)
        try:
            await self.close()
        except Exception:  # noqa: BLE001
            pass

    async def _send_json(self, data):
        await self.send(text_data=json.dumps(data, default=str))

    async def _send_bytes(self, data):
        await self.send(bytes_data=data)

    async def disconnect(self, code):
        self.incoming.put_nowait(None)
        if self.session_task is not None:
            try:
                await asyncio.wait_for(self.session_task, timeout=10)
            except Exception:  # noqa: BLE001
                self.session_task.cancel()
