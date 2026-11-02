$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$taskSource = Join-Path $taskRoot '.runtime/llama-qwen-tts-corrected-src'
$taskBuild = Join-Path $taskRoot '.runtime/llama-qwen-tts-corrected-vulkan'
$taskTools = Join-Path $taskRoot '.runtime/qwen-tts-native-tools'
$taskCompiler = Join-Path $taskTools 'llvm-mingw-20261020-ucrt-x86_64/bin'
$taskCmake = Join-Path $taskTools 'cmake-4.4.5-windows-x86_64/bin/cmake.exe'
$taskNinja = Join-Path $taskTools 'ninja-1.13.2/ninja.exe'
$taskRevision = 'dde879bc4f954b809892fd0d660515f42536394a'
$taskPatchPath = Join-Path $PSScriptRoot 'llamacpp-voice-corrected.patch'
if (-not (Test-Path -LiteralPath $taskSource)) {
    & git clone --shared --no-hardlinks (Join-Path $taskRoot '.runtime/llama-source-b12032') $taskSource
    if ($LASTEXITCODE -ne 0) { throw 'Source clone failed' }
}
if ((& git -C $taskSource rev-parse HEAD) -ne $taskRevision) { throw 'Unexpected source revision' }
$taskDiff = ((& git -C $taskSource diff HEAD --binary) -join "`n").TrimEnd()
$taskPatch = (Get-Content -LiteralPath $taskPatchPath -Raw).Replace("`r`n", "`n").TrimEnd()
if (-not $taskDiff) {
    & git -C $taskSource apply $taskPatchPath
    if ($LASTEXITCODE -ne 0) { throw 'CustomVoice patch failed' }
} elseif ($taskDiff -ne $taskPatch) {
    throw 'Experimental checkout contains unexpected changes'
}
New-Item -ItemType Directory -Path $taskBuild -Force | Out-Null
$taskSavedPath = $env:PATH
try {
    $env:PATH = $taskCompiler + ';' + $env:PATH
    $taskArguments = @(
        '-S', $taskSource, '-B', $taskBuild, '-G', 'Ninja',
        "-DCMAKE_MAKE_PROGRAM=$taskNinja",
        "-DCMAKE_C_COMPILER=$taskCompiler/x86_64-w64-mingw32-clang.exe",
        "-DCMAKE_CXX_COMPILER=$taskCompiler/x86_64-w64-mingw32-clang++.exe",
        '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc', '-DCMAKE_SHARED_LINKER_FLAGS=-static-libstdc++ -static-libgcc',
        '-DCMAKE_C_FLAGS=-D_WIN32_WINNT=0x0A00', '-DCMAKE_CXX_FLAGS=-D_WIN32_WINNT=0x0A00',
        '-DBUILD_SHARED_LIBS=ON', '-DGGML_BACKEND_DL=ON', '-DGGML_VULKAN=OFF', '-DGGML_NATIVE=OFF',
        '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON', '-DGGML_OPENMP=OFF',
        '-DLLAMA_OPENSSL=OFF', '-DLLAMA_SUBPROCESS=OFF', '-DMTMD_VIDEO=OFF',
        '-DLLAMA_BUILD_TESTS=OFF', '-DLLAMA_BUILD_EXAMPLES=OFF',
        '-DLLAMA_BUILD_SERVER=OFF', '-DLLAMA_BUILD_APP=OFF', '-DLLAMA_BUILD_TOOLS=ON'
    )
    $taskTimer = [Diagnostics.Stopwatch]::StartNew()
    & $taskCmake @taskArguments *> (Join-Path $taskBuild 'configure.log')
    if ($LASTEXITCODE -ne 0) {
        Get-Content (Join-Path $taskBuild 'configure.log') -Tail 35
        throw 'CMake configure failed'
    }
    Write-Output 'Configured isolated shared build for the pinned Vulkan backend plugin.'
    & $taskCmake --build $taskBuild --target llama-tts ggml-cpu --parallel 6 *> (Join-Path $taskBuild 'build.log')
    if ($LASTEXITCODE -ne 0) {
        Get-Content (Join-Path $taskBuild 'build.log') -Tail 45
        throw 'Native build failed'
    }
    $taskTimer.Stop()
    # Reuse the pinned release backend through ggml's C plugin API. The patched
    # llama/mtmd and ggml core remain our own isolated build of the same revision.
    $taskRuntimeLock = Get-Content (Join-Path $taskRoot 'ml/llama-vulkan-runtime-lock.json') -Raw | ConvertFrom-Json
    $taskPluginSource = Join-Path $taskRoot '.runtime/llama-b12032-vulkan/ggml-vulkan.dll'
    $taskExpectedPluginHash = $taskRuntimeLock.files.'ggml-vulkan.dll'.sha256
    if ((Get-FileHash -LiteralPath $taskPluginSource -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedPluginHash) {
        throw 'Pinned Vulkan backend changed'
    }
    $taskPluginDestination = Join-Path $taskBuild 'bin/ggml-vulkan.dll'
    if (Test-Path -LiteralPath $taskPluginDestination) {
        if ((Get-FileHash -LiteralPath $taskPluginDestination -Algorithm SHA256).Hash.ToLowerInvariant() -ne $taskExpectedPluginHash) {
            throw 'Existing experimental Vulkan backend has unexpected contents'
        }
    } else {
        Copy-Item -LiteralPath $taskPluginSource -Destination $taskPluginDestination
    }
    $taskBinary = Join-Path $taskBuild 'bin/llama-tts.exe'
    $taskMetadata = [ordered]@{
        revision = $taskRevision
        patchSha256 = (Get-FileHash -LiteralPath $taskPatchPath -Algorithm SHA256).Hash.ToLowerInvariant()
        configureArguments = $taskArguments
        elapsedSeconds = $taskTimer.Elapsed.TotalSeconds
        compilerVersion = @(& (Join-Path $taskCompiler 'clang.exe') --version)
        cmakeVersion = @(& $taskCmake --version)
        ninjaVersion = @(& $taskNinja --version)
        binary = 'bin/llama-tts.exe'
        binarySha256 = (Get-FileHash -LiteralPath $taskBinary -Algorithm SHA256).Hash.ToLowerInvariant()
        binaryBytes = (Get-Item -LiteralPath $taskBinary).Length
        backendPlugin = [ordered]@{ source = $taskPluginSource; sha256 = $taskExpectedPluginHash; mechanism = 'Pinned b12032 Vulkan backend loaded via ggml C plugin API' }
        dlls = @(Get-ChildItem -LiteralPath (Join-Path $taskBuild 'bin') -Filter '*.dll' | ForEach-Object {
            [ordered]@{ name = $_.Name; bytes = $_.Length; sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant() }
        })
    }
    $taskMetadata | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $taskBuild 'build-result.json') -Encoding utf8
    $taskMetadata | ConvertTo-Json -Depth 5
} finally {
    $env:PATH = $taskSavedPath
}

