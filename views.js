import { settlementMemo } from './settlement.js';
import { similar } from './evidence.js';
import { check, hash, templates, reviewReasons, priceCurrencies } from './domain.js';

const e = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const dateFormat = new Intl.DateTimeFormat('en-GB',{timeZone:'UTC',dateStyle:'medium',timeStyle:'short'});
const date = value => dateFormat.format(value)+' UTC';
const reward = (amount,asset) => `${(amount/100).toLocaleString('en',{maximumFractionDigits:2})} ${e(asset)}`;
const statusLabels = {pending:'Awaiting approval',submitted:'Awaiting review',clarification:'Needs clarification',accepted:'Accepted',rejected:'Rejected',published:'Available',paused:'Paused',draft:'Draft',paid:'Paid',failed:'Verification failed'};
const tag = state => `<span class="tag ${e(state)}">${e(statusLabels[state] || state)}</span>`;
const submit = label => `<button type="submit">${label}</button>`;
const button = (url,label,style='') => `<a class="button ${style}" href="${url}">${label}</a>`;
const form = (path,content,multipart=false) => `<form method="post" action="${path}"${multipart?' enctype="multipart/form-data"':''}>${content}</form>`;
const input = (name,label,attrs='required') => `<label>${label}<input name="${name}" ${attrs}></label>`;
const textarea = (name,label,limit,required=true) => `<label>${label}<textarea name="${name}" maxlength="${limit}" ${required?'required':''}></textarea></label>`;
const select = (name,label,options,required=true) => `<label>${label}<select name="${name}"${required?' required':''}><option value="">Choose one</option>${options.map(option=>{ const [value,text] = Array.isArray(option)?option:[option,option];return `<option value="${e(value)}">${e(text)}</option>`; }).join('')}</select></label>`;
const panel = (title,content) => `<section class="panel"><h2>${title}</h2>${content}</section>`;
const heading = (title,sub='') => `<header class="page-title"><h1>${title}</h1>${sub ? `<p>${sub}</p>` : ''}</header>`;
const terms = '<p>Only work in public or permitted areas. Follow store photography rules. Leave immediately if conditions feel unsafe. Keep faces, plates, documents and private information out of photos and notes.</p>';

