"""Offline speaker-row/pitch audit; pitch is NOT a speaker identity metric."""
from pathlib import Path
import sys,json,wave,hashlib
import numpy as np
import torch
from safetensors import safe_open
ROOT=Path(__file__).resolve().parents[2]
sys.path.insert(0,str(ROOT/'.runtime/llama-source-b12032/gguf-py'))
import gguf
torch.set_num_threads(4)
reader=gguf.GGUFReader(str(ROOT/'.models/qwen3-tts-0.6b-customvoice-llamacpp/talker-Q8_0.gguf'))
embedding=next(t for t in reader.tensors if t.name=='token_embd.weight')
print('embedding storage shape',embedding.data.shape,flush=True)
with safe_open(str(ROOT/'.models/qwen3-tts-0.6b-customvoice/model.safetensors'),framework='pt',device='cpu') as f:
    codec=f.get_tensor('talker.model.codec_embedding.weight').float().numpy()
    aiden=codec[2861]
    reconstructed=gguf.dequantize(embedding.data[154797:154798],embedding.tensor_type).reshape(-1)
    similarities=codec@reconstructed/(np.linalg.norm(codec,axis=1)*np.linalg.norm(reconstructed))
    report={'speakerEmbedding':{'sourceCodecId':2861,'ggufTokenId':154797,'cosineToOriginalAiden':float(similarities[2861]),'closestOriginalCodecId':int(similarities.argmax()),'relativeL2Error':float(np.linalg.norm(aiden-reconstructed)/np.linalg.norm(aiden))},'audio':[]}

def digest(path):
    with path.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()

# A simple periodicity estimate is diagnostic only, not a speaker identity test.
def pitch(path):
    with wave.open(str(path),'rb') as f:
        assert (f.getnchannels(),f.getsampwidth(),f.getcomptype())==(1,2,'NONE')
        rate=f.getframerate(); data=np.frombuffer(f.readframes(f.getnframes()),dtype='<i2').astype(float)/32768
    assert len(data) and np.isfinite(data).all()
    size=1440; hop=240; values=[]
    for start in range(0,len(data)-size,hop):
        frame=data[start:start+size];frame=frame-frame.mean()
        if np.sqrt(np.mean(frame**2))<0.015:continue
        frame=frame*np.hanning(size)
        spectrum=np.fft.rfft(frame,n=4096)
        ac=np.fft.irfft(spectrum*spectrum.conj(),n=4096)[:size]
        ac/=ac[0]+1e-15
        lo=int(rate/400);hi=int(rate/60)
        peaks=np.flatnonzero((ac[lo:hi]>ac[lo-1:hi-1])&(ac[lo:hi]>ac[lo+1:hi+1]))+lo
        if not len(peaks):continue
        best=max(ac[peaks]);peaks=peaks[ac[peaks]>=max(0.5,best*0.9)]
        if len(peaks):values.append(rate/float(peaks[0]))
    return {'path':str(path.relative_to(ROOT)),'sha256':digest(path),'sampleRate':rate,'durationSeconds':len(data)/rate,'roughF0MedianHz':float(np.median(values)) if values else None,'roughF0QuartilesHz':np.percentile(values,[25,75]).tolist() if values else [],'voicedFrames':len(values)}
for rel in ['audio-examples/qwen3-tts-0.6b-customvoice/01-compass-aiden.wav','audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/02-aiden.wav','audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.wav','audio-examples/qwen3-tts-voice-check/01-python-short-aiden.wav','audio-examples/qwen3-tts-voice-check/python-short-aiden-seed43.wav','audio-examples/qwen3-tts-voice-check/native-short-aiden-seed43.wav']:
    path=ROOT/rel
    report['audio'].append(pitch(path))
report['date']='2026-11-02'
report['method']={'frameSamples':1440,'hopSamples':240,'f0RangeHz':[60,400],'rmsFloor':0.015,'minAutocorrelation':0.5,'description':'Hann-window autocorrelation, first local peak within 90% of the strongest admissible peak. Rough voiced-frame diagnostic; octave errors and voicing errors possible. Not a speaker identity test.'}
report['matchedText']='\u042d\u0442\u043e \u043a\u043e\u043c\u043f\u0430\u0441? \u041e\u043d \u043f\u043e\u043c\u043e\u0433\u0430\u0435\u0442 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0438\u0442\u044c \u0441\u0442\u043e\u0440\u043e\u043d\u044b \u0441\u0432\u0435\u0442\u0430.'
report['pythonSeed42']=json.loads((ROOT/'audio-examples/qwen3-tts-voice-check/01-python-short-aiden.wav.json').read_text(encoding='utf-8'))
report['seed43']=json.loads((ROOT/'audio-examples/qwen3-tts-voice-check/variation-seed43.json').read_text(encoding='utf-8'))
report['nativeSeed42']={'source':'audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.json','sha256':digest(ROOT/'audio-examples/qwen3-tts-0.6b-customvoice-llamacpp-cpu/03-aiden.json')}
report['conclusion']={'correctSpeakerRowSelected':report['speakerEmbedding']['closestOriginalCodecId']==2861,'native02Equals03':report['audio'][1]['sha256']==report['audio'][2]['sha256'],'nativeAlwaysHigherObserved':report['audio'][2]['roughF0MedianHz']>report['audio'][3]['roughF0MedianHz'] and report['audio'][5]['roughF0MedianHz']>report['audio'][4]['roughF0MedianHz'],'rootCauseEstablished':False,'nativeVoiceFidelityValidated':False,'limitations':'Two seeds, different RNG and predictor temperature, different tensor precision. Pitch does not prove timbre/speaker identity. No human listening by the agent.'}
(ROOT/'docs/research/2026-11-02-qwen-tts-voice-variation.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(report,indent=2),flush=True)
