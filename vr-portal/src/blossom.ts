// Large documents travel as an AES-GCM encrypted blob on the user's Blossom
// servers; the print server gets the key over the encrypted CVM channel and
// the file hosts only ever see ciphertext.
import { multiServerUpload } from 'blossom-client-sdk/actions/multi-server';
import { createUploadAuth } from 'blossom-client-sdk/auth';
import { encryptDocument, formatBlossomUri, type BlobRef } from '../../napplet/src/blob.js';
import type { EventTemplate, SignedEvent } from './cvm.js';

export interface BlobSigner {
  signEvent(template: EventTemplate): Promise<SignedEvent>;
}

/** Encrypt `bytes`, upload the ciphertext to `servers`, and describe where the print server finds it. */
export async function uploadEncrypted(
  bytes: Uint8Array<ArrayBuffer>,
  user: string,
  servers: string[],
  signer: BlobSigner,
  onProgress: (share: number, note: string) => void,
): Promise<BlobRef> {
  onProgress(0, 'Encrypting');
  const sealed = await encryptDocument(bytes);
  const blob = new Blob([sealed.ciphertext], { type: 'application/octet-stream' });
  let finished = 0;
  const results = await multiServerUpload(servers, blob, {
    onAuth: (_server, sha256) => createUploadAuth((draft) => signer.signEvent(draft), sha256),
    onStart: (server) => onProgress(finished / servers.length, `Uploading to ${new URL(server).host}`),
    onUpload: () => onProgress(++finished / servers.length, 'Uploaded'),
    onError: (server, _sha, _blob, error) => console.warn(`Blossom upload to ${server} failed`, error),
  });
  const https = [...results.values()]
    .filter((b) => b.sha256 === sealed.sha256)
    .map((b) => b.url)
    .filter((u) => u.startsWith('https://'));
  if (!https.length) throw Error('No Blossom server accepted the upload');
  const urls = [...new Set(https)].slice(0, 4);
  // A BUD-10 URI also lets the server find the blob on the user's other servers.
  urls.push(
    formatBlossomUri({
      sha256: sealed.sha256,
      extension: '',
      servers: https.map((u) => new URL(u).origin),
      authors: [user],
      size: sealed.ciphertext.length,
    }),
  );
  return { urls, sha256: sealed.sha256, key: sealed.key, iv: sealed.iv };
}
