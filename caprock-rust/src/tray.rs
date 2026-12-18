//! Windows notification area and borderless maximize bounds.
use windows_sys::Win32::{
    Foundation::{HWND, POINT, RECT},
    Graphics::Gdi::{
        BLACKNESS, GetDC, GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect,
        MonitorFromWindow, PatBlt, RDW_ALLCHILDREN, RDW_INVALIDATE, RedrawWindow, ReleaseDC,
    },
    System::LibraryLoader::GetModuleHandleW,
    UI::{Shell::*, WindowsAndMessaging::*},
};

// The tray menu explicitly requests exit. Ordinary window
// close requests (including Alt+F4) keep the single running instance.
static EXIT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
pub fn take_exit_request() -> bool {
    EXIT.swap(false, std::sync::atomic::Ordering::Relaxed)
}

const SAVED_RESIZE: windows_sys::core::PCWSTR = windows_sys::w!("DECA.RestoreResize");
const FIT_GLASS: u32 = WM_APP + 0x3e2;
const CALLBACK: u32 = WM_APP + 0x3e1;
const ID: usize = 0xdec;

// Shared resource icon remains owned by the process.
fn notify(window: HWND, operation: NOTIFY_ICON_MESSAGE) -> bool {
    unsafe {
        let mut data = NOTIFYICONDATAW {
            cbSize: size_of::<NOTIFYICONDATAW>() as u32,
            hWnd: window,
            uID: ID as u32,
            uFlags: NIF_MESSAGE | NIF_ICON | NIF_TIP,
            uCallbackMessage: CALLBACK,
            hIcon: LoadIconW(GetModuleHandleW(std::ptr::null()), 1 as _),
            ..Default::default()
        };
        data.szTip[..4].copy_from_slice(&[68, 69, 67, 65]);
        !data.hIcon.is_null() && Shell_NotifyIconW(operation, &data) != 0
    }
}

