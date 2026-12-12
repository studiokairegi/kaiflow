import { fileURLToPath } from 'node:url';
// Rewrites `select plan(N);` in every database test file to the real number of assertions. Run after editing a test.
import fs from 'node:fs'; import path from 'node:path';
import { withPlan, plannedCount, countAssertions } from './lib/tapcount.mjs';
const dir = fileURLToPath(new URL('../../supabase/tests/kaistream/', import.meta.url));
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.test.sql')).sort()) {
  const p = path.join(dir, f); const s = fs.readFileSync(p, 'utf8'); const n = countAssertions(s);
  if (plannedCount(s) !== n) { fs.writeFileSync(p, withPlan(s)); console.log(`${f}: plan -> ${n}`); } else console.log(`${f}: ${n} ok`);
}
