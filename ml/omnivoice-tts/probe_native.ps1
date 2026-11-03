param([ValidateSet('F32','F16FA')][string]$Profile='F32')
$ErrorActionPreference='Stop'
$omniRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$omniStem = if ($Profile -eq 'F32') { 'omnivoice-vulkan-probe' } else { 'omnivoice-vulkan-f16-fa-probe' }
$omniWave = Join-Path $omniRoot "artifacts/$omniStem.wav"
$omniLog = Join-Path $omniRoot "artifacts/$omniStem.log"
if ((Test-Path $omniWave) -and (Test-Path $omniLog)) { Write-Output "Existing probe retained: $omniStem"; return }
if ((Test-Path $omniWave) -or (Test-Path $omniLog)) { throw 'Partial probe already exists; preserve it and recover separately' }
$omniCase = (Get-Content (Join-Path $omniRoot 'ml/tts/benchmark-cases.json') -Raw | ConvertFrom-Json).cases[0].text
$omniArgs = @('--task','tts','--family','omnivoice','--model',(Join-Path $omniRoot '.models/omnivoice'),
    '--backend','vulkan','--device','0','--threads','4','--language','ru','--seed','42',
    '--num-inference-steps','32','--guidance-scale','2','--voice-ref',
    (Join-Path $omniRoot 'audio-examples/qwen3-tts-benchmark-20261102/python-short.wav'),
    '--reference-text',$omniCase,'--text',$omniCase,'--out',$omniWave,'--metrics','--log')
if ($Profile -eq 'F16FA') { $omniArgs += @('--session-option','omnivoice.generator_weight_type=f16','--session-option','omnivoice.perf_mode=flash_attention') }
$omniMachine = Join-Path $omniRoot 'artifacts/omnivoice-machine.json'
if (-not (Test-Path $omniMachine)) {
    [pscustomobject]@{date=(Get-Date -Format yyyy-MM-dd);
        cpu=(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors);
        memory=(Get-CimInstance Win32_ComputerSystem | Select-Object TotalPhysicalMemory);
        gpu=(Get-CimInstance Win32_VideoController | Select-Object Name,DriverVersion);
        power=(powercfg /getactivescheme);note='Ordinary desktop; frequency, thermal and background load uncontrolled.'
    } | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $omniMachine
}
& (Join-Path $omniRoot '.runtime/audio-cpp-v0.9.3-vulkan/audiocpp_cli.exe') @omniArgs *> $omniLog
if ($LASTEXITCODE -ne 0) { throw "Probe failed; diagnostic log retained: $omniLog" }
