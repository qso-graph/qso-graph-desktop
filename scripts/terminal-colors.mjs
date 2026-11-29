// SPDX-License-Identifier: GPL-3.0-or-later
import { expect } from '@playwright/test';

// The fixture prints four underlined swatches in row one. Underlining gives
// each glyph a solid foreground pixel even at fractional scale factors.
const swatches = [
  { label: 'default foreground', text: 'HHHH', rgb: [237, 242, 248], col: 0 },
  { label: '24-bit foreground', text: 'MMMM', rgb: [201, 125, 245], col: 5 },
  { label: '256-color foreground', text: 'EEEE', rgb: [0, 255, 255], col: 10 },
  { label: 'basic ANSI foreground', text: 'WWWW', rgb: [196, 160, 0], col: 15 }
];

export function webglCanvas(screen) {
  return screen.locator('.xterm-screen > canvas:not([class])');
}

export async function preserveWebglPixels(page) {
  // Read the actual drawing buffer after the browser composites the canvas.
  // Preserve it in the test only, to keep the production renderer's default.
  await page.evaluate(() => {
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, options) {
      return getContext.call(this, type, type === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options);
    };
  });
}

export async function expectWebglColors(screen) {
  const canvas = webglCanvas(screen);
  await expect(canvas).toBeVisible();
  // The DOM renderer adds aria-hidden row and selection containers here.
  await expect(screen.locator('.xterm-screen > div[aria-hidden="true"]')).toHaveCount(0);
  await expect.poll(() => canvas.evaluate((element, expected) => {
    const gl = element.getContext('webgl2');
    const measure = new OffscreenCanvas(1, 1).getContext('2d');
    measure.font = '13px monospace';
    const metrics = measure.measureText('W');
    const width = Math.floor(metrics.width * devicePixelRatio);
    const height = Math.ceil((metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) * devicePixelRatio);
    return expected.filter(({ col, rgb }) => {
      const pixels = new Uint8Array(width * 4 * height * 4);
      // WebGL reads from the bottom. Sample the four glyph cells in row one.
      gl.readPixels(col * width, gl.drawingBufferHeight - height, width * 4, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] === rgb[0] && pixels[i + 1] === rgb[1] && pixels[i + 2] === rgb[2] && pixels[i + 3] === 255) return false;
      }
      return true;
    }).map(({ label }) => label);
  }, swatches), { timeout: 10_000, message: 'WebGL swatches missing their foreground color' }).toEqual([]);
}

export async function expectDomColors(screen) {
  await expect(webglCanvas(screen)).toHaveCount(0);
  const row = screen.locator('.xterm-rows > div').first();
  for (const { label, text, rgb } of swatches) {
    await expect(row.getByText(text, { exact: true }), label).toHaveCSS('color', `rgb(${rgb.join(', ')})`);
  }
}

export async function loseWebglContext(screen) {
  await webglCanvas(screen).evaluate(canvas => {
    const extension = canvas.getContext('webgl2').getExtension('WEBGL_lose_context');
    if (!extension) throw new Error('The WebGL test needs WEBGL_lose_context.');
    extension.loseContext();
  });
  // xterm.js waits about three seconds for a lost context to come back, and on
  // the way may remove its canvas and make a new one. Where the context comes
  // back (Windows under ANGLE, macOS), WebGL carries on; where it does not
  // (Linux), the panel falls back to the DOM renderer. Both are correct, so the
  // state is read once it has settled, after that wait, and the test says which.
  await new Promise(resolve => setTimeout(resolve, 5_000));
  if (await webglCanvas(screen).count() === 0) return 'dom';
  const live = await webglCanvas(screen).evaluate(canvas => {
    const context = canvas.getContext('webgl2');
    return Boolean(context) && !context.isContextLost();
  });
  if (!live) throw new Error('After the WebGL context was lost, the terminal neither recovered it nor fell back to the DOM.');
  return 'restored';
}
