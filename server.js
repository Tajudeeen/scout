import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { postgresStore, sqliteStore } from './persistence.js';
import { makeDomain, check, InputError, field, hash, day, roles } from './domain.js';
import { render, errorPage, csv } from './views.js';
import { piAccount, piVerifier } from './settlement.js';
import { archiveEvidence, loadEvidencePhoto, maxPhoto, normalizeImage, objectStore, purgeEvidence, startEvidenceArchive } from './evidence.js';

const maxBody = maxPhoto + 64 * 1024;
const cookieName = 'scout_session';
const ipBuckets = new Map();
const port = Number(process.env.PORT || 3000);
const demo = process.env.SCOUT_MODE === 'demo';
const staging = !demo && process.env.SCOUT_PI_SANDBOX === '1';
const sandboxRoles = new Map();
if (staging && process.env.SCOUT_PI_SANDBOX_ROLES) {
  const values = JSON.parse(process.env.SCOUT_PI_SANDBOX_ROLES);
  if (!values || Array.isArray(values) || typeof values !== 'object') throw new Error('Set SCOUT_PI_SANDBOX_ROLES to a JSON object.');
  for (const [uid,role] of Object.entries(values)) {
    if (!uid || uid.length>180 || uid!==uid.trim() || !roles.includes(role)) throw new Error('Invalid Sandbox Pi user ID or Scout role.');
    sandboxRoles.set('pi:'+uid,role);
  }
}
const validationKey = demo ? '' : process.env.SCOUT_PI_VALIDATION_KEY?.trim();
if (validationKey && !/^[!-~]{1,512}$/.test(validationKey)) throw new Error('Set the exact Pi domain validation key.');
const configuredOrigin = process.env.SCOUT_ORIGIN || (staging ? process.env.RENDER_EXTERNAL_URL : undefined);
if (!demo && !configuredOrigin) throw new Error('Set SCOUT_ORIGIN to the public HTTPS origin.');
const origin = new URL(configuredOrigin || `http://127.0.0.1:${port}`).origin;
const httpsOrigin = origin.startsWith('https://');
const loopback = /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
const piSandbox = staging && loopback;
const cookiePolicy = piSandbox ? 'SameSite=None; Secure; Partitioned' :
  httpsOrigin ? 'SameSite=Lax; Secure' : 'SameSite=Lax';
if (!demo && !origin.startsWith('https://') && !(piSandbox && loopback)) throw new Error('Set SCOUT_ORIGIN to the public HTTPS origin.');
if (demo && !loopback) throw new Error('Demo mode is local only.');
if (demo && process.env.SCOUT_DB) throw new Error('Demo mode uses its own database. Omit SCOUT_DB.');
const path = demo ? './data/demo.sqlite' : process.env.SCOUT_DB || './data/scout.sqlite';
const databaseUrl = !demo && process.env.DATABASE_URL;
if (databaseUrl && process.env.SCOUT_DB) throw new Error('Choose DATABASE_URL or SCOUT_DB.');
process.umask(0o077);
if (!databaseUrl) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
const piVerification = !demo && process.env.SCOUT_PI_VERIFY_MAINNET==='1';
if (piVerification && staging) throw new Error('Disable Pi Mainnet verification in Sandbox.');
const storage = demo ? null : objectStore();
const autoArchive = !demo && process.env.SCOUT_EVIDENCE_AUTO_ARCHIVE==='1';
if (autoArchive && !storage) throw new Error('Configure a private bucket to enable automatic evidence archiving.');
const db = databaseUrl ? await postgresStore(databaseUrl) : sqliteStore(path);
const d = makeDomain(db,Date.now,piVerification ? {piAccount,verify:piVerifier()} : null);
const getUser = id => d.one('SELECT * FROM users WHERE id=?',id);

