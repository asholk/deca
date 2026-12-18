# Exercise the parser without running Unreal, CIM or a desktop.
$ErrorActionPreference = 'Stop'
$source = Get-Content -Raw (Join-Path $PSScriptRoot '../src/server/unreal.ps1')
. ([scriptblock]::Create($source.Substring(0,$source.LastIndexOf('Watch-Unreal'))))
$file = [IO.Path]::GetTempFileName()
try {
    $text = @'
Log started at 01/01/2026 10:00:00 (2026-01-01T10:00:00Z)
Command line: D:\Engine\UnrealBuildTool.dll -Project="D:\Demo Space\Demo.uproject"
[1/20] Compile [x64] Module.cpp
[2/20] Link [x64] Module.dll
'@
    [IO.File]::WriteAllText($file, $text)
    $log = Read-BuildLog $file
    if ($log.project -ne 'Demo' -or $log.done -ne 2 -or $log.total -ne 20 -or $log.phase -ne 'Link') { throw 'log parse' }
    $proc = [pscustomobject]@{ Name='dotnet.exe'; CommandLine='dotnet UnrealBuildTool.dll -Project="D:\Demo Space\Demo.uproject"'; ProcessId=123; CreationDate=$log.start }
    $state = Get-BuildSnapshot @($proc) $log
    if ($state.builds.Count -ne 1 -or $state.builds[0].done -ne 2) { throw 'build progress' }
    $proc.CreationDate = $log.start.AddSeconds(60)
    if ((Get-BuildSnapshot @($proc) $log).builds[0].total) { throw 'stale count' }
    $proc.CommandLine = 'dotnet build Tools.csproj'
    if ((Get-BuildSnapshot @($proc) $log).builds.Count) { throw 'unrelated build' }
    $proc.CommandLine = 'dotnet AutomationTool.dll BuildCookRun'
    if ((Get-BuildSnapshot @($proc) $log).builds[0].tool -ne 'AutomationTool') { throw 'automation' }
    [IO.File]::AppendAllText($file, "\nResult: Succeeded\n".Replace('\n',[Environment]::NewLine))
    $complete = Get-BuildSnapshot @() (Read-BuildLog $file)
    if ($complete.builds.Count -ne 0 -or $complete.last.result -ne 'Succeeded') { throw 'completion' }
    'Build sampler checks passed'
} finally { [IO.File]::Delete($file) }
