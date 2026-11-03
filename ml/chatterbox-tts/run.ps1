$ErrorActionPreference='Stop'
$chatterRoot=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Push-Location $chatterRoot
try {
    & ./ml/tts/.venv/Scripts/python.exe ml/chatterbox-tts/prepare_aux.py
    if ($LASTEXITCODE -ne 0) { throw 'Auxiliary model integrity check failed' }
    $chatterPreviousCache=$env:PKUSEG_HOME
    try {
        $env:PKUSEG_HOME=Join-Path $chatterRoot '.models/chatterbox-multilingual-v3/aux/pkuseg'
        & ./ml/chatterbox-tts/.venv/Scripts/python.exe ml/chatterbox-tts/benchmark.py
        if ($LASTEXITCODE -ne 0) { throw 'Chatterbox benchmark failed' }
    } finally {
        if ($null -eq $chatterPreviousCache) { Remove-Item Env:PKUSEG_HOME -ErrorAction SilentlyContinue }
        else { $env:PKUSEG_HOME=$chatterPreviousCache }
    }
} finally { Pop-Location }
