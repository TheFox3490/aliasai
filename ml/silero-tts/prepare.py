"""Pin one official Silero package and its catalog/license provenance."""
import hashlib
import json
import shutil
import subprocess
from pathlib import Path
import urllib.error
import urllib.request
import uuid

ROOT = Path(__file__).resolve().parents[2]
REVISION = 'e382298387332f2bf461fe6eadfde99104611b0c'
MODEL_ID = 'v5_6_ru'
DIRECTORY = ROOT / '.models/silero-tts-v5_6-ru'
LOCK = ROOT / 'ml/silero-tts/model-lock.json'
SOURCES = {name:f'https://raw.githubusercontent.com/snakers4/silero-models/{REVISION}/{name}' for name in ('models.yml','README.md','LICENSE')}
SOURCES['v5_6_ru.pt'] = 'https://models.silero.ai/models/tts/ru/v5_6_ru.pt'


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def main():
    DIRECTORY.mkdir(parents=True,exist_ok=True)
    previous = json.loads(LOCK.read_text(encoding='utf-8')) if LOCK.exists() else None
    if previous and (previous['modelId'] != MODEL_ID or previous['catalogRevision'] != REVISION):
        raise ValueError('Pinned model/catalog changed')
    files = {}
    for name,url in SOURCES.items():
        target = DIRECTORY / name
        if not target.exists():
            temporary = DIRECTORY / (name + '.' + uuid.uuid4().hex + '.partial')
            print('Downloading '+url,flush=True)
            request = urllib.request.Request(url,headers={'User-Agent':'AliasAI local speech research'})
            count = 0
            try:
                with urllib.request.urlopen(request,timeout=60) as source, temporary.open('xb') as output:
                    while block := source.read(2*1024*1024):
                        count += len(block)
                        if count > 1024*1024*1024:
                            raise ValueError('Unexpectedly large asset')
                        output.write(block)
            except urllib.error.URLError:
                # Windows Schannel can negotiate with the vendor endpoint when
                # the bundled Python OpenSSL cannot. Certificate checks stay on.
                curl = shutil.which('curl.exe')
                if not curl:
                    raise
                temporary = DIRECTORY / (name + '.' + uuid.uuid4().hex + '.partial')
                subprocess.run([curl,'--fail','--location','--retry','2','--connect-timeout','20',
                    '--max-time','600','--output',str(temporary),url],check=True)
            temporary.rename(target)
        entry = {'url':url,'bytes':target.stat().st_size,'sha256':sha(target)}
        if previous and entry != previous['files'][name]:
            raise ValueError('Official asset differs from committed lock: '+name)
        files[name] = entry
    catalog = (DIRECTORY/'models.yml').read_text(encoding='utf-8')
    if MODEL_ID not in catalog or SOURCES['v5_6_ru.pt'] not in catalog:
        raise ValueError('Model URL missing from pinned official catalog')
    manifest = {'repository':'snakers4/silero-models','catalogRevision':REVISION,'modelId':MODEL_ID,
        'directory':str(DIRECTORY.relative_to(ROOT)),'files':files,
        'licenseHeading':(DIRECTORY/'LICENSE').read_text(encoding='utf-8').splitlines()[0],
        'note':'Model URL is vendor-hosted and mutable; local content pinned by SHA256, not by a weight repository revision. First download is trust-on-first-use; later runs require exact committed hashes.'}
    if previous and previous != manifest:
        raise ValueError('Manifest differs')
    LOCK.write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps(manifest,ensure_ascii=False,indent=2))


if __name__ == '__main__':
    main()
