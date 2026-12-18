param(
    [Parameter(Mandatory=$true)][string]$Daemon,
    [Parameter(Mandatory=$true)][string]$OrbitRoot,
    [string]$Desktop,
    [string]$OutFile
)
$ErrorActionPreference = 'Stop'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$icon = Join-Path $PSScriptRoot '..\assets\deca.ico'
$daemon = (Resolve-Path -LiteralPath $Daemon).Path
if ([IO.Path]::GetFileName($daemon) -ne 'orbit-core.exe') { throw 'Expected orbit-core.exe' }
$version = & $daemon version
if ($LASTEXITCODE -ne 0 -or $version -notmatch '^orbit-core .+ \(windows/amd64\)$') { throw 'Expected Windows x64 Orbit Core' }
$help = & $daemon --help
if ($LASTEXITCODE -ne 0 -or $help[0] -notmatch '^DECA ') { throw 'Orbit Core must be built with Product=DECA' }

function Get-ReleaseDirectory([string]$Target, [string]$Program) {
    $static = Join-Path $Target 'x86_64-pc-windows-msvc\release'
    if (Test-Path -LiteralPath (Join-Path $static $Program) -PathType Leaf) { return $static }
    Join-Path $Target 'release'
}
if (!$Desktop) {
    $release = Get-ReleaseDirectory (Join-Path $PSScriptRoot '..\target') 'deca.exe'
    $Desktop = Join-Path $release 'deca.exe'
}
$Desktop = (Resolve-Path -LiteralPath $Desktop).Path
if (!$OutFile) { $OutFile = Join-Path (Split-Path -Parent $Desktop) 'DECA-Setup.exe' }
$orbitBin = Get-ReleaseDirectory (Join-Path $OrbitRoot 'cli\target') 'orbit.exe'

# Only these build outputs and source files can enter the installer.
$payload = [ordered]@{
    'deca.desktop' = $Desktop
    'deca.daemon' = $daemon
    'deca.orbit' = Join-Path $orbitBin 'orbit.exe'
    'deca.argolink' = Join-Path $orbitBin 'orbit-media.exe'
    'telegram_client.py' = Join-Path $OrbitRoot 'telegram_client.py'
    'login_window.py' = Join-Path $OrbitRoot 'login_window.py'
    'deca-icon.png' = Join-Path $OrbitRoot 'deca-icon.png'
    'telegram-requirements.txt' = Join-Path $OrbitRoot 'telegram-requirements.txt'
}
$manifest = [IO.Path]::GetTempFileName()
$media = [IO.Path]::GetTempFileName()
try {
    & python -I (Join-Path $PSScriptRoot 'media-paths.py') $payload['deca.argolink'] $media
    if ($LASTEXITCODE -ne 0) { throw 'Orbit Media path check failed' }
    $payload['deca.argolink'] = $media
    $resources = foreach ($name in $payload.Keys) {
        $path = (Resolve-Path -LiteralPath $payload[$name]).Path
        $digest = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
        Add-Content -LiteralPath $manifest -Encoding Ascii -Value "$name $digest"
        "/resource:$path,$name"
    }
    & $csc /nologo /target:winexe /platform:x64 /optimize+ /r:Microsoft.CSharp.dll /r:System.Windows.Forms.dll "/win32icon:$icon" "/out:$OutFile" "/resource:$manifest,deca.sha256" @resources (Join-Path $PSScriptRoot 'WindowsSetup.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Setup compilation failed' }
    (Resolve-Path -LiteralPath $OutFile).Path
} finally {
    Remove-Item -LiteralPath $manifest -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $media -ErrorAction SilentlyContinue
}
