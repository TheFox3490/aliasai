"""Remove superseded HTML players only, retaining the shared player/shortcut."""
import json
from pathlib import Path
from complete import ROOT, BASE, STATE, sha

base=BASE.resolve()
keep={(base/'index.html'),(base/'comparison/index.html')}
targets=[p.resolve() for p in base.rglob('*.html') if p.resolve() not in keep]
assert all(p.is_relative_to(base) and p.suffix=='.html' for p in targets)
manifest={p.relative_to(ROOT).as_posix():sha(p) for p in targets}
STATE.mkdir(parents=True,exist_ok=True)
if manifest:
    out=STATE/'retired-html.json'
    assert not out.exists(), 'Preserve the previous retirement manifest'
    out.write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
for p in targets: p.unlink()
assert {p.resolve() for p in base.rglob('*.html')} <= keep
print(json.dumps({'removedHtml':len(targets),'remainingHtml':sorted(str(p.relative_to(base)) for p in base.rglob('*.html'))}))
