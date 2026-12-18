//! A pipe owned by the desktop closes even on abrupt exit. The helper
//! then releases the volume guard without needing another WebView message.
use std::{
    io::{Read, Write},
    os::windows::process::CommandExt,
    process::{Child, Command, Stdio},
    sync::mpsc,
};
use windows::Win32::{
    Foundation::{E_FAIL, ERROR_NOT_FOUND},
    Media::Audio::{
        DEVICE_STATE_ACTIVE, Endpoints::IAudioEndpointVolume, IMMDeviceEnumerator,
        MMDeviceEnumerator, eCommunications, eConsole, eMultimedia, eRender,
    },
    System::Com::*,
};

pub enum Recording {
    Begin(Option<u64>),
    End,
}

impl Recording {
    pub fn id(&self) -> Option<u64> {
        match self {
            Self::Begin(id) => *id,
            Self::End => None,
        }
    }
}

// One worker owns both pipes. Even a rapid begin/end/begin is ordered, and
// neither process startup nor a slow endpoint blocks the desktop event loop.
pub fn controller(notify: impl Fn(u64, bool) + Send + 'static) -> mpsc::Sender<Recording> {
    let (tx, rx) = mpsc::channel::<Recording>();
    std::thread::spawn(move || {
        let mut helper = None;
        for request in rx {
            let on = matches!(request, Recording::Begin(_));
            let response = exchange(&mut helper, on);
            if response.is_err() {
                helper = None; // Close stdin so even a failed exchange releases the guard.
            }
            if let Some(id) = request.id() {
                notify(id, response.unwrap_or(false));
            }
        }
    });
    tx
}

fn exchange(helper: &mut Option<Child>, on: bool) -> std::io::Result<bool> {
    if let Some(child) = helper
        && child.try_wait()?.is_some()
    {
        *helper = None;
    }
    if helper.is_none() && on {
        *helper = Some(
            Command::new(std::env::current_exe()?)
                .arg("--voice-volume")
                .creation_flags(0x08000000)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()?,
        );
    }
    if let Some(child) = helper {
        child.stdin.as_mut().unwrap().write_all(&[u8::from(on)])?;
        if on {
            let mut reply = [0];
            child.stdout.as_mut().unwrap().read_exact(&mut reply)?;
            return Ok(reply == [1]);
        }
    }
    Ok(false)
}

const LIMIT: f32 = 0.05;
// Some drivers round the requested scalar to a discrete hardware step.
const MAX_APPLIED: f32 = LIMIT + 0.005;

struct Guard(Vec<(IAudioEndpointVolume, f32, f32)>);
impl Guard {
    fn begin(active: Option<Self>) -> windows::core::Result<Self> {
        // SAFETY: all interfaces stay in this helper's initialized COM apartment.
        unsafe {
            let devices: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            let guard = match active {
                Some(guard) => guard,
                None => Self::apply(&devices)?,
            };
            // A virtual device without volume control must not block recording.
            // Verify the system defaults separately after all writes complete.
            for role in [eMultimedia, eConsole, eCommunications] {
                let endpoint = match devices.GetDefaultAudioEndpoint(eRender, role) {
                    Ok(endpoint) => endpoint,
                    Err(err)
                        if role != eMultimedia && err.code() == ERROR_NOT_FOUND.to_hresult() =>
                    {
                        continue;
                    }
                    Err(err) => return Err(err),
                };
                let volume = endpoint.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)?;
                if !(0.0..=MAX_APPLIED).contains(&volume.GetMasterVolumeLevelScalar()?) {
                    return Err(E_FAIL.into());
                }
            }
            Ok(guard)
        }
    }

    fn apply(devices: &IMMDeviceEnumerator) -> windows::core::Result<Self> {
        let mut guard = Self(Vec::new());
        // Only scalar volume is changed. Mute and quieter devices are left alone.
        unsafe {
            let outputs = devices.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for index in 0..outputs.GetCount()? {
                let Ok(endpoint) = outputs.Item(index) else {
                    continue;
                };
                let Ok(volume) = endpoint.Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None) else {
                    continue;
                };
                let Ok(before) = volume.GetMasterVolumeLevelScalar() else {
                    continue;
                };
                if before > LIMIT
                    && volume
                        .SetMasterVolumeLevelScalar(LIMIT, std::ptr::null())
                        .is_ok()
                {
                    let applied = volume.GetMasterVolumeLevelScalar().unwrap_or(LIMIT);
                    guard.0.push((volume, before, applied));
                }
            }
        }
        Ok(guard)
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        for (volume, before, applied) in &self.0 {
            // Preserve a manual adjustment made during dictation.
            unsafe {
                if volume
                    .GetMasterVolumeLevelScalar()
                    .is_ok_and(|v| (v - applied).abs() > 0.0001)
                {
                    continue;
                }
                let _ = volume.SetMasterVolumeLevelScalar(*before, std::ptr::null());
            }
        }
    }
}
pub fn listen() {
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
    }
    serve(
        std::io::stdin().lock(),
        std::io::stdout().lock(),
        |active| Guard::begin(active).ok(),
    );
    unsafe { CoUninitialize() }
}

fn serve<G>(
    mut input: impl Read,
    mut output: impl Write,
    mut begin: impl FnMut(Option<G>) -> Option<G>,
) {
    let mut active = None;
    let mut byte = [0];
    while input.read_exact(&mut byte).is_ok() {
        match byte[0] {
            1 => {
                active = begin(active);
                if output
                    .write_all(&[u8::from(active.is_some())])
                    .and_then(|_| output.flush())
                    .is_err()
                {
                    break;
                }
            }
            0 => active = None,
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct MockGuard<'a>(&'a Cell<bool>);
    impl Drop for MockGuard<'_> {
        fn drop(&mut self) {
            assert!(self.0.replace(false));
        }
    }

    struct Replies<'a> {
        held: &'a Cell<bool>,
        bytes: Vec<u8>,
    }
    impl Write for Replies<'_> {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            assert_eq!(bytes, [u8::from(self.held.get())]);
            self.bytes.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn begin_replies_follow_the_guard_and_end_or_eof_releases_it() {
        let held = Cell::new(false);
        let mut replies = Replies {
            held: &held,
            bytes: Vec::new(),
        };
        let mut attempts = 0;
        serve(&[1, 1, 0, 1, 0, 1][..], &mut replies, |active| {
            attempts += 1;
            assert_eq!(held.get(), active.is_some());
            assert_eq!(held.get(), attempts == 2);
            if attempts == 3 {
                return None;
            }
            held.set(true);
            active.or_else(|| Some(MockGuard(&held)))
        });
        assert_eq!(replies.bytes, [1, 1, 0, 1]);
        assert!(!held.get());
    }

    #[test]
    fn broken_reply_pipe_releases_guard() {
        let held = Cell::new(false);
        serve(&[1, 1][..], &mut [][..], |_| {
            assert!(!held.replace(true));
            Some(MockGuard(&held))
        });
        assert!(!held.get());
    }
}
