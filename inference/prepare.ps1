param(
    [Parameter(Mandatory)][ValidateSet('chat','audio','speech')][string]$Service,
    [switch]$GigaamControl,
    [ValidateSet('qwen','omni','cosy')][string[]]$AudioModels = @()
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    uv sync --locked
    $python = './.venv/Scripts/python.exe'
    if ($Service -eq 'chat') {
        & $python ml/prepare_gemma.py
        if (!(Test-Path .runtime/llama-b12032/llama-server.exe)) { & $python ml/prepare_llama.py }
        if (!(Test-Path .runtime/llama-b12032-vulkan/llama-server.exe)) { & $python ml/prepare_llama_vulkan.py }
    } elseif ($Service -eq 'audio') {
        New-Item -ItemType Directory -Force .runtime, .models/gigaam-audiocpp | Out-Null
        if (!(Test-Path .runtime/audio-cpp-v0.9.3-vulkan/audiocpp_server.exe)) { & $python ml/omnivoice-tts/prepare_native.py }
        $file = '.models/gigaam-audiocpp/gigaam-v3-ctc-f16.gguf'
        $expected = 'DA89E41A9BD7DBC06097DDA4478DB7DE1A999BD8BB937341ED5B2F13461A0B84'
        if (!(Test-Path -LiteralPath $file)) {
            $url = 'https://huggingface.co/audio-cpp/audio.cpp-gguf/resolve/83c5d96c03023ff5a7712570d057ce26c8769f98/GigaAM-ASR-GGUF/gigaam-v3-ctc-f16.gguf'
            curl.exe --fail --location --retry 2 --output "$file.part" $url
            if ((Get-FileHash -LiteralPath "$file.part").Hash -ne $expected) { throw 'GigaAM GGUF checksum mismatch.' }
            Move-Item -LiteralPath "$file.part" -Destination $file
        }
        if ((Get-FileHash -LiteralPath $file).Hash -ne $expected) { throw 'GigaAM GGUF checksum mismatch.' }
        if ('qwen' -in $AudioModels) { & $python ml/prepare_qwen.py }
        if ('omni' -in $AudioModels) { & $python inference/prepare-audio.py omni }
        if ('cosy' -in $AudioModels) { & $python inference/prepare-audio.py cosy }
    } else {
        uv sync --locked --project ml/silero-tts
        uv sync --locked --project ml/tts-normalization
        & $python ml/prepare_model.py
        & $python ml/silero-tts/prepare.py
        if ($GigaamControl) { & $python ml/prepare_gigaam.py }
    }
} finally { Pop-Location }
