<script lang="ts">
  import type { PickedFile } from '../api.js';
  import { openPdf, renderPage, type PdfDocument, type PdfLoad } from '../pdf.js';

  let { file }: { file: PickedFile } = $props();

  let width = $state(0);
  let canvas = $state<HTMLCanvasElement>();
  let url = $state('');
  let doc = $state.raw<PdfDocument>();
  let pages = $state(0),
    page = $state(1),
    status = $state('');
  const reason = (e: unknown) => `Preview unavailable: ${e instanceof Error ? e.message : String(e)}`;

  // Load the picked file: an object URL for images, a pdf.js document for PDFs.
  $effect(() => {
    const { bytes, format } = file;
    page = 1;
    pages = 0;
    doc = undefined;
    status = '';
    url = '';
    if (format.preview === 'image') {
      const href = URL.createObjectURL(new Blob([bytes], { type: format.mime }));
      url = href;
      return () => URL.revokeObjectURL(href);
    }
    if (format.preview !== 'pdf') return;
    let live = true,
      loading: PdfLoad | undefined;
    status = 'Loading preview…';
    openPdf(bytes)
      .then((task) => {
        loading = task;
        if (!live) return void task.destroy();
        return task.promise.then((loaded) => {
          if (!live) return;
          doc = loaded;
          pages = loaded.numPages;
          status = '';
        });
      })
      .catch((e) => {
        if (live) status = reason(e);
      });
    return () => {
      live = false;
      void loading?.destroy();
    };
  });

  // Draw the current page. Renders run one at a time on the shared canvas; a
  // superseded one is cancelled. Width is bucketed so resizing redraws rarely.
  let drawing: Promise<void> = Promise.resolve();
  $effect(() => {
    const current = doc,
      number = page,
      target = canvas,
      fit = Math.ceil(width / 160) * 160;
    if (!current || !target || !fit) return;
    const controller = new AbortController();
    drawing = drawing
      .then(() => (controller.signal.aborted ? undefined : renderPage(current, number, target, fit, controller.signal)))
      .catch((e) => {
        if (!controller.signal.aborted) status = reason(e);
      });
    return () => controller.abort();
  });
</script>

<div class="preview" bind:clientWidth={width}>
  {#if file.format.preview === 'image'}
    {#if url}<img src={url} alt="Preview of {file.name}" />{/if}
  {:else if file.format.preview === 'pdf'}
    <canvas bind:this={canvas} hidden={!pages || !!status} aria-label="Page {page} of {file.name}"></canvas>
    {#if status}<p class="dim">{status}</p>{/if}
  {:else}
    <p class="dim">No preview for {file.format.label} files.</p>
  {/if}
</div>
{#if pages}
  <div class="row pager">
    {#if pages > 1}
      <button title="Previous page" aria-label="Previous page" disabled={page <= 1} onclick={() => page--}>‹</button>
    {/if}
    <span class="dim" aria-live="polite">Page {page} of {pages}</span>
    {#if pages > 1}
      <button title="Next page" aria-label="Next page" disabled={page >= pages} onclick={() => page++}>›</button>
    {/if}
  </div>
{/if}
