param([ValidateSet('All','Bench','Extra','Fast')][string]$Mode='All')
$ErrorActionPreference='Stop'
$omniRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$omniPython = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
$omniNative = Join-Path $PSScriptRoot 'native.py'
Push-Location $omniRoot
try {
    if ($Mode -in @('All','Bench')) {
        & $omniPython $omniNative --profile f16-fa --group bench --case short iphone
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice primary benchmark failed' }
    }
    if ($Mode -in @('All','Extra')) {
        & $omniPython $omniNative --profile f16-fa --steps 8 --group listening --case thermopaste numbers hardware
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice raw listening batch failed' }
        & $omniPython $omniNative --profile f16-fa --group listening --case thermopaste hardware
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice standard-step quality controls failed' }
        & $omniPython $omniNative --profile f16-fa --steps 8 --group normalized --case numbers hardware
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice optional normalization batch failed' }
        & $omniPython $omniNative --profile f16-fa --steps 8 --group auto --case thermopaste
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice automatic voice batch failed' }
    }
    if ($Mode -in @('All','Fast')) {
        & $omniPython $omniNative --profile f16-fa --steps 16 --group fast --case short iphone
        if ($LASTEXITCODE -ne 0) { throw 'OmniVoice reduced-step batch failed' }
    }
} finally { Pop-Location }
