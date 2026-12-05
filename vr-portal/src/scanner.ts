// Scan a bunker:// QR code with the device camera. On a Quest 3 or 3S (and
// other headsets whose browser exposes the passthrough cameras through
// getUserMedia) this reads a bunker URI shown on the user's phone, so signing
// in needs no typing. Decoding uses the native BarcodeDetector where it reads
// QR codes and falls back to jsQR, loaded only when needed.

/** A scanned bunker URI, normalized, or an error that says what was scanned instead. */
export function parseBunkerScan(text: string): string {
  const value = text.trim().replace(/^nostr:/i, '');
  if (/^nostrconnect:\/\//i.test(value))
    throw Error('That is a nostrconnect code. Make a bunker:// link in your signer app instead, or use SIGNER APP and scan this screen with your phone.');
  if (/^nsec1|^ncryptsec1/i.test(value)) throw Error('That code holds a private key, not a bunker link. Keep it safe and show a bunker:// link instead.');
  if (!/^bunker:\/\//i.test(value)) throw Error('That QR code is not a bunker:// link');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw Error('That bunker link is malformed');
  }
  const pubkey = url.hostname || url.pathname.replace(/^\/+/, '');
  if (!/^[0-9a-f]{64}$/i.test(pubkey)) throw Error('That bunker link has no valid signer key');
  if (!url.searchParams.getAll('relay').some((r) => /^wss?:\/\//i.test(r))) throw Error('That bunker link names no relay');
  return value;
}

/** Whether this browser can open a camera at all (it needs a secure context). */
export function cameraAvailable() {
  return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

type Decode = (video: HTMLVideoElement) => Promise<string[]>;

interface NativeDetector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
interface NativeDetectorClass {
  new (options: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
}

async function makeDecoder(): Promise<Decode> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (Native && (await Native.getSupportedFormats().catch((): string[] => [])).includes('qr_code')) {
    const detector = new Native({ formats: ['qr_code'] });
    return async (video) => (await detector.detect(video)).map((code) => code.rawValue);
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  return async (video) => {
    // A downscaled frame decodes fast enough and still resolves a phone-sized code.
    const scale = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Signer apps in dark mode may show light-on-dark codes.
    const code = jsQR(image.data, image.width, image.height, { inversionAttempts: 'attemptBoth' });
    return code ? [code.data] : [];
  };
}

export interface Scanner<T> {
  /** The live camera preview; move it into the page wherever it should show. */
  video: HTMLVideoElement;
  /** Resolves with the first code `accept` takes, rejects on camera errors or `stop()`. */
  result: Promise<T>;
  stop(): void;
}

/**
 * Open the rear (on a headset, the front-facing passthrough) camera and decode
 * frames until `accept` returns a value. `accept` throws for codes to skip;
 * `onReject` hears why, so the page can tell the user what it saw.
 */
export function startScanner<T>(accept: (text: string) => T, onReject: (e: unknown) => void): Scanner<T> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  let stream: MediaStream | null = null;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rejectStop: (e: Error) => void = () => {};

  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
    video.remove();
    rejectStop(Error('Scan cancelled'));
  };

  const result = new Promise<T>((resolve, reject) => {
    rejectStop = reject;
    void (async () => {
      try {
        if (!cameraAvailable()) throw Error('This browser offers no camera here (it needs HTTPS)');
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        video.srcObject = stream;
        await video.play();
        const decode = await makeDecoder();
        let lastRejected = '';
        const tick = async () => {
          if (stopped) return;
          try {
            if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth) {
              for (const text of await decode(video)) {
                try {
                  // Settle before stop(), which rejects anything still pending as cancelled.
                  resolve(accept(text));
                  return stop();
                } catch (e) {
                  // Report each different wrong code once, not on every frame.
                  if (text !== lastRejected) onReject(e);
                  lastRejected = text;
                }
              }
            }
          } catch (e) {
            console.warn('QR decode failed', e);
          }
          if (!stopped) timer = setTimeout(() => void tick(), 200);
        };
        void tick();
      } catch (e) {
        const name = e instanceof DOMException ? e.name : '';
        if (name === 'NotAllowedError') reject(Error('Camera access was denied. Allow it in the browser settings and try again.'));
        else if (name === 'NotFoundError' || name === 'OverconstrainedError') reject(Error('No camera found on this device'));
        else reject(e);
        stop();
      }
    })();
  });
  return { video, result, stop };
}
