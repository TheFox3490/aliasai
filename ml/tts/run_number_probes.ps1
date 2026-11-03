$ErrorActionPreference='Stop'
$qwenProbeRoot=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$qwenProbePython=Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
Push-Location $qwenProbeRoot
try {
    & $qwenProbePython (Join-Path $PSScriptRoot 'prepare_number_probes.py')
    if ($LASTEXITCODE -ne 0) { throw 'Input/preservation check failed' }
    foreach ($qwenCase in @('hardware','numbers')) {
        $qwenId="vulkan-all-$qwenCase"
        $qwenResult=Join-Path $qwenProbeRoot "audio-examples/qwen3-tts-number-probes-20261103/$qwenId.json"
        if (Test-Path $qwenResult) {
            $qwenSaved=Get-Content $qwenResult -Raw | ConvertFrom-Json
            $qwenConfig=Get-Content ml/tts/number-probes.json -Raw | ConvertFrom-Json
            $qwenExpected=$qwenConfig.cases | Where-Object { $_.id -eq $qwenCase }
            if (-not $qwenSaved.valid -or $qwenSaved.case.text -cne $qwenExpected.text -or (Get-FileHash (Join-Path $qwenProbeRoot $qwenSaved.wav.path)).Hash.ToLowerInvariant() -ne $qwenSaved.wav.sha256) { throw 'Saved native probe changed' }
        } else {
            & $qwenProbePython (Join-Path $PSScriptRoot 'benchmark_native.py') --engine vulkan-all --case $qwenCase --id $qwenId --build llama-qwen-tts-corrected-release-ggml --debug-logs --cases-file ml/tts/number-probes.json --output-dir audio-examples/qwen3-tts-number-probes-20261103
            if ($LASTEXITCODE -ne 0) { throw 'Native Qwen probe failed' }
        }
    }
    & node (Join-Path $PSScriptRoot 'benchmark_python.cjs') --cases-file ml/tts/number-probes.json --output-dir audio-examples/qwen3-tts-number-probes-20261103
    if ($LASTEXITCODE -ne 0) { throw 'Official Python Qwen probe failed' }
} finally { Pop-Location }
