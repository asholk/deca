# Read the local DECA desktop snapshot; never enumerate sessions or start builds.
param([switch]$Wait, [ValidateRange(1,65535)][int]$Port = 22777)
$ErrorActionPreference = 'Stop'
try {
    $query = if ($Wait) { '?wait=true' } else { '' }
    do {
        $state = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/api/unreal$query" -Headers @{'X-Caprock-Rust'='1'} -TimeoutSec 60 -MaximumRedirection 0
        if (!$state.available -or !$state.checked -or $null -eq $state.builds -or
            [Math]::Abs([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$state.checked) -gt 10000) {
            throw 'Invalid sample'
        }
    } while ($Wait -and $state.builds.Count -gt 0)
    $state | ConvertTo-Json -Depth 5 -Compress
} catch {
    '{"available":false,"error":"DECA build status unavailable; use the local build guard."}'
    exit 2
}
