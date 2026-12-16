//! Windows desktop sign-in entry. The background service has its own lifecycle.
use crate::daemon::Failure;
use serde_json::{Value, json};
use std::{env, io, path::Path};
use winreg::{
    RegKey,
    enums::{HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE},
};

const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const NAME: &str = "DECA Desktop";

fn command(exe: &Path) -> io::Result<String> {
    let path = exe
        .to_str()
        .filter(|s| !s.contains('"') && exe.is_absolute())
        .ok_or_else(|| io::Error::other("Invalid desktop executable path."))?;
    let value = format!("\"{path}\"");
    if value.encode_utf16().count() > 260 {
        return Err(io::Error::other(
            "The desktop path is too long for Windows sign-in.",
        ));
    }
    Ok(value)
}

fn update(change: Option<bool>) -> io::Result<bool> {
    let expected = command(&env::current_exe()?)?;
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let key = if change.is_some() {
        user.create_subkey_with_flags(RUN, KEY_QUERY_VALUE | KEY_SET_VALUE)?
            .0
    } else {
        match user.open_subkey(RUN) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(false),
            other => other?,
        }
    };
    let registered = || match key.get_value::<String, _>(NAME) {
        Ok(value) if value == expected => Ok(true),
        Ok(_) => Err(io::Error::other(
            "Another DECA installation owns the sign-in entry.",
        )),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    };
    let before = registered()?;
    match change {
        Some(true) if !before => key.set_value(NAME, &expected)?,
        Some(false) if before => key.delete_value(NAME)?,
        _ => return Ok(before),
    }
    registered()
}

pub fn desktop(change: Option<bool>) -> Result<Value, Failure> {
    if env::args_os().any(|arg| arg == "--serve") {
        return Err(Failure::bad("Desktop sign-in requires the Windows app."));
    }
    let enabled = update(change).map_err(|e| Failure::bad(e.to_string()))?;
    Ok(json!({"available": true, "enabled": enabled}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_a_quoted_absolute_desktop_path() {
        assert_eq!(
            command(Path::new(r"C:\My Apps\DECA.exe")).unwrap(),
            r#""C:\My Apps\DECA.exe""#
        );
        assert!(command(Path::new("deca.exe")).is_err());
        assert!(command(Path::new(r#"C:\DECA.exe" --serve"#)).is_err());
        assert!(command(Path::new(&format!(r"C:\{}\deca.exe", "x".repeat(260)))).is_err());
    }
}
