# n8n Lead Intake Reliability Proof

This is a small, disarmed portfolio workflow for buyers evaluating 3DVR's automation work.
It is intentionally useful without requiring a buyer to share production credentials.

Import:

`examples/n8n/lead-intake-reliability.json`

## What it demonstrates

- POST webhook intake with an explicit response node.
- Input normalization and validation before downstream work.
- A 24-hour idempotency window keyed by `leadId`.
- Duplicate webhook acknowledgement without a second CRM mutation.
- Deterministic NC/SC routing before any optional model step.
- A production-shaped CRM upsert payload without making a live external write.
- Explicit 400, 200-duplicate, and 202-accepted outcomes.
- Explicit boolean consent and service-area gating for a human contact review; delivery is always disabled.
- No credentials or secrets embedded in the workflow.

## Why it is disarmed

The demo stops at a `crmMutation` object instead of calling a real CRM.
A client can inspect the exact fields and acceptance behavior first, then replace the final response with an authorized CRM/API node inside their sandbox.

This keeps a portfolio demonstration honest: it proves workflow structure, validation, routing, failure behavior, and handoff quality without claiming a client deployment that did not happen.
## Test payloads

Accepted:

```json
{"leadId":"lead-1001","email":"buyer@example.invalid","state":"NC","source":"demo","contactConsent":true}
```

Duplicate: send the accepted payload again within 24 hours. It should return `status: duplicate` and not produce another mutation.

Rejected:

```json
{"leadId":"","email":"not-an-email","state":"North Carolina"}
```

The rejected path should return HTTP 400 with validation errors.

## Production extension

For a paid sandbox project, the next node would be the buyer-authorized CRM/API write. The same `idempotencyKey` should also be persisted in a shared database when multiple workers can process the same source event; workflow static data is deliberately used here only to keep this proof self-contained.

An AI enrichment step can be inserted after deterministic eligibility checks. Its output should be schema-validated before any customer-facing or CRM-changing action, with retry and review paths kept separate from deterministic business rules.

## Synthetic contact-review walkthrough

Use a fictional lead with `contactConsent: true` and state `NC` to see `human_review_required`; absent consent, string "true", or a non-service-area state is blocked. All outcomes have delivery disabled. Replay the same lead ID to see duplicate acknowledgement without another mutation or contact review. This is an intake proof only: no opt-out event handling, follow-up scheduler, phone calls, messaging, CRM connector, or actual booking integration is implemented. A duplicate is not a consent update; real revocation requires a separately authenticated, durable event path. Never expose the demonstration webhook to real customer records.

Run `node --test tests/n8n-lead-intake-proof.test.js` to exercise the actual exported JavaScript code nodes with synthetic n8n input/static-data mocks. This does not establish n8n engine execution, HTTP routing, concurrent idempotency, or live integration. The buyer-facing export remains inactive; the isolated runtime verification below is not a public live endpoint or a video.

## Verified runtime evidence — December 16, 2026

[GitHub Actions job 153641597737](https://github.com/tmsteph/3dvr-portal/actions/runs/49859902463/job/153641597737) completed successfully after the missing webhook identifier was corrected. It imported and published the inactive fixture into a disposable n8n 3.6.5 container, started a loopback-only server with networking disabled, and issued real sequential HTTP requests using synthetic records. The logs show:

| Scenario | HTTP | Observed result |
| --- | --- | --- |
| In-area explicit consent | 202 | Human review required; delivery disabled |
| Replay same lead ID | 200 | Duplicate; no new mutation payload |
| Missing lead ID | 400 | Invalid; no mutation payload |
| String consent | 202 | Contact blocked; delivery disabled |
| Out-of-area lead | 202 | Contact blocked; delivery disabled |

The job also passed 3/3 exported code-node tests and 134/134 Money Printer regression tests. Tested image digest: `sha256:6e4fa8f08d4f8f6b338692a5ca0fa352a3ba619eeea6f0be86032a0548aec770`.

### Approval-only buyer walkthrough

Show the existing workflow graph, then the five HTTP outcomes above and the actual CI job log. Explain that accepted responses contain a proposed CRM payload, not a real CRM write. This is a tested synthetic intake component, not a video, phone agent, production installation, concurrency guarantee, booking integration or field-service connector. Do not imply it meets a buyer's requirement for prior Jobber, Housecall Pro or ServiceTitan experience. For a proposed $300 discovery milestone (maximum five hours at $60/hour before fees), agree on one buyer-authorized test connector, anonymized fixtures, acceptance criteria and separate implementation/support pricing; no live sends, paid services or credentials are required to review this proof.
