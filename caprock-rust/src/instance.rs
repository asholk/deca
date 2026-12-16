//! Bring the existing desktop forward without opening its WebView profile twice.
use std::{os::windows::ffi::OsStrExt, time::Duration};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::WindowsAndMessaging::{
        EnumWindows, FlashWindow, GetLastActivePopup, GetPropW, GetWindowThreadProcessId, IsIconic,
        IsWindowVisible, SW_RESTORE, SW_SHOW, SetForegroundWindow, SetPropW, ShowWindowAsync,
    },
};

const MARK: *const u16 = windows_sys::w!("DECA.Desktop.WorkspacePort.v1");

pub fn register(window: HWND, port: u16) -> std::io::Result<()> {
    // The value is an integer property, never dereferenced. The HWND owns its lifetime.
    if unsafe { SetPropW(window, MARK, usize::from(port) as _) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

fn same_client(window: HWND) -> bool {
    let mut pid = 0;
    // Query only the image path. No access to the other process's memory is needed.
    unsafe {
        GetWindowThreadProcessId(window, &mut pid);
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return false;
        }
        let mut path = vec![0u16; 32768];
        let mut size = path.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, path.as_mut_ptr(), &mut size);
        CloseHandle(process);
        ok != 0
            && std::env::current_exe().is_ok_and(|exe| {
                exe.as_os_str()
                    .encode_wide()
                    .eq(path[..size as usize].iter().copied())
            })
    }
}

pub fn activate(port: u16) -> bool {
    struct Search {
        port: u16,
        found: HWND,
    }
    unsafe extern "system" fn visit(window: HWND, data: isize) -> i32 {
        // EnumWindows calls synchronously while the stack search is alive.
        let search = unsafe { &mut *(data as *mut Search) };
        if unsafe { GetPropW(window, MARK) } as usize == usize::from(search.port)
            && same_client(window)
        {
            search.found = window;
            return 0;
        }
        1
    }
    if port == 0 {
        return false;
    }
    let mut search = Search {
        port,
        found: std::ptr::null_mut(),
    };
    // Restore only minimized windows, preserving maximized and full-screen layouts.
    unsafe {
        EnumWindows(Some(visit), (&mut search as *mut Search) as isize);
        let window = search.found;
        if window.is_null() {
            return false;
        }
        if IsIconic(window) != 0 || IsWindowVisible(window) == 0 {
            ShowWindowAsync(
                window,
                if IsIconic(window) != 0 {
                    SW_RESTORE
                } else {
                    SW_SHOW
                },
            );
            for _ in 0..30 {
                if IsIconic(window) == 0 && IsWindowVisible(window) != 0 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        let popup = GetLastActivePopup(window);
        let target = if IsWindowVisible(popup) != 0 {
            popup
        } else {
            window
        };
        if SetForegroundWindow(target) == 0 {
            FlashWindow(window, 1);
        }
    }
    true
}
