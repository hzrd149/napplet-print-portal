<script lang="ts">
  import { client, pickPdf } from '../api.js';
  import { parsePubkey } from '../address.js';
  import { CHUNK_BYTES, type Account, type Job } from '../protocol.js';
  let { user }: { user: string } = $props();
  let address = $state(import.meta.env.VITE_PRINT_SERVER ?? '');
  let api: ReturnType<typeof client>;
  let me = $state<Account>();
  let busy = $state(false),
    message = $state('');
  let printers = $state<string[]>([]),
    printer = $state('');
  let file = $state.raw<Awaited<ReturnType<typeof pickPdf>>>();
  let attempted = $state(false);
  let all = $state(false),
    offset = $state(0),
    userOffset = $state(0);
  let jobs = $state<Job[]>([]),
    users = $state<Account[]>([]),
    queues = $state<string[]>([]);
  let editing = $state(false),
    target = $state(''),
    grants = $state<string[]>([]),
    limit = $state(10),
    enabled = $state(true);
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
    }
  }
  const jobTool = (action: string) => (all ? 'admin_' : '') + 'jobs_' + action;
  async function listJobs() {
    jobs = (await api.call<{ jobs: Job[] }>(jobTool('list'), { offset })).jobs;
  }
  async function refresh() {
    printers = (await api.call<{ printers: string[] }>('printers_list')).printers;
    if (!printers.includes(printer)) printer = printers[0] ?? '';
    await listJobs();
    if (me?.owner) {
      const page = await api.call<{ users: Account[]; queues: string[] }>('admin_users_list', {
        offset: userOffset,
      });
      users = page.users;
      queues = page.queues;
    }
  }
  async function connect() {
    api = client(address, user);
    me = await api.login();
    await refresh();
  }
  async function print() {
    if (!file || !printer) return;
    const { id, digest, bytes } = file;
    // After a lost submit response retry the identical operation, not a new upload/job.
    if (!attempted) {
      const { positions } = await api.call<{ positions: number[] }>('uploads_begin', {
        id,
        digest,
        size: bytes.length,
      });
      for (let pos = 0; pos < bytes.length; pos += CHUNK_BYTES) {
        if (positions.includes(pos)) continue;
        message = `Uploading ${Math.floor((100 * pos) / bytes.length)}%`;
        const data = btoa(String.fromCharCode(...bytes.subarray(pos, pos + CHUNK_BYTES)));
        await api.call('uploads_put', { id, pos, data });
      }
      attempted = true;
    }
    const job = await api.call<Job>('jobs_submit', { id, printer });
    file = undefined;
    attempted = false;
    message = `Job ${job.status}`;
    await listJobs();
  }
  function edit(account?: Account) {
    editing = !!account;
    target = account?.pubkey ?? '';
    limit = account?.daily_jobs ?? 10;
    enabled = !!(account?.enabled ?? true);
    grants = account?.printers.split(',').filter(Boolean) ?? [];
  }
  async function save() {
    await api.call(editing ? 'admin_users_update' : 'admin_users_add', {
      pubkey: parsePubkey(target),
      printers: grants,
      daily_jobs: limit,
      enabled,
    });
    edit();
    await refresh();
  }
  async function inspect(job: Job, cancel: boolean) {
    const updated = await api.call<Job>(jobTool(cancel ? 'cancel' : 'get'), { id: job.id });
    jobs = jobs.map((row) => (row.id === job.id ? updated : row));
    message = updated.status;
  }
</script>

