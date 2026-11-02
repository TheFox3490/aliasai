$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$taskTools = Join-Path $taskRoot '.runtime/qwen-tts-native-tools'
$taskLock = Get-Content (Join-Path $PSScriptRoot 'native-toolchain-lock.json') -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Path $taskTools -Force | Out-Null
foreach ($taskAsset in $taskLock.assets) {
    $taskArchive = Join-Path $taskTools $taskAsset.name
    if (-not (Test-Path -LiteralPath $taskArchive)) {
        Write-Output ('Downloading {0} ({1} bytes)' -f $taskAsset.name, $taskAsset.bytes)
        Invoke-WebRequest -Uri $taskAsset.url -OutFile $taskArchive
    }
    $taskHash = (Get-FileHash -LiteralPath $taskArchive -Algorithm SHA256).Hash.ToLowerInvariant()
    if ((Get-Item -LiteralPath $taskArchive).Length -ne $taskAsset.bytes -or $taskHash -ne $taskAsset.sha256) {
        throw ('Tool archive integrity mismatch: {0}' -f $taskArchive)
    }
    $taskDirectory = Join-Path $taskTools $taskAsset.directory
    if (-not (Test-Path -LiteralPath $taskDirectory)) {
        if ($taskAsset.name -eq 'ninja-win.zip') {
            Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskDirectory
        } else {
            Expand-Archive -LiteralPath $taskArchive -DestinationPath $taskTools
        }
    }
    Write-Output ('Verified: {0}' -f $taskAsset.name)
}
Write-Output 'Portable tools prepared; system PATH and registry unchanged.'
