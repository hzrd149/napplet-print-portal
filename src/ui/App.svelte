<script lang="ts">
  import { onMount } from 'svelte';
  import { identity } from '@napplet/sdk';
  import { runtimeHasDomain } from '../domain-availability.js';
  import Portal from './Portal.svelte';
  let user = $state('');
  let message = $state('Reading shell identity…');
  onMount(() => {
    if (!['identity', 'outbox', 'cvm', 'fs'].every(runtimeHasDomain)) {
      message = 'Open in a host with identity, outbox, CVM and file access.';
      return;
    }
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

{#if user}{#key user}<Portal {user} />{/key}{:else}
  <div class="window xp-fill xp-frameless">
    <div class="window-body"><p>{message}</p></div>
    <div class="status-bar"><p class="status-bar-field">Not signed in</p></div>
  </div>
{/if}
