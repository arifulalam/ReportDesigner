import { writeFileSync } from 'node:fs';
import { REPORT_SCHEMA_V1 } from '../core/src/schema-json.ts';
writeFileSync(new URL('./report-schema-1.0.json', import.meta.url), JSON.stringify(REPORT_SCHEMA_V1, null, 2));
console.log('schema written');
