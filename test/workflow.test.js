import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { openDatabase } from '../db.js';

async function localPort() {
  const listener = createServer();
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const {port} = listener.address();
  await new Promise(resolve=>listener.close(resolve));
  return port;
}

test('Abuja pilot workflow, isolation, review, settlement and persistence',async t => {
  const cwd=await mkdtemp(join(tmpdir(),'scout-test-'));
  const port=await localPort();
  const origin=`http://127.0.0.1:${port}`;
  const program=fileURLToPath(new URL('../server.js',import.meta.url));
  let server;
  async function stop() {
    if (!server || server.exitCode!==null || server.signalCode!==null) return;
    const done=once(server,'exit');
    server.kill();
    await done;
  }
  t.after(async()=>{await stop();await rm(cwd,{recursive:true,force:true});});
  async function start() {
    const env={...process.env,SCOUT_MODE:'demo',SCOUT_ORIGIN:origin,PORT:String(port)};
    delete env.SCOUT_DB;
    server=spawn(process.execPath,[program],{cwd,env,stdio:['ignore','pipe','pipe']});
    const diagnostics=[];
    server.stderr.on('data',data=>diagnostics.push(data.toString()));
    for (let i=0;i<80;i++) {
      if (server.exitCode!==null) throw new Error(diagnostics.join('\n'));
      try { if ((await fetch(origin+'/healthz')).ok) return; } catch {}
      await delay(50);
    }
    assert.fail('Scout did not start');
  }
  await start();
  async function post(path, data, cookie='', site=origin) {
    return fetch(origin+path,{method:'POST',headers:{Origin:site,Cookie:cookie},
      body:data instanceof FormData?data:new URLSearchParams(data),redirect:'manual'});
  }
  function get(path,cookie='') { return fetch(origin+path,{headers:{Cookie:cookie}}); }
  async function login(account) {
    const response=await post('/demo',{account});
    assert.equal(response.status,303);
    assert.match(response.headers.get('set-cookie'),/HttpOnly/);
    return response.headers.get('set-cookie').split(';')[0];
  }
  async function moved(path, data, cookie) {
    const response=await post(path,data,cookie);
    assert.equal(response.status,303,(await response.text()).slice(0,1800));
    return response.headers.get('location');
  }
  const [buyer,a,b,reviewer,admin]=await Promise.all(['buyer','contributor','alternate','reviewer','admin'].map(login));
  const page=await get('/');
  assert.match(await page.text(),/Demo workspace/);
  assert.equal((await post('/pilot',{organization:'Pilot Co',email:'test@example.com',scope:'Test'},'', 'https://other.example')).status,403);
  await moved('/pilot',{organization:'Pilot Co',email:'test@example.com',scope:'Price check'});
  await moved('/safety/report',{report:'Test safety report'},a);
  assert.match(await (await get('/work',admin)).text(),/Test safety report/);
  assert.doesNotMatch(await (await get('/work',buyer)).text(),/Test safety report/);

  for (const user of [a,b]) await moved('/onboarding',{area:'Wuse',safety:'yes'},user);
  const invalid = {template:'price',asset:'NGN',route:'Bank transfer',deadline:new Date(Date.now()+86_400_000).toISOString().slice(0,16)};
  for (const fields of [invalid,{...invalid,asset:'PI'},{...invalid,route:'Direct Pi transfer'}]) {
    const denied = await post('/assignments',fields,buyer);
    assert.equal(denied.status,400);
    assert.match(await denied.text(),/must be paid in Pi/);
  }
  async function publish(title,international=false) {
    const draft=await moved('/assignments',{title,area:international?'Accra, Ghana':'Wuse',template:'price',brief:'Photograph only the displayed shelf label.',
      reward:'2500',asset:'PI',route:'Direct Pi transfer',quantity:'1',minutes:'20',review_hours:'24',
      ...(international ? {deadline_utc:new Date(Date.now()+86_400_000).toISOString().slice(0,16),price_currency:'GHS'} :
        {deadline:new Date(Date.now()+86_400_000).toISOString().slice(0,16)})},buyer);
    assert.doesNotMatch(await (await get('/work',a)).text(),new RegExp(title));
    assert.equal((await get(draft,a)).status,404);
    assert.equal((await post(draft+'/publish',{note:'Bypass'},buyer)).status,403);
    assert.equal((await post(draft+'/publish',{note:'Premature'},admin)).status,409);
    await moved(draft+'/request',{commitment:'Pilot agreement A'},buyer);
    await moved(draft+'/publish',{note:'Checked buyer commitment and task safety'},admin);
    return draft;
  }
  const draft=await publish('Pilot shelf price');
  assert.match(await (await get('/work?area=wuse&asset=PI',a)).text(),/Pilot shelf price/);
  const claims=await Promise.all([post(draft+'/claim',{},a),post(draft+'/claim',{},b)]);
  assert.deepEqual(claims.map(r=>r.status).sort(),[303,409]);
  const winner=claims[0].status===303?a:b;
  const loser=winner===a?b:a;
  const claim=claims.find(r=>r.status===303).headers.get('location');
  assert.equal((await get(claim,loser)).status,404);
  const png=execFileSync('magick',['-size','64x64','xc:tan','png:-']);
  function evidence(data=png) {
    const form=new FormData();
    form.set('answer','1800');
    form.set('notes','On the lower shelf');
    form.set('privacy','yes');
    form.set('photo',new Blob([data],{type:'image/png'}),'../../photo.png');
    return form;
  }
  assert.equal((await post(claim+'/submit',evidence(Buffer.from('fake')),winner)).status,400);
  const record=await moved(claim+'/submit',evidence(),winner);
  const id=record.split('/').pop();
  assert.equal((await post(claim+'/submit',evidence(),winner)).status,409);
  assert.equal((await get('/evidence/'+id+'/1',loser)).status,403);
  assert.equal((await get('/evidence/'+id+'/1',buyer)).status,403);
  const photo=await get('/evidence/'+id+'/1',reviewer);
  assert.equal(photo.status,200);
  assert.equal(photo.headers.get('content-type'),'image/jpeg');
  assert.equal((await post(record+'/review',{decision:'accepted',reason:'Rubric met'},buyer)).status,403);
  await moved(record+'/review',{decision:'clarification',reason:'Required detail missing',notes:'Confirm price.'},reviewer);
  await moved(record+'/revise',evidence(),winner);
  await moved(record+'/review',{decision:'rejected',reason:'Wrong location or item'},reviewer);
  await moved(record+'/appeal',{reason:'The shelf number was on the right edge.'},winner);
  assert.equal((await post(record+'/resolve',{decision:'reopen',reason:'Conflict'},reviewer)).status,403);
  await moved(record+'/resolve',{decision:'reopen',reason:'Send for a second review.'},admin);
  await moved(record+'/review',{decision:'accepted',reason:'Rubric met'},reviewer);
  assert.equal((await get('/evidence/'+id+'/1',buyer)).status,403);
  const report='/report/'+draft.split('/').pop()+'.csv';
  async function checkLocked() {
    const page = await (await get(record,buyer)).text();
    assert.match(page,/awaiting payment/);
    assert.doesNotMatch(page,/1800|lower shelf|src="\/evidence/);
    assert.equal((await get('/evidence/'+id+'/2',buyer)).status,403);
    assert.doesNotMatch(await (await get(report,buyer)).text(),/1800/);
  }
  await checkLocked();
  await moved(record+'/reference',{reference:'demo-test-0001'},buyer);
  await moved(record+'/reference',{reference:'demo-test-0001'},buyer);
  assert.match(await (await get(record,winner)).text(),/Awaiting confirmation/);
  await checkLocked();
  const verification={decision:'paid',verification:'Checked provider record for amount and recipient.',reference:'demo-test-0001'};
  assert.equal((await post(record+'/verify',{...verification,confirmed:'yes'},reviewer)).status,403);
  assert.equal((await post(record+'/verify',verification,admin)).status,400);
  assert.equal((await post(record+'/verify',{...verification,confirmed:'yes',reference:'wrong-ref'},admin)).status,409);
  await moved(record+'/verify',{...verification,confirmed:'yes'},admin);
  assert.equal((await post(record+'/verify',{...verification,confirmed:'yes'},admin)).status,409);
  assert.match(await (await get('/earnings',winner)).text(),/Paid/);

  assert.equal((await get('/evidence/'+id+'/2',buyer)).status,200);
  assert.match(await (await get(record,buyer)).text(),/1800/);
  assert.equal((await get(report,a)).status,403);
  assert.match(await (await get(report,buyer)).text(),/"1800"/);

  const other=await publish('Follow-up batch',true);
  assert.match(await (await get('/work?area=accra&asset=PI',winner)).text(),/Follow-up batch/);
  const secondClaim=await moved(other+'/claim',{},winner);
  assert.match(await (await get(secondClaim,winner)).text(),/Displayed price in GHS/);
  const secondRecord=await moved(secondClaim+'/submit',evidence(),winner);
  assert.match(await (await get(secondRecord,reviewer)).text(),/matching photo/);
  assert.equal((await post(secondRecord+'/review',{decision:'accepted',reason:'Rubric met'},reviewer)).status,409);
  await moved(secondRecord+'/review',{decision:'clarification',reason:'Evidence reused',notes:'Take a fresh photo.'},reviewer);
  await moved(secondRecord+'/revise',evidence(execFileSync('magick',['-size','64x64','xc:green','png:-'])),winner);
  await moved(secondRecord+'/review',{decision:'accepted',reason:'Rubric met'},reviewer);
  assert.equal((await post(secondRecord+'/reference',{reference:'DEMO-TEST-0001'},buyer)).status,409);
  await stop();
  await start();
  assert.match(await (await get(record,winner)).text(),/Paid/);
  const db=openDatabase(join(cwd,'data/demo.sqlite'));
  try {
    assert.throws(()=>db.exec('DELETE FROM audit'),/append-only/);
    assert.equal(db.prepare("SELECT count(*) AS count FROM settlements WHERE status='paid'").get().count,1);
  } finally { db.close(); }
  await moved('/logout',{},winner);
  assert.equal((await get(record,winner)).status,401);
});

for (const hosted of [false,true]) test((hosted?'Hosted Pi Browser':'Local Pi Sandbox')+' verifies identities before issuing scoped sessions',async t => {
  const cwd = await mkdtemp(join(tmpdir(),'scout-pi-'));
  const port = await localPort();
  const local = `http://127.0.0.1:${port}`;
  const origin = hosted ? 'https://scout-sandbox.example' : local;
  const program = fileURLToPath(new URL('../server.js',import.meta.url));
  const mock = new URL('data:text/javascript,'+encodeURIComponent(`
    const original = globalThis.fetch;
    globalThis.fetch = async (url,options) => {
      if (url!=='https://api.minepi.com/v2/me') return original(url,options);
      switch (options.headers.Authorization) {
        case 'Bearer verified-buyer': return Response.json({uid:'fixture-buyer',username:'Sandbox buyer'});
        case 'Bearer verified-other': return Response.json({uid:'fixture-other',username:'Sandbox reviewer'});
        case 'Bearer malformed': return new Response('not-json');
        case 'Bearer no-identity': return Response.json(null);
        default: return new Response(null,{status:401});
      }
    };
  `));
  const env = {...process.env,SCOUT_MODE:'',SCOUT_PI_SANDBOX:'1',SCOUT_PI_VERIFY_MAINNET:'0',
    SCOUT_EVIDENCE_AUTO_ARCHIVE:'0',SCOUT_ORIGIN:origin,SCOUT_DB:join(cwd,'sandbox.sqlite'),
    SCOUT_PI_SANDBOX_ROLES:'{"fixture-buyer":"buyer"}',BIND_HOST:'127.0.0.1',PORT:String(port)};
  delete env.DATABASE_URL;
  const server = spawn(process.execPath,['--import',mock.href,program],{cwd,env,stdio:'ignore'});
  t.after(async () => {
    if (server.exitCode===null && server.signalCode===null) {
      const done = once(server,'exit');
      server.kill();
      await done;
    }
    await rm(cwd,{recursive:true,force:true});
  });
  for (let i=0; i<80; i++) {
    assert.equal(server.exitCode,null);
    try { if ((await fetch(local+'/readyz')).ok) break; } catch {}
    await delay(50);
  }
  const post = (path,fields,cookie='',site=origin) => fetch(local+path,{method:'POST',redirect:'manual',
    headers:{Origin:site,Cookie:cookie},body:new URLSearchParams(fields)});
  const entry = await fetch(local+'/signin');
  const csp = entry.headers.get('content-security-policy');
  assert.match(csp,hosted ? /frame-ancestors 'none'/ : /frame-ancestors 'self' https:\/\/\*\.pinet\.com https:\/\/\*\.minepi\.com;/);
  assert.ok(csp.includes("connect-src 'self' https://socialchain.app"));
  assert.equal(entry.headers.has('x-frame-options'),false);
  assert.ok((await entry.text()).includes('data-sandbox="'+(!hosted)+'"'));
  const verify = (token,site=origin) => post('/api/auth/pi/verify',{token,uid:'fixture-buyer',role:'admin'},'',site);
  assert.equal((await verify('verified-buyer','https://wrong.example')).status,403);
  for (const [token,status] of [['rejected',401],['malformed',503],['no-identity',401]]) {
    const response = await verify(token);
    assert.equal(response.status,status);
    assert.equal(response.headers.get('set-cookie'),null);
  }
  const signIn = await verify('verified-buyer');
  assert.equal(signIn.status,303);
  assert.equal(signIn.headers.get('location'),'/work');
  assert.match(signIn.headers.get('set-cookie'),hosted ? /HttpOnly; SameSite=Lax; Secure/ : /HttpOnly; SameSite=None; Secure; Partitioned/);
  const cookie = signIn.headers.get('set-cookie').split(';')[0];
  const get = (path,session='') => fetch(local+path,{headers:{Cookie:session}});
  assert.match(await (await get('/work',cookie)).text(),/Buyer workspace/);
  const other = (await verify('verified-other')).headers.get('set-cookie').split(';')[0];
  const otherPage = await (await get('/work',other)).text();
  assert.match(otherPage,/Find tasks/);
  assert.doesNotMatch(otherPage,/Buyer workspace/);
  const logout = await post('/logout',{},cookie);
  assert.match(logout.headers.get('set-cookie'),hosted ? /Secure; Max-Age=0/ : /Partitioned; Max-Age=0/);
  assert.doesNotMatch(await (await get('/work',cookie)).text(),/Buyer workspace/);
});
