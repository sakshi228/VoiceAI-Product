"""Sarvam streaming Text-to-Speech (ported from valu-e-nable). Yields 16-bit mono PCM chunks.

Barge-in: when `cancel_event` is set the socket is dropped at once (Sarvam has no cancel call)
and a new one is opened in the background for the next answer.
"""

import asyncio
import base64
import logging
from contextlib import AsyncExitStack
from typing import Any

from sarvamai import AsyncSarvamAI

from .config import secret

log = logging.getLogger(__name__)

MAX_TTS_CHARS = 2400
RECV_TIMEOUT_SECONDS = 30


def split_for_tts(text: str, limit: int = MAX_TTS_CHARS) -> list[str]:
    remaining = ' '.join(text.split())
    chunks = []
    while remaining:
        if len(remaining) <= limit:
            chunks.append(remaining)
            break
        window = remaining[:limit]
        cut = max(window.rfind('. '), window.rfind('? '), window.rfind('! '), window.rfind(' '))
        cut = limit if cut < limit // 2 else cut + 1
        chunks.append(remaining[:cut].strip())
        remaining = remaining[cut:].strip()
    return [c for c in chunks if c]


class SarvamTTS:
    def __init__(self, cfg: dict):
        self.client = AsyncSarvamAI(api_subscription_key=secret('SARVAM_API_KEY'))
        self.cfg = cfg
        self.sample_rate = int(cfg.get('sample_rate', 24000))
        self._ws: Any = None
        self._stack = AsyncExitStack()
        self._lock = asyncio.Lock()
        self._reconnect_task: asyncio.Task | None = None

    async def connect(self) -> None:
        conn = self.client.text_to_speech_streaming.connect(model=self.cfg.get('model', 'bulbul:v4-flash'), send_completion_event='true')
        self._ws = await self._stack.enter_async_context(conn)
        await self._ws.configure(
            target_language_code=self.cfg.get('language', 'en-IN'),
            speaker=self.cfg.get('speaker', 'simran_en_customer'),
            output_audio_codec='linear16',
            speech_sample_rate=self.sample_rate,
            min_buffer_size=50,
            max_chunk_length=200,
        )

    async def _next_message(self, cancel_event: asyncio.Event | None):
        """The next socket message, or None when a barge-in wins the race."""
        recv = asyncio.create_task(self._ws.recv())
        waiters = {recv}
        cancel = None
        if cancel_event is not None:
            cancel = asyncio.create_task(cancel_event.wait())
            waiters.add(cancel)
        try:
            done, _ = await asyncio.wait(waiters, timeout=RECV_TIMEOUT_SECONDS, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in waiters:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*waiters, return_exceptions=True)
        if not done:
            raise TimeoutError('Sarvam TTS timed out waiting for audio.')
        if (cancel_event is not None and cancel_event.is_set()) or recv not in done:
            return None
        return recv.result()

    async def _close_socket(self) -> None:
        try:
            await self._stack.aclose()
        finally:
            self._ws = None
            self._stack = AsyncExitStack()

    async def _abandon_socket(self) -> None:
        try:
            await self._close_socket()
        except Exception as error:  # noqa: BLE001
            log.warning('Sarvam TTS close after barge-in failed: %s', error)
        self._reconnect_task = asyncio.create_task(self._reconnect())

    async def _reconnect(self) -> None:
        try:
            await self.connect()
        except Exception:  # noqa: BLE001 - the next synthesize() connects again
            log.warning('Sarvam TTS reconnect failed', exc_info=True)

    async def synthesize(self, text: str, cancel_event: asyncio.Event | None = None):
        async with self._lock:
            task, self._reconnect_task = self._reconnect_task, None
            if task is not None:
                await task
            if not self._ws:
                await self.connect()

            for piece in split_for_tts(text):
                if cancel_event is not None and cancel_event.is_set():
                    await self._abandon_socket()
                    return
                await self._ws.convert(piece)
                await self._ws.flush()
                while True:
                    message = await self._next_message(cancel_event)
                    if message is None:
                        await self._abandon_socket()
                        return
                    if message.type == 'audio':
                        if message.data.audio:
                            yield base64.b64decode(message.data.audio)
                    elif message.type == 'error':
                        detail = getattr(message.data, 'message', None) or str(message.data)
                        raise RuntimeError(f'Sarvam TTS error: {detail}')
                    elif message.type == 'event' and getattr(message.data, 'event_type', None) == 'final':
                        break

    async def close(self) -> None:
        task, self._reconnect_task = self._reconnect_task, None
        if task is not None and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        await self._close_socket()
