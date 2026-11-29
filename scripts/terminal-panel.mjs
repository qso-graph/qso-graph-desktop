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
import { expectDomColors, expectWebglColors, loseWebglContext, preserveWebglPixels, webglCanvas } from './terminal-colors.mjs';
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

async function launch({ disableWebgl = false } = {}) {
  // Linux CI uses Mesa's Vulkan driver for WebGL without a hardware GPU.
  // The DOM renderer is forced through the test-only setting, not Chromium's
  // --disable-webgl, which macOS and Windows do not honour alike.
  const args = linux && !disableWebgl ? ['--use-gl=angle', '--use-angle=vulkan', '--ignore-gpu-blocklist'] : [];
  app = await electron.launch({ executablePath, args: [...args, '.'], cwd, timeout: 30_000, env: {
    ...process.env, LANG: 'C', LC_ALL: 'C', QG_DESKTOP_TERMINAL_REPORT: diagnostics, QG_DESKTOP_TERMINALS_TEST: '1', QG_DESKTOP_TERMINALS_TEST_HOME: home, QG_DESKTOP_TERMINALS_TEST_DOM: disableWebgl ? '1' : '0', QG_DESKTOP_EXTENSION_DIRS: '', QG_DESKTOP_TERMINAL_SENTINEL: 'not-for-the-program',
    QG_DESKTOP_PROFILE_DIR: profile, QG_DESKTOP_USER_DATA_DIR: userData, QG_DESKTOP_LOG_DIR: join(directory, 'logs'),
    HOME: home, XDG_CONFIG_HOME: home,
    ...(windows ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {})
  } });
  const page = await app.firstWindow();
  await assertNoVisibleWindow(app, page, 'terminal-panel');
  return page;
}

const terminalHost = screen => screen.locator('.terminal-host');
const readVisibleText = screen => terminalHost(screen).evaluate(node => node.qgTerminalVisibleText());
const expectVisibleText = (screen, message, timeout = 10_000) =>
  expect.poll(() => readVisibleText(screen), { message, timeout });
const rendererUsed = async screen => await webglCanvas(screen).count() ? 'WebGL' : 'DOM';

