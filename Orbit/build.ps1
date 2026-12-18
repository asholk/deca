$ErrorActionPreference = 'Stop'
Push-Location $PSScriptRoot
try {
    cargo build --manifest-path cli/Cargo.toml --release --locked --bin orbit-media --bin orbit
    if ($LASTEXITCODE) { throw 'Orbit Media build failed' }
    Copy-Item -LiteralPath cli/target/release/orbit.exe -Destination orbit.exe -Force
    Copy-Item -LiteralPath cli/target/release/orbit-media.exe -Destination orbit-media.exe -Force
} finally {
    Pop-Location
}
