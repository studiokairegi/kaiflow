// pgTAP plan bookkeeping. Every assertion in supabase/tests/kaistream/*.test.sql starts a statement at the beginning of a line
// (`select is(`, `select throws_ok(` ...), so the planned number can be checked statically. A wrong plan() is the most common
// authoring error in pgTAP files and cannot be found without a database, so we check it here.
export const ASSERTIONS = ['ok', 'is', 'isnt', 'throws_ok', 'lives_ok', 'is_empty', 'matches', 'results_eq', 'cmp_ok', 'set_eq', 'bag_eq'];
const RE = new RegExp(`^select (?:${ASSERTIONS.join('|')})\\(`, 'gm');
export const countAssertions = (sql) => (sql.match(RE) ?? []).length;
export const plannedCount = (sql) => { const m = sql.match(/^select plan\((\d+)\);/m); return m ? Number(m[1]) : null; };
export const withPlan = (sql) => sql.replace(/^select plan\(\d+\);/m, `select plan(${countAssertions(sql)});`);
