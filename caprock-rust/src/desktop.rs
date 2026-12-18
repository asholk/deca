use std::{env, error::Error, ffi::c_void, fs, path::PathBuf, process::Command, ptr, time::Instant};

use axum::http::Request;
use reqwest::Url;
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Fullscreen, Icon, ResizeDirection, Window, WindowBuilder, WindowId},
};
use windows_sys::Win32::{
    Foundation::HWND,
    Graphics::Dwm::{
        DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_TRANSITIONS_FORCEDISABLED,
        DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND,
        DWMWINDOWATTRIBUTE, DwmSetWindowAttribute,
    },
    System::LibraryLoader::{GetModuleHandleW, GetProcAddress},
    UI::WindowsAndMessaging::{
        GetWindowPlacement, IsZoomed, MB_ICONERROR, MB_OK, MessageBoxW, SC_MAXIMIZE, SC_RESTORE,
        SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED, SW_SHOWNORMAL, SendMessageW, SetWindowPlacement,
        WINDOWPLACEMENT, WM_SYSCOMMAND, WPF_RESTORETOMAXIMIZED,
    },
};
use wry::{NewWindowResponse, WebContext, WebView, WebViewBuilder};

use crate::duck::Recording;

fn flash_reply(hwnd: HWND) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FLASHW_TIMERNOFG, FLASHW_TRAY, FLASHWINFO, FlashWindowEx, GetForegroundWindow, IsWindowVisible,
    };
    // Only the taskbar button. Windows cancels the flash when the user returns.
    unsafe {
        if GetForegroundWindow() == hwnd || IsWindowVisible(hwnd) == 0 {
            return;
        }
        FlashWindowEx(&FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd,
            dwFlags: FLASHW_TRAY | FLASHW_TIMERNOFG,
            uCount: u32::MAX,
            dwTimeout: 0,
        });
    }
}

