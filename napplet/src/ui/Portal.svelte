<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { intent } from '@napplet/sdk';
  import { intentServer, NAPPLET_NADDR, PAJA_URL, pajaIntentLink, PRINT_OPEN, printOpenUri } from '../intent.js';
  import ShareDialog from './ShareDialog.svelte';
  import { ACCEPT, client, FsPickerUnavailable, loadRecent, mib, pickDocument, readDocumentFile, saveRecent, sizeProblem, uploadBlob, type LoginStep, type PickedFile } from '../api.js';
  import type { BlobRef } from '../blob.js';
  import ProgressDialog from './ProgressDialog.svelte';
  import Preview from './Preview.svelte';
  import { describe, PDF } from '../formats.js';
  import PrintOptions from './PrintOptions.svelte';
  import { defaultOptions, describeOptions, parsePageRanges, type PrintCapabilities, type PrintOptions as JobOptions } from '../print-options.js';
  import { runtimeHasDomain } from '../domain-availability.js';
  import { parsePubkey, parseServerAddress } from '../address.js';
  import { forget, remember, type RecentServer } from '../recent.js';
  import { npub, shortKey as short } from '../names.js';
  import { label, nameOf } from '../profiles.svelte.js';
  import { CHUNK_BYTES, MAX_BYTES, TERMINAL_JOB_STATUSES, type Account, type Job, type PrinterAccess, type PrinterStats } from '../protocol.js';
  let { user }: { user: string } = $props();
  const PAGE = 50;
  const LOGIN_STEPS = [
    { id: 'contact', label: 'Contact print server', detail: 'Contacting the print server over Nostr…' },
    { id: 'sign', label: 'Sign login proof', detail: 'Signing the login proof. Approve it in your host app if asked.' },
    { id: 'verify', label: 'Verify account', detail: 'Checking your account with the print server…' },
    { id: 'load', label: 'Load printers and jobs', detail: 'Loading your printers and jobs…' },
  ] as const;
  const stepIndex = (id: LoginStep | 'load') => LOGIN_STEPS.findIndex((s) => s.id === id);
  let address = $state(import.meta.env.VITE_PRINT_SERVER ?? '');
  // Server data is replaced wholesale, never mutated in place: keep it raw (no
  // deep proxies), which is cheaper and safe to hand to the shell.
  let recent = $state.raw<RecentServer[]>([]);
  // Explain a malformed address only once the user has finished typing it.
  let addressTouched = $state(false);
  const addressError = $derived.by(() => {
    if (!address.trim()) return '';
    try {
      parseServerAddress(cleanAddress(address));
      return '';
    } catch {
      return "That isn't a print server address. It starts with nprofile1, or is a 64-character hex key.";
    }
  });
  let api: ReturnType<typeof client>;
  let me = $state.raw<Account>();
  // The sign-in dialog: open while connecting, and kept open to show a failure.
  let signIn = $state.raw<{ step: number; error?: string }>();
  // The Share dialog on the Printers tab: open while set.
  let sharing = $state(false);
  const shareFields = $derived(
    me
      ? [
          { id: 'share-intent', label: 'NAP-INTENT URI', value: printOpenUri(address) },
          { id: 'share-paja', label: 'Kehto Paja link', value: pajaIntentLink(address, NAPPLET_NADDR, PAJA_URL) },
        ]
      : [],
  );
  let busy = $state(false),
    message = $state('');
  let progress = $state<number>();
  let tab = $state<'print' | 'jobs' | 'printers' | 'accounts'>('print');
  let printers = $state.raw<string[]>([]),
    printer = $state('');
  // MIME types each granted queue accepts; older servers send none, meaning PDF only.
  let formats = $state.raw<Record<string, string[]>>({});
  let file = $state.raw<PickedFile>();
  const accepted = $derived(formats[printer] ?? [PDF]);
  const unsupported = $derived(!!file && !accepted.includes(file.format.mime));
  // Files over MAX_BYTES go as an encrypted blob: the server sets the limit
  // (0 = it does not download), and the shell must offer NAP-UPLOAD.
  let maxBlob = $state(0);
  const canUpload = runtimeHasDomain('upload');
  const maxFile = $derived(canUpload && maxBlob > MAX_BYTES ? maxBlob : MAX_BYTES);
  // Checked against the current server, so the warning follows a reconnect or a changed limit.
  const tooLarge = $derived(file ? sizeProblem(file.bytes.length, maxBlob, canUpload) : '');
  const sizeNote = $derived(
    maxBlob > MAX_BYTES && !canUpload ? ` (this shell cannot upload larger files; the server takes up to ${mib(maxBlob)})` : '',
  );
  // The blob staged for a file, reused on retry so a lost reply never re-uploads with a new key.
  let staged: { id: string; blob: BlobRef } | undefined;
  // Per-queue settings from printers_list (null when CUPS could not describe
  // the queue), and this job's choices, reset to a queue's defaults on switch.
  let capabilities = $state.raw<Record<string, PrintCapabilities | null>>({}),
    jobOptions = $state.raw<JobOptions>({}),
    optionsFor = '';
  const caps = $derived(capabilities[printer] ?? null);
  $effect(() => {
    if (printer === optionsFor && caps) return;
    optionsFor = printer;
    jobOptions = caps ? defaultOptions(caps) : {};
  });
  /** A job's non-default settings as one line; rows from before settings have none. */
  function settingsOf(job: Job) {
    try {
      return describeOptions(JSON.parse(job.options ?? '{}'));
    } catch {
      return '';
    }
  }
  const pagesInvalid = $derived.by(() => {
    try {
      if (jobOptions.pages?.trim()) parsePageRanges(jobOptions.pages);
      return false;
    } catch {
      return true;
    }
  });
  // Browse uses the shell's NAP-FS picker, and falls back for good to a plain
  // file input when fs is absent or its picker fails (some shells inject fs
  // but answer pickFile with `unsupported`).
  let fsPicker = $state(runtimeHasDomain('fs'));
  let fileInput = $state<HTMLInputElement>();
  async function browse() {
    if (fsPicker) {
      await act(async () => {
        try {
          file = await pickDocument();
          attempted = false;
        } catch (e) {
          if (!(e instanceof FsPickerUnavailable)) throw e;
          fsPicker = false;
        }
      });
      if (fsPicker) return;
      await tick(); // let the busy gate re-enable the input
    }
    fileInput?.click();
  }
  let attempted = $state(false);
  let all = $state(false),
    offset = $state(0),
    userOffset = $state(0);
  let jobs = $state.raw<Job[]>([]),
    users = $state.raw<Account[]>([]),
    queues = $state.raw<string[]>([]);
  let selectedJob = $state('');
  // Admin printers view: queue stats, a page of accounts with their grants, and
  // an optional printer filter for the all-jobs list.
  let stats = $state.raw<PrinterStats[]>([]),
    access = $state.raw<PrinterAccess[]>([]),
    accessOffset = $state(0),
    selectedPrinter = $state(''),
    jobPrinter = $state('');
  let original = $state.raw<Account>(),
    target = $state(''),
    grants = $state<string[]>([]),
    limit = $state(10),
    enabled = $state(true);

  const job = $derived(jobs.find((row) => row.id === selectedJob));
  const editing = $derived(!!original);
  const account = $derived(users.find((row) => row.pubkey === original?.pubkey));
  const targetKey = $derived.by(() => {
    try {
      return parsePubkey(target);
    } catch {
      return '';
    }
  });
  const queue = $derived(stats.find((row) => row.name === selectedPrinter));
  const tabs = $derived(
    [
      ['print', 'Print'] as const,
      ['jobs', all ? 'All jobs' : 'My jobs'] as const,
      ...(me?.admin ? [['printers', 'Printers'] as const] : []),
      ...(me?.owner ? [['accounts', 'Accounts'] as const] : []),
    ] satisfies (readonly [typeof tab, string])[],
  );
  const when = (time: number) =>
    new Date(time).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });

  onMount(() => {
    loadRecent(user).then((list) => (recent = list));
    if (!runtimeHasDomain('intent')) return;
    // The runtime replays a delivery retained before this subscription.
    const sub = intent.onDelivery((delivery) => {
      if (delivery.convention !== PRINT_OPEN) return;
      const server = intentServer(delivery.payload);
      if (server) void openServer(server);
    });
    return () => sub.close();
  });
  /** Open a server named by a `napplet:print/open` intent, switching if signed in elsewhere. */
  async function openServer(server: string) {
    const { pubkey } = parseServerAddress(server);
    if (me && parseServerAddress(address).pubkey === pubkey) return;
    if (busy) {
      message = 'Finish the current task, then connect to the requested server.';
      if (!me) address = server;
      return;
    }
    await act(async () => {
      if (me) await disconnect();
      address = server;
      await connect();
    });
  }
  function keepRecent(next: RecentServer[]) {
    recent = next;
    void saveRecent(user, next);
  }

  async function act(fn: () => Promise<void>) {
    if (busy) return;
    busy = true;
    message = '';
    try {
      await fn();
    } catch (e) {
      message = e instanceof Error ? e.message : String(e);
    } finally {
      busy = false;
      progress = undefined;
    }
  }
  const jobTool = (action: string) => (all ? 'admin_' : '') + 'jobs_' + action;
  async function listJobs() {
    const filter = all && jobPrinter ? { printer: jobPrinter } : {};
    jobs = (await api.call<{ jobs: Job[] }>(jobTool('list'), { offset, ...filter })).jobs;
  }
  /** Switch tabs and reload what the tab shows: job states and queue counts change on the server. */
  function openTab(id: typeof tab) {
    tab = id;
    const load = id === 'jobs' ? listJobs : id === 'printers' ? listPrinters : null;
    if (load && !busy) load().catch((e) => (message = e instanceof Error ? e.message : String(e)));
  }
  async function listPrinters() {
    const page = await api.call<{ printers: PrinterStats[]; users: PrinterAccess[] }>('admin_printers_list', {
      offset: accessOffset,
    });
    stats = page.printers;
    access = page.users;
    if (!stats.some((row) => row.name === selectedPrinter)) selectedPrinter = stats[0]?.name ?? '';
  }
  async function refresh(account = me) {
    const list = await api.call<{
      printers: string[];
      formats?: Record<string, string[]>;
      options?: Record<string, PrintCapabilities | null>;
      max_blob_bytes?: number;
    }>('printers_list');
    maxBlob = list.max_blob_bytes ?? 0;
    printers = list.printers;
    formats = list.formats ?? {};
    capabilities = list.options ?? {};
    if (!printers.includes(printer)) printer = printers[0] ?? '';
    await listJobs();
    if (account?.admin) await listPrinters();
    if (account?.owner) {
      const page = await api.call<{ users: Account[]; queues: string[] }>('admin_users_list', {
        offset: userOffset,
      });
      users = page.users;
      queues = page.queues;
    }
  }
  /** Accept a pasted `nostr:` URI as well as a bare address. */
  function cleanAddress(value: string) {
    return value.trim().replace(/^nostr:/i, '');
  }
  /** "today", "yesterday", "3 days ago": recent servers are told apart by when they were used. */
  function ago(time: number) {
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(time).setHours(0, 0, 0, 0)) / 86_400_000);
    if (days > 30) return when(time);
    return new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }).format(-days, 'day');
  }
  function submitAddress() {
    addressTouched = true;
    if (address.trim() && !addressError) act(() => connect());
  }
  async function connect(serverAddress = cleanAddress(address)) {
    signIn = { step: 0 };
    try {
      api = client(serverAddress, user);
      const account = await api.login((step) => (signIn = { step: stepIndex(step) }));
      signIn = { step: stepIndex('load') };
      // Prefer the queue last used on this server; refresh() keeps it if still granted.
      const { pubkey } = parseServerAddress(serverAddress);
      printer = recent.find((row) => row.pubkey === pubkey)?.printer ?? '';
      await refresh(account);
      address = serverAddress;
      me = account;
    } catch (e) {
      resetConnection();
      signIn = { step: signIn?.step ?? 0, error: e instanceof Error ? e.message : String(e) };
      throw e;
    }
    signIn = undefined;
    keepRecent(remember(recent, address, Date.now()));
    message = 'Signed in';
  }
  async function disconnect() {
    try {
      await api.call('logout');
    } finally {
      resetConnection();
    }
  }
  function resetConnection() {
    me = undefined;
    printers = [];
    printer = '';
    formats = {};
    capabilities = {};
    maxBlob = 0;
    staged = undefined;
    jobOptions = {};
    optionsFor = '';
    jobs = [];
    users = [];
    queues = [];
    stats = [];
    access = [];
    file = undefined;
    attempted = false;
    all = false;
    offset = 0;
    userOffset = 0;
    accessOffset = 0;
    jobPrinter = '';
    selectedPrinter = '';
    tab = 'print';
    selectedJob = '';
    edit();
  }
  async function print() {
    if (!file || !printer || unsupported || tooLarge) return;
    const { id, digest, bytes } = file;
    // After a lost submit response retry the identical operation, not a new upload/job.
    if (!attempted && bytes.length > MAX_BYTES) {
      if (staged?.id !== id) {
        message = 'Encrypting and uploading…';
        progress = 0;
        const blob = await uploadBlob(bytes, user, (share) => {
          progress = share;
          message = `Uploading ${Math.floor(100 * share)}%`;
        });
        staged = { id, blob };
      }
      progress = 1;
      await api.call('uploads_begin', { id, digest, size: bytes.length, blob: staged.blob });
      attempted = true;
    }
    if (!attempted) {
      const { positions } = await api.call<{ positions: number[] }>('uploads_begin', {
        id,
        digest,
        size: bytes.length,
      });
      for (let pos = 0; pos < bytes.length; pos += CHUNK_BYTES) {
        progress = pos / bytes.length;
        if (positions.includes(pos)) continue;
        message = `Uploading ${Math.floor(100 * progress)}%`;
        const data = btoa(String.fromCharCode(...bytes.subarray(pos, pos + CHUNK_BYTES)));
        await api.call('uploads_put', { id, pos, data });
      }
      progress = 1;
      attempted = true;
    }
    message = bytes.length > MAX_BYTES ? 'The print server is downloading the file…' : 'Sending to printer…';
    // A blob is downloaded first, which may take the server up to 2 minutes.
    const job = await api.call<Job>('jobs_submit', { id, printer, options: jobOptions }, bytes.length > MAX_BYTES ? 200_000 : 20_000);
    keepRecent(remember(recent, address, Date.now(), printer));
    file = undefined;
    attempted = false;
    staged = undefined;
    message = jobMessage(job);
    selectedJob = job.id;
    await listJobs();
  }
  function edit(account?: Account) {
    original = account;
    target = account?.pubkey ?? '';
    limit = account?.daily_jobs ?? 10;
    enabled = !!(account?.enabled ?? true);
    grants = account?.printers.split(',').filter(Boolean) ?? [];
  }
  async function save() {
    const pubkey = parsePubkey(target);
    if (limit === undefined || !Number.isInteger(limit) || limit < 0 || limit > 10000)
      throw Error('Enter a daily job limit from 0 to 10000');
    const printers = [...grants];
    if (original) {
      const before = original.printers.split(',').filter(Boolean);
      const grantsChanged = printers.length !== before.length || printers.some((p) => !before.includes(p));
      await api.call('admin_users_update', {
        pubkey,
        ...(grantsChanged ? { printers, previous_printers: original.printers } : {}),
        ...(limit !== original.daily_jobs ? { daily_jobs: limit } : {}),
        ...(enabled !== !!original.enabled ? { enabled } : {}),
      });
    } else {
      await api.call('admin_users_add', { pubkey, printers, daily_jobs: limit, enabled });
    }
    message = editing ? 'Account saved' : 'Account added';
    edit();
    await refresh();
  }
  async function setRole(account: Account) {
    await api.call('admin_users_set_role', { pubkey: account.pubkey, admin: !account.admin });
    await refresh();
  }
  async function removeAccount(account: Account) {
    await api.call('admin_users_remove', { pubkey: account.pubkey });
    edit();
    await refresh();
    message = 'Account removed';
  }
  const holds = (row: PrinterAccess, name: string) => row.printers.split(',').includes(name);
  async function setAccess(row: PrinterAccess, name: string, granted: boolean) {
    await api.call('admin_printers_grant', { printer: name, pubkey: row.pubkey, granted });
    message = `${granted ? 'Granted' : 'Revoked'} ${name} for ${label(row.pubkey)}`;
    await refresh();
  }
  async function showJobs(name: string) {
    all = true;
    jobPrinter = name;
    offset = 0;
    selectedJob = '';
    tab = 'jobs';
    await listJobs();
  }
  async function inspect(job: Job, cancel: boolean) {
    const updated = await api.call<Job>(jobTool(cancel ? 'cancel' : 'get'), { id: job.id });
    jobs = jobs.map((row) => (row.id === job.id ? updated : row));
    message = jobMessage(updated);
  }
  const jobMessage = (job: Job) => `Job ${job.status}` + (job.reason ? `: ${job.reason}` : '');
  function onEnter(event: KeyboardEvent, fn: () => void) {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      fn();
    }
  }
