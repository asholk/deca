use std::{env, error::Error, ffi::c_void, fs, path::PathBuf, process::Command, ptr};

use axum::http::Request;
use reqwest::Url;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Fullscreen, Icon, ResizeDirection, Window, WindowBuilder},
};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Dwm::{
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUNDSMALL,
        DWMWINDOWATTRIBUTE, DwmSetWindowAttribute,
    },
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    UI::WindowsAndMessaging::{
        GetWindowPlacement, MB_ICONERROR, MB_OK, MessageBoxW, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED,
        SW_SHOWNORMAL, SetWindowPlacement, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
    },
};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

enum Action {
    SignIn(String, String),
    PickFolder(u32, String),
    Drag,
    Resize(ResizeDirection),
    Minimize,
    Maximize,
    Fullscreen,
    Close,
    DarkBackdrop(bool),
    Blur(Blur),
}

#[derive(Clone, Copy)]
enum Blur {
    Off,
    Soft,
    Strong,
}

impl Action {
    fn parse(message: &str) -> Option<Self> {
        use ResizeDirection::*;
        Some(match message {
            value if value.starts_with("sign-in:") => {
                let (agent, id) = value.strip_prefix("sign-in:")?.split_once(':')?;
                if !matches!(agent, "claude" | "codex") || !crate::daemon::sign_in_id(id) {
                    return None;
                }
                Self::SignIn(agent.to_owned(), id.to_owned())
            }
            value if value.starts_with("pick-folder:") => {
                let (id, path) = value.strip_prefix("pick-folder:")?.split_once(':')?;
                Self::PickFolder(id.parse().ok()?, path.to_owned())
            }
            "drag" => Self::Drag,
            "minimize" => Self::Minimize,
            "maximize" => Self::Maximize,
            "fullscreen" => Self::Fullscreen,
            "close" => Self::Close,
            "theme-dark" => Self::DarkBackdrop(true),
            "theme-light" => Self::DarkBackdrop(false),
            "blur-off" => Self::Blur(Blur::Off),
            "blur-soft" => Self::Blur(Blur::Soft),
            "blur-strong" => Self::Blur(Blur::Strong),
            "resize-n" => Self::Resize(North),
            "resize-ne" => Self::Resize(NorthEast),
            "resize-e" => Self::Resize(East),
            "resize-se" => Self::Resize(SouthEast),
            "resize-s" => Self::Resize(South),
            "resize-sw" => Self::Resize(SouthWest),
            "resize-w" => Self::Resize(West),
            "resize-nw" => Self::Resize(NorthWest),
            _ => return None,
        })
    }
}

fn belongs_to(origin: &Url, navigation: &str) -> bool {
    Url::parse(navigation).is_ok_and(|url| url.origin() == origin.origin())
}

fn set_window_attribute(window: &Window, attribute: DWMWINDOWATTRIBUTE, value: i32) -> bool {
    // The Tao window owns the HWND. These DWM attributes take one 32-bit value.
    unsafe {
        DwmSetWindowAttribute(
            window.hwnd() as HWND,
            attribute as u32,
            ptr::from_ref(&value).cast(),
            size_of::<i32>() as u32,
        ) >= 0
    }
}

