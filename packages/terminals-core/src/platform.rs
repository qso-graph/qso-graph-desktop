// SPDX-License-Identifier: GPL-3.0-or-later
use std::io::{Read, Write};
use std::path::Path;

pub type Reader = Box<dyn Read + Send>;
pub type Writer = Box<dyn Write + Send>;
type Failure = Box<dyn std::error::Error + Send + Sync>;
type Result<T> = std::result::Result<T, Failure>;

pub struct Exit {
    pub code: u32,
    pub signal: Option<String>,
}

#[cfg(unix)]
mod unix {
    use super::*;
    use pty_process::{Size, blocking};
    use std::fs::File;
    use std::os::{fd::AsFd, unix::process::ExitStatusExt};
    use std::process::Child;

    pub struct Process {
        master: blocking::Pty,
        child: Child,
    }

    impl Process {
        pub fn open(
            path: &Path,
            args: &[String],
            home: &Path,
            env: &[(String, String)],
            cols: u16,
            rows: u16,
        ) -> Result<(Self, Reader, Writer)> {
            let (master, slave) = blocking::open()?;
            master.resize(Size::new(rows, cols))?;
            let reader = File::from(master.as_fd().try_clone_to_owned()?);
            let writer = File::from(master.as_fd().try_clone_to_owned()?);
            let child = blocking::Command::new(path)
                .args(args)
                .env_clear()
                .envs(env.iter().map(|(key, value)| (key, value)))
                .current_dir(home)
                .spawn(slave)?;
            Ok((Self { master, child }, Box::new(reader), Box::new(writer)))
        }

        pub fn pid(&self) -> u32 {
            self.child.id()
        }

        pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
            Ok(self.master.resize(Size::new(rows, cols))?)
        }

        pub fn exit(&mut self) -> Result<Option<Exit>> {
            Ok(self.child.try_wait()?.map(|status| Exit {
                code: status.code().unwrap_or(1) as u32,
                signal: status.signal().map(|signal| signal.to_string()),
            }))
        }

        pub fn kill(&mut self) -> Result<()> {
            Ok(self.child.kill()?)
        }

        pub fn finish(&mut self) {}

        pub fn wait(&mut self) {
            let _ = self.child.wait();
        }
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};

    pub struct Process {
        master: Option<Box<dyn MasterPty + Send>>,
        child: Box<dyn Child + Send + Sync>,
    }

    fn size(cols: u16, rows: u16) -> PtySize {
        PtySize {
            rows,
            cols,
            pixel_width: 0,
            pixel_height: 0,
        }
    }

    impl Process {
        pub fn open(
            path: &Path,
            args: &[String],
            home: &Path,
            env: &[(String, String)],
            cols: u16,
            rows: u16,
        ) -> Result<(Self, Reader, Writer)> {
            let pair = native_pty_system().openpty(size(cols, rows))?;
            let reader = pair.master.try_clone_reader()?;
            let writer = pair.master.take_writer()?;
            let mut command = CommandBuilder::new(path);
            command.args(args);
            command.env_clear();
            for (key, value) in env {
                command.env(key, value);
            }
            command.cwd(home);
            let child = pair.slave.spawn_command(command)?;
            Ok((
                Self {
                    master: Some(pair.master),
                    child,
                },
                reader,
                writer,
            ))
        }

        pub fn pid(&self) -> u32 {
            self.child.process_id().unwrap_or_default()
        }

        pub fn resize(&self, cols: u16, rows: u16) -> Result<()> {
            if let Some(master) = &self.master {
                master.resize(size(cols, rows))?;
            }
            Ok(())
        }

        pub fn exit(&mut self) -> Result<Option<Exit>> {
            Ok(self.child.try_wait()?.map(|status| Exit {
                code: status.exit_code(),
                signal: status.signal().map(str::to_owned),
            }))
        }

        pub fn kill(&mut self) -> Result<()> {
            Ok(self.child.kill()?)
        }

        pub fn finish(&mut self) {
            // The console can block closing until its output pipe is drained.
            if let Some(master) = self.master.take() {
                std::thread::spawn(move || drop(master));
            }
        }

        pub fn wait(&mut self) {
            let _ = self.child.wait();
        }
    }
}

#[cfg(unix)]
pub use unix::Process;
#[cfg(windows)]
pub use windows::Process;
