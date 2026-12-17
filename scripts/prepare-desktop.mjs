import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const engine = join(root, 'engine');
const resourceDir = join(root, 'src-tauri', 'resources', 'engine');
const appDir = join(resourceDir, 'app');

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} gagal (${result.status}):\n${result.stderr || result.stdout}`);
  return result.stdout;
}

if (process.platform !== 'win32') throw new Error('Packaging ini membutuhkan Windows dan runtime Node Windows.');
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) throw new Error('Gunakan Node >=22.13 dengan node:sqlite.');
const target = process.env.TAURI_ENV_TARGET_TRIPLE;
if (target && !target.startsWith({ x64: 'x86_64-', arm64: 'aarch64-', ia32: 'i686-' }[process.arch] ?? 'unsupported')) {
  throw new Error(`Arsitektur Node ${process.arch} berbeda dengan target Tauri ${target}.`);
}
run(process.execPath, ['--input-type=module', '-e', 'import { DatabaseSync } from "node:sqlite"; new DatabaseSync(":memory:").close();']);
run(process.execPath, [join(engine, 'node_modules', 'typescript', 'bin', 'tsc'), '--noEmit', '-p', join(engine, 'tsconfig.json')]);
await rm(join(engine, 'dist'), { recursive: true, force: true });
run(process.execPath, [join(engine, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(engine, 'tsconfig.build.json')]);

// Hanya output kompilasi dan dependensi production; DB, .env, serta source workspace tidak disalin.
// Folder resource harus dibangun ulang secara bersih agar dependensi lama tidak ikut terdistribusi.
await mkdir(dirname(resourceDir), { recursive: true });
try {
  await mkdir(resourceDir, { recursive: false });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
  await rm(resourceDir, { recursive: true });
  await mkdir(resourceDir);
}
await mkdir(appDir, { recursive: true });
await cp(join(engine, 'dist'), appDir, { recursive: true });
await writeFile(join(appDir, 'package.json'), JSON.stringify({ private: true, type: 'module' }, null, 2));

const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error('Jalankan melalui npm run desktop:prepare agar npm CLI tersedia.');
const dependencies = run(process.execPath, [npmCli, 'ls', '--omit=dev', '--all', '--parseable'], engine)
  .trim().split(/\r?\n/).slice(1);
for (const dependency of dependencies) {
  const path = relative(engine, dependency);
  if (isAbsolute(path) || path.startsWith('..') || !path.startsWith(`node_modules`)) {
    throw new Error(`Dependensi di luar engine tidak didukung: ${dependency}`);
  }
  await cp(dependency, join(appDir, path), {
    recursive: true,
    filter: source => source === dependency || !relative(dependency, source).split(/[\\/]/).includes('node_modules'),
  });
}
await cp(process.execPath, join(resourceDir, 'node.exe'));
const license = process.env.GUILDDESK_NODE_LICENSE
  ? await readFile(process.env.GUILDDESK_NODE_LICENSE, 'utf8')
  : await (async () => {
      const response = await fetch(`https://raw.githubusercontent.com/nodejs/node/${process.version}/LICENSE`, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Gagal mengambil lisensi Node (HTTP ${response.status}); set GUILDDESK_NODE_LICENSE untuk build offline.`);
      return response.text();
    })();
if (!license.includes('Permission is hereby granted')) throw new Error('Lisensi Node tidak valid.');
await writeFile(join(resourceDir, 'NODE-LICENSE.txt'), license);
await writeFile(join(resourceDir, 'runtime.json'), JSON.stringify({ node: process.version, arch: process.arch, platform: process.platform }, null, 2));
console.log(`Resource desktop siap: ${resourceDir} (Node ${process.version}, ${process.arch}).`);
