param(
    [string]$AssetsDir,
    [switch]$Offline
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$cache = Join-Path (Split-Path -Parent $PSScriptRoot) '.tmp/voice-transcription'
$senseVoice = 'https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/2365baeacb507f821a0c8120fcee3d484dba7a07'
$files = @(
    @{
        Path = 'android/sherpa-onnx-1.13.3.aar'
        Url = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/v1.13.3/sherpa-onnx-1.13.3.aar'
        Sha = '243ad797a3b6e75ebbeaf7a2ab4aec0777e7d71b730685abb762a120940b07b6'
    },
    @{
        Path = 'sensevoice/model.int8.onnx'
        Url = "$senseVoice/model.int8.onnx"
        Sha = 'c71f0ce00bec95b07744e116345e33d8cbbe08cef896382cf907bf4b51a2cd51'
    },
    @{
        Path = 'sensevoice/tokens.txt'
        Url = "$senseVoice/tokens.txt"
        Sha = 'f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc'
    },
    @{
        Path = 'sensevoice/silero_vad.onnx'
        Url = 'https://raw.githubusercontent.com/snakers4/silero-vad/v5.1.2/src/silero_vad/data/silero_vad.onnx'
        Sha = '2623a2953f6ff3d2c1e61740c6cdb7168133479b267dfef114a4a3cc5bdd788f'
    }
)

foreach ($file in $files) {
    $path = Join-Path $cache $file.Path
    if (Test-Path -LiteralPath $path -PathType Leaf) {
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.Sha) {
            throw "Unexpected SHA-256 for cached voice dependency: $path"
        }
        continue
    }
    if ($Offline) { throw "Missing $path. Run mobile/prepare-local-voice.ps1 once with network access." }
    New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
    $temp = "$path.$([guid]::NewGuid().ToString('N')).partial"
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $file.Url -OutFile $temp -TimeoutSec 900
        if ((Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $file.Sha) {
            throw "Downloaded voice dependency failed verification: $($file.Path)"
        }
        Move-Item -LiteralPath $temp -Destination $path
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
    }
}

if ($AssetsDir) {
    $voiceDir = Join-Path $AssetsDir 'offline/voice'
    New-Item -ItemType Directory -Path $voiceDir -Force | Out-Null
    foreach ($file in $files) {
        if ($file.Path -like 'sensevoice/*') {
            Copy-Item -LiteralPath (Join-Path $cache $file.Path) -Destination $voiceDir -Force
        }
    }
}
