import { Command } from '@cliffy/command';
import { listQueues } from './cups.ts';
import { loadServerKey, resolveRelays, serverAddress } from './keys.ts';

process.umask(0o077);
const cli = new Command()
  .name('bun run print-server')
  .description('Run and inspect the private print server.');

function cvmCommand() {
  return new Command()
    .option('--key-file <path:string>', 'Read the CVM signing key from a file (overrides PRINT_NSEC_FILE).')
    .option('--cvm-key <secret:string>', 'Use an nsec or hex signing key directly; prefer --key-file to keep secrets out of argv.')
    .option('--relays <urls:string>', 'Comma-separated ws:// or wss:// relay URLs (overrides RELAY).');
}

cli.action(() => { cli.showHelp(); })
  .command('serve', cvmCommand())
  .arguments('[owner:string]')
  .description('Start the server. To initialize ownership, pass a public key or set OWNER (formerly FIRST_ADMIN).')
  .option('--printers <queues:string>', 'Comma-separated CUPS queue names (overrides PRINTERS).')
  .action(async ({ printers, ...options }, owner) => {
    const { serve } = await import('./index.ts');
    await serve(printers ?? process.env.PRINTERS ?? '', owner ?? process.env.OWNER ?? process.env.FIRST_ADMIN, options);
    process.exit(0);
  })
  .command('printers', 'List local CUPS queue names.')
  .action(async () => {
    const queues = await listQueues();
    if (!queues) throw Error('CUPS is not reachable; check `lpstat -p` and CUPS_SOCKET.');
    if (!queues.length) console.error('CUPS has no queues configured.');
    for (const queue of queues) console.log(queue);
  })
  .command('pubkey', cvmCommand())
  .description('Print the server nprofile, creating its identity on first use.')
  .action(options => {
    const relays = resolveRelays(options.relays);
    console.log(serverAddress(loadServerKey(options).pubkey, relays));
  });

try {
  await cli.parse(process.argv.slice(2));
} catch (error) {
  console.error(`Print server: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
