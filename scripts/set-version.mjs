// Stamps one version into every package manifest. Usage: node scripts/set-version.mjs 0.3.0
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const v = (process.argv[2] ?? '').replace(/^v/, '');
if (!/^\d+\.\d+\.\d+([-.][0-9A-Za-z.]+)?$/.test(v)) { console.error('usage: node scripts/set-version.mjs <x.y.z>'); process.exit(2); }
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const edit = (file, fn) => { const p = join(root, file); const a = readFileSync(p, 'utf8'); const b = fn(a); if (a === b) console.warn(`unchanged: ${file}`); writeFileSync(p, b); };

edit('sdk/node/package.json', (s) => s.replace(/("version":\s*")[^"]+/, `$1${v}`));
edit('sdk/python/pyproject.toml', (s) => s.replace(/^version = ".*"$/m, `version = "${v}"`));
edit('sdk/java/pom.xml', (s) => s.replace(/(<artifactId>reportdesigner<\/artifactId>\s*<version>)[^<]+/, `$1${v}`));
edit('dotnet/src/ReportDesigner/ReportDesigner.csproj', (s) => s.replace(/<Version>[^<]+<\/Version>/, `<Version>${v}</Version>`));
edit('sdk/php/composer.json', (s) => (/"version"/.test(s) ? s.replace(/("version":\s*")[^"]+/, `$1${v}`) : s)); // Packagist takes the version from the git tag
edit('Cargo.toml', (s) => s.replace(/^version = ".*"$/m, `version = "${v}"`)); // [workspace.package]
edit('crates/reportdesigner/Cargo.toml', (s) => s.replace(/(rdnext-core = \{ path = "..\/rdnext-core", version = ")[^"]+/, `$1${v}`));
console.log(`version set to ${v}`);
