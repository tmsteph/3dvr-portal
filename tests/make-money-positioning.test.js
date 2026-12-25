import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('make-money positioning states the goal without guaranteeing outcomes', async () => {
  const [home, landing, freePage, crew, shop] = await Promise.all([
    read('index.html'), read('make-money/index.html'), read('free-page/index.html'),
    read('crew-availability/index.html'), read('shop-sites/index.html')
  ]);
  for (const html of [home, landing, freePage, crew, shop]) {
    assert.match(html, /help people make and save money/i);
    assert.match(html, /does not guarantee|No income/i);
    assert.doesNotMatch(html, /guaranteed (income|leads|bookings|sales)|passive income|hands-free income/i);
  }
  assert.match(landing, /Paid and completed/);
  assert.match(landing, /Built, awaiting launch/);
  assert.match(landing, /headline.*websites/);
  assert.doesNotMatch(landing, /Tom Butcher|Pakk|Jason|CTUS/);
});

test('make-money intake form and backend are wired with safeguards', async () => {
  const [landing, api] = await Promise.all([
    read('make-money/index.html'),
    read('api/calendar/reminder-email.js')
  ]);
  assert.match(landing, /id="makeMoneyIntake"/);
  assert.match(landing, /name="identity"/);
  assert.match(landing, /value="quiet"/);
  assert.match(landing, /make-money-intake/);
  assert.match(api, /createMakeMoneyIntakeEmailHandler/);
  assert.match(api, /make-money:global/);
  assert.match(api, /Consent to contact is required/);
  assert.doesNotMatch(landing, /type="password"|name="bank|name="ssn/i);
});

test('survey mode covers all five audiences on the make-money intake', async () => {
  const [landing, api] = await Promise.all([
    read('make-money/index.html'),
    read('api/calendar/reminder-email.js')
  ]);
  for (const audience of ['crew','stagehands','small-biz','automation','free-site']) {
    assert.match(landing, new RegExp(`'${audience}':`));
    assert.match(api, new RegExp(`'${audience}'`));
  }
  assert.match(landing, /survey_audience/);
  assert.match(landing, /pain_choice/);
  assert.match(landing, /willingness_pay/);
  assert.match(api, /Unknown survey audience/);
  assert.match(api, /Community survey response/);
  assert.match(api, /survey-.*-2026-12/);
});
