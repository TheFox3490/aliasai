param([ValidateSet('native','official','stream','asr','summary','all')][string]$Mode = 'native')
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
function Invoke-CheckedPython {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Research step failed: $($Arguments[0]), code $LASTEXITCODE" }
}
Push-Location $projectRoot
try {
    if ($Mode -in @('native','all')) {
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/convert.py')
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/benchmark.py')
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/benchmark.py','--seed','43','--case','hardware','numbers')
    }
    if ($Mode -in @('official','all')) {
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/official.py')
    }
    if ($Mode -in @('stream','all')) {
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/streaming.py')
    }
    if ($Mode -in @('asr','all')) {
        Invoke-CheckedPython (Join-Path $projectRoot '.venv/Scripts/python.exe') @('ml/tts/check_number_probes.py','--output-dir','audio-examples/voxcpm2-local','--sample-glob','*-s4[23]-[a-z]*.json')
    }
    if ($Mode -in @('summary','all')) {
        Invoke-CheckedPython $python @('ml/tts-gallery/build.py', '--zip')
        Invoke-CheckedPython $python @('ml/voxcpm2-tts/preservation.py')
    }
} finally { Pop-Location }
