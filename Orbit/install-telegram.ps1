$ErrorActionPreference = 'Stop'
$root = Join-Path $env:LOCALAPPDATA 'Orbit'
$venv = Join-Path $root 'telegram-venv'
$python = Join-Path $venv 'Scripts/python.exe'
if (!(Test-Path -LiteralPath $python)) {
    python -m venv $venv
    if ($LASTEXITCODE) { throw 'Python 3.10+ and tkinter are required' }
}
if (Get-Command uv -ErrorAction SilentlyContinue) {
    uv pip install --python $python -r "$PSScriptRoot/telegram-requirements.txt"
} else {
    & $python -m pip install -r "$PSScriptRoot/telegram-requirements.txt"
}
if ($LASTEXITCODE) { throw 'Telegram dependencies failed' }
& $python -I "$PSScriptRoot/test_telegram.py"
if ($LASTEXITCODE) { throw 'Telegram checks failed' }
Copy-Item -LiteralPath "$PSScriptRoot/login_window.py","$PSScriptRoot/deca-icon.png","$PSScriptRoot/telegram_client.py" -Destination $root
