// SPDX-License-Identifier: GPL-3.0-or-later
#![deny(unsafe_code)]
use std::io::{self, BufRead, Write};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

fn pace(out: &mut impl Write) -> io::Result<()> {
    // Progress is a separate observation of successful PTY writes. The
    // fixture runs in the suite's temporary home and makes no connections.
    let mut progress = std::fs::File::create("qg-terminal-paced-progress")?;
    let start = Instant::now();
    for row in 1..=3000 {
        let due = start + Duration::from_millis(row * 10);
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

fn main() -> io::Result<()> {
    let mut out = io::stdout().lock();
    for arg in std::env::args().skip(1) {
        writeln!(out, "arg {arg}")?;
    }
    for (key, value) in std::env::vars() {
        writeln!(out, "env {key}={value}")?;
    }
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
            "flood" => {
                for row in 0..6000 {
                    writeln!(out, "QG flood {row:04} -------------------------------")?;
                }
                writeln!(out, "QG flood complete")?;
                out.flush()?;
            }
            "pace" => pace(&mut out)?,
            "exit" => return Ok(()),
            _ => {}
        }
    }
    Ok(())
}
