/** Writes conformance/features-invoice.json: featuresUsedBy() of the sample invoice (Rust must match). */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { featuresUsedBy } from '../packages/core/src/features.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sample = join(here, '..', 'packages', 'sample');
const load = (f: string) => JSON.parse(readFileSync(join(sample, f), 'utf8'));
const used = featuresUsedBy(load('invoice.report.json'), ref => { try { return load(ref); } catch { return undefined; } });
writeFileSync(join(here, 'features-invoice.json'), JSON.stringify(used, null, 1) + '\n');
console.log(used.length + ' features');
