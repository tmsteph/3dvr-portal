import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { launchConfiguredPlaywrightBrowser } from '../scripts/playwright/browser-targets.mjs';

const taskId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const origin = 'http://127.0.0.1:4179';
const pilot = '/operator/hosted-pilot/';
const files = new Map([
  [pilot, ['../operator/hosted-pilot/index.html', 'text/html']],
  [pilot + 'page.js', ['../operator/hosted-pilot/page.js', 'application/javascript']],
  [pilot + 'prospect-panel.js', ['../operator/hosted-pilot/prospect-panel.js', 'application/javascript']],
  ['/operator/hosted-pilot-client.js', ['../operator/hosted-pilot-client.js', 'application/javascript']]
]);

test('hosted prospect panel: real browser, intercepted signer and API, no external transport', async () => {
  const browser = await launchConfiguredPlaywrightBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    page.setDefaultTimeout(10000);
    const calls = [];
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      const file = files.get(url.pathname);
      if (file) return route.fulfill({ contentType: file[1], body: await readFile(new URL(file[0], import.meta.url), 'utf8') });
      if (url.pathname === '/operator/forge.js') {
        return route.fulfill({ contentType: 'application/javascript', body: `export async function createSignedPortalProof(scope, action, fields) {
          return {authPub:'mock-public',authProof:JSON.stringify({scope,action,fields})};
        }` });
      }
      if (['/gun-init.js','/auth-identity.js'].includes(url.pathname)) {
        return route.fulfill({ contentType: 'application/javascript', body: '' });
      }
      if (url.pathname !== '/api/hosted-operator') return route.abort();
      const payload = route.request().postDataJSON();
      calls.push(payload);
      const respond = (json, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(json) });
      if (payload.action === 'submit') {
        if (calls.length === 1) return respond({error:'simulated_lost_response'}, 503);
        return respond({id:taskId,status:'queued'});
      }
      if (payload.action === 'status') return respond({id:taskId,status:'completed',result:{draft:'<img src=x onerror=alert(1)>'}});
      if (payload.action === 'prospect-preview') return respond({status:'review_required'});
      if (payload.action === 'cancel') return respond({id:taskId,status:'cancelled'});
      return respond({error:'unexpected_action'}, 400);
    });
    try {
      await page.goto(origin + pilot);
      await page.getByRole('heading', {name:'Prospect review (draft only)'}).waitFor();
      await page.locator('#prospect-name').fill('Example');
      await page.locator('#prospect-need').fill('Public workflow request');
      await page.locator('#prospect-source').fill('https://user:pass@example.test/job');
      const submit = page.getByRole('button', {name:'Queue draft review'});
      const status = page.locator('#prospect-status');
      await submit.click();
      await status.filter({hasText:'Request not confirmed'}).waitFor();
      assert.equal(calls.length, 0);
      await page.locator('#prospect-source').fill('https://example.test/job');
      await submit.click();
      await status.filter({hasText:'simulated_lost_response'}).waitFor();
      await submit.click();
      await status.filter({hasText:'Review task: queued'}).waitFor();
      assert.deepEqual(calls[0], calls[1], 'uncertain retry uses identical fields and test proof');
      assert.equal(calls[0].kind, 'prospect-review');
      assert.deepEqual(JSON.parse(calls[0].prospect), {name:'Example',need:'Public workflow request',source:'https://example.test/job'});
      assert.equal(await page.locator('#prospect-task-id').inputValue(), taskId);
      await page.getByRole('button', {name:'Check review'}).click();
      await status.filter({hasText:'Review task: completed'}).waitFor();
      assert.match(await page.locator('#prospect-result').textContent(), /<img/);
      assert.equal(await page.locator('#prospect-result img').count(), 0);
      await page.getByRole('button', {name:'Preview CRM admission (read-only)'}).click();
      await status.filter({hasText:'no approval or CRM write'}).waitFor();
      await page.getByRole('button', {name:'Cancel review'}).click();
      await status.filter({hasText:'Task: cancelled'}).waitFor();
      assert.deepEqual(calls.map(c => c.action), ['submit','submit','status','prospect-preview','cancel']);
      for (const {action, authPub, authProof, ...fields} of calls) {
        assert.equal(authPub, 'mock-public');
        assert.deepEqual(JSON.parse(authProof), {scope:'hosted-operator-task',action,fields});
      }
      assert.equal(await page.getByRole('button', {name:/send|approve/i}).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(errors, []);
    } finally { await page.close(); }
  } finally { await browser.close(); }
});