if (process.argv[2]) {
  if (demo) throw new Error('Account administration requires the live database.');
  const [command,id,targetRole] = process.argv.slice(2);
  if (command === 'users' && !id) {
    console.table(await d.all('SELECT id,name,role FROM users ORDER BY name'));
  } else if (command === 'role' && roles.includes(targetRole) && await getUser(id)) {
    await d.transaction(async () => {
      await d.run('UPDATE users SET role=? WHERE id=?',targetRole,id);
      await d.run('DELETE FROM sessions WHERE user_id=?',id);
      await d.audit({id:'operator'},'account.role',id,targetRole);
    });
    console.log('Role updated. Existing sessions revoked.');
  } else if (command === 'purge' && !id) {
    const days = Number(process.env.SCOUT_RETENTION_DAYS || 30);
    if (!Number.isSafeInteger(days) || days < 7) throw new Error('Retention days must be an integer of at least 7.');
    const cutoff = Date.now()-days*day;
    const removed = await purgeEvidence(db,storage,cutoff);
    await d.audit({id:'operator'},'evidence.retention','evidence',String(removed));
    console.log(`Cleared ${removed} evidence photos.`);
  } else if (command === 'archive' && !id) {
    console.log(`Archived ${await archiveEvidence(db,storage)} evidence photos.`);
  } else {
    throw new Error('Use users, role <id> <role>, archive, or purge.');
  }
  await db.close();
  process.exit(0);
}

const stylesheet = readFileSync(new URL('./public/scout.css',import.meta.url));
const client = readFileSync(new URL('./public/scout.js',import.meta.url));

async function readBody(req, url) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBody) { req.resume(); throw new InputError('The upload is too large.',413); }
    chunks.push(chunk);
  }
  try {
    return await new Request(url,{method:'POST',headers:{'content-type':req.headers['content-type'] || ''},body:Buffer.concat(chunks)}).formData();
  } catch {
    throw new InputError('The form could not be read. Try again.');
  }
}

function sessionId(req) {
  const match = (req.headers.cookie || '').match(/(?:^|;\s*)scout_session=([a-f0-9]{64})(?:;|$)/);
  return match ? hash(match[1]) : '';
}
async function sendSession(res,user,old) {
  const token = randomBytes(32).toString('hex');
  await d.transaction(async () => {
    await d.run('DELETE FROM sessions WHERE expires<=? OR token=?',Date.now(),old);
    await d.run('INSERT INTO sessions VALUES(?,?,?)',hash(token),user.id,Date.now()+day);
  });
  res.setHeader('Set-Cookie',`${cookieName}=${token}; Path=/; HttpOnly; ${cookiePolicy}; Max-Age=86400`);
}
function throttle(req, key, maximum) {
  const now = Date.now();
  if (ipBuckets.size > 1024) for (const [bucket,value] of ipBuckets) if (value.until <= now) ipBuckets.delete(bucket);
  const remote = req.socket.remoteAddress;
  const id = `${key}:${remote}`;
  const entry = ipBuckets.get(id);
  check(ipBuckets.size < 10_000 || entry,'Too many requests. Try again shortly.',429);
  if (!entry || entry.until <= now) ipBuckets.set(id,{count:1,until:now+60_000});
  else check(++entry.count <= maximum,'Too many requests. Try again shortly.',429);
}
function reply(res,status,type,data) { res.writeHead(status,{'Content-Type':type});res.end(data); }
function redirect(res,url) { res.writeHead(303,{Location:url});res.end(); }

