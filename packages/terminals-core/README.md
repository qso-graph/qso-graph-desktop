# QG Terminals native addon

Windows uses WezTerm's [portable-pty 0.9.0](https://docs.rs/portable-pty/0.9.0/portable_pty/)
(MIT) for ConPTY. macOS and Linux use [pty-process 0.5.3](https://docs.rs/pty-process/0.5.3/pty_process/)
(MIT) for the controlling pseudo-terminal. The Unix backend of portable-pty
adds `SHELL` after clearing the command's environment. The Unix backend
here clears the environment and applies only the allowlist. Both
backends start the binary directly and retain the child handle for exit
status and termination. The addon uses the same pinned Rust and napi
toolchain as Integrations.

The fixture under `examples/` is built by the terminal window suite. The
application build only copies the native addon.
