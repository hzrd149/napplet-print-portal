import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { CHUNK_BYTES, MAX_BYTES, TERMINAL_JOB_STATUSES, type Account, type Job } from '../../napplet/src/protocol.ts';
import { FORMATS, PDF, sniffFormat } from '../../napplet/src/formats.ts';
import { checkOptions, type PrintCapabilities, type PrintOptions } from '../../napplet/src/print-options.ts';
import { npub, shortKey } from '../../napplet/src/names.ts';
import { decryptDocument, TAG_BYTES, type BlobRef } from '../../napplet/src/blob.ts';
import type { Downloader } from './blob.ts';

/** A short npub for console lines, matching what the napplet shows for the account. */
export const who = (pubkey: string) => shortKey(npub(pubkey));
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** A definitive negative Print-Job response from CUPS. */
export class PrintRejected extends Error {}

export interface Queue {
  submit(printer: string, title: string, document: Buffer, format: string, options?: PrintOptions): Promise<number>;
  /** The queue's `document-format-supported` MIME types. */
  formats(printer: string): Promise<string[]>;
  capabilities(printer: string): Promise<PrintCapabilities>;
  /** `reason` explains a held, stopped, cancelled, failed or untraceable job; null when there is nothing to say. */
  inspect(title: string, printer: string, cupsId: number | null, cancel: boolean): Promise<JobState>;
  finished(printer: string): Promise<Map<string, JobState & { id: number }>>;
}

export interface JobState {
  status: string;
  reason?: string | null;
}

const unfinishedJob = `status NOT IN ('${TERMINAL_JOB_STATUSES.join("','")}')`;

interface StoredJob extends Job {
  cups_id: number | null;
  reason: string | null;
}
interface Upload {
  owner: string;
  size: number;
  digest: string;
  /** JSON `BlobRef` when the document is downloaded instead of sent in chunks. */
  blob: string | null;
}

/** Documents the server downloads as encrypted blobs; null when the operator turned downloads off. */
export interface BlobPolicy {
  maxBytes: number;
  download: Downloader;
}

