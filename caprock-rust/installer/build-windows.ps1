param([Parameter(Mandatory=$true)][string]$Daemon)
$ErrorActionPreference='Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $root 'target\release\deca.exe'
$daemon = (Resolve-Path -LiteralPath $Daemon).Path
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$out = Join-Path $root 'target\release\DECA-Setup.exe'
$icon = Join-Path $root 'assets\deca.ico'
if ([IO.Path]::GetFileName($daemon) -ne 'deca-daemon.exe') { throw 'Expected deca-daemon.exe' }
& $csc /nologo /target:winexe /optimize+ /r:Microsoft.CSharp.dll "/win32icon:$icon" "/out:$out" "/resource:$desktop,deca.desktop" "/resource:$daemon,deca.daemon" (Join-Path $PSScriptRoot 'WindowsSetup.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Output $out
