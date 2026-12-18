import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../mvp/index.html", import.meta.url), "utf8");
const app = readFileSync(new URL("../mvp/src/app.mjs", import.meta.url), "utf8");

test("preview reports configured output count, not online hardware", () => {
  assert.match(html, /Outputs: 2 configured/);
  assert.ok(app.includes("Outputs: ${currentOutputCount} configured"));
  assert.doesNotMatch(app, /Outputs: .* online/);
});

test("unmeasured output and engine telemetry do not imply hardware health", () => {
  assert.match(html, /Physical status unverified/);
  assert.match(html, /Latency \/ dropped frames • Not measured/);
  assert.match(html, /Node connectivity • Not monitored/);
  assert.doesNotMatch(html, /59\.9 fps|Latency 18ms|nodes online|Engine: healthy|Showfile autosave 10:24:58/);
});
