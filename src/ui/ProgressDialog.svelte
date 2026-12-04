<script lang="ts">
  /*
   * A modal XP dialog with the green block progress bar, for multi-step work
   * the user must wait on. Opened with showModal() so focus and input stay in
   * it; Escape is ignored until the work fails and there is an OK to press.
   */
  let {
    title,
    steps,
    step,
    error,
    onclose,
  }: {
    title: string;
    /** `label` is the checklist entry; `detail` explains the step while it runs. */
    steps: { label: string; detail: string }[];
    /** Index of the step in progress. */
    step: number;
    error?: string;
    onclose: () => void;
  } = $props();

  // Never empty while work runs, never full until it is done.
  const value = $derived((step + 1) / (steps.length + 1));

  function modal(node: HTMLDialogElement) {
    node.showModal();
    return () => node.close();
  }
  function focus(node: HTMLButtonElement) {
    node.focus();
  }
</script>

<dialog
  class="window xp-dialog progress-dialog"
  aria-labelledby="progress-dialog-title"
  aria-describedby="progress-dialog-message"
  {@attach modal}
  oncancel={(e) => {
    e.preventDefault();
    if (error) onclose();
  }}
>
  <div class="title-bar">
    <div class="title-bar-text" id="progress-dialog-title">{title}</div>
  </div>
  <div class="window-body">
    <p id="progress-dialog-message" class="xp-dialog-message" aria-live="polite">
      {error ?? steps[step]?.detail}
    </p>
    {#if error}
      <div class="xp-dialog-buttons">
        <button {@attach focus} onclick={onclose}>OK</button>
      </div>
    {:else}
      <progress max="1" {value} aria-label="{title}: step {step + 1} of {steps.length}"></progress>
      <ol class="steps">
        {#each steps as { label }, i (label)}
          <li class:done={i < step} class:current={i === step}>
            <span class="mark" aria-hidden="true">{i < step ? '✓' : i === step ? '▸' : ''}</span>{label}
          </li>
        {/each}
      </ol>
    {/if}
  </div>
</dialog>
