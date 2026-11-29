// SPDX-License-Identifier: GPL-3.0-or-later
// P15's window cases, with no extensions and an empty home for qg-dxc.
import { _electron as electron, expect as testExpect } from '@playwright/test';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { cargoPath, rustcPath } from './cargo-path.mjs';
import { assertNoVisibleWindow } from './no-visible-window.mjs';
import { expectDomColors, expectWebglColors, loseWebglContext, preserveWebglPixels } from './terminal-colors.mjs';
import { listProcesses } from './platform-process.mjs';
import { readRunRecord } from '../dist/main/process-run.js';
import { sameProcess, systemProcessTable } from '../dist/main/process-platform.js';

const expect = testExpect.configure({ timeout: 10_000 });

const executablePath = createRequire(import.meta.url)('electron');
const windows = process.platform === 'win32';
const linux = process.platform === 'linux';
const { scrollback } = JSON.parse(await readFile('data/program-limits.json', 'utf8'));
const binary = windows ? 'qg-terminal-fixture.exe' : 'qg-terminal-fixture';
const platform = `${process.platform === 'darwin' ? 'mac' : windows ? 'win' : 'linux'}-${process.arch}`;
const directory = await mkdtemp(join(tmpdir(), 'qg-terminal-panel-'));
const cwd = join(directory, 'app');
const home = join(directory, 'home');
const profile = join(directory, 'profile');
const userData = join(directory, 'chromium');
const saved = join(userData, 'settings.json');
const fixtures = join('packages', 'terminals-core', 'target', 'release', 'examples');
const fixturePath = join(cwd, fixtures, binary);
const table = systemProcessTable();
await mkdir('report', { recursive: true });
const diagnostics = await mkdtemp(resolve('report', 'terminal-panel-'));
const stderrFile = join(diagnostics, 'fixture.stderr');
const traceFile = join(diagnostics, 'ipc.jsonl');
await writeFile(stderrFile, '');
await writeFile(traceFile, '');
let app;

async function fixtureIdentity() {
  // By file name: on Windows the program may be started from the temp folder's
  // short 8.3 name (RUNNER~1) while realpath gives the long one, so a whole
  // path does not match. The journal check below proves it is the run's child.
  const child = listProcesses().find(entry => entry.command.toLowerCase().includes(binary.toLowerCase()));
  if (!child) return;
  const journal = readRunRecord(JSON.parse(await readFile(join(userData, 'process-run.json'), 'utf8')));
  return journal?.children.find(entry => entry.pid === child.pid && entry.parent.pid === child.ppid);
}
const exists = identity => table.read().some(row => sameProcess(row, identity));

async function launch(webgl = false) {
  // The original panel checks observe DOM rows. Exercise that path with
  // WebGL unavailable. Use Mesa's Vulkan driver on Linux test runners,
  // which have no hardware GPU, for the canvas and context-loss checks.
  const args = webgl
    ? (linux ? ['--use-gl=angle', '--use-angle=vulkan', '--ignore-gpu-blocklist'] : [])
    : ['--disable-webgl'];
  app = await electron.launch({ executablePath, args: [...args, '.'], cwd, timeout: 30_000, env: {
    ...process.env, LANG: 'C', LC_ALL: 'C', QG_DESKTOP_TERMINAL_REPORT: diagnostics, QG_DESKTOP_TERMINALS_TEST: '1', QG_DESKTOP_TERMINALS_TEST_HOME: home, QG_DESKTOP_EXTENSION_DIRS: '', QG_DESKTOP_TERMINAL_SENTINEL: 'not-for-the-program',
    QG_DESKTOP_PROFILE_DIR: profile, QG_DESKTOP_USER_DATA_DIR: userData, QG_DESKTOP_LOG_DIR: join(directory, 'logs'),
    HOME: home, XDG_CONFIG_HOME: home,
    ...(windows ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {})
  } });
  const page = await app.firstWindow();
  await assertNoVisibleWindow(app, page, 'terminal-panel');
  return page;
}

