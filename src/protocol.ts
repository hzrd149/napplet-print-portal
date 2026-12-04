export const PROOF_KIND = 21316;
export const CHUNK_BYTES = 12 * 1024;
export const MAX_BYTES = 2 * 1024 * 1024;

export interface Account {
  pubkey: string;
  admin: number;
  owner: number;
  enabled: number;
  printers: string;
  daily_jobs: number;
}

export interface Job {
  id: string;
  owner: string;
  printer: string;
  status: string;
  created: number;
}
