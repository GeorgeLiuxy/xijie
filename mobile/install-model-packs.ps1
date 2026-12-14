# Install one complete, signed selection atomically. Never clear app data.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Serial,
    [ValidateSet('voice','tts','clone','chat')][string[]]$Packs = @(),
    [string]$Sdk = $env:ANDROID_HOME,
    [switch]$ReplaceSelection
)
$ErrorActionPreference = 'Stop'
if (!$Sdk) { $Sdk = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
$adb = Join-Path $Sdk 'platform-tools/adb.exe'
$folder = Join-Path $PSScriptRoot 'artifacts/split-models'
$manifest = Get-Content (Join-Path $folder 'verification.json') -Raw | ConvertFrom-Json
if ($manifest.result -ne 'PASS' -or $manifest.embeddedModelAssets -ne 0 -or $manifest.bytes -gt 120000000) {
    throw 'Rebuild and verify the light preview first.'
}
function Device([string[]]$Arguments) {
    $result = & $adb -s $Serial @Arguments
    if ($LASTEXITCODE) { throw "Device operation failed: $($Arguments[0])" }
    return $result
}
function InstalledPaths {
    $paths = @{}
    $list = Device @('shell','pm','list','packages','app.elysium.figma.dev')
    if ($list -notcontains 'package:app.elysium.figma.dev') { return $paths }
    # This debug preview shares its package name with the HTTPS internal app.
    # Never replace an existing main-site or USB installation with a preview.
    $package = Device @('shell','dumpsys','package','app.elysium.figma.dev')
    if (-not ($package -match '^\s*versionName=0\.1-experience\s*$') -or
        -not ($package -match '^\s*versionCode=1(?:\s|$)')) {
        throw 'The installed package is not the local model preview. Use a separate test device.'
    }
    foreach ($line in (Device @('shell','pm','path','app.elysium.figma.dev'))) {
        if ($line -notmatch '^package:(/data/app/[^ ]+/(base|split_config\.(chat|clone|tts|voice))\.apk)$') {
            throw 'Unexpected existing package layout. No automatic replacement.'
        }
        $paths[$Matches[2].Replace('split_config.','')] = $Matches[1]
    }
    return $paths
}
$current = InstalledPaths
$selection = @('base') + $Packs
if (!$ReplaceSelection) {
    # Preserve existing optional features by default, including legacy all-in-one installs.
    if ($current.ContainsKey('base') -and $current.Count -eq 1) {
        $size = [long](Device @('shell','stat','-c','%s',$current.base))
        if ($size -gt 120000000) { $selection += @('voice','tts','clone','chat') }
    }
    $selection += @($current.Keys)
}
if ($selection -contains 'clone') { $selection += @('tts','voice') }
$selection = @($selection | Select-Object -Unique)
$files = @()
$hashes = @{}
foreach ($name in $selection) {
    $file = Join-Path $folder "$name.apk"
    $info = if ($name -eq 'base') { $manifest } else { $manifest.splitModels.$name }
    if (!$info -or ($name -ne 'base' -and $info.signerSha256 -ne $manifest.baseSignerSha256) -or
        (Get-Item -LiteralPath $file).Length -ne $info.bytes -or (Get-FileHash -LiteralPath $file).Hash -ne $info.sha256) {
        throw "Unverified artifact: $name"
    }
    $files += $file
    $hashes[$name] = $info.sha256
}
$command = if ($files.Count -gt 1) { 'install-multiple' } else { 'install' }
$result = Device (@($command, '-r', '--no-incremental') + $files)
if (($result -join ' ') -notmatch 'Success') { throw 'Android did not confirm installation.' }
$after = InstalledPaths
if ($after.Count -ne $selection.Count) { throw 'Unexpected number of installed APKs.' }
foreach ($name in $selection) {
    if (!$after.ContainsKey($name)) { throw "Missing pack: $name" }
    $actual = ((Device @('shell','sha256sum',$after[$name])) -split '\s+')[0]
    if ($actual -ne $hashes[$name]) { throw "Installed hash mismatch: $name" }
}
[pscustomobject]@{verified=$true; device=$Serial; packages=$selection; installedApkBytes=($files | Get-Item | Measure-Object Length -Sum).Sum}
