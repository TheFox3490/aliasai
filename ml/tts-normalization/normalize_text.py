"""Read an isolated normalization request from stdin and return JSON."""
import json
import sys

from ru_normalizr import Normalizer, NormalizeOptions
from guarded import prepare_spans

request = json.load(sys.stdin)
cyrillic = request['latin'] == 'cyrillic'
text = prepare_spans(request['text'], replace_names=cyrillic)
print(json.dumps({'text': Normalizer(NormalizeOptions(mode='tts' if cyrillic else 'safe')).normalize(text)}, ensure_ascii=False))
