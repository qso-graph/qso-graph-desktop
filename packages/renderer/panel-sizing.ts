// SPDX-License-Identifier: GPL-3.0-or-later
import type { TerminalSize } from '../terminals/program-register.js';

type Growth = number | 'maximized' | undefined;
type Measure = () => Promise<TerminalSize | undefined>;

interface StartFit {
  size: TerminalSize;
  minimum: TerminalSize;
  height: number;
  heightLimit: number;
  maximized: boolean;
  showAlone?: Measure;
  measure: Measure;
}

export function fitsTerminal(size: TerminalSize | undefined, minimum: TerminalSize): boolean {
  return size !== undefined && size.cols >= minimum.cols && size.rows >= minimum.rows;
}

export function terminalPanelSizing(showGrowth: (value: Growth) => void, saveHeight: (height: number) => Promise<void>) {
  return {
    async grow({ size, minimum, height, heightLimit, maximized, showAlone, measure }: StartFit): Promise<void> {
      if (fitsTerminal(size, minimum)) return;
      if (showAlone && fitsTerminal(await showAlone(), minimum)) return;
      if (maximized) return;

      // Measure the actual grid at each height. Padding, font metrics and
      // the page's share of the available space are already in that fit.
      const fitsAt = async (candidate: number) => {
        showGrowth(candidate);
        return fitsTerminal(await measure(), minimum);
      };
      if (!await fitsAt(heightLimit)) {
        showGrowth('maximized');
        await measure();
        return;
      }
      let low = Math.min(height + 1, heightLimit);
      let high = heightLimit;
      while (low < high) {
        const middle = Math.floor((low + high) / 2);
        if (await fitsAt(middle)) high = middle;
        else low = middle + 1;
      }
      showGrowth(low);
      await measure();
    },
    restore(): void { showGrowth(undefined); },
    async resize(height: number): Promise<void> {
      showGrowth(undefined);
      await saveHeight(height);
    }
  };
}
