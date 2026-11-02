$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$taskPatched = Join-Path $taskRoot '.runtime/llama-qwen-tts-corrected-vulkan'
$taskRelease = Join-Path $taskRoot '.runtime/llama-b12032-vulkan'
$taskDestination = Join-Path $taskRoot '.runtime/llama-qwen-tts-corrected-release-ggml'
$taskLock = Get-Content (Join-Path $taskRoot 'ml/llama-vulkan-runtime-lock.json') -Raw | ConvertFrom-Json
$taskMetadata = Get-Content (Join-Path $taskPatched 'build-result.json') -Raw | ConvertFrom-Json
New-Item -ItemType Directory -Path (Join-Path $taskDestination 'bin') -Force | Out-Null
function Copy-VerifiedFile($source, $destination, $expected) {
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw "Changed source: $source" }
    if (Test-Path -LiteralPath $destination) {
        if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) { throw "Changed destination: $destination" }
    } else { Copy-Item -LiteralPath $source -Destination $destination }
}
Copy-VerifiedFile (Join-Path $taskPatched 'bin/llama-tts.exe') (Join-Path $taskDestination 'bin/llama-tts.exe') $taskMetadata.binarySha256
foreach ($taskDll in $taskMetadata.dlls | Where-Object name -Like 'lib*.dll') {
    Copy-VerifiedFile (Join-Path $taskPatched "bin/$($taskDll.name)") (Join-Path $taskDestination "bin/$($taskDll.name)") $taskDll.sha256
}
foreach ($taskProperty in $taskLock.files.PSObject.Properties | Where-Object { $_.Name -Like 'ggml*.dll' -or $_.Name -eq 'libomp.dll' }) {
    Copy-VerifiedFile (Join-Path $taskRelease $taskProperty.Name) (Join-Path $taskDestination "bin/$($taskProperty.Name)") $taskProperty.Value.sha256
}
$taskMetadata | Add-Member -NotePropertyName ggmlCore -NotePropertyValue 'All ggml core/CPU/Vulkan DLLs from pinned official b12032 release; patched llama/mtmd built locally against the same C API revision' -Force
$taskMetadata.dlls = @(Get-ChildItem -LiteralPath (Join-Path $taskDestination 'bin') -Filter '*.dll' | ForEach-Object {
    [ordered]@{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
})
$taskMetadata | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $taskDestination 'build-result.json') -Encoding utf8
Write-Output "Prepared separate bundle: $taskDestination"
