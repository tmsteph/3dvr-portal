import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "fs";
import * as path from "path";
import { createServer, RequestListener } from "node:http";
import { AddressInfo } from "node:net";
import { boundedLocalChat, localPort } from "./bounded-local";

import { OperatorCore } from "../core";
import { Device, OwnerPolicy } from "../types";
import { nowIso } from "../crypto";
import { ModelRouter } from "./router";
import { FakeProvider, OllamaProvider, OpenAiCompatibleProvider, OpenAiResponsesProvider, FetchLike } from "./providers";
import { routerFromEnv } from "./config";
import { PlanContext } from "./types";

const POLICY: OwnerPolicy = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../../../policy/fixtures/default-policy.json"), "utf8")
);

function makeDevice(id: string, kind: Device["kind"]): Device {
  const caps =
    kind === "host_agent"
      ? [
          { name: "host.file.write", version: "1.0.0", risk: "R1" as const, args_schema: {}, preconditions: [], description: "Write file within workspace roots" },
          { name: "host.file.read", version: "1.0.0", risk: "R0" as const, args_schema: {}, preconditions: [], description: "Read file within workspace roots" },
        ]
      : [
          { name: "message.send", version: "1.0.0", risk: "R2" as const, args_schema: {}, preconditions: ["screen_unlocked"], description: "Send a message (external)" },
        ];
  return {
    device_id: id, kind, display_name: id, public_key: "dev-key",
    enrolled_at: nowIso(), capabilities: caps, trust: { status: "healthy", last_seen_at: nowIso() },
  };
}

const DEVICES = [makeDevice("dev_laptop01", "host_agent"), makeDevice("dev_pixel01", "android_companion")];
const CONTEXT: PlanContext = {
  description: "Save notes to the laptop and text the contact",
  devices: DEVICES,
};

const VALID_PLAN = JSON.stringify([
  { device_id: "dev_laptop01", capability: "host.file.write", args: { path: "~/notes.md", text: "hi" } },
  { device_id: "dev_pixel01", capability: "message.send", args: { to: "Esai", text: "saved" } },
]);

test("valid model plan validates and still crosses core policy", async () => {
  const router = new ModelRouter([new FakeProvider("fake:test", VALID_PLAN)]);
  const { proposals, provider_id } = await router.propose(CONTEXT);
  assert.equal(provider_id, "fake:test");
  assert.equal(proposals.length, 2);

  // The model proposes; policy decides. R1 auto-allows, R2 waits for approval.
  const core = new OperatorCore(POLICY);
  for (const d of DEVICES) core.devices.enroll(d);
  const job = core.createJob(CONTEXT.description, DEVICES.map((d) => d.device_id));
  core.proposeActions(job.job_id, proposals);
  const { approved, needsApproval, denied } = core.authorize(job.job_id);
  assert.equal(denied.length, 0);
  assert.equal(approved.length, 1);
  assert.equal(needsApproval.length, 1);
  assert.equal(needsApproval[0].capability, "message.send");
});

test("hallucinated capability fails closed", async () => {
  const bad = JSON.stringify([
    { device_id: "dev_laptop01", capability: "host.system.shutdown", args: {} },
  ]);
  const router = new ModelRouter([new FakeProvider("fake:bad", bad)]);
  await assert.rejects(() => router.propose(CONTEXT), /not granted/);
});

test("unknown device fails closed", async () => {
  const bad = JSON.stringify([
    { device_id: "dev_stranger", capability: "host.file.read", args: { path: "/etc/passwd" } },
  ]);
  const router = new ModelRouter([new FakeProvider("fake:bad", bad)]);
  await assert.rejects(() => router.propose(CONTEXT), /unknown device_id/);
});

test("non-JSON and empty plans fail closed", async () => {
  const garbage = new ModelRouter([new FakeProvider("fake:garbage", "Sure! Doing it now.")]);
  await assert.rejects(() => garbage.propose(CONTEXT), /not valid JSON/);
  const empty = new ModelRouter([new FakeProvider("fake:empty", "[]")]);
  await assert.rejects(() => empty.propose(CONTEXT), /no actions/);
});

test("non-object args fail closed", async () => {
  const bad = JSON.stringify([
    { device_id: "dev_laptop01", capability: "host.file.read", args: ["/etc/passwd"] },
  ]);
  const router = new ModelRouter([new FakeProvider("fake:bad", bad)]);
  await assert.rejects(() => router.propose(CONTEXT), /args must be an object/);
});

test("fallback provider rescues a failed primary", async () => {
  const router = new ModelRouter([
    new FakeProvider("fake:primary", "not json at all"),
    new FakeProvider("fake:fallback", VALID_PLAN),
  ]);
  const result = await router.propose(CONTEXT);
  assert.equal(result.provider_id, "fake:fallback");
  assert.equal(result.proposals.length, 2);
});