<fieldset disabled={busy}>
  {#if !me}
    <label>Print server <input placeholder="nprofile or server pubkey" bind:value={address} /></label>
    <button disabled={!address} onclick={() => act(connect)}>Connect and sign in</button>
  {:else}
    <nav>
      <button onclick={() => act(refresh)}>Refresh lists</button>
      <button
        onclick={() =>
          act(async () => {
            try {
              await api.call('logout');
            } finally {
              me = undefined;
              file = undefined;
              attempted = false;
              all = false;
              offset = 0;
              userOffset = 0;
              edit();
            }
          })}
      >
        Disconnect
      </button>
    </nav>
    <div class="columns">
      <section>
        <h2>Print a PDF</h2>
        <label>
          Printer <select disabled={attempted} bind:value={printer}>
            {#each printers as p}<option>{p}</option>{/each}
          </select>
        </label>
        {#if printers.length}
          <button
            onclick={() =>
              act(async () => {
                file = await pickPdf();
                attempted = false;
              })}
          >
            Choose PDF
          </button>
          {#if file}<span>{file.name} · {Math.ceil(file.bytes.length / 1024)} KiB</span>
            <button onclick={() => act(print)}>{attempted ? 'Retry same job' : 'Print'}</button>{/if}
        {:else}<span>No printer granted to this account.</span>{/if}
      </section>
      <section>
        <nav>
          <h2>{all ? 'All jobs' : 'My jobs'}</h2>
          {#if me.admin}<button
              onclick={() =>
                act(async () => {
                  all = !all;
                  offset = 0;
                  await listJobs();
                })}
            >
              {all ? 'My jobs' : 'All jobs'}
            </button>{/if}
        </nav>
        <div class="jobs">
          {#each jobs as job (job.id)}<article>
              <span>{job.printer} · {job.status} · {new Date(job.created).toLocaleString()}</span>
              {#if all}<small title={job.owner}>{job.owner.slice(0, 12)}</small>{/if}
              <button onclick={() => act(() => inspect(job, false))}>Check status</button>
              {#if !['completed', 'cancelled', 'failed'].includes(job.status)}<button
                  onclick={() => act(() => inspect(job, true))}
                >
                  Cancel job
                </button>{/if}
            </article>{:else}<span>No jobs on this page.</span>{/each}
        </div>
        <nav>
          <button
            disabled={!offset}
            onclick={() =>
              act(async () => {
                offset -= 50;
                await listJobs();
              })}
          >
            Previous jobs
          </button>
          <button
            disabled={jobs.length < 50}
            onclick={() =>
              act(async () => {
                offset += 50;
                await listJobs();
              })}
          >
            More jobs
          </button>
        </nav>
      </section>
    </div>
    {#if me.owner}<div class="columns">
        <section>
          <h2>{editing ? 'Edit account' : 'Add account'}</h2>
          <label>
            Nostr account <input placeholder="npub or hex" disabled={editing} bind:value={target} />
          </label>
          <label>Jobs per UTC day <input type="number" min="0" max="10000" bind:value={limit} /></label>
          <label><input type="checkbox" disabled={editing && target === user} bind:checked={enabled} /> Enabled</label>
          {#each queues as queue}<label>
              <input type="checkbox" value={queue} bind:group={grants} />
              {queue}
            </label>{/each}
          <nav>
            <button onclick={() => act(save)}>Save account</button>{#if editing}<button
                onclick={() => edit()}
              >
                New account
              </button>{/if}
          </nav>
        </section>
        <section>
          <h2>Users</h2>
          {#each users as account}<article>
              <span>{account.pubkey}</span>
              <small>{account.owner ? 'Owner' : account.admin ? 'Admin' : 'User'} · {account.enabled ? 'enabled' : 'disabled'}</small>
              <button onclick={() => edit(account)}>Edit</button>
              {#if !account.owner}
                <button onclick={() => act(async () => {
                  await api.call('admin_users_set_role', { pubkey: account.pubkey, admin: !account.admin });
                  await refresh();
                })}>{account.admin ? 'Demote' : 'Promote to admin'}</button>
                <button onclick={() => act(async () => {
                  await api.call('admin_users_remove', { pubkey: account.pubkey });
                  edit();
                  await refresh();
                })}>Remove user</button>
              {/if}
            </article>{/each}
          <nav>
            <button
              disabled={!userOffset}
              onclick={() =>
                act(async () => {
                  userOffset -= 50;
                  await refresh();
                })}
            >
              Previous users
            </button>
            <button
              disabled={users.length < 50}
              onclick={() =>
                act(async () => {
                  userOffset += 50;
                  await refresh();
                })}
            >
              More users
            </button>
          </nav>
        </section>
      </div>{/if}
  {/if}
</fieldset>
<output aria-live="polite">{message || (busy ? 'Working…' : '')}</output>
