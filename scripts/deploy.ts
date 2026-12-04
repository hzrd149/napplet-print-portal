import { chmod, mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

// Upstream distributes the deploy CLI as standalone release binaries.
const version = '0.14.1';
const checksums: Record<string, string> = {
  'darwin-arm64': '8559f4d484e7c91f718eb344d931f1058f06a77f7da178cd602f85f030d5ddee',
  'darwin-x64': 'cf74e701ca3814a1d223aaf444ead2b781ed6642033c7f02dd84ba9773a3c44f',
  'linux-arm64': 'f32a3f5e81b10332907f491151edde2d7310f8a9c92a052feffd8ec70ba94e34',
  'linux-x64': 'e7008d95cfd1882bd91b513ecfa440b22bfcfc9f0c92b57da4fbdc364d3c8ebd',
  'win32-x64': 'd86b16fd55ef35dab10a74a41bd19aae44faea12e5f93b61e7e49688480bca27',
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

process.exit(await Bun.spawn([executable, 'deploy', ...process.argv.slice(2)], {
  stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
}).exited);