test("openai-compatible provider parses fenced JSON and sends the key as a header", async () => {
  let seenUrl = "";
  let seenAuth: string | undefined;
  let seenModel = "";
  const fetchFn: FetchLike = async (url, init) => {
    seenUrl = url;
    seenAuth = init.headers["authorization"];
    seenModel = JSON.parse(init.body).model;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: "```json\n" + VALID_PLAN + "\n```" } }],
      }),
    };
  };
  const provider = new OpenAiCompatibleProvider({
    baseUrl: "https://models.example/v1",
    model: "test-model",
    apiKey: "sk-test-not-real",
    fetchFn,
  });
  const router = new ModelRouter([provider]);
  const result = await router.propose(CONTEXT);
  assert.equal(result.proposals.length, 2);
  assert.equal(seenUrl, "https://models.example/v1/chat/completions");
  assert.equal(seenAuth, "Bearer sk-test-not-real");
  assert.equal(seenModel, "test-model");
});

test("ollama provider parses message content", async () => {
  const fetchFn: FetchLike = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ message: { content: VALID_PLAN } }),
  });
  const provider = new OllamaProvider({ model: "llama-test", fetchFn });
  const router = new ModelRouter([provider]);
  const result = await router.propose(CONTEXT);
  assert.equal(result.provider_id, "ollama:llama-test");
  assert.equal(result.proposals.length, 2);
});

test("provider HTTP failure is a clean error, not a plan", async () => {
  const fetchFn: FetchLike = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const provider = new OpenAiCompatibleProvider({ baseUrl: "https://x/v1", model: "m", fetchFn });
  const router = new ModelRouter([provider]);
  await assert.rejects(() => router.propose(CONTEXT), /status 500/);
});

test("responses provider posts the responses shape and extracts output_text", async () => {
  let seenUrl = "";
  let seenAuth: string | undefined;
  let seenBody: Record<string, unknown> = {};
  const fetchFn: FetchLike = async (url, init) => {
    seenUrl = url;
    seenAuth = init.headers["authorization"];
    seenBody = JSON.parse(init.body);
    return {
      ok: true,
      status: 200,
      json: async () => ({
        output: [
          { type: "reasoning", content: [] },
          { type: "message", content: [{ type: "output_text", text: VALID_PLAN }] },
        ],
      }),
    };
  };
  const provider = new OpenAiResponsesProvider({
    baseUrl: "https://models.example/v1",
    model: "gpt-test",
    apiKey: "sk-test-not-real",
    fetchFn,
  });
  const router = new ModelRouter([provider]);
  const result = await router.propose(CONTEXT);
  assert.equal(result.provider_id, "responses:gpt-test");
  assert.equal(result.proposals.length, 2);
  assert.equal(seenUrl, "https://models.example/v1/responses");
  assert.equal(seenAuth, "Bearer sk-test-not-real");
  assert.equal(seenBody.model, "gpt-test");
  assert.equal(seenBody.store, false);
  const input = seenBody.input as Array<{ role: string; content: string }>;
  assert.equal(input.length, 1);
  assert.equal(input[0].role, "user");
  assert.match(input[0].content, /Save notes to the laptop/);
});

test("responses provider fails cleanly on HTTP errors and missing output_text", async () => {
  const httpFail: FetchLike = async () => ({ ok: false, status: 401, json: async () => ({}) });
  const p1 = new OpenAiResponsesProvider({ baseUrl: "https://x/v1", model: "m", fetchFn: httpFail });
  await assert.rejects(() => new ModelRouter([p1]).propose(CONTEXT), /status 401/);

  const noText: FetchLike = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }] }),
  });
  const p2 = new OpenAiResponsesProvider({ baseUrl: "https://x/v1", model: "m", fetchFn: noText });
  await assert.rejects(() => new ModelRouter([p2]).propose(CONTEXT), /no text content/);
});

test("env config builds an api-first router and requires a model name", () => {
  const router = routerFromEnv({
    OPERATOR_MODEL_PROVIDER: "api",
    OPERATOR_MODEL_NAME: "some-model",
    OPERATOR_MODEL_FALLBACK: "ollama",
    OPERATOR_MODEL_FALLBACK_NAME: "local-model",
  });
  assert.deepEqual(router.providerIds(), ["api:some-model", "ollama:local-model"]);
  assert.throws(() => routerFromEnv({ OPERATOR_MODEL_PROVIDER: "api" }), /NAME is required/);
});

test("env config builds a responses primary with an api fallback that has its own key", () => {
  const router = routerFromEnv({
    OPERATOR_MODEL_PROVIDER: "responses",
    OPERATOR_MODEL_NAME: "gpt-test",
    OPERATOR_MODEL_FALLBACK: "api",
    OPERATOR_MODEL_FALLBACK_NAME: "openclaw/main",
    OPERATOR_MODEL_FALLBACK_BASE_URL: "http://127.0.0.1:18789/v1",
    OPERATOR_MODEL_FALLBACK_API_KEY: "fallback-key-not-real",
  });
  assert.deepEqual(router.providerIds(), ["responses:gpt-test", "api:openclaw/main"]);
  assert.throws(() => routerFromEnv({ OPERATOR_MODEL_PROVIDER: "responses" }), /NAME is required/);
});


