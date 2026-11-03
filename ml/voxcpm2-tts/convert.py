"""Lossless checkpoint-container conversion required by audio.cpp VoxCPM2."""
import json
from pathlib import Path
import torch
from safetensors import safe_open
from safetensors.torch import save_file
from prepare import ROOT, HERE, sha

def main():
    original = json.loads((HERE / 'model-lock.json').read_text(encoding='utf-8'))
    folder = ROOT / original['directory']
    path = folder / 'audiovae.pth'
    assert sha(path) == original['files']['audiovae.pth']['sha256']
    payload = torch.load(path, map_location='cpu', weights_only=True)
    state = payload.get('state_dict', payload)
    assert state and all(isinstance(t, torch.Tensor) for t in state.values())
    state = {name: t.detach().cpu().contiguous().clone() for name, t in state.items()}
    target = folder / 'audiovae.safetensors'
    if not target.exists():
        temporary = target.with_suffix('.safetensors.partial')
        save_file(state, str(temporary))
        temporary.replace(target)
    with safe_open(target, framework='pt', device='cpu') as saved:
        assert set(saved.keys()) == set(state)
        for name, tensor in state.items():
            result = saved.get_tensor(name)
            assert tensor.dtype == result.dtype and tensor.shape == result.shape and torch.equal(tensor, result), name
    native_path = ROOT / 'ml/omnivoice-tts/native-lock.json'
    result = {'sourceModelLockSha256': sha(HERE / 'model-lock.json'),
              'directory': original['directory'], 'files': {'audiovae.safetensors': {'bytes': target.stat().st_size, 'sha256': sha(target)}},
              'conversion': 'torch.load(weights_only=True); state_dict unwrap; unchanged tensor names/shapes/dtypes/values; torch.equal verified for every tensor. No weightnorm folding or quantization.',
              'tensorCount': len(state), 'scriptSha256': sha(Path(__file__)),
              'nativeLockPath': native_path.relative_to(ROOT).as_posix(), 'nativeLockSha256': sha(native_path),
              'torchVersion': torch.__version__}
    lock = HERE / 'conversion-lock.json'
    if lock.exists():
        assert json.loads(lock.read_text(encoding='utf-8')) == result
    lock.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print('CONVERTED AND VERIFIED ' + str(len(state)) + ' tensors')

if __name__ == '__main__':
    main()
