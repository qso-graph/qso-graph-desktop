// SPDX-License-Identifier: GPL-3.0-or-later
import { cp, mkdir, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { cargoPath, rustcPath } from './cargo-path.mjs';

// Both window suites launch an unpackaged copy with the fixture in the path
// QG Terminals expects. Leaving out dist/extensions exercises the core alone.
export async function prepareTerminalFixture(directory, home, fixtureEnv) {
  const windows = process.platform === 'win32';
  const binary = windows ? 'qg-terminal-fixture.exe' : 'qg-terminal-fixture';
  const cwd = join(directory, 'app');
  const examples = join(cwd, 'packages', 'terminals-core', 'target', 'release', 'examples');
  await mkdir(home, { recursive: true });
  await mkdir(examples, { recursive: true });
  await cp('dist', join(cwd, 'dist'), { recursive: true,
    filter: source => resolve(source) !== resolve('dist/extensions') });
  for (const entry of ['data', 'drizzle', 'package.json']) await cp(entry, join(cwd, entry), { recursive: true });
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), windows ? 'junction' : 'dir');

  const fixturePath = join(examples, binary);
  const target = join(directory, 'target');
  const options = { stdio: 'inherit', env: { ...process.env, QG_FIXTURE_HOME: home, ...fixtureEnv } };
  const fixture = windows
    ? spawnSync(await cargoPath(), ['build', '--offline', '--locked', '--release', '--no-default-features',
      '--manifest-path', 'packages/terminals-core/Cargo.toml', '--target-dir', target,
      '--example', 'qg-terminal-fixture'], options)
    : spawnSync(await rustcPath(), ['--edition=2024', 'packages/terminals-core/examples/qg-terminal-fixture.rs',
      '-o', fixturePath], options);
  if (fixture.error) throw fixture.error;
  if (fixture.status !== 0) throw new Error('The test terminal program did not build.');
  if (windows) await cp(join(target, 'release', 'examples', binary), fixturePath);
  return cwd;
}
