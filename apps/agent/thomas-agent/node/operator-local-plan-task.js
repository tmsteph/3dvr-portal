// Private, proposal-only worker adapter. No tools, CRM writes, or send path.
async function runOperatorLocalPlanTask(record, env = process.env) {
  if (!record.id?.startsWith('operator-http-') || record.backend !== 'local-plan'
    || record.queueSource !== 'operator-http'
    || record.unsafe || record.riskClass !== 'draft'
    || env.THREEDVR_OPERATOR_LOCAL_PLAN_ENABLED !== '1'
    || env.OPERATOR_MODEL_LOCAL_ONLY !== '1') {
    throw new Error('Local planning is disabled or the record is not an eligible signed draft');
  }
  const { routerFromEnv } = require('../../../../operator-core/operator-core/dist/model/config.js');
  // A virtual draft target, not an enrolled or executable device. Do not
  // expose filesystem, network, CRM or messaging capabilities to the model.
  const device = { device_id: 'business-draft', kind: 'host_agent',
    display_name: 'Proposal only (human review required)', public_key: 'not-enrolled',
    enrolled_at: new Date().toISOString(), trust: { status: 'healthy', last_seen_at: new Date().toISOString() },
    capabilities: [{ name: 'business.draft', version: '1.0.0', risk: 'R0', args_schema: {},
      preconditions: [], description: 'Draft a suggested next step, qualification, or message for review; never execute it.' }] };
  const result = await routerFromEnv(env).propose({description:record.task, devices:[device],
    constraints:{proposal_only:true,human_review_required:true,no_external_actions:true}});
  return {ok:true,backend:'local-plan',result:{stdout:JSON.stringify({
    ...result, proposal_only:true, human_review_required:true, executed_actions:0
  })}};
}

module.exports = { runOperatorLocalPlanTask };
