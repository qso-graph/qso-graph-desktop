// SPDX-License-Identifier: GPL-3.0-or-later
import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { INITIAL_SHELL, PAGES, createShellStore, isPageId, type ShellState, visiblePages } from '../packages/renderer/shell-store.js';

describe('the shell store', () => {
  it('starts on Home with no active callsign and the system theme', () => {
    expect(INITIAL_SHELL).toEqual({
      closeQuestion: null, closeError: '',
      page: 'home', extensionPage: null, extensionSettings: false, activeCallsign: '', activeCallsignId: '', activeCallsignLabel: '', themeChoice: 'dark', screenReaderSupport: false, logs: undefined, storage: undefined,
      tabs: ['home'], settingsTab: 'general', tabMru: ['home'], extensionTabs: {},
      // Troubleshooting closed. It is in the store rather than local to the
      // shell because what it shows is fetched while it is open: the logs
      // (QGD-LOG-0013, QGD-FRM-0012).
      troubleshooting: false,
      updateLine: null, whatsNew: null, customizing: false,
      // Not setup: that is decided once the callsigns have been read, so a
      // machine with callsigns never sees a frame of the setup screen
      // (QGD-PSN-0004).
      setup: false, firstRun: false, services: [], extensions: undefined, refusedExtensions: [], area: [], update: undefined, updateCheck: true, updateTrack: 'stable',
      // Nothing known of Integrations until main answers (QGD-INT-0010).
      integrations: undefined
    });
    expect(createShellStore().get()).toEqual(INITIAL_SHELL);
  });

  it('calls a new subscriber immediately, so nothing renders a frame of defaults', () => {
    const store = createShellStore({ ...INITIAL_SHELL, page: 'settings' });
    const seen: ShellState[] = [];
    store.subscribe(state => seen.push(state));
    expect(seen).toHaveLength(1);
    expect(seen[0].page).toBe('settings');
  });

  it('publishes a change to every subscriber', () => {
    const store = createShellStore();
    const first: string[] = [];
    const second: string[] = [];
    store.subscribe(state => first.push(state.page));
    store.subscribe(state => second.push(state.page));
    store.set({ page: 'settings' });
    expect(first).toEqual(['home', 'settings']);
    expect(second).toEqual(['home', 'settings']);
  });

  it('merges rather than replaces, so one writer does not erase another', () => {
    const store = createShellStore();
    store.set({ activeCallsignLabel: 'W1AW · Home station' });
    store.set({ page: 'settings' });
    expect(store.get()).toMatchObject({
      page: 'settings', activeCallsignLabel: 'W1AW · Home station', themeChoice: 'dark'
    });
  });

  it('publishes nothing when nothing moved', () => {
    // app.ts reports the active callsign on every list refresh, which is most of
    // them, and the same value must not redraw the shell.
    const store = createShellStore();
    let notifications = 0;
    store.subscribe(() => { notifications += 1; });
    expect(notifications).toBe(1);
    store.set({ page: 'home' });
    store.set({ activeCallsignLabel: '' });
    store.set({});
    expect(notifications).toBe(1);
    store.set({ page: 'settings' });
    expect(notifications).toBe(2);
  });

  it('stops notifying after unsubscribe', () => {
    const store = createShellStore();
    const seen: string[] = [];
    const stop = store.subscribe(state => seen.push(state.page));
    stop();
    store.set({ page: 'settings' });
    expect(seen).toEqual(['home']);
  });

  it('survives a subscriber that unsubscribes while being notified', () => {
    // Iterating the live set would skip the second listener here. The first
    // unsubscribes on the change rather than on the immediate call, because
    // subscribe notifies before it has returned anything to unsubscribe with.
    const store = createShellStore();
    const seen: string[] = [];
    let stop = () => {};
    let calls = 0;
    stop = store.subscribe(() => { calls += 1; if (calls > 1) stop(); });
    store.subscribe(state => seen.push(state.page));
    store.set({ page: 'settings' });
    expect(calls).toBe(2);
    expect(seen).toEqual(['home', 'settings']);
    store.set({ page: 'home' });
    expect(calls).toBe(2);
  });

  it('does not return the same object after a change', () => {
    const store = createShellStore();
    const before = store.get();
    store.set({ page: 'settings' });
    expect(store.get()).not.toBe(before);
    expect(before.page).toBe('home');
  });
});

