// SPDX-License-Identifier: GPL-3.0-or-later
// The settings a user can change, and what a valid value is.
//
// QGD-ENG-0003 puts these in a file rather than the database, so the
// application starts before the engine is up. QGD-SEC-0006 applies here as it
// does to every other boundary: a value is validated against this contract and
// rejected, never coerced into something near enough.
// The three values are the theme control's own (QGD-REP-0004); this contract
// says what a *stored* theme may be, which is the same set.
import { isAreaEntry } from '../storage/area-entry.js';
import { isWindowBounds, type WindowBounds } from './window-place.js';
import { THEME_CHOICES, isThemeChoice, type ThemeChoice } from '../ui/theme-choice.js';
import { MAX_ALLOWED, isAddress, isPort } from '../integrations/integration-contract.js';
import { DEFAULT_PANEL, isPanelSettings, type PanelSettings } from '../terminals/terminal-contract.js';
export { THEME_CHOICES, isThemeChoice, type ThemeChoice };

export interface Settings {
  // QGD-FRM-0002: Dark is the default.
  theme: ThemeChoice;
  screenReaderSupport: boolean;
  // Open destinations only; drafts and selection never go to disk.
  tabs: readonly string[];
  // The last inner Settings tab; destination selection still starts on Home.
  settingsTab: SettingsTab;
  // Which grants the operator has allowed, per application id (QGD-APP-0012).
  // Here rather than in the database because the core decides what an
  // application may do before the engine is up (QGD-ENG-0003), and because a
  // permission the operator gave must be visible and revocable in a file they
  // own.
  //
  // Absent or empty means an application holds only the grants that need
  // nobody — which is the safe default and the one a fresh install has.
  grants: Readonly<Record<string, readonly string[]>>;
  // The pages pinned to Home, in order: at most eight, each named
  // "extension/page" (QGD-HOM-0003). A pin naming a page no extension offers
  // is kept and not shown, so a page whose extension is turned off comes back
  // where it was when it is turned on.
  pins: readonly string[];
  // The extensions the operator has turned on, by id (QGD-HOM-0007). Absent
  // or empty means none is: a new install starts with Home, Callsigns,
  // Locations and Settings alone, and the operator adds what they use.
  // An extension a later release brings arrives off too.
  extensionsOn: readonly string[];
  // What's new (QGD-FRM-0016, #119), each a version or empty:
  // the version Home's line was last closed for (empty on a new install);
  seenVersion: string;
  // the version the application last ran as, written at every start, so a
  // different one running is an update from it (empty before this was kept);
  lastRunVersion: string;
  // and the version the last update came from, for the notes (empty when not known).
  updatedFrom: string;
  // My Area: the parts of POTA the operator works in, at
  // POTA's own three levels, a program (IT), an entity (291) or a location
  // (US-ID), at most MAX_AREA. Chosen before anything is fetched for them,
  // so nothing outside it is. Empty means the active Location's own.
  area: readonly string[];
  // Updates (QGD-FRM-0019): whether to ask, once a day, if there is a newer
  // release, and which track. Asking is going online, so it is a switch, on
  // by default, and Privacy names it. Two tracks (#157):
  // Release ('stable'), and Beta ('early'), which offers the next release's
  // Betas as well. The names on disk are kept so every copy reads them.
  // 'preview', a track until 0.6.0, is read as Beta.
  updateCheck: boolean;
  updateTrack: UpdateTrack;
  // Where the window was when the application last closed,
  // or null. Main's alone: written as the window closes, never
  // through the settings channel.
  windowBounds: WindowBounds | null;
  // Each adapter's port, as the operator set it on Integrations' page
  // (QGD-INT-0005, QGD-INT-0006): the port, the network interface it listens
  // on by name or null for this computer alone, and who may send on that
  // network. An adapter with no entry listens on its program's usual port,
  // on this computer alone. Written only through Integrations' channel,
  // which opens and closes the ports as it records them.
  integrations: Readonly<Record<string, AdapterSettings>>;
  panel: PanelSettings;
  // Each page's own settings as the operator chose them on its Settings tab
  // (QGD-HOM-0017), by "extension/page" and the setting's id. Checked against
  // the page's manifest when used, so a choice a page no longer offers is its
  // default. Written only through Home's channel, which asks the page again.
  pageSettings: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

const SETTING_VALUE = (value: unknown) => typeof value === 'string' && value.trim() !== '' && value.length <= 16 && !/[<>]/.test(value);
export function isPageSettings(value: unknown): value is Readonly<Record<string, Readonly<Record<string, string>>>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const pages = Object.entries(value as Record<string, unknown>);
  return pages.length <= 64 && pages.every(([key, chosen]) => PAGE_KEY.test(key) && typeof chosen === 'object' && chosen !== null && !Array.isArray(chosen)
    && Object.entries(chosen as Record<string, unknown>).length <= 4
    && Object.entries(chosen as Record<string, unknown>).every(([id, entry]) => APP_ID.test(id) && SETTING_VALUE(entry)));
}