const MiB = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MiB`;
export class Portal {
  /** Queue capabilities change only when the operator reconfigures CUPS. */
  private capabilityCache = new Map<string, { value: Promise<PrintCapabilities>; expires: number }>();
  constructor(
    readonly db: Database,
    readonly queues: string[],
    readonly cups: Queue,
    readonly blobs: BlobPolicy | null = null,
  ) {
    db.exec(`PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS users(pubkey TEXT PRIMARY KEY, admin INTEGER NOT NULL DEFAULT 0,
        enabled INTEGER NOT NULL DEFAULT 1, printers TEXT NOT NULL DEFAULT '', daily_jobs INTEGER NOT NULL DEFAULT 10);
      DROP VIEW IF EXISTS main.accounts; DROP TABLE IF EXISTS server_owner;
      CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY,owner TEXT,size INTEGER,digest TEXT,expires INTEGER);
      CREATE TABLE IF NOT EXISTS chunks(upload TEXT REFERENCES uploads(id) ON DELETE CASCADE, pos INTEGER, data BLOB, PRIMARY KEY(upload,pos));
      CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY,owner TEXT,printer TEXT,status TEXT,created INTEGER,cups_id INTEGER);
      CREATE TABLE IF NOT EXISTS audit(actor TEXT,action TEXT,target TEXT,detail TEXT,created INTEGER);`);
    const columns = db.query<{ name: string }, []>('PRAGMA table_info(jobs)').all().map((c) => c.name);
    if (!columns.includes('options')) db.exec("ALTER TABLE jobs ADD COLUMN options TEXT NOT NULL DEFAULT '{}'");
    if (!columns.includes('reason')) db.exec('ALTER TABLE jobs ADD COLUMN reason TEXT');
    const uploadColumns = db.query<{ name: string }, []>('PRAGMA table_info(uploads)').all().map((c) => c.name);
    if (!uploadColumns.includes('blob')) db.exec('ALTER TABLE uploads ADD COLUMN blob TEXT');
    this.accountsView();
  }
  /** The server owner, from OWNER on every start; null until `setOwner`. Never stored. */
  owner: string | null = null;
  /** `accounts` is `users` plus the `owner` flag, as a per-connection view over the configured owner. */
  private accountsView() {
    this.db.exec(`DROP VIEW IF EXISTS temp.accounts;
      CREATE TEMP VIEW accounts AS SELECT users.*, ${this.owner ? `users.pubkey='${this.owner}'` : '0'} AS owner FROM users`);
  }
  /** What `printer` supports, cached for a minute; a failed lookup is not cached. */
  capabilities(printer: string) {
    const now = Date.now();
    const hit = this.capabilityCache.get(printer);
    if (hit && hit.expires > now) return hit.value;
    const value = this.cups.capabilities(printer);
    this.capabilityCache.set(printer, { value, expires: now + 60_000 });
    value.catch((error) => {
      this.capabilityCache.delete(printer);
      console.log(`CUPS: could not read the settings of ${printer}: ${errorText(error)}`);
    });
    return value;
  }
  /**
   * Make `pubkey` (hex) the owner for this process: the configuration is the source of truth.
   * The owner's account is created, or enabled and made an admin, so they can always sign in.
   * A previous owner keeps their account as it was, without owner rights.
   */
  setOwner(pubkey: string) {
    if (!/^[0-9a-f]{64}$/.test(pubkey)) throw Error('Invalid owner: expected a hex public key');
    const before = this.db.query<Account, [string]>('SELECT * FROM users WHERE pubkey=?').get(pubkey);
    this.db.run(
      'INSERT INTO users(pubkey,admin,enabled) VALUES(?,1,1) ON CONFLICT(pubkey) DO UPDATE SET admin=1,enabled=1',
      [pubkey],
    );
    if (!before) console.log(`Created an account for the owner ${who(pubkey)}`);
    else if (!before.admin || !before.enabled) console.log(`Enabled the owner ${who(pubkey)} as an administrator`);
    this.owner = pubkey;
    this.accountsView();
  }
  user(key: string) {
    const user = this.db.query<Account, [string]>('SELECT * FROM accounts WHERE pubkey=?').get(key);
    if (!user?.enabled) throw Error('Account not enabled on this server');
    return user;
  }
  /** Record an admin action; `summary` replaces a long `detail` in the terminal log. */
  audit(actor: string, action: string, target: string, detail: string, summary: unknown = detail || undefined) {
    this.db.run('INSERT INTO audit VALUES(?,?,?,?,?)', [actor, action, target, detail, Date.now()]);
    const about = typeof summary === 'string' ? summary : JSON.stringify(summary);
    console.log(`Admin ${who(actor)}: ${action} ${action === 'cancel' ? target : who(target)}${about ? ` ${about}` : ''}`);
  }
  edit(
    actor: string,
    key: string,
    change: {
      create?: boolean;
      admin?: boolean;
      enabled?: boolean;
      printers?: string[];
      previous_printers?: string;
      daily_jobs?: number;
    },
  ) {
    this.db
      .transaction(() => {
        if (!this.user(actor).owner) throw Error('Server owner required');
        if (actor === key && (change.admin === false || change.enabled === false))
          throw Error('The server owner must remain enabled and an administrator');
        if (change.create) this.db.run('INSERT INTO users(pubkey) VALUES(?)', [key]);
        const before = this.db.query<Account, [string]>('SELECT * FROM users WHERE pubkey=?').get(key);
        if (!before) throw Error('Unknown account');
        if (change.printers?.some((p) => !this.queues.includes(p))) throw Error('Unknown queue');
        if (change.printers && change.previous_printers !== undefined && change.previous_printers !== before.printers)
          throw Error('Printer grants changed. Refresh and reopen this account before editing its grants.');
        this.db.run('UPDATE users SET admin=?,enabled=?,printers=?,daily_jobs=? WHERE pubkey=?', [
          Number(change.admin ?? before.admin),
          Number(change.enabled ?? before.enabled),
          change.printers?.join(',') ?? before.printers,
          change.daily_jobs ?? before.daily_jobs,
          key,
        ]);
        const { previous_printers: _p, create: _c, pubkey: _k, ...changed } = change as typeof change & { pubkey?: string };
        this.audit(actor, 'account', key, JSON.stringify({ before, change }), changed);
      })
      .immediate();
  }
  /** Grant or revoke one queue for one account. Admins may do this; the owner's grants stay the owner's. */
  grant(actor: string, printer: string, key: string, granted: boolean) {
    this.db
      .transaction(() => {
        const admin = this.user(actor);
        if (!admin.admin) throw Error('Administrator required');
        if (!this.queues.includes(printer)) throw Error('Unknown queue');
        const target = this.db.query<Account, [string]>('SELECT * FROM accounts WHERE pubkey=?').get(key);
        if (!target) throw Error('Unknown account');
        if (target.owner && !admin.owner) throw Error("Only the server owner can change the owner's printers");
        const held = new Set(target.printers.split(',').filter(Boolean));
        if (granted === held.has(printer)) return;
        if (granted) held.add(printer);
        else held.delete(printer);
        const printers = this.queues.filter((q) => held.has(q)).join(',');
        this.db.run('UPDATE users SET printers=? WHERE pubkey=?', [printers, key]);
        this.audit(actor, granted ? 'grant' : 'revoke', key, printer);
      })
      .immediate();
  }
  /** Refresh known terminal states in one CUPS lookup per queue with pending jobs. */
  async printerStats() {
    const pending = this.db.query<StoredJob, []>(`SELECT * FROM jobs WHERE ${unfinishedJob}`).all();
    const byQueue = Map.groupBy(pending, (job) => job.printer);
    const lookups = await Promise.all(this.queues.filter((name) => byQueue.has(name)).map(async (name) => ({
      jobs: byQueue.get(name)!,
      // An unavailable scheduler or expired CUPS history leaves the last known status intact.
      finished: await this.cups.finished(name).catch((error) => {
        console.log(`CUPS: could not check finished jobs on ${name}: ${errorText(error)}`);
        return null;
      }),
    })));
    const markFinished = this.db.query(
      `UPDATE jobs SET status=?,reason=?,cups_id=COALESCE(cups_id,?) WHERE id=? AND ${unfinishedJob}
        AND (cups_id IS NULL OR cups_id=?)`,
    );
    this.db.transaction(() => {
      for (const { jobs, finished } of lookups) {
        if (!finished) continue;
        for (const job of jobs) {
          const match = finished.get(job.id);
          if (match && markFinished.run(match.status, match.reason ?? null, match.id, job.id, match.id).changes)
            this.logStatus(job, match);
        }
      }
    })();
    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    const rows = this.db
      .query<{ printer: string; active: number; today: number }, [number]>(
        `SELECT printer, SUM(${unfinishedJob}) AS active,
          SUM(created>=? AND status<>'rejected') AS today FROM jobs GROUP BY printer`,
      )
      .all(midnight.getTime());
    return this.queues.map((name) => {
      const row = rows.find((r) => r.printer === name);
      return { name, active: row?.active ?? 0, today: row?.today ?? 0 };
    });
  }
  jobsToday(owner: string) {
    const midnight = new Date();
    midnight.setUTCHours(0, 0, 0, 0);
    return this.db
      .query<{ n: number }, [string, number]>(
        "SELECT COUNT(*) n FROM jobs WHERE owner=? AND created>=? AND status<>'rejected'",
      )
      .get(owner, midnight.getTime())!.n;
  }
  expire() {
    const { changes } = this.db.run('DELETE FROM uploads WHERE expires<=?', [Date.now()]);
    if (changes) console.log(`Expired ${changes} unfinished upload${changes === 1 ? '' : 's'}`);
  }
  remove(actor: string, key: string) {
    this.db.transaction(() => {
      if (!this.user(actor).owner) throw Error('Server owner required');
      if (actor === key) throw Error('Cannot remove the server owner');
      if (!this.db.run('DELETE FROM users WHERE pubkey=?', [key]).changes) throw Error('Unknown account');
      this.db.run('DELETE FROM uploads WHERE owner=?', [key]);
      this.audit(actor, 'remove', key, '');
    }).immediate();
  }
  /** The largest document this server downloads as a blob; 0 when it does not. */
  get maxBlobBytes() {
    return this.blobs?.maxBytes ?? 0;
  }
  begin(owner: string, id: string, size: number, digest: string, blob?: BlobRef) {
    if (!this.user(owner).printers) throw Error('No printer grant');
    this.expire();
    const ref = blob ? JSON.stringify({ urls: blob.urls, sha256: blob.sha256, key: blob.key, iv: blob.iv }) : null;
    const current = this.db.query<Upload, [string]>('SELECT * FROM uploads WHERE id=?').get(id);
    if (current) {
      if (current.owner !== owner || current.size !== size || current.digest !== digest || current.blob !== ref)
        throw Error('Upload conflict');
    } else {
      if (blob && !this.blobs) throw Error('This print server does not download documents');
      if (size < 1 || size > (blob ? this.maxBlobBytes : MAX_BYTES))
        throw Error(`Document too large: this print server takes up to ${MiB(blob ? this.maxBlobBytes : MAX_BYTES)}`);
      const row = this.db
        .query<{ n: number }, [string]>('SELECT COUNT(*) n FROM uploads WHERE owner=?')
        .get(owner)!;
      if (row.n >= 3) throw Error('Upload limit reached');
      this.db.run('INSERT INTO uploads(id,owner,size,digest,expires,blob) VALUES(?,?,?,?,?,?)', [
        id,
        owner,
        size,
        digest,
        Date.now() + 900_000,
        ref,
      ]);
      console.log(`Upload ${id} started by ${who(owner)} (${size} bytes${blob ? ', as a blob' : ''})`);
    }
    return {
      positions: this.db
        .query<{ pos: number }, [string]>('SELECT pos FROM chunks WHERE upload=?')
        .all(id)
        .map((r) => r.pos),
    };
  }
  private upload(owner: string, id: string) {
    const row = this.db
      .query<Upload, [string, string, number]>('SELECT * FROM uploads WHERE id=? AND owner=? AND expires>?')
      .get(id, owner, Date.now());
    if (!row) throw Error('Upload unavailable');
    return row;
  }
  put(owner: string, id: string, pos: number, data: string) {
    if (!this.user(owner).printers) throw Error('No printer grant');
    const upload = this.upload(owner, id);
    if (upload.blob) throw Error('This upload is downloaded by the server, not sent in chunks');
    const bytes = Buffer.from(data, 'base64');
    if (
      !Number.isSafeInteger(pos) ||
      pos < 0 ||
      pos % CHUNK_BYTES ||
      pos >= upload.size ||
      bytes.length !== Math.min(CHUNK_BYTES, upload.size - pos) ||
      bytes.toString('base64') !== data
    )
      throw Error('Invalid chunk');
    const previous = this.db
      .query<{ data: Uint8Array }, [string, number]>('SELECT data FROM chunks WHERE upload=? AND pos=?')
      .get(id, pos);
    if (previous && !bytes.equals(previous.data)) throw Error('Conflicting chunk');
    this.db.run('INSERT OR IGNORE INTO chunks VALUES(?,?,?)', [id, pos, bytes]);
  }
  job(id: string) {
    return this.db.query<StoredJob, [string]>('SELECT * FROM jobs WHERE id=?').get(id);
  }
  /** The portal formats `printer` accepts: PDF always, plus each other one CUPS lists for the queue. */
  async formats(printer: string) {
    let supported: string[] = [];
    try {
      supported = await this.cups.formats(printer);
    } catch (error) {
      // Without an answer offer only PDF, which every queue has always taken.
      console.log(`CUPS: could not read the file types of ${printer}, offering PDF only: ${errorText(error)}`);
    }
    return FORMATS.map((f) => f.mime).filter((mime) => mime === PDF || supported.includes(mime));
  }
  private existing(owner: string, id: string, printer: string) {
    const prior = this.job(id);
    if (prior && (prior.owner !== owner || prior.printer !== printer)) throw Error('Job conflict');
    return prior;
  }
  async submit(owner: string, id: string, printer: string, requested: PrintOptions = {}) {
    const user = this.user(owner);
    const prior = this.existing(owner, id, printer);
    if (prior) return prior;
    if (!this.queues.includes(printer) || !user.printers.split(',').includes(printer))
      throw Error('Printer access denied');
    let options: PrintOptions = {};
    if (Object.keys(requested).length) {
      const caps = await this.capabilities(printer).catch(() => {
        throw Error('Printer settings are unavailable; try again');
      });
      options = checkOptions(requested, caps);
    }
    const upload = this.upload(owner, id);
    const document = upload.blob ? await this.fetchBlob(id, upload) : this.chunked(id);
    if (document.length !== upload.size || createHash('sha256').update(document).digest('hex') !== upload.digest)
      throw Error('Incomplete upload');
    const format = sniffFormat(document);
    if (!format || !(await this.formats(printer)).includes(format))
      throw Error(`${printer} cannot print this file type`);
    const created = this.db
      .transaction(() => {
        // A concurrent retry may have committed the job while the formats were checked.
        if (this.existing(owner, id, printer)) return false;
        if (this.jobsToday(owner) >= user.daily_jobs) throw Error('Daily job quota reached');
        this.db.run('INSERT INTO jobs(id,owner,printer,status,created,cups_id,options) VALUES(?,?,?,?,?,NULL,?)', [
          id,
          owner,
          printer,
          'unknown',
          Date.now(),
          JSON.stringify(options),
        ]);
        this.db.run('DELETE FROM uploads WHERE id=?', [id]);
        return true;
      })
      .immediate();
    if (!created) return this.job(id)!;
    // Commit before crossing the physical side-effect boundary. Never resubmit an uncertain handoff.
    const settings = Object.keys(options).length ? `, ${JSON.stringify(options)}` : '';
    const about = `Job ${id} from ${who(owner)} on ${printer} (${format}, ${document.length} bytes${settings})`;
    try {
      const cupsId = await this.cups.submit(printer, id, document, format, options);
      this.db.run("UPDATE jobs SET status=CASE WHEN status='unknown' THEN 'accepted' ELSE status END,cups_id=? WHERE id=?", [cupsId, id]);
      console.log(`${about}: accepted as CUPS job ${cupsId}`);
    } catch (error) {
      if (error instanceof PrintRejected) {
        this.db.run("UPDATE jobs SET status='rejected',reason=? WHERE id=? AND status='unknown'", [error.message, id]);
        console.log(`${about}: rejected: ${error.message}`);
      } else {
        // Other errors may mean a lost receipt; leave the recorded handoff uncertain.
        const message = errorText(error);
        console.log(`${about}: handoff not confirmed (${message}); status left unknown, not sent again`);
        this.db.run("UPDATE jobs SET reason=? WHERE id=? AND status='unknown'", [
          `The printer did not confirm this job (${message}). It was not sent again; check the printer before retrying.`,
          id,
        ]);
      }
    }
    return this.job(id)!;
  }
  private chunked(id: string) {
    const chunks = this.db
      .query<{ data: Uint8Array }, [string]>('SELECT data FROM chunks WHERE upload=? ORDER BY pos')
      .all(id);
    return Buffer.concat(chunks.map((c) => c.data));
  }
  /** Download and decrypt a blob upload. Happens before the job row exists, so a failure is a plain refusal. */
  private async fetchBlob(id: string, upload: Upload) {
    if (!this.blobs) throw Error('This print server does not download documents');
    const blob = JSON.parse(upload.blob!) as BlobRef;
    const started = Date.now();
    const { bytes, from } = await this.blobs.download(blob, upload.size + TAG_BYTES);
    const document = Buffer.from(await decryptDocument(bytes, blob.key, blob.iv));
    console.log(`Upload ${id}: downloaded ${MiB(bytes.length)} from ${from} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return document;
  }
  private logStatus(job: StoredJob, { status, reason }: JobState) {
    if (status === job.status && (reason ?? null) === job.reason) return;
    console.log(`Job ${job.id} on ${job.printer}: ${job.status} → ${status}${reason ? ` (${reason})` : ''}`);
  }
  async inspect(actor: string, id: string, all: boolean, cancel: boolean) {
    const user = this.user(actor);
    const job = this.job(id);
    if (!job || (all ? !user.admin : job.owner !== actor)) throw Error('Job unavailable');
    if (!TERMINAL_JOB_STATUSES.includes(job.status)) {
      const state = await this.cups.inspect(id, job.printer, job.cups_id, cancel).catch((error) => {
        console.log(`CUPS: could not ${cancel ? 'cancel' : 'check'} job ${id} on ${job.printer}: ${errorText(error)}`);
        throw error;
      });
      // A job CUPS cannot find keeps the reason it already has (for example a lost receipt).
      const reason = state.status === 'unknown' && job.reason ? job.reason : (state.reason ?? null);
      if (this.db.run('UPDATE jobs SET status=?,reason=? WHERE id=? AND status=?', [state.status, reason, id, job.status]).changes)
        this.logStatus(job, { ...state, reason });
    }
    const result = this.job(id)!;
    if (cancel && all) this.audit(actor, 'cancel', id, result.status);
    return result;
  }
}