fn install_frame(window: HWND, restart: usize) -> bool {
    unsafe {
        if SetWindowSubclass(window, Some(handle), ID, restart) == 0 {
            return false;
        }
        let style = GetWindowLongW(window, GWL_STYLE) as u32;
        if style & WS_CAPTION != 0 {
            SetWindowLongW(window, GWL_STYLE, (style & !WS_CAPTION) as i32);
            SetWindowPos(
                window,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        true
    }
}

pub fn install_detached_frame(window: HWND) {
    // Detached windows share the borderless frame but have no tray menu.
    install_frame(window, 0);
}

pub fn install(window: HWND) -> bool {
    unsafe {
        let restart = RegisterWindowMessageW(windows_sys::w!("TaskbarCreated"));
        install_frame(window, restart as usize) && notify(window, NIM_ADD)
    }
}

pub fn remove(window: HWND) {
    notify(window, NIM_DELETE);
    unsafe {
        RemoveWindowSubclass(window, Some(handle), ID);
    }
}

pub(crate) fn clear_backing(window: HWND) {
    // Zero BGRA means transparent on a DWM glass surface. Neither Tao
    // nor Wry supplies a class brush to initialize the redirected pixels.
    unsafe {
        let mut rect = RECT::default();
        if GetClientRect(window, &mut rect) == 0 {
            return;
        }
        let dc = GetDC(window);
        if !dc.is_null() {
            PatBlt(dc, 0, 0, rect.right, rect.bottom, BLACKNESS);
            ReleaseDC(window, dc);
        }
    }
}

fn show(window: HWND) {
    unsafe {
        ShowWindow(
            window,
            if IsIconic(window) != 0 {
                SW_RESTORE
            } else {
                SW_SHOW
            },
        );
        SetForegroundWindow(window);
    }
}

fn menu(window: HWND) {
    unsafe {
        let mut point = POINT::default();
        if GetCursorPos(&mut point) == 0 {
            return;
        }
        let menu = CreatePopupMenu();
        if menu.is_null() {
            return;
        }
        let open: Vec<u16> = "\u{41e}\u{442}\u{43a}\u{440}\u{44b}\u{442}\u{44c} DECA\0"
            .encode_utf16()
            .collect();
        let quit: Vec<u16> = "\u{417}\u{430}\u{43a}\u{440}\u{44b}\u{442}\u{44c}\0"
            .encode_utf16()
            .collect();
        AppendMenuW(menu, MF_STRING, 1, open.as_ptr());
        AppendMenuW(menu, MF_SEPARATOR, 0, std::ptr::null());
        AppendMenuW(menu, MF_STRING, 2, quit.as_ptr());
        SetForegroundWindow(window);
        let selected = TrackPopupMenu(
            menu,
            TPM_RETURNCMD | TPM_RIGHTBUTTON,
            point.x,
            point.y,
            0,
            window,
            std::ptr::null(),
        );
        DestroyMenu(menu);
        PostMessageW(window, WM_NULL, 0, 0);
        match selected {
            1 => show(window),
            2 if PostMessageW(window, WM_CLOSE, 0, 0) != 0 => {
                EXIT.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            _ => {}
        }
    }
}

fn changes_extent(flags: u32, width: i32, height: i32, old: RECT) -> bool {
    flags & SWP_NOSIZE == 0
        && width > 0
        && height > 0
        && (width != old.right - old.left || height != old.bottom - old.top)
}

// DWM samples the outer HWND, including the invisible resize frame. When
// that frame crosses a display edge, acrylic can expose a sharp copy of
// the desktop. Match the outer bounds to the work area before composition.
fn constrain_glass(pos: &mut WINDOWPOS, work: RECT) {
    let overflow = [
        work.left - pos.x,
        work.top - pos.y,
        pos.x + pos.cx - work.right,
        pos.y + pos.cy - work.bottom,
    ];
    if overflow.iter().all(|n| (0..=64).contains(n)) && overflow != [0; 4] {
        pos.x = work.left;
        pos.y = work.top;
        pos.cx = work.right - work.left;
        pos.cy = work.bottom - work.top;
        pos.flags |= SWP_NOCOPYBITS;
    }
}

// Native maximize may bypass WM_WINDOWPOSCHANGING or restore the resize
// margins after it. Reconcile once Windows has committed the new bounds.
pub fn fit_maximized(window: HWND) {
    unsafe {
        let mut bounds = RECT::default();
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if IsZoomed(window) == 0
            || IsIconic(window) != 0
            || GetWindowRect(window, &mut bounds) == 0
            || GetMonitorInfoW(
                MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST),
                &mut info,
            ) == 0
        {
            return;
        }
        let screen = info.rcMonitor;
        if bounds.left == screen.left
            && bounds.top == screen.top
            && bounds.right == screen.right
            && bounds.bottom == screen.bottom
        {
            return;
        }
        let mut pos = WINDOWPOS {
            x: bounds.left,
            y: bounds.top,
            cx: bounds.right - bounds.left,
            cy: bounds.bottom - bounds.top,
            ..Default::default()
        };
        constrain_glass(&mut pos, info.rcWork);
        if pos.flags & SWP_NOCOPYBITS != 0 {
            // Save only the sizing border. The caption belongs to the WebView.
            let style = GetWindowLongW(window, GWL_STYLE) as u32;
            if style & WS_THICKFRAME != 0 && SetPropW(window, SAVED_RESIZE, window) != 0 {
                SetWindowLongW(window, GWL_STYLE, (style & !WS_THICKFRAME) as i32);
            }
            SetWindowPos(
                window,
                std::ptr::null_mut(),
                pos.x,
                pos.y,
                pos.cx,
                pos.cy,
                SWP_NOZORDER
                    | SWP_NOACTIVATE
                    | SWP_NOSENDCHANGING
                    | SWP_NOCOPYBITS
                    | SWP_FRAMECHANGED,
            );
        }
    }
}

unsafe extern "system" fn handle(
    window: HWND,
    msg: u32,
    wp: usize,
    lp: isize,
    _: usize,
    restart: usize,
) -> isize {
    // All callbacks execute on the owning Tao thread. Windows supplies MINMAXINFO
    // only for WM_GETMINMAXINFO. Both WM_NCCALCSIZE forms start with a RECT.
    unsafe {
        // Tao can reapply its original style on visibility and DPI changes.
        // Never paint a second title bar behind the transparent WebView.
        if msg == WM_STYLECHANGING && wp as i32 == GWL_STYLE && lp != 0 {
            let style = &mut *(lp as *mut STYLESTRUCT);
            style.styleNew &= !WS_CAPTION;
        }
        if msg == WM_NCPAINT {
            return 0;
        }
        if msg == WM_NCACTIVATE {
            return DefSubclassProc(window, msg, wp, -1);
        }
        // A preserved rectangle can show through the transparent WebView
        // when growing onto a higher-DPI display as well as when shrinking.
        if msg == WM_WINDOWPOSCHANGING && lp != 0 {
            let pos = &mut *(lp as *mut WINDOWPOS);
            let mut old = RECT::default();
            if pos.flags & SWP_NOSIZE == 0
                && GetWindowRect(window, &mut old) != 0
                && changes_extent(pos.flags, pos.cx, pos.cy, old)
            {
                pos.flags |= SWP_NOCOPYBITS;
            }
        }
        if msg == FIT_GLASS {
            fit_maximized(window);
            return 0;
        }
        if msg == WM_SHOWWINDOW && wp != 0 {
            crate::desktop::prepare_tray_surface(window);
        }
        if msg == CALLBACK && wp == ID {
            match lp as u32 {
                WM_LBUTTONUP => show(window),
                WM_RBUTTONUP => menu(window),
                _ => {}
            }
            return 0;
        }
        if restart != 0 && msg as usize == restart {
            notify(window, NIM_ADD);
        }
        // Clear exposed pixels before Wry expands the child over them.
        // Leave ordinary interactive resizing on the coalesced paint path.
        if msg == WM_SIZE
            && wp == SIZE_RESTORED as usize
            && IsZoomed(window) == 0
            && !RemovePropW(window, SAVED_RESIZE).is_null()
        {
            let style = GetWindowLongW(window, GWL_STYLE) as u32;
            SetWindowLongW(
                window,
                GWL_STYLE,
                ((style & !WS_CAPTION) | WS_THICKFRAME) as i32,
            );
            SetWindowPos(
                window,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
            clear_backing(window);
        }
        let dpi_change = msg == WM_DPICHANGED;
        let maximize = msg == WM_SIZE && wp == SIZE_MAXIMIZED as usize;
        if dpi_change || maximize {
            clear_backing(window);
        }
        let result = DefSubclassProc(window, msg, wp, lp);
        if msg == WM_WINDOWPOSCHANGING && lp != 0 && IsZoomed(window) != 0 {
            let pos = &mut *(lp as *mut WINDOWPOS);
            if pos.flags & (SWP_NOMOVE | SWP_NOSIZE) == 0 && pos.cx > 0 && pos.cy > 0 {
                let proposed = RECT {
                    left: pos.x,
                    top: pos.y,
                    right: pos.x + pos.cx,
                    bottom: pos.y + pos.cy,
                };
                let mut info = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                let monitor = MonitorFromRect(&proposed, MONITOR_DEFAULTTONEAREST);
                if GetMonitorInfoW(monitor, &mut info) != 0 {
                    let screen = info.rcMonitor;
                    // A borderless fullscreen request intentionally covers the taskbar.
                    if proposed.left != screen.left
                        || proposed.top != screen.top
                        || proposed.right != screen.right
                        || proposed.bottom != screen.bottom
                    {
                        constrain_glass(pos, info.rcWork);
                    }
                }
            }
        }
        if dpi_change || maximize {
            PostMessageW(window, FIT_GLASS, 0, 0);
        }
        // Wry has now sized both the controller and its child HWND.
        if dpi_change || maximize || (msg == WM_SIZE && wp == SIZE_RESTORED as usize) {
            RedrawWindow(
                window,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_INVALIDATE | RDW_ALLCHILDREN,
            );
        }
        if matches!(msg, WM_GETMINMAXINFO | WM_NCCALCSIZE) && lp != 0 {
            let mut monitor = MONITORINFO {
                cbSize: size_of::<MONITORINFO>() as u32,
                ..Default::default()
            };
            let display = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
            if GetMonitorInfoW(display, &mut monitor) != 0 {
                let r = monitor.rcWork;
                if msg == WM_NCCALCSIZE {
                    // Tao reserves a pixel for global auto-hide bars, even on
                    // monitors where a taskbar already occupies another edge.
                    // Keep the taskbar edge accessible and fill the other edges.
                    if IsZoomed(window) != 0 {
                        let client = &mut *(lp as *mut RECT);
                        align_client(client, r, monitor.rcMonitor);
                    }
                    return result;
                }
                let info = &mut *(lp as *mut MINMAXINFO);
                info.ptMaxPosition = POINT {
                    x: r.left - monitor.rcMonitor.left,
                    y: r.top - monitor.rcMonitor.top,
                };
                // Windows expands dimensions at the primary screen threshold
                // to fit a larger destination. Do not count that delta twice.
                info.ptMaxSize = POINT {
                    x: (r.right - r.left).min(GetSystemMetrics(SM_CXSCREEN)),
                    y: (r.bottom - r.top).min(GetSystemMetrics(SM_CYSCREEN)),
                };
            }
        }
        result
    }
}

fn align_client(client: &mut RECT, work: RECT, screen: RECT) {
    // Only fix a single pixel inset on a maximized work area. Never resize
    // fullscreen, floating or snapped windows from their requested bounds.
    if work.left == screen.left
        && work.right == screen.right
        && (work.top != screen.top || work.bottom != screen.bottom)
        && (client.top - work.top).abs() <= 1
        && (client.bottom - work.bottom).abs() <= 1
        && (0..=1).contains(&(client.left - work.left))
        && (0..=1).contains(&(work.right - client.right))
    {
        client.left = work.left;
        client.right = work.right;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires an interactive Windows desktop"]
    fn maximize_stays_on_each_display() {
        use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR};
        unsafe extern "system" fn collect(
            display: HMONITOR,
            _: HDC,
            _: *mut RECT,
            data: isize,
        ) -> i32 {
            unsafe { (*(data as *mut Vec<HMONITOR>)).push(display) };
            1
        }
        unsafe {
            #[link(name = "user32")]
            unsafe extern "system" {
                fn SetThreadDpiAwarenessContext(context: isize) -> isize;
            }
            let _ = SetThreadDpiAwarenessContext(-4);
            let mut displays: Vec<HMONITOR> = Vec::new();
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                Some(collect),
                std::ptr::addr_of_mut!(displays) as isize,
            );
            assert!(!displays.is_empty());
            for display in displays {
                let mut info = MONITORINFO {
                    cbSize: size_of::<MONITORINFO>() as u32,
                    ..Default::default()
                };
                assert_ne!(GetMonitorInfoW(display, &mut info), 0);
                let r = info.rcWork;
                let window = CreateWindowExW(
                    WS_EX_NOACTIVATE | WS_EX_LAYERED,
                    windows_sys::w!("STATIC"),
                    std::ptr::null(),
                    WS_POPUP | WS_THICKFRAME | WS_MAXIMIZEBOX,
                    r.left + 20,
                    r.top + 20,
                    320,
                    240,
                    std::ptr::null_mut(),
                    std::ptr::null_mut(),
                    GetModuleHandleW(std::ptr::null()),
                    std::ptr::null(),
                );
                assert!(!window.is_null());
                assert_ne!(SetWindowSubclass(window, Some(handle), ID, 0), 0);
                SetLayeredWindowAttributes(window, 0, 0, LWA_ALPHA);
                ShowWindow(window, SW_SHOWNOACTIVATE);
                SendMessageW(window, WM_SYSCOMMAND, SC_MAXIMIZE as usize, 0);
                let mut bounds = RECT::default();
                let ok = GetWindowRect(window, &mut bounds);
                let mut expanded = RECT::default();
                SetWindowPos(
                    window,
                    std::ptr::null_mut(),
                    r.left - 12,
                    r.top - 12,
                    r.right - r.left + 24,
                    r.bottom - r.top + 24,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                GetWindowRect(window, &mut expanded);
                SetWindowPos(
                    window,
                    std::ptr::null_mut(),
                    r.left - 8,
                    r.top - 8,
                    r.right - r.left + 16,
                    r.bottom - r.top + 16,
                    SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOSENDCHANGING,
                );
                fit_maximized(window);
                let mut restored = RECT::default();
                GetWindowRect(window, &mut restored);
                DestroyWindow(window);
                assert_eq!(
                    [restored.left, restored.top, restored.right, restored.bottom],
                    [r.left, r.top, r.right, r.bottom]
                );
                assert_eq!(
                    [expanded.left, expanded.top, expanded.right, expanded.bottom],
                    [r.left, r.top, r.right, r.bottom]
                );
                assert_ne!(ok, 0);
                assert_eq!(
                    [bounds.left, bounds.top, bounds.right, bounds.bottom],
                    [r.left, r.top, r.right, r.bottom]
                );
            }
        }
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop for redirected pixel readback"]
    fn tray_surface_clears_white_pixels_before_webview_returns() {
        use windows_sys::Win32::Graphics::Gdi::{GetPixel, WHITENESS};
        // A private test window, independent of the live desktop and tray.
        unsafe {
            let window = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
                windows_sys::w!("STATIC"),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                32,
                32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                GetModuleHandleW(std::ptr::null()),
                std::ptr::null(),
            );
            assert!(!window.is_null());
            ShowWindow(window, SW_SHOWNOACTIVATE);
            ShowWindow(window, SW_HIDE);
            assert_eq!(IsWindowVisible(window), 0);
            handle(window, CALLBACK, ID, WM_LBUTTONUP as isize, 0, 0);
            assert_ne!(IsWindowVisible(window), 0);
            let dc = GetDC(window);
            PatBlt(dc, 0, 0, 32, 32, WHITENESS);
            let before = GetPixel(dc, 16, 16);
            clear_backing(window);
            let after = GetPixel(dc, 16, 16);
            assert_ne!(SetWindowSubclass(window, Some(handle), ID, 0), 0);
            PatBlt(dc, 0, 0, 32, 32, WHITENESS);
            SendMessageW(window, WM_SIZE, SIZE_MAXIMIZED as usize, 32 | (32 << 16));
            let maximized = GetPixel(dc, 16, 16);
            RemoveWindowSubclass(window, Some(handle), ID);
            ReleaseDC(window, dc);
            DestroyWindow(window);
            assert_eq!(before, 0xffffff);
            assert_eq!(after, 0);
            assert_eq!(maximized, 0);
        }
    }

    #[test]
    fn discard_pixels_on_growth_and_shrink_but_not_moves() {
        let old = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        assert!(changes_extent(0, 900, 600, old));
        assert!(changes_extent(0, 1920, 900, old));
        assert!(!changes_extent(SWP_NOSIZE, 900, 600, old));
        assert!(!changes_extent(0, 1920, 1080, old));
        assert!(changes_extent(0, 2560, 1440, old));
        assert!(changes_extent(0, 3840, 2160, old));
        assert!(changes_extent(0, 1920, 1200, old));
        assert!(!changes_extent(SWP_NOSIZE, 3840, 2160, old));
        assert!(!changes_extent(0, 0, 0, old));
    }

    #[test]
    fn maximize_removes_only_the_spurious_side_gap() {
        let screen = RECT {
            left: -1920,
            top: 0,
            right: 0,
            bottom: 1080,
        };
        let work = RECT {
            bottom: 1040,
            ..screen
        };
        let mut client = RECT {
            left: -1919,
            bottom: 1039,
            ..work
        };
        align_client(&mut client, work, screen);
        assert_eq!((client.left, client.right, client.bottom), (-1920, 0, 1039));
        let mut normal = RECT {
            left: -1600,
            ..work
        };
        align_client(&mut normal, work, screen);
        assert_eq!(normal.left, -1600);
        let mut auto = RECT {
            left: -1919,
            ..screen
        };
        align_client(&mut auto, screen, screen);
        assert_eq!(auto.left, -1919);
    }
}
