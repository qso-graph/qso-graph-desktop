// SPDX-License-Identifier: GPL-3.0-or-later
#![deny(unsafe_code)]
use std::fs::OpenOptions;
use std::io::{self, BufRead, Write};
use std::process::ExitCode;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const SCREENSHOT: bool = option_env!("QG_FIXTURE_SCREENSHOT").is_some();

fn pace(out: &mut impl Write) -> io::Result<()> {
    // Progress is a separate observation of successful PTY writes. The
    // fixture runs in the suite's temporary home and makes no connections.
    let mut progress = std::fs::File::create("qg-terminal-paced-progress")?;
    let start = Instant::now();
    for row in 1..=4500 {
        let due = start + Duration::from_nanos(row * 1_000_000_000 / 150);
        std::thread::sleep(due.saturating_duration_since(Instant::now()));
        writeln!(out, "QG paced {row:04} -------------------------------")?;
        out.flush()?;
        let written = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(io::Error::other)?;
        writeln!(progress, "{row:04} {}", written.as_millis())?;
    }
    writeln!(out, "QG paced complete")?;
    out.flush()
}

// PTYs merge stderr with stdout. Tee all fixture diagnostics before that merge,
// including panics and the error that determines the fixture's exit status.
fn diagnostic(message: &str) {
    if let Some(path) = option_env!("QG_FIXTURE_STDERR")
        && let Ok(mut file) = OpenOptions::new().append(true).open(path)
    {
        let _ = writeln!(file, "{message}");
    }
    let _ = writeln!(io::stderr().lock(), "{message}");
}

fn main() -> ExitCode {
    std::panic::set_hook(Box::new(|panic| diagnostic(&format!("QG fixture {panic}"))));
    if !SCREENSHOT {
        diagnostic("QG fixture started");
    }
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            diagnostic(&format!("QG fixture failed: {error}"));
            ExitCode::FAILURE
        }
    }
}

// Compare the complete launch environment before reporting it. Fixed labels let
// the report identify each checked directory without recording account paths.
fn report_environment(out: &mut impl Write) -> io::Result<()> {
    let home = option_env!("QG_FIXTURE_HOME").unwrap_or_default();
    let mut expected = vec![
        ("TERM", "xterm-256color", "xterm-256color"),
        ("COLORTERM", "truecolor", "truecolor"),
        ("LANG", "C", "C"),
        ("LC_ALL", "C", "C"),
        ("HOME", home, "@home"),
        ("XDG_CONFIG_HOME", home, "@home"),
    ];
    if cfg!(windows) {
        expected.extend([
            ("USERPROFILE", home, "@home"),
            ("APPDATA", home, "@home"),
            ("LOCALAPPDATA", home, "@home"),
            (
                "SystemRoot",
                option_env!("SystemRoot").unwrap_or_default(),
                "@system",
            ),
        ]);
    }
    if std::env::vars_os().count() != expected.len() {
        return Err(io::Error::other("Unexpected fixture environment"));
    }
    for (name, value, label) in expected {
        if std::env::var_os(name).as_deref() != Some(value.as_ref()) {
            return Err(io::Error::other(format!("Unexpected fixture {name}")));
        }
        write!(out, "env {name}={label} ")?;
    }
    writeln!(out)
}

#[cfg(windows)]
fn console_size() -> io::Result<String> {
    let size = crossterm_winapi::ScreenBuffer::current()?
        .info()?
        .terminal_size();
    // The Windows console rectangle includes both endpoints.
    Ok(format!("{}x{}", size.width + 1, size.height + 1))
}

#[cfg(windows)]
fn check_keys(out: &mut impl Write) -> io::Result<()> {
    use crossterm_winapi::{Console, Handle, HandleType, InputRecord};
    let input = Console::from(Handle::new(HandleType::CurrentInputHandle)?);
    writeln!(out, "QG keys ready {}", console_size()?)?;
    out.flush()?;
    // ReadConsoleInputW sees the same key records as the TUI. Ignore key-up
    // and modifier-only events. VK_LEFT through VK_DOWN are 0x25..=0x28.
    for expected in [
        b'M' as u16,
        b'W' as u16,
        b'q' as u16,
        0x25,
        0x26,
        0x27,
        0x28,
    ] {
        loop {
            let InputRecord::KeyEvent(key) = input.read_single_input_event()? else {
                continue;
            };
            if !key.key_down || matches!(key.virtual_key_code, 0x10..=0x12) {
                continue;
            }
            let matches = if matches!(expected, 0x25..=0x28) {
                key.virtual_key_code == expected
            } else {
                key.u_char == expected
            };
            if !matches {
                return Err(io::Error::other("Unexpected console key"));
            }
            break;
        }
    }
    writeln!(out, "QG keys received")?;
    out.flush()
}

fn run() -> io::Result<()> {
    let mut out = io::stdout().lock();
    if !std::env::args_os().skip(1).eq(["tui"]) {
        return Err(io::Error::other("Unexpected fixture arguments"));
    }
    if SCREENSHOT {
        // Hide the cursor so opening a terminal cannot add a focus-dependent pixel.
        write!(
            out,
            "\x1b[?25l\x1b[1mQG terminal test\x1b[0m\r\nLocal fixture ready\r\nWaiting for input"
        )?;
        out.flush()?;
        io::copy(&mut io::stdin().lock(), &mut io::sink())?;
        return Ok(());
    }
    #[cfg(windows)]
    std::fs::write("qg-terminal-start-size", console_size()?)?;
    writeln!(out, "arg tui")?;
    report_environment(&mut out)?;
    writeln!(
        out,
        "\x1b]0;Refused title zero\x07\x1b]2;Refused title two\x1b\\"
    )?;
    writeln!(out, "\x1b]52;c;UVNDcmVlbk9ubHk=\x07")?;
    writeln!(
        out,
        "\x1b]8;;https://example.invalid/\x07QG sample link\x1b]8;;\x07"
    )?;
    writeln!(out, "\x1b[8;120;240tQG fixture ready")?;
    out.flush()?;
    for line in io::stdin().lock().lines() {
        match line?.trim() {
            "colors" => {
                write!(
                    out,
                    "\x1b[2J\x1b[H\x1b[4mHHHH \x1b[38;2;201;125;245mMMMM \x1b[38;5;51mEEEE \x1b[33mWWWW\x1b[0m\r\n"
                )?;
                out.flush()?;
            }
            "flood" => {
                for row in 0..6000 {
                    writeln!(out, "QG flood {row:04} -------------------------------")?;
                }
                writeln!(out, "QG flood complete")?;
                out.flush()?;
            }
            #[cfg(windows)]
            "keys" => check_keys(&mut out)?,
            #[cfg(windows)]
            "size" => {
                writeln!(out, "QG console size {}", console_size()?)?;
                out.flush()?;
            }
            "pace" => pace(&mut out)?,
            "exit" => return Ok(()),
            _ => {}
        }
    }
    Ok(())
}
