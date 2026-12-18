import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

describe("front door (issue #4026)", () => {
  it("leads the homepage guest row with the free website and surfaces both businesses", async () => {
    const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
    const row = html.match(/<nav class="guest-start"[\s\S]*?<\/nav>/)?.[0] || "";
    assert.ok(row.includes("href=\"/free-page/\""), "guest row links the free website offer");
    assert.ok(
      row.indexOf("href=\"/free-page/\"") < row.indexOf("href=\"/crew-availability/\""),
      "free website stays the first guest door"
    );
    assert.ok(row.includes("href=\"/crew-availability/\""), "guest row surfaces Crew Availability");
    assert.ok(row.includes("href=\"/shop-sites/\""), "guest row surfaces Shop Sites");
    assert.match(row, /Free early access/);
  });

  it("makes the start-free page lead with the free website and keeps Daily Direction reachable", async () => {
    const html = await readFile(new URL("../free-trial.html", import.meta.url), "utf8");
    assert.ok(html.includes("href=\"/free-page/\""), "start-free page links the free website offer");
    assert.ok(
      html.indexOf("href=\"/free-page/\"") < html.indexOf("href=\"/life/index.html\""),
      "free website comes before the life organiser on the start-free page"
    );
    assert.match(html, /Start Daily Direction/);
  });
});
