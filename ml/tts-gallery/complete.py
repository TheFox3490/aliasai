"""Complete explicitly selected six-text profiles, sequentially and resumably.

Historical controls are retained. Existing per-sample records are never rewritten.
Run with --run to synthesize; without it only creates/verifies the frozen plan.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).parent
BASE = ROOT / 'audio-examples'
STATE = ROOT / 'artifacts/tts-completion'
CASES = ['short', 'iphone', 'docker', 'gaming', 'hardware', 'numbers']
sys.stdout.reconfigure(encoding='utf-8', line_buffering=True)

def load(p):
    return json.loads(p.read_text(encoding='utf-8'))

def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def save_once(p, data):
    if p.exists():
        assert load(p) == data, 'Frozen plan differs: ' + str(p)
    else:
        with p.open('x', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.write('\n')

def profiles():
    result = []
    def add(id, model, folder, prefix, command, aliases=()):
        result.append(dict(id=id, model=model, folder=folder, prefix=prefix, command=command, aliases=list(aliases)))
    def py(family, script, *args):
        interpreter = 'tts' if family=='cosyvoice-tts' else family
        return [f'ml/{interpreter}/.venv/Scripts/python.exe', f'ml/{family}/{script}', *args]
    casefile = ['--cases-file', 'ml/tts-gallery/canonical-cases.json']
    for speaker, rate, threads, group in [('eugene', r, t, 'bench') for r in (24000,48000) for t in (4,8)] + [(s,48000,4,'voices') for s in ('aidar','baya','kseniya','xenia')]:
        prefix = f'{group}-{speaker}-{rate//1000}k-t{threads}'
        add('silero-'+prefix, 'silero', 'silero-tts-v5_6-ru', prefix,
            py('silero-tts','benchmark.py','--speaker',speaker,'--sample-rate',str(rate),'--threads',str(threads),'--group',group,*casefile))
    for voice, threads in [('Ava',1),('Ava',2),('Ava',4),('Ava',8),('Adam',4),('qwen-reference',4)]:
        stem = f'{voice.lower()}-t{threads}-s1'
        add('moss-'+stem,'moss','moss-tts-nano-onnx','bench-'+stem,
            py('moss-tts','benchmark.py','--voice',voice,'--threads',str(threads),*casefile),
            [('moss-tts-nano-onnx','listening-'+stem)])
    for engine, prefix in [('native-cpu','run-native-cpu'),('vulkan-talker','run-vulkan-talker'),('vulkan-all','run-vulkan-all'),('python','python')]:
        # Python and Vulkan-all already have both stress texts in another folder.
        add('qwen06-'+engine,'qwen06','qwen3-tts-benchmark-20261102',prefix,
            ['ml/tts/.venv/Scripts/python.exe','ml/tts/benchmark_native.py','--engine',engine,'--build','llama-qwen-tts-corrected-release-ggml','--debug-logs','--cases-file','ml/tts/number-probes.json'],
            [('qwen3-tts-number-probes-20261103',engine)])
    add('qwen17-python','qwen17','qwen3-tts-1.7b-20261103','python-1.7b',
        ['node','ml/tts/benchmark_1_7b.cjs','ml/tts-gallery/qwen17-missing-cases.json'])
    for steps, group, aliases in [(16,'fast',()),(8,'listening',()),(32,'bench',[('omnivoice-cpu','native-f16-fa-listening-n32')])]:
        prefix = f'native-f16-fa-{group}-n{steps}'
        add(f'omni-vulkan-n{steps}','omni','omnivoice-cpu',prefix,
            py('omnivoice-tts','native.py','--profile','f16-fa','--steps',str(steps),'--group',group,*casefile), aliases)
    add('omni-cpu-n32','omni','omnivoice-cpu','bench-t4-n32',
        py('omnivoice-tts','benchmark.py','--threads','4','--steps','32',*casefile))
    for backend in ('vulkan','cpu'):
        for family, model, folder, precision in [('voxcpm2-tts','vox','voxcpm2-local','f16'),('cosyvoice-tts','cosy','cosyvoice3-local','q8_0')]:
            if backend == 'cpu' and model == 'vox':
                add('vox-cpu','vox',folder,'python-cpu-s42',py(family,'official.py'))
            else:
                args = ['--backend',backend,'--precision',precision,'--timeout','7200']
                if backend == 'cpu': args += ['--cpu-portable']
                add(model+'-'+backend,model,folder,f'{precision}-{backend}-main-n10-s42',py(family,'benchmark.py',*args))
    add('chatter-cpu','chatter','chatterbox-multilingual-v3','python-v3-s42',[])
    return result

def resolve(profile, case):
    candidates = [(profile['folder'], profile['prefix']), *profile['aliases']]
    for folder, prefix in candidates:
        for stem in (prefix+'-'+case, prefix+'-'+case+'-s42'):
            p = BASE / folder / (stem+'.json')
            if not p.exists(): continue
            row = load(p)
            assert row.get('valid', row.get('status') == 'ok'), p
            assert row.get('seed', row.get('parameters',{}).get('seed')) == 42, p
            assert row.get('text',row.get('case',{}).get('text')) == canonical()[case]['text'], p
            wav = ROOT / row['wav']['path']
            assert sha(wav) == row['wav']['sha256'], p
            return wav.relative_to(BASE).as_posix()
    return None

def canonical():
    data = {}
    for file in ('ml/tts/benchmark-cases.json','ml/tts/number-probes.json'):
        data.update({r['id']:r for r in load(ROOT/file)['cases'] if r['id'] in CASES})
    assert set(data) == set(CASES)
    return data

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run',action='store_true')
    parser.add_argument('--profile',nargs='+')
    args = parser.parse_args()
    STATE.mkdir(parents=True,exist_ok=True)
    before = STATE/'preservation.json'
    if not before.exists():
        save_once(before, {p.relative_to(ROOT).as_posix():sha(p) for p in BASE.rglob('*') if p.suffix=='.wav' or (p.suffix=='.json' and p.with_suffix('.wav').exists())})
    for name, digest in load(before).items():
        assert sha(ROOT/name)==digest, 'Preserved file changed: '+name
    config = load(ROOT/'ml/tts/number-probes.json')
    config['cases'] = list(canonical().values())
    save_once(HERE/'canonical-cases.json',config)
    q17=load(ROOT/'ml/tts/benchmark-1.7b-cases.json')
    q17['cases']=[{**canonical()[c], 'seeds':[42], 'source':'ml/tts/benchmark-cases.json'} for c in ('docker','gaming')]
    save_once(HERE/'qwen17-missing-cases.json',q17)
    selected=profiles()
    if args.profile:
        assert set(args.profile) <= {p['id'] for p in selected}
        selected=[p for p in selected if p['id'] in args.profile]
    failures=[]
    # Check the whole selected queue before spending time in the first model.
    for profile in selected:
        if profile['command']:
            executable=profile['command'][0]
            assert (ROOT/executable).is_file() or shutil.which(executable), 'Missing interpreter/runtime: '+executable
    for profile in selected:
        missing=[c for c in CASES if not resolve(profile,c)]
        print(json.dumps({'profile':profile['id'],'missing':missing}),flush=True)
        if not args.run or not missing: continue
        assert profile['command'], 'No valid inference command for incomplete profile'
        jobs=[]
        if profile['id'].startswith('qwen06-'):
            assert profile['id'] != 'qwen06-python', 'Python baseline should already be complete'
            for c in missing:
                jobs.append(profile['command']+['--case',c,'--id',profile['prefix']+'-'+c])
        elif profile['id']=='qwen17-python':
            jobs=[profile['command']]
        else:
            jobs=[profile['command']+['--case',*missing]]
        for command in jobs:
            log=STATE/(profile['id']+'-'+str(time.time_ns())+'.log')
            started=time.perf_counter()
            print('START '+profile['id']+' -> '+log.name,flush=True)
            with log.open('xb') as stream:
                child=subprocess.run(command,cwd=ROOT,stdout=stream,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW)
            save_once(log.with_suffix('.run.json'),{'command':command,'exitCode':child.returncode,'wallSeconds':time.perf_counter()-started})
            if child.returncode:
                failures.append({'profile':profile['id'],'log':log.relative_to(ROOT).as_posix()})
                print('FAILED '+str(failures[-1]),flush=True)
                break
        print('DONE '+profile['id'],flush=True)
    cohorts=[]
    for p in profiles():
        cohorts.append({'id':p['id'],'model':p['model'],'records':{c:resolve(p,c) for c in CASES}})
    (HERE/'cohorts.json').write_text(json.dumps({'cases':CASES,'profiles':cohorts},ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    for name,digest in load(before).items(): assert sha(ROOT/name)==digest, name
    print(json.dumps({'profiles':len(cohorts),'complete':sum(all(p['records'].values()) for p in cohorts),'failures':failures}),flush=True)
    if failures: raise SystemExit(1)

if __name__=='__main__': main()
