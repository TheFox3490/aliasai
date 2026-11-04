param(
    [Parameter(Mandatory)][ValidateSet('chat','audio','speech')] [string]$Service,
    [ValidateSet('cpu','vulkan')] [string]$Backend = 'vulkan',
    [int]$Port = 0,
    [switch]$GigaamControl
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Push-Location $root
try {
    if ($Service -eq 'speech') {
        if (!$Port) { $Port = 8082 }
        $speechArgs = @('inference/speech_server.py', '--port', $Port)
        if ($GigaamControl) { $speechArgs += '--gigaam-control' }
        & ./.venv/Scripts/python.exe @speechArgs
    } elseif ($Service -eq 'chat') {
        if (!$Port) { $Port = 8080 }
        $model = Join-Path $root '.models/gemma-4-e4b-qat'
        $chatArgs = @('-m', (Join-Path $model 'gemma-4-E4B-it-qat-UD-Q4_K_XL.gguf'),
            '--mmproj', (Join-Path $model 'mmproj-BF16.gguf'), '--alias', 'gemma4-e4b', '-c', '65536',
            '--host', '127.0.0.1', '--port', $Port, '--jinja', '--threads', '8', '--parallel', '1',
            '--temp', '1.0', '--top-p', '0.95', '--top-k', '64', '--no-ui', '--no-context-shift',
            '--chat-template-kwargs', '{"enable_thinking":false}')
        if ($Backend -eq 'cpu') {
            $chatArgs += @('-ngl', '0', '--no-mmproj-offload')
            $binary = './.runtime/llama-b12032/llama-server.exe'
        } else {
            $chatArgs += @('-ngl', 'all', '--device', 'Vulkan0', '--mmproj-device', 'Vulkan0')
            $binary = './.runtime/llama-b12032-vulkan/llama-server.exe'
        }
        & $binary @chatArgs
    } else {
        if (!$Port) { $Port = 8081 }
        $runtime = if ($Backend -eq 'cpu') { 'audio-cpp-v0.9.3-cpu-portable' } else { 'audio-cpp-v0.9.3-vulkan' }
        $lock = Get-Content -Raw ml/cosyvoice-tts/model-q8_0-lock.json | ConvertFrom-Json
        $reference = @{ voice_ref = (Join-Path $root $lock.reference.path); reference_text = $lock.reference.text }
        $models = @(
            @{ id = 'gigaam-v3-ctc'; family = 'gigaam_asr'; path = '.models/gigaam-audiocpp/gigaam-v3-ctc-f16.gguf'; task = 'asr' },
            @{ id = 'qwen3-asr-0.6b'; family = 'qwen3_asr'; path = '.models/qwen3-asr-0.6b'; task = 'asr' },
            @{ id = 'http:parakeet'; family = 'parakeet_tdt'; path = '.models/parakeet-audiocpp/parakeet-tdt-0.6b-v3-q8_0.gguf'; task = 'asr' },
            @{ id = 'omni'; family = 'omnivoice'; path = '.models/omnivoice'; task = 'tts'
               voice_presets = @{ reference = $reference }; default_request_options = @{ seed = '42'; num_inference_steps = '8'; guidance_scale = '2.0'; language = 'ru' }
               session_options = @{ 'omnivoice.generator_weight_type' = 'f16'; 'omnivoice.perf_mode' = 'flash_attention' } },
            @{ id = 'cosy'; family = 'cosyvoice3'; path = '.models/cosyvoice3-0.5b-gguf/cosyvoice3-q8_0.gguf'; task = 'clon'
               voice_presets = @{ reference = $reference }; default_request_options = @{ seed = '42'; num_inference_steps = '10'; top_k = '25'; template_name = 'zero_shot' } }
        ) | Where-Object { Test-Path -LiteralPath $_.path } | ForEach-Object {
            $_.path = (Resolve-Path -LiteralPath $_.path).Path
            $_.mode = 'offline'
            $_
        }
        if (!$models.Count) { throw 'No audio.cpp models installed. See inference/README.md.' }
        $config = @{ host = '127.0.0.1'; port = $Port; backend = $Backend; threads = 4; lazy_load = $true; max_loaded_models = 2; models = @($models) }
        $file = Join-Path $root "artifacts/audiocpp-server-$Port.json"
        New-Item -ItemType Directory -Force (Split-Path -Parent $file) | Out-Null
        $config | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $file -Encoding utf8NoBOM
        & "./.runtime/$runtime/audiocpp_server.exe" --config $file --log
    }
    if ($LASTEXITCODE -ne 0) { throw "Inference server exited with code $LASTEXITCODE" }
} finally { Pop-Location }
