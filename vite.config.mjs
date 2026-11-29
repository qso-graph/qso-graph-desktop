// SPDX-License-Identifier: GPL-3.0-or-later
// The renderer's build. Vite and Svelte (QGD-FRM-0005) for the screens; the
// main and utility processes stay on tsc, because they are Node and have no
// bundling to do.
//
// Output names are pinned rather than hashed. src/policy.ts serves exactly
// three resources over the qg: scheme and nothing else (QGD-PRC-0006), and a
// hashed filename would mean widening that allowlist to a pattern. Three names
// are easier to be sure about than a pattern.
//
// No module-preload polyfill and no inline anything: QGD-SEC-0008 forbids
// inline scripts, and the content policy that enforces it would reject the
// polyfill Vite injects by default.
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

// The version on screen is the one that was built. Read here rather than
// imported, so package.json does not end up in the renderer's bundle.
const version = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

// xterm.js 6.0.0 bypasses documentOverride in DomRenderer's row factory and
// in CoreBrowserTerminal's browser service. Route both through the override
// so rows and the viewport use the terminal's CSP-compatible DOM methods.
function xtermDocumentOverride() {
  let patched = false;
  return {
    name: 'qg-xterm-document-override',
    enforce: 'pre',
    transform(code, id) {
      if (!id.endsWith('/@xterm/xterm/lib/xterm.mjs')) return;
      const replacements = [
        ['this._rowFactory=u.createInstance(Vt,document)', 'this._rowFactory=u.createInstance(Vt,this._document)'],
        ['this._document??typeof window<"u"?window.document:null', 'this._document??(typeof window<"u"?window.document:null)']
      ];
      for (const [original, replacement] of replacements) {
        if (code.split(original).length !== 2) this.error('Recheck the xterm.js document override against the pinned source.');
        code = code.replace(original, replacement);
      }
      patched = true;
      return { code, map: null };
    },
    buildEnd(error) {
      if (!error && !patched) this.error('The xterm.js document override did not run.');
    }
  };
}

export default defineConfig({
  define: {
    __QG_VERSION__: JSON.stringify(version),
  },
  root: 'packages/renderer',
  base: './',
  // configFile is explicit because vite-plugin-svelte looks beside the Vite
  // root, which is src/renderer, and would silently fall back to its defaults —
  // the gallery reads svelte.config.js from the repository root, so without
  // this the two compile components differently and the warning is the only
  // sign of it.
  plugins: [xtermDocumentOverride(), svelte({ configFile: fileURLToPath(new URL('./svelte.config.js', import.meta.url)) })],
  optimizeDeps: { exclude: ['@xterm/xterm'] },
  build: {
    outDir: '../../dist/renderer',
    emptyOutDir: true,
    modulePreload: false,
    cssCodeSplit: false,
    assetsDir: '.',
    sourcemap: true,
    rollupOptions: {
      output: {
        entryFileNames: 'app.js',
        chunkFileNames: 'app-[name].js',
        assetFileNames: assetInfo => (assetInfo.names?.[0]?.endsWith('.css') ? 'style.css' : '[name][extname]')
      }
    }
  }
});
