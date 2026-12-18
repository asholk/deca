$ErrorActionPreference = 'Stop'
try {
    $url = 'https://msapi.tripo3d.ai/mcp'
    $links = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet\Links'
    $env:PATH = "$env:PATH;$links"
    $codex = (Get-Command codex -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $inventory = & $codex mcp list --json
    if ($LASTEXITCODE -ne 0 -or !$inventory) { throw 'Unable to check Codex configuration.' }
    $items = ($inventory -join "`n") | ConvertFrom-Json
    $existing = @($items | Where-Object { $_.name -eq 'tripo-studio' })
    if (!$existing.Count) {
        # Some Codex versions also complete OAuth during registration.
        & $codex mcp add tripo-studio --url $url
        if ($LASTEXITCODE -ne 0) { throw 'Could not register Tripo Studio.' }
        $orbit = Join-Path $env:USERPROFILE '.local\bin\orbit.exe'
        if (Test-Path -LiteralPath $orbit -PathType Leaf) {
            $status = & $orbit tripo studio status
            if ($LASTEXITCODE -eq 0 -and (($status -join "`n") | ConvertFrom-Json).connected) { exit 0 }
        }
    } elseif ($existing.Count -ne 1 -or $existing[0].enabled -ne $true -or
              $existing[0].transport.url -cne $url) {
        throw 'Check the existing tripo-studio registration in Codex. It was left unchanged.'
    }
    & $codex mcp login tripo-studio
    if ($LASTEXITCODE -ne 0) { throw 'Tripo Studio sign-in did not finish.' }
} catch {
    Write-Host $_.Exception.Message
    Read-Host 'Press Enter to close' | Out-Null
    exit 1
}
