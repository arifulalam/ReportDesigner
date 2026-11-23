// Copies the native libraries built per platform into every SDK's package layout.
// Usage: node scripts/stage-natives.mjs <dir>   where <dir> holds <rid>/<library> folders
//   rid = linux-x64 | linux-arm64 | win-x64 | win-x86 | osx-arm64 | osx-x64
import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const src = resolve(process.argv[2] ?? '');
if (!process.argv[2] || !existsSync(src)) { console.error('usage: node scripts/stage-natives.mjs <dir with <rid>/<library> folders>'); process.exit(2); }

// where each SDK looks for a platform's library (see its loader)
const MAP = {
  'linux-x64':   { lib: 'librdnext.so',    dotnet: 'linux-x64',   node: 'linux-x64',    python: 'linux-x64',    php: 'linux-x64',    jna: 'linux-x86-64' },
  'linux-arm64': { lib: 'librdnext.so',    dotnet: 'linux-arm64', node: 'linux-arm64',  python: 'linux-arm64',  php: 'linux-arm64',  jna: 'linux-aarch64' },
  'win-x64':     { lib: 'rdnext.dll',      dotnet: 'win-x64',     node: 'win32-x64',    python: 'win32-x64',    php: 'windows-x64',  jna: 'win32-x86-64' },
  'win-x86':     { lib: 'rdnext.dll',      dotnet: 'win-x86',     node: 'win32-ia32',   python: 'win32-x86',    php: 'windows-x86',  jna: 'win32-x86' },
  'osx-arm64':   { lib: 'librdnext.dylib', dotnet: 'osx-arm64',   node: 'darwin-arm64', python: 'darwin-arm64', php: 'darwin-arm64', jna: 'darwin-aarch64' },
  'osx-x64':     { lib: 'librdnext.dylib', dotnet: 'osx-x64',     node: 'darwin-x64',   python: 'darwin-x64',   php: 'darwin-x64',   jna: 'darwin-x86-64' },
};
const dest = (m) => ({
  dotnet: join(root, 'dotnet', 'native', m.dotnet),
  node: join(root, 'sdk', 'node', 'native', m.node),
  python: join(root, 'sdk', 'python', 'reportdesigner', 'native', m.python),
  php: join(root, 'sdk', 'php', 'native', m.php),
  jna: join(root, 'sdk', 'java', 'src', 'main', 'resources', m.jna),
});

let n = 0;
for (const rid of readdirSync(src)) {
  const name = rid.replace(/^native-/, '');
  const m = MAP[name];
  if (!m) { console.warn(`skipping unknown folder ${rid}`); continue; }
  const file = join(src, rid, m.lib);
  if (!existsSync(file)) { console.warn(`skipping ${rid}: ${m.lib} not found`); continue; }
  for (const d of Object.values(dest(m))) { mkdirSync(d, { recursive: true }); cpSync(file, join(d, m.lib)); }
  console.log(`staged ${name}`); n++;
}
if (!n) { console.error('no native libraries staged'); process.exit(1); }
