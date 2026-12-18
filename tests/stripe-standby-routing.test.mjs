import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { test } from 'node:test';

// Exercise the production guard and dispatch statements over real loopback HTTP.
// Other portal routes, middleware and the Stripe transport are intentionally mocked.
const source = readFileSync(new URL('../scripts/self-host-server.mjs', import.meta.url), 'utf8');
const guardStart = source.indexOf('  if (STANDBY_MODE) {\n    const standbyBlocked');
const guardEnd = source.indexOf('\n  if (', guardStart + 1);
const dispatchStart = source.indexOf("  if (url.pathname === '/api/webhooks/stripe' || url.pathname === '/webhooks/stripe') {");
const dispatchEnd = source.indexOf('\n  }', dispatchStart) + 4;
assert.ok(guardStart >= 0 && guardEnd > guardStart && dispatchStart > guardEnd && dispatchEnd > dispatchStart,
  'production guard and dispatch must exist in this order');
const guard = source.slice(guardStart, guardEnd);
const dispatch = source.slice(dispatchStart, dispatchEnd);
const route = new Function('STANDBY_MODE', 'req', 'res', 'url', 'json', 'runRawApiHandler', 'stripeWebhookHandler', `${guard}\n${dispatch}\nreturn json(res, 200, { shell: true });`);
const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};
const aliases = ['/api/webhooks/stripe', '/webhooks/stripe'];

for (const standby of [true, false]) {
  test(`Stripe aliases: ${standby ? 'standby rejects' : 'primary dispatches'} POSTs`, async () => {
    const calls = [];
    const mockHandler = Symbol('no live Stripe handler');
    const server = createServer((req, res) => route(standby, req, res, new URL(req.url, 'http://localhost'), json,
      (handler, request, response, url) => {
        assert.equal(handler, mockHandler);
        calls.push({ method: request.method, path: url.pathname });
        json(response, 200, { mock: true });
      }, mockHandler));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    try {
      const origin = `http://127.0.0.1:${server.address().port}`;
      for (const path of aliases) {
        const response = await fetch(origin + path, { method: 'POST', body: '{}' });
        assert.equal(response.status, standby ? 503 : 200, path);
        const body = await response.json();
        assert.equal(standby ? body.standby : body.mock, true, path);
      }
      assert.deepEqual(calls, standby ? [] : aliases.map(path => ({ method: 'POST', path })));
      const home = await fetch(origin + '/');
      assert.equal(home.status, 200);
      assert.equal((await home.json()).shell, true);
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
  });
}