</script>

{#snippet printPane()}
  <fieldset class="group">
    <legend>Print a document</legend>
    <p class="dim ellipsis" title={npub(user)}>Printing as {label(user)}</p>
    {#if printers.length}
      <div class="stack">
        <label for="printer">Printer:</label>
        <select id="printer" disabled={attempted} bind:value={printer}>
          {#each printers as p (p)}<option>{p}</option>{/each}
        </select>
      </div>
      <div class="row">
        <button onclick={browse}>Browse…</button>
        {#if !fsPicker}
          <input
            bind:this={fileInput}
            type="file"
            accept={ACCEPT}
            hidden
            onchange={(e) => {
              const input = e.currentTarget;
              const chosen = input.files?.[0];
              input.value = '';
              if (chosen)
                act(async () => {
                  file = await readDocumentFile(chosen);
                  attempted = false;
                });
            }}
          />
        {/if}
        <span class="ellipsis grow dim" title={file?.name}>
          {file ? `${file.name} (${file.bytes.length > 1048576 ? mib(file.bytes.length) : `${Math.ceil(file.bytes.length / 1024)} KB`})` : 'No file selected'}
        </span>
      </div>
      {#if file}
        <Preview {file} />
        {#if unsupported}
          <p class="warn" role="alert">
            {printer} cannot print {file.format.label} files. It accepts {describe(accepted)}.
          </p>
        {/if}
        {#if tooLarge}<p class="warn" role="alert">{tooLarge}</p>{/if}
      {:else}
        <p class="dim">Accepts {describe(accepted)}, up to {mib(maxFile)}{sizeNote}.</p>
      {/if}
      {#if caps}<PrintOptions {caps} bind:options={jobOptions} disabled={attempted} />{/if}
      {#if progress !== undefined}<progress max="1" value={progress}></progress>{/if}
      <div class="row">
        <button disabled={!file || !printer || unsupported || !!tooLarge || pagesInvalid} onclick={() => act(print)}>
          {attempted ? 'Retry same job' : 'Print'}
        </button>
      </div>
    {:else}
      <p class="dim">No printer is granted to this account. Ask an administrator for access.</p>
    {/if}
  </fieldset>
{/snippet}

<div class="window xp-fill xp-frameless">
  <div class="window-body">
    <fieldset class="busy-gate" disabled={busy}>
      {#if !me}
        <div class="connect">
          {#if recent.length}
            <fieldset class="group">
              <legend>Your print servers</legend>
              <ul class="list servers" aria-label="Recent print servers">
                {#each recent as row (row.pubkey)}
                  <li>
                    <button class="server" title={`Connect to ${row.address}`} onclick={() => act(() => connect(row.address))}>
                      <span class="ellipsis">Server {short(row.pubkey)}</span>
                      <span class="meta ellipsis">
                        {row.printer ? `Last printed on ${row.printer}` : 'No prints yet'} · {ago(row.used)}
                      </span>
                    </button>
                    <button
                      class="forget"
                      title="Forget this server"
                      aria-label={`Forget server ${short(row.pubkey)}`}
                      onclick={() => keepRecent(forget(recent, row.pubkey))}>✕</button
                    >
                  </li>
                {/each}
              </ul>
            </fieldset>
          {/if}
          <fieldset class="group">
            <legend>{recent.length ? 'Connect to another server' : 'Connect to a print server'}</legend>
            {#if !recent.length}
              <p>Paste the print server address that the printer's owner shared with you.</p>
            {/if}
            <div class="stack">
              <label for="server">Server address</label>
              <div class="row nowrap">
                <input
                  id="server"
                  class="grow"
                  type="text"
                  placeholder="nprofile1…"
                  spellcheck="false"
                  autocomplete="off"
                  aria-invalid={addressTouched && !!addressError}
                  aria-describedby="server-help"
                  bind:value={address}
                  onblur={() => (addressTouched = true)}
                  onkeydown={(e) => e.key === 'Enter' && submitAddress()}
                />
                <button disabled={!address.trim() || !!addressError} onclick={submitAddress}>Connect</button>
              </div>
            </div>
            {#if addressTouched && addressError}
              <p id="server-help" class="warn" role="alert">{addressError}</p>
            {:else}
              <p id="server-help" class="dim">
                Don't have one? Ask the printer's owner to send it from Printers → Share….
              </p>
            {/if}
            <p class="dim ellipsis" title={npub(user)}>
              Signing in as {label(user)}. Only accounts the owner has added can print.
            </p>
          </fieldset>
        </div>
      {:else}
        <div class="layout">
          <div class="stack">
            <div class="tabs">
              <menu role="tablist">
                {#each tabs as [id, name] (id)}
                  <button role="tab" aria-selected={tab === id} aria-controls="panel" onclick={() => openTab(id)}>
                    {name}
                  </button>
                {/each}
              </menu>
              <div class="tools">
                <button title="Refresh lists" onclick={() => act(refresh)}>
                  <span aria-hidden="true">⟳</span><span class="label"> Refresh</span>
                </button>
                <button title="Disconnect" onclick={() => act(disconnect)}>
                  <span aria-hidden="true">⏏</span><span class="label"> Disconnect</span>
                </button>
              </div>
            </div>
            <div role="tabpanel" id="panel">
              {#if tab === 'print'}
                {@render printPane()}
              {:else if tab === 'jobs'}
                {#if me.admin}
                  <div class="row">
                    <input
                      id="all-jobs"
                      type="checkbox"
                      checked={all}
                      onchange={() =>
                        act(async () => {
                          all = !all;
                          jobPrinter = '';
                          offset = 0;
                          selectedJob = '';
                          await listJobs();
                        })}
                    />
                    <label for="all-jobs">Show every user's jobs</label>
                  </div>
                  {#if all && jobPrinter}
                    <div class="row">
                      <span class="grow ellipsis dim">Printer: {jobPrinter}</span>
                      <button
                        onclick={() =>
                          act(async () => {
                            jobPrinter = '';
                            offset = 0;
                            await listJobs();
                          })}>Show all printers</button
                      >
                    </div>
                  {/if}
                {/if}
                <ul class="list" role="listbox" aria-label="Print jobs">
                  {#each jobs as row (row.id)}
                    <li
                      role="option"
                      tabindex="0"
                      aria-selected={row.id === selectedJob}
                      onclick={() => (selectedJob = row.id)}
                      onkeydown={(e) => onEnter(e, () => (selectedJob = row.id))}
                    >
                      <span class="ellipsis">{row.printer}</span>
                      <span class="status">{row.status}</span>
                      <span class="meta ellipsis">
                        {when(row.created)}{#if settingsOf(row)}&nbsp;· {settingsOf(row)}{/if}{#if all}&nbsp;· <span
                            title={npub(row.owner)}>{label(row.owner)}</span
                          >{/if}
                      </span>
                      {#if row.reason}<span class="reason">{row.reason}</span>{/if}
                    </li>
                  {:else}
                    <li class="empty">No jobs on this page.</li>
                  {/each}
                </ul>
                <div class="row">
                  <button disabled={!job} onclick={() => job && act(() => inspect(job, false))}>Check status</button>
                  <button
                    disabled={!job || TERMINAL_JOB_STATUSES.includes(job.status)}
                    onclick={() => job && act(() => inspect(job, true))}>Cancel job</button
                  >
                  <span class="grow"></span>
                  <div class="pager">
                    <button
                      title="Previous page"
                      aria-label="Previous page"
                      disabled={!offset}
                      onclick={() =>
                        act(async () => {
                          offset -= PAGE;
                          await listJobs();
                        })}>‹</button
                    >
                    <button
                      title="Next page"
                      aria-label="Next page"
                      disabled={jobs.length < PAGE}
                      onclick={() =>
                        act(async () => {
                          offset += PAGE;
                          await listJobs();
                        })}>›</button
                    >
                  </div>
                </div>
              {:else if tab === 'printers'}
                <div class="row">
                  <span class="grow dim">Invite people with a link that opens this server.</span>
                  <button onclick={() => (sharing = true)}>Share…</button>
                </div>
                <ul class="list" role="listbox" aria-label="Printers">
                  {#each stats as row (row.name)}
                    <li
                      role="option"
                      tabindex="0"
                      aria-selected={row.name === selectedPrinter}
                      onclick={() => (selectedPrinter = row.name)}
                      onkeydown={(e) => onEnter(e, () => (selectedPrinter = row.name))}
                    >
                      <span class="ellipsis">{row.name}</span>
                      <span class="status" title="Includes jobs whose final status could not be confirmed">{row.active} unfinished</span>
                      <span class="meta ellipsis">
                        {row.today} today · {access.filter((a) => holds(a, row.name)).length} with access
                      </span>
                    </li>
                  {:else}
                    <li class="empty">No printers are configured on this server.</li>
                  {/each}
                </ul>
                {#if queue}
                  {@const granted = access.filter((row) => holds(row, queue.name)).length}
                  <fieldset class="group">
                    <legend>Access to {queue.name}</legend>
                    <div class="row">
                      <span class="grow dim">
                        {granted} of {access.length} account{access.length === 1 ? '' : 's'} can print here
                      </span>
                      <button onclick={() => act(() => showJobs(queue.name))}>Show jobs</button>
                    </div>
                    <ul class="list access" aria-label="Accounts that can print on {queue.name}">
                      {#each access as row, i (row.pubkey)}
                        {@const locked = !!row.owner && !me.owner}
                        <li class:granted={holds(row, queue.name)}>
                          <input
                            id="access-{i}"
                            type="checkbox"
                            checked={holds(row, queue.name)}
                            disabled={locked}
                            onchange={(e) => {
                              const box = e.currentTarget;
                              // The box flips before the call; undo it if the server refuses.
                              act(() =>
                                setAccess(row, queue.name, box.checked).catch((err) => {
                                  box.checked = holds(row, queue.name);
                                  throw err;
                                }),
                              );
                            }}
                          />
                          <label
                            for="access-{i}"
                            title={locked ? "Only the server owner can change the owner's printers" : npub(row.pubkey)}
                          >
                            <span class="who">{label(row.pubkey)}</span>
                            {#if row.pubkey === user}<span class="tag">You</span>{/if}
                            <span class="tag">{row.owner ? 'Owner' : row.admin ? 'Admin' : 'User'}</span>
                            {#if !row.enabled}<span class="tag warn">Disabled</span>{/if}
                          </label>
                        </li>
                      {:else}
                        <li class="empty">No accounts on this page.</li>
                      {/each}
                    </ul>
                    {#if me.owner || accessOffset || access.length >= PAGE}
                      <div class="row">
                        {#if me.owner}
                          <button onclick={() => (tab = 'accounts')}>Manage accounts…</button>
                        {/if}
                        <span class="grow"></span>
                        {#if accessOffset || access.length >= PAGE}
                          <div class="pager">
                            <button
                              title="Previous page"
                              aria-label="Previous page"
                              disabled={!accessOffset}
                              onclick={() =>
                                act(async () => {
                                  accessOffset -= PAGE;
                                  await listPrinters();
                                })}>‹</button
                            >
                            <button
                              title="Next page"
                              aria-label="Next page"
                              disabled={access.length < PAGE}
                              onclick={() =>
                                act(async () => {
                                  accessOffset += PAGE;
                                  await listPrinters();
                                })}>›</button
                            >
                          </div>
                        {/if}
                      </div>
                    {/if}
                  </fieldset>
                {/if}
              {:else if tab === 'accounts'}
                <ul class="list" role="listbox" aria-label="Accounts">
                  {#each users as row (row.pubkey)}
                    <li
                      role="option"
                      tabindex="0"
                      aria-selected={row.pubkey === original?.pubkey}
                      onclick={() => edit(row)}
                      onkeydown={(e) => onEnter(e, () => edit(row))}
                    >
                      <span class="ellipsis" title={npub(row.pubkey)}>{label(row.pubkey)}{row.pubkey === user ? ' (you)' : ''}</span>
                      <span>{row.owner ? 'Owner' : row.admin ? 'Admin' : 'User'}</span>
                      <span class="meta ellipsis">
                        {row.enabled ? 'Enabled' : 'Disabled'} · {row.daily_jobs}/day · {row.printers || 'no printers'}
                      </span>
                    </li>
                  {:else}
                    <li class="empty">No accounts on this page.</li>
                  {/each}
                </ul>
                <div class="row">
                  <button onclick={() => edit()}>New</button>
                  <button disabled={!account || !!account.owner} onclick={() => account && act(() => setRole(account))}>
                    {account?.admin ? 'Remove admin' : 'Make admin'}
                  </button>
                  <span class="grow"></span>
                  <div class="pager">
                    <button
                      title="Previous page"
                      aria-label="Previous page"
                      disabled={!userOffset}
                      onclick={() =>
                        act(async () => {
                          userOffset -= PAGE;
                          await refresh();
                        })}>‹</button
                    >
                    <button
                      title="Next page"
                      aria-label="Next page"
                      disabled={users.length < PAGE}
                      onclick={() =>
                        act(async () => {
                          userOffset += PAGE;
                          await refresh();
                        })}>›</button
                    >
                  </div>
                </div>
                <fieldset class="group">
                  <legend>{editing ? 'Edit account' : 'Add account'}</legend>
                  <div class="stack">
                    <label for="target">Nostr account (npub or hex):</label>
                    <input id="target" type="text" disabled={editing} bind:value={target} />
                    {#if targetKey && nameOf(targetKey)}
                      <span class="dim ellipsis" title={npub(targetKey)}>{nameOf(targetKey)}</span>
                    {/if}
                  </div>
                  <div class="row">
                    <label for="limit">Jobs per UTC day:</label>
                    <input id="limit" type="number" min="0" max="10000" bind:value={limit} />
                  </div>
                  <div class="row">
                    <input id="enabled" type="checkbox" disabled={!!original?.owner} bind:checked={enabled} />
                    <label for="enabled">Enabled</label>
                  </div>
                  {#if queues.length}
                    <div class="stack">
                      <span>Printers:</span>
                      {#each queues as queue, i (queue)}
                        <div class="row">
                          <input id="queue-{i}" type="checkbox" value={queue} bind:group={grants} />
                          <label for="queue-{i}">{queue}</label>
                        </div>
                      {/each}
                    </div>
                  {/if}
                  <div class="row">
                    <button disabled={!target} onclick={() => act(save)}>{editing ? 'Save' : 'Add'}</button>
                    {#if editing}<button onclick={() => edit()}>Cancel</button>{/if}
                    {#if account && !account.owner}<button onclick={() => account && act(() => removeAccount(account))}>Remove user</button>{/if}
                  </div>
                </fieldset>
              {/if}
            </div>
          </div>
        </div>
      {/if}
    </fieldset>
  </div>
  {#if sharing && me}
    <ShareDialog fields={shareFields} onclose={() => (sharing = false)} />
  {/if}
  {#if signIn}
    <ProgressDialog
      title={signIn.error ? "Couldn't sign in" : "Signing in"}
      steps={[...LOGIN_STEPS]}
      step={signIn.step}
      error={signIn.error}
      onclose={() => (signIn = undefined)}
    />
  {/if}
  <div class="status-bar">
    <p class="status-bar-field" aria-live="polite">{message || (busy ? 'Working…' : 'Ready')}</p>
    <p class="status-bar-field">{me ? (me.owner ? 'Owner' : me.admin ? 'Admin' : 'User') : 'Not connected'}</p>
    {#if me}<p class="status-bar-field">{printers.length} printer{printers.length === 1 ? '' : 's'}</p>{/if}
  </div>
</div>
