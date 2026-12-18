# Windows x64 setup

Run `DECA-Setup.exe` as the Windows user who will use DECA. It verifies
the package, installs the desktop into `%LOCALAPPDATA%\Programs\DECA`,
creates a Start menu shortcut, registers an uninstaller and opens DECA.
No administrator privileges are required. If the
[WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/#download)
is missing, setup offers to open Microsoft's download page. Install the
Evergreen Runtime, then launch DECA from Start.

The first-run guide and Settings > Plugins let you choose components.
DECA only offers bundled installers from its standard installation folder.
It keeps the package in `%LOCALAPPDATA%\DECA\Installer\DECA-Setup-v2.exe`.
Existing desktop preferences, sessions, sign-ins, bots and user profiles
stay on their own computer. Set up any required accounts on the new PC.

- **Orbit Core** provides the local workspace daemon. Install this component
  to open a local workspace on a fresh PC. DECA starts it when connecting.
  Existing daemon overrides and legacy desktop installations remain usable.
- **Orbit CLI** adds `%USERPROFILE%\.local\bin` to the user PATH if absent.
  Open a new terminal to use `orbit`. The CLI, Core and Media executables
  install independently in that folder. Existing executables are preserved.
- **Orbit Media** runs separately. Install Orbit CLI and Media, then run
  `orbit media serve` in a new terminal. Configure providers in DECA.
- **Orbit Telegram** uses Orbit CLI and requires Python 3.10+ with pip and
  tkinter on PATH. The installer uses a dedicated virtual environment in
  `%LOCALAPPDATA%\Orbit` and downloads pinned dependencies from PyPI.
  Sign in separately using the local Telegram window.

Use `--quiet` to install the desktop without opening DECA. Use `--verify`
to check every embedded payload against its SHA-256 digest without installing
anything. The embedded manifest detects corruption. Verify the setup file's
own digest against a separately supplied checksum before running it.

The registered uninstaller removes the desktop and shortcut. It leaves the
installer cache, shared Orbit tools, PATH entry and user data intact.
No installer action stops a running daemon. Close DECA before upgrading.
Installation errors are logged to `%LOCALAPPDATA%\DECA\Installer\setup-error.log`.

## Build

From the repository root, with the Orbit source tree inside this checkout
and Python 3.10+ and the Windows MSVC Rust target installed, run the following
in PowerShell after building the web dashboard. These builds statically link
the Rust programs' C runtime. Setup uses a temporary copy of unsigned Orbit
Media to remove local Cargo paths left in native library diagnostics. The
original compiler output stays untouched. Sign the package after this step.

```powershell
$env:RUSTFLAGS = "-C target-feature=+crt-static --remap-path-prefix=$env:USERPROFILE=profile"
$target = 'x86_64-pc-windows-msvc'
cargo build --manifest-path caprock-rust/Cargo.toml --release --locked --target $target --bin deca
cargo build --manifest-path ./Orbit/cli/Cargo.toml --release --locked --target $target --bin orbit --bin orbit-media
$core = "caprock-rust/target/$target/release/orbit-core.exe"
go build -trimpath -ldflags '-X github.com/dspv/caprock/internal/version.Product=DECA -X github.com/dspv/caprock/internal/version.CoreCommand=orbit-core' -o $core ./cmd/caprock
./caprock-rust/installer/build-windows.ps1 -Daemon $core -OrbitRoot ./Orbit
```

The build script checks the Core command and DECA product identity.
It reads only the named executables, Telegram client sources, icon and
requirements. It prefers the Windows target directory above, falling
back to `target/release` for native builds. Use `-Desktop` or `-OutFile`
to specify alternate paths. By default setup is written beside `deca.exe`.