enum Action {
    DetachGroup(String),
    Recording(Recording),
    DuckReady(u64, bool),
    ReplyAttention,
    SignIn(String, String),
    AccountFinished(String, bool),
    AgyCheck,
    AgyStatus(serde_json::Value),
    PickFiles(u32),
    OpenHtml(String, String),
    HtmlReady(String),
    PickFolder(u32, String),
    Drag,
    Resize(ResizeDirection),
    Minimize,
    Maximize,
    Fullscreen,
    Close,
    Ready,
    DarkBackdrop(bool),
    Blur(Blur),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Blur {
    Off,
    Soft,
    Strong,
}

impl Action {
    fn parse(message: &str) -> Option<Self> {
        use ResizeDirection::*;
        Some(match message {
            value if value.starts_with("detach-group:") => {
                let id = value.strip_prefix("detach-group:")?;
                if !(1..=128).contains(&id.len())
                    || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
                {
                    return None;
                }
                Self::DetachGroup(id.to_owned())
            }
            "reply-attention" => Self::ReplyAttention,
            "voice-begin" => Self::Recording(Recording::Begin(None)),
            "voice-end" => Self::Recording(Recording::End),
            value if value.starts_with("voice-begin:") => {
                let raw = value.strip_prefix("voice-begin:")?;
                let id = raw.parse::<u64>().ok()?;
                if !raw.bytes().all(|b| b.is_ascii_digit())
                    || !(1..=9_007_199_254_740_991).contains(&id)
                {
                    return None;
                }
                Self::Recording(Recording::Begin(Some(id)))
            }
            "antigravity-status" => Self::AgyCheck,
            value if value.starts_with("sign-in:") => {
                let (agent, id) = value.strip_prefix("sign-in:")?.split_once(':')?;
                if !matches!((agent, id), ("claude" | "codex", _) | ("antigravity", "default" | "manual"))
                    || !crate::daemon::sign_in_id(id) {
                    return None;
                }
                Self::SignIn(agent.to_owned(), id.to_owned())
            }
            value if value.starts_with("open-html:") => {
                let (key, path) = value.strip_prefix("open-html:")?.split_once(':')?;
                if key.len() != 32 || !key.bytes().all(|b| b.is_ascii_hexdigit()) {
                    return None;
                }
                Self::OpenHtml(key.to_owned(), path.to_owned())
            }
            value if value.starts_with("pick-files:") => {
                Self::PickFiles(value.strip_prefix("pick-files:")?.parse().ok()?)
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
            "window-ready" => Self::Ready,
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

fn browser_url(address: &str) -> Option<Url> {
    let url = Url::parse(address).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
        .then_some(url)
}

fn open_browser(url: &Url) {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    let address: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
    // The URL is the target, never a shell command or a file manager argument.
    // Both UTF-16 strings remain valid for the synchronous ShellExecuteW call.
    let result = unsafe {
        ShellExecuteW(
            ptr::null_mut(),
            windows_sys::w!("open"),
            address.as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        eprintln!("Windows could not open the default browser ({})", result as isize);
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
    set_window_attribute(window, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND);
    // Keep the acrylic and transparent WebView rectangular with no second outline.
    set_window_attribute(window, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE as i32);
    // Allow DWM to follow the user's Windows animation preferences.
    set_window_attribute(window, DWMWA_TRANSITIONS_FORCEDISABLED, 0);
    apply_accent_blur(window.hwnd() as HWND, Blur::Strong);
}

// The tray and a second launch both show the same HWND through Win32.
// Arm one restore on the owning UI thread, not on normal resizes.
thread_local! {
    static TRAY_BLUR: std::cell::Cell<Option<Blur>> = const { std::cell::Cell::new(None) };
}

pub(crate) fn prepare_tray_surface(hwnd: HWND) {
    if let Some(blur) = TRAY_BLUR.take() {
        apply_accent_blur(hwnd, blur);
    }
}

fn apply_accent_blur(hwnd: HWND, blur: Blur) {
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
            set(hwnd, &mut attribute);
        }
    }
}

fn agy_binary() -> Option<PathBuf> {
    let path = PathBuf::from(env::var_os("LOCALAPPDATA")?).join("agy/bin/agy.exe");
    path.is_file().then_some(path)
}

fn agy_status() -> serde_json::Value {
    use std::os::windows::process::CommandExt;
    use std::process::Stdio;
    let Some(path) = agy_binary() else {
        return serde_json::json!({"installed": false});
    };
    let run = |args: &[&str], version: bool| {
        let mut child = Command::new(&path)
            .args(args)
            .creation_flags(0x08000000)
            .stdin(Stdio::null())
            .stdout(if version { Stdio::piped() } else { Stdio::null() })
            .stderr(Stdio::null())
            .spawn().ok()?;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return child.wait_with_output().ok(),
                Ok(None) if std::time::Instant::now() < deadline =>
                    std::thread::sleep(std::time::Duration::from_millis(50)),
                _ => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
            }
        }
    };
    let version = run(&["--version"], true)
        .filter(|out| out.status.success())
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_owned())
        .filter(|s| s.len() <= 40 && s.bytes().all(|b| b.is_ascii_digit() || b == b'.'));
    // Only the exit status crosses IPC. The CLI can print account details.
    let signed_in = match run(&["login", "--status"], false).and_then(|out| out.status.code()) {
        Some(0) => Some(true),
        Some(1) => Some(false),
        _ => None,
    };
    // Model discovery does not submit a prompt. Ignore all account and model text.
    let models = if signed_in == Some(true) {
        run(&["models"], false).map(|out| out.status.success())
    } else {
        None
    };
    serde_json::json!({"installed": true, "version": version, "signed_in": signed_in, "models": models})
}

// Only a fixed vendor login can be launched. No command or path crosses IPC.
fn login_console(profile: &std::path::Path, agent: &str, id: &str) -> std::io::Result<Command> {
    use std::os::windows::process::CommandExt;
    let invalid = || std::io::Error::other("Invalid local sign-in.");
    if !crate::daemon::sign_in_id(id) {
        return Err(invalid());
    }
    if agent == "antigravity" && matches!(id, "default" | "manual") {
        let binary = agy_binary().ok_or_else(invalid)?;
        let mut command = Command::new(binary);
        command.creation_flags(0x00000010)
            .current_dir(env::var_os("USERPROFILE").ok_or_else(invalid)?)
            .arg("login");
        if id == "manual" {
            command.arg("--no-browser");
        }
        return Ok(command);
    }
    let (key, script) = match agent {
        "codex" => (
            "CODEX_HOME",
            "codex login",
        ),
        "claude" => (
            "CLAUDE_CONFIG_DIR",
            "claude auth login",
        ),
        _ => return Err(invalid()),
    };
    let windows = PathBuf::from(env::var_os("SystemRoot").ok_or_else(invalid)?);
    let mut command = Command::new(windows.join(r"System32\WindowsPowerShell\v1.0\powershell.exe"));
    crate::with_cli_links(&mut command);
    command
        .creation_flags(0x00000010) // CREATE_NEW_CONSOLE
        .current_dir(env::var_os("USERPROFILE").ok_or_else(invalid)?)
        .args(["-NoProfile", "-Command", script]);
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

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct SavedWindow {
    #[serde(flatten)]
    state: WindowState,
    #[serde(default)]
    display: Option<SavedDisplay>,
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
struct SavedDisplay {
    key: String,
    origin: [i32; 2],
}

impl SavedDisplay {
    fn read(monitor: tao::monitor::MonitorHandle) -> Option<Self> {
        use windows_sys::Win32::{
            Graphics::Gdi::{DISPLAY_DEVICEW, EnumDisplayDevicesW},
            UI::WindowsAndMessaging::EDD_GET_DEVICE_INTERFACE_NAME,
        };
        let name = monitor.name()?;
        let wide: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let mut device = DISPLAY_DEVICEW {
            cb: size_of::<DISPLAY_DEVICEW>() as u32,
            ..Default::default()
        };
        // The interface path survives changes to the primary display and GDI numbering.
        let found = unsafe {
            EnumDisplayDevicesW(wide.as_ptr(), 0, &mut device, EDD_GET_DEVICE_INTERFACE_NAME)
        };
        let key = if found != 0 && device.DeviceID[0] != 0 {
            let end = device.DeviceID.iter().position(|v| *v == 0).unwrap_or(device.DeviceID.len());
            String::from_utf16_lossy(&device.DeviceID[..end])
        } else {
            name
        };
        let pos = monitor.position();
        Some(Self { key, origin: [pos.x, pos.y] })
    }
}

impl SavedWindow {
    fn resolve(mut self, window: &Window) -> WindowState {
        if let Some(old) = self.display
            && let Some(monitor) = window.available_monitors().find(|monitor| {
                SavedDisplay::read(monitor.clone()).is_some_and(|display| display.key == old.key)
            })
        {
            let pos = monitor.position();
            let size = monitor.size();
            self.state.reanchor(old.origin, [pos.x, pos.y], [size.width as i32, size.height as i32]);
        }
        self.state
    }
}

fn save_window(path: &std::path::Path, view: &WorkspaceWindow, hidden: Option<WindowState>) {
    let state = match view.before_fullscreen {
        Some(previous) => Some(WindowState { fullscreen: true, ..previous }),
        None => hidden.or_else(|| WindowState::capture(&view.window)),
    };
    if let Some(state) = state {
        let display = view.window.current_monitor().and_then(SavedDisplay::read);
        if let Ok(bytes) = serde_json::to_vec(&SavedWindow { state, display })
            && fs::read(path).ok().as_ref() != Some(&bytes)
        {
            let temp = path.with_extension("json.tmp");
            if fs::write(&temp, bytes).is_ok() {
                let _ = fs::rename(temp, path);
            }
        }
    }
}

impl WindowState {
    fn reanchor(&mut self, old: [i32; 2], origin: [i32; 2], size: [i32; 2]) {
        if !self.valid() { return; }
        for axis in 0..2 {
            let span = self.normal[axis + 2] - self.normal[axis];
            let offset = self.normal[axis].saturating_sub(old[axis]);
            let (start, width) = if self.maximized &&
                (!(0..size[axis]).contains(&(offset.saturating_add(span / 2))) || span > size[axis]) {
                // A maximized window moved with Win+Shift+Arrow can retain
                // its previous display's normal bounds.
                let margin = size[axis] / 10;
                (margin, size[axis] - 2 * margin)
            } else {
                (offset, span)
            };
            self.normal[axis] = origin[axis].saturating_add(start);
            self.normal[axis + 2] = self.normal[axis].saturating_add(width);
        }
    }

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

    fn repair_normal(&mut self, work: [i32; 4]) {
        if !self.maximized
            || !self
                .normal
                .iter()
                .zip(work)
                .all(|(a, b)| a.abs_diff(b) <= 2)
        {
            return;
        }
        let [left, top, right, bottom] = work;
        let x = (right - left) / 10;
        let y = (bottom - top) / 10;
        self.normal = [left + x, top + y, right - x, bottom - y];
    }

    fn restore(mut self, window: &Window) -> bool {
        use windows_sys::Win32::Graphics::Gdi::{
            GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect,
        };
        let rect = self.placement().rcNormalPosition;
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        // WINDOWPLACEMENT uses workspace coordinates, excluding docked toolbars.
        if unsafe { GetMonitorInfoW(MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST), &mut info) }
            != 0
        {
            let origin = info.rcMonitor;
            let area = info.rcWork;
            self.repair_normal([
                origin.left,
                origin.top,
                origin.left + (area.right - area.left),
                origin.top + (area.bottom - area.top),
            ]);
        }
        // SetWindowPlacement also brings a disconnected monitor's bounds back on screen.
        let p = Self {
            maximized: false,
            ..self
        }
        .placement();
        // SAFETY: p lives through this synchronous call on the window thread.
        unsafe {
            let hwnd = window.hwnd() as HWND;
            if SetWindowPlacement(hwnd, &p) == 0 {
                return false;
            }
            // On a cross-DPI move Tao rescales the previous monitor's size.
            // Reapply physical bounds after WM_DPICHANGED has completed.
            let mut actual = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            if GetWindowPlacement(hwnd, &mut actual) != 0
                && Self::from_placement(&actual).normal != self.normal {
                SetWindowPlacement(hwnd, &p);
            }
            // Native placement does not update Tao's VISIBLE flag. Leaving it
            // unset makes the next style update call SW_HIDE.
            window.set_visible(true);
            // Maximize on the restored monitor, not the initial monitor.
            if self.maximized {
                windows_sys::Win32::UI::WindowsAndMessaging::ShowWindow(hwnd, SW_SHOWMAXIMIZED);
            }
            true
        }
    }
}

type WindowAction = (WindowId, Action);

struct WorkspaceWindow {
    // Drop the WebView2 controller before its parent HWND.
    webview: WebView,
    window: Window,
    group: Option<String>,
    last_state: Option<(bool, bool)>,
    before_fullscreen: Option<WindowState>,
    blur_mode: Blur,
    checking_agy: bool,
    recheck_agy: bool,
}

fn workspace_window(
    target: &EventLoopWindowTarget<WindowAction>,
    context: &mut WebContext,
    proxy: EventLoopProxy<WindowAction>,
    origin: &Url,
    group: Option<String>,
) -> Result<WorkspaceWindow, Box<dyn Error>> {
    let mut address = origin.clone();
    if let Some(id) = &group {
        address.set_fragment(Some(&format!("detached={id}")));
    }
    let window = WindowBuilder::new()
        .with_title(if group.is_some() { "DECA · Group" } else { "DECA" })
        .with_window_icon(Icon::from_resource(1, None).ok())
        .with_inner_size(LogicalSize::new(1180.0, 770.0))
        .with_min_inner_size(LogicalSize::new(480.0, 390.0))
        .with_visible(false)
        .with_decorations(false)
        // Tao's undecorated shadow changes the frame and can make WebView2 opaque.
        .with_undecorated_shadow(false)
        .with_transparent(true)
        .build(target)?;

    // A group dropped over another display should open there, including
    // displays with negative desktop coordinates and different DPI.
    if group.is_some()
        && let Ok(cursor) = window.cursor_position()
        && let Some(monitor) = window.monitor_from_point(cursor.x, cursor.y)
    {
        let start = monitor.position();
        let size = monitor.size();
        let dpi = monitor.scale_factor();
        let width = ((1180.0 * dpi) as u32).min(size.width.saturating_sub(32));
        let height = ((770.0 * dpi) as u32).min(size.height.saturating_sub(92));
        window.set_outer_position(tao::dpi::PhysicalPosition::new(
            start.x + (size.width - width) as i32 / 2,
            start.y + (size.height - height) as i32 / 3,
        ));
        window.set_inner_size(tao::dpi::PhysicalSize::new(width, height));
    }
    let window_id = window.id();
    let navigation_origin = origin.clone();
    let ipc_origin = origin.clone();
    // Keep WebView2's HTML drop target. A Wry file-drop handler replaces it
    // and would block dragging a detached group back into the main window.
    let webview = WebViewBuilder::new_with_web_context(context)
        .with_url(address.as_str())
        .with_transparent(true)
        .with_background_color((0, 0, 0, 0))
        .with_initialization_script(
            "window.__CAPROCK_NATIVE__ = true; document.documentElement?.setAttribute('data-native', 'windows');",
        )
        .with_navigation_handler(move |url| belongs_to(&navigation_origin, &url))
        .with_new_window_req_handler(move |address, _| {
            if let Some(url) = browser_url(&address) {
                open_browser(&url);
            }
            NewWindowResponse::Deny
        })
        .with_ipc_handler(move |request: Request<String>| {
            if request.uri().path() == "/" && belongs_to(&ipc_origin, &request.uri().to_string())
            {
                if let Some(key) = request.body().strip_prefix("telegram-approve:") {
                    crate::server::orbit::approve_telegram(key);
                } else if let Some(action) = Action::parse(request.body()) {
                    let _ = proxy.send_event((window_id, action));
                }
            }
        })
        .build(&window)?;

    if group.is_some() {
        crate::tray::install_detached_frame(window.hwnd() as HWND);
    }
    desktop_glass(&window);
    Ok(WorkspaceWindow {
        webview,
        window,
        group,
        last_state: None,
        before_fullscreen: None,
        blur_mode: Blur::Strong,
        checking_agy: false,
        recheck_agy: false,
    })
}

impl WorkspaceWindow {
    fn group_event(&self, event: &str, id: &str) {
        let detail = serde_json::json!({ "id": id });
        let _ = self.webview.evaluate_script(&format!(
            "window.dispatchEvent(new CustomEvent('deca-group-{event}',{{detail:{detail}}}))"
        ));
    }

    fn sync_size(&mut self) {
        let window = &self.window;
        let size_state = (unsafe { IsZoomed(window.hwnd() as HWND) != 0 }, window.fullscreen().is_some());
        if Some(size_state) != self.last_state {
            // Keep the existing acrylic and WebView surface through the DWM
            // transition. Recreating either here can flash an empty frame.
            self.last_state = Some(size_state);
            if size_state == (true, false) {
                crate::tray::fit_maximized(window.hwnd() as HWND);
            }
            let _ = self.webview.evaluate_script(&format!(
                "document.documentElement.dataset.maximized='{}';document.documentElement.dataset.fullscreen='{}';",
                size_state.0, size_state.1
            ));
        }
    }
}

pub fn open(address: &str, daemon_profile: Option<PathBuf>) -> Result<(), Box<dyn Error>> {
    let origin = Url::parse(address)?;
    let port = origin
        .port_or_known_default()
        .ok_or("Missing workspace port")?;
    let events = EventLoopBuilder::<WindowAction>::with_user_event().build();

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
        .and_then(|bytes| serde_json::from_slice::<SavedWindow>(&bytes).ok());
    let mut context = WebContext::new(Some(profile));
    let proxy = events.create_proxy();
    let mut primary = workspace_window(&events, &mut context, proxy.clone(), &origin, None)?;
    let window = &primary.window;
    let primary_id = window.id();
    let tray = crate::tray::install(window.hwnd() as HWND);
    if let Some(state) = saved.map(|s| s.resolve(window)).filter(|s| s.valid() && s.restore(window)) {
        if state.fullscreen {
            primary.before_fullscreen = Some(state);
            window.set_fullscreen(Some(Fullscreen::Borderless(window.current_monitor())));
        }
    } else {
        window.set_visible(true);
    }
    crate::instance::register(window.hwnd() as HWND, port)?;
    let mut views = vec![primary];
    let mut hidden_state = None;
    let mut tray_hidden = false;
    let duck_proxy = events.create_proxy();
    let volume = crate::duck::controller(move |id, ok| {
        let _ = duck_proxy.send_event((primary_id, Action::DuckReady(id, ok)));
    });
    let mut recording = None;
    let mut pending_duck = None;
    let mut duck_token = 0u64;
    let mut next_poll = None;
    let mut save_at = Some(Instant::now() + std::time::Duration::from_millis(500));
    events.run(move |event, target, flow| {
        let (window_id, action) = match event {
            Event::UserEvent((_, Action::DuckReady(token, ok))) => {
                let Some((owner, request, pending)) = pending_duck else { return };
                if token != pending { return; }
                pending_duck = None;
                (owner, Action::DuckReady(request, ok))
            }
            Event::UserEvent(message) => message,
            Event::WindowEvent { window_id, event: WindowEvent::CloseRequested, .. } => {
                (window_id, Action::Close)
            }
            Event::WindowEvent { window_id, event: WindowEvent::Moved(_) | WindowEvent::Resized(_)
                | WindowEvent::ScaleFactorChanged { .. }, .. } if window_id == primary_id => {
                save_at = Some(Instant::now() + std::time::Duration::from_millis(250));
                return;
            }
            Event::LoopDestroyed => {
                if let Some(view) = views.iter().find(|v| v.window.id() == primary_id) {
                    save_window(&state_path, view, hidden_state);
                }
                let _ = volume.send(Recording::End);
                views.clear();
                return;
            }
            Event::MainEventsCleared => {
                *flow = ControlFlow::Wait;
                let now = Instant::now();
                let interval = std::time::Duration::from_millis(2500);
                let mut minimized = false;
                for view in &mut views {
                    let window = &view.window;
                    let webview = &view.webview;
                    if !window.is_visible() { continue; }
                    if window.is_minimized() {
                        // One deadline for every minimized WebView with throttled timers.
                        minimized = true;
                        if now >= *next_poll.get_or_insert(now + interval) {
                            let _ = webview.evaluate_script("window.dispatchEvent(new Event('deca-minimized-poll'))");
                        }
                        continue;
                    }
                    if window.id() == primary_id && tray_hidden {
                        tray_hidden = false;
                        hidden_state = None;
                        let hwnd = window.hwnd() as HWND;
                        // Fallback for restore paths without WM_SHOWWINDOW. Keep the existing
                        // page and its tint, and refresh the transparent WebView backing.
                        prepare_tray_surface(hwnd);
                        // The parent now owns a fresh redirection bitmap. Clear it
                        // before the child clips the client area again.
                        crate::tray::clear_backing(hwnd);
                        let _ = webview.set_background_color((0, 0, 0, 0));
                        let _ = webview.set_visible(true);
                        let _ = webview.focus();
                        let _ = webview.evaluate_script("window.dispatchEvent(new Event('deca-restored'))");
                    }
                    view.sync_size();
                }
                if minimized {
                    let deadline = *next_poll.get_or_insert(now + interval);
                    let next = if now >= deadline { now + interval } else { deadline };
                    next_poll = Some(next);
                    *flow = ControlFlow::WaitUntil(next);
                } else {
                    next_poll = None;
                }
                if let Some(deadline) = save_at {
                    if deadline <= now {
                        save_at = None;
                        if let Some(view) = views.iter().find(|v| v.window.id() == primary_id)
                            && view.window.is_visible() && !view.window.is_minimized()
                        {
                            save_window(&state_path, view, None);
                        }
                    } else {
                        *flow = ControlFlow::WaitUntil(next_poll.map_or(deadline, |poll| poll.min(deadline)));
                    }
                }
                return;
            }
            _ => return,
        };

        // Messages from a closed WebView (including async replies) must not
        // fall through to the main window. Only it can create group windows.
        let Some(index) = views.iter().position(|v| v.window.id() == window_id) else { return };
        let main = window_id == primary_id;
        if main && matches!(action, Action::Ready) {
            // Reloading the main page clears its in-memory set of detached groups.
            for id in views.iter().filter_map(|view| view.group.as_deref()) {
                views[0].group_event("opened", id);
            }
        }
        if let Action::DetachGroup(id) = action {
            if !main { return; }
            if let Some(view) = views.iter().find(|v| v.group.as_ref() == Some(&id)) {
                if view.window.is_minimized() {
                    view.window.set_minimized(false);
                }
                view.window.set_focus();
                let _ = view.webview.focus();
            } else {
                match workspace_window(target, &mut context, proxy.clone(), &origin, Some(id.clone())) {
                    Ok(view) => {
                        view.window.set_visible(true);
                        view.window.set_focus();
                        views.push(view);
                    }
                    Err(error) => {
                        eprintln!("Could not open group window: {error}");
                        views[0].group_event("failed", &id);
                        return;
                    }
                }
            }
            views[0].group_event("opened", &id);
            return;
        }
        if !main && matches!(action, Action::Close) {
            if recording == Some(window_id) {
                recording = None;
                pending_duck = None;
                let _ = volume.send(Recording::End);
            }
            let closed = views.swap_remove(index);
            if let Some(id) = &closed.group {
                views[0].group_event("closed", id);
            }
            return;
        }
        let view = &mut views[index];
        let window = &view.window;
        let webview = &view.webview;
        match action {
            Action::ReplyAttention => flash_reply(window.hwnd() as HWND),
            Action::Recording(request) => {
                if let Some(owner) = recording && owner != window_id {
                    if let Some(id) = request.id() {
                        let _ = webview.evaluate_script(&format!(
                            "window.dispatchEvent(new CustomEvent('deca-duck',{{detail:{{id:{id},ok:false}}}}))"
                        ));
                    }
                    return;
                }
                recording = matches!(request, Recording::Begin(_)).then_some(window_id);
                pending_duck = request.id().map(|id| {
                    duck_token = duck_token.wrapping_add(1);
                    (window_id, id, duck_token)
                });
                let request = match request {
                    Recording::Begin(Some(_)) => Recording::Begin(Some(duck_token)),
                    other => other,
                };
                let _ = volume.send(request);
            }
            Action::DuckReady(id, ok) => {
                if !ok { recording = None; }
                let _ = webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('deca-duck',{{detail:{{id:{id},ok:{ok}}}}}))"
                ));
            }
            Action::AgyCheck => {
                if view.checking_agy {
                    view.recheck_agy = true;
                } else {
                    view.checking_agy = true;
                    let sender = proxy.clone();
                    std::thread::spawn(move || {
                        let _ = sender.send_event((window_id, Action::AgyStatus(agy_status())));
                    });
                }
            }
            Action::AgyStatus(status) => {
                view.checking_agy = false;
                if std::mem::take(&mut view.recheck_agy) {
                    let _ = proxy.send_event((window_id, Action::AgyCheck));
                } else {
                    let _ = webview.evaluate_script(&format!(
                        "window.dispatchEvent(new CustomEvent('deca-agy-status',{{detail:{status}}}))"
                    ));
                }
            }
            Action::SignIn(agent, id) => {
                let key = format!("{agent}:{id}");
                let sender = proxy.clone();
                let child = daemon_profile.as_deref()
                    .and_then(|root| login_console(root, &agent, &id).ok())
                    .and_then(|mut cmd| cmd.spawn().ok());
                if let Some(mut child) = child {
                    std::thread::spawn(move || {
                        let failed = !child.wait().is_ok_and(|status| status.success());
                        let _ = sender.send_event((window_id, if agent == "antigravity" {
                            Action::AgyCheck
                        } else {
                            Action::AccountFinished(key, failed)
                        }));
                    });
                } else if agent == "antigravity" {
                    let _ = webview.evaluate_script("window.dispatchEvent(new Event('deca-login-unavailable'))");
                } else {
                    let _ = sender.send_event((window_id, Action::AccountFinished(key, true)));
                }
            }
            Action::AccountFinished(key, failed) => {
                let detail = serde_json::json!({ "key": key, "failed": failed });
                let _ = webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('deca-account-finished', {{detail:{detail}}}))"
                ));
            }
            Action::Ready => {
                view.last_state = None;
                if main && tray {
                    let _ = webview.evaluate_script("window.dispatchEvent(new Event('deca-tray'))");
                }
            }
            Action::Close => {
                if !tray || crate::tray::take_exit_request() {
                    *flow = ControlFlow::Exit;
                } else if window.is_visible() {
                    hidden_state = WindowState::capture(window);
                    save_window(&state_path, view, hidden_state);
                    // Restore and the tray use native ShowWindow. Tao's cached VISIBLE
                    // flag can still be false after native maximize or restore.
                    unsafe {
                        use windows_sys::Win32::UI::WindowsAndMessaging::{ShowWindow, SW_HIDE};
                        let hwnd = window.hwnd() as HWND;
                        ShowWindow(hwnd, SW_HIDE);
                        tray_hidden = !window.is_visible();
                        if tray_hidden {
                            // Keep acrylic attached. Suspend both Wry's child
                            // HWND and WebView2's compositor while in the tray.
                            let _ = webview.set_visible(false);
                            TRAY_BLUR.set(Some(view.blur_mode));
                        }
                    }
                }
            }
            Action::OpenHtml(key, path) => {
                let path = if path.is_empty() {
                    rfd::FileDialog::new().set_parent(window)
                        .add_filter("HTML", &["html", "htm"]).pick_file()
                } else {
                    Some(PathBuf::from(path))
                };
                let proxy = proxy.clone();
                std::thread::spawn(move || {
                    let ok = path.as_deref().is_some_and(|p| crate::server::html::stage(key.clone(), p).is_some());
                    let detail = serde_json::json!({"key": key, "path": path, "ok": ok});
                    let _ = proxy.send_event((window_id, Action::HtmlReady(detail.to_string())));
                });
            }
            Action::HtmlReady(detail) => {
                let _ = webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('deca-html',{{detail:{detail}}}));"
                ));
            }
            Action::PickFiles(id) => {
                let paths = rfd::FileDialog::new().set_parent(window).pick_files().unwrap_or_default();
                let detail = serde_json::json!({"id": id, "paths": paths});
                let _ = webview.evaluate_script(&format!(
                    "window.dispatchEvent(new CustomEvent('deca-files',{{detail:{detail}}}));"
                ));
            }
            Action::PickFolder(id, path) => {
                // Only a directory explicitly selected in the OS dialog crosses IPC.
                let mut dialog = rfd::FileDialog::new().set_parent(window);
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
            Action::Minimize => window.set_minimized(true),
            Action::DarkBackdrop(dark) => {
                set_window_attribute(window, DWMWA_USE_IMMERSIVE_DARK_MODE, i32::from(dark));
            }
            Action::Blur(blur) => {
                view.blur_mode = blur;
                if main && tray_hidden {
                    TRAY_BLUR.set(Some(blur));
                } else {
                    apply_accent_blur(window.hwnd() as HWND, blur);
                }
            }
            Action::Maximize if window.fullscreen().is_none() => {
                // Let Windows restore the monitor-specific normal rectangle.
                // Never rewrite visibility or other frame styles on this path.
                unsafe {
                    let hwnd = window.hwnd() as HWND;
                    let command = if IsZoomed(hwnd) != 0 { SC_RESTORE } else { SC_MAXIMIZE };
                    SendMessageW(hwnd, WM_SYSCOMMAND, command as usize, 0);
                }
            }
            Action::Fullscreen => {
                if window.fullscreen().is_none() {
                    view.before_fullscreen = WindowState::capture(window);
                } else {
                    view.before_fullscreen = None;
                }
                let next =
                    window.fullscreen().is_none().then(|| Fullscreen::Borderless(window.current_monitor()));
                window.set_fullscreen(next);
            }
            Action::Drag if window.fullscreen().is_none() => {
                let _ = window.drag_window();
            }
            Action::Resize(direction)
                if window.fullscreen().is_none() && !window.is_maximized() =>
            {
                let _ = window.drag_resize_window(direction);
            }
            _ => {}
        }
        if main && *flow == ControlFlow::Exit {
            crate::tray::remove(window.hwnd() as HWND);
            save_window(&state_path, view, hidden_state);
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
    #[test]
    fn detached_groups_accept_only_opaque_ids() {
        let id = "703D3ce5-1c50-4000-abcd_1";
        assert!(matches!(
            Action::parse(&format!("detach-group:{id}")),
            Some(Action::DetachGroup(value)) if value == id
        ));
        for id in ["", "a#b", "../x", "https://example.org", "a&b", "%23", "a\n", "a:b", "'"] {
            assert!(Action::parse(&format!("detach-group:{id}")).is_none());
        }
        assert!(Action::parse(&format!("detach-group:{}", "x".repeat(129))).is_none());
    }

    #[test]
    #[ignore = "requires a Windows desktop and WebView2"]
    fn detached_webview_shares_storage_and_closes_independently() {
        use tao::platform::{run_return::EventLoopExtRunReturn, windows::EventLoopBuilderExtWindows};
        let runtime = tokio::runtime::Runtime::new().unwrap();
        let listener = runtime.block_on(tokio::net::TcpListener::bind("127.0.0.1:0")).unwrap();
        let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let page = axum::Router::new().route("/", axum::routing::get(|| async {
            axum::response::Html(r#"<script>
                // Verify both directions of the group return handshake.
                const key = "groupA.drag"
                if (!location.hash) {
                    localStorage.setItem("deck", "groupA")
                    window.addEventListener("storage", event => {
                        if (event.key === key && event.newValue?.startsWith("deca-group:")) {
                            localStorage.setItem(key, "accepted:" + event.newValue)
                        }
                    })
                    window.ipc.postMessage("detach-group:groupA")
                } else if (location.hash === '#detached=' + localStorage.getItem("deck")) {
                    const token = "deca-group:" + crypto.randomUUID()
                    window.addEventListener("storage", event => {
                        if (event.key === key && event.newValue === "accepted:" + token) {
                            window.ipc.postMessage("close")
                        }
                    })
                    localStorage.setItem(key, token)
                }
            </script>"#)
        }));
        runtime.spawn(async move { axum::serve(listener, page).await.unwrap() });

        let mut events = EventLoopBuilder::<WindowAction>::with_user_event()
            .with_any_thread(true)
            .build();
        let profile = env::temp_dir().join(format!("deca-webview-test-{}", std::process::id()));
        let mut context = WebContext::new(Some(profile));
        let proxy = events.create_proxy();
        let main = workspace_window(&events, &mut context, proxy.clone(), &origin, None).unwrap();
        let mut child: Option<WorkspaceWindow> = None;
        let mut done = false;
        let limit = Instant::now() + std::time::Duration::from_secs(30);
        events.run_return(|event, target, flow| {
            *flow = if Instant::now() < limit {
                ControlFlow::WaitUntil(limit)
            } else {
                ControlFlow::Exit
            };
            if let Event::UserEvent((source, action)) = event {
                match action {
                    Action::DetachGroup(id) => {
                        assert_eq!(source, main.window.id());
                        child = Some(workspace_window(target, &mut context, proxy.clone(), &origin, Some(id)).unwrap());
                    }
                    Action::Close => {
                        assert_eq!(source, child.as_ref().unwrap().window.id());
                        drop(child.take());
                        main.webview.evaluate_script("window.ipc.postMessage('window-ready')").unwrap();
                    }
                    Action::Ready => {
                        assert_eq!(source, main.window.id());
                        done = true;
                        *flow = ControlFlow::Exit;
                    }
                    _ => {}
                }
            }
        });
        assert!(done);
    }

    #[test]
    fn voice_requests_only_accept_positive_safe_ids_and_legacy_commands() {
        assert!(matches!(
            Action::parse("voice-begin:42"),
            Some(Action::Recording(Recording::Begin(Some(42))))
        ));
        assert!(matches!(
            Action::parse("voice-begin"),
            Some(Action::Recording(Recording::Begin(None)))
        ));
        assert!(matches!(
            Action::parse("voice-end"),
            Some(Action::Recording(Recording::End))
        ));
        for id in [
            "", "0", "-1", "+1", "1.5", "7:8", "9007199254740992", "1);alert(1)",
        ] {
            assert!(Action::parse(&format!("voice-begin:{id}")).is_none());
        }
    }

    #[test]
    fn browser_links_keep_the_clickup_destination_and_reject_files() {
        let target = "https://app.clickup.com/t/abc?comment=123&thread=456#reply";
        assert_eq!(super::browser_url(target).unwrap().as_str(), target);
        for address in [
            r"C:\private", "file:///C:/private", "javascript:alert(1)",
            "https://name:pass@app.clickup.com", "shell:Downloads",
        ] {
            assert!(super::browser_url(address).is_none());
        }
    }

    use super::*;
    #[test]
    #[ignore = "requires a locally installed Antigravity CLI"]
    fn agy_desktop_status_contains_only_version_and_flags() {
        assert!(matches!(Action::parse("antigravity-status"), Some(Action::AgyCheck)));
        let status = agy_status();
        assert_eq!(status.as_object().unwrap().len(), 4);
        assert!(status["models"].is_boolean() || status["models"].is_null());
        if status["signed_in"] == false {
            assert!(status["models"].is_null());
        }
        let manual = login_console(std::path::Path::new("."), "antigravity", "manual").unwrap();
        assert_eq!(manual.get_args().collect::<Vec<_>>(), ["login", "--no-browser"]);
        assert_eq!(status["installed"], true);
        assert!(status["version"].as_str().is_some_and(|name| !name.is_empty()));
        assert!(status["signed_in"].is_boolean());
    }

    #[test]
    fn restore_repairs_only_maximized_duplicates_of_the_work_area() {
        let work = [-3840, 0, 0, 2076];
        let mut state = WindowState {
            normal: [-3839, 1, -1, 2075],
            maximized: true,
            fullscreen: false,
        };
        state.repair_normal(work);
        assert_eq!(state.normal, [-3456, 207, -384, 1869]);
        state.normal = [-3600, 100, -500, 1980];
        state.repair_normal(work);
        assert_eq!(state.normal, [-3600, 100, -500, 1980]);
        state.maximized = false;
        state.normal = work;
        state.repair_normal(work);
        assert_eq!(state.normal, work);
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn restore_glass_across_real_displays() {
        use tao::platform::windows::EventLoopBuilderExtWindows;
        use windows_sys::Win32::{
            Foundation::RECT,
            Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromWindow},
            UI::WindowsAndMessaging::GetWindowRect,
        };
        let events = EventLoopBuilder::<WindowAction>::with_user_event().with_any_thread(true).build();
        let window = WindowBuilder::new().with_visible(false).with_decorations(false)
            .with_undecorated_shadow(false).with_transparent(true).build(&events).unwrap();
        let hwnd = window.hwnd() as HWND;
        crate::tray::install_detached_frame(hwnd);
        desktop_glass(&window);
        for monitor in window.available_monitors() {
            let origin = monitor.position();
            let state = WindowState {
                normal: [origin.x + 70, origin.y + 70, origin.x + 840, origin.y + 650],
                maximized: true, fullscreen: false,
            };
            assert!(state.restore(&window));
            crate::tray::fit_maximized(hwnd);
            let mut bounds = RECT::default();
            let mut info = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32, ..Default::default()
            };
            unsafe {
                GetWindowRect(hwnd, &mut bounds);
                GetMonitorInfoW(MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST), &mut info);
            }
            let work = info.rcWork;
            assert_eq!([info.rcMonitor.left, info.rcMonitor.top], [origin.x, origin.y]);
            assert_eq!([bounds.left, bounds.top, bounds.right, bounds.bottom],
                [work.left, work.top, work.right, work.bottom]);
            let mut visible = RECT::default();
            unsafe {
                use windows_sys::Win32::Graphics::Dwm::*;
                DwmFlush();
                assert_eq!(DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                    std::ptr::from_mut(&mut visible).cast(), size_of::<RECT>() as u32), 0);
            }
            assert_eq!([visible.left, visible.top, visible.right, visible.bottom],
                [work.left, work.top, work.right, work.bottom]);
            assert_eq!(WindowState::capture(&window).unwrap().normal, state.normal);
            unsafe {
                use windows_sys::Win32::UI::WindowsAndMessaging::*;
                for cycle in 0..3 {
                    if cycle > 0 {
                        SendMessageW(hwnd, WM_SYSCOMMAND, SC_MAXIMIZE as usize, 0);
                        crate::tray::fit_maximized(hwnd);
                    }
                    assert_ne!(IsZoomed(hwnd), 0);
                    SendMessageW(hwnd, WM_SYSCOMMAND, SC_RESTORE as usize, 0);
                    assert_eq!(IsZoomed(hwnd), 0);
                    SendMessageW(hwnd, WM_NCACTIVATE, 0, 0);
                    SendMessageW(hwnd, WM_NCACTIVATE, 1, 0);
                    let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
                    assert_eq!(style & WS_CAPTION, 0);
                    assert_ne!(style & WS_THICKFRAME, 0);
                    GetWindowRect(hwnd, &mut bounds);
                    assert_eq!([bounds.left, bounds.top, bounds.right, bounds.bottom], state.normal);
                }
            }
        }
    }

    #[test]
    fn saved_screen_survives_primary_change_and_legacy_files() {
        let old = r#"{"normal":[100,40,1500,900],"maximized":true,"fullscreen":false}"#;
        let mut saved: SavedWindow = serde_json::from_str(old).unwrap();
        assert!(saved.display.is_none());
        saved.state.reanchor([0, 0], [-3840, -509], [3840, 2160]);
        assert_eq!(saved.state.normal, [-3740, -469, -2340, 391]);
        saved.state.reanchor([0, 0], [0, 0], [1920, 1080]);
        assert_eq!(saved.state.normal, [192, 108, 1728, 972]);
    }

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
        assert!(Action::parse("sign-in:antigravity:default").is_some());
        assert!(Action::parse("sign-in:antigravity:manual").is_some());
        assert!(Action::parse("sign-in:antigravity:abc123ef").is_none());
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
        assert!(matches!(Action::parse("pick-files:52"), Some(Action::PickFiles(52))));
        assert!(Action::parse("pick-files:52:path").is_none());
    }
}
