#requires -Version 7.4
# Local-only Windows upload signer. Never run Gradle, npm or the web build with the password.
[CmdletBinding(DefaultParameterSetName='Sign')]
param(
    [Parameter(Mandatory, ParameterSetName='Initialize')][switch]$Initialize,
    [Parameter(Mandatory, ParameterSetName='Sign')][ValidateRange(1,999999999)][int]$VersionCode,
    [Parameter(Mandatory, ParameterSetName='Sign')][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.+_-]{0,79}$')][string]$VersionName,
    [Parameter(ParameterSetName='Sign')][switch]$Play,
    [Parameter(ParameterSetName='Sign')][switch]$Push,
    [Parameter(ParameterSetName='Sign')][string]$Sdk = $env:ANDROID_HOME,
    [string]$Jdk = $env:JAVA_HOME
)
$ErrorActionPreference = 'Stop'
if ($Play -and -not $Push) { throw 'Signing a Play release requires -Push and a verified FCM build.' }
if (-not $IsWindows) { throw 'The local upload key is bound to the current Windows user.' }
if (-not $Jdk -or -not (Test-Path -LiteralPath "$Jdk/bin/keytool.exe" -PathType Leaf)) { throw 'Pass -Jdk with the trusted JDK 21 installation.' }
$local = [Environment]::GetFolderPath('LocalApplicationData')
$root = Join-Path $local 'Elynear'
$directory = Join-Path $root 'AndroidUpload'
$store = Join-Path $directory 'upload.p12'
$protectedPass = Join-Path $directory 'upload-password.dpapi'
$certificate = Join-Path $directory 'upload.pem'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
$keyAlias = 'elynear-upload'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$passVariable = 'ELYNEAR_PRIVATE_UPLOAD_PASSWORD'

function Assert-UploadPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.FullName -ne $Path) {
        throw 'Refusing a redirected upload key location.'
    }
}
function Assert-PrivateUploadFile([string]$Path) {
    Assert-UploadPath $Path
    $acl = Get-Acl -LiteralPath $Path
    $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
    if (($Path -eq $directory -and -not $acl.AreAccessRulesProtected) -or
        $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $identity -or
        $rules.Count -ne 1 -or $rules[0].IdentityReference -ne $identity -or
        $rules[0].AccessControlType -ne 'Allow' -or $rules[0].FileSystemRights -ne 'FullControl') {
        throw 'Upload material must be accessible only to the current Windows user.'
    }
}
function Invoke-UploadTool([string]$Executable, [string[]]$Parameters) {
    $proc = [Diagnostics.Process]::new()
    $info = $proc.StartInfo
    $info.FileName = Join-Path $Jdk "bin/$Executable.exe"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $info.RedirectStandardOutput = $info.RedirectStandardError = $true
    foreach ($name in @('JAVA_TOOL_OPTIONS','_JAVA_OPTIONS','JDK_JAVA_OPTIONS','CLASSPATH')) { [void]$info.Environment.Remove($name) }
    foreach ($arg in $Parameters) { $info.ArgumentList.Add($arg) }
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($protectedPass), $null, $scope)
    try {
        # Only this JDK process receives the secret. Never include it in arguments, transcripts or logs.
        $info.Environment[$passVariable] = [Convert]::ToBase64String($bytes)
        [void]$proc.Start()
        [void]$info.Environment.Remove($passVariable)
        $proc.StandardInput.Close()
        $out = $proc.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
        $err = $proc.StandardError.BaseStream.CopyToAsync([IO.Stream]::Null)
        $proc.WaitForExit()
        [Threading.Tasks.Task]::WaitAll(@($out,$err))
        if ($proc.ExitCode -ne 0) { throw "$Executable failed with exit code $($proc.ExitCode)." }
    } finally {
        [Security.Cryptography.CryptographicOperations]::ZeroMemory($bytes)
        [void]$info.Environment.Remove($passVariable)
        $proc.Dispose()
    }
}

