// SPDX-License-Identifier: GPL-3.0-or-later
#![deny(unsafe_code)]

#[cfg(feature = "addon")]
use napi_derive::napi;
mod conpty;
mod fixture_capture;
mod platform;

use std::io::{self, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

const MAX_PIECE: u32 = 65_536;
const MAX_GRACE: u32 = 3_000;

#[cfg_attr(feature = "addon", napi(object))]
pub struct TerminalEnvironment {
    pub home: String,
    pub lang: Option<String>,
    pub lc_all: Option<String>,
    pub xdg_config_home: Option<String>,
    pub user_profile: Option<String>,
    pub app_data: Option<String>,
    pub local_app_data: Option<String>,
    pub system_root: Option<String>,
    // Suite-only observation of the PTY. Never exported to the child environment.
    pub fixture_pty_hex: Option<String>,
}

fn environment(source: &TerminalEnvironment, windows: bool) -> Vec<(String, String)> {
    let mut env = vec![
        ("TERM".into(), "xterm-256color".into()),
        ("COLORTERM".into(), "truecolor".into()),
        ("HOME".into(), source.home.clone()),
    ];
    let common = [
        ("LANG", &source.lang),
        ("LC_ALL", &source.lc_all),
        ("XDG_CONFIG_HOME", &source.xdg_config_home),
    ];
    let windows_only = [
        ("USERPROFILE", &source.user_profile),
        ("APPDATA", &source.app_data),
        ("LOCALAPPDATA", &source.local_app_data),
        ("SystemRoot", &source.system_root),
    ];
    let platform = if windows {
        windows_only.as_slice()
    } else {
        &[]
    };
    env.extend(
        common
            .iter()
            .chain(platform)
            .filter_map(|(key, value)| value.as_ref().map(|value| ((*key).into(), value.clone()))),
    );
    env
}

#[cfg_attr(feature = "addon", napi(object))]
pub struct TerminalExit {
    pub code: u32,
    pub signal: Option<String>,
}

#[derive(Default)]
struct OutputPiece {
    bytes: Vec<u8>,
    eof: bool,
    closed: bool,
}

#[derive(Default)]
struct TerminalOutput {
    piece: Mutex<OutputPiece>,
    space: Condvar,
}

impl TerminalOutput {
    fn fill(&self, mut reader: impl Read, limit: usize) {
        let mut buf = vec![0; limit];
        loop {
            // PTY reads can return as little as one line. Accumulate up to
            // one IPC piece so each short read does not have to wait for a
            // separate renderer acknowledgement.
            let piece = self.piece.lock().unwrap();
            let piece = self
                .space
                .wait_while(piece, |piece| !piece.closed && piece.bytes.len() == limit)
                .unwrap();
            if piece.closed {
                return;
            }
            let spare = limit - piece.bytes.len();
            drop(piece);
            match reader.read(&mut buf[..spare]) {
                Ok(0) => break,
                Ok(len) => {
                    let mut piece = self.piece.lock().unwrap();
                    if piece.closed {
                        return;
                    }
                    piece.bytes.extend_from_slice(&buf[..len]);
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            }
        }
        self.piece.lock().unwrap().eof = true;
    }

    fn read(&self) -> Option<Vec<u8>> {
        let mut piece = self.piece.lock().unwrap();
        if piece.bytes.is_empty() {
            return None;
        }
        let bytes = std::mem::take(&mut piece.bytes);
        self.space.notify_one();
        Some(bytes)
    }

    fn drained(&self) -> bool {
        let piece = self.piece.lock().unwrap();
        piece.eof && piece.bytes.is_empty()
    }

    fn close(&self) {
        let mut piece = self.piece.lock().unwrap();
        *piece = OutputPiece {
            closed: true,
            ..OutputPiece::default()
        };
        self.space.notify_one();
    }
}

#[cfg_attr(feature = "addon", napi)]
pub struct TerminalProcess {
    io: TerminalIo,
    process: platform::Process,
    deadline: Option<Instant>,
    forced: bool,
}

fn write_input(mut writer: impl Write, receive: mpsc::Receiver<Vec<u8>>, stopping: &AtomicBool) {
    for bytes in receive {
        if stopping.load(Ordering::Acquire) {
            let _ = writer.write_all(&[3]).and_then(|()| writer.flush());
            break;
        }
        if writer
            .write_all(&bytes)
            .and_then(|()| writer.flush())
            .is_err()
        {
            break;
        }
    }
}

struct TerminalIo {
    output: Arc<TerminalOutput>,
    input: SyncSender<Vec<u8>>,
    stopping: Arc<AtomicBool>,
}

impl TerminalIo {
    // Console attachment may wait for a reply on the input pipe. Start both
    // directions before asking the operating system to attach the child.
    fn attach<T>(
        reader: platform::Reader,
        writer: platform::Writer,
        piece: usize,
        inherit_cursor: bool,
        spawn: impl FnOnce() -> platform::Result<T>,
    ) -> io::Result<(Self, T)> {
        let (input, receive) = mpsc::sync_channel(4);
        let reader: platform::Reader = if inherit_cursor {
            Box::new(conpty::StartupReader::new(reader, input.clone()))
        } else {
            reader
        };
        let io = Self {
            output: Arc::default(),
            stopping: Arc::default(),
            input,
        };
        let stopping = Arc::clone(&io.stopping);
        thread::Builder::new()
            .name("terminal-input".into())
            .spawn(move || write_input(writer, receive, &stopping))?;
        let output = Arc::clone(&io.output);
        thread::Builder::new()
            .name("terminal-output".into())
            .spawn(move || output.fill(reader, piece))?;
        let child = spawn().map_err(|error| {
            io.output.close();
            io::Error::other(error)
        })?;
        Ok((io, child))
    }
}

impl TerminalProcess {
    fn open(
        binary: &Path,
        args: &[String],
        source: &TerminalEnvironment,
        cols: u16,
        rows: u16,
        piece: u32,
    ) -> io::Result<Self> {
        let home = Path::new(&source.home);
        if !binary.is_absolute()
            || !home.is_absolute()
            || !home.is_dir()
            || !(1..=MAX_PIECE).contains(&piece)
            || cols == 0
            || rows == 0
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Invalid terminal configuration",
            ));
        }
        let capture = source
            .fixture_pty_hex
            .as_deref()
            .map(|path| fixture_capture::Capture::open(binary, Path::new(path)))
            .transpose()?;
        let (console, reader, writer) =
            platform::Console::open(cols, rows).map_err(io::Error::other)?;
        let reader: platform::Reader = match capture {
            Some(capture) => Box::new(capture.tap(reader)),
            None => reader,
        };
        let (io, process) =
            TerminalIo::attach(reader, writer, piece as usize, cfg!(windows), || {
                console.spawn(binary, args, home, &environment(source, cfg!(windows)))
            })?;
        Ok(Self {
            io,
            process,
            deadline: None,
            forced: false,
        })
    }

    fn request_stop(&mut self, grace: u32, now: Instant) -> bool {
        if !(1..=MAX_GRACE).contains(&grace) {
            return false;
        }
        if self.deadline.is_none() {
            // Ctrl+C is the terminal's interrupt, including in qg-dxc's raw mode.
            self.io.stopping.store(true, Ordering::Release);
            let _ = self.io.input.try_send(Vec::new());
            self.deadline = Some(now + Duration::from_millis(u64::from(grace)));
        }
        true
    }

    fn check_exit(&mut self, now: Instant) -> io::Result<Option<TerminalExit>> {
        if let Some(status) = self.process.exit().map_err(io::Error::other)? {
            self.process.finish();
            return Ok(Some(TerminalExit {
                code: status.code,
                signal: if self.forced && status.signal.is_none() {
                    Some("Forced stop".into())
                } else {
                    status.signal
                },
            }));
        }
        if self.deadline.is_some_and(|deadline| now >= deadline) && !self.forced {
            self.process.kill().map_err(io::Error::other)?;
            self.forced = true;
        }
        Ok(None)
    }
}