fn desktop_glass(window: &Window) {
    set_window_attribute(window, DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
    set_window_attribute(window, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUNDSMALL);
    apply_accent_blur(window, Blur::Strong);
}

fn apply_accent_blur(window: &Window, blur: Blur) {
    const DISABLE_ACCENT: i32 = 0;
    const ENABLE_ACRYLIC_BLUR_BEHIND: i32 = 4;
    const MODERN_ACRYLIC_RECIPE: i32 = 2;
    const ACCENT_POLICY: u32 = 19;

    #[repr(C)]
    struct AccentPolicy {
        state: i32,
        flags: i32,
        gradient_abgr: u32,
        animation: i32,
    }

    #[repr(C)]
    struct CompositionAttribute {
        attribute: u32,
        data: *mut c_void,
        size: usize,
    }

    type SetCompositionAttribute =
        unsafe extern "system" fn(HWND, *mut CompositionAttribute) -> i32;

    let (state, flags, gradient_abgr) = match blur {
        Blur::Off => (DISABLE_ACCENT, 0, 0),
        Blur::Soft => (
            ENABLE_ACRYLIC_BLUR_BEHIND,
            MODERN_ACRYLIC_RECIPE,
            0x01222222,
        ),
        Blur::Strong => (ENABLE_ACRYLIC_BLUR_BEHIND, 0, 0x01222222),
    };
    let mut policy = AccentPolicy {
        state,
        flags,
        // The WebView supplies the user-adjustable tint on top of the effect.
        gradient_abgr,
        animation: 0,
    };
    let mut attribute = CompositionAttribute {
        attribute: ACCENT_POLICY,
        data: ptr::from_mut(&mut policy).cast(),
        size: size_of::<AccentPolicy>(),
    };
    // User32 is already loaded by Tao. Resolve the optional Win32 export
    // at runtime. If the policy cannot be set, the window stays transparent.
    unsafe {
        let user32 = GetModuleHandleW(windows_sys::w!("user32.dll"));
        if !user32.is_null()
            && let Some(proc) =
                GetProcAddress(user32, c"SetWindowCompositionAttribute".as_ptr().cast())
        {
            let set: SetCompositionAttribute = std::mem::transmute(proc);
            set(window.hwnd() as HWND, &mut attribute);
        }
    }
}

// Launch only a fixed vendor login in a fresh console. Neither a shell
// command nor a directory crosses IPC. The owner confirms in the console.
fn login_console(profile: &std::path::Path, agent: &str, id: &str) -> std::io::Result<Command> {
    use std::os::windows::process::CommandExt;
    let invalid = || std::io::Error::other("Invalid local sign-in.");
    if !crate::daemon::sign_in_id(id) {
        return Err(invalid());
    }
    let (key, script) = match agent {
        "codex" => (
            "CODEX_HOME",
            "$null = Read-Host 'Press Enter to run codex login or close to cancel'; codex login",
        ),
        "claude" => (
            "CLAUDE_CONFIG_DIR",
            "$null = Read-Host 'Press Enter to run claude auth login or close to cancel'; claude auth login",
        ),
        _ => return Err(invalid()),
    };
    let windows = PathBuf::from(env::var_os("SystemRoot").ok_or_else(invalid)?);
    let mut command = Command::new(windows.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    command
        .creation_flags(0x00000010) // CREATE_NEW_CONSOLE
        .current_dir(env::var_os("USERPROFILE").ok_or_else(invalid)?)
        .args(["-NoProfile", "-NoExit", "-Command", script]);
    if id != "default" {
        let dir = profile.join("profiles").join(id);
        if !dir.is_dir() || dir.is_symlink() {
            return Err(invalid());
        }
        command.env(key, dir);
        for name in [
            "CODEX_API_KEY",
            "CODEX_ACCESS_TOKEN",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_API_KEY",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "CLAUDE_SECURESTORAGE_CONFIG_DIR",
            "ANTHROPIC_PROFILE",
            "ANTHROPIC_FEDERATION_RULE_ID",
            "CLAUDE_CODE_USE_BEDROCK",
            "CLAUDE_CODE_USE_VERTEX",
            "CLAUDE_CODE_USE_FOUNDRY",
            "CLAUDE_CODE_USE_ANTHROPIC_AWS",
        ] {
            command.env_remove(name);
        }
    }
    Ok(command)
}

// Use workspace coordinates in both directions. In particular, a maximized
// window still has a separate normal rectangle and it may have a negative x.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct WindowState {
    normal: [i32; 4],
    maximized: bool,
    fullscreen: bool,
}

impl WindowState {
    fn valid(&self) -> bool {
        let [left, top, right, bottom] = self.normal;
        (1..=65536).contains(&right.saturating_sub(left))
            && (1..=65536).contains(&bottom.saturating_sub(top))
            && self.normal.iter().all(|n| n.unsigned_abs() <= 1_000_000)
    }

    fn from_placement(p: &WINDOWPLACEMENT) -> Self {
        let r = p.rcNormalPosition;
        Self {
            normal: [r.left, r.top, r.right, r.bottom],
            maximized: p.showCmd == SW_SHOWMAXIMIZED as u32
                || (p.showCmd == SW_SHOWMINIMIZED as u32 && p.flags & WPF_RESTORETOMAXIMIZED != 0),
            fullscreen: false,
        }
    }

    fn capture(window: &Window) -> Option<Self> {
        let mut p = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        // SAFETY: the live Tao window owns this HWND and p is correctly sized.
        let ok = unsafe { GetWindowPlacement(window.hwnd() as HWND, &mut p) };
        let state = Self::from_placement(&p);
        (ok != 0 && state.valid()).then_some(state)
    }

    fn placement(self) -> WINDOWPLACEMENT {
        let [left, top, right, bottom] = self.normal;
        let mut p = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            showCmd: if self.maximized {
                SW_SHOWMAXIMIZED
            } else {
                SW_SHOWNORMAL
            } as u32,
            ..Default::default()
        };
        p.rcNormalPosition = windows_sys::Win32::Foundation::RECT {
            left,
            top,
            right,
            bottom,
        };
        p.ptMaxPosition.x = -1;
        p.ptMaxPosition.y = -1;
        p
    }

    fn restore(self, window: &Window) -> bool {
        // SetWindowPlacement also brings a disconnected monitor's bounds back on screen.
        let p = self.placement();
        // SAFETY: p lives through this synchronous call on the window thread.
        unsafe { SetWindowPlacement(window.hwnd() as HWND, &p) != 0 }
    }
}

