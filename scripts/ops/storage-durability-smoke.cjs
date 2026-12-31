#!/usr/bin/env node
// Synthetic, local-only durability smoke. Run: node scripts/ops/storage-durability-smoke.cjs [gun|postgres|all]
// Uses existing installed dependencies only; never connects to a configured database/relay.
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');

const fixture = Array.from({ length: 10 }, (_, id) => ({ id, rev: 1 }));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const backend = process.argv[2] || 'all';
if (!['gun', 'postgres', 'all'].includes(backend)) throw new Error('Expected gun, postgres, or all');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(PG|GUN_|THREEDVR_GUN|NODE_OPTIONS)/.test(key)));

function exec(cmd, args, cwd, extra = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...env, ...extra }, encoding: 'utf8', timeout: 20000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(cmd + ': ' + (r.stderr || r.stdout));
  return r.stdout.trim();
}
function available(command) {
  return spawnSync(command, ['--version'], { env, encoding: 'utf8', timeout: 3000 }).status === 0;
}
function gunAdapter(dir) {
  const gun = require.resolve('gun');
  const serverCode = 'var Gun=require(process.env.BENCH_GUN);const server=require("http").createServer();'
     + 'Gun({web:server,file:"relay-db",peers:[],axe:false,multicast:false,localStorage:false});'
     + 'server.listen(0,"127.0.0.1",()=>console.log("PORT="+server.address().port));';
  const clientCode = 'var Gun=require(process.env.BENCH_GUN);'
    + 'var g=Gun({peers:["http://127.0.0.1:"+process.env.BENCH_PORT+"/gun"],axe:false,multicast:false,radisk:false,localStorage:false});'
    + 'const rows=JSON.parse(process.env.BENCH_ROWS),root=g.get("synthetic-benchmark-v1");';
  let server, port;
  async function start() {
    server = spawn(process.execPath, ['-e',serverCode], { cwd:dir, env:{ ...env,BENCH_GUN:gun }, stdio:['ignore','pipe','pipe'] });
    port = await new Promise((resolve,reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('relay startup timeout')), 5000);
      server.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/PORT=(\d+)/);
        if(match){ clearTimeout(timer); resolve(match[1]); }
      });
      server.once('error', err => { clearTimeout(timer); reject(err); });
      server.once('exit', code => { clearTimeout(timer); reject(new Error('relay exited '+code)); });
      server.stderr.resume();
    });
  }
  async function close() {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server,'exit'); server.kill(); await exited;
    }
  }
  function client(extra) {
    const out = exec(process.execPath,['-e',clientCode+extra],dir,{ BENCH_GUN:gun,BENCH_PORT:port,BENCH_ROWS:JSON.stringify(fixture)});
    const result = out.match(/RESULT=(\d+)$/m);
    if(!result) throw new Error('No client verdict');
    return Number(result[1]);
  }
  return { start, close,
    write: () => client('const acks=new Set();setTimeout(()=>rows.forEach(r=>root.get("row"+r.id).put(r,a=>{if(a&&!a.err)acks.add(r.id)})),600);setTimeout(()=>{console.log("RESULT="+acks.size);process.exit(0)},4000);'),
    read: () => client('const exact=new Set();setTimeout(()=>rows.forEach(r=>root.get("row"+r.id).on(d=>{if(d?.id===r.id&&d.rev===r.rev)exact.add(r.id)})),500);setTimeout(()=>{console.log("RESULT="+exact.size);process.exit(0)},3500);'),
  };
}
function postgresAdapter(dir) {
  const data = path.join(dir,'data');
  const socket = path.join(dir,'sock');
  fs.mkdirSync(socket,{mode:0o700});
  const port = '54321'; // Unix socket inside a unique private temporary directory, no TCP listen
  const sql = statement => exec('psql',['-X','-v','ON_ERROR_STOP=1','-h',socket,'-p',port,'-d','postgres','-Atc',statement],dir);
  exec('initdb',['-D',data,'--auth=trust','--no-locale'],dir);
  const start = () => exec('pg_ctl',['-D',data,'-l',path.join(dir,'server.log'),'-w','-o',"-h '' -k "+socket+" -p "+port,'start'],dir);
  const close = () => {
    if (spawnSync('pg_ctl',['-D',data,'status'],{cwd:dir,env}).status === 0)
      exec('pg_ctl',['-D',data,'-w','-m','fast','stop'],dir);
  };
  return { start, close,
    write: () => Number(sql('CREATE TABLE fixture (id integer primary key, rev integer NOT NULL); INSERT INTO fixture VALUES '+fixture.map(r=>'('+r.id+','+r.rev+')').join(',')+'; SELECT count(*) FROM fixture;').split('\n').at(-1)),
    read: () => Number(sql('SELECT count(*) FROM fixture WHERE id BETWEEN 0 AND 9 AND rev=1;'))
  };
}
async function run(name, factory) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'storage-smoke-'));
  let adapter;
  try {
    adapter = factory(dir);
    await adapter.start();
    const acknowledged = await adapter.write();
    await sleep(3000); // short smoke only; not the >=60s production durability canary
    const afterWriterExit = await adapter.read();
    await adapter.close();
    await adapter.start();
    const afterRestart = await adapter.read();
    const result = {backend:name,expected:fixture.length,acknowledged,afterWriterExit,afterRestart};
    console.log(JSON.stringify(result));
    assert.equal(acknowledged,fixture.length);
    assert.equal(afterWriterExit,fixture.length);
    assert.equal(afterRestart,fixture.length);
  } finally {
    await adapter?.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
(async () => {
  if(backend==='all'||backend==='gun'){
    let installed = true;
    try{require.resolve('gun')}catch{installed=false}
    if(installed) await run('gun',gunAdapter);
    else {console.log(JSON.stringify({backend:'gun',status:'not measured',reason:'gun package missing'})); if(backend==='gun')process.exitCode=2;}
  }
  if(backend==='all'||backend==='postgres'){
    if(['initdb','pg_ctl','psql'].every(available)) await run('postgres',postgresAdapter);
    else {console.log(JSON.stringify({backend:'postgres',status:'not measured',reason:'initdb, pg_ctl or psql missing from PATH'}));if(backend==='postgres')process.exitCode=2;}
  }
})().catch(error=>{console.error(error.message);process.exitCode=1;});
