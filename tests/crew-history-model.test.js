import test from 'node:test';
import assert from 'node:assert/strict';
import {validDate,candidate,makeRecord,addRecord,exportPrivate} from '../crew-availability/history-model.js';
const record = overrides => makeRecord({date:'2026-12-10',role:'A1',event:'Fictional conference',status:'unknown',source:'manual',...overrides});
test('calendar date validation',()=>{assert.equal(validDate('2026-02-29'),false);assert.equal(validDate('2028-02-29'),true);assert.throws(()=>record({date:'2026-12-10extra'}));});
test('unambiguous source field suggestions',()=>{assert.equal(candidate('Date: 2026-12-10\nRole: A1').date,'2026-12-10');assert.equal(candidate('2026-12-09 and 2026-12-10').date,'');assert.equal(candidate('Role:\nEvent: conference').role,'');assert.equal(candidate('Role: A1\nRole: A2').role,'');});
test('import never trusts status from raw excerpt',()=>assert.equal(candidate('Status: confirmed').status,'unknown'));
test('record requires valid status, source and hours',()=>{assert.throws(()=>record({status:'free'}));assert.throws(()=>record({source:'invalid'}));assert.throws(()=>record({hours:'25'}));assert.equal(record({hours:'8'}).hours,8);});
test('duplicate handling, explicit export and private defaults',()=>{const r=record();assert.equal(r.visibility,'private');assert.equal(r.verification,'owner-reviewed, not independently verified');assert.throws(()=>addRecord([r],record({role:'a1'})));assert.deepEqual(JSON.parse(exportPrivate([r])).records,[r]);});
