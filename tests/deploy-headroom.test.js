import assert from 'node:assert/strict';
import test from 'node:test';
import { assessHeadroom, parseDf, parseMemAvailable, collectHeadroom } from '../scripts/ops/deploy-headroom.mjs';

const good = [
  {role:'release',device:1,freeKiB:6000000,usedPct:80,requiredKiB:3000000},
  {role:'source',device:1,freeKiB:5900000,usedPct:81,requiredKiB:500000},
  {role:'tmp',device:2,freeKiB:2000000,usedPct:34,requiredKiB:1000000},
  {role:'npm-cache',device:1,freeKiB:5800000,usedPct:82,requiredKiB:1000000},
];
const change = (index, patch) => good.map((row,i) => i === index ? {...row,...patch} : row);
for (const [name,rows,ram,expected] of [
  ['adequate',good,2097152,'REVIEW'],
  ['missing',good.slice(0,3),2097152,'HOLD'],
  ['duplicate',[...good,good[0]],2097152,'HOLD'],
  ['90 percent',change(0,{usedPct:90}),2097152,'HOLD'],
  ['low RAM',good,2097151,'HOLD'],
  ['missing RAM',good,undefined,'HOLD'],
  ['unmeasured budget',change(0,{requiredKiB:undefined}),2097152,'HOLD'],
  ['zero release budget',change(0,{requiredKiB:0}),2097152,'HOLD'],
  ['combined budget on shared device',change(3,{requiredKiB:3000000}),2097152,'HOLD'],
  ['separate tmp shortage',change(2,{freeKiB:999999}),2097152,'HOLD'],
  ['exact measured budget leaves no reserve',change(2,{freeKiB:1000000}),2097152,'HOLD'],
  ['one KiB below reserve',change(2,{freeKiB:1524287}),2097152,'HOLD'],
  ['exact reserve boundary',change(2,{freeKiB:1524288}),2097152,'REVIEW'],
  ['shared device reserve counted once',change(3,{freeKiB:5024288}),2097152,'REVIEW'],
  ['shared device insufficient reserve',change(3,{freeKiB:5024287}),2097152,'HOLD'],
  ['invalid device',change(1,{device:-1}),2097152,'HOLD'],
  ['overflow',change(0,{requiredKiB:Number.MAX_SAFE_INTEGER}),2097152,'HOLD'],
  ['malformed input',null,2097152,'HOLD'],
  ['latest production disk receipt',change(0,{freeKiB:5084328,usedPct:94}),2236588,'HOLD'],
]) test(name,()=>assert.equal(assessHeadroom(rows,ram).state,expected));

test('shared devices have one conservative free-space total and summed requirements',()=>{
  assert.deepEqual(assessHeadroom(good,2097152).devices[0],
    {device:1,freeKiB:5800000,usedPct:82,requiredKiB:4500000});
});
test('df parser accepts exact GNU format and rejects malformed output',()=>{
  assert.deepEqual(parseDf('Avail Use%\n 5084328 94%\n'),{freeKiB:5084328,usedPct:94});
  assert.throws(()=>parseDf('Avail Use%\n garbage\n'));
  assert.throws(()=>parseDf('Avail Use%\n 1 101%\n'));
});
test('RAM parser accepts one MemAvailable line only',()=>{
  assert.equal(parseMemAvailable('MemTotal: 8000000 kB\nMemAvailable: 2236588 kB\n'),2236588);
  assert.throws(()=>parseMemAvailable('MemFree: 20 kB\n'));
  assert.throws(()=>parseMemAvailable('MemAvailable: 1 kB\nMemAvailable: 2 kB\n'));
});
test('collector rejects missing arguments without host mutation',()=>{
  assert.equal(collectHeadroom([]).state,'HOLD');
});
test('collector rejects relative or unavailable directories',()=>{
  const result = collectHeadroom(['relative','1','relative','0','relative','0','relative','0']);
  assert.equal(result.state,'HOLD');
  assert.equal(result.reasons.filter(r=>r.startsWith('unavailable')).length,4);
});
