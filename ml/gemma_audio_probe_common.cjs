function audioEncoderPlacement(logText, profile) {
  if (profile === 'cpu') return { device: 'CPU', evidence: 'Forced by --no-mmproj-offload' };
  const matches = [...logText.matchAll(/CLIP using (\S+) backend\r?\n[^\r\n]*projector:\s+gemma4a/g)];
  const match = matches.at(-1), expected = profile === 'vulkan-gpu-audio' ? 'Vulkan0' : 'CPU';
  if (!match || match[1] !== expected) throw Error(`Audio encoder placement not confirmed: expected ${expected}`);
  return { device: match[1], evidence: match[0] };
}
function assertComparableConfig(actual, baseline) {
  for (const key of ['model', 'repository', 'revision', 'quantization', 'projector', 'modelLockSha256',
    'contextSize', 'temperature', 'topP', 'topK', 'minP', 'seed', 'maxTokens', 'enableThinking',
    'cpuThreads', 'language', 'prompt', 'promptVersion', 'cachePrompt', 'parallel', 'reasoningFormat', 'timeoutMs']) {
    if (actual[key] !== baseline[key]) throw Error('Baseline parameter changed: ' + key);
  }
}
module.exports = { audioEncoderPlacement, assertComparableConfig };
