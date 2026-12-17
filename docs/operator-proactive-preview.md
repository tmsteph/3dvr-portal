# Operator next-action pilot

Run the fictional workboard fixtures from the repository root:

```sh
node --test tests/operator-proactive-next-action.test.js
```

The selector reads existing WorkItem fields: `id`, `updatedAt`, `state`, `risk`, `priority`, `dependencies` and `evidence`. The preview caller supplies already-reviewed `metadata.nextMove` with an enumerated action and a `scopeRef` identifying the exact requested preparation. A supported source may include a deadline plus its evidence reference, and a source reference for the task. The selector never derives authority from text or an event. A separate trusted grant must match the task ID, revision, action and scope reference, and must remain unexpired at the supplied observation time. An effectful action remains outside the pilot even with a matching grant.

This function returns a proposal, reason and task and evidence references, or a no-op. A completed dependency must have verified status and an evidence reference (not a result summary). Ranking uses the earliest corroborated deadline, then workboard priority and task ID. The returned suggestion key is deterministic for each task revision. A future caller must durably record emitted keys and pass them back as `seen`; this module neither stores nor delivers anything. Notification eligibility is advisory and defaults to quiet. An urgent exception needs opt-in and a corroborated deadline strictly before a future check-in.

No scheduler, queue claims, production UI, model calls, accounts, database, outbound effects, notifications or deployment are connected. This fixture does not independently authenticate the future adapter, verify receipt provenance, or provide cross-process deduplication. Those boundaries must be enforced before any runtime caller is wired.