pub fn open(address: &str, daemon_profile: Option<PathBuf>) -> Result<(), Box<dyn Error>> {
    let origin = Url::parse(address)?;
    let port = origin
        .port_or_known_default()
        .ok_or("Missing workspace port")?;
    let events = EventLoopBuilder::<Action>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title("DECA")
        .with_window_icon(Icon::from_resource(1, None).ok())
        .with_inner_size(LogicalSize::new(1180.0, 770.0))
        .with_min_inner_size(LogicalSize::new(480.0, 390.0))
        .with_visible(false)
        .with_decorations(false)
        // Tao's undecorated shadow changes the frame and can make WebView2 opaque.
        .with_undecorated_shadow(false)
        .with_transparent(true)
        .build(&events)?;

    // Keep the existing WebView profile across the rename.
    let profile = env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(env::temp_dir)
        .join("Caprock Rust")
        .join("WebView2");
    fs::create_dir_all(&profile)?;
    let state_path = profile.with_file_name("window.json");
    let saved = fs::read(&state_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<WindowState>(&bytes).ok())
        .filter(WindowState::valid);
    let mut context = WebContext::new(Some(profile));
    let proxy = events.create_proxy();
    let ipc_origin = origin.clone();
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_url(origin.as_str())
        .with_transparent(true)
        .with_background_color((0, 0, 0, 0))
        .with_initialization_script(
            "window.__CAPROCK_NATIVE__ = true; document.documentElement?.setAttribute('data-native', 'windows');",
        )
        .with_navigation_handler(move |url| belongs_to(&origin, &url))
        .with_new_window_req_handler(move |address, _| {
            if let Ok(url) = Url::parse(&address)
                && matches!(url.scheme(), "http" | "https")
                && url.username().is_empty()
                && url.password().is_none()
                && let Some(windows) = env::var_os("WINDIR")
            {
                let _ = Command::new(PathBuf::from(windows).join("explorer.exe"))
                    .arg(url.as_str()).spawn();
            }
            NewWindowResponse::Deny
        })
        .with_ipc_handler(move |request: Request<String>| {
            if belongs_to(&ipc_origin, &request.uri().to_string())
                && let Some(action) = Action::parse(request.body())
            {
                let _ = proxy.send_event(action);
            }
        })
        .build(&window)?;

    desktop_glass(&window);
    let mut before_fullscreen = None;
    if let Some(state) = saved.filter(|s| s.restore(&window)) {
        if state.fullscreen {
            before_fullscreen = Some(state);
            window.set_fullscreen(Some(Fullscreen::Borderless(window.current_monitor())));
        }
    } else {
        window.set_visible(true);
    }
    crate::instance::register(window.hwnd() as HWND, port)?;
    let mut last_state = (false, false);
    events.run(move |event, _, flow| {
        *flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(Action::SignIn(agent, id)) => {
                let started = daemon_profile.as_deref().is_some_and(|root| {
                    login_console(root, &agent, &id).and_then(|mut cmd| cmd.spawn()).is_ok()
                });
                if !started {
                    let _ = webview.evaluate_script("window.dispatchEvent(new Event('deca-login-unavailable'))");
                }
            }
            Event::UserEvent(Action::Close) => *flow = ControlFlow::Exit,
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                window_id,
                ..
            } if window_id == window.id() => *flow = ControlFlow::Exit,
            Event::UserEvent(Action::PickFolder(id, path)) => {
                // Only a directory explicitly selected in the OS dialog crosses IPC.
                let mut dialog = rfd::FileDialog::new().set_parent(&window);
                let start = std::path::Path::new(&path);
                if matches!(start.components().next(), Some(std::path::Component::Prefix(p))
                    if matches!(p.kind(), std::path::Prefix::Disk(_))) && start.is_absolute() && start.is_dir() {
                    dialog = dialog.set_directory(start);
                }
                let selected = dialog.pick_folder();
                let detail = serde_json::json!({"id": id, "path": selected.as_ref().and_then(|p| p.to_str())});
                let _ = webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('deca-folder',{{detail:{detail}}}));"
                ));
            }
            Event::UserEvent(Action::Minimize) => window.set_minimized(true),
            Event::UserEvent(Action::DarkBackdrop(dark)) => {
                set_window_attribute(&window, DWMWA_USE_IMMERSIVE_DARK_MODE, i32::from(dark));
            }
            Event::UserEvent(Action::Blur(blur)) => apply_accent_blur(&window, blur),
            Event::UserEvent(Action::Maximize) if window.fullscreen().is_none() => {
                window.set_maximized(!window.is_maximized());
            }
            Event::UserEvent(Action::Fullscreen) => {
                if window.fullscreen().is_none() {
                    before_fullscreen = WindowState::capture(&window);
                } else {
                    before_fullscreen = None;
                }
                let next =
                    window.fullscreen().is_none().then(|| Fullscreen::Borderless(window.current_monitor()));
                window.set_fullscreen(next);
            }
            Event::UserEvent(Action::Drag) if window.fullscreen().is_none() => {
                let _ = window.drag_window();
            }
            Event::UserEvent(Action::Resize(direction))
                if window.fullscreen().is_none() && !window.is_maximized() =>
            {
                let _ = window.drag_resize_window(direction);
            }
            _ => {}
        }
        if *flow == ControlFlow::Exit {
            let state = match before_fullscreen {
                Some(previous) => Some(WindowState { fullscreen: true, ..previous }),
                None => WindowState::capture(&window),
            };
            if let Some(state) = state
                && let Ok(bytes) = serde_json::to_vec(&state)
            {
                let _ = fs::write(&state_path, bytes);
            }
            return;
        }
        let size_state = (window.is_maximized(), window.fullscreen().is_some());
        if size_state != last_state {
            last_state = size_state;
            let _ = webview.evaluate_script(&format!(
                "document.documentElement.dataset.maximized='{}';document.documentElement.dataset.fullscreen='{}';",
                size_state.0, size_state.1
            ));
        }
    })
}

