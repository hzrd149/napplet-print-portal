<script lang="ts">
  /*
   * Share the connected server: the NAP-INTENT convention URI and a public
   * Kehto Paja link that opens this napplet on it. Each field is read-only
   * text the user can select; Copy tries the clipboard and otherwise selects
   * the text for a manual copy.
   */
  let { fields, onclose }: { fields: { id: string; label: string; value: string }[]; onclose: () => void } = $props();
  let status = $state('');

  function modal(node: HTMLDialogElement) {
    node.showModal();
    return () => node.close();
  }
  function select(id: string) {
    const area = document.getElementById(id) as HTMLTextAreaElement | null;
    area?.focus();
    area?.select();
  }
  async function copy(field: { id: string; label: string; value: string }) {
    select(field.id);
    try {
      await navigator.clipboard.writeText(field.value);
      status = `Copied the ${field.label.toLowerCase()}.`;
    } catch {
      status = 'The host blocked the clipboard. The text is selected; press Ctrl+C to copy it.';
    }
  }
</script>

<dialog
  class="window xp-dialog share-dialog"
  aria-labelledby="share-dialog-title"
  {@attach modal}
  oncancel={(e) => {
    e.preventDefault();
    onclose();
  }}
>
  <div class="title-bar">
    <div class="title-bar-text" id="share-dialog-title">Share print server</div>
  </div>
  <div class="window-body">
    {#each fields as field (field.id)}
      <div class="stack share-field">
        <label for={field.id}>{field.label}:</label>
        <textarea id={field.id} readonly rows="3" value={field.value} onfocus={(e) => e.currentTarget.select()}></textarea>
        <div class="row">
          <button onclick={() => copy(field)}>Copy</button>
        </div>
      </div>
    {/each}
    <p class="dim" aria-live="polite">{status || 'Anyone with the link can open the napplet on this server; only allowlisted accounts can print.'}</p>
    <div class="xp-dialog-buttons">
      <button onclick={onclose}>Close</button>
    </div>
  </div>
</dialog>
