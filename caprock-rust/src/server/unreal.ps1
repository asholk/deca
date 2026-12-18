# Windows desktop sampler. Output contains no command lines or directory paths.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Read-BuildLog([string]$Path) {
    if (!$Path -or ![IO.File]::Exists($Path)) { return }
    try {
        $file = [IO.File]::Open($Path,'Open','Read',[IO.FileShare]'ReadWrite,Delete')
        try {
            $reader = [IO.StreamReader]::new($file)
            $head = $reader.ReadLine()
            $name = ''
            for ($n=0; $n -lt 50; $n++) {
                $line = $reader.ReadLine()
                if ($null -eq $line) { break }
                if ($line -match '(?i)[\\/]([^\\/:"]+)\.uproject\b') { $name = $Matches[1]; break }
            }
            $reader.DiscardBufferedData()
            $file.Position = [Math]::Max([long]0, $file.Length - 65536)
            $tail = $reader.ReadToEnd()
            $start = $null
            if ($head -match '\((\d{4}-\d\d-\d\dT[^)]+Z)\)') { $start = [DateTimeOffset]::Parse($Matches[1]) }
            $step = [regex]::Matches($tail,'(?m)^\s*\[(\d+)/(\d+)\]\s*(\w*)')
            $result = ''
            if ($tail -match '(?m)^Result: (\w+)') { $result = $Matches[1] }
            $elapsed = 0
            if ($tail -match 'Total execution time: ([\d.]+) seconds') { $elapsed = [int][double]::Parse($Matches[1],[cultureinfo]::InvariantCulture) }
            $log = @{ project=$name; start=$start; result=$result; seconds=$elapsed; updated=([DateTimeOffset][IO.File]::GetLastWriteTimeUtc($Path)).ToUnixTimeMilliseconds() }
            if ($step.Count) {
                $last = $step[$step.Count - 1].Groups
                $log.done = [int]$last[1].Value
                $log.total = [int]$last[2].Value
                $log.phase = $last[3].Value
            }
            return $log
        } finally { $file.Dispose() }
    } catch { return }
}

function Get-BuildSnapshot($Processes, $DefaultLog) {
    $jobs = @()
    foreach ($proc in $Processes) {
        $cmd = $proc.CommandLine
        $tool = $proc.Name -replace '\.exe$',''
        if ($tool -eq 'dotnet') {
            if ($cmd -notmatch '(?i)(?:^|[\\/\s"])(UnrealBuildTool|AutomationTool)\.dll(?:[\s"]|$)') { continue }
            $tool = $Matches[1]
        }
        if ($tool -notin 'UnrealBuildTool','AutomationTool') { continue }
        if ($cmd -match '(?i)-(?:Mode=(?!Build\b)|ProjectFiles\b|Version\b|Help\b)') { continue }
        $project = ''
        if ($cmd -match '(?i)[\\/]([^\\/:"]+)\.uproject\b') { $project = $Matches[1] }
        $started = [DateTimeOffset]$proc.CreationDate
        $row = @{ pid=[int]$proc.ProcessId; project=$project; tool=$tool; started=$started.ToUnixTimeMilliseconds() }
        if ($tool -eq 'UnrealBuildTool') {
            $log = $DefaultLog
            if ($cmd -match '(?i)(?:^|\s)"?-log=(?:"([^"]+)"|([^"\s]+))') {
                $path = $Matches[1] + $Matches[2]
                $log = $null
                if ($path -match '^[a-zA-Z]:[\\/].+\.txt$' -and [IO.DriveInfo]::new($path.Substring(0,1)).DriveType -eq 'Fixed') {
                    $log = Read-BuildLog $path
                }
            }
            if ($log.start -and [Math]::Abs(($log.start - $started).TotalSeconds) -le 3 -and
                (!$project -or !$log.project -or $project -eq $log.project) -and !$log.result) {
                if (!$project) { $row.project = $log.project }
                if ($log.total -gt 0 -and $log.done -le $log.total) {
                    $row.done = $log.done; $row.total = $log.total; $row.phase = $log.phase
                }
            }
        }
        $jobs += $row
    }
    $previous = $null
    if ($DefaultLog.result) {
        $previous = @{ project=$DefaultLog.project; result=$DefaultLog.result; seconds=$DefaultLog.seconds; updated=$DefaultLog.updated }
    }
    return @{ available=$true; builds=$jobs; last=$previous; checked=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() }
}

function Watch-Unreal {
    $owner = Get-Process -Id ([int]$env:DECA_MONITOR_PARENT)
    $logPath = Join-Path $env:LOCALAPPDATA 'UnrealBuildTool\Log.txt'
    $filter = "Name='dotnet.exe' OR Name='UnrealBuildTool.exe' OR Name='AutomationTool.exe'"
    $stamp = ''
    while (!$owner.HasExited) {
        try {
            $running = @(Get-CimInstance Win32_Process -Filter $filter -Property Name,ProcessId,CreationDate,CommandLine -OperationTimeoutSec 5)
            if ($running.Where({$_.Name -eq 'dotnet.exe' -and !$_.CommandLine}).Count) { throw 'Incomplete process access' }
            $now = [IO.File]::GetLastWriteTimeUtc($logPath).Ticks
            if ($now -ne $stamp) {
                $log = Read-BuildLog $logPath
                if ($log) { $stamp = $now }
            }
            $state = Get-BuildSnapshot $running $log
        } catch { $state = @{ available=$false } }
        [Console]::WriteLine(($state | ConvertTo-Json -Compress -Depth 4))
        if ($owner.WaitForExit(2000)) { break }
    }
}
Watch-Unreal
