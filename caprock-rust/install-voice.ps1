param(
    [string]$AppDirectory = "$env:LOCALAPPDATA\Programs\DECA",
    [string]$OfflineDirectory
)
$ErrorActionPreference = 'Stop'
$revision = 'fe093cb214523821999dc66caca0a5ba0d87c07e'
$base = "https://raw.githubusercontent.com/dkaraush/tinyasr/$revision"
$files = @{
    'web/tinyasr.wasm' = '7642AE2EB12DDAA1096AB9667B56A1A1989E5485F8A2C462BB0A592941093AD9'
    'models/en-ru-uk.tzf.gz' = '5215D4E6C90B9C119F1267862D83833BA5B6EA9C28C5DF4EBEFE4265E26F2F53'
    'models/silero_vad.onnx.gz' = '4F4FD094F7D05A852D037C5C190C91FD2C0B87047F4F788DA63AD7322E7FBC13'
    'LICENSE' = '3972DC9744F6499F0F9B2DBF76696F2AE7AD8AF9B23DDE66D6AF86C9DFB36986'
}
$dir = Join-Path $AppDirectory 'plugins/voice'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($key in $files.Keys) {
    $name = [IO.Path]::GetFileName($key)
    $dest = Join-Path $dir $name
    if ($OfflineDirectory) {
        $source = Join-Path $OfflineDirectory $name
    } else {
        $source = Join-Path $dir "$name.download"
        Invoke-WebRequest -Uri "$base/$key" -OutFile $source
    }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $files[$key]) { throw "Invalid checksum for $name" }
    if ($OfflineDirectory) { Copy-Item -LiteralPath $source -Destination $dest -Force }
    else { Move-Item -LiteralPath $source -Destination $dest -Force }
}
"Source: https://github.com/dkaraush/tinyasr/tree/$revision (GPL-3.0-or-later)" | Set-Content -LiteralPath (Join-Path $dir 'SOURCE.txt')
