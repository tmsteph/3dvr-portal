import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {jobs, analyze} from "../education-suite/ai-lab/app.js";

test("Education Suite links a course with 16 modules and local resources", async () => {
  const suite = await readFile(new URL("../education-suite/index.html", import.meta.url), "utf8");
  const course = await readFile(new URL("../education-suite/ai-lab/index.html", import.meta.url), "utf8");
  assert.match(suite, /href="\/education-suite\/ai-lab\/"/);
  assert.match(course, /href="\.\/lesson01\.py" download/);
  assert.match(course, /src="\.\/app\.js"/);
  const roadmap = course.match(/<ol class="roadmap">([\s\S]*?)<\/ol>/)[1];
  assert.equal([...roadmap.matchAll(/<li>/g)].length, 16);
});
test("synthetic baseline and payment toggle",()=>{
  assert.deepEqual(analyze(jobs), {hours:24,billed:1190,paid:860,pending:330,rate:49.58});
  assert.deepEqual(analyze(jobs.map(row=>row.id==="B"?{...row,status:"paid"}:row)), {hours:24,billed:1190,paid:1110,pending:80,rate:49.58});
});
test("invalid and empty records are rejected",()=>{
  assert.throws(()=>analyze([]), /No jobs/);
  assert.throws(()=>analyze([{hours:0,revenue:100,status:"paid"}]), /Invalid/);
});