function renderedGrid(screen) {
  return screen.locator('.xterm-screen').evaluate(node => {
    // Measure the rendered surface and its cells independently of the grid
    // reported in the start/resize IPC. WebGL floors the device cell width.
    const canvas = node.querySelector(':scope > canvas:not([class])');
    const ctx = new OffscreenCanvas(1, 1).getContext('2d');
    ctx.font = '13px monospace';
    const char = ctx.measureText('W');
    const cellHeight = Math.ceil((char.fontBoundingBoxAscent + char.fontBoundingBoxDescent) * devicePixelRatio);
    return canvas
      ? { cols: Math.round(canvas.width / Math.floor(char.width * devicePixelRatio)), rows: Math.round(canvas.height / cellHeight) }
      : { cols: Math.round(node.clientWidth / char.width), rows: Math.round(node.clientHeight * devicePixelRatio / cellHeight) };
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

async function expectColorText(screen, accessible) {
  const swatches = 'HHHH MMMM EEEE WWWW';
  await expectVisibleText(screen, 'The viewport contains the color swatches').toContain(swatches);
  // Check that screen-reader users get the same row that is in the viewport.
  if (accessible) {
    const firstRow = (await readVisibleText(screen)).split('\n')[0];
    expect(firstRow).toBe(swatches);
    await expect(accessible).toContainText(firstRow);
  }
}

async function checkColors({ disableWebgl }) {
  const page = await launch({ disableWebgl });
  if (!disableWebgl) await preserveWebglPixels(page);
  await page.getByRole('button', { name: 'Show panel', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Desktop panel' });
  await panel.getByRole('tab', { name: 'Terminals' }).click();
  await panel.getByRole('button', { name: 'Start Terminal test program', exact: true }).click();
  const screen = panel.getByRole('group', { name: 'Terminal test program' });
  await expectVisibleText(screen, 'The color fixture is ready in the viewport').toContain('QG fixture ready');
  await drawColors(screen.locator('textarea.xterm-helper-textarea'));
  if (disableWebgl) {
    await expectDomColors(screen);
    console.log('Terminal colors (WebGL disabled): DOM CSS.');
    return;
  }

  await expectWebglColors(screen);
  console.log('Terminal colors: WebGL pixels.');
  const accessible = screen.locator('.xterm-accessibility-tree');
  const screenReader = linux || await accessible.count() > 0;
  await expectColorText(screen, screenReader ? accessible : undefined);
  const afterLoss = await loseWebglContext(screen);
  if (afterLoss === 'dom') {
    await expectDomColors(screen);
    console.log('Terminal colors (WebGL context lost, not restored): DOM CSS.');
  } else {
    await expectWebglColors(screen);
    console.log('Terminal colors (WebGL context lost and restored): WebGL pixels.');
  }
  await expectColorText(screen, screenReader ? accessible : undefined);
}

async function flood(screen, keys) {
  const mode = await screen.locator('.xterm-accessibility').count() ? 'on' : 'off';
  const renderer = await rendererUsed(screen);
  const host = terminalHost(screen);
  await keys.focus();
  await keys.pressSequentially('flood');
  await host.evaluate(node => {
    delete node.dataset.qgFloodMs;
    const start = performance.now();
    const paint = () => {
      if (!node.qgTerminalVisibleText().includes('QG flood complete')) return;
      node.dataset.qgFloodMs = String(Math.round(performance.now() - start));
      node.removeEventListener('qg-terminal-render', paint);
    };
    node.addEventListener('qg-terminal-render', paint);
  });
  await keys.press('Enter');
  try {
    await expect(host).toHaveAttribute('data-qg-flood-ms', /^\d+$/, { timeout: 30_000 });
  } finally {
    const ms = await host.getAttribute('data-qg-flood-ms');
    console.log(`Terminal flood (${renderer}, screen reader ${mode}): ${ms === null ? 'completion not drawn within 30,000 ms' : `${ms} ms to draw`}.`);
  }
}

async function expectBoundedScrollback(screen) {
  const { rows: viewportRows } = await renderedGrid(screen);
  expect(viewportRows).toBeGreaterThan(0);
  // xterm reports the size of the actual buffer, including the viewport,
  // through the accessibility tree. The flood fills the configured history.
  await expect(screen.locator('.xterm-accessibility-tree [role="listitem"]').first())
    .toHaveAttribute('aria-setsize', String(scrollback + viewportRows));
}

async function contestRate(screen, keys) {
  const renderer = await rendererUsed(screen);
  await terminalHost(screen).evaluate(node => {
    window.qgPacedDraws = [];
    const paint = () => {
      const text = node.qgTerminalVisibleText();
      const drawn = Number([...text.matchAll(/QG paced (\d{4}) -{31}/g)].at(-1)?.[1]);
      if (drawn && drawn !== window.qgPacedDraws.at(-1)?.drawn) window.qgPacedDraws.push({ drawn, at: Date.now() });
      if (text.includes('QG paced complete')) node.removeEventListener('qg-terminal-render', paint);
    };
    node.addEventListener('qg-terminal-render', paint);
  });
  await keys.focus();
  await keys.pressSequentially('pace');
  await keys.press('Enter');
  await expectVisibleText(screen, 'Paced output completes in the viewport', 35_000).toContain('QG paced complete');
  await expectVisibleText(screen, 'Paced line 4500 is visible').toContain('QG paced 4500');
  const progress = await readFile(join(home, 'qg-terminal-paced-progress'), 'utf8');
  const writes = progress.trimEnd().split('\n').map(line => line.split(' ').map(Number));
  expect(writes).toHaveLength(4500);
  expect(writes.every(([line, at], index) => line === index + 1 && Number.isSafeInteger(at))).toBe(true);
  const duration = writes.at(-1)[1] - writes[0][1];
  expect(duration).toBeGreaterThanOrEqual(29_900);
  expect(duration).toBeLessThanOrEqual(31_000);

  // Compare after xterm draws. Even a window with infrequent compositor
  // frames must draw current lines when it paints. Sample while the writer
  // is still active so a final drain cannot conceal a backlog.
  const draws = () => screen.page().evaluate(() => window.qgPacedDraws);
  await expect.poll(async () => (await draws()).at(-1)?.drawn, { message: 'Line 4500 was drawn' }).toBe(4500);
  const samples = await draws();
  const first = samples.find(({ at }) => at >= writes[149][1] && at < writes[449][1]);
  const last = samples.findLast(({ at }) => at >= writes[4199][1] && at < writes[4499][1]);
  expect(first, 'a draw during the first three seconds').toBeDefined();
  expect(last, 'a draw in the last two seconds while the writer is active').toBeDefined();
  const writtenAt = at => writes.findLast(([ , time]) => time <= at)[0];
  const startLag = writtenAt(first.at) - first.drawn;
  const endLag = writtenAt(last.at) - last.drawn;
  console.log(`Terminal contest rate (${renderer}): 4,500 lines in ${duration} ms, early lag ${startLag} lines, end lag ${endLag} lines, line 4500 drawn.`);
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
  const fixtureText = expectVisibleText(screen, 'Fixture text in the terminal viewport');
  await fixtureText.toContain('QG fixture ready');
  console.log(`Terminal viewport text: ${await rendererUsed(screen)}.`);
  if (windows) {
    await expect.poll(async () => (await readFile(traceFile, 'utf8')).includes('"type":"start"')).toBe(true);
    const start = JSON.parse((await readFile(traceFile, 'utf8')).split('\n')[0]);
    expect(start.type).toBe('start');
    const grid = await renderedGrid(screen);
    expect({ cols: start.cols, rows: start.rows }).toEqual(grid);
    await expect.poll(() => readFile(join(home, 'qg-terminal-start-size'), 'utf8').catch(() => '')).toBe(gridText(grid));
  }
  await fixtureText.toContain('arg tui');
  await fixtureText.toContain('env TERM=xterm-256color');
  await fixtureText.toContain('env COLORTERM=truecolor');
  await fixtureText.not.toContain('QG_DESKTOP_TERMINAL_SENTINEL');
  const sampleLink = 'QG sample link';
  await fixtureText.toContain(sampleLink);
  await fixtureText.not.toContain('Refused title');
  await expect.poll(() => page.title()).not.toMatch(/Refused title/);
  const lines = (await readVisibleText(screen)).split('\n');
  const linkRow = lines.findIndex(line => line.includes(sampleLink));
  expect(linkRow, 'the link text is in the viewport').toBeGreaterThanOrEqual(0);
  const linkCol = lines[linkRow].indexOf(sampleLink);
  const surface = await screen.locator('.xterm-screen').boundingBox();
  expect(surface, 'the terminal surface is visible').not.toBeNull();
  const grid = await renderedGrid(screen);
  const linkX = surface.x + (linkCol + sampleLink.length / 2) * surface.width / grid.cols;
  const linkY = surface.y + (linkRow + 0.5) * surface.height / grid.rows;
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
    await fixtureText.toContain('QG console size ' + gridText(await renderedGrid(screen)));
  }
  await page.keyboard.press(shortcut);
  await expect(panel).toBeHidden();
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press(shortcut);
  await fixtureText.toContain('QG fixture ready');
  if (windows) {
    const initial = await renderedGrid(screen);
    await panel.getByRole('button', { name: 'Maximize panel' }).click();
    await expect.poll(async () => (await renderedGrid(screen)).rows).toBeGreaterThan(initial.rows);
    const grid = await renderedGrid(screen);
    await expect.poll(async () => (await readFile(traceFile, 'utf8')).trimEnd().split('\n')
      .map(line => JSON.parse(line)).filter(event => event.type === 'resize').at(-1)).toMatchObject(grid);
    await keys.focus();
    await keys.pressSequentially('keys');
    await keys.press('Enter');
    await fixtureText.toContain('QG keys ready ' + gridText(grid));
    for (const key of ['Shift+KeyM', 'Shift+KeyW', 'q', 'ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown']) await keys.press(key);
    await fixtureText.toContain('QG keys received');
    await panel.getByRole('button', { name: 'Restore panel' }).click();
    await expect.poll(() => renderedGrid(screen)).toEqual(initial);
  }
  if (linux) {
    await expect(screen.locator('.xterm-accessibility')).toHaveCount(0);
    await contestRate(screen, keys);
  }
  await flood(screen, keys);
  if (linux) {
    await (await appearanceSwitch(page)).check();
    await expect.poll(async () => JSON.parse(await readFile(saved, 'utf8')).screenReaderSupport).toBe(true);
    await expect(screen.locator('.xterm-accessibility')).toHaveCount(1);
    await expectBoundedScrollback(screen);
    await keys.pressSequentially('exit');
    await keys.press('Enter');
    await expect(controller).toContainText('Exited with status 0.');
    await controller.getByRole('button', { name: 'Start again: Terminal test program' }).click();
    await fixtureText.toContain('QG fixture ready');
    await flood(screen, keys);
    await expectBoundedScrollback(screen);
  } else if (await screen.locator('.xterm-accessibility').count()) {
    await expectBoundedScrollback(screen);
  }
  await keys.pressSequentially('exit');
  await keys.press('Enter');
  await expect(controller).toContainText('Exited with status 0.');
  await fixtureText.toContain('QG flood complete');

  await controller.getByRole('button', { name: 'Start QG DX Cluster' }).click();
  const dx = panel.getByRole('group', { name: 'QG DX Cluster' });
  const dxText = expectVisibleText(dx, 'QG DX Cluster setup text in the terminal viewport');
  await dxText.toContain('no sources file');
  await dxText.toContain('Create it as described');
  await expect(controller).toContainText('Exited with status', { timeout: 10_000 });
  await controller.getByRole('button', { name: 'Show Terminal test program beside the current terminal' }).click();
  await expect(dx).toBeVisible();
  await expect(screen).toBeVisible();
  await controller.getByRole('button', { name: 'Rename QG DX Cluster' }).click();
  await controller.getByLabel('Terminal name').fill('My spots');
  await controller.getByRole('button', { name: 'Save name' }).click();
  await controller.getByRole('button', { name: 'Start again: Terminal test program' }).click();
  await fixtureText.toContain('QG fixture ready');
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
  await fixtureText.toContain('QG fixture ready');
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
  const spots = restored.getByRole('group', { name: 'My spots' });
  const spotsText = expectVisibleText(spots, 'Restored QG DX Cluster viewport');
  await spotsText.not.toContain('no sources file');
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
  await expect.poll(panelHeight).toBeGreaterThan(beforeStart);
  await spotsText.toContain('Loopback test node');
  console.log(`Restored terminal viewport text: ${await rendererUsed(spots)}.`);
  await spots.locator('.xterm-screen').click();
  await restored.keyboard.press('Enter');
  await spotsText.toContain('QG DX Cluster');
  await spotsText.not.toContain('cursor position');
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

  await checkColors({ disableWebgl: true });
  await app.close();
  await checkColors({ disableWebgl: false });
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
