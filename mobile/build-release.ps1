param(
    [Parameter(Mandatory=$true)][string]$Origin,
    [Parameter(Mandatory=$true)][ValidateRange(1,999999999)][int]$VersionCode,
    [Parameter(Mandatory=$true)][ValidateLength(1,80)][string]$VersionName,
    [string]$Jdk = $env:JAVA_HOME,
    [string]$Sdk = $env:ANDROID_HOME,
    [string]$WechatAppId = $env:XIJIE_WECHAT_ANDROID_APP_ID,
    [ValidateSet('global','mainland')][string]$Market = 'global',
    [switch]$Play,
    [switch]$Unsigned,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
if ($Play -and $Market -ne 'global') { throw 'Google Play Billing requires -Market global.' }
if ($Play -and [string]::IsNullOrWhiteSpace($env:XIJIE_FIREBASE_CONFIG)) {
    if (-not $Unsigned) { throw 'Signing a Play release requires XIJIE_FIREBASE_CONFIG for app.elysium.xijie.' }
    Write-Warning 'No Firebase configuration. This unsigned Play build is for local checks only and cannot be signed for distribution.'
}
if ($WechatAppId -and $WechatAppId -cnotmatch '^wx[0-9a-fA-F]{16}$') { throw 'WechatAppId must be the approved public WeChat mobile AppID or empty.' }
$appOrigin = [Uri]$Origin
if (-not $appOrigin.IsAbsoluteUri -or $appOrigin.Scheme -ne 'https' -or $appOrigin.UserInfo -or $appOrigin.Query -or $appOrigin.Fragment -or $appOrigin.AbsolutePath -ne '/' -or $appOrigin.IsLoopback) { throw 'Origin must be the public first-party HTTPS app origin, without a path or credentials.' }
$mobileRoot = $PSScriptRoot
$repoRoot = Split-Path -Parent $mobileRoot
$Market = $Market.ToLowerInvariant()
$appName = if ($Market -eq 'mainland') { '西界' } else { 'Elynear' }
$userAgent = "ElynearMarket/$Market"
$googleWebClientId = ''
if ($Market -eq 'global') {
    # Android clients have separate signing identities but use the same public
    # OAuth audience as the main site. This JSON contains no signing material.
    $googleWebClientId = (Get-Content -LiteralPath (Join-Path $mobileRoot 'android/internal-version.json') -Raw -Encoding utf8 | ConvertFrom-Json).googleWebClientId
    if ($googleWebClientId -isnot [string] -or $googleWebClientId -cnotmatch '\A[0-9]+-[A-Za-z0-9_-]+\.apps\.googleusercontent\.com\z') {
        throw 'A valid Google Web Client ID is required for a global release.'
    }
    # A bare global marker belongs to the USB internal client and uses its callback path.
    if ($Play) { $userAgent += ' ElynearRelease/play-v1' }
    else { $userAgent += ' ElynearRelease/free-v1' }
}
if (-not $Unsigned) {
    # Use the same origin policy as the Play deployment and App Links checks.
    $canonical = & node (Join-Path $repoRoot 'deploy/production/android-links.mjs') origin $Origin
    if ($LASTEXITCODE -ne 0 -or $canonical -cne $appOrigin.GetLeftPart([UriPartial]::Authority)) {
        throw 'Signing requires the public HTTPS origin used by the Play deployment.'
    }
}
if (-not $Jdk) { throw 'Pass -Jdk with JDK 21.' }
if (-not $Sdk) { $Sdk = $env:ANDROID_SDK_ROOT }
if (-not $Sdk -and $IsWindows) { $Sdk = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
if (-not $Sdk) { throw 'Pass -Sdk or set ANDROID_HOME.' }
$java = if ($IsWindows) { 'java.exe' } else { 'java' }
$gradle = if ($IsWindows) { './gradlew.bat' } else { './gradlew' }
$python = if ($IsWindows) { 'python' } else { 'python3' }
foreach ($required in @("$Jdk/bin/$java", "$Sdk/platforms/android-36/android.jar")) { if (-not (Test-Path -LiteralPath $required)) { throw "Required local build input missing: $required" } }
if (-not $Unsigned) { foreach ($key in @('XIJIE_ANDROID_KEYSTORE','XIJIE_ANDROID_KEY_ALIAS','XIJIE_ANDROID_STORE_PASSWORD','XIJIE_ANDROID_KEY_PASSWORD')) { if (-not [Environment]::GetEnvironmentVariable($key,'Process')) { throw "Set $key privately or use -Unsigned for verification." } } }
$assets = Join-Path $mobileRoot '.tmp/release-assets'
$webOutput = Join-Path $mobileRoot '.tmp/release-web'
foreach ($folder in @($assets,$webOutput,(Join-Path $mobileRoot '.android-user-home'),(Join-Path $mobileRoot 'artifacts'))) { New-Item -ItemType Directory -Force -Path $folder | Out-Null }
# Clear only the two resolved staging directories inside this mobile workspace.
foreach ($folder in @($assets,$webOutput)) {
    $absolute = [IO.Path]::GetFullPath($folder)
    if (-not $absolute.StartsWith([IO.Path]::GetFullPath((Join-Path $mobileRoot '.tmp')) + [IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw 'Invalid release staging path.' }
    Get-ChildItem -LiteralPath $absolute -Force | Remove-Item -Recurse -Force
}
$names = @('JAVA_HOME','ANDROID_HOME','ANDROID_SDK_ROOT','ANDROID_USER_HOME','CAP_PUBLISH','TEMP','TMP','VITE_XIJIE_AUTH_MODE','VITE_XIJIE_MARKET','XIJIE_IDENTITY_URL','FIGMA_PUBLIC_URL')
$before = @{}
foreach ($name in $names) { $before[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
$signing = @('XIJIE_ANDROID_KEYSTORE','XIJIE_ANDROID_KEY_ALIAS','XIJIE_ANDROID_STORE_PASSWORD','XIJIE_ANDROID_KEY_PASSWORD')
foreach ($name in $signing) { $before[$name] = [Environment]::GetEnvironmentVariable($name,'Process') }
try {
    $env:JAVA_HOME=$Jdk; $env:ANDROID_HOME=$Sdk; $env:ANDROID_SDK_ROOT=$Sdk
    $env:ANDROID_USER_HOME=Join-Path $mobileRoot '.android-user-home'; $env:CAP_PUBLISH='false'
    $env:TEMP=Join-Path $mobileRoot '.tmp'; $env:TMP=$env:TEMP
    $env:VITE_XIJIE_AUTH_MODE='service'; $env:XIJIE_IDENTITY_URL=$appOrigin.GetLeftPart([UriPartial]::Authority)
    $env:VITE_XIJIE_MARKET=$Market
    Remove-Item Env:FIGMA_PUBLIC_URL -ErrorAction SilentlyContinue
    if ($Unsigned) { foreach ($name in $signing) { [Environment]::SetEnvironmentVariable($name,$null,'Process') } }
    Push-Location $repoRoot
    try { & node node_modules/vite/bin/vite.js build --mode production --outDir $webOutput 2>&1 | Tee-Object -FilePath (Join-Path $mobileRoot 'artifacts/build-release-web.log'); if ($LASTEXITCODE -ne 0) { throw 'Service frontend build failed.' } } finally { Pop-Location }
    $public=Join-Path $assets 'public'; New-Item -ItemType Directory -Force -Path $public | Out-Null
    Get-ChildItem -LiteralPath $webOutput -Force | Copy-Item -Destination $public -Recurse -Force
    @{'appId'='app.elysium.xijie';'appName'=$appName;'webDir'='public';'loggingBehavior'='none';'android'=@{'allowMixedContent'=$false;'webContentsDebuggingEnabled'=$false;'appendUserAgent'=$userAgent};'includePlugins'=@();'server'=@{'url'=$appOrigin.GetLeftPart([UriPartial]::Authority);'errorPath'='release-offline.html'}} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $assets 'capacitor.config.json') -Encoding utf8NoBOM
    '[]' | Set-Content -LiteralPath (Join-Path $assets 'capacitor.plugins.json') -Encoding utf8NoBOM
    # The offline page is served from Capacitor's local origin. A relative retry
    # would open local assets instead of reconnecting to the configured service.
    $offlinePage = Get-Content -LiteralPath (Join-Path $mobileRoot 'release-offline.html') -Raw -Encoding utf8
    $retry = [System.Net.WebUtility]::HtmlEncode($appOrigin.GetLeftPart([UriPartial]::Authority) + '/')
    $offlinePage.Replace('{{APP_HOME}}', $retry) | Set-Content -LiteralPath (Join-Path $public 'release-offline.html') -Encoding utf8NoBOM
    ('sdk.dir=' + $Sdk.Replace('\','/')) | Set-Content -LiteralPath (Join-Path $mobileRoot 'android/local.properties') -Encoding utf8NoBOM
    Push-Location (Join-Path $mobileRoot 'android')
    try {
        $buildArgs=@('--no-daemon','--console=plain','--max-workers=2','-PxijieRelease=true',"-PxijieVersionCode=$VersionCode","-PxijieVersionName=$VersionName","-PxijieReleaseAssetsDir=$($assets.Replace('\','/'))",':app:assembleRelease',':app:bundleRelease')
        $buildArgs=@("-PxijieGoogleWebClientId=$googleWebClientId")+$buildArgs
        # The bundled AGP 8.13 lint reader cannot parse Google ID 1.2.1 Kotlin 2.4 metadata.
        # Keep the build plugin and runtime SDKs pinned, and run the compatible lint reader.
        if ($Play) { $buildArgs=@('-PxijiePlay=true','-Pandroid.experimental.lint.version=9.2.0')+$buildArgs }
        if ($WechatAppId) { $buildArgs=@("-PxijieWechatAppId=$WechatAppId")+$buildArgs }
        if ($Offline) { $buildArgs=@('--offline')+$buildArgs }
        & $gradle @buildArgs 2>&1 | Tee-Object -FilePath (Join-Path $mobileRoot 'artifacts/build-release.log')
        if ($LASTEXITCODE -ne 0) { throw 'Android release compilation failed.' }
    } finally { Pop-Location }
    $apkName=if($Unsigned){'app-release-unsigned.apk'}else{'app-release.apk'}
    $label=if($Unsigned){'unsigned'}else{'signed'}
    if ($Play) { $label="play-$label" }
    if ($Market -eq 'mainland') { $label="mainland-$label" }
    $apk = Join-Path $mobileRoot "artifacts/xijie-$VersionCode-$label.apk"
    $aab = Join-Path $mobileRoot "artifacts/xijie-$VersionCode-$label.aab"
    # A failed verification must leave the last checked package pair and report intact.
    $candidateApk = Join-Path $mobileRoot "android/app/build/outputs/apk/release/$apkName"
    $candidateAab = Join-Path $mobileRoot 'android/app/build/outputs/bundle/release/app-release.aab'
    $checks = @($candidateApk, '--aab', $candidateAab, '--save-artifacts', '--origin', $appOrigin.GetLeftPart([UriPartial]::Authority),
                '--version-code', $VersionCode, '--version-name', $VersionName, '--market', $Market, '--web-root', $webOutput)
    if ($Play) { $checks += '--play' }
    if (-not $Unsigned) {
        $checks += '--signed'
        if ($env:XIJIE_ANDROID_UPLOAD_CERT_SHA256) { $checks += @('--upload-cert-sha256', $env:XIJIE_ANDROID_UPLOAD_CERT_SHA256) }
    }
    & $python -B -X utf8 (Join-Path $mobileRoot 'verify-release.py') @checks
    if ($LASTEXITCODE -ne 0) { throw 'Release package verification failed. Do not distribute these files.' }
    Get-FileHash -LiteralPath $apk,$aab -Algorithm SHA256
    Write-Output "Release package built ($label). HTTPS service reachability, real device paths and distribution signatures require separate verification."
} finally { foreach ($name in ($names+$signing)) { [Environment]::SetEnvironmentVariable($name,$before[$name],'Process') } }
