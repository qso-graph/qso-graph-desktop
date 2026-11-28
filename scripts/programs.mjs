// SPDX-License-Identifier: GPL-3.0-or-later
// QGD-PGM-0002: build-time verification and staging of the closed release.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseProgramRegister } from '../packages/terminals/program-register.ts';
import { entries } from './unzip.mjs';

const program = parseProgramRegister(JSON.parse(await readFile('data/programs.json', 'utf8')));
const root = resolve('vendor/programs');
const base = `https://github.com/qso-graph/qso-graph-dxcluster/releases/download/v${program.version}/`;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function download(file) {
  let url = new URL(file, base);
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(60_000) });
    if (response.ok) return Buffer.from(await response.arrayBuffer());
    const location = response.headers.get('location');
    if (!location || response.status < 300 || response.status >= 400) {
      throw new Error(`Could not fetch ${file} (HTTP ${response.status}).`);
    }
    await response.body?.cancel();
    url = new URL(location, url);
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error(`Invalid redirect for ${file}.`);
  }
  throw new Error(`Too many redirects for ${file}.`);
}

async function cached(file, fetchMissing) {
  try { return await readFile(join(root, file)); }
  catch (error) {
    if (error.code !== 'ENOENT' || !fetchMissing) throw error;
    return download(file);
  }
}

async function stage(platform, asset, sums, fetchMissing) {
  const releaseSum = sums.split(/\r?\n/).filter(line => line.slice(66) === asset.file);
  if (releaseSum.length !== 1 || releaseSum[0] !== `${asset.sha256}  ${asset.file}`) {
    throw new Error(`${asset.file} does not match the release checksum list.`);
  }
  const archive = await cached(asset.file, fetchMissing);
  if (sha256(archive) !== asset.sha256) throw new Error(`${asset.file} does not match its pinned SHA-256.`);
  const file = join(root, asset.file);
  if (fetchMissing) await writeFile(file, archive);
  if (fetchMissing && (process.env.CI === 'true' || process.env.CI === '1')) {
    execFileSync('gh', ['attestation', 'verify', file, '-R', 'qso-graph/qso-graph-dxcluster'], { stdio: 'inherit' });
  }
  const windows = platform.startsWith('win-');
  const binary = windows ? 'qg-dxc.exe' : 'qg-dxc';
  const member = `${asset.file.replace(/\.(?:zip|tar\.gz)$/, '')}/${binary}`;
  // Extract only the named member to stdout or memory. The archive never
  // supplies a destination path or file attributes.
  const bytes = windows ? entries(archive).find(entry => entry.name === member)?.content
    : execFileSync(process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-xOzf', file, member], { maxBuffer: 64 * 1024 * 1024 });
  if (!bytes?.length) throw new Error(`${asset.file} does not contain ${member}.`);
  const target = join(root, platform);
  await mkdir(target, { recursive: true });
  await writeFile(join(target, `${binary}.tmp`), bytes, { mode: 0o755 });
  await rename(join(target, `${binary}.tmp`), join(target, binary));
  console.log(`${asset.file}: verified and staged.`);
}

async function prepare(fetchMissing) {
  await mkdir(root, { recursive: true });
  const sums = await cached('SHA256SUMS.txt', fetchMissing);
  for (const [platform, asset] of Object.entries(program.assets)) {
    await stage(platform, asset, sums.toString('utf8'), fetchMissing);
  }
  if (fetchMissing) await writeFile(join(root, 'SHA256SUMS.txt'), sums);
}

// electron-builder invokes this before copying resources into the app.
export default async function beforePack() { await prepare(false); }

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) await prepare(true);
