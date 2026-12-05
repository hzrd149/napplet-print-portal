// PDF preview through pdf.js. The napplet's sandbox CSP sets `worker-src
// 'none'` and `connect-src 'none'`, so pdf.js runs its "worker" on the main
// thread (via `globalThis.pdfjsWorker`) and fetches nothing: no standard font
// data, CMaps, ICC profiles or wasm decoders. Fonts a PDF does not embed fall
// back to system fonts. Both modules load on first use, not at startup.
type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');

let loading: Promise<PdfJs> | undefined;

function load() {
  return (loading ??= Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.mjs'),
  ]).then(([pdfjs, worker]) => {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
    return pdfjs;
  }));
}

export type PdfLoad = ReturnType<PdfJs['getDocument']>;
export type PdfDocument = Awaited<PdfLoad['promise']>;

/**
 * Start opening a PDF from memory; `destroy()` the returned task to free it.
 * The bytes are copied, since pdf.js takes ownership of its buffer.
 */
export async function openPdf(bytes: Uint8Array): Promise<PdfLoad> {
  const { getDocument } = await load();
  return getDocument({
    data: bytes.slice(),
    useSystemFonts: true,
    useWorkerFetch: false,
    useWasm: false,
    enableXfa: false,
    disableWorkerRendering: true,
  });
}

/**
 * Draw one page (1-based) into `canvas`, fitting `width` CSS pixels. Aborting
 * cancels the render; callers must not start another render on the same
 * canvas until this one settles.
 */
export async function renderPage(
  doc: PdfDocument,
  number: number,
  canvas: HTMLCanvasElement,
  width: number,
  signal: AbortSignal,
) {
  const page = await doc.getPage(number);
  if (signal.aborted) return;
  const base = page.getViewport({ scale: 1 });
  const ratio = globalThis.devicePixelRatio || 1;
  // Cap the backing store so a poster-sized page cannot exhaust memory.
  const scale = Math.min((width * ratio) / base.width, 4096 / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  const task = page.render({ canvas, viewport });
  const cancel = () => task.cancel();
  signal.addEventListener('abort', cancel, { once: true });
  try {
    await task.promise;
  } catch (e) {
    if (!signal.aborted) throw e;
  } finally {
    signal.removeEventListener('abort', cancel);
    page.cleanup();
  }
}
