// The VR portal's state and actions after sign in: printers, staged documents,
// the document loaded in the printer, settings, jobs and the status line. It
// knows nothing about three.js; the scene renders it and calls its actions.
import { TERMINAL_JOB_STATUSES, type Account, type Job } from '../../napplet/src/protocol.js';
import { NO_CAPABILITIES, checkOptions, defaultOptions, describeOptions, type PrintOptions } from '../../napplet/src/print-options.js';
import type { BlobRef } from '../../napplet/src/blob.js';
import type { PrintClient, PrinterList } from './cvm.js';
import { docProblem, isLarge, MAX_STAGED, type StagedDoc } from './documents.js';

export type Tone = 'info' | 'ok' | 'warn' | 'error';

export interface Busy {
  label: string;
  /** 0–1, or null while the step has no measurable progress. */
  progress: number | null;
}

/** Things the scene animates once, beyond redrawing the state. */
export type Cue =
  | { type: 'printed'; job: Job }
  | { type: 'failed'; message: string }
  | { type: 'cancelled'; job: Job }
  | { type: 'job-changed'; job: Job; before: string }
  | { type: 'shredded-doc'; id: string };

export interface SessionDeps {
  client: PrintClient;
  /** Encrypt and upload a large document to a file host. */
  uploadBlob: (doc: StagedDoc, onProgress: (share: number, note: string) => void) => Promise<BlobRef>;
}

export const isTerminal = (job: Job) => TERMINAL_JOB_STATUSES.includes(job.status);

export class Session {
  account: Account;
  printers: string[] = [];
  printer = '';
  list: PrinterList = { printers: [], formats: {}, options: {}, maxBlobBytes: 0 };
  options: PrintOptions = {};
  docs: StagedDoc[] = [];
  /** The id of the document in the printer's intake. */
  loaded = '';
  jobs: Job[] = [];
  /** Jobs shredded off the conveyor; they stay on the server. */
  hidden = new Set<string>();
  selectedJob = '';
  busy: Busy | null = null;
  message: { text: string; tone: Tone } = { text: 'System online', tone: 'info' };

  private listeners = new Set<() => void>();
  private cueListeners = new Set<(cue: Cue) => void>();
  private polling?: ReturnType<typeof setInterval>;
  private lastList = 0;

  constructor(private readonly deps: SessionDeps) {
    this.account = deps.client.account!;
  }

