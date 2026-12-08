# Library core

QG Storage loads `dist/native/library.node` in its Electron utility process
from [`storage-service.ts`](../packages/storage/storage-service.ts). The binding in
[`packages/library-core`](../packages/library-core) wraps pinned QSO Graph Rust
crates and has a TypeScript declaration in
[`native.d.ts`](../packages/library-core/native.d.ts). For #230 it wraps
`qso-graph-grid` 0.7.1. The lockfile uses QG Terminals' napi versions,
including its derive backend. The binding also averages the centers of a
Location's grid list in Rust, using the first center to unwrap longitudes
across the date line.

QG Storage adds the active Location's derived position to `StationsView`. Main
reads that position when it builds the extension's existing station brief.
The Locations editor calls `window.storage.gridArea(grid)` for county fill. The
preload sends a fixed `grid-area` command through the Storage broker. Main
checks the sender and the command, QG Storage checks the command again, and
main and the renderer check the reply. The county preview uses the first grid
in the editor and requires square precision or finer. See `QGD-STN-0003`,
`QGD-STN-0010`, `QGD-PRC-0004`, and `QGD-SEC-0006`.

## Add a binding

1. Pin the released Rust dependency in `packages/library-core/Cargo.toml` and
   update that crate's lockfile. Add the typed napi function and its matching
   TypeScript declaration. Put domain calculations in the Rust library.
2. Call the binding from the utility process that owns the feature. For a
   result a window or extension needs, use its existing broker and add the
   specific command and reply checks to its contract.
3. Capture the current answers before deleting replaced code. Exercise the
   native addon through Node, and use the feature's suite to prove the result
   crosses the process boundary.

`scripts/build-native.mjs` copies the library for the current platform.
Linux CI prebuilds it in the same glibc 2.28 container as the other addons.
Electron Builder's native-file rule unpacks it alongside the other addons.
The package-contents suite checks that the unpacked file ships. The
[`grid-vectors` suite](../tests/grid-vectors.test.ts) compares the addon with
the captured TypeScript answers, including seeded samples (seed 230) and
explicit cases at the poles, the date line, and cell edges.

## Reference implementations

- Podman Desktop exposes named preload functions that invoke fixed IPC
  channels. [`packages/preload/src/index.ts`](https://github.com/podman-desktop/podman-desktop/blob/main/packages/preload/src/index.ts)
- VS Code starts a named Electron utility process and sends messages to it
  from main. [`src/vs/platform/utilityProcess/electron-main/utilityProcess.ts`](https://github.com/microsoft/vscode/blob/main/src/vs/platform/utilityProcess/electron-main/utilityProcess.ts)
- Bitwarden pins its napi dependencies in its desktop Rust workspace.
  [`apps/desktop/desktop_native/Cargo.toml`](https://github.com/bitwarden/clients/blob/main/apps/desktop/desktop_native/Cargo.toml)

These references cover different layers. Desktop's Maidenhead integration is
novel. It uses the existing Storage utility process because Storage already
owns Locations and county lookup.
