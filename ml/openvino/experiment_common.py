"""Shared boundaries for the isolated experiment; no writes to the application catalog."""
import io
import os
from pathlib import Path
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("DO_NOT_TRACK", "1")
ROOT = Path(__file__).resolve().parents[2]
MODEL = ROOT / ".models/gemma-4-e4b-openvino"
AUDIO = ROOT / ".models/gemma-4-e4b-audio-source"
sys.path.insert(1, str(ROOT / "ml"))
from worker_common import read_audio, memory_mb

PROMPT = "Дословно расшифруй русскую речь на аудиозаписи. Сохрани повторы, оговорки и слова-паразиты. Не пересказывай, не исправляй речь и не добавляй пояснения. Выведи только расшифровку."


def waveform(item):
    import av
    import numpy as np
    snapshot = read_audio({"threads": 8, "audioPath": item["audioPath"], "sha256": item["sha256"]})
    with av.open(io.BytesIO(snapshot)) as container:
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=16000)
        frames = [f.to_ndarray().reshape(-1) for frame in container.decode(audio=0) for f in resampler.resample(frame)]
        frames += [f.to_ndarray().reshape(-1) for f in resampler.resample(None)]
    result = np.concatenate(frames).astype(np.float32)
    if not 0 < len(result) <= 320000 or not np.isfinite(result).all():
        raise ValueError("Invalid resampled audio")
    return result
