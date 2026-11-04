"""Resident Silero worker using the app's synthesis protocol."""
import argparse
import contextlib
import json
from pathlib import Path
import re
import sys
import time
import wave

from benchmark import sha


def emit(**message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def main():
    parser = argparse.ArgumentParser()
    for name in ('model-dir', 'lock-file', 'output-dir'):
        parser.add_argument('--' + name, required=True, type=Path)
    args = parser.parse_args()
    lock = json.loads(args.lock_file.read_text(encoding='utf-8'))
    model_path = args.model_dir / 'v5_6_ru.pt'
    if sha(model_path) != lock['files'][model_path.name]['sha256']:
        raise ValueError('Контрольная сумма модели Silero не совпадает.')
    model = None
    emit(type='ready', protocolVersion=1)
    for line in sys.stdin:
        request = json.loads(line)
        identifier = request['requestId']
        try:
            if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9._-]{0,100}', identifier):
                raise ValueError('Некорректный ID синтеза.')
            cold = model is None
            load_ms = 0
            if cold:
                emit(type='phase', requestId=identifier, phase='loading')
                started = time.perf_counter()
                with contextlib.redirect_stdout(sys.stderr):
                    import torch
                    import numpy as np
                    torch.set_num_threads(4)
                    torch.set_num_interop_threads(1)
                    model = torch.package.PackageImporter(str(model_path)).load_pickle('tts_models', 'model')
                    model.to(torch.device('cpu'))
                load_ms = (time.perf_counter() - started) * 1000
            emit(type='phase', requestId=identifier, phase='synthesizing')
            torch.manual_seed(request['seed'])
            started = time.perf_counter()
            with torch.inference_mode(), contextlib.redirect_stdout(sys.stderr):
                result = model.apply_tts(text=request['text'], speaker=request['voice'], sample_rate=48000)
            pcm = result.detach().cpu().float().numpy()
            synthesis = (time.perf_counter() - started) * 1000
            seconds = len(pcm) / 48000
            if pcm.ndim != 1 or not 0 < seconds < 80 or not np.isfinite(pcm).all() or not np.any(pcm):
                raise ValueError('Silero вернула некорректное аудио.')
            emit(type='phase', requestId=identifier, phase='saving')
            started = time.perf_counter()
            target = args.output_dir / (identifier + '.wav')
            with target.open('xb') as output, wave.open(output, 'wb') as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(48000)
                wav.writeframes((np.clip(pcm, -1, 1) * 32767).astype('<i2').tobytes())
            emit(type='result', requestId=identifier, audioPath=str(target), sha256=sha(target), sampleRate=48000,
                 durationSeconds=seconds, coldModel=cold, modelLoadMs=load_ms, synthesisMs=synthesis,
                 saveMs=(time.perf_counter() - started) * 1000, realTimeFactor=synthesis / 1000 / seconds,
                 environment={'model': lock['modelId'], 'modelSha256': lock['files'][model_path.name]['sha256'], 'voice': request['voice'], 'threads': 4, 'seed': request['seed']})
        except Exception as error:
            emit(type='error', requestId=identifier, error=str(error))


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        emit(type='fatal', error=str(error))
        raise SystemExit(1)