async function post(req,res,user,url) {
  const pathname = url.pathname;
  check(req.headers.origin === origin,'Reload Scout at its configured address and try again.',403);
  throttle(req,'write',90);
  const form = await readBody(req,url);
  if (pathname === '/pilot') {
    throttle(req,'pilot',5);
    const email = field(form,'email',254);
    check(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),'Enter a valid work email.');
    await d.run('INSERT INTO leads VALUES(?,?,?,?,?)',randomUUID(),field(form,'organization'),email,field(form,'scope',1600),Date.now());
    return redirect(res,'/business?sent=1');
  }
  if (pathname === '/api/auth/pi/verify') {
    check(!demo,'Use a demo account in this workspace.',403);
    throttle(req,'login',10);
    const token = field(form,'token',4000);
    let result;
    try {
      result = await fetch('https://api.minepi.com/v2/me',{headers:{Authorization:`Bearer ${token}`},signal:AbortSignal.timeout(7000),redirect:'error'});
    } catch { throw new InputError('Pi sign-in is temporarily unavailable.',503); }
    check(result.ok,'Pi sign-in could not be verified. Sign in again.',result.status >= 500 ? 503 : 401);
    let pi;
    try { pi = await result.json(); }
    catch { throw new InputError('Pi returned an unreadable sign-in response. Try again.',503); }
    check(typeof pi?.uid === 'string' && pi.uid.length > 0 && pi.uid.length <= 180 && pi.uid===pi.uid.trim(),
      'Pi returned an invalid identity.',401);
    const id = 'pi:'+pi.uid;
    const name = typeof pi.username === 'string' ? pi.username.slice(0,100) : 'Contributor';
    await d.run(`INSERT INTO users(id,name,role) VALUES(?,?,'contributor')
      ON CONFLICT(id) DO UPDATE SET name=excluded.name`,id,name || 'Contributor');
    await sendSession(res,await getUser(id),sessionId(req));
    return redirect(res,'/work');
  }
  if (pathname === '/demo') {
    check(demo,'Demo sign-in is disabled.',404);
    const account = field(form,'account');
    const accounts = {contributor:'contributor',alternate:'contributor',buyer:'buyer',reviewer:'reviewer',admin:'admin'};
    check(Object.hasOwn(accounts,account),'Choose a demo account.');
    const id = 'demo:'+account;
    await d.run('INSERT INTO users(id,name,role) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING',id,'Demo '+account,accounts[account]);
    await sendSession(res,await getUser(id),sessionId(req));
    return redirect(res,'/work');
  }
  check(user,'Sign in to continue.',401);
  if (pathname === '/logout') {
    await d.run('DELETE FROM sessions WHERE token=?',sessionId(req));
    res.setHeader('Set-Cookie',`${cookieName}=; Path=/; HttpOnly; ${cookiePolicy}; Max-Age=0`);
    return redirect(res,'/');
  }
  if (pathname === '/safety/report') {
    throttle(req,'safety',5);
    const id = randomUUID();
    await d.transaction(async () => {
      await d.run('INSERT INTO safety_reports VALUES(?,?,?,?)',id,user.id,field(form,'report',1200),Date.now());
      await d.audit(user,'safety.reported',id);
    });
    return redirect(res,'/safety?sent=1');
  }
  if (pathname === '/onboarding') {
    d.role(user,'contributor');
    check(form.get('safety') === 'yes','Confirm the safety and evidence guidelines.');
    await d.transaction(async () => {
      await d.run('UPDATE users SET area=?,onboarded=1 WHERE id=?',field(form,'area',80),user.id);
      await d.audit(user,'safety.acknowledged',user.id);
    });
    return redirect(res,'/work');
  }
  if (pathname === '/assignments') {
    const id = await d.draft(user,form);
    return redirect(res,`/assignment/${id}`);
  }
  const action = pathname.match(/^\/(assignment|claim|submission)\/([\da-f-]{36})\/([a-z-]+)$/);
  check(action,'Page not found.',404);
  const [,entity,id,verb] = action;
  if (!demo && !staging && !piVerification && ['publish','claim','submit','reference'].includes(verb)) {
    throw new InputError('Live work is paused until Pi verification is enabled.',409);
  }
  if (!demo && !staging && verb==='verify' && form.get('decision')==='paid') {
    throw new InputError('Live results require verified Pi settlement.',409);
  }
  if (entity === 'assignment') {
    if (verb === 'claim') return redirect(res,'/claim/'+await d.claim(user,id));
    if (verb === 'request') await d.requestPublication(user,id,form);
    else await d.publish(user,id,verb,form);
    return redirect(res,'/assignment/'+id);
  }
  if (entity === 'claim') {
    if (verb === 'release') { await d.release(user,id); return redirect(res,'/work'); }
    check(verb === 'submit','Page not found.',404);
    await d.ownedClaim(user,id);
    throttle(req,'image',8);
    return redirect(res,'/submission/'+await d.submit(user,id,form,await normalizeImage(form)));
  }
  if (verb === 'revise') {
    check((await d.submission(id)).contributor === user.id,'Submission is restricted.',403);
    throttle(req,'image',8);
    await d.submit(user,id,form,await normalizeImage(form),true);
  } else {
    const actions = {review:d.review,appeal:d.appeal,resolve:d.resolve,reference:d.reference,verify:d.verify,'bind-pi':d.bindPi,'verify-pi':d.verifyPi};
    check(Object.hasOwn(actions,verb),'Page not found.',404);
    if (verb==='verify-pi') throttle(req,'verify-pi',10);
    await actions[verb](user,id,form);
  }
  return redirect(res,'/submission/'+id);
}