  onChange(fn: () => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onCue(fn: (cue: Cue) => void) {
    this.cueListeners.add(fn);
    return () => this.cueListeners.delete(fn);
  }

  private changed() {
    for (const fn of this.listeners) fn();
  }

  private cue(cue: Cue) {
    for (const fn of this.cueListeners) fn(cue);
  }

  say(text: string, tone: Tone = 'info') {
    this.message = { text, tone };
    this.changed();
  }

  get loadedDoc() {
    return this.docs.find((d) => d.id === this.loaded);
  }

  get caps() {
    return this.list.options[this.printer] ?? null;
  }

  get visibleJobs() {
    return this.jobs.filter((j) => !this.hidden.has(j.id));
  }

  /** Why the loaded document cannot print right now, or ''. */
  get problem() {
    const doc = this.loadedDoc;
    if (!this.printer) return 'No printer access: ask the server owner for a queue';
    if (!doc) return '';
    return docProblem(doc, this.list.formats[this.printer], this.list.maxBlobBytes);
  }

  async start(preferredPrinter?: string) {
    await this.refreshPrinters(preferredPrinter);
    await this.refreshJobs();
    this.polling = setInterval(() => void this.poll(), 4000);
  }

  stop() {
    clearInterval(this.polling);
    this.listeners.clear();
    this.cueListeners.clear();
  }

  async refreshPrinters(preferred?: string) {
    this.list = await this.deps.client.printers();
    this.printers = this.list.printers;
    const keep = [preferred, this.printer].find((p) => p && this.printers.includes(p));
    this.setPrinter(keep ?? this.printers[0] ?? '');
  }

  setPrinter(name: string) {
    this.printer = name;
    this.options = this.caps ? defaultOptions(this.caps) : {};
    this.changed();
  }

  stepPrinter(dir: 1 | -1) {
    if (this.printers.length < 2) return;
    const i = this.printers.indexOf(this.printer);
    this.setPrinter(this.printers[(i + dir + this.printers.length) % this.printers.length]);
    this.say(`Queue ${this.printer} selected`);
  }

  setOptions(options: PrintOptions) {
    this.options = options;
    this.changed();
  }

  addDocs(docs: StagedDoc[]) {
    for (const doc of docs) {
      if (this.docs.some((d) => d.digest === doc.digest)) continue;
      this.docs.push(doc);
    }
    while (this.docs.length > MAX_STAGED) {
      const dropped = this.docs.shift()!;
      if (dropped.id === this.loaded) this.loaded = '';
    }
    this.changed();
  }

  /** Put a staged document in the printer's intake, or take it out with ''. */
  load(id: string) {
    if (this.busy) return;
    this.loaded = this.docs.some((d) => d.id === id) ? id : '';
    const doc = this.loadedDoc;
    if (doc) {
      const problem = this.problem;
      this.say(problem || `${doc.name} loaded. Press PRINT.`, problem ? 'warn' : 'info');
    } else this.changed();
  }

  shredDoc(id: string) {
    if (this.busy && id === this.loaded) return;
    this.docs = this.docs.filter((d) => d.id !== id);
    if (this.loaded === id) this.loaded = '';
    this.cue({ type: 'shredded-doc', id });
    this.say('Document shredded');
  }

  async print() {
    const doc = this.loadedDoc;
    if (this.busy) return;
    if (!doc) return this.say('Load a document into the printer first', 'warn');
    const problem = this.problem;
    if (problem) return this.say(problem, 'error');
    let options: PrintOptions;
    try {
      options = checkOptions(this.options, this.caps ?? NO_CAPABILITIES);
    } catch (e) {
      return this.say(errorText(e), 'error');
    }
    const client = this.deps.client;
    try {
      if (!doc.uploaded) {
        if (isLarge(doc)) {
          doc.blob ??= await this.deps.uploadBlob(doc, (share, note) => this.setBusy(note, share));
          this.setBusy('Registering upload', null);
          await client.upload({ id: doc.id, digest: doc.digest, size: doc.bytes.length }, { kind: 'blob', blob: doc.blob });
        } else {
          this.setBusy('Uploading', 0);
          await client.upload({ id: doc.id, digest: doc.digest, size: doc.bytes.length }, { kind: 'chunks', bytes: doc.bytes }, (p) =>
            this.setBusy('Uploading', p),
          );
        }
        doc.uploaded = true;
      }
      this.setBusy(isLarge(doc) ? 'Server is fetching the file' : 'Sending to printer', null);
      const job = await client.submit(doc.id, this.printer, options, isLarge(doc));
      this.docs = this.docs.filter((d) => d.id !== doc.id);
      this.loaded = '';
      this.upsert(job);
      this.selectedJob = job.id;
      this.busy = null;
      this.cue({ type: 'printed', job });
      this.say(jobMessage(job), isTerminal(job) && job.status !== 'completed' ? 'error' : 'ok');
    } catch (e) {
      this.busy = null;
      const message = errorText(e);
      this.cue({ type: 'failed', message });
      this.say(message, 'error');
    }
  }

  private setBusy(label: string, progress: number | null) {
    this.busy = { label, progress };
    this.changed();
  }

  selectJob(id: string) {
    this.selectedJob = this.selectedJob === id ? '' : id;
    this.changed();
  }

  /** Shredding a job card cancels the job when it is still running, then hides it. */
  async shredJob(id: string) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    if (!isTerminal(job)) {
      await this.cancel(id);
      return;
    }
    this.hidden.add(id);
    if (this.selectedJob === id) this.selectedJob = '';
    this.say('Job archived from the conveyor');
  }

  async cancel(id: string) {
    try {
      const job = await this.deps.client.cancel(id);
      this.upsert(job);
      this.cue({ type: 'cancelled', job });
      this.say(`Job ${job.status}`, 'warn');
    } catch (e) {
      this.say(errorText(e), 'error');
    }
  }

  async refreshJobs() {
    this.lastList = Date.now();
    const jobs = await this.deps.client.jobs();
    for (const job of jobs) this.upsert(job, false);
    this.jobs.sort((a, b) => b.created - a.created || a.id.localeCompare(b.id));
    this.jobs = this.jobs.slice(0, 50);
    this.changed();
  }

  private upsert(job: Job, notify = true) {
    const i = this.jobs.findIndex((j) => j.id === job.id);
    const before = i >= 0 ? this.jobs[i].status : '';
    if (i >= 0) this.jobs[i] = job;
    else this.jobs.unshift(job);
    if (before && before !== job.status) this.cue({ type: 'job-changed', job, before });
    if (notify) this.changed();
  }

  private polls = 0;
  private async poll() {
    if (this.polls) return;
    this.polls++;
    try {
      const open = this.visibleJobs.filter((j) => !isTerminal(j)).slice(0, 5);
      for (const job of open) this.upsert(await this.deps.client.job(job.id));
      if (Date.now() - this.lastList > 30_000) await this.refreshJobs();
    } catch (e) {
      console.warn('Job poll failed', e);
    } finally {
      this.polls--;
    }
  }
}


export function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export function jobMessage(job: Job) {
  if (job.status === 'unknown') return 'Sent, but the printer did not confirm it';
  return `Job ${job.status}${job.reason ? `: ${job.reason}` : ''}`;
}

export function jobOptionsText(job: Job) {
  try {
    return describeOptions(JSON.parse(job.options || '{}'));
  } catch {
    return '';
  }
}