function layout(title,body,user,demo,{pi=false}={}) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="description" content="Scout coordinates evidence-backed local retail checks."><title>${e(title)} · Scout</title><link rel="stylesheet" href="/scout.css">${pi?'<script defer src="https://sdk.minepi.com/pi-sdk.js"></script>':''}<script defer src="/scout.js"></script></head>
  <body><a class="skip" href="#main">Skip to content</a><header class="bar"><div class="wrap top">
  <a class="brand" href="/" aria-label="Scout home"><span class="mark" aria-hidden="true">⌖</span>scout</a>
  <nav aria-label="Main">${user ? `<a href="/work">Workspace</a>${user.role === 'contributor'?'<a href="/earnings">Earnings</a>':''}${form('/logout','<button class="link-button">Sign out</button>')}` : '<a href="/business">For businesses</a><a href="/signin">Sign in</a>'}</nav></div></header>
  ${demo ? '<div class="demo">Demo workspace · Simulated activity and settlement only</div>' : process.env.SCOUT_PI_SANDBOX==='1' ? '<div class="demo">Staging · Sample tasks and simulated settlement only. Never send real Pi.</div>' : ''}
  <main id="main" class="wrap">${body}</main>
  <footer class="wrap footer"><a class="brand" href="/">scout</a><a href="/safety">Safety &amp; help</a><a href="/privacy">Privacy</a></footer></body></html>`;
}
function landing() {
  return `<section class="hero"><div><h1>Check the shelf<br>before you<br>restock<span>.</span></h1>
  <p class="intro">Ask a local contributor to check a price, stock level or storefront. Pay in Pi to unlock the reviewed photo and report.</p>
  <div class="actions">${button('/work','Find tasks')} ${button('/business','Request a pilot','secondary')}</div></div>
  <aside class="example"><div class="example-top"><span class="mark" aria-hidden="true">⌖</span><span class="tag sample">Sample deliverable</span></div>
  <h2>A shelf price check</h2><p>One product. One store. A photo of the shelf label.</p>
  <dl><div><dt>Area</dt><dd>Specified store location</dd></div><div><dt>Observation</dt><dd>Displayed price and currency</dd></div><div><dt>Evidence</dt><dd>Readable item and price label</dd></div><div><dt>Delivery</dt><dd>Photo and CSV after payment</dd></div></dl></aside></section>
  <section class="steps"><h2>How Scout works</h2><div class="grid"><article><h3>Agree on the task</h3><p>Buyers specify what to check, where to check it and how much accepted work pays.</p></article><article><h3>Collect evidence</h3><p>Contributors reserve a task and submit the requested observation and photo.</p></article><article><h3>Review and settle</h3><p>A reviewer checks the evidence. After review, the buyer pays in Pi. Confirmed payment unlocks the result.</p></article></div></section>`;
}
function signIn(demo,user,piSandbox) {
  if (user) return heading('You’re signed in',e(user.name))+(process.env.SCOUT_PI_SANDBOX==='1' && user.id.startsWith('pi:') ? `<p>Your Sandbox Pi user ID: <code>${e(user.id.slice(3))}</code></p>` : '')+button('/work','Open workspace');
  if (demo) return heading('Choose a demo account','Switch roles to try the pilot workflow. Demo records stay on this machine.')+
    `<div class="grid">${[['contributor','Contributor'],['alternate','Second contributor'],['buyer','Buyer'],['reviewer','Reviewer'],['admin','Administrator']].map(([id,label])=>panel(label,form('/demo',`<input type="hidden" name="account" value="${id}">${submit('Open workspace')}`))).join('')}</div>`;
  return heading('Sign in to Scout',piSandbox ? 'Open Scout through your registered Pi Sandbox to test sign-in.' : 'Open this page in Pi Browser to sign in.') + panel('Continue with Pi',`<p>Scout requests your Pi username and verifies your Pi user ID to create a session.</p>
  <button id="pi-login" type="button" data-sandbox="${piSandbox?'true':'false'}">Continue with Pi</button><p id="pi-status" role="status" aria-live="polite"></p><noscript>JavaScript is required for Pi sign-in.</noscript>`);
}
function buyerPage(sent) {
  return heading('Request a pilot','Get a small batch of reviewed observations for the stores or locations you need to check.')+
    `<div class="split">${panel('Tell us what you need',sent?'<p role="status">Your pilot request was received.</p>':form('/pilot',input('organization','Organization','maxlength="160" required')+input('email','Work email','type="email" maxlength="254" required')+textarea('scope','What should we check, and in which city and country?',1600)+submit('Request pilot')))}
    ${panel('What you receive','<p>Each reviewed record contains a structured answer and supporting evidence. Before publication, we agree on the scope, acceptance rubric, reward, deadline and direct payment route.</p><p>Pricing depends on the number of locations, time per check and review requirements.</p>')}</div>`;
}
function assignmentCard(a) {
  return `<article class="panel task"><div class="row"><span class="eyebrow">${e(templates[a.template].name)}</span>${tag(a.used === a.quantity-1 && a.quantity > 1 ? 'Last slot' : a.status)}</div>
  <h2><a href="/assignment/${a.id}">${e(a.title)}</a></h2><p>${e(a.area)} · ${a.minutes} min · Photo and observation</p>
  <p>Due ${date(a.deadline)} · Review within ${a.review_hours}h</p><div class="row task-bottom"><strong>${reward(a.reward,a.asset)}</strong><span>${e(a.route)}</span></div></article>`;
}
async function contribution(d,user,url) {
  const area = (url.searchParams.get('area') || '').slice(0,80);
  const template = url.searchParams.get('template') || '';
  const asset = 'PI';
  const min = Math.min(9999999.99,Math.max(0,Number(url.searchParams.get('min')) || 0));
  const maxMinutes = Math.min(180,Math.max(5,Number(url.searchParams.get('minutes')) || 180));
  const items = await d.feed({area,template,asset,min,maxMinutes});
  const claims = await d.all(`SELECT c.*,a.title,s.id AS submission,s.status AS result
    FROM claims c JOIN assignments a ON a.id=c.assignment LEFT JOIN submissions s ON s.claim=c.id
    WHERE c.contributor=? ORDER BY c.created DESC LIMIT 100`,user.id);
  return heading('Find tasks','Browse available work and check the evidence and payment terms before claiming.')+
  (!user.onboarded ? panel('Set up your coverage area',terms+form('/onboarding',input('area','Where can you work?','placeholder="City or district, country" maxlength="80" required')+'<label class="check"><input type="checkbox" name="safety" value="yes" required> I understand the safety and evidence guidelines.</label>'+submit('Save and continue'))) : '')+
  `<form class="filters" action="/work"><label>Area<input name="area" value="${e(area)}" placeholder="${e(user.area || 'City, district or country')}"></label><label>Task type<select name="template"><option value="">All types</option>${Object.entries(templates).map(([key,value])=>`<option value="${key}" ${key===template?'selected':''}>${value.name}</option>`).join('')}</select></label>
  <label>Minimum reward (Pi)<input name="min" type="number" min="0" step="0.01" value="${e(url.searchParams.get('min'))}"></label><label>Maximum minutes<input name="minutes" type="number" min="5" max="180" value="${e(url.searchParams.get('minutes') || '180')}"></label><button>Filter</button></form>
  ${items.length ? `<div class="grid">${items.map(assignmentCard).join('')}</div>` : '<p class="empty">No available tasks match these filters.</p>'}`+
  panel('Your work',claims.length ? `<ul class="records">${claims.map(c=>`<li><a href="/${c.submission?'submission/'+c.submission:'claim/'+c.id}">${e(c.title)}</a>${tag(c.result || (c.status==='claimed'&&c.expires<=Date.now()?'Expired':c.status))}</li>`).join('')}</ul>` : '<p>No claims yet.</p>');
}
function assignmentForm() {
  return form('/assignments',select('template','Task template',Object.entries(templates).map(([key,value])=>[key,value.name]))+
    input('title','Task title','maxlength="160" required')+input('area','Area, city and country','maxlength="80" required')+
    textarea('brief','Scope and review rubric. Include the location, item and what reviewers should check.',2000)+
    `<div class="field-grid">${input('quantity','Slots','type="number" min="1" max="100" required')}${input('minutes','Minutes per task','type="number" min="5" max="180" required')}${input('review_hours','Review window (hours)','type="number" min="1" max="168" required')}${input('deadline_utc','Deadline (UTC)','type="datetime-local" required')}${input('reward','Pi per accepted task','type="number" min="0.01" max="9999999.99" step="0.01" required')}<input type="hidden" name="asset" value="PI"><input type="hidden" name="route" value="Direct Pi transfer"></div>`+select('price_currency','Currency shown on the shelf label (price checks only)',priceCurrencies,false)+submit('Save draft'));
}
function assignmentRows(rows) {
  return rows.length ? `<ul class="records">${rows.map(a=>`<li><a href="/assignment/${a.id}">${e(a.title)}</a>${tag(a.deadline<=Date.now() && a.status==='published'?'Expired':a.status)}</li>`).join('')}</ul>` : '<p>No assignments yet.</p>';
}
async function operations(d,user,piVerification) {
  const admin = user.role === 'admin';
  const queue = await d.all(`SELECT s.id,s.status,s.created,a.title,
    CASE WHEN p.status='pending' THEN 1 ELSE 0 END AS payment,
    CASE WHEN s.status='accepted' AND a.asset='PI' AND b.submission IS NULL
      AND (p.status IS NULL OR p.status='failed') THEN 1 ELSE 0 END AS bind,
    CASE WHEN q.id IS NULL THEN 0 ELSE 1 END AS appeal,
    EXISTS(SELECT 1 FROM evidence other WHERE other.hash=ev.hash AND other.submission<>ev.submission) AS duplicate
    FROM submissions s JOIN claims c ON c.id=s.claim JOIN assignments a ON a.id=c.assignment
    JOIN evidence ev ON ev.submission=s.id AND ev.version=s.version
    LEFT JOIN settlements p ON p.submission=s.id LEFT JOIN settlement_bindings b ON b.submission=s.id LEFT JOIN disputes q ON q.submission=s.id AND q.resolution IS NULL
    WHERE s.status='submitted' OR q.id IS NOT NULL ${admin?"OR p.status='pending'":''}
    ${admin && piVerification ? "OR (s.status='accepted' AND a.asset='PI' AND b.submission IS NULL AND (p.status IS NULL OR p.status='failed'))" : ''} ORDER BY s.created LIMIT 100`);
  let body = heading(admin?'Pilot operations':'Evidence review','Review the oldest assignments first. Check the item, location clues and readable label. Appeals require a different reviewer.')+
    panel('Review queue',queue.length?`<ul class="records">${queue.map(s=>`<li><a href="/submission/${s.id}">${e(s.title)}</a><span>${tag(s.appeal?'Appeal open':s.payment?'Verify payment':(piVerification && s.bind)?'Confirm wallets':s.status)} ${s.duplicate?tag('Possible duplicate'):''}</span></li>`).join('')}</ul>`:'<p>No items need review.</p>');
  if (admin) {
    const leads = await d.all('SELECT * FROM leads ORDER BY created DESC LIMIT 50');
    const audit = await d.all('SELECT * FROM audit ORDER BY id DESC LIMIT 50');
    const reports = await d.all('SELECT * FROM safety_reports ORDER BY created DESC LIMIT 50');
    body += panel('Assignments',assignmentRows(await d.all("SELECT * FROM assignments ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END,deadline LIMIT 100")))+
      panel('Pilot requests',leads.length?`<ul class="records details">${leads.map(l=>`<li><strong>${e(l.organization)}</strong><span>${e(l.email)}</span><p>${e(l.scope)}</p></li>`).join('')}</ul>`:'<p>No pilot requests yet.</p>')+
      panel('Safety reports',reports.length?`<ul class="records details">${reports.map(r=>`<li><time>${date(r.created)}</time><p>${e(r.report)}</p></li>`).join('')}</ul>`:'<p>No safety reports yet.</p>')+
      panel('Recent audit events',audit.length?`<ul class="records">${audit.map(a=>`<li><span>${e(a.action)} <small>${e(a.entity)}</small></span><time>${date(a.created)}</time></li>`).join('')}</ul>`:'<p>No events yet.</p>');
  }
  return body;
}
async function assignmentPage(d,user,id) {
  const a = await d.assignment(id);
  const owner = a.buyer === user.id;
  const admin = user.role === 'admin';
  const contributor = user.role === 'contributor' && (a.status === 'published' ||
    await d.one('SELECT 1 FROM claims WHERE assignment=? AND contributor=?',id,user.id));
  check(owner || admin || contributor,'Assignment not found.',404);
  const spec = templates[a.template];
  const open = a.status === 'published' && a.deadline>Date.now() && await d.count(id)<a.quantity;
  let body = heading(e(a.title),`${e(a.area)} · ${spec.name}`)+
    `<div class="split">${panel('Task brief',`<p class="preserve">${e(a.brief)}</p><p>${spec.photo}</p>${terms}`)}
    ${panel('Terms',`<dl><div><dt>Reward</dt><dd>${reward(a.reward,a.asset)}</dd></div><div><dt>Payment</dt><dd>${e(a.route)}</dd></div><div><dt>Estimate</dt><dd>${a.minutes} min</dd></div><div><dt>Deadline</dt><dd>${date(a.deadline)}</dd></div><div><dt>Review window</dt><dd>${a.review_hours}h</dd></div></dl>
    ${contributor ? (open && user.onboarded?form('/assignment/'+id+'/claim','<p>Claiming reserves one slot for up to two hours. The buyer pays directly after approval. Scout holds no funds and cannot guarantee payment.</p>'+submit('Confirm and claim')):'<p>Claiming is currently unavailable. Check your setup and available slots.</p>') : tag(a.status)}`)}</div>`;
  if (owner || admin) {
    const results = await d.all(`SELECT s.id,s.status,s.created,c.created AS claimed,p.status AS payment_status FROM claims c
      JOIN submissions s ON s.claim=c.id LEFT JOIN settlements p ON p.submission=s.id WHERE c.assignment=? ORDER BY s.created DESC`,id);
    const accepted = results.filter(r=>r.status==='accepted').length;
    const rejected = results.filter(r=>r.status==='rejected').length;
    body += panel('Batch progress',`<p>${results.length} submitted · ${accepted} accepted · ${rejected} rejected</p><p>Maximum contributor budget: <strong>${reward(a.reward*a.quantity,a.asset)}</strong> across ${a.quantity} slots.</p>
    ${owner && a.status==='draft'?form('/assignment/'+id+'/request',textarea('commitment','Agreed budget and direct settlement reference. Leave out sensitive account details.',500)+submit('Request publication')):''}
    ${admin && a.commitment?`<p>Buyer commitment: ${e(a.commitment)}</p>`:''}
    ${admin && ['pending','paused','published'].includes(a.status)?form('/assignment/'+id+'/'+(a.status==='published'?'pause':'publish'),textarea('note',a.status==='published'?'Reason for pausing':'How did you independently confirm the commitment and approve the task scope?',500)+submit(a.status==='published'?'Pause assignment':'Approve and publish')):''}
    ${admin && a.status==='pending'?form('/assignment/'+id+'/return',textarea('note','Reason for returning this draft',500)+submit('Return to draft')):''}
    ${button('/report/'+id+'.csv','Export paid results','secondary')}`);
    body += panel('Submissions',results.length?`<ul class="records">${results.map(r=>`<li>${admin || r.status==='accepted'?`<a href="/submission/${r.id}">${date(r.created)}</a>`:`<time>${date(r.created)}</time>`}${tag(r.status==='accepted' ? (r.payment_status==='paid'?'Paid · open result':'Accepted · payment due') : r.status)}</li>`).join('')}</ul>`:'<p>No submissions yet.</p>');
  }
  return body;
}
function evidenceForm(assignment,action,previous) {
  const spec = templates[assignment.template];
  return form(action,`<p>${spec.photo}</p>${terms}`+
    (spec.options?select('answer',spec.prompt,spec.options):input('answer',`Displayed price in ${e(assignment.price_currency)} (numbers only)`,'inputmode="decimal" maxlength="100" required'))+
    textarea('notes','Shelf position or public location clues (optional)',600,false)+
    '<label>Evidence photo<input name="photo" type="file" accept="image/jpeg,image/png" capture="environment" required></label><small>JPEG or PNG, up to 5 MB. Scout removes embedded metadata from uploads.</small><img id="preview" class="evidence" alt="Your photo preview" hidden><label class="check"><input type="checkbox" name="privacy" value="yes" required> I checked the observation and photo for private information.</label>'+
    submit(previous?'Send revised evidence':'Submit evidence'),true);
}
async function claimPage(d,user,id) {
  const c = await d.ownedClaim(user,id);
  const a = await d.assignment(c.assignment);
  const s = await d.one('SELECT id FROM submissions WHERE claim=?',id);
  return heading(e(a.title),`${e(a.area)} · ${reward(a.reward,a.asset)}`)+panel('Instructions',`<p class="preserve">${e(a.brief)}</p><p>Reservation ends ${date(c.expires)}.</p>`)+
    (s ? button('/submission/'+s.id,'View submission') : c.status==='claimed' && c.expires>Date.now() ?
      panel('Record your observation',evidenceForm(a,'/claim/'+id+'/submit'))+form('/claim/'+id+'/release',submit('Release reservation')) :
      '<p class="empty">This reservation is no longer active.</p>');
}
function paymentLabel(s) {
  return s.payment_status === 'paid' ? 'Paid' : s.payment_status === 'pending' ? 'Awaiting confirmation' : s.payment_status === 'failed' ? 'Reference rejected' : 'Payment pending';
}
async function submissionPage(d,user,id,piVerification) {
  const record = await d.submission(id);
  const locked = record.buyer === user.id && record.status === 'accepted' && record.payment_status !== 'paid';
  const s = locked ? record : await d.evidenceAccess(user,id);
  const operator = ['reviewer','admin'].includes(user.role);
  const observer = s.contributor === user.id;
  const owner = s.buyer === user.id;
  const base = '/submission/'+id+'/';
  const asset = !locked && await d.one('SELECT hash,fingerprint,object_key IS NOT NULL AS archived,(photo IS NOT NULL OR object_key IS NOT NULL) AND purged_at IS NULL AS retained FROM evidence WHERE submission=? AND version=?',id,s.version);
  const duplicate = asset && await d.one('SELECT 1 FROM evidence WHERE hash=? AND submission<>? LIMIT 1',asset.hash,id);
  const nearMatch = operator && !duplicate && asset?.fingerprint &&
    (await d.all('SELECT fingerprint FROM evidence WHERE submission<>? AND fingerprint IS NOT NULL ORDER BY created DESC LIMIT 500',id))
      .some(row => similar(asset.fingerprint,row.fingerprint));
  const history = !locked && operator ? await d.all('SELECT version,(photo IS NOT NULL OR object_key IS NOT NULL) AND purged_at IS NULL AS retained FROM evidence WHERE submission=? AND version<? ORDER BY version DESC',id,s.version) : [];
  let body = heading(e(s.title),`Submission ${e(s.id)}`);
  if (locked) {
    body += panel('Accepted · awaiting payment','<p>Payment confirmation unlocks the observation, photo and CSV row. A transaction reference alone does not release them.</p>');
  } else body +=
    `<div class="split">${panel('Observation',`<div class="row">${tag(s.dispute?'Appeal open':s.status)}<time>${date(s.created)}</time></div>
    <p><strong>${e(s.answer)}${s.price_currency?' '+e(s.price_currency):''}</strong></p>${s.notes?`<p class="preserve">${e(s.notes)}</p>`:''}
    ${s.reason?`<p>${e(s.reason)}</p>`:''}${s.appeal && (operator || observer)?`<p>Appeal: ${e(s.appeal)}</p>`:''}
    ${operator?`<p>Task area: ${e(s.area)} · First submitted ${Math.max(0,Math.floor((s.created-s.claimed_at)/60000))} min after claim. Location and capture time are unverified.</p><p>Contributor ID: ${e(hash(s.contributor).slice(0,12))}</p><p class="preserve">${e(s.brief)}</p>`:''}
    ${s.status==='submitted'?'<p>A reviewer will check this submission against the task brief.</p>':''}`)}
    ${panel('Supporting photo',`${asset?.retained?`<img class="evidence" src="/evidence/${id}/${s.version}" alt="Submitted evidence for ${e(s.title)}">`:'<p>This photo is no longer available.</p>'}
    ${operator && asset?.retained ? `<p>Evidence storage: ${asset.archived?'Private archive':'Database staging'}</p>`:''}
    ${duplicate&&operator?'<p class="notice">A matching photo was found in another submission. A photo already accepted for another submission cannot be accepted again.</p>':nearMatch?'<p class="notice">Another recent photo has a similar visual fingerprint. Compare the evidence before deciding.</p>':''}
    ${history.filter(h=>h.retained).map(h=>`<p><a href="/evidence/${id}/${h.version}">Open earlier evidence, version ${h.version}</a></p>`).join('')}`)}</div>`;
  if (operator && s.status==='submitted') body += panel('Record a decision',form(base+'review',select('decision','Decision',[['accepted','Accept'],['rejected','Reject'],['clarification','Request clarification']])+select('reason','Reason code',reviewReasons)+textarea('notes','Notes for the contributor (required for clarification)',600,false)+submit('Save decision')));
  if (observer && s.status==='clarification') body += panel('Provide clarification',evidenceForm(s,base+'revise',true));
  if (observer && s.status==='rejected' && !await d.one('SELECT 1 FROM disputes WHERE submission=?',id)) body += panel('Appeal the decision',form(base+'appeal',textarea('reason','What should an independent reviewer reconsider?',600)+submit('Submit appeal')));
  if (operator && s.dispute && s.reviewer!==user.id) body += panel('Resolve appeal',form(base+'resolve',select('decision','Resolution',[['uphold','Uphold the decision'],['reopen','Send back for review']])+textarea('reason','Reason for resolution',600)+submit('Record resolution')));
  if (s.status==='accepted') {
    let details = `<p><strong>${paymentLabel(s)}</strong> · ${reward(s.reward,s.asset)} via ${e(s.route)}</p>`;
    if (s.reference) details += `<p>Provider reference: ${e(s.reference)}</p>`;
    if (s.settlement_network) {
      details += `<p>Required Pi Mainnet transfer memo: <strong>${settlementMemo(id)}</strong>.</p>`;
      if (owner) {
        const binding = await d.one('SELECT payee FROM settlement_bindings WHERE submission=?',id);
        details += `<p>Confirmed recipient wallet: <code class="preserve">${e(binding.payee)}</code></p>`;
      }
    }
    const needsBinding = piVerification && s.asset==='PI' && !s.settlement_network && (!s.payment_status || s.payment_status==='failed');
    if (needsBinding && user.role==='admin') details += form(base+'bind-pi',
      '<p>Check the public wallet addresses with both participants before the buyer sends the transfer.</p>'+
      input('payer','Buyer wallet','maxlength="56" required')+input('payee','Contributor wallet','maxlength="56" required')+
      '<label class="check"><input type="checkbox" name="confirmed" value="yes" required> I confirmed each wallet with its owner.</label>'+submit('Bind wallets'));
    if (needsBinding && owner) details += '<p>Wait for Scout operations to confirm the two wallets and provide a transfer memo.</p>';
    if (owner && !needsBinding && (!s.payment_status || s.payment_status==='failed')) details += form(base+'reference',input('reference','Transaction reference','maxlength="120" required')+submit('Send for reconciliation'));
    if (user.role==='admin' && s.payment_status==='pending' && s.settlement_network && piVerification) {
      details += form(base+'verify-pi',`<input type="hidden" name="reference" value="${e(s.reference)}">`+submit('Verify on Pi Mainnet'));
    }
    if (user.role==='admin' && s.payment_status==='pending') details += form(base+'verify',`<input type="hidden" name="reference" value="${e(s.reference)}">`+
      select('decision','Reconciliation decision',s.settlement_network?[['failed','Reject reference']]:[['paid','Confirm verified payment'],['failed','Reject reference']])+textarea('verification','Provider source, confirmed amount and recipient, or reason for failure. Omit account details.',800)+
      '<label class="check"><input type="checkbox" name="confirmed" value="yes"> I checked the provider record, amount and recipient independently.</label>'+submit('Record reconciliation'));
    body += panel('Direct settlement',details);
  }
  return body;
}
async function earnings(d,user) {
  d.role(user,'contributor');
  const rows = await d.all(`SELECT s.id,a.title,a.asset,a.reward,s.status,p.status AS payment_status,q.id AS dispute
    FROM submissions s JOIN claims c ON c.id=s.claim JOIN assignments a ON a.id=c.assignment
    LEFT JOIN settlements p ON p.submission=s.id LEFT JOIN disputes q ON q.submission=s.id AND q.resolution IS NULL
    WHERE c.contributor=? ORDER BY s.created DESC`,user.id);
  const totals = new Map();
  for (const s of rows) {
    const bucket = s.dispute ? 'Disputed' : s.status==='accepted' ?
      (s.payment_status==='paid' ? 'Paid' : 'Accepted, unpaid') : s.status==='rejected' ? '' : 'Awaiting review';
    if (bucket) {
      const key = bucket+'|'+s.asset;
      totals.set(key,(totals.get(key)||0)+s.reward);
    }
  }
  return heading('Earnings','Payments are made directly by buyers. Verified receipts are marked Paid.')+
    (totals.size?`<div class="grid">${[...totals].map(([key,amount])=>{const [label,asset]=key.split('|');return panel(label,`<p class="amount">${reward(amount,asset)}</p>`);}).join('')}</div>`:'')+
    panel('Submission history',rows.length?`<ul class="records">${rows.map(s=>`<li><a href="/submission/${s.id}">${e(s.title)}</a><span>${s.dispute?'Disputed':s.status==='accepted'?paymentLabel(s):e(statusLabels[s.status])} · ${reward(s.reward,s.asset)}</span></li>`).join('')}</ul>`:'<p>No submissions yet.</p>');
}
export async function csv(d,id) {
  const rows = await d.all(`SELECT a.title,a.area,a.template,s.answer,s.created,a.reward,a.asset,a.price_currency
    FROM submissions s JOIN claims c ON c.id=s.claim JOIN assignments a ON a.id=c.assignment
    JOIN settlements p ON p.submission=s.id AND p.status='paid'
    WHERE a.id=? AND s.status='accepted' ORDER BY s.created`,id);
  const cell = value => {
    const text = String(value ?? '');
    return '"'+(/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/.test(text)?"'":"")+text.replaceAll('"','""')+'"';
  };
  return ['task,area,template,answer,submitted_utc,reward,asset,price_currency',...rows.map(r=>[r.title,r.area,r.template,r.answer,new Date(r.created).toISOString(),(r.reward/100).toFixed(2),r.asset,r.price_currency].map(cell).join(','))].join('\r\n')+'\r\n';
}
export async function render(d,user,url,demo,piVerification=false,piSandbox=false) {
  const path = url.pathname;
  const page = (name,body,options) => layout(name,body,user,demo,options);
  if (path==='/') return page('Local field checks',landing());
  if (path==='/signin') return page('Sign in',signIn(demo,user,piSandbox),{pi:!demo&&!user});
  if (path==='/business') return page('Request a pilot',buyerPage(url.searchParams.get('sent')==='1'));
  if (path==='/safety') return page('Safety and help',heading('Safety and help')+panel('Before you accept a task',terms+'<p>Decline or release a task that asks you to enter restricted areas or collect sensitive information. Contact the pilot operator through your onboarding channel if you need immediate help.</p>')+(user?panel('Report unsafe instructions',url.searchParams.get('sent')==='1'?'<p role="status">Your report was sent to Scout operations.</p>':form('/safety/report',textarea('report','What happened? Include the task title and omit private information.',1200)+submit('Send safety report'))):''));
  if (path==='/privacy') return page('Pilot privacy',heading('Pilot privacy')+panel('What Scout records','<p>Scout records your verified Pi user ID and username, coverage area, task activity and submitted evidence. Photos are resized and metadata is stripped. Scout does not request device location.</p><p>Review staff and the submitting contributor can see evidence. The buyer receives accepted results after confirmed payment. Photos are normally removed after 30 days for closed reviews without open appeals. Audit history, checksums and settlement records remain. Wallet addresses and references may be recorded for verification. Contact the pilot operator through your onboarding channel for questions about access or deletion.</p>'));
  if (path==='/work' && !user) return page('Find tasks',heading('Find tasks','Sign in to check current availability and view assignments.')+button('/signin','Sign in'));
  check(user,'Sign in to continue.',401);
  if (path==='/work') {
    if (user.role==='contributor') return page('Workspace',await contribution(d,user,url));
    if (user.role==='buyer') return page('Buyer workspace',heading('Buyer workspace','Draft a batch and agree on a payment plan before requesting publication.')+
      panel('Your assignments',assignmentRows(await d.all('SELECT * FROM assignments WHERE buyer=? ORDER BY deadline DESC LIMIT 100',user.id)))+
      panel('Create an assignment',assignmentForm()));
    return page('Operations',await operations(d,user,piVerification));
  }
  if (path==='/earnings') return page('Earnings',await earnings(d,user));
  const detail = path.match(/^\/(assignment|claim|submission)\/([\da-f-]{36})$/);
  check(detail,'Page not found.',404);
  const [,entity,id] = detail;
  if (entity==='assignment') return page('Assignment',await assignmentPage(d,user,id));
  if (entity==='claim') return page('Your reservation',await claimPage(d,user,id));
  return page('Evidence and review',await submissionPage(d,user,id,piVerification));
}
export function errorPage(user,demo,status,message) {
  return layout('Request update',heading(status===404?'Page unavailable':'Action needs attention',e(message))+button(user?'/work':'/signin',user?'Return to workspace':'Go to sign in'),user,demo);
}
