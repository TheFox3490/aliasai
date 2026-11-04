"""Standalone OpenAI-style HTTP server for the pinned Python speech workers."""
import argparse
from email import policy
from email.parser import BytesParser
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading
import uuid
import wave

ROOT = Path(__file__).resolve().parents[1]
ENV = {**os.environ, 'PYTHONUTF8': '1', 'PYTHONUNBUFFERED': '1',
       'HF_HUB_OFFLINE': '1', 'HF_HUB_DISABLE_TELEMETRY': '1'}
VOICES = {'eugene', 'xenia', 'aidar', 'baya', 'kseniya'}


def python(env):
    return ROOT / env / ('Scripts/python.exe' if os.name == 'nt' else 'bin/python')


class Worker:
    def __init__(self, env, script, model, lock, extra=()):
        self.command = [str(python(env)), '-u', script, '--model-dir', model, '--lock-file', lock, *extra]
        self.lock = threading.Lock()
        self.child = None

    def close(self):
        child, self.child = self.child, None
        if child is not None:
            if child.poll() is None:
                child.kill()
            child.wait()
            child.stdin.close()
            child.stdout.close()

    def request(self, payload):
        try:
            if self.child is None or self.child.poll() is not None:
                self.close()
                self.child = subprocess.Popen(self.command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                              text=True, encoding='utf-8', cwd=ROOT, env=ENV)
                ready = json.loads(self.child.stdout.readline())
                if ready.get('type') != 'ready':
                    raise RuntimeError(ready.get('error', 'Worker did not start'))
            self.child.stdin.write(json.dumps(payload, ensure_ascii=False) + '\n')
            self.child.stdin.flush()
            while True:
                result = json.loads(self.child.stdout.readline())
                if result.get('requestId') != payload['requestId']:
                    raise RuntimeError('Unexpected worker response')
                if result['type'] == 'result':
                    return result
                if result['type'] == 'error':
                    raise ValueError(result['error'])
        except ValueError as error:
            if isinstance(error, json.JSONDecodeError):
                self.close()
                raise RuntimeError('Worker stopped without a response') from error
            raise
        except Exception:
            self.close()
            raise


def split_speech(text, limit=240):
    remaining = text.strip()
    while len(remaining) > limit:
        window = remaining[:limit + 1]
        boundaries = list(re.finditer(r'(?:[.!?…;](?=\s)|\n+)', window))
        index = boundaries[-1].end() if boundaries and boundaries[-1].end() >= limit // 3 else window.rfind(' ')
        index = index if 0 < index <= limit else limit
        yield remaining[:index].strip()
        remaining = remaining[index:].lstrip()
    if remaining:
        yield remaining


def synthesize(worker, directory, text, voice):
    if not isinstance(text, str) or not text.strip() or len(text) > 16000 or voice not in VOICES:
        raise ValueError('Expected valid Silero text and voice')
    output = io.BytesIO()
    with worker.lock, wave.open(output, 'wb') as merged:
        merged.setparams((1, 2, 48000, 0, 'NONE', 'not compressed'))
        for index, part in enumerate(split_speech(text)):
            identifier = uuid.uuid4().hex
            target = directory / (identifier + '.wav')
            try:
                worker.request({'requestId': identifier, 'text': part, 'voice': voice, 'seed': 42})
                with wave.open(str(target), 'rb') as audio:
                    if audio.getparams()[:3] != (1, 2, 48000):
                        raise RuntimeError('Unexpected Silero audio format')
                    pause_frames = 3840 if index else 0
                    if merged.getnframes() + pause_frames + audio.getnframes() > 300 * 48000:
                        raise ValueError('Озвучка превышает пять минут. Выберите более короткий фрагмент.')
                    if pause_frames:
                        merged.writeframesraw(b'\0' * (pause_frames * 2))
                    merged.writeframesraw(audio.readframes(audio.getnframes()))
            finally:
                target.unlink(missing_ok=True)
    return output.getvalue()


