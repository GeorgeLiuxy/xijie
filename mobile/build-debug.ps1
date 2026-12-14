param(
    [string]$Jdk = $env:JAVA_HOME,
    [string]$Sdk = $env:ANDROID_HOME,
    [string]$Origin = 'http://127.0.0.1:5174',
    [string]$WechatAppId = $env:XIJIE_WECHAT_ANDROID_APP_ID,
    [switch]$BundledPreview,
    [switch]$OfflineModels,
    [switch]$LocalChat,
    [switch]$SplitModels,
    [string]$ModelSourceApk = (Join-Path $PSScriptRoot 'artifacts/xijie-local-arm64.apk'),
    [string]$DebugKeystore = $env:XIJIE_DEBUG_KEYSTORE,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$mobileRoot = $PSScriptRoot
if ($SplitModels) {
    if (!$BundledPreview -or !$OfflineModels -or !$LocalChat) {
        throw 'Split models require -BundledPreview -OfflineModels -LocalChat.'
    }
    if (!$DebugKeystore) {
        $DebugKeystore = Join-Path $mobileRoot '.android-user-home/debug.keystore'
    }
    $ModelSourceApk = (Resolve-Path -LiteralPath $ModelSourceApk).Path
}
if ($LocalChat) { $OfflineModels = $true }
if ($OfflineModels -and !$BundledPreview) { throw 'Offline models require -BundledPreview.' }
if ($WechatAppId -and $WechatAppId -cnotmatch '^wx[0-9a-fA-F]{16}$') { throw 'WechatAppId must be the approved public WeChat mobile AppID or empty.' }
if ($Origin -cnotmatch '^http://127\.0\.0\.1:([1-9][0-9]{0,4})/?$' -or [int]$Matches[1] -gt 65535) {
    throw 'Debug Origin must be an HTTP 127.0.0.1 origin with an explicit port (1-65535), without credentials, a path, query or fragment.'
}
$Origin = $Origin.TrimEnd('/')
if (-not $Jdk) { throw 'Set JAVA_HOME or pass -Jdk with the JDK 21 installation path.' }
if (-not $Sdk) { $Sdk = $env:ANDROID_SDK_ROOT }
if (-not $Sdk) { $Sdk = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
foreach ($required in @("$Jdk/bin/java.exe", "$Sdk/platforms/android-36/android.jar")) {
    if (-not (Test-Path -LiteralPath $required)) { throw "Required local build input missing: $required" }
}
foreach ($folder in @('.android-user-home', '.tmp', 'artifacts')) {
    New-Item -ItemType Directory -Force -Path (Join-Path $mobileRoot $folder) | Out-Null
}
# Stage only the debug overlay; keep the checked-in default and release assets intact.
$debugAssets = Join-Path $mobileRoot ('.tmp/debug-assets-' + [guid]::NewGuid().ToString('N'))
Copy-Item -LiteralPath (Join-Path $mobileRoot 'android/app/src/debug/assets') -Destination $debugAssets -Recurse
$debugConfigPath = Join-Path $debugAssets 'capacitor.config.json'
$debugConfig = Get-Content -LiteralPath $debugConfigPath -Raw | ConvertFrom-Json
$offlinePath = Join-Path (Join-Path $debugAssets $debugConfig.webDir) $debugConfig.server.errorPath
$offlineHtml = [IO.File]::ReadAllText($offlinePath)
$templateHref = 'href="' + $debugConfig.server.url.TrimEnd('/') + '/"'
if (-not $offlineHtml.Contains($templateHref)) { throw 'Debug offline page is missing the reconnect link for the template origin.' }
$retryHref = 'href="' + $Origin + '/"'
[IO.File]::WriteAllText($offlinePath, $offlineHtml.Replace($templateHref, $retryHref), [Text.UTF8Encoding]::new($false))
$debugConfig.server.url = $Origin
$vars = @('JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'ANDROID_USER_HOME', 'CAP_PUBLISH', 'TEMP', 'TMP',
    'VITE_XIJIE_OFFLINE_MODELS', 'VITE_XIJIE_LOCAL_CHAT', 'VITE_XIJIE_SPLIT_MODELS', 'VITE_XIJIE_AUTH_MODE', 'VITE_XIJIE_VOICE_TRANSCRIPTION_ENABLED', 'FIGMA_PUBLIC_URL')
$before = @{}
foreach ($name in $vars) { $before[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$log = Join-Path $mobileRoot $(if ($SplitModels) { 'artifacts/build-split-models.log' } elseif ($BundledPreview) { 'artifacts/build-experience.log' } else { 'artifacts/build-debug.log' })
try {
    if ($BundledPreview) {
        # Serve the bundle under the same origin as the USB preview, so WebView data survives an upgrade.
        $debugConfig.server = [ordered]@{
            hostname = ([Uri]$Origin).Authority
            androidScheme = 'http'
            errorPath = $debugConfig.server.errorPath
        }
        $env:VITE_XIJIE_AUTH_MODE = 'preview'
        $env:VITE_XIJIE_OFFLINE_MODELS = $OfflineModels.IsPresent.ToString().ToLowerInvariant()
        $env:VITE_XIJIE_LOCAL_CHAT = $LocalChat.IsPresent.ToString().ToLowerInvariant()
        $env:VITE_XIJIE_SPLIT_MODELS = $SplitModels.IsPresent.ToString().ToLowerInvariant()
        if ($SplitModels) {
            # The weights come from the verified full APK. Only the JNI libraries are needed locally.
            $libraries = @{
                '.tmp/voice-transcription/android/sherpa-onnx-1.13.3.aar' = '243ad797a3b6e75ebbeaf7a2ab4aec0777e7d71b730685abb762a120940b07b6'
                '.tmp/offline-chat/llama-android-0.1.1.aar' = 'fdccf04c77de470004d7e54679bb918074ee9dbf31ea75af8c014d19c31e7501'
            }
            foreach ($file in $libraries.Keys) {
                $path = Join-Path (Split-Path -Parent $mobileRoot) $file
                if ((Get-FileHash -LiteralPath $path).Hash -ne $libraries[$file]) {
                    throw "Unexpected local runtime dependency: $path"
                }
            }
        } elseif ($OfflineModels) {
            & (Join-Path $mobileRoot 'stage-offline-models.ps1') -Destination $debugAssets -LocalChat:$LocalChat
        }
        $env:VITE_XIJIE_VOICE_TRANSCRIPTION_ENABLED = 'true'
        Remove-Item Env:FIGMA_PUBLIC_URL -ErrorAction SilentlyContinue
        Push-Location (Split-Path -Parent $mobileRoot)
        try {
            $outDir = Join-Path $debugAssets $debugConfig.webDir
            & node node_modules/vite/bin/vite.js build --mode test --outDir $outDir
            if ($LASTEXITCODE -ne 0) { throw 'Android experience frontend build failed.' }
            # Vite copies into Android's public folder; keep the matching reconnect page.
            [IO.File]::WriteAllText($offlinePath, $offlineHtml.Replace($templateHref, $retryHref), [Text.UTF8Encoding]::new($false))
        } finally { Pop-Location }
    }
    [IO.File]::WriteAllText($debugConfigPath, ($debugConfig | ConvertTo-Json -Depth 10) + [Environment]::NewLine, [Text.UTF8Encoding]::new($false))
    $env:JAVA_HOME = $Jdk
    $env:ANDROID_HOME = $Sdk
    $env:ANDROID_SDK_ROOT = $Sdk
    $env:ANDROID_USER_HOME = Join-Path $mobileRoot '.android-user-home'
    $env:CAP_PUBLISH = 'false'
    $env:TEMP = Join-Path $mobileRoot '.tmp'
    $env:TMP = $env:TEMP
    ('sdk.dir=' + $Sdk.Replace('\', '/')) | Set-Content -LiteralPath (Join-Path $mobileRoot 'android/local.properties') -Encoding utf8
    Push-Location (Join-Path $mobileRoot 'android')
    try {
        $buildArgs = @('--no-daemon', '--console=plain', '--stacktrace', '--max-workers=2', "-PxijieDebugAssetsDir=$debugAssets", ':app:assembleDebug')
        if ($BundledPreview) { $buildArgs = @('-PxijieBundledPreview=true') + $buildArgs }
        if ($OfflineModels) { $buildArgs = @('-PxijieOfflineModels=true') + $buildArgs }
        if ($LocalChat) { $buildArgs = @('-PxijieLocalChat=true') + $buildArgs }
        if ($SplitModels) { $buildArgs = @('-PxijieSplitModels=true') + $buildArgs }
        if ($WechatAppId) { $buildArgs = @("-PxijieWechatAppId=$WechatAppId") + $buildArgs }
        if ($Offline) { $buildArgs = @('--offline') + $buildArgs }
        & ./gradlew.bat @buildArgs 2>&1 | Tee-Object -FilePath $log
        $buildExit = $LASTEXITCODE
    } finally { Pop-Location }
    if ($buildExit -ne 0) { throw "Debug build failed ($buildExit). See $log" }
    $built = Join-Path $mobileRoot 'android/app/build/outputs/apk/debug/app-debug.apk'
    if ($SplitModels) {
        & python -B (Join-Path $mobileRoot 'model_splits.py') --sdk $Sdk --source-apk $ModelSourceApk --base-apk $built --keystore $DebugKeystore
        if ($LASTEXITCODE -ne 0) { throw 'Model split build or signing verification failed.' }
        $base = Join-Path $mobileRoot 'artifacts/split-models/base.apk'
        & python -B (Join-Path $mobileRoot 'verify-apk.py') --apk $base --bundled-preview --split-models --origin $Origin
        if ($LASTEXITCODE -ne 0) { throw 'Light preview package verification failed.' }
        Write-Output "Light APK: $base"
        return
    }
    $artifact = Join-Path $mobileRoot $(if ($OfflineModels) { 'artifacts/xijie-local-arm64.apk' } elseif ($BundledPreview) { 'artifacts/xijie-android-experience.apk' } else { 'artifacts/xijie-figma-usb-debug.apk' })
    if ($BundledPreview) {
        $checks = @('--apk', $built, '--bundled-preview', '--origin', $Origin)
        if ($OfflineModels) { $checks += '--offline-models' }
        if ($LocalChat) { $checks += '--local-chat' }
        & python -B (Join-Path $mobileRoot 'verify-apk.py') @checks
        if ($LASTEXITCODE -ne 0) { throw 'Bundled debug preview verification failed.' }
    }
    Copy-Item -LiteralPath $built -Destination $artifact -Force
    Write-Output "APK: $artifact"
    Get-FileHash -LiteralPath $artifact -Algorithm SHA256
} finally {
    foreach ($name in $vars) { [Environment]::SetEnvironmentVariable($name, $before[$name], 'Process') }
}
