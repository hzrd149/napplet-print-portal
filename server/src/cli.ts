import { Command } from '@cliffy/command';
import { listQueues } from './cups.ts';
import { loadServerKey, resolveRelays, serverAddress } from './keys.ts';
import { NAPPLET_NADDR, PAJA_URL, pajaIntentLink } from '../../napplet/src/intent.ts';

process.umask(0o077);
const cli = new Command()
  .name('bun run cli')
  .description('Run and inspect the private print server.');

function cvmCommand() {
  return new Command()
    .option('--key-file <path:string>', 'Read the CVM signing key from a file (overrides PRINT_NSEC_FILE).')
    .option('--cvm-key <secret:string>', 'Use an nsec or hex signing key directly; prefer --key-file to keep secrets out of argv.')
    .option('--relays <urls:string>', 'Comma-separated ws:// or wss:// relay URLs (overrides RELAYS).');
}

cli.action(() => { cli.showHelp(); })
  .command('serve', cvmCommand())
  .arguments('[owner:string]')
  .description('Start the server. Pass the owner\'s public key or set OWNER (formerly FIRST_ADMIN); it is read on every start.')
  .option('--printers <queues:string>', 'Comma-separated CUPS queue names (overrides PRINTERS).')
  .option(
    '--max-blob-mib <mib:number>',
    'Largest document, in MiB, the server downloads as an encrypted blob; 0 turns downloads off (overrides MAX_BLOB_MIB; default 50).',
  )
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
  })
  .command('link', cvmCommand())
  .description('Print a Kehto Paja link that opens the napplet on this server through NAP-INTENT (napplet:print/open).')
  .option('--napplet <pointer:string>', 'The napplet naddr or nevent to open.', { default: NAPPLET_NADDR })
  .option('--paja <url:string>', 'The Paja runtime URL.', { default: PAJA_URL })
  .action(({ napplet, paja, ...options }) => {
    const relays = resolveRelays(options.relays);
    console.log(pajaIntentLink(serverAddress(loadServerKey(options).pubkey, relays), napplet, paja));
  });

try {
  await cli.parse(process.argv.slice(2));
} catch (error) {
  console.error(`Print server: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