def handler(directory, workers):
    class SpeechHandler(BaseHTTPRequestHandler):
        def setup(self):
            super().setup()
            self.connection.settimeout(25)

        def send_body(self, status, data, content_type='application/json'):
            body = json.dumps(data, ensure_ascii=False).encode() if content_type == 'application/json' else data
            self.send_response(status)
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == '/health':
                self.send_body(200, {'status': 'ok'})
            elif self.path == '/v1/models':
                self.send_body(200, {'object': 'list', 'data': [{'id': key, 'object': 'model'} for key in workers]})
            else:
                self.send_body(404, {'error': {'message': 'Unknown route'}})

        def do_POST(self):
            try:
                length = int(self.headers.get('Content-Length', '0'))
                content_type = self.headers.get('Content-Type', '')
                if not 0 < length <= 8_000_000:
                    raise ValueError('Invalid request size')
                body = self.rfile.read(length)
                if self.path == '/v1/audio/transcriptions' and content_type.startswith('multipart/form-data'):
                    parts = BytesParser(policy=policy.default).parsebytes(
                        f'Content-Type: {content_type}\r\n\r\n'.encode() + body)
                    fields = {part.get_param('name', header='content-disposition'): part.get_payload(decode=True)
                              for part in parts.iter_parts()}
                    model = fields.get('model', b'').decode()
                    threads = int(fields.get('threads', b'8'))
                    if model not in workers or model == 'silero' or threads not in (4, 8) or not fields.get('file'):
                        raise ValueError('Expected audio file and a configured ASR model')
                    worker = workers[model]
                    with tempfile.NamedTemporaryFile(dir=directory, suffix='.wav', delete=False) as temp:
                        path = Path(temp.name)
                        temp.write(fields['file'])
                    try:
                        with worker.lock:
                            result = worker.request({'requestId': uuid.uuid4().hex, 'audioPath': str(path),
                                                     'sha256': hashlib.sha256(fields['file']).hexdigest(), 'threads': threads})
                        self.send_body(200, {'model': model, **{key: result[key] for key in
                                       ('text', 'modelLoadMs', 'inferenceMs', 'coldModel', 'environment', 'segments')}})
                    finally:
                        path.unlink(missing_ok=True)
                elif self.path == '/v1/audio/speech' and content_type.startswith('application/json'):
                    data = json.loads(body)
                    if data.get('model') != 'silero' or data.get('response_format', 'wav') != 'wav':
                        raise ValueError('Expected silero and WAV format')
                    self.send_body(200, synthesize(workers['silero'], directory, data.get('input'), data.get('voice')), 'audio/wav')
                elif self.path == '/aliasai/normalize' and content_type.startswith('application/json'):
                    data = json.loads(body)
                    if data.get('latin') not in ('preserve', 'cyrillic') or not isinstance(data.get('text'), str) or len(data['text']) > 16000:
                        raise ValueError('Invalid normalization input')
                    result = subprocess.run([str(python('ml/tts-normalization/.venv')), 'ml/tts-normalization/normalize_text.py'],
                                            input=body, stdout=subprocess.PIPE, cwd=ROOT, env=ENV, timeout=25, check=True)
                    self.send_body(200, json.loads(result.stdout))
                else:
                    self.send_body(404, {'error': {'message': 'Unknown route or content type'}})
            except (ConnectionError, TimeoutError):
                return
            except (TypeError, ValueError) as error:
                self.send_body(400, {'error': {'message': str(error)}})
            except Exception as error:
                self.log_error('%s', error)
                self.send_body(502, {'error': {'message': 'Local speech worker failed'}})
    return SpeechHandler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--port', type=int, default=8082)
    parser.add_argument('--gigaam-control', action='store_true')
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='aliasai-speech-') as scratch:
        directory = Path(scratch)
        workers = {
            'whisper-small': Worker('.venv', 'ml/asr_worker.py', '.models/faster-whisper-small', 'ml/model-lock.json'),
            'silero': Worker('ml/silero-tts/.venv', 'ml/silero-tts/worker.py', '.models/silero-tts-v5_6-ru',
                             'ml/silero-tts/model-lock.json', ('--output-dir', str(directory))),
        }
        if args.gigaam_control:
            workers['http:gigaam-onnx'] = Worker('.venv', 'ml/gigaam_worker.py', '.models/gigaam-v3-ctc-int8', 'ml/gigaam-model-lock.json')
        try:
            with ThreadingHTTPServer(('127.0.0.1', args.port), handler(directory, workers)) as server:
                print(f'AliasAI Speech http://127.0.0.1:{args.port}/v1', flush=True)
                server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            for worker in workers.values():
                worker.close()


if __name__ == '__main__':
    main()
