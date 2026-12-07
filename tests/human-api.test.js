import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const html = fs.readFileSync(
  new URL('../human-api/index.html', import.meta.url),
  'utf8'
);
const appSource = fs.readFileSync(
  new URL('../human-api/app.js', import.meta.url),
  'utf8'
);

test('human API page identifies itself and its canonical URL', () => {
  assert.ok(html.includes('<title>Human API | Hire a human like you’d call an API | 3DVR</title>'));
  assert.ok(html.includes('href="https://portal.3dvr.tech/human-api/"'));
  assert.ok(html.includes('Thomas Stephens'));
});

test('human API page publishes no fixed prices', () => {
  // Thomas set the rule: the rate is negotiated per job, so the page must
  // not state a dollar amount anywhere.
  assert.equal(/\$\s?\d/.test(html), false);
  assert.ok(html.includes('negotiated per job'));
});

test('job request form collects name, contact, task, where, and when', () => {
  assert.ok(html.includes('id="humanApiRequest"'));
  for (const field of ['name="name"', 'name="contact"', 'name="task"', 'name="where"', 'name="when"']) {
    assert.ok(html.includes(field), `form is missing ${field}`);
  }
  // Honeypot stays in place like the sibling intake forms.
  assert.ok(html.includes('name="website"'));
});

test('register section anchors at #register and stays honest about the network', () => {
  assert.ok(html.includes('id="register"'));
  assert.ok(html.includes('Register your labor'));
  assert.ok(html.includes('negotiate your own rate per job'));
  // The network is starting now: human #0 only, no invented members.
  assert.ok(html.includes('human #0'));
  assert.ok(html.includes('the network is starting now'));
});

test('labor registration form collects name, contact, skills, base, range, and notes', () => {
  assert.ok(html.includes('id="humanApiRegister"'));
  for (const field of ['name="skills"', 'name="based"', 'name="range"', 'name="notes"']) {
    assert.ok(html.includes(field), `registration form is missing ${field}`);
  }
});

test('labor registrations write to the shared Gun CRM with the labor shape', () => {
  assert.ok(appSource.includes('lead-human-api-labor-'));
  assert.ok(appSource.includes("source: 'human-api-labor'"));
  assert.ok(appSource.includes("tags: 'human-api, labor-registration'"));
});

test('job requests write to the shared Gun CRM with the human-api shape', () => {
  assert.ok(appSource.includes("const CRM_NODE = '3dvr-crm';"));
  assert.ok(appSource.includes("const TOUCH_LOG_NODE = 'crm-touch-log';"));
  assert.ok(appSource.includes('lead-human-api-'));
  assert.ok(appSource.includes("source: 'human-api'"));
  assert.ok(appSource.includes("tags: 'human-api, job-request'"));
});
