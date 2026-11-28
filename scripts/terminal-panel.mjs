// SPDX-License-Identifier: GPL-3.0-or-later
// P15's window cases, with no extensions and an empty home for qg-dxc.
import { _electron as electron, expect as testExpect } from '@playwright/test';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { rustcPath } from './cargo-path.mjs';
import { assertNoVisibleWindow } from './no-visible-window.mjs';
import { listProcesses } from './platform-process.mjs';
import { readRunRecord } from '../dist/main/process-run.js';
import { sameProcess, systemProcessTable } from '../dist/main/process-platform.js';

const expect = testExpect.configure({ timeout: 10_000 });

const executablePath = createRequire(import.meta.url)('electron');
const windows = process.platform === 'win32';
const binary = windows ? 'qg-terminal-fixture.exe' : 'qg-terminal-fixture';
const platform = `${process.platform === 'darwin' ? 'mac' : windows ? 'win' : 'linux'}-${process.arch}`;
const directory = await mkdtemp(join(tmpdir(), 'qg-terminal-panel-'));
const cwd = join(directory, 'app');
const home = join(directory, 'home');
const profile = join(directory, 'profile');
const userData = join(directory, 'chromium');
const fixtures = join('packages', 'terminals-core', 'target', 'release', 'examples');
const fixturePath = join(cwd, fixtures, binary);
const table = systemProcessTable();
let app;

async function fixtureIdentity() {
  const path = await realpath(fixturePath);
  const child = listProcesses().find(entry => entry.command.includes(path));
  if (!child) return;
  const journal = readRunRecord(JSON.parse(await readFile(join(userData, 'process-run.json'), 'utf8')));
  return journal?.children.find(entry => entry.pid === child.pid && entry.parent.pid === child.ppid);
}
const exists = identity => table.read().some(row => sameProcess(row, identity));

async function launch() {
  app = await electron.launch({ executablePath, args: ['.'], cwd, timeout: 30_000, env: {
    ...process.env, QG_DESKTOP_TERMINALS_TEST: '1', QG_DESKTOP_TERMINALS_TEST_HOME: home, QG_DESKTOP_EXTENSION_DIRS: '', QG_DESKTOP_TERMINAL_SENTINEL: 'not-for-the-program',
    QG_DESKTOP_PROFILE_DIR: profile, QG_DESKTOP_USER_DATA_DIR: userData, QG_DESKTOP_LOG_DIR: join(directory, 'logs'),
    HOME: home, XDG_CONFIG_HOME: home,
    ...(windows ? { USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home } : {})
  } });
  const page = await app.firstWindow();
  await assertNoVisibleWindow(app, page, 'terminal-panel');
  return page;
}

try {
  await mkdir(cwd, { recursive: true });
  await mkdir(home, { recursive: true });
  await mkdir(userData, { recursive: true });
  await cp('dist', join(cwd, 'dist'), { recursive: true,
    filter: source => resolve(source) !== resolve('dist/extensions') });
  for (const entry of ['data', 'drizzle', 'package.json']) await cp(entry, join(cwd, entry), { recursive: true });
  await mkdir(join(cwd, fixtures), { recursive: true });
  const fixture = spawnSync(await rustcPath(), ['--edition=2024',
    'packages/terminals-core/examples/qg-terminal-fixture.rs', '-o', fixturePath], { stdio: 'inherit' });
  if (fixture.status !== 0) throw new Error('The test terminal program did not build.');
  await cp(join('vendor', 'programs', platform), join(cwd, 'vendor', 'programs', platform), { recursive: true });
  await symlink(resolve('node_modules'), join(cwd, 'node_modules'), windows ? 'junction' : 'dir');

  const page = await launch();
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

  await page.keyboard.press(shortcut);
  await expect(panel).toBeHidden();
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press(shortcut);
  await expect(rows).toContainText('QG fixture ready');
  const keys = screen.locator('textarea.xterm-helper-textarea');
  await keys.focus();
  await keys.pressSequentially('flood');
  await keys.press('Enter');
  await expect(rows).toContainText('QG flood complete', { timeout: 30_000 });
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
  const saved = join(userData, 'settings.json');
  await expect.poll(async () => JSON.parse(await readFile(saved, 'utf8')).panel.layout.tab).toBe('ports');
  await app.close();
  await expect.poll(() => exists(last)).toBe(false);

  const restored = await launch();
  await restored.getByRole('button', { name: 'Show panel', exact: true }).click();
  await expect(restored.getByRole('tab', { name: 'Ports' })).toHaveAttribute('aria-selected', 'true');
  await expect(restored.getByRole('slider', { name: 'Panel height' })).toHaveAttribute('aria-valuenow', layoutHeight);
  await restored.getByRole('tab', { name: 'Terminals' }).click();
  await expect(restored.getByRole('button', { name: 'Start again: My spots' })).toBeVisible();
  await expect(restored.getByRole('group', { name: 'My spots' }).locator('.xterm-rows')).not.toContainText('no sources file');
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
  console.log('Terminal panel: layout, keyboard, bounds, display refusals, fixture and bundled QG DX Cluster verified.');
} finally {
  await app?.close().catch(() => undefined);
  await rm(directory, { recursive: true, force: true });
}
