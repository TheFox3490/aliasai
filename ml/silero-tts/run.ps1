param([ValidateSet('Benchmark','Voices','Extra','All')][string]$Mode='All')
$ErrorActionPreference='Stop'
$taskRoot=(Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Set-Location -LiteralPath $taskRoot
$taskPython=Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if ($Mode -in @('Benchmark','All')) {
    foreach ($taskRate in @(24000,48000)) {
        foreach ($taskThreads in @(8,4)) {
            & $taskPython (Join-Path $PSScriptRoot 'benchmark.py') --sample-rate $taskRate --threads $taskThreads --speaker eugene --group bench
            if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        }
    }
}
if ($Mode -in @('Voices','All')) {
    foreach ($taskSpeaker in @('aidar','baya','kseniya','xenia')) {
        & $taskPython (Join-Path $PSScriptRoot 'benchmark.py') --sample-rate 48000 --threads 4 --speaker $taskSpeaker --group voices
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}
if ($Mode -in @('Extra','All')) {
    foreach ($taskSpeaker in @('eugene','aidar','baya','kseniya','xenia')) {
        & $taskPython (Join-Path $PSScriptRoot 'benchmark.py') --sample-rate 48000 --threads 4 --speaker $taskSpeaker --group listening
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    foreach ($taskRate in @(24000,48000)) {
        & $taskPython (Join-Path $PSScriptRoot 'benchmark.py') --sample-rate $taskRate --threads 4 --speaker eugene --group adapted
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
}
