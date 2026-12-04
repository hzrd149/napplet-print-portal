import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

// Upstream distributes the deploy CLI as standalone release binaries.
const version = '0.16.0';
const checksums: Record<string, string> = {
  'darwin-arm64': '835227626bf89eb3d008e5f7dbb0f5de73986f864dfece26d4b02a74bc413395',
  'darwin-x64': '61813b67b9158ed1fd555102c191e7b59ebb44546e0a7d7906674637c845d3a2',
  'linux-arm64': '21a5aa9f685c153d7b9f517ab465f9509eb04656cf667f55eb9cc0846cce72a1',
  'linux-x64': '8b117a62d88e29ec7e865343b7a5fd62e4ddc3d910c227534ec9c7da61a0722a',
  'win32-x64': '06b47fa181190a66f51ed187a23da4807d4c5403faa8a0146438cf8932b0f54c',
};
const platform = `${process.platform}-${process.arch}`;
const checksum = checksums[platform];
if (!checksum) throw Error(`No napplet CLI ${version} release for ${platform}`);

const name = process.platform === 'win32' ? 'napplet-windows-x86_64.exe'
  : `napplet-${process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`;
const cache = join(import.meta.dir, '../node_modules/.cache/napplet', version);
const executable = join(cache, name);
async function matchesRelease(path: string) {
  const file = Bun.file(path);
  if (!await file.exists()) return false;
  const hash = new Bun.CryptoHasher('sha256');
  for await (const chunk of file.stream()) hash.update(chunk);
  return hash.digest('hex') === checksum;
}

if (!await matchesRelease(executable)) {
  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, 'download-'));
  try {
    const url = `https://github.com/napplet/web/releases/download/%40napplet/cli%40${version}/${name}`;
    const response = await fetch(url);
    if (!response.ok) throw Error(`Downloading ${name}: HTTP ${response.status}`);
    const download = join(temp, name);
    await Bun.write(download, response);
    if (!await matchesRelease(download)) throw Error(`Checksum mismatch for ${name}`);
    await chmod(download, 0o755);
    await rename(download, executable);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// Defaults: current-format manifests and no Zapstore listing. Pass `--format …`
// or `--zapstore` to override either one.
const args = process.argv.slice(2);
const defaults = [
  ...(args.some((a) => a === '--format' || a.startsWith('--format=')) ? [] : ['--format', 'current']),
  ...(args.some((a) => a === '--zapstore' || a === '--no-zapstore') ? [] : ['--no-zapstore']),
];

process.exit(await Bun.spawn([executable, 'deploy', ...defaults, ...args], {
  stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
}).exited);
