// SPDX-License-Identifier: GPL-3.0-or-later
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;

pub(super) struct Capture {
    file: File,
    remaining: usize,
}

impl Capture {
    pub(super) fn open(binary: &Path, path: &Path) -> io::Result<Self> {
        let fixture = format!("qg-terminal-fixture{}", std::env::consts::EXE_SUFFIX);
        if binary.file_name() != Some(fixture.as_ref()) || !path.is_absolute() {
            return Err(io::ErrorKind::InvalidInput.into());
        }
        Ok(Self {
            file: File::create_new(path)?,
            remaining: 4096,
        })
    }

    pub(super) fn tap<R: Read>(self, reader: R) -> impl Read {
        Captured {
            capture: self,
            reader,
        }
    }
}

struct Captured<R> {
    capture: Capture,
    reader: R,
}

impl<R: Read> Read for Captured<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let count = self.reader.read(bytes)?;
        let take = count.min(self.capture.remaining);
        if take > 0 {
            let mut hex = Vec::with_capacity(2 * take);
            for byte in &bytes[..take] {
                write!(hex, "{byte:02x}")?;
            }
            self.capture.file.write_all(&hex)?;
            self.capture.remaining -= take;
        }
        Ok(count)
    }
}