describe('the rail', () => {
  it('offers Callsigns, Stations and Settings, in that order', () => {
    // The whole of the navigation. QGD-LOG-0013 puts the logs behind
    // Troubleshooting on the status bar and QGD-FRM-0012 puts storage's
    // detail there too, so neither is a rail item; and the demonstration
    // applications that briefly added an Apps entry are gone
    // (QGD-APP-0014). Stations sit beside Callsigns: who you are, and where
    // you are operating from (QGD-STN-0001). Integrations is core and
    // always on the rail (QGD-PRT-0113): what is listening, after where.
    expect(visiblePages().map(page => page.id)).toEqual(['home', 'callsigns', 'stations', 'integrations', 'settings']);
    expect(visiblePages().map(page => page.label)).toEqual(['Home', 'Callsigns', 'Locations', 'Integrations', 'Settings']);
    // Home at the top, Settings at the foot: it is where you change how the
    // places you work behave, not one of them.
    expect(visiblePages()[0].placement).toBe('top');
    expect(visiblePages().at(-1)?.placement).toBe('bottom');
  });

  it('offers every page it declares, there being nothing to hide any more', () => {
    // visiblePages() stays a function rather than becoming PAGES: the rail
    // will be filtered again when applications are installed rather than
    // built in. Until then the two must agree, and a filter that quietly
    // dropped something would show up here.
    expect(visiblePages().map(page => page.id)).toEqual(PAGES.map(page => page.id));
    expect(visiblePages().length).toBe(PAGES.length);
  });

  it('accepts only a page that exists', () => {
    for (const page of PAGES) expect(isPageId(page.id)).toBe(true);
    for (const value of ['logs', 'Callsigns', '', '__proto__', 'constructor', 'toString', 0, null, undefined, {}]) {
      expect(isPageId(value), `${String(value)} must not be a page`).toBe(false);
    }
  });
});

describe('P3-personas-intact: the P1 screen moved without changing', () => {
  it('still carries every element app.ts looks for', async () => {
    // Read out of app.ts rather than listed here, so renaming an element in
    // one file and not the other fails this test instead of the application.
    const app = await readFile('packages/renderer/app.ts', 'utf8');
    const page = await readFile('packages/renderer/pages/CallsignsPage.svelte', 'utf8');
    const looked = new Set<string>();
    for (const match of app.matchAll(/\b(?:element|input)(?:<[^>]*>)?\('([a-z0-9-]+)'\)/g)) {
      looked.add(match[1]);
    }
    // The ids app.ts builds from a template literal, which the scan above
    // cannot see: element(`${id}-saved`) and element(`remove-${id}`).
    for (const id of ['password-saved', 'api-key-saved', 'remove-password', 'remove-api-key']) looked.add(id);
    expect(looked.size).toBeGreaterThan(15);

    // active-callsign is the status bar's, which is StatusBar.svelte now and
    // reached through the store rather than the document.
    expect(app).not.toMatch(/element\('active-callsign'\)/);

    const missing = [...looked].filter(id => !page.includes(`id="${id}"`)).sort();
    expect(missing).toEqual([]);
  });

  it('keeps the labels and roles the packaged suite drives it by', async () => {
    const page = await readFile('packages/renderer/pages/CallsignsPage.svelte', 'utf8');
    for (const label of ['Description', 'Callsign', 'Username', 'Password', 'API key',
                         'Service', 'Preferred credential', 'Start date', 'End date']) {
      expect(page, `${label} must still label a field`).toContain(label);
    }
    for (const name of ['Add callsign', '+ New', 'Save in Keychain', 'Test credential',
                        'Remove callsign', 'Remove password', 'Remove API key', 'Remove saved credential']) {
      expect(page, `${name} must still name a button`).toContain(name);
    }
    expect(page).toContain('aria-labelledby="identity-title"');
    expect(page).toContain('aria-labelledby="credentials-title"');
  });

  it('holds no behaviour of its own', async () => {
    // app.ts owns this screen. A handler appearing here would mean two owners.
    const page = await readFile('packages/renderer/pages/CallsignsPage.svelte', 'utf8');
    expect(page).not.toMatch(/\bon(?:click|submit|change|input)=\s*\{(?!on[A-Z])/);
    expect(page).not.toContain('$state');
    expect(page).not.toContain('$effect');
    // Nor does it reach for its own elements: finding them by id is app.ts's
    // job, and a query here would be the second owner by another route.
    expect(page).not.toMatch(/document\.|getElementById|querySelector/);
  });

  it('takes props only to pass them straight to a child', async () => {
    // `$props` was forbidden outright until 2026-10-10, when moving callsigns
    // to another machine came out of Settings and onto this page — it is
    // something you do to the callsigns, so it belongs with them.
    //
    // The rule that matters is the one above: no behaviour here, because
    // app.ts owns this screen. A prop that is handed to a child component
    // unchanged is not behaviour. So this asserts the narrower thing: every
    // prop it declares is passed on, and none is read by this file for
    // anything else.
    const page = await readFile('packages/renderer/pages/CallsignsPage.svelte', 'utf8');
    const destructured = page.match(/const \{([^}]*)\}: Props = \$props\(\);/);
    if (!destructured) {
      // Still propless, which is also fine — the point is that it has no
      // behaviour, not that it has props.
      expect(page).not.toContain('$props');
      return;
    }
    const names = destructured[1].split(',').map(name => name.trim()).filter(Boolean);
    expect(names.length, 'a prop here should be rare enough to be read').toBeLessThanOrEqual(4);
    for (const name of names) {
      expect(name, 'a prop this page takes is a callback it passes on').toMatch(/^on[A-Z]/);
      // Passed to a child, and appearing exactly where it is handed over.
      expect(page, `${name} must be passed to a child, not used here`)
        .toMatch(new RegExp(`=\\{${name}\\}`));
    }
  });
});

