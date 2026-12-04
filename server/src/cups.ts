import { spawnSync } from 'node:child_process';
import type { Queue } from './portal.ts';

function run(args: string[], input?: Buffer) {
  const result = spawnSync('/usr/bin/python3', ['-I', import.meta.dir + '/cups_bridge.py', ...args], {
    input,
    timeout: 10_000,
  });
  if (result.status !== 0) throw Error('CUPS unavailable or job no longer retained');
  return JSON.parse(result.stdout.toString());
}
/** Local CUPS queue names, or null when CUPS cannot be reached. Startup help only. */
export function listQueues(): { queues: string[]; bridge: boolean } | null {
  try {
    return { queues: run(['list']), bridge: true };
  } catch {
    // The bridge needs python3-cups; still show the queues so PRINTERS can be set.
    const result = spawnSync('lpstat', ['-e'], { timeout: 10_000 });
    if (result.status !== 0) return null;
    const queues = result.stdout.toString().split('\n').map((q) => q.trim()).filter(Boolean);
    return { queues, bridge: false };
  }
}
export const cups: Queue = {
  submit: (printer, id, pdf) => run(['submit', printer, id], pdf),
  inspect: (id, printer, number, cancel) =>
    run([cancel ? 'cancel' : 'status', printer, id, String(number ?? 0)]),
};
