# Windows installer (per user)

`DECA-Setup.exe --quiet` installs the Rust desktop app into
`%LOCALAPPDATA%\Programs\DECA`, adds a Start Menu shortcut and registers an
uninstaller. It needs no administrator privileges or installer UI.
`DECA-Setup.exe --verify` checks the embedded executable resources without
installing anything. Run the registered uninstaller to remove program files
without deleting session data. The installer does not stop or change an existing
daemon, move its profile, overwrite its configured executable, or change
Telegram pairing. A daemon binary is bundled alongside the desktop for a new
installation.
