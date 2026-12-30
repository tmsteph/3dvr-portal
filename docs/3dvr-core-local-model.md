# 3DVR Core — local inference pilot

This is a small provider-independence slice of the existing Helm/3DVR Core engine, not a separate agent runtime. Related: #3710, #3253 and #4006.

## What changes

- Default DeepInfra provider and its existing broker integration remain unchanged.
- An operator can opt into an OpenAI-compatible model service on the same machine.
- Local mode makes no broker secret request, sends no authentication header, refuses HTTP redirects, and never falls back to a paid/cloud model.
- Local and remote conversation histories use separate namespaces even for the same session.
- The existing usage journal records the provider. A model inventory check is not a completed inference.
- This is chat-only inference. It does not add tool permissions, change action approval boundaries, or deploy a new service.

## Try it on a disposable single-user host

Start a compatible model server bound to loopback, with a model already installed, and verify its inventory. Configure the **test** Core process (not the production Helm gateway):

```sh
export THREEDVR_CORE_PROVIDER=local
export THREEDVR_CORE_API_URL=http://127.0.0.1:11434/v1/chat/completions
export THREEDVR_CORE_MODEL='<exact ID returned by /v1/models>'
```

The endpoint must use an explicit loopback address and port. Never expose the unauthenticated model service publicly. Ensure it actually runs inference locally and does not itself forward prompts upstream. Keep model files and runtime isolated from customer secrets. No model downloads or compute allocation are triggered by this patch.

Run `node --test tests/agent-core.test.js`. On the disposable instance, verify Core status lists the expected model, then send a fictional chat turn through Helm. Check usage, restart and verify history, stop the model service and confirm an explicit failure with no paid fallback. A local model's license and hardware requirements must be checked before distributing it. Do not switch production until these checks pass and the host has capacity.

Rollback: remove the local-mode variables from the disposable process, or restore the previous server-owned provider configuration. Remote session history is preserved rather than accepting the local conversation into it.

## Next slices

1. Independently test the real local model and end-to-end Helm route.
2. Benchmark representative work with synthetic data; measure successful task cost and latency, not just output speed.
3. Reuse OpenClaw and the existing workboard for typed capability-scoped tools, durable task receipts, bounded resource usage, and a clear owner-controlled stop/export path.
