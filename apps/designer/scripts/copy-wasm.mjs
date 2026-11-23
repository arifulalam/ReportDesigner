// Copies the WebAssembly engine built by apps/preview/build.sh (or downloaded from the CI artifact "rdnext-wasm")
// into public/pkg so the designer previews with the Rust engine instead of the TypeScript reference engine.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const src = process.argv[2] ?? join(here, '..', '..', 'preview', 'pkg');
if (!existsSync(join(src, 'rdnext_wasm.js'))) { console.error(`no rdnext_wasm.js in ${src} — run apps/preview/build.sh first, or pass the folder: npm run wasm -w @rdnext/designer -- <dir>`); process.exit(1); }
const dst = join(here, '..', 'public', 'pkg');
mkdirSync(dst, { recursive: true });
cpSync(src, dst, { recursive: true });
console.log(`copied ${src} -> ${dst}`);
