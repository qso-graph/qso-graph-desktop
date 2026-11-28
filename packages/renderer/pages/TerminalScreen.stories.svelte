<!-- SPDX-License-Identifier: GPL-3.0-or-later -->
<script module>
  import { defineMeta } from '@storybook/addon-svelte-csf';
  import TerminalScreen from './TerminalScreen.svelte';

  const { Story } = defineMeta({ title: 'Shell/Terminal screen', component: TerminalScreen });
</script>

{#snippet sample(theme)}
  <div style="display:flex;height:180px">
    <TerminalScreen id="sample" run={0} name="Sample spots" scrollback={5000} screenReader={true} running={false} visible={true}
      {theme} onReady={screen => screen?.write(new TextEncoder().encode('Sample from Q9XYZ\r\n14.074 MHz  FT8'), () => {})}
      onInput={() => {}} onSize={() => {}} />
  </div>
{/snippet}

<Story name="Dark">{@render sample('dark')}</Story>
<Story name="Light">{@render sample('light')}</Story>
