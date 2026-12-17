import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';

const workflowUrl = new URL('../examples/n8n/lead-intake-reliability.json', import.meta.url);
const docUrl = new URL('../docs/agent-revenue/n8n-lead-intake-proof.md', import.meta.url);

async function loadWorkflow() {
  return JSON.parse(await readFile(workflowUrl, 'utf8'));
}

test('n8n proof is import-shaped and disarmed', async () => {
  const workflow = await loadWorkflow();
  const names = new Set(workflow.nodes.map((node) => node.name));

  assert.equal(workflow.active, false);
  assert.equal(workflow.name, '3DVR Lead Intake Reliability Demo');
  assert.equal(workflow.nodes.length, 8);
  assert.ok(names.has('Webhook'));
  assert.ok(names.has('Validate + Dedupe'));
  assert.ok(names.has('Prepare CRM Mutation'));
  assert.equal(workflow.nodes.some((node) => node.type === 'n8n-nodes-base.httpRequest'), false);
});

test('n8n proof makes duplicate and validation behavior explicit', async () => {
  const workflow = await loadWorkflow();
  const validate = workflow.nodes.find((node) => node.name === 'Validate + Dedupe');
  const code = validate?.parameters?.jsCode || '';

  assert.match(code, /leadId is required/);
  assert.match(code, /idempotencyKey/);
  assert.match(code, /\$getWorkflowStaticData\('global'\)/);
  assert.match(code, /24 \* 60 \* 60 \* 1000/);
  assert.match(code, /duplicate/);
});

function executeCodeNodes(workflow, body, store) {
  const node = name => workflow.nodes.find(item => item.name === name);
  const validate = new Function('$input', '$getWorkflowStaticData', node('Validate + Dedupe').parameters.jsCode);
  const prepare = new Function('$json', node('Prepare CRM Mutation').parameters.jsCode);
  const result = validate({ first: () => ({ json: { body } }) }, () => store)[0].json;
  if (!result.ok || result.duplicate) return result;
  return prepare(result)[0].json;
}

test('actual exported code nodes normalize, dedupe, reject and fail closed on contact review', async () => {
  const workflow = await loadWorkflow();
  const store = {};
  const lead = { leadId: 'demo-1', email: ' TEST@example.invalid ', state: 'nc', contactConsent: true };
  const accepted = executeCodeNodes(workflow, lead, store);
  assert.equal(accepted.crmMutation.fields.email, 'test@example.invalid');
  assert.equal(accepted.crmMutation.fields.contactConsent, true);
  assert.deepEqual(accepted.contactReview, { status: 'human_review_required', deliveryEnabled: false });
  const duplicate = executeCodeNodes(workflow, { ...lead, contactConsent: false }, store);
  assert.equal(duplicate.status, 'duplicate');
  assert.equal(duplicate.crmMutation, undefined);
  assert.equal(duplicate.contactReview, undefined);
  const invalid = executeCodeNodes(workflow, { leadId: '', email: 'bad', state: 'NC' }, store);
  assert.equal(invalid.status, 'invalid');
  assert.equal(invalid.crmMutation, undefined);
  for (const [index, value] of [undefined, false, 'true', 1, null].entries()) {
    const blocked = executeCodeNodes(workflow, { ...lead, leadId: 'no-consent-' + index, contactConsent: value }, store);
    assert.equal(blocked.crmMutation.fields.contactConsent, false);
    assert.deepEqual(blocked.contactReview, { status: 'blocked_no_consent', deliveryEnabled: false });
  }
  const outside = executeCodeNodes(workflow, { ...lead, leadId: 'outside', state: 'CA' }, store);
  assert.equal(outside.route, 'out_of_area');
  assert.deepEqual(outside.contactReview, { status: 'blocked_out_of_area', deliveryEnabled: false });
  const allowed = new Set(['n8n-nodes-base.webhook', 'n8n-nodes-base.code', 'n8n-nodes-base.if', 'n8n-nodes-base.respondToWebhook']);
  assert.ok(workflow.nodes.every(item => allowed.has(item.type) && !item.credentials));
  assert.match(workflow.nodes.find(item => item.name === 'Accept For CRM').parameters.responseBody, /contactReview: \$json\.contactReview/);
});