const server = createServer(async (req,res) => {
  const url = new URL(origin);
  let user;
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Permissions-Policy','camera=(self), geolocation=(), microphone=()');
  const frames = piSandbox ? "'self' https://*.pinet.com https://*.minepi.com" : "'none'";
  res.setHeader('Content-Security-Policy',`default-src 'none'; script-src 'self' https://sdk.minepi.com; style-src 'self'; img-src 'self' blob:; connect-src 'self' https://socialchain.app https://*.minepi.com; form-action 'self'; frame-ancestors ${frames}; base-uri 'none'`);
  res.setHeader('Cache-Control','no-store');
  if (origin.startsWith('https://')) res.setHeader('Strict-Transport-Security','max-age=31536000');
  try {
    check((req.url || '').startsWith('/') && !req.url.startsWith('//'),'Bad request.');
    const index = req.url.indexOf('?');
    url.pathname = index < 0 ? req.url : req.url.slice(0,index);
    url.search = index < 0 ? '' : req.url.slice(index+1);
    if (url.pathname === '/scout.css') return reply(res,200,'text/css; charset=utf-8',stylesheet);
    if (url.pathname === '/scout.js') return reply(res,200,'text/javascript; charset=utf-8',client);
    if (req.method === 'GET' && url.pathname === '/validation-key.txt' && validationKey) {
      return reply(res,200,'text/plain; charset=utf-8',validationKey);
    }
    if (url.pathname === '/healthz') return reply(res,200,'application/json','{"ok":true}');
    if (req.method === 'GET' && url.pathname === '/readyz') {
      try {
        await d.one('SELECT 1');
        return reply(res,200,'application/json','{"ok":true}');
      } catch {
        return reply(res,503,'application/json','{"ok":false}');
      }
    }
    user = await d.one('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.expires>?',sessionId(req),Date.now());
    if (user && sandboxRoles.has(user.id)) user = {...user,role:sandboxRoles.get(user.id)};
    if (req.method === 'POST') return await post(req,res,user,url);
    check(req.method === 'GET','Method not allowed.',405);
    const evidence = url.pathname.match(/^\/evidence\/([\da-f-]{36})\/(\d+)$/);
    if (evidence) {
      const s = await d.evidenceAccess(user,evidence[1]);
      const version = Number(evidence[2]);
      check(user.id !== s.buyer || version === s.version,'Evidence is restricted.',403);
      const image = await d.one('SELECT mime,photo,object_key,hash FROM evidence WHERE submission=? AND version=? AND purged_at IS NULL',s.id,version);
      const bytes = await loadEvidencePhoto(image,storage);
      return reply(res,200,image.mime,bytes);
    }
    const report = url.pathname.match(/^\/report\/([\da-f-]{36})\.csv$/);
    if (report) {
      d.role(user,'buyer','admin');
      const a = await d.assignment(report[1]);
      check(user.role === 'admin' || user.id === a.buyer,'This report is restricted.',403);
      res.setHeader('Content-Disposition','attachment; filename="scout-results.csv"');
      return reply(res,200,'text/csv; charset=utf-8',await csv(d,a.id));
    }
    return reply(res,200,'text/html; charset=utf-8',await render(d,user,url,demo,piVerification,piSandbox));
  } catch(error) {
    if (!(error instanceof InputError)) console.error({event:'request_error',type:error.name,code:error.code});
    const status = error instanceof InputError ? error.status : 500;
    const message = error instanceof InputError ? error.message : 'Something went wrong. Try again in a moment.';
    if (url.pathname === '/api/auth/pi/verify') return reply(res,status,'application/json',JSON.stringify({error:message}));
    return reply(res,status,'text/html; charset=utf-8',errorPage(user,demo,status,message));
  }
});
server.requestTimeout = 20_000;
server.headersTimeout = 10_000;
server.listen(port,loopback ? '127.0.0.1' : process.env.BIND_HOST || '127.0.0.1',() => {
  console.log(`Scout running in ${demo ? 'demo' : 'live'} mode on port ${port}`);
  if (autoArchive) server.once('close',startEvidenceArchive(db,storage));
});
