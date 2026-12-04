import { Command } from '@cliffy/command';
import { listQueues } from './cups.ts';
import { loadServerKey, serverAddress } from './keys.ts';

process.umask(0o077);
const cli = new Command()
  .name('bun run print-server')
  .description('Run and inspect the private print server.');

cli.action(() => { cli.showHelp(); })
  .command('serve [owner:string]', 'Start the server. To initialize ownership, pass a public key or set OWNER (formerly FIRST_ADMIN).')
  .option('--printers <queues:string>', 'Comma-separated CUPS queue names (overrides PRINTERS).')
  .action(async ({ printers }, owner) => {
    const { serve } = await import('./index.ts');
    await serve(printers ?? process.env.PRINTERS ?? '', owner ?? process.env.OWNER ?? process.env.FIRST_ADMIN);
    process.exit(0);
  })
  .command('printers', 'List local CUPS queue names.')
  .action(async () => {
    const queues = await listQueues();
    if (!queues) throw Error('CUPS is not reachable; check `lpstat -p` and CUPS_SOCKET.');
    if (!queues.length) console.error('CUPS has no queues configured.');
    for (const queue of queues) console.log(queue);
  })
  .command('pubkey', 'Print the server nprofile, creating its identity on first use.')
  .action(() => console.log(serverAddress(loadServerKey().pubkey)));

try {
  await cli.parse(process.argv.slice(2));
} catch (error) {
  console.error(`Print server: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
