export const PROOF_KIND = 21316;
export const CHUNK_BYTES = 12 * 1024;
export const MAX_BYTES = 2 * 1024 * 1024;
export const TERMINAL_JOB_STATUSES = ['completed', 'cancelled', 'failed', 'rejected'];

export interface Account {
  pubkey: string;
  admin: number;
  owner: number;
  enabled: number;
  printers: string;
  daily_jobs: number;
}

/** A queue in the admin printers view, with its unfinished and today's job counts. */
export interface PrinterStats {
  name: string;
  active: number;
  today: number;
}

/** An account as the admin printers view sees it (no quota). */
export type PrinterAccess = Pick<Account, 'pubkey' | 'admin' | 'owner' | 'enabled' | 'printers'>;

export interface Job {
  id: string;
  owner: string;
  printer: string;
  status: string;
  created: number;
  /** The job's checked `PrintOptions` as JSON; `{}` leaves every setting to the queue. */
  options: string;
  /** Why the job was rejected, failed, stopped, held or cancelled, or why its handoff is unconfirmed. */
  reason?: string | null;
}
