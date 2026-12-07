import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { PGlite } from '@electric-sql/pglite';
import { makeDomain, hash } from '../domain.js';
import { postgresStore } from '../persistence.js';
import { archiveEvidence, gradientHash, loadEvidencePhoto, purgeEvidence, similar, startEvidenceArchive } from '../evidence.js';
import { piAccount, piVerifier, settlementMemo } from '../settlement.js';
import { render } from '../views.js';

const form = fields => new URLSearchParams(fields);
const id = '80b7890e-a79a-41bb-aa09-c67edc3e8cdb';
const reference = 'a'.repeat(64);
const payer = 'G'+'A'.repeat(55);
const payee = 'G'+'B'.repeat(55);
const now = Date.parse('2026-12-07T12:00:00Z');
const transfer = {id,reference,payer,payee,reward:125,minimum_time:now,network:'pi-mainnet'};

function fixture(overrides={},opOverrides={}) {
  const tx = {hash:reference,successful:true,ledger:500,created_at:new Date(now+5000).toISOString(),
    operation_count:1,memo_type:'text',memo:settlementMemo(overrides.id || id),...overrides};
  const operation = {id:'22',type:'payment',transaction_hash:reference,transaction_successful:true,asset_type:'native',
    from:payer,to:payee,amount:'1.2500000',...opOverrides};
  return piVerifier(async url => {
    assert.equal(new URL(url).origin,'https://api.mainnet.minepi.com');
    return Response.json(url.includes('/operations?') ? {_embedded:{records:[operation]}} : tx);
  });
}

test('Pi proof rejects mismatched or unavailable transfers',async () => {
  assert.match(await fixture()(transfer),/ledger 500/);
  for (const override of [{successful:false},{memo:'another task'},{operation_count:2},{created_at:'2026-01-01'}]) {
    await assert.rejects(fixture(override)(transfer),{status:409});
  }
  for (const override of [{amount:'1.2500001'},{to:payer},{from:payee},{asset_type:'credit_alphanum4'},{type:'path_payment_strict_receive'}]) {
    await assert.rejects(fixture({},override)(transfer),{status:409});
  }
  await assert.rejects(piVerifier(async()=>new Response('',{status:404}))(transfer),{status:409});
  await assert.rejects(piVerifier(async()=>{throw new Error('offline');})(transfer),{status:503});
});

test('visual fingerprints tolerate small differences and ignore flat images',() => {
  const pixels = Uint8Array.from({length:72},(_,i)=>i%2===0?180:50);
  const base = gradientHash(pixels);
  assert.equal(base?.length,16);
  assert.equal(gradientHash(new Uint8Array(72).fill(100)),null);
  assert.equal(similar(base,(BigInt('0x'+base)^1n).toString(16)),true);
  assert.equal(similar(base,(BigInt('0x'+base)^255n).toString(16)),false);
});

