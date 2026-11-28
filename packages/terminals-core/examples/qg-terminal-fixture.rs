// SPDX-License-Identifier: GPL-3.0-or-later
#![deny(unsafe_code)]
use std::io::{self, BufRead, Write};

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
            "exit" => return Ok(()),
            _ => {}
        }
    }
    Ok(())
}
