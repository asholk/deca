# Register the Google CLI on the local Orbit desktop without replacing existing agents.
$ErrorActionPreference = 'Stop'
$binary = Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe'
if (!(Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'Install Google Antigravity CLI first.' }
$dir = if ($env:DECA_DATA_DIR) { $env:DECA_DATA_DIR } else { Join-Path $env:APPDATA 'deca' }
$runtime = Get-Content -LiteralPath (Join-Path $dir 'runtime.json') -Raw | ConvertFrom-Json
if ($runtime.product -ne 'DECA' -or [int]$runtime.port -lt 1) { throw 'Start Orbit first.' }
$base = "http://127.0.0.1:$([int]$runtime.port)/v1/agents"
$list = Invoke-RestMethod -Uri "$base/custom" -MaximumRedirection 0
if ($null -eq $list.agents) { throw 'Custom agent list unavailable.' }
$entry = $list.agents | Where-Object id -eq 'antigravity'
if ($entry) {
    if ($entry.command -ne $binary -or $entry.args.Count -ne 1 -or $entry.args[0] -ne '--prompt-interactive={prompt}') {
        throw 'A different Antigravity configuration already exists.'
    }
} else {
    $list.agents = @($list.agents) + @(@{
        id = 'antigravity'
        name = 'Antigravity'
        command = $binary
        args = @('--prompt-interactive={prompt}')
    })
    $body = ConvertTo-Json -InputObject $list -Depth 12
    $null = Invoke-RestMethod -Method Put -Uri "$base/custom" -MaximumRedirection 0 -Body $body -ContentType 'application/json; charset=utf-8'
}
$catalog = Invoke-RestMethod -Uri "$base/catalog" -MaximumRedirection 0
$agent = $catalog.agents | Where-Object id -eq 'custom:antigravity'
if (!$agent.ready) { throw 'Orbit could not resolve agy.exe.' }
$agent | Select-Object id, label, ready
