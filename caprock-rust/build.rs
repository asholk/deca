fn release_notes() {
    // Only opt-in, user-facing trailers are part of the installed app.
    let git = |args: &[&str]| {
        std::process::Command::new("git")
            .args(args)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .unwrap_or_default()
    };
    for path in ["HEAD", "refs/heads"] {
        let file = git(&["rev-parse", "--git-path", path]);
        if !file.trim().is_empty() {
            println!("cargo:rerun-if-changed={}", file.trim());
        }
    }
    let notes = git(&[
        "log",
        "-100",
        "--no-merges",
        "--grep=^User-Visible: ",
        "--format=%as%x09%h%x09%(trailers:key=User-Visible,valueonly,separator=%x20)",
        "--",
        ".",
    ]);
    let out = std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap());
    std::fs::write(out.join("updates.txt"), notes).expect("Write release notes");
}

fn main() {
    release_notes();
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=windows.rc");
        println!("cargo:rerun-if-changed=assets/deca.ico");
        embed_resource::compile("windows.rc", embed_resource::NONE)
            .manifest_required()
            .expect("Embed DECA's Windows icon");
    }
}