test('PostgreSQL workflow, retryable private storage and Pi reconciliation',async t => {
  const url = process.env.SCOUT_TEST_POSTGRES;
  const embedded = url ? null : new PGlite();
  const db = await (url ? postgresStore(url) : postgresStore(null,{
    connect:async()=>({query:async (sql,args)=>args ? embedded.query(sql,args) : (await embedded.exec(sql))[0],release(){}}),
    query:(...args)=>embedded.query(...args),
    end:()=>embedded.close(),
  }));
  t.after(()=>db.close());
  assert.equal(await db.one('SELECT 1 FROM users LIMIT 1'),undefined,'Use an empty PostgreSQL test database.');
  const objects = new Map();
  let outage = true;
  const storage = {
    async put(key,bytes,mime,checksum) {
      if (outage) throw Error('Storage offline');
      assert.equal(mime,'image/jpeg');
      assert.equal(checksum,hash(bytes));
      objects.set(key,Buffer.from(bytes));
    },
    async get(key) {
      if (outage) throw Error('Storage offline');
      return objects.get(key);
    },
    async remove(key) {
      if (outage) throw Error('Storage offline');
      objects.delete(key);
    },
  };
  let wrongAmount = true;
  const d = makeDomain(db,()=>now,{piAccount,verify:async details => {
    return fixture({id:details.id},wrongAmount ? {amount:'1.00'} : {})(details);
  }});
  const [buyer,reviewer,admin,contributor,alternate] = await Promise.all(['buyer','reviewer','admin','contributor','alternate'].map(async id => {
    const role = id==='alternate' ? 'contributor' : id;
    await d.run('INSERT INTO users(id,name,role,onboarded) VALUES(?,?,?,?)',id,id,role,1);
    return {id,role,onboarded:1};
  }));
  const assignment = await d.draft(buyer,form({template:'price',asset:'PI',route:'Direct Pi transfer',deadline:'2026-12-09T08:00',
    title:'Test Pi batch',area:'Wuse',brief:'Check the shelf label',reward:'1.25',quantity:'1',minutes:'20',review_hours:'24'}));
  await d.requestPublication(buyer,assignment,form({commitment:'Buyer agreement'}));
  await d.publish(admin,assignment,'publish',form({note:'Commitment verified'}));
  assert.equal((await d.feed())[0].id,assignment);
  const participants = [contributor,alternate];
  const claims = url ? await Promise.allSettled(participants.map(user=>d.claim(user,assignment))) : [
    {status:'fulfilled',value:await d.claim(contributor,assignment)},
  ];
  assert.equal(claims.filter(result=>result.status==='fulfilled').length,1);
  if (url) assert.equal(claims.find(result=>result.status==='rejected').reason.status,409);
  const winnerIndex = claims.findIndex(result=>result.status==='fulfilled');
  const bytes = Buffer.from('test JPEG bytes');
  const submission = await d.submit(participants[winnerIndex],claims[winnerIndex].value,form({answer:'1800'}),
    {mime:'image/jpeg',bytes,fingerprint:'a123456789abcdef'});
  await assert.rejects(archiveEvidence(db,storage),/offline/);
  assert.notEqual((await d.one('SELECT photo FROM evidence WHERE submission=?',submission)).photo,null);
  let retry = false;
  let archived = 0;
  const stop = startEvidenceArchive(db,storage,{intervalMs:15,logger:{
    warn(event) { retry = event.event==='evidence_archive_retry'; outage = false; },
    info(event) { archived += event.count; },
  }});
  try {
    for (let i=0; i<100 && !archived; i++) await delay(15);
    assert.equal(retry,true);
    assert.equal(archived,1);
  } finally { stop(); }
  const archive = await d.one('SELECT object_key,photo,hash FROM evidence WHERE submission=?',submission);
  assert.equal(archive.photo,null);
  assert.deepEqual(await loadEvidencePhoto(archive,storage),bytes);
  await assert.rejects(loadEvidencePhoto({...archive,hash:hash('wrong')},storage),{status:503});
  await assert.rejects(loadEvidencePhoto(archive,null),{status:503});
  assert.equal(await archiveEvidence(db,storage),0);

  await d.review(reviewer,submission,form({decision:'accepted',reason:'Rubric met'}));
  assert.match(await render(d,admin,new URL('https://scout.example/work'),false,true),/Confirm wallets/);
  await assert.rejects(d.reference(buyer,submission,form({reference})),{status:409});
  await d.bindPi(admin,submission,form({payer,payee,confirmed:'yes'}));
  await d.reference(buyer,submission,form({reference:reference.toUpperCase()}));
  await assert.rejects(d.verify(admin,submission,form({decision:'paid',verification:'Wrong path',reference,confirmed:'yes'})),{status:409});
  await assert.rejects(d.verifyPi(admin,submission,form({reference})),{status:409});
  assert.equal((await d.submission(submission)).payment_status,'pending');
  wrongAmount = false;
  await d.verifyPi(admin,submission,form({reference}));
  assert.equal((await d.submission(submission)).payment_status,'paid');
  await assert.rejects(d.verifyPi(admin,submission,form({reference})),{status:409});
  await assert.rejects(d.run('DELETE FROM audit'),/append-only/);
  outage = true;
  await assert.rejects(purgeEvidence(db,storage,now+1,now),/offline/);
  assert.equal((await d.one('SELECT purged_at FROM evidence WHERE submission=?',submission)).purged_at,now);
  outage = false;
  assert.equal(await purgeEvidence(db,storage,now+1,now),0);
  assert.equal(objects.size,0);
});
