// SPDX-License-Identifier: GPL-3.0-or-later
// QGD-APP-0014.1: the packaged application is built from a list of the paths
// that ship, and that list is asserted on the artifact.
//
// This suite used to be `proofs-not-shipped`, checking that three
// demonstration applications were absent. They are gone (QGD-APP-0014), so
// the question it answers is the general one they were an instance of: what is
// in the thing we hand people?
//
// An allowlist is what makes the answer small. `build.files` names `dist/**`,
// `package.json`, `LICENSE`, `NOTICE`, the data files and the SQL storage applies — so the
// gallery, the suites, the fixtures, the spec and anything added later are
// absent by construction rather than by anybody remembering. The one way that
// stops being true is somebody widening the list, which is why the list itself
// is checked and not only the archive.
//
// "Not shipped" is a check on what was built, never a statement of intent.
import asar from '@electron/asar';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { lstat, readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { validateManifest } from '../dist/extension-api/manifest.js';
import { grantIds, validateGrantRegister } from '../dist/extension-api/grants.js';
import { isProgramLimits, parseProgramRegister, programBinary } from '../dist/terminals/program-register.js';

// Where electron-builder leaves the unpacked application on each platform.
const CANDIDATES = [
  'out/mac-arm64/QSO Graph Desktop.app/Contents/Resources/app.asar',
  'out/mac/QSO Graph Desktop.app/Contents/Resources/app.asar',
  'out/linux-unpacked/resources/app.asar',
  'out/linux-arm64-unpacked/resources/app.asar',
  'out/win-unpacked/resources/app.asar',
  'out/win-arm64-unpacked/resources/app.asar'
].map(path => resolve(path));
const archive = CANDIDATES.find(path => existsSync(path)) ?? CANDIDATES[0];

// The library looks a file up by splitting on the platform's separator, so a
// "/" path is given back in the platform's form.
const extract = name => asar.extractFile(archive, name.replace(/^\//, '').split('/').join(sep));

const failures = [];
const notes = [];

let entries;
try {
  // In "/" form on every platform: on Windows the library answers with "\",
  // and every check below is written against "/".
  entries = asar.listPackage(archive).map(entry => entry.replaceAll('\\', '/'));
} catch (error) {
  console.error(`The packaged archive could not be read at ${archive}.`);
  console.error('Run `npm run package` first.');
  console.error(String(error instanceof Error ? error.message : error).slice(0, 200));
  process.exit(1);
}

// Not vacuous: the archive has to be the real one before its contents mean
// anything. A listing of nothing would otherwise pass every check below.
if (entries.length < 20 || !entries.some(entry => entry.endsWith('/main/main.js'))) {
  failures.push(`the archive listed ${entries.length} entries and no main process; this is not the packaged application`);
} else {
  notes.push(`the archive is the packaged application: ${entries.length} entries, with the main process among them`);
}

// --------------------------------------------------------------------------
// 1. The list is still a list.
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
const files = manifest.build?.files;
if (!Array.isArray(files) || files.length === 0) {
  failures.push('package.json has no build.files list, so everything in the repository would ship');
} else {
  // A pattern that reaches the whole repository turns the allowlist into a
  // denylist, and a denylist is a guess about what exists. `!`-prefixed
  // entries are refinements of something already named, which is fine.
  const sweeping = files.filter(entry => !entry.startsWith('!') && /^(\*\*|\.|\/)/.test(entry));
  if (sweeping.length > 0) {
    failures.push(`build.files sweeps the repository rather than naming paths: ${sweeping.join(', ')}`);
  }
  // Which top-level directories the list admits at all. A new one appearing
  // here is a deliberate act and should be read by somebody.
  const roots = [...new Set(files
    .filter(entry => !entry.startsWith('!'))
    .map(entry => entry.split('/')[0]))].sort();
  // NOTICE ships beside LICENSE: it is the attributions (QGD-REP-0005).
  // CHANGELOG.md is What's new (QGD-FRM-0016).
  const EXPECTED_ROOTS = ['CHANGELOG.md', 'LICENSE', 'NOTICE', 'data', 'dist', 'drizzle', 'package.json'];
  if (JSON.stringify(roots) !== JSON.stringify(EXPECTED_ROOTS)) {
    failures.push(`build.files admits ${roots.join(', ')}; this suite expects ${EXPECTED_ROOTS.join(', ')}. `
      + 'If the change is wanted, change it here too and say why in the commit.');
  } else {
    notes.push(`build.files is an allowlist of ${files.length} entr(ies), admitting only: ${roots.join(', ')}`);
  }
}

// --------------------------------------------------------------------------
// 2. Nothing from the development tree is in the archive.
const DEVELOPMENT_ONLY = ['tests', 'scripts', 'storybook', 'baselines', 'spec', 'hdbk', 'rvm', 'docs', 'proofs', 'report'];
// Anchored at the archive root, and node_modules excluded.
//
// Unanchored, this matched `/node_modules/pino/docs` and reported fifteen
// failures about a dependency shipping its own documentation — which is that
// dependency's business and not something this product controls. What is being
// checked is that none of *this repository's* development tree is in the
// archive, and all of it sits at the root.
const beforeTree = failures.length;
for (const directory of DEVELOPMENT_ONLY) {
  const found = entries.filter(entry => new RegExp(`^/?${directory}(/|$)`).test(entry));
  if (found.length > 0) failures.push(`the archive holds ${found.length} ${directory}/ path(s): ${found.slice(0, 3).join(', ')}`);
}
if (failures.length === beforeTree) {
  notes.push(`no path from any of ${DEVELOPMENT_ONLY.length} development-only directories is in the archive`);
}

// --------------------------------------------------------------------------
// 3. And nothing of them inside dist either.
//
// The file list is not enough on its own. An earlier version of this suite
// read dist/renderer/app.js alone and reported PASS while the archive carried
// four whole components as `sourcesContent` inside dist/renderer/app.js.map:
// Rollup drops the code from the bundle and keeps the source in the map. So
// every text entry under dist/ is read, maps included.
const MARKERS = ['sb-manager', 'storybook', '.stories.svelte', 'vitest', 'app-proofs'];
const scanned = [];
for (const entry of entries) {
  if (!/^\/?dist\//.test(entry)) continue;
  if (!/\.(js|cjs|mjs|map|json|html|css|svelte|ts)$/.test(entry)) continue;
  let text;
  try { text = extract(entry).toString('utf8'); } catch { continue; }
  scanned.push({ entry, text });
  const leaked = MARKERS.filter(marker => text.includes(marker));
  if (leaked.length > 0) failures.push(`${entry} names development-only material: ${leaked.join(', ')}`);
}
if (scanned.length === 0) failures.push('no dist entry in the archive could be read; this check saw nothing');
else notes.push(`${scanned.length} dist entr(ies) read, including every source map`);

// --------------------------------------------------------------------------
// 4. The PostgreSQL engine is gone, from the package as well as the source
// (QGD-HDBK-001 §13). Source deletion is not enough on its own: the compiler
// only adds to dist/, and build.files ships all of dist/, so a stale
// dist/engine/ from an earlier build could ship. The build now starts from an
// empty dist/ (scripts/clean-dist.mjs); this is the check that it did.
{
  const stale = entries.filter(entry => /^\/?dist\/engine(\/|$)/.test(entry)
    || /^\/?data\/postgres-build\.json$/.test(entry)
    || /^\/?node_modules\/pg(\/|$)/.test(entry));
  if (stale.length > 0) failures.push(`the archive still holds the PostgreSQL engine: ${stale.slice(0, 3).join(', ')}`);
  let resources = [];
  try {
    const { readdirSync } = await import('node:fs');
    resources = readdirSync(resolve(archive, '..'));
  } catch { failures.push('the Resources folder beside the archive could not be read; this check saw nothing'); }
  if (resources.includes('postgres')) failures.push('Resources/postgres is still bundled beside the application');
  // Electron's About panel is not used (About is Settings'
  // About card), so the icon it read from beside the archive no longer ships.
  if (resources.includes('icon.png')) failures.push('icon.png is still beside the archive, which nothing reads now that About is Settings\' About');
  // And what replaced it is there: the storage process and the SQL it applies.
  // And the US county data a Location is filled from (QGD-STN-0010).
  for (const wanted of ['dist/storage/storage-service.js', 'dist/storage/reference-worker.js',
    'drizzle/state/meta/_journal.json', 'drizzle/reference/meta/_journal.json', 'dist/reference/us-counties.json']) {
    if (!entries.some(entry => entry.replace(/^\//, '') === wanted)) failures.push(`${wanted} is not in the archive`);
  }
  if (stale.length === 0 && !resources.includes('postgres')) {
    notes.push('no PostgreSQL in the package: no dist/engine, no build register, no pg, no Resources/postgres; the storage process and its SQL are there');
  }
}

// QG Storage loads the grid addon from the unpacked native files.
const library = join('dist', 'native', 'library.node');
try {
  if (!asar.statFile(archive, library).unpacked || !(await lstat(join(`${archive}.unpacked`, library))).isFile()) {
    failures.push('library.node is not an unpacked native library');
  } else {
    notes.push('library.node is present and unpacked for QG Storage');
  }
} catch {
  failures.push('library.node is missing from the packaged application');
}

// QGD-PGM-0002 and QGD-PGM-0009: the native host and the pinned program
// ship, while the test executable and release archives stay out.
try {
  const program = parseProgramRegister(JSON.parse(extract('data/programs.json')));
  if (!isProgramLimits(JSON.parse(extract('data/program-limits.json')))) failures.push('packaged terminal limits are invalid');
  for (const wanted of ['dist/native/terminals.node', 'dist/terminals/terminals-service.js']) {
    if (!entries.includes(`/${wanted}`) && !entries.includes(wanted)) failures.push(`${wanted} is not in the archive`);
  }
  if (entries.some(entry => /qg-terminal-fixture|vendor\/programs/.test(entry))) {
    failures.push('a test program or raw program archive is present in app.asar');
  }
  const directory = join(dirname(archive), 'programs');
  const binary = programBinary(process.platform);
  const bundled = join(directory, binary);
  const files = await readdir(directory);
  if (files.length !== 1 || files[0] !== binary || !(await lstat(bundled)).isFile()) {
    failures.push('programs resources must hold only the bundled program');
  } else if (process.platform === 'linux') {
    const arch = basename(dirname(dirname(archive))).includes('arm64') || process.arch === 'arm64' ? 'arm64' : 'x64';
    const hash = bytes => createHash('sha256').update(bytes).digest('hex');
    const pinned = program.assets[`linux-${arch}`];
    const archiveHash = hash(await readFile(join('vendor', 'programs', pinned.file)));
    if (archiveHash !== pinned.sha256
      || hash(await readFile(bundled)) !== hash(await readFile(join('vendor', 'programs', `linux-${arch}`, binary)))) {
      failures.push('bundled qg-dxc differs from the pinned Linux release');
    }
  }
  notes.push(`checked the bundled program resources for ${binary}`);
} catch {
  failures.push('the bundled program, its resources directory or its register could not be checked');
}

// --------------------------------------------------------------------------
// 5. The built-in extensions ship in the package, which is what makes them
// official (QGD-APP-0017), with the host that runs them (QGD-APP-0015), and
// nothing of their tests does.
{
  const relative = entries.map(entry => entry.replace(/^\//, ''));
  for (const wanted of ['dist/extension-host/host.js', 'dist/extensions/conditions/manifest.json', 'dist/extensions/conditions/main.js', 'dist/extensions/pota/manifest.json', 'dist/extensions/pota/main.js']) {
    if (!relative.includes(wanted)) failures.push(`${wanted} is not in the archive`);
  }
  const tests = relative.filter(entry => /^dist\/extensions\/.*\.test\.js$/.test(entry));
  if (tests.length > 0) failures.push(`an extension's tests are in the archive: ${tests.slice(0, 3).join(', ')}`);
  // Read and checked as the product checks it when it loads, against the
  // grant register shipped beside it: a manifest that is there but cannot load
  // is no better than a missing one.
  // Each built-in extension that fetches: Conditions and Parks On the Air,
  // their own extensions since 2026-10-23.
  let loadable = 0;
  for (const id of ['conditions', 'pota']) {
    try {
      const manifest = validateManifest(JSON.parse(extract(`dist/extensions/${id}/manifest.json`).toString('utf8')),
        grantIds(validateGrantRegister(JSON.parse(extract('data/extension-grants.json').toString('utf8')))));
      if (manifest.main !== 'main.js') failures.push(`${id}'s packaged manifest does not name the main.js shipped beside it`);
      else loadable += 1;
    } catch (error) {
      failures.push(`${id}'s packaged manifest would not load: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (loadable === 2 && tests.length === 0) notes.push('Conditions and Parks On the Air ship in the package with the extension host, their manifests load, and none of their tests do');
}

// --------------------------------------------------------------------------
// 6. The control for the control: the bundle has to hold the shell's own
// words, or a bundle that failed to build would look clean.
let bundle;
try {
  bundle = extract('dist/renderer/app.js').toString('utf8');
} catch {
  failures.push('dist/renderer/app.js is not in the archive');
}
if (bundle) {
  const expected = ['Callsigns', 'Settings'];
  const missing = expected.filter(word => !bundle.includes(word));
  if (missing.length > 0) failures.push(`the bundle is missing the shell's own words (${missing.join(', ')}); this check would pass on an empty bundle`);
  else notes.push(`the bundle holds the shell's own words, so an absent marker means absent (${(bundle.length / 1024).toFixed(0)} kB)`);
}

if (failures.length > 0) {
  console.error('The packaged application carries something it should not, or its file list no longer bounds it.');
  for (const failure of failures) console.error(`  ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`Package contents: ${notes.length} checks on the packaged artifact: PASS`);
  for (const note of notes) console.log(`  ${note}`);
}
