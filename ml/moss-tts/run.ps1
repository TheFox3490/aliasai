param([ValidateSet('All','Bench','Listening')][string]$Mode='All')
$ErrorActionPreference='Stop'
$mossRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$mossPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
$mossScript = Join-Path $PSScriptRoot 'benchmark.py'
Push-Location $mossRoot
try {
    if ($Mode -in @('All','Bench')) {
        foreach ($mossProfile in @(@('Ava',4),@('Ava',8),@('Ava',2),@('Adam',4),@('qwen-reference',4))) {
            & $mossPython $mossScript --group bench --voice $mossProfile[0] --threads $mossProfile[1]
            if ($LASTEXITCODE -ne 0) { throw 'MOSS benchmark profile failed' }
        }
    }
    if ($Mode -in @('All','Listening')) {
        foreach ($mossVoice in @('Ava','qwen-reference')) {
            & $mossPython $mossScript --group listening --voice $mossVoice --threads 4
            if ($LASTEXITCODE -ne 0) { throw 'MOSS listening profile failed' }
        }
    }
    if ($Mode -in @('All','Bench')) {
        & $mossPython $mossScript --group bench --voice Ava --threads 1
        if ($LASTEXITCODE -ne 0) { throw 'MOSS single-thread control failed' }
    }
} finally { Pop-Location }