impl Drop for TerminalProcess {
    fn drop(&mut self) {
        self.io.output.close();
        if matches!(self.process.exit(), Ok(None)) && self.process.kill().is_ok() {
            self.process.wait();
        }
    }
}

#[cfg(feature = "addon")]
#[napi]
impl TerminalProcess {
    #[napi(constructor)]
    pub fn start(
        binary: String,
        args: Vec<String>,
        env: TerminalEnvironment,
        cols: u16,
        rows: u16,
        piece: u32,
    ) -> napi::Result<Self> {
        Self::open(Path::new(&binary), &args, &env, cols, rows, piece)
            .map_err(|_| napi::Error::from_reason("The program could not start."))
    }

    #[napi]
    pub fn pid(&self) -> u32 {
        self.process.pid()
    }

    #[napi]
    pub fn input(&self, bytes: napi::bindgen_prelude::Buffer) -> bool {
        self.deadline.is_none()
            && bytes.len() <= MAX_PIECE as usize
            && self.io.input.try_send(bytes.to_vec()).is_ok()
    }

    #[napi]
    pub fn resize(&self, cols: u16, rows: u16) -> bool {
        cols > 0 && rows > 0 && self.process.resize(cols, rows).is_ok()
    }

    #[napi]
    pub fn stop(&mut self, grace: u32) -> bool {
        self.request_stop(grace, Instant::now())
    }

    #[napi]
    pub fn read_piece(&self) -> Option<napi::bindgen_prelude::Buffer> {
        self.io.output.read().map(Into::into)
    }

    #[napi]
    pub fn drained(&self) -> bool {
        self.io.output.drained()
    }

    #[napi]
    pub fn dispose(&mut self) {
        // Release blocked writer and reader even if the renderer has gone.
        self.io.output.close();
        self.io.input = mpsc::sync_channel(0).0;
        self.process.finish();
    }

