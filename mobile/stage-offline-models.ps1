param([Parameter(Mandatory)][string]$Destination, [switch]$LocalChat)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'prepare-local-voice.ps1') -Offline -AssetsDir $Destination
& python -B (Join-Path $PSScriptRoot 'prepare-local-tts.py') --offline --assets-dir $Destination
if ($LASTEXITCODE -ne 0) { throw 'Offline TTS staging failed.' }
& python -B (Join-Path $PSScriptRoot 'prepare-local-clone.py') --offline --assets-dir $Destination
if ($LASTEXITCODE -ne 0) { throw 'Offline reference voice staging failed.' }
if ($LocalChat) {
    & python -B (Join-Path $PSScriptRoot 'prepare-local-chat.py') --offline --assets-dir $Destination
    if ($LASTEXITCODE -ne 0) { throw 'Offline chat staging failed.' }
}
