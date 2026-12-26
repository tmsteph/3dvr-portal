// Read-only Linux deployment preflight candidate. No production mutations.
// REVIEW is a resource observation, not deployment approval.
// Budget inputs must be measured on a representative isolated build.
// Caller must pass the actual, explicitly pinned npm cache and TMPDIR.
import { statSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

export function assessHeadroom(rows, ramKiB) {
  const roles = ["release", "source", "tmp", "npm-cache"];
  const seen = new Set(), devices = new Map(), reasons = [];
  if (!Array.isArray(rows)) return {state:"HOLD", reasons:["invalid mount evidence"], devices:[]};
  for (const row of rows) {
    if (!row || !roles.includes(row.role) || seen.has(row.role) ||
      !Number.isSafeInteger(row.device) || row.device < 0 ||
      !Number.isSafeInteger(row.freeKiB) || row.freeKiB < 0 ||
      !Number.isInteger(row.usedPct) || row.usedPct < 0 || row.usedPct > 100 ||
      !Number.isSafeInteger(row.requiredKiB) || row.requiredKiB < 0 ||
      (row.role === "release" && row.requiredKiB === 0)) {
      return {state:"HOLD", reasons:["invalid mount evidence or unmeasured budget"], devices:[]};
    }
    seen.add(row.role);
    const old = devices.get(row.device);
    const requiredKiB = (old?.requiredKiB ?? 0) + row.requiredKiB;
    if (!Number.isSafeInteger(requiredKiB)) return {state:"HOLD", reasons:["invalid combined budget"], devices:[]};
    devices.set(row.device, {device:row.device, freeKiB:Math.min(old?.freeKiB ?? row.freeKiB,row.freeKiB), usedPct:Math.max(old?.usedPct ?? row.usedPct,row.usedPct), requiredKiB});
  }
  for (const role of roles) if (!seen.has(role)) reasons.push("missing " + role);
  for (const d of devices.values()) {
    if (d.usedPct >= 90) reasons.push("device " + d.device + " at " + d.usedPct + "%");
    if (d.freeKiB < d.requiredKiB) reasons.push("device " + d.device + " below measured budget");
    // Provisional emergency reserve: measured build budget must not consume the last 512 MiB.
    else if (d.freeKiB - d.requiredKiB < 524288) reasons.push("device " + d.device + " below 512 MiB post-build reserve");
  }
  if (!Number.isSafeInteger(ramKiB) || ramKiB < 2097152) reasons.push("RAM evidence missing, invalid or below 2 GiB");
  return {state:reasons.length ? "HOLD" : "REVIEW", reasons, devices:[...devices.values()]};
}

export function parseDf(raw) {
  const lines = raw.trim().split(/\r?\n/);
  const match = lines.length === 2 && /^\s*(\d+)\s+(\d+)%\s*$/.exec(lines[1]);
  if (!match) throw new Error("invalid df output");
  const freeKiB = Number(match[1]), usedPct = Number(match[2]);
  if (!Number.isSafeInteger(freeKiB) || !Number.isInteger(usedPct) || usedPct > 100) throw new Error("invalid df values");
  return {freeKiB, usedPct};
}

export function parseMemAvailable(raw) {
  const matches = [...raw.matchAll(/^MemAvailable:\s+(\d+)\s+kB\s*$/gm)];
  if (matches.length !== 1 || !Number.isSafeInteger(Number(matches[0][1]))) throw new Error("invalid RAM evidence");
  return Number(matches[0][1]);
}

export function collectHeadroom(args) {
  const roles = ["release", "source", "tmp", "npm-cache"];
  const rows = [], failures = [];
  if (args.length !== 8) return {state:"HOLD", reasons:["expected four path/budget pairs"], devices:[]};
  for (let i=0; i<roles.length; i++) {
    const [path, budget] = args.slice(i*2,i*2+2);
    try {
      if (!isAbsolute(path) || !/^\d+$/.test(budget)) throw new Error("invalid input");
      const before = statSync(path);
      if (!before.isDirectory()) throw new Error("not directory");
      const df = parseDf(execFileSync("df", ["-k","--output=avail,pcent","--",path], {
        encoding:"utf8", env:{...process.env,LC_ALL:"C"}, timeout:3000, maxBuffer:8192, stdio:["ignore","pipe","pipe"]
      }));
      const after = statSync(path);
      if (before.dev !== after.dev || before.ino !== after.ino) throw new Error("mount changed");
      rows.push({role:roles[i],device:before.dev,...df,requiredKiB:Number(budget)});
    } catch { failures.push("unavailable or invalid " + roles[i] + " evidence"); }
  }
  let ramKiB;
  try { ramKiB = parseMemAvailable(readFileSync("/proc/meminfo","utf8")); }
  catch { failures.push("RAM collection failed"); }
  const result = assessHeadroom(rows,ramKiB);
  return {...result, state:failures.length ? "HOLD" : result.state, reasons:[...failures,...result.reasons]};
}

if (process.argv[1] === "-" || (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)) {
  const result = collectHeadroom(process.argv.slice(2));
  console.log(JSON.stringify(result));
  process.exitCode = result.state === "REVIEW" ? 0 : 3;
}