describe('one page, one framework, one Svelte configuration', () => {
  it('mounts the shell into a body that holds no markup of its own', async () => {
    const html = await readFile('packages/renderer/index.html', 'utf8');
    const body = html.slice(html.indexOf('<body>') + '<body>'.length, html.indexOf('</body>'));
    // Comments only: anything else is markup the shell does not own.
    // Stripped until nothing changes, so a comment left by removing another
    // cannot survive (code scanning: js/incomplete-multi-character-sanitization).
    let stripped = body;
    for (let previous = ''; stripped !== previous;) { previous = stripped; stripped = stripped.replace(/<!--[\s\S]*?-->/g, ''); }
    expect(stripped.trim()).toBe('');
    const app = await readFile('packages/renderer/app.ts', 'utf8');
    expect(app).toContain("mount(Shell, {");
  });

  it('builds the application and the gallery from the same Svelte config', async () => {
    // vite-plugin-svelte looks beside the Vite root, which is packages/renderer, so
    // without an explicit configFile the application silently used the plugin
    // defaults while the gallery used svelte.config.js.
    const vite = await readFile('vite.config.mjs', 'utf8');
    expect(vite).toContain('svelte.config.js');
    expect(vite).toContain('configFile');
    const config = await readFile('svelte.config.js', 'utf8');
    expect(config).toContain('runes: true');
    expect(config).toContain('vitePreprocess');
  });

  it('keeps the content policy intact after the framework arrived', async () => {
    // QGD-SEC-0008: Svelte must not have brought an inline script or style with
    // it, and the policy that would have refused one is unchanged.
    const html = await readFile('packages/renderer/index.html', 'utf8');
    expect(html).toContain("default-src 'none'");
    expect(html).toContain("script-src 'self'");
    expect(html).toContain("style-src 'self'");
    expect(html).not.toContain('unsafe-inline');
    expect(html).not.toContain('unsafe-eval');
  });
});

describe('QGD-CRD-0003: a fixture callsign cannot collide with a real one', () => {
  it('names every Keychain entry by a random id, never by anything typed', async () => {
    // Until 2026-10-22 an entry was named by the callsign's name and the
    // service, and the profile directory was not part of that name, so a
    // suite's "Home station" read the operator's own credentials into a
    // screenshot baseline. Every suite fixture had to start with qg- to stay
    // clear of them. An entry is now named by the callsign's random id, which
    // no suite and no operator chooses, so two callsigns cannot share an entry
    // whatever they are called; the suites' fixture service (QGD-CRD-0003's
    // TEST_SERVICE) still keeps them apart from the real one as well.
    const { readFile } = await import('node:fs/promises');
    const core = await readFile('packages/callsign-core/src/lib.rs', 'utf8');
    const subject = /fn subject\(id: &str, provider: &str\) -> CoreResult<String> \{\s*Ok\(format!\("\{\}:\{\}", callsign_id\(id\)\?, identifier\(provider\)\?\)\)/;
    expect(core).toMatch(subject);
    expect(core).toMatch(/aws_lc_rs::rand::fill\(&mut bytes\)/);
  });
});

describe('QGD-PSN-0004 guided setup', () => {
  it('is off until the callsigns have been read', () => {
    // A shell that opened on setup and then swapped to the list would show
    // setup for a frame to somebody who already has callsigns.
    expect(createShellStore().get().setup).toBe(false);
  });

  it('is entered from the offer and left by finishing', () => {
    const store = createShellStore();
    store.beginSetup();
    expect(store.get().setup).toBe(true);
    store.endSetup();
    expect(store.get().setup).toBe(false);
  });

  it('offers setup only on a machine with no callsigns', () => {
    const store = createShellStore();
    expect(store.get().firstRun, 'not before the callsigns have been read').toBe(false);
    store.set({ firstRun: true });
    // Entering setup does not withdraw the offer, because leaving setup
    // without making a callsign has to come back to it.
    store.beginSetup();
    expect(store.get().firstRun).toBe(true);
  });

  it('tells its subscriber when setup ends, and not when it has already ended', () => {
    const store = createShellStore();
    store.beginSetup();
    const seen: boolean[] = [];
    store.subscribe(state => seen.push(state.setup));
    store.endSetup();
    store.endSetup();
    // The first is the immediate call, the second the change. The third
    // endSetup publishes nothing, because nothing moved.
    expect(seen).toEqual([true, false]);
  });
});