export interface AdapterSettings {
  readonly port: number;
  readonly network: string | null;
  readonly allow: readonly string[];
}

// A network interface's name as the operating system gives it: en0, eth0,
// "Ethernet 2", "Wi-Fi".
const INTERFACE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,63}$/;
export const isInterfaceName = (value: unknown): value is string => typeof value === 'string' && INTERFACE.test(value);

export function isAdapterSettings(value: unknown): value is AdapterSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  const fields = Object.keys(entry);
  return fields.length === 3 && fields.every(key => ['port', 'network', 'allow'].includes(key))
    && isPort(entry.port) && (entry.network === null || isInterfaceName(entry.network))
    && Array.isArray(entry.allow) && entry.allow.length <= MAX_ALLOWED && entry.allow.every(isAddress)
    && new Set(entry.allow).size === entry.allow.length;
}

export function isIntegrationSettings(value: unknown): value is Readonly<Record<string, AdapterSettings>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  return entries.length <= 16 && entries.every(([id, entry]) => APP_ID.test(id) && isAdapterSettings(entry));
}

export const SETTINGS_TABS = ['general', 'data-sources', 'extensions'] as const;
export type SettingsTab = typeof SETTINGS_TABS[number];
export function isSettingsTab(value: unknown): value is SettingsTab {
  return (SETTINGS_TABS as readonly unknown[]).includes(value);
}

export const UPDATE_TRACKS = ['stable', 'early'] as const;
export type UpdateTrack = typeof UPDATE_TRACKS[number];
export function isUpdateTrack(value: unknown): value is UpdateTrack {
  return (UPDATE_TRACKS as readonly unknown[]).includes(value);
}
function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

// Enough for a home location, its neighbours and a trip's, and never the
// world.
export const MAX_AREA = 10;

export function isArea(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_AREA) return false;
  const seen = new Set<string>();
  for (let at = 0; at < value.length; at++) {
    const location: unknown = value[at];
    if (!Object.hasOwn(value, at) || !isAreaEntry(location) || seen.has(location)) return false;
    seen.add(location);
  }
  return true;
}

// Two rows of four on Home (was six).
export const MAX_PINS = 8;
// The day-one pages (QGD-HOM-0004): what a new install starts with. Your
// station was the second until it was retired; a pin for
// it in an older settings.json names no page, and Home skips it.
// Astro joined it. None since 2026-10-23 (KI7MT): every
// extension starts off, and turning one on pins its destinations.
export const DAY_ONE_PINS: readonly string[] = [];

// Dark by default: rig control and SDR software is dark,
// day or night. Light and System stay one choice away (QGD-FRM-0002).
export const DEFAULT_SETTINGS: Settings = { theme: 'dark', screenReaderSupport: false, tabs: ['home'], settingsTab: 'general', grants: {}, pins: DAY_ONE_PINS, extensionsOn: [], seenVersion: '', lastRunVersion: '', updatedFrom: '', area: [],
  updateCheck: true, updateTrack: 'stable', windowBounds: null, integrations: {}, panel: DEFAULT_PANEL, pageSettings: {} };

// A version, as package.json writes one, or empty. Up to 60 characters: a lab
// build's version is <release>-local.<YYYYMMDDHHMMSS>.<commit>.
export function isSeenVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 60 && /^[0-9A-Za-z.+-]*$/.test(value);
}

const PAGE_KEY = /^[a-z][a-z0-9-]{1,30}\/[a-z][a-z0-9-]{1,30}$/;

// Five core destinations plus 64 enabled extensions with at most 16 pages each.
export function isSavedTabs(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > 1029) return false;
  const seen = new Set<string>();
  for (let at = 0; at < value.length; at++) {
    const id: unknown = value[at];
    if (!Object.hasOwn(value, at) || typeof id !== 'string' || seen.has(id)
      || (!['home', 'callsigns', 'stations', 'integrations', 'settings'].includes(id)
        && !(id.startsWith('ext:') && PAGE_KEY.test(id.slice(4))))) return false;
    seen.add(id);
  }
  return true;
}