const LOCAL_ENV = {
  OPERATOR_MODEL_LOCAL_ONLY: "1",
  OPERATOR_MODEL_PROVIDER: "ollama",
  OPERATOR_MODEL_NAME: "synthetic",
};
const LOCAL_RESPONSE = {
  model: "synthetic", done: true, done_reason: "stop", eval_count: 20,
  message: { content: VALID_PLAN },
};

async function loopback(handler: RequestListener, run: (base: string) => Promise<void>) {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run("http://127.0.0.1:" + (server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("local-only router sends bounded request and returns policy-checked proposals", async () => {
  await loopback(async (req, res) => {
    assert.equal(req.url, "/api/chat");
    assert.equal(req.headers.authorization, undefined);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(body.options.num_predict, 256);
    assert.equal(body.options.num_ctx, 2048);
    assert.equal(body.keep_alive, 0);
    res.end(JSON.stringify(LOCAL_RESPONSE));
  }, async (base) => {
    const router = routerFromEnv({ ...LOCAL_ENV, OPERATOR_MODEL_BASE_URL: base });
    const { proposals, provider_id } = await router.propose(CONTEXT);
    assert.equal(provider_id, "ollama:synthetic");
    const core = new OperatorCore(POLICY);
    for (const d of DEVICES) core.devices.enroll(d);
    const job = core.createJob(CONTEXT.description, DEVICES.map((d) => d.device_id));
    core.proposeActions(job.job_id, proposals);
    const result = core.authorize(job.job_id);
    assert.equal(result.approved.length, 1);
    assert.equal(result.needsApproval[0].capability, "message.send");
  });
});

test("local-only config rejects nonlocal provider, fallback, invalid flag and URL", () => {
  for (const kind of ["api", "responses", "fake"]) {
    assert.throws(() => routerFromEnv({ ...LOCAL_ENV, OPERATOR_MODEL_PROVIDER: kind }), /local-only/);
  }
  assert.throws(() => routerFromEnv({ ...LOCAL_ENV, OPERATOR_MODEL_FALLBACK: "api" }), /local-only/);
  assert.throws(() => routerFromEnv({ ...LOCAL_ENV, OPERATOR_MODEL_LOCAL_ONLY: "true" }), /local-only/);
  for (const url of ["https://example.invalid", "http://u:p@127.0.0.1:11434", "http://127.0.0.1:11434/a", "http://127.0.0.1:80", "http://127.0.0.1:011434"]) {
    assert.throws(() => localPort(url), /local-only/);
  }
});

test("local-only router rejects hallucinated capabilities without fallback", async () => {
  const invalid = { ...LOCAL_RESPONSE, message: { content: JSON.stringify([{ device_id: "dev_laptop01", capability: "host.system.shutdown", args: {} }]) } };
  await loopback((_req, res) => res.end(JSON.stringify(invalid)), async (base) => {
    await assert.rejects(routerFromEnv({ ...LOCAL_ENV, OPERATOR_MODEL_BASE_URL: base }).propose(CONTEXT), /not granted/);
  });
});

test("local-only transport rejects redirects, oversized, malformed and mismatched responses", async () => {
  let hits = 0;
  await loopback((_req, res) => {
    hits++;
    res.writeHead(302, { location: "/redirect" }).end();
  }, async (base) => assert.rejects(boundedLocalChat(base, "synthetic", "p"), /HTTP failure/));
  assert.equal(hits, 1);
  await loopback((_req, res) => res.end("x".repeat(70000)), async (base) => {
    await assert.rejects(boundedLocalChat(base, "synthetic", "p"), /too large/);
  });
  for (const body of ["x", JSON.stringify({ ...LOCAL_RESPONSE, model: "other" }), JSON.stringify({ ...LOCAL_RESPONSE, done_reason: "length" }), JSON.stringify({ ...LOCAL_RESPONSE, eval_count: 257 })]) {
    await loopback((_req, res) => res.end(body), async (base) => {
      await assert.rejects(boundedLocalChat(base, "synthetic", "p"), /invalid or truncated/);
    });
  }
});

test("local-only transport bounds time and request size", async () => {
  await loopback(() => {}, async (base) => {
    await assert.rejects(boundedLocalChat(base, "synthetic", "p", 100), /timeout/);
  });
  let hits = 0;
  await loopback((_req, res) => { hits++; res.end(); }, async (base) => {
    await assert.rejects(boundedLocalChat(base, "synthetic", "x".repeat(70000)), /request too large/);
    assert.throws(() => boundedLocalChat(base, "synthetic:cloud", "p"), /local model name/);
  });
  assert.equal(hits, 0);
});
