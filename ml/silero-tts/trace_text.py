"""Observe vendor text normalization, leaving its waveform computation intact."""
from pathlib import Path
import argparse
import contextlib
import hashlib
import io
import json
import string
import sys
import wave
import torch
import numpy as np

ROOT=Path(__file__).resolve().parents[2]
FOLDER=ROOT/'audio-examples/silero-tts-v5_6-ru'
sys.stdout.reconfigure(encoding='utf-8')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cases-file',default='ml/tts/benchmark-cases.json')
    parser.add_argument('--case',nargs='+')
    parser.add_argument('--output',default='text-normalization.json')
    args=parser.parse_args()
    assert Path(args.output).name==args.output and args.output.startswith('text-normalization') and args.output.endswith('.json')
    source=(ROOT/args.cases_file).resolve()
    assert source.is_relative_to(ROOT)
    output=FOLDER/args.output
    if output.exists():raise FileExistsError(output)
    lock=json.loads((ROOT/'ml/silero-tts/model-lock.json').read_text(encoding='utf-8'))
    model_file=ROOT/lock['directory']/'v5_6_ru.pt'
    with model_file.open('rb') as stream:assert hashlib.file_digest(stream,'sha256').hexdigest()==lock['files']['v5_6_ru.pt']['sha256']
    torch.set_num_threads(8);torch.set_num_interop_threads(1);torch.manual_seed(42)
    with contextlib.redirect_stdout(sys.stderr):
        model=torch.package.PackageImporter(str(model_file)).load_pickle('tts_models','model');model.to(torch.device('cpu'))
    part=model.packages[model.speaker_to_package['eugene']]
    original=part.prepare_text_input
    captured=[]
    def observe(text,lang):
        value=original(text,lang)
        captured.append({'input':text,'sentence':value[0],'cleanSentence':value[1],'hasText':value[2]})
        return value
    part.prepare_text_input=observe
    cases=json.loads(source.read_text(encoding='utf-8'))['cases']
    if args.case: cases=[c for c in cases if c['id'] in args.case]
    assert cases
    report={'modelId':lock['modelId'],'speaker':'eugene','threads':8,'sampleRate':24000,
        'phoneticMode':part.phons,'latinSymbols':''.join(c for c in string.ascii_lowercase if c in part.symbols),
        'method':'Read-only observer around prepare_text_input; original return value passed through unchanged. PCM WAV compared with uninstrumented benchmark.','cases':[]}
    for case in cases:
        if case['id']=='short-repeat':continue
        captured.clear();torch.manual_seed(42)
        with torch.inference_mode(),contextlib.redirect_stdout(sys.stderr):
            audio=model.apply_tts(text=case['text'],speaker='eugene',sample_rate=24000)
        pcm=(np.clip(audio.detach().cpu().float().numpy(),-1,1)*32767).astype('<i2')
        buffer=io.BytesIO()
        with wave.open(buffer,'wb') as writer:
            writer.setnchannels(1);writer.setsampwidth(2);writer.setframerate(24000);writer.writeframes(pcm.tobytes())
        fingerprint=hashlib.sha256(buffer.getvalue()).hexdigest()
        benchmark=json.loads((FOLDER/('bench-eugene-24k-t8-'+case['id']+'.json')).read_text(encoding='utf-8'))
        item={'id':case['id'],'rawText':case['text'],'normalizerCalls':list(captured),
            'wavSha256':fingerprint,'matchesUninstrumentedWav':fingerprint==benchmark['wav']['sha256']}
        report['cases'].append(item)
        print(json.dumps(item,ensure_ascii=False),flush=True)
    output.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')


if __name__=='__main__':main()
