param([Parameter(Mandatory=$true)][ValidateSet('native-cpu','vulkan-talker','vulkan-all','python')][string]$Engine)
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Set-Location -LiteralPath $taskRoot
$taskMachinePath = Join-Path $taskRoot 'artifacts/tts-benchmark-machine.json'
if (-not (Test-Path -LiteralPath $taskMachinePath)) {
    New-Item -ItemType Directory -Path (Join-Path $taskRoot 'artifacts') -Force | Out-Null
    try {
        [ordered]@{
            cpu = (Get-CimInstance Win32_Processor | Select-Object -First 1 Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed)
            gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion)
            physicalMemoryBytes = (Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory
            powerScheme = (powercfg /getactivescheme | Out-String).Trim()
            note = 'Captured before this batch; no power-plan changes'
        } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $taskMachinePath -Encoding utf8
    } catch {
        @{ note = "Environment capture unavailable: $($_.Exception.Message)" } | ConvertTo-Json | Set-Content -LiteralPath $taskMachinePath -Encoding utf8
    }
}
if ($Engine -eq 'python') {
    & node (Join-Path $PSScriptRoot 'benchmark_python.cjs')
    exit $LASTEXITCODE
}
$taskCases = (Get-Content (Join-Path $PSScriptRoot 'benchmark-cases.json') -Raw | ConvertFrom-Json).cases
foreach ($taskCase in $taskCases) {
    $taskId = "run-$Engine-$($taskCase.id)"
    $taskResultPath = Join-Path $taskRoot "audio-examples/qwen3-tts-benchmark-20261102/$taskId.json"
    if (Test-Path -LiteralPath $taskResultPath) {
        $taskSaved = Get-Content -LiteralPath $taskResultPath -Raw | ConvertFrom-Json
        if (-not $taskSaved.valid -or $taskSaved.case.text -cne $taskCase.text -or $taskSaved.seed -ne 42) { throw 'Saved result does not match this case' }
        $taskWav = Join-Path $taskRoot $taskSaved.wav.path
        if ((Get-FileHash -LiteralPath $taskWav -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskSaved.wav.sha256) { throw 'Saved WAV changed' }
        Write-Output "RESUME $taskId"
        continue
    }
    $taskConsoleLog = Join-Path $taskRoot "artifacts/$taskId.console.log"
    Write-Output "START $taskId"
    & (Join-Path $taskRoot 'ml/tts/.venv/Scripts/python.exe') (Join-Path $PSScriptRoot 'benchmark_native.py') --engine $Engine --case $taskCase.id --id $taskId --build llama-qwen-tts-corrected-release-ggml --debug-logs *> $taskConsoleLog
    if ($LASTEXITCODE -ne 0) { Get-Content -LiteralPath $taskConsoleLog -Tail 25; exit $LASTEXITCODE }
    $taskSaved = Get-Content -LiteralPath $taskResultPath -Raw | ConvertFrom-Json
    Write-Output ("DONE {0}: synth={1:N2}s, audio={2:N2}s, RTF={3:N2}, wall={4:N2}s" -f $taskId,$taskSaved.timing.synthesisSeconds,$taskSaved.wav.durationSeconds,$taskSaved.timing.realTimeFactor,$taskSaved.wallSeconds)
}
