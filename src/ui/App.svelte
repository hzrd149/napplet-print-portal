<script lang="ts">
  import { onMount } from 'svelte';
  import { identity } from '@napplet/sdk';
  import { runtimeHasDomain } from '../domain-availability.js';
  import { OPTIONAL_NAPS, REQUIRED_NAPS } from '../naps.js';
  import Portal from './Portal.svelte';
  // Injected domains are fixed for the load, so one check at startup suffices.
  const shell = Boolean((window as Window & { napplet?: unknown }).napplet);
  const required = REQUIRED_NAPS.map((nap) => ({ ...nap, present: runtimeHasDomain(nap.domain) }));
  const optional = OPTIONAL_NAPS.map((nap) => ({ ...nap, present: runtimeHasDomain(nap.domain) }));
  const missing = required.filter((nap) => !nap.present);
  const names = new Intl.ListFormat('en', { type: 'conjunction' }).format(missing.map((nap) => nap.name));
  let user = $state('');
  let message = $state('Reading shell identity…');
  onMount(() => {
    if (missing.length) return;
    let changed = false;
    function set(value: string) {
      user = value;
      message = 'Sign in to the host app to print.';
    }
    const sub = identity.onChanged((value) => {
      changed = true;
      set(value);
    });
    identity
      .getPublicKey()
      .then((value) => {
        if (!changed) set(value);
      })
      .catch(() => (message = 'Shell identity unavailable.'));
    return () => sub.close();
  });
</script>

{#if missing.length}
  <div class="window xp-fill xp-frameless">
    <div class="window-body unsupported" data-select="text">
      <p class="warning" role="alert">
        <span aria-hidden="true">⚠</span>
        {shell ? 'This shell cannot run Print Portal.' : 'Print Portal must run inside a napplet shell.'}
      </p>
      <p>
        {#if shell}
          It does not offer {names}, which Print Portal needs to sign you in and
          send documents to a print server. Open it in a shell that supports
          {missing.length === 1 ? 'this API' : 'these APIs'}, or ask the shell's developers to add
          {missing.length === 1 ? 'it' : 'them'}.
        {:else}
          It is a napplet: a sandboxed Nostr app that a shell loads and gives access to your account and relays. On its
          own, as a plain web page, it cannot sign in or print. Open it from a napplet shell.
        {/if}
      </p>
      <fieldset class="group">
        <legend>Required</legend>
        <ul class="naps">
          {#each required as nap (nap.domain)}
            <li class:missing={!nap.present}>
              <span class="mark" aria-hidden="true">{nap.present ? '✓' : '✗'}</span>
              <span><b>{nap.name}</b> · {nap.present ? 'available' : 'missing'}<br /><span class="dim">{nap.use}</span></span>
            </li>
          {/each}
        </ul>
      </fieldset>
      <fieldset class="group">
        <legend>Optional</legend>
        <ul class="naps">
          {#each optional as nap (nap.domain)}
            <li>
              <span class="mark" aria-hidden="true">{nap.present ? '✓' : '–'}</span>
              <span><b>{nap.name}</b> · {nap.present ? 'available' : 'not available'}<br /><span class="dim">{nap.use}</span></span>
            </li>
          {/each}
        </ul>
      </fieldset>
    </div>
    <div class="status-bar"><p class="status-bar-field">Unsupported shell</p></div>
  </div>
{:else if user}{#key user}<Portal {user} />{/key}{:else}
  <div class="window xp-fill xp-frameless">
    <div class="window-body"><p>{message}</p></div>
    <div class="status-bar"><p class="status-bar-field">Not signed in</p></div>
  </div>
{/if}
