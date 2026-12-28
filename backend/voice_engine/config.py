"""Settings for the live-call pipeline: API keys from backend/.env, models from live_models.yaml."""

import copy
import os
import threading
from pathlib import Path

import yaml
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parents[1]
MODELS_FILE = Path(__file__).with_name('live_models.yaml')

load_dotenv(BACKEND_DIR / '.env')

_cache: dict = {}
_lock = threading.Lock()


def secret(name: str) -> str:
    value = os.environ.get(name, '').strip()
    if not value:
        raise RuntimeError(f'{name} is not set. Add it to backend/.env (see backend/.env.example).')
    return value


def live_models() -> dict:
    """live_models.yaml, re-read whenever the file changes (no restart needed)."""
    mtime = MODELS_FILE.stat().st_mtime
    with _lock:
        if _cache.get('mtime') != mtime:
            _cache['data'] = yaml.safe_load(MODELS_FILE.read_text(encoding='utf-8')) or {}
            _cache['mtime'] = mtime
        return copy.deepcopy(_cache['data'])


def model_label(stage: dict) -> str:
    return f"{stage.get('provider')}/{stage.get('model')}"