function renderedGrid(rows) {
  return rows.evaluate(node => {
    // xterm's DOM renderer rounds its screen width to whole CSS pixels.
    // Measure its monospace cell using the painted row's font.
    const row = node.firstElementChild;
    const style = getComputedStyle(row);
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    ctx.font = style.fontSize + ' ' + style.fontFamily;
    return { cols: Math.round(parseFloat(style.width) / ctx.measureText('W').width), rows: node.childElementCount };
  });
}

async function drawColors(keys) {
  await expect(keys).toBeEditable();
  await keys.focus();
  await keys.pressSequentially('colors');
  await keys.press('Enter');
}

const gridText = ({ cols, rows }) => `${cols}x${rows}`;

async function appearanceSwitch(page) {
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('tab', { name: 'General', exact: true }).click();
  return page.getByRole('region', { name: 'Appearance' }).getByRole('switch', { name: 'Screen reader support' });
}

async function checkAcceleratedColors() {
  const page = await launch(true);
  await preserveWebglPixels(page);
  await page.getByRole('button', { name: 'Show panel', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Desktop panel' });
  await panel.getByRole('tab', { name: 'Terminals' }).click();
  await panel.getByRole('button', { name: 'Start Terminal test program', exact: true }).click();
  const screen = panel.getByRole('group', { name: 'Terminal test program' });
  await drawColors(screen.locator('textarea.xterm-helper-textarea'));
  await expectWebglColors(screen);
  const accessible = screen.locator('.xterm-accessibility-tree');
  const screenReader = linux || await accessible.count() > 0;
  if (screenReader) await expect(accessible).toContainText('HHHH MMMM EEEE WWWW');
  await loseWebglContext(screen);
  await expectDomColors(screen);
  if (screenReader) await expect(accessible).toContainText('HHHH MMMM EEEE WWWW');
}

async function flood(screen, keys, rows) {
  const mode = await screen.locator('.xterm-accessibility').count() ? 'on' : 'off';
  await keys.focus();
  await keys.pressSequentially('flood');
  await rows.evaluate(node => {
    delete node.dataset.qgFloodMs;
    const start = performance.now();
    const paint = new MutationObserver(() => {
      if (!node.textContent.includes('QG flood complete')) return;
      node.dataset.qgFloodMs = String(Math.round(performance.now() - start));
      paint.disconnect();
    });
    paint.observe(node, { childList: true, characterData: true, subtree: true });
  });
  await keys.press('Enter');
  try {
    await expect(rows).toContainText('QG flood complete', { timeout: 30_000 });
  } finally {
    const ms = await rows.getAttribute('data-qg-flood-ms');
    console.log(`Terminal flood (screen reader ${mode}): ${ms === null ? 'completion not drawn within 30,000 ms' : `${ms} ms to draw`}.`);
  }
}

async function expectBoundedScrollback(screen, rows) {
  const viewportRows = await rows.locator(':scope > div').count();
  expect(viewportRows).toBeGreaterThan(0);
  // xterm reports the size of the actual buffer, including the viewport,
  // through the accessibility tree. The flood fills the configured history.
  await expect(screen.locator('.xterm-accessibility-tree [role="listitem"]').first())
    .toHaveAttribute('aria-setsize', String(scrollback + viewportRows));
}

async function contestRate(rows, keys) {
  await rows.evaluate(node => {
    window.qgPacedDraws = [];
    const paint = new MutationObserver(() => {
      const drawn = Number([...node.textContent.matchAll(/QG paced (\d{4}) -{31}/g)].at(-1)?.[1]);
      if (drawn && drawn !== window.qgPacedDraws.at(-1)?.drawn) window.qgPacedDraws.push({ drawn, at: Date.now() });
      if (node.textContent.includes('QG paced complete')) paint.disconnect();
    });
    paint.observe(node, { childList: true, characterData: true, subtree: true });
  });
  await keys.focus();
  await keys.pressSequentially('pace');
  await keys.press('Enter');
  await expect(rows).toContainText('QG paced complete', { timeout: 35_000 });
  await expect(rows).toContainText('QG paced 4500');
  const progress = await readFile(join(home, 'qg-terminal-paced-progress'), 'utf8');
  const writes = progress.trimEnd().split('\n').map(line => line.split(' ').map(Number));
  expect(writes).toHaveLength(4500);
  expect(writes.every(([line, at], index) => line === index + 1 && Number.isSafeInteger(at))).toBe(true);
  const duration = writes.at(-1)[1] - writes[0][1];
  expect(duration).toBeGreaterThanOrEqual(29_900);
  expect(duration).toBeLessThanOrEqual(31_000);

  // Compare at actual DOM paints. Even a window with infrequent compositor
  // frames must draw current lines when it paints. Sample while the writer
  // is still active so a final drain cannot conceal a backlog.
  const draws = await rows.page().evaluate(() => window.qgPacedDraws);
  const first = draws.find(({ at }) => at >= writes[149][1] && at < writes[449][1]);
  const last = draws.findLast(({ at }) => at >= writes[4199][1] && at < writes[4499][1]);
  expect(first, 'a draw during the first three seconds').toBeDefined();
  expect(last, 'a draw in the last two seconds while the writer is active').toBeDefined();
  const writtenAt = at => writes.findLast(([ , time]) => time <= at)[0];
  const startLag = writtenAt(first.at) - first.drawn;
  const endLag = writtenAt(last.at) - last.drawn;
  console.log(`Terminal contest rate: 4,500 lines in ${duration} ms, early lag ${startLag} lines, end lag ${endLag} lines, line 4500 drawn.`);
  expect(startLag).toBeLessThanOrEqual(10);
  expect(endLag).toBeLessThanOrEqual(10);
  expect(endLag - startLag).toBeLessThanOrEqual(5);
}

try {
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(userData, { recursive: true });
  await cp('dist', join(cwd, 'dist'), { recursive: true,
    filter: source => resolve(source) !== resolve('dist/extensions') });
  for (const entry of ['data', 'drizzle', 'package.json']) await cp(entry, join(cwd, entry), { recursive: true });
  await mkdir(join(cwd, fixtures), { recursive: true });
  const fixtureEnv = { stdio: 'inherit', env: { ...process.env, QG_FIXTURE_STDERR: stderrFile, QG_FIXTURE_HOME: home } };
  const fixture = windows
    ? spawnSync(await cargoPath(), ['build', '--offline', '--locked', '--release', '--no-default-features',
      '--manifest-path', 'packages/terminals-core/Cargo.toml', '--target-dir', join(directory, 'target'),
      '--example', 'qg-terminal-fixture'], fixtureEnv)
    : spawnSync(await rustcPath(), ['--edition=2024', 'packages/terminals-core/examples/qg-terminal-fixture.rs',
      '-o', fixturePath], fixtureEnv);
  if (fixture.status !== 0) throw new Error('The test terminal program did not build.');
  if (windows) await cp(join(directory, 'target', 'release', 'examples', binary), fixturePath);
  await cp(join('vendor', 'programs', platform), join(cwd, 'vendor', 'programs', platform), { recursive: true });
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), windows ? 'junction' : 'dir');

  const page = await launch();
  const screenReader = await appearanceSwitch(page);
  if (linux) {
    await expect(screenReader).toBeVisible();
    await expect(screenReader).not.toBeChecked();
  } else {
    await expect(screenReader).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Home', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Desktop panel' });
  const controller = panel.getByRole('complementary', { name: 'Terminal controller' });
  const shortcut = process.platform === 'darwin' ? 'Meta+j' : 'Control+j';
  await page.getByRole('button', { name: 'Show panel', exact: true }).click();
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('tab', { name: 'Terminals' })).toBeFocused();
  await expect(controller).toContainText('Reverse Beacon Network');
  await panel.getByRole('tab', { name: 'Problems' }).click();
  await expect(panel.getByRole('tabpanel', { name: 'Problems' })).toContainText('dropped no messages');
  await panel.getByRole('tab', { name: 'Ports' }).click();
  await expect(panel.getByRole('tabpanel', { name: 'Ports' })).toContainText('listening on no ports');
  const handle = panel.getByRole('slider', { name: 'Panel height' });
  await handle.focus();
  const original = await handle.getAttribute('aria-valuenow');
  await handle.press('ArrowUp');
  await expect(handle).not.toHaveAttribute('aria-valuenow', original);
  const layoutHeight = await handle.getAttribute('aria-valuenow');
  await panel.getByRole('button', { name: 'Maximize panel' }).click();
  await expect(page.getByRole('main')).toBeHidden();
  await panel.getByRole('button', { name: 'Restore panel' }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await panel.getByRole('tab', { name: 'Terminals' }).click();
  const intercepted = await page.evaluate(() => {
    window.qgTerminalSideEffects = { links: 0, copies: 0 };
    window.open = () => { window.qgTerminalSideEffects.links++; return null; };
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: () => { window.qgTerminalSideEffects.copies++; return Promise.resolve(); },
      write: () => { window.qgTerminalSideEffects.copies++; return Promise.resolve(); }
    } });
    return window.qgTerminalSideEffects;
  });
  expect(intercepted).toEqual({ links: 0, copies: 0 });
  await panel.getByRole('button', { name: 'Start Terminal test program' }).click();
  const screen = panel.getByRole('group', { name: 'Terminal test program' });
  const rows = screen.locator('.xterm-rows');
  if (windows) {
    await expect.poll(async () => (await readFile(traceFile, 'utf8')).includes('"type":"start"')).toBe(true);
    const start = JSON.parse((await readFile(traceFile, 'utf8')).split('\n')[0]);
    expect(start.type).toBe('start');
    const grid = await renderedGrid(rows);
    expect({ cols: start.cols, rows: start.rows }).toEqual(grid);
    await expect.poll(() => readFile(join(home, 'qg-terminal-start-size'), 'utf8').catch(() => '')).toBe(gridText(grid));
  }
  await expect(rows).toContainText('QG fixture ready');
  await expect(rows).toContainText('arg tui');
  await expect(rows).toContainText('env TERM=xterm-256color');
  await expect(rows).toContainText('env COLORTERM=truecolor');
  await expect(rows).not.toContainText('QG_DESKTOP_TERMINAL_SENTINEL');
  await expect(rows).toContainText('QG sample link');
  await expect(rows).not.toContainText('Refused title');
  await expect.poll(() => page.title()).not.toMatch(/Refused title/);
  const linkText = rows.getByText('QG sample link', { exact: true });
  const linkBox = await linkText.boundingBox();
  expect(linkBox, 'the link text must have been drawn').not.toBeNull();
  const linkX = linkBox.x + linkBox.width / 2;
  const linkY = linkBox.y + linkBox.height / 2;
  await page.mouse.move(linkX, linkY);
  await expect.poll(() => screen.locator('.xterm').evaluate(node => node.classList.contains('xterm-cursor-pointer'))).toBe(false);
  await page.mouse.click(linkX, linkY);
  expect(await page.evaluate(() => window.qgTerminalSideEffects)).toEqual({ links: 0, copies: 0 });

  const keys = screen.locator('textarea.xterm-helper-textarea');
  if (windows) {
    // Check the child's size after the hostile resize, before any user action
    // changes panel geometry and could mask a missed correction.
    await keys.focus();
    await keys.pressSequentially('size');
    await keys.press('Enter');
    await expect(rows).toContainText('QG console size ' + gridText(await renderedGrid(rows)));
  }
  await page.keyboard.press(shortcut);
  await expect(panel).toBeHidden();
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press(shortcut);
  await expect(rows).toContainText('QG fixture ready');
  if (windows) {
    const initial = await renderedGrid(rows);
    await panel.getByRole('button', { name: 'Maximize panel' }).click();
    await expect.poll(async () => (await renderedGrid(rows)).rows).toBeGreaterThan(initial.rows);
    const grid = await renderedGrid(rows);
    await expect.poll(async () => (await readFile(traceFile, 'utf8')).trimEnd().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.type === 'resize').at(-1)).toMatchObject(grid);
    await keys.focus();
    await keys.pressSequentially('keys');
    await keys.press('Enter');
    await expect(rows).toContainText('QG keys ready ' + gridText(grid));
    for (const key of ['Shift+KeyM', 'Shift+KeyW', 'q', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) await keys.press(key);
    await expect(rows).toContainText('QG keys received');
    await panel.getByRole('button', { name: 'Restore panel' }).click();
    await expect.poll(() => renderedGrid(rows)).toEqual(initial);
  }
  await drawColors(keys);
  await expectDomColors(screen);
  if (linux) {
    await expect(screen.locator('.xterm-accessibility')).toHaveCount(0);
    await contestRate(rows, keys);
  }
  await flood(screen, keys, rows);
  if (linux) {
    await (await appearanceSwitch(page)).check();
    await expect.poll(async () => JSON.parse(await readFile(saved, 'utf8')).screenReaderSupport).toBe(true);
    await expect(screen.locator('.xterm-accessibility')).toHaveCount(1);
    await expectBoundedScrollback(screen, rows);
    await keys.pressSequentially('exit');
    await keys.press('Enter');
    await expect(controller).toContainText('Exited with status 0.');
    await controller.getByRole('button', { name: 'Start again: Terminal test program' }).click();
    await expect(rows).toContainText('QG fixture ready');
    await flood(screen, keys, rows);
    await expectBoundedScrollback(screen, rows);
  } else if (await screen.locator('.xterm-accessibility').count()) {
    await expectBoundedScrollback(screen, rows);
  }
  await keys.pressSequentially('exit');
  await keys.press('Enter');
  await expect(controller).toContainText('Exited with status 0.');
  await expect(rows).toContainText('QG flood complete');

  await controller.getByRole('button', { name: 'Start QG DX Cluster' }).click();
  const dx = panel.getByRole('group', { name: 'QG DX Cluster' });
  await expect(dx.locator('.xterm-rows')).toContainText('no sources file');
  await expect(dx.locator('.xterm-rows')).toContainText('Create it as described');
  await expect(controller).toContainText('Exited with status', { timeout: 10_000 });
  await controller.getByRole('button', { name: 'Show Terminal test program beside the current terminal' }).click();
  await expect(dx).toBeVisible();
  await expect(screen).toBeVisible();
  await controller.getByRole('button', { name: 'Rename QG DX Cluster' }).click();
  await controller.getByLabel('Terminal name').fill('My spots');
  await controller.getByRole('button', { name: 'Save name' }).click();
  await controller.getByRole('button', { name: 'Start again: Terminal test program' }).click();
  await expect(screen.locator('.xterm-rows')).toContainText('QG fixture ready');
  await expect.poll(async () => Boolean(await fixtureIdentity())).toBe(true);
  const first = await fixtureIdentity();
  const knownBeforeCrash = table.read();
  table.end(first.parent);
  await expect(controller).toContainText('The terminal service stopped.');
  await expect.poll(() => exists(first)).toBe(false);
  await expect.poll(async () => {
    const journal = readRunRecord(JSON.parse(await readFile(join(userData, 'process-run.json'), 'utf8')));
    return Boolean(journal?.children.some(proc => proc.parent.pid === journal.root.pid
      && !sameProcess(proc, first.parent) && !knownBeforeCrash.some(old => sameProcess(old, proc)) && exists(proc)));
  }).toBe(true);

  await controller.getByRole('button', { name: 'Start again: Terminal test program' }).click();
  await expect(screen.locator('.xterm-rows')).toContainText('QG fixture ready');
  await controller.getByRole('button', { name: 'Close Terminal test program' }).click();
  await expect(page.getByRole('dialog', { name: 'Close this terminal?' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(controller).toContainText('Running');
  await expect.poll(async () => Boolean(await fixtureIdentity())).toBe(true);
  const last = await fixtureIdentity();
  await panel.getByRole('tab', { name: 'Ports' }).click();
  await expect.poll(async () => JSON.parse(await readFile(saved, 'utf8')).panel.layout.tab).toBe('ports');
  await app.close();
  await expect.poll(() => exists(last)).toBe(false);

  const restored = await launch();
  if (linux) await expect(await appearanceSwitch(restored)).toBeChecked();
  await restored.getByRole('button', { name: 'Show panel', exact: true }).click();
  await expect(restored.getByRole('tab', { name: 'Ports' })).toHaveAttribute('aria-selected', 'true');
  await expect(restored.getByRole('slider', { name: 'Panel height' })).toHaveAttribute('aria-valuenow', layoutHeight);
  await restored.getByRole('tab', { name: 'Terminals' }).click();
  const restoredPanel = restored.getByRole('region', { name: 'Desktop panel' });
  const readLayout = async () => JSON.parse(await readFile(saved, 'utf8')).panel.layout;
  const operatorLayout = { tab: 'terminals', height: Number(layoutHeight) };
  await expect.poll(readLayout).toEqual(operatorLayout);
  const panelHeight = () => restoredPanel.evaluate(element => element.getBoundingClientRect().height);
  const beforeStart = await panelHeight();
  await expect(restored.getByRole('button', { name: 'Start again: My spots' })).toBeVisible();
  await expect(restored.getByRole('group', { name: 'My spots' }).locator('.xterm-rows')).not.toContainText('no sources file');
  // With a sources file, qg-dxc draws its full screen, and its screen library
  // asks the terminal for the cursor position first: an unanswered query
  // ended it with "The cursor position could not be read". The node is a
  // loopback port nothing listens on, so nothing leaves this computer.
  await mkdir(join(home, 'qso-graph'), { recursive: true });
  await writeFile(join(home, 'qso-graph', 'dxcluster-sources.json'), JSON.stringify({
    version: 1, call: 'Q1ABC',
    sources: [{ name: 'Loopback test node', node: '127.0.0.1:9', selected: true }]
  }));
  await restored.getByRole('button', { name: 'Start again: My spots' }).click();
  const spots = restored.getByRole('group', { name: 'My spots' });
  await expect.poll(panelHeight).toBeGreaterThan(beforeStart);
  await expect(spots.locator('.xterm-rows')).toContainText('Loopback test node');
  await spots.locator('.xterm-screen').click();
  await restored.keyboard.press('Enter');
  await expect(spots.locator('.xterm-rows')).toContainText('QG DX Cluster');
  await expect(spots.locator('.xterm-rows')).not.toContainText('cursor position');
  await restored.keyboard.press('q');
  await expect(restored.getByRole('complementary', { name: 'Terminal controller' })).toContainText('Exited with status');
  expect(await readLayout()).toEqual(operatorLayout);
  await restoredPanel.getByRole('button', { name: 'Restore panel' }).click();
  await expect.poll(panelHeight).toBe(beforeStart);
  const reopened = restored.getByRole('complementary', { name: 'Terminal controller' });
  const add = reopened.getByRole('button', { name: 'Start Terminal test program', exact: true });
  for (let i = 0; i < 3; i++) await add.click();
  await expect(add).toBeDisabled();
  const closeFixture = reopened.getByRole('button', { name: 'Close Terminal test program', exact: true });
  await expect(closeFixture).toHaveCount(3);
  await closeFixture.first().click();
  await restored.getByRole('dialog', { name: 'Close this terminal?' }).getByRole('button', { name: 'Close terminal' }).click();
  await expect(closeFixture).toHaveCount(2);
  await expect(add).toBeEnabled();
  await app.close();

  await checkAcceleratedColors();
  await app.close();
  app = undefined;
  const trace = (await readFile(traceFile, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
  for (const type of ['start', 'resize', 'started', 'output', 'ack', 'exit']) expect(trace.some(event => event.type === type)).toBe(true);
  const firstStart = trace.find(event => event.type === 'start');
  const raw = await readFile(join(diagnostics, `${firstStart.id}-${firstStart.run}.hex`), 'utf8');
  const totalBytes = trace.filter(event => event.type === 'output' && event.id === firstStart.id && event.run === firstStart.run)
    .reduce((sum, event) => sum + event.length, 0);
  expect(raw).toMatch(/^(?:[0-9a-f]{2})+$/);
  expect(raw.length).toBe(Math.min(4096, totalBytes) * 2);
  expect(await readFile(stderrFile, 'utf8')).toContain('QG fixture started');
} catch (error) {
  // A failure before the fixture started has no PTY bytes. Keep that explicit.
  if (!(await readdir(diagnostics)).some(file => file.endsWith('.hex'))) {
    await writeFile(join(diagnostics, 'no-fixture-output.hex'), '');
  }
  console.error(`Terminal fixture diagnostics: ${diagnostics}`);
  throw error;
} finally {
  await app?.close().catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
}
await rm(diagnostics, { recursive: true });
console.log('Terminal panel: layout, keyboard, bounds, display refusals, WebGL and DOM colors, fixture and bundled QG DX Cluster verified.');
