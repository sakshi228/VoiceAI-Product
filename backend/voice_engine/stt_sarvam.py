"""Sarvam streaming Speech-to-Text with Sarvam's VAD turned on (ported from valu-e-nable).

Audio in: 16 kHz mono 16-bit PCM. Events out:
  {"type": "speech_start"} / {"type": "speech_end"}   <- Sarvam VAD (vad_signals=true)
  {"type": "final", "text", "language", "language_confidence", "audio_duration_s", "processing_latency_s"}
  {"type": "error", ...}
"""

import asyncio
import base64
import logging
from contextlib import AsyncExitStack
from typing import Any

from sarvamai import AsyncSarvamAI
from websockets.exceptions import ConnectionClosed

from .config import secret

log = logging.getLogger(__name__)

MAX_RECONNECTS = 3  # Sarvam socket drops in a row (no event received in between) before the call is ended

VAD_TUNING = (
    'start_speech_volume_threshold',
    'min_speech_frames',
    'negative_frames_count',
    'negative_frames_window',
    'positive_speech_threshold',
    'negative_speech_threshold',
)


async def transcribe_clip(cfg: dict, wav: bytes, sample_rate: int = 16000) -> dict:
    """One short recorded clip (16-bit mono WAV, e.g. the chat box's mic button) -> {text, language}.
    Same model / language setting as the live call (live_models.yaml), through Sarvam's REST endpoint
    instead of the streaming socket: a push-to-talk clip has no turn-taking to detect."""
    client = AsyncSarvamAI(api_subscription_key=secret('SARVAM_API_KEY'))
    result = await client.speech_to_text.transcribe(
        file=('clip.wav', wav, 'audio/wav'),
        model=cfg.get('model', 'saaras:v4'),
        mode='transcribe',
        language_code=cfg.get('language_code') or 'unknown',
        input_audio_codec='wav',
    )
    return {'text': (getattr(result, 'transcript', '') or '').strip(), 'language': getattr(result, 'language_code', None)}


class SarvamSTT:
    """Sarvam's streaming socket sometimes drops in the middle of a call (WinError 10054, "no close frame").
    receive_events() then opens a new socket and goes on, reporting it with {"type": "status"} events,
    instead of ending the call. It gives up after MAX_RECONNECTS drops in a row."""

    def __init__(self, cfg: dict, sample_rate: int = 16000):
        self.client = AsyncSarvamAI(api_subscription_key=secret('SARVAM_API_KEY'))
        self.cfg = cfg
        self.sample_rate = sample_rate
        self._ws: Any = None
        self._stack = AsyncExitStack()
        self._options: dict = {}
        self._reconnecting = False
        self._closed = False

    async def connect(self) -> None:
        options = dict(
            model=self.cfg.get('model', 'saaras:v4'),
            mode='transcribe',
            language_code=self.cfg.get('language_code') or 'unknown',
            sample_rate=str(self.sample_rate),
            high_vad_sensitivity=bool(self.cfg.get('high_vad_sensitivity', False)),
            vad_signals=bool(self.cfg.get('vad_signals', True)),
        )
        for name in VAD_TUNING:
            if self.cfg.get(name) is not None:
                options[name] = str(self.cfg[name])
        self._options = options
        self._closed = False
        await self._open()

    async def _open(self) -> None:
        self._stack = AsyncExitStack()
        self._ws = await self._stack.enter_async_context(self.client.speech_to_text_streaming.connect(**self._options))

    async def _drop_socket(self) -> None:
        ws, self._ws = self._ws, None
        try:
            await self._stack.aclose()
        except Exception:  # noqa: BLE001 - the socket is already broken
            pass
        del ws

    async def send_audio(self, chunk: bytes) -> None:
        # Audio sent while the socket is down is dropped: receive_events() notices the drop and reopens it.
        # Raising here would end the whole call.
        if not chunk or not self._ws or self._reconnecting:
            return
        try:
            await self._ws.transcribe(audio=base64.b64encode(chunk).decode('utf-8'), encoding='audio/wav', sample_rate=self.sample_rate)
        except (ConnectionClosed, OSError):
            pass

    async def receive_events(self):
        if not self._ws:
            raise RuntimeError('Sarvam STT is not connected.')
        drops = 0
        while True:
            error: BaseException | None = None
            try:
                async for message in self._ws:
                    drops = 0  # the socket works
                    event = self._event(message)
                    if event is not None:
                        yield event
            except (ConnectionClosed, OSError) as e:
                error = e
            if self._closed:  # the call is hanging up: no reconnect
                return
            drops += 1
            reason = (str(error) or error.__class__.__name__) if error else 'closed by Sarvam'
            if drops > MAX_RECONNECTS:
                if error:
                    raise error
                raise ConnectionError(f'Sarvam speech-to-text closed the connection: {reason}')
            log.warning('Sarvam STT socket dropped (%s); reopening, try %s of %s', reason, drops, MAX_RECONNECTS)
            yield {'type': 'status', 'message': 'Reconnecting speech recognition...'}
            self._reconnecting = True
            try:
                await self._drop_socket()
                await asyncio.sleep(0.3 * drops)
                while True:
                    try:
                        await self._open()
                        break
                    except Exception as e:  # noqa: BLE001 - counts as one more drop
                        drops += 1
                        if drops > MAX_RECONNECTS:
                            raise
                        log.warning('Reopening Sarvam STT failed (%s), try %s of %s', e, drops, MAX_RECONNECTS)
                        await asyncio.sleep(0.3 * drops)
            finally:
                self._reconnecting = False
            yield {'type': 'status', 'message': 'Connected'}

    @staticmethod
    def _event(message) -> dict | None:
        kind = getattr(message, 'type', None)
        data = getattr(message, 'data', None)
        if kind == 'events' and data is not None:
            signal = getattr(data, 'signal_type', None)
            if signal == 'START_SPEECH':
                return {'type': 'speech_start'}
            if signal == 'END_SPEECH':
                return {'type': 'speech_end'}
            return None
        if kind == 'data' and data is not None:
            text = (getattr(data, 'transcript', '') or '').strip()
            if not text:
                return None
            metrics = getattr(data, 'metrics', None)
            return {
                'type': 'final',
                'text': text,
                'language': getattr(data, 'language_code', None),
                'language_confidence': getattr(data, 'language_probability', None),
                'audio_duration_s': getattr(metrics, 'audio_duration', None),
                'processing_latency_s': getattr(metrics, 'processing_latency', None),
            }
        if kind == 'error':
            return {
                'type': 'error',
                'message': getattr(data, 'error', None) or getattr(data, 'message', None) or repr(data),
                'is_fatal': False,
            }
        return None

    async def close(self) -> None:
        self._closed = True
        try:
            await self._stack.aclose()
        finally:
            self._ws = None
