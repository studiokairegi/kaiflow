// Phase F audit F-6: every JSON/text response from a function carries X-Content-Type-Options: nosniff (the site's own headers already do).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { responder } from '../../supabase/functions/_shared/kaistream/http.ts';

test('the shared responder sets nosniff and no-store on every JSON reply, including errors and refusals', async () => {
  const env = { get: (k: string) => (k === 'APP_URL' ? 'https://app.example' : undefined) };
  const r = responder(new Request('https://f.example/x', { headers: { origin: 'https://app.example' } }), env);
  for (const status of [200, 400, 403, 429, 500]) {
    const res = r.json({ ok: true }, status);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', `status ${status}`); assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});
test('every place a function builds a JSON or text Response sets nosniff', () => {
  for (const f of ['http.ts', 'extension.ts', 'push.ts', 'handlers.ts']) {
    const src = fs.readFileSync(new URL(`../../supabase/functions/_shared/kaistream/${f}`, import.meta.url), 'utf8');
    const builders = src.match(/new Response\((?:JSON\.stringify\(body\)|body), \{ status, headers: \{[^}]*\} \}\)/g) ?? [];
    assert.ok(builders.length >= 1, `${f}: found its response builder`); for (const b of builders) assert.match(b, /X-Content-Type-Options': 'nosniff'/, f);
  }
  assert.match(fs.readFileSync(new URL('../../supabase/functions/kaistream-youtube-poll/index.ts', import.meta.url), 'utf8'), /'X-Content-Type-Options': 'nosniff'/);
});
