// SPDX-License-Identifier: GPL-3.0-or-later
use std::io::{self, Read};
use std::sync::mpsc::SyncSender;

// Conhost asks for the inherited cursor before its first paint. Older hosts
// ask for Win32 input mode (and sometimes focus reporting) first.
// Forward every byte unchanged, including on short reads or a partial match.
const QUERY: &[u8] = b"\x1b[6n";
const STARTUP: &[&[u8]] = &[
    QUERY,
    b"\x1b[?9001h\x1b[6n",
    b"\x1b[?9001h\x1b[?1004h\x1b[6n",
];

pub(super) struct StartupReader<R> {
    reader: R,
    input: Option<SyncSender<Vec<u8>>>,
    prefix: io::Cursor<Vec<u8>>,
}

impl<R: Read> StartupReader<R> {
    pub(super) fn new(reader: R, input: SyncSender<Vec<u8>>) -> Self {
        Self {
            reader,
            input: Some(input),
            prefix: io::Cursor::default(),
        }
    }

    fn handshake(&mut self, input: SyncSender<Vec<u8>>) -> io::Result<()> {
        // Finish the exchange before filling even a one-byte output piece:
        // the renderer cannot acknowledge anything while spawn is waiting.
        let prefix = self.prefix.get_mut();
        let mut byte = [0];
        loop {
            match self.reader.read(&mut byte) {
                Ok(0) => return Ok(()),
                Ok(_) => prefix.push(byte[0]),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
            if STARTUP.contains(&prefix.as_slice()) {
                // Every new program has a reset screen, with the cursor at (1,1).
                return input
                    .send(b"\x1b[1;1R".to_vec())
                    .map_err(|_| io::ErrorKind::BrokenPipe.into());
            }
            if !STARTUP.iter().any(|query| query.starts_with(prefix)) {
                return Ok(());
            }
        }
    }
}

impl<R: Read> Read for StartupReader<R> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        if bytes.is_empty() {
            return Ok(0);
        }
        if let Some(input) = self.input.take() {
            self.handshake(input)?;
        }
        let count = self.prefix.read(bytes)?;
        if count > 0 {
            Ok(count)
        } else {
            self.reader.read(bytes)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn conpty_releases_output_after_receiving_the_startup_reply() {
        for &query in STARTUP {
            let (read, mut pty_output) = io::pipe().unwrap();
            let (mut pty_input, write) = io::pipe().unwrap();
            let (read_reply, received) = mpsc::channel();
            std::thread::spawn(move || {
                let mut bytes = [0; 6];
                if pty_input.read_exact(&mut bytes).is_ok() {
                    let _ = read_reply.send(bytes);
                }
            });
            // No window is ready to acknowledge even one byte, and attaching
            // the child is blocked until it receives the cursor reply.
            let (io, ()) =
                crate::TerminalIo::attach(Box::new(read), Box::new(write), 1, true, move || {
                    pty_output.write_all(query)?;
                    let reply = received
                        .recv_timeout(Duration::from_secs(2))
                        .expect("PTY waited for the startup cursor position");
                    assert_eq!(&reply, b"\x1b[1;1R");
                    pty_output.write_all(b"QG fixture ready")?;
                    Ok(())
                })
                .unwrap();
            let mut output = Vec::new();
            let deadline = std::time::Instant::now() + Duration::from_secs(2);
            while !io.output.drained() {
                if let Some(piece) = io.output.read() {
                    output.extend(piece);
                }
                assert!(
                    std::time::Instant::now() < deadline,
                    "PTY output was not delivered"
                );
                std::thread::yield_now();
            }
            assert_eq!(output, [query, b"QG fixture ready"].concat());
        }
    }

    #[test]
    fn other_prefixes_and_later_queries_are_display_only() {
        for bytes in [
            b"\x1b[?6n".as_slice(),
            b"\x1b[5n",
            b"\x1b]2;\x1b[6n\x07",
            b"x\x1b[6n",
            b"\x1b[6",
        ] {
            let (reply, received) = mpsc::sync_channel(4);
            let mut output = Vec::new();
            StartupReader::new(bytes, reply)
                .read_to_end(&mut output)
                .unwrap();
            assert_eq!(output, bytes);
            assert!(received.try_recv().is_err());
        }
        let (reply, received) = mpsc::sync_channel(4);
        let mut output = Vec::new();
        StartupReader::new(b"\x1b[6n\x1b[6n".as_slice(), reply)
            .read_to_end(&mut output)
            .unwrap();
        assert_eq!(received.into_iter().collect::<Vec<_>>(), [b"\x1b[1;1R"]);
    }
}