Assert-UploadPath $local
if ($Initialize -and -not (Test-Path -LiteralPath $root)) { [void][IO.Directory]::CreateDirectory($root) }
Assert-UploadPath $root
$storeArgs = @('-keystore',$store,'-storetype','PKCS12','-storepass:env',$passVariable)
if ($PSCmdlet.ParameterSetName -eq 'Initialize') {
    if (-not $Initialize -or (Test-Path -LiteralPath $directory)) { throw 'Refusing to overwrite an existing upload directory.' }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($identity)
    $acl.SetAccessRuleProtection($true,$false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($directory), $acl)
    Assert-PrivateUploadFile $directory
    if ([IO.Directory]::GetFileSystemEntries($directory).Count) { throw 'Upload directory must be empty.' }
    $random = [Security.Cryptography.RandomNumberGenerator]::GetBytes(32)
    try {
        $cipher = [Security.Cryptography.ProtectedData]::Protect($random, $null, $scope)
        $file = [IO.File]::Open($protectedPass, 'CreateNew', 'Write', 'None')
        try { $file.Write($cipher, 0, $cipher.Length) } finally { $file.Dispose() }
    } finally { [Security.Cryptography.CryptographicOperations]::ZeroMemory($random) }
    Assert-PrivateUploadFile $protectedPass
    Invoke-UploadTool 'keytool' ($storeArgs + @('-genkeypair','-alias',$keyAlias,'-keyalg','RSA','-keysize','4096',
        '-validity','10000','-dname','CN=Elynear Android Upload','-noprompt'))
    Assert-PrivateUploadFile $store
    Invoke-UploadTool 'keytool' ($storeArgs + @('-exportcert','-alias',$keyAlias,'-rfc','-file',$certificate))
}
foreach ($path in @($directory,$store,$protectedPass,$certificate)) { Assert-PrivateUploadFile $path }
$public = [Security.Cryptography.X509Certificates.X509Certificate2]::CreateFromPem([IO.File]::ReadAllText($certificate))
try {
    if ($public.HasPrivateKey -or $public.Subject -ne 'CN=Elynear Android Upload') { throw 'Invalid upload certificate.' }
    $fingerprint = $public.GetCertHashString([Security.Cryptography.HashAlgorithmName]::SHA256)
} finally { $public.Dispose() }
Write-Output "Upload certificate $certificate (SHA-256 $fingerprint)"
if ($Initialize) { return }

if (-not $Sdk) { $Sdk = $env:ANDROID_SDK_ROOT }
if (-not $Sdk) { $Sdk = Join-Path $local 'Android/Sdk' }
$apkSigner = Join-Path $Sdk 'build-tools/36.0.0/lib/apksigner.jar'
if (-not (Test-Path -LiteralPath $apkSigner -PathType Leaf)) { throw 'Missing Android Build Tools 36.0.0.' }
$stem = Join-Path $PSScriptRoot "artifacts/xijie-$VersionCode"
if ($Play) { $stem += '-play' }
$verify = @('--origin','https://app.reunion.chat','--version-code',$VersionCode,'--version-name',$VersionName,
            '--market','global','--web-root',(Join-Path $PSScriptRoot '.tmp/release-web'))
if ($Play) { $verify += '--play' }
if ($Push) { $verify += '--push' }
$previousJava, $previousSdk = $env:JAVA_HOME, $env:ANDROID_HOME
try {
    $env:JAVA_HOME = $Jdk
    $env:ANDROID_HOME = $Sdk
    $checker = Join-Path $PSScriptRoot 'verify-release.py'
    & python -B -X utf8 $checker "$stem-unsigned.apk" --aab "$stem-unsigned.aab" @verify | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Unsigned release did not pass verification.' }
    Invoke-UploadTool 'java' @('-jar',$apkSigner,'sign','--ks',$store,'--ks-key-alias',$keyAlias,
        '--ks-pass',"env:$passVariable",'--v4-signing-enabled','false','--out',"$stem-signed.apk","$stem-unsigned.apk")
    Invoke-UploadTool 'jarsigner' ($storeArgs + @('-signedjar',"$stem-signed.aab","$stem-unsigned.aab",$keyAlias))
    & python -B -X utf8 $checker "$stem-signed.apk" --aab "$stem-signed.aab" --signed --upload-cert-sha256 $fingerprint @verify
    if ($LASTEXITCODE -ne 0) { throw 'Signed release verification failed. Do not distribute.' }
} finally {
    $env:JAVA_HOME = $previousJava
    $env:ANDROID_HOME = $previousSdk
}