    #[napi]
    pub fn exit_status(&mut self) -> napi::Result<Option<TerminalExit>> {
        self.check_exit(Instant::now())
            .map_err(|_| napi::Error::from_reason("The program could not be checked."))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_environment(home: String) -> TerminalEnvironment {
        TerminalEnvironment {
            home,
            lang: Some("C.UTF-8".into()),
            lc_all: None,
            xdg_config_home: Some("/test-config".into()),
            user_profile: Some("test-profile".into()),
            app_data: Some("test-roaming".into()),
            local_app_data: Some("test-local".into()),
            system_root: Some("test-system".into()),
            fixture_pty_hex: None,
        }
    }

    #[test]
    fn allowlist_is_exact_on_each_platform() {
        let sample = test_environment("/test-home".into());
        let unix = environment(&sample, false);
        assert_eq!(
            unix,
            [
                ("TERM".into(), "xterm-256color".into()),
                ("COLORTERM".into(), "truecolor".into()),
                ("HOME".into(), "/test-home".into()),
                ("LANG".into(), "C.UTF-8".into()),
                ("XDG_CONFIG_HOME".into(), "/test-config".into()),
            ]
        );
        let windows = environment(&sample, true);
        assert_eq!(&windows[..unix.len()], unix.as_slice());
        assert_eq!(
            windows[unix.len()..]
                .iter()
                .map(|(key, _)| key.as_str())
                .collect::<Vec<_>>(),
            ["USERPROFILE", "APPDATA", "LOCALAPPDATA", "SystemRoot"]
        );
    }

    #[test]
    fn short_native_reads_share_one_piece_and_eof_keeps_the_tail() {
        let output = TerminalOutput::default();
        let reader = (&b"one"[..]).chain(&b"two"[..]).chain(&b"three"[..]);
        output.fill(reader, 16);
        assert!(!output.drained());
        assert_eq!(output.read().as_deref(), Some(&b"onetwothree"[..]));
        assert!(output.drained());
        assert_eq!(output.read(), None);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn actual_pty_child_keeps_only_the_allowlist() {
        let source = test_environment(std::env::temp_dir().to_string_lossy().into_owned());
        let child =
            TerminalProcess::open(Path::new("/usr/bin/env"), &[], &source, 80, 24, 128).unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        let mut data = Vec::new();
        while !child.io.output.drained() {
            if let Some(piece) = child.io.output.read() {
                assert!(piece.len() <= 128);
                data.extend_from_slice(&piece);
            }
            assert!(Instant::now() < until, "PTY output never closed");
            thread::sleep(Duration::from_millis(5));
        }
        let actual = String::from_utf8(data).unwrap();
        let mut actual: Vec<_> = actual.lines().map(str::to_owned).collect();
        let mut expected: Vec<_> = environment(&source, false)
            .into_iter()
            .map(|(key, value)| format!("{key}={value}"))
            .collect();
        actual.sort();
        expected.sort();
        assert_eq!(actual, expected);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn flooding_program_has_bounded_output_and_can_be_stopped() {
        let source = test_environment(std::env::temp_dir().to_string_lossy().into_owned());
        let mut child =
            TerminalProcess::open(Path::new("/usr/bin/yes"), &[], &source, 80, 24, 1024).unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        let mut total = 0;
        while total <= 256 * 1024 {
            if let Some(piece) = child.io.output.read() {
                assert!(!piece.is_empty() && piece.len() <= 1024);
                total += piece.len();
            } else {
                assert!(Instant::now() < until, "The flood did not reach the reader");
                thread::sleep(Duration::from_millis(1));
            }
        }
        assert!(child.request_stop(3000, Instant::now()));
        while child.check_exit(Instant::now()).unwrap().is_none() {
            assert!(Instant::now() < until, "The flooding child did not stop");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn stop_honors_the_full_grace_before_forcing_exit() {
        // Discard terminal interrupts by starting a process with no input
        // loop and putting Ctrl+C in raw data using a test-only PTY command.
        let source = test_environment(std::env::temp_dir().to_string_lossy().into_owned());
        let args = ["-c", "trap '' INT; printf ready; exec /usr/bin/sleep 15"].map(str::to_owned);
        let mut child =
            TerminalProcess::open(Path::new("/bin/sh"), &args, &source, 80, 24, 128).unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while child.io.output.read().is_none() {
            assert!(Instant::now() < until, "The fixture never became ready");
            thread::sleep(Duration::from_millis(5));
        }
        let now = Instant::now();
        assert!(child.request_stop(3000, now));
        assert!(child.request_stop(3000, now + Duration::from_secs(1)));
        assert!(
            child
                .check_exit(now + Duration::from_millis(2999))
                .unwrap()
                .is_none()
        );
        assert!(!child.forced);
        let _ = child.check_exit(now + Duration::from_secs(3)).unwrap();
        assert!(child.forced);
    }
}
