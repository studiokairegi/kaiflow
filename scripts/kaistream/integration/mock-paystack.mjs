// A small stand-in for api.paystack.co for LOCAL integration runs only. The Edge Functions reach it through PAYSTACK_API_BASE
// (honoured only for loopback / host.docker.internal, see supabase/functions/_shared/paystack.ts).
// It answers the two calls the app makes and lets a test script a bad day: wrong amount, abandoned payment, HTTP 500.
import http from 'node:http';

export function startMockPaystack({ port = 4010, host = '0.0.0.0', fxRate = 100 } = {}) {
  const inits = new Map();       // reference -> initialize body
  const overrides = new Map();   // reference -> { status, amount, currency, channel, fees, httpStatus }
  const calls = [];              // { method, url, auth }
  let nextId = 1000, failInit = false;

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      calls.push({ method: req.method, url: req.url, auth: String(req.headers.authorization ?? '') });
      const send = (status, obj) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (!String(req.headers.authorization ?? '').startsWith('Bearer sk_')) return send(401, { status: false, message: 'Invalid key' });
      // FX provider stand-in (open.er-api.com shape). The function is pointed here with FX_PROVIDER_URL so the run is deterministic: 1 USD = fxRate KES.
      if (req.method === 'GET' && req.url === '/fx') { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ result: 'success', time_last_update_unix: Math.floor(Date.now() / 1000), rates: { KES: fxRate, USD: 1 } })); return; }
      if (req.method === 'POST' && req.url === '/transaction/initialize') {
        if (failInit) return send(500, { status: false, message: 'Mock failure' });
        const b = JSON.parse(body || '{}');
        inits.set(b.reference, b);
        return send(200, { status: true, message: 'Authorization URL created', data: { authorization_url: `https://checkout.paystack.com/mock-${nextId}`, access_code: `mockaccess${nextId++}`, reference: b.reference } });
      }
      const m = req.url.match(/^\/transaction\/verify\/([^/?]+)$/);
      if (req.method === 'GET' && m) {
        const ref = decodeURIComponent(m[1]); const init = inits.get(ref); const o = overrides.get(ref) ?? {};
        if (o.httpStatus) return send(o.httpStatus, { status: false, message: 'Mock failure' });
        if (!init && !o.amount) return send(404, { status: false, message: 'Transaction reference not found' });
        return send(200, { status: true, message: 'Verification successful', data: {
          id: o.id ?? nextId++, status: o.status ?? 'success', reference: ref, amount: o.amount ?? init.amount, currency: o.currency ?? init.currency,
          fees: o.fees ?? 1500, paid_at: new Date().toISOString(), channel: o.channel ?? 'card' } });
      }
      send(404, { status: false, message: 'Unknown mock route' });
    });
  });
  return new Promise((resolve) => server.listen(port, host, () => resolve({
    port: server.address().port, calls, inits,
    setVerify: (ref, o) => overrides.set(ref, o), clearVerify: (ref) => overrides.delete(ref), failInitialize: (v) => { failInit = v; },
    close: () => new Promise((r) => server.close(() => r())),
  })));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const m = await startMockPaystack({ port: Number(process.env.MOCK_PORT ?? 4010) });
  console.log(`mock Paystack listening on :${m.port}`);
}
