import assert from "node:assert/strict";
import test from "node:test";
import { escapeHtml } from "../mvp/src/htmlEscape.mjs";
import { parseShowfileObject } from "../mvp/src/showfileLoader.mjs";

// The exact payload from the Codex P1 finding on PR #3988.
const PAYLOAD = `<img src=x onerror=alert(document.domain)>`;

test("escapeHtml renders the Codex XSS payload as inert text", () => {
  assert.equal(
    escapeHtml(PAYLOAD),
    "&lt;img src=x onerror=alert(document.domain)&gt;"
  );
  assert.doesNotMatch(escapeHtml(PAYLOAD), /<img/);
});

test("escapeHtml escapes &, quotes, and angle brackets", () => {
  assert.equal(
    escapeHtml(`a & b < c > d "e" 'f'`),
    "a &amp; b &lt; c &gt; d &quot;e&quot; &#39;f&#39;"
  );
});

test("escapeHtml coerces nullish and non-string values", () => {
  assert.equal(escapeHtml(null), "");
  assert.equal(escapeHtml(undefined), "");
  assert.equal(escapeHtml(42), "42");
});

test("imported cue fields stay inert once escaped", () => {
  const showfile = parseShowfileObject({
    metadata: { showId: "hostile", title: "Hostile" },
    outputs: [{ id: "out-program", role: "program", name: "Program" }],
    cues: [
      {
        id: `Q-001"><svg onload=alert(1)>`,
        type: "PPT",
        name: PAYLOAD,
        meta: `<script>alert(2)</script>`,
        outputs: ["out-program"],
        transitions: [`<img src=x onerror=alert(3)>`],
        safety: [`"><iframe src=javascript:alert(4)>`]
      }
    ]
  });
  const cue = showfile.cues[0];
  const rendered = [
    escapeHtml(cue.id),
    escapeHtml(cue.type),
    escapeHtml(cue.name),
    escapeHtml(cue.meta),
    ...cue.outputs.map(escapeHtml),
    ...cue.transitions.map(escapeHtml),
    ...cue.safety.map(escapeHtml)
  ].join("\n");
  assert.doesNotMatch(rendered, /<(img|script|svg|iframe)/);
  assert.match(
    rendered,
    /&lt;img src=x onerror=alert\(document\.domain\)&gt;/
  );
});