pub fn startup_error(message: &str) {
    let title: Vec<u16> = "DECA\0".encode_utf16().collect();
    let detail: Vec<u16> = message.encode_utf16().chain([0]).collect();
    // Both strings are terminated and outlive the modal Win32 call.
    unsafe {
        MessageBoxW(
            ptr::null_mut(),
            detail.as_ptr(),
            title.as_ptr(),
            MB_OK | MB_ICONERROR,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn placement_keeps_normal_bounds_and_never_opens_minimized() {
        for maximized in [false, true] {
            let state = WindowState {
                normal: [-1600, 40, -300, 880],
                maximized,
                fullscreen: false,
            };
            assert!(state.valid());
            let mut p = state.placement();
            assert_eq!(WindowState::from_placement(&p), state);
            p.showCmd = SW_SHOWMINIMIZED as u32;
            p.flags = if maximized { WPF_RESTORETOMAXIMIZED } else { 0 };
            assert_eq!(WindowState::from_placement(&p), state);
            assert_ne!(
                WindowState::from_placement(&p).placement().showCmd,
                SW_SHOWMINIMIZED as u32
            );
        }
    }

    #[test]
    fn fullscreen_preserves_the_underlying_mode_and_invalid_bounds_are_rejected() {
        let mut state = WindowState {
            normal: [40, 50, 900, 600],
            maximized: true,
            fullscreen: true,
        };
        let restored: WindowState =
            serde_json::from_slice(&serde_json::to_vec(&state).unwrap()).unwrap();
        assert_eq!(state, restored);
        assert_eq!(restored.placement().showCmd, SW_SHOWMAXIMIZED as u32);
        state.normal = [0, 10, 0, 30];
        assert!(!state.valid());
        state.normal = [i32::MIN, 0, i32::MAX, 700];
        assert!(!state.valid());
    }

    #[test]
    fn login_is_scoped_to_the_selected_profile() {
        assert!(Action::parse("sign-in:codex:abc123ef").is_some());
        assert!(Action::parse("sign-in:other:default").is_none());
        assert!(Action::parse("sign-in:claude:../other").is_none());
        let temp = env::temp_dir().join(format!("deca-login-test-{}", std::process::id()));
        fs::create_dir(&temp).unwrap();
        let dir = temp.join("profiles").join("abc123ef");
        fs::create_dir_all(&dir).unwrap();
        for (agent, key, login) in [
            ("codex", "CODEX_HOME", "codex login"),
            ("claude", "CLAUDE_CONFIG_DIR", "claude auth login"),
        ] {
            let cmd = login_console(&temp, agent, "abc123ef").unwrap();
            assert!(
                cmd.get_envs()
                    .any(|(name, val)| name == key && val == Some(dir.as_os_str()))
            );
            assert!(
                cmd.get_args()
                    .last()
                    .unwrap()
                    .to_string_lossy()
                    .ends_with(login)
            );
            assert!(login_console(&temp, agent, "deadbeef").is_err());
        }
        fs::remove_dir(dir).unwrap();
        fs::remove_dir(temp.join("profiles")).unwrap();
        fs::remove_dir(temp).unwrap();
    }
    #[test]
    fn native_picker_keeps_drive_and_request_id() {
        assert!(
            matches!(Action::parse(r"pick-folder:42:E:\My Work"), Some(Action::PickFolder(42, dir)) if dir == r"E:\My Work")
        );
        assert!(Action::parse("pick-folder:invalid:C:").is_none());
    }
}