export function isPins(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_PINS) return false;
  const seen = new Set<string>();
  for (let at = 0; at < value.length; at++) {
    const pin: unknown = value[at];
    if (!Object.hasOwn(value, at) || typeof pin !== 'string' || !PAGE_KEY.test(pin) || seen.has(pin)) return false;
    seen.add(pin);
  }
  return true;
}

// An application id and a grant id, both already bounded by the extension API's own
// validators. Re-checked here because this value arrives from a settings file
// on disk, which is a boundary of its own (QGD-SEC-0006).
const APP_ID = /^[a-z][a-z0-9-]{1,30}$/;
const GRANT_ID = /^[a-z]+:[a-z0-9-]+$/;

export function isExtensionIds(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length > 64) return false;
  const seen = new Set<string>();
  for (let at = 0; at < value.length; at++) {
    const id: unknown = value[at];
    if (!Object.hasOwn(value, at) || typeof id !== 'string' || !APP_ID.test(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function readGrants(value: unknown): Readonly<Record<string, readonly string[]>> {
  if (isGrantMap(value)) return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const out: Record<string, readonly string[]> = {};
  // Every entry, however many: a cut-off would drop a withdrawal past it.
  for (const [app, grants] of Object.entries(value as Record<string, unknown>)) {
    if (!APP_ID.test(app)) continue;
    out[app] = Array.isArray(grants) && grants.length <= 32 && grants.every(grant => typeof grant === 'string' && GRANT_ID.test(grant))
      ? grants as string[] : [];
  }
  return out;
}

export function isGrantMap(value: unknown): value is Readonly<Record<string, readonly string[]>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > 64) return false;
  for (const [app, grants] of entries) {
    if (!APP_ID.test(app)) return false;
    if (!Array.isArray(grants) || grants.length > 32) return false;
    for (const grant of grants) {
      if (typeof grant !== 'string' || !GRANT_ID.test(grant)) return false;
    }
  }
  return true;
}

// What the settings channel may write. Pins are not among them: they change
// only through Home's channel, which cancels what an unpinned page has in
// flight (QGD-HOM-0005); a write that bypassed it would leave that running.
// Nor is which extensions are on: that changes only through the extensions
// channel, which stops the extension as it records it (QGD-HOM-0007).
// Nor are the adapters' ports: they change only through Integrations'
// channel, which opens and closes them as it records them (QGD-INT-0004).
export type WritableSetting = Exclude<keyof Settings, 'pins' | 'extensionsOn' | 'windowBounds' | 'integrations' | 'panel' | 'pageSettings'>;

export type SettingsCommand =
  | { type: 'read' }
  | { type: 'write'; key: WritableSetting; value: unknown };

export type SettingsReply =
  | { ok: true; data: Settings }
  | { ok: false; error: string };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function keys(value: Record<string, unknown>, allowed: string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

// One validator per settable key, so adding a setting means adding its rule
// rather than widening a general one.
const VALIDATORS: { [K in WritableSetting]: (value: unknown) => value is Settings[K] } = {
  theme: isThemeChoice,
  screenReaderSupport: isBoolean,
  tabs: isSavedTabs,
  settingsTab: isSettingsTab,
  grants: isGrantMap,
  seenVersion: isSeenVersion,
  lastRunVersion: isSeenVersion,
  updatedFrom: isSeenVersion,
  area: isArea,
  updateCheck: isBoolean,
  updateTrack: isUpdateTrack
};

export function validateSettingsCommand(value: unknown): value is SettingsCommand {
  if (!record(value)) return false;
  switch (value.type) {
    case 'read':
      return keys(value, ['type']);
    case 'write':
      if (!keys(value, ['type', 'key', 'value'])) return false;
      // Object.hasOwn, not `in`: `'constructor' in VALIDATORS` is true through
      // the prototype chain, and the lookup then returned Object's own
      // constructor — a callable that accepts anything — so a write to
      // "constructor" was ACCEPTED. "__proto__" resolved to Object.prototype
      // and threw instead of being refused. Both are the prototype-polluting
      // keys QGD-SEC-0006 names, and both passed before this line changed.
      if (typeof value.key !== 'string' || !Object.hasOwn(VALIDATORS, value.key)) return false;
      return VALIDATORS[value.key as WritableSetting](value.value);
    default:
      return false;
  }
}

// A settings file that has been edited by hand, or written by an older version,
// is read key by key: a bad value falls back to its default rather than taking
// the whole file down with it.
export function readSettings(stored: unknown): Settings {
  const source = record(stored) ? stored : {};
  const settings = { ...DEFAULT_SETTINGS };
  // One named read per key, rather than a loop over the table.
  //
  // The loop was `settings[key] = value` over a union of keys, which stopped
  // type-checking the moment Settings had two keys of different types:
  // TypeScript cannot see that the validator it indexed is the one for the key
  // it is assigning, so it demands a value satisfying *every* key's type. The
  // honest fix is to say which validator goes with which key, which is what
  // the table was for anyway — and this keeps the rule that adding a setting
  // means adding its rule, with no cast anywhere.
  const read = <K extends keyof Settings>(key: K, accepts: (value: unknown) => value is Settings[K]): void => {
    // Own properties only: a file whose JSON carried "__proto__" would
    // otherwise be read through the prototype chain.
    if (!Object.hasOwn(source, key)) return;
    if (accepts(source[key])) settings[key] = source[key] as Settings[K];
  };
  read('theme', isThemeChoice);
  read('screenReaderSupport', isBoolean);
  read('tabs', isSavedTabs);
  read('settingsTab', isSettingsTab);
  // Grants are read entry by entry, failing closed: an extension whose entry
  // cannot be read holds only the grants that need nobody, as if every other
  // were withdrawn. Discarding the whole map would hand an official extension
  // back every grant it declares (QGD-APP-0012.1), undoing withdrawals the
  // operator made; a typo must never widen what an extension holds.
  if (Object.hasOwn(source, 'grants')) settings.grants = readGrants(source.grants);
  read('pins', isPins);
  read('extensionsOn', isExtensionIds);
  read('seenVersion', isSeenVersion);
  read('lastRunVersion', isSeenVersion);
  read('updatedFrom', isSeenVersion);
  read('area', isArea);
  read('updateCheck', isBoolean);
  // Previews were a track until 0.6.0 (#157): someone who chose them asked for
  // what is coming, so they are on Beta, not moved back to Release.
  if (source.updateTrack === 'preview') settings.updateTrack = 'early';
  else read('updateTrack', isUpdateTrack);
  read('windowBounds', isWindowBounds);
  read('integrations', isIntegrationSettings);
  read('panel', isPanelSettings);
  read('pageSettings', isPageSettings);
  return settings;
}

// The settings a backup carries (#64): the operator's choices, which travel to
// another computer. Not where this window was, nor which release's notes were
// seen, which belong to this computer.
export const BACKUP_SETTINGS = ['theme', 'grants', 'pins', 'extensionsOn', 'area', 'updateCheck', 'updateTrack'] as const;
export type BackupSettings = Pick<Settings, typeof BACKUP_SETTINGS[number]>;
const BACKUP_VALIDATORS: { [K in typeof BACKUP_SETTINGS[number]]: (value: unknown) => boolean } = {
  theme: isThemeChoice, grants: isGrantMap, pins: isPins, extensionsOn: isExtensionIds,
  // 'preview' too: a backup an earlier version wrote may hold it, and is read
  // as Beta (#157) rather than refused whole.
  area: isArea, updateCheck: isBoolean, updateTrack: value => isUpdateTrack(value) || value === 'preview'
};

export function settingsForBackup(settings: Settings): BackupSettings {
  const { theme, grants, pins, extensionsOn, area, updateCheck, updateTrack } = settings;
  return { theme, grants, pins, extensionsOn, area, updateCheck, updateTrack };
}

// A backup's settings, read whole or refused (QGD-PSN-0008): every key one a
// backup carries, each value one it may have. Not read key by key with
// defaults, as settings.json is: a file that does not say what it should is
// not restored at all.
export function isBackupSettings(value: unknown): value is BackupSettings {
  if (!record(value)) return false;
  const present = Object.keys(value);
  if (present.length !== BACKUP_SETTINGS.length) return false;
  return present.every(key => Object.hasOwn(BACKUP_VALIDATORS, key)
    && BACKUP_VALIDATORS[key as typeof BACKUP_SETTINGS[number]](value[key]));
}

// Restored over this computer's own: where the window is and which notes were
// seen stay as they are.
export function withBackupSettings(here: Settings, restored: BackupSettings): Settings {
  const updateTrack: UpdateTrack = (restored.updateTrack as string) === 'preview' ? 'early' : restored.updateTrack;
  return { ...here, ...restored, updateTrack };
}
