"""Build immutable full-WAV ASR inputs from the completed comparison cohorts."""
import json
from pathlib import Path
from complete import ROOT, HERE, BASE, CASES, sha, load, save_once

folder=BASE/'completion-asr'
folder.mkdir(exist_ok=True)
cohorts=load(HERE/'cohorts.json')
assert all(all(p['records'].values()) for p in cohorts['profiles']), 'Finish synthesis first'
seen={}
def add(case,identifier):
    wav=BASE/identifier
    digest=sha(wav)
    text=next(c['text'] for c in load(HERE/'canonical-cases.json')['cases'] if c['id']==case)
    row={'id':'tts-'+digest,'valid':True,'case':{'id':case,'text':text},'wav':{'path':wav.relative_to(ROOT).as_posix(),'sha256':digest}}
    if digest in seen:
        # ASR receives no source-text hints. Even identical failed outputs for
        # different prompts share one recognition; metrics use each catalog row's
        # own source text later, not this representative input's annotation.
        return
    seen[digest]=row
    save_once(folder/('sample-'+digest+'.json'),row)
for profile in cohorts['profiles']:
    for case, identifier in profile['records'].items(): add(case,identifier)
for case in ('short','iphone'):
    p=BASE/'omnivoice-cpu'/('probe-replay-n16-'+case+'.json')
    row=load(p)
    assert row['status']=='ok' and sha(ROOT/row['wav']['path'])==row['wav']['sha256']
    add(case,(ROOT/row['wav']['path']).relative_to(BASE).as_posix())
print(json.dumps({'profiles':len(cohorts['profiles']),'measurements':len(cohorts['profiles'])*len(CASES),'timingReplays':2,'uniqueWavs':len(seen)}))
