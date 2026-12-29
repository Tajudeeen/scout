import { createHash, randomUUID } from 'node:crypto';

export const templates = {
  price: { name: 'Retail price check', prompt: 'Displayed price (numbers only)', photo: 'Frame the shelf label so the item and price are legible.' },
  stock: { name: 'Stock availability', prompt: 'Stock status', options: ['In stock', 'Out of stock'], photo: 'Show the item on the shelf, or the empty shelf and its product label.' },
  business: { name: 'Public business status', prompt: 'Observed status', options: ['Open', 'Closed', 'Unable to confirm'], photo: 'From a public area, frame the storefront sign without people or plates.' },
};
export const priceCurrencies = Intl.supportedValuesOf('currency')
  .filter(code => !code.startsWith('X') || ['XAF','XCD','XCG','XOF','XPF'].includes(code));
export const reviewReasons = ['Evidence unreadable', 'Wrong location or item', 'Required detail missing', 'Evidence reused', 'Privacy concern', 'Rubric met'];
export const roles = ['contributor', 'buyer', 'reviewer', 'admin'];
function requirePi(row) {
  check(row.asset==='PI' && row.route==='Direct Pi transfer','Legacy tasks are read-only. Create a Pi assignment.',409);
}
export class InputError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
export function check(condition, message, status) {
  if (!condition) throw new InputError(message, status);
}
export function field(form, name, limit = 160, optional = false) {
  const value = form.get(name);
  if (optional && value == null) return '';
  check(typeof value === 'string' && value.trim().length <= limit && (optional || value.trim()), `Check the ${name.replaceAll('_', ' ')} field.`);
  return value.trim();
}
export function integer(form, name, min, max) {
  const value = field(form, name);
  const number = Number(value);
  check(/^\d+$/.test(value) && Number.isSafeInteger(number) && number >= min && number <= max, `${name.replaceAll('_', ' ')} must be between ${min} and ${max}.`);
  return number;
}
export const hash = value => createHash('sha256').update(value).digest('hex');
export const day = 86_400_000;
export const hour = day / 24;

export function makeDomain(db, clock = Date.now, settlement = null) {
  const {run,one,all,transaction} = db;
  async function audit(user, action, entity, detail = null) {
    await run('INSERT INTO audit(actor,action,entity,detail,created) VALUES(?,?,?,?,?)', user.id, action, entity, detail, clock());
  }
  function role(user, ...allowed) { check(user && allowed.includes(user.role), 'This action requires a different role.', 403); }
  async function assignment(id) {
    const row = await one('SELECT * FROM assignments WHERE id=?', id);
    check(row, 'Assignment not found.', 404);
    return row;
  }
  async function submission(id) {
    const row = await one(`SELECT s.*, c.contributor, c.created AS claimed_at, a.area, a.buyer, a.title, a.reward, a.asset, a.route, a.brief, a.template, a.price_currency,
      p.status AS payment_status, p.reference, d.id AS dispute, d.reason AS appeal, b.network AS settlement_network
      FROM submissions s JOIN claims c ON c.id=s.claim JOIN assignments a ON a.id=c.assignment
      LEFT JOIN settlements p ON p.submission=s.id LEFT JOIN settlement_bindings b ON b.submission=s.id LEFT JOIN disputes d ON d.submission=s.id AND d.resolution IS NULL
      WHERE s.id=?`, id);
    check(row, 'Submission not found.', 404);
    return row;
  }
  async function evidenceAccess(user, id) {
    const row = await submission(id);
    check(user && (row.contributor === user.id || (user.id !== row.buyer && ['reviewer','admin'].includes(user.role)) ||
      (row.buyer === user.id && row.status === 'accepted' && row.payment_status === 'paid')), 'Evidence is restricted.', 403);
    return row;
  }
  async function draft(user, form) {
    role(user,'buyer');
    const id = randomUUID();
    const template = field(form,'template');
    const asset = field(form,'asset');
    const route = field(form,'route');
    const legacy = !form.has('deadline_utc');
    const deadlineText = field(form,legacy?'deadline':'deadline_utc');
    const wallTime = Date.parse(deadlineText+'Z');
    const deadline = legacy ? wallTime-hour : wallTime;
    check(Object.hasOwn(templates,template),'Choose a task template.');
    const currency = template==='price' ? (legacy ? 'NGN' : field(form,'price_currency',3)) : null;
    check(!currency || priceCurrencies.includes(currency),'Choose the currency shown on the price label.');
    check(asset==='PI' && route==='Direct Pi transfer','Scout rewards must be paid in Pi.');
    check(Number.isFinite(wallTime) && new Date(wallTime).toISOString().slice(0,16)===deadlineText &&
      deadline > clock() && deadline <= clock()+90*day,'Set a valid UTC deadline within the next 90 days.');
    const amount = field(form,'reward');
    check(/^\d{1,7}(\.\d{1,2})?$/.test(amount) && Number(amount)>0,
      'Enter a positive reward with the correct decimal precision for its currency.');
    return transaction(async () => {
      await run(`INSERT INTO assignments (id,buyer,template,title,area,brief,reward,asset,route,quantity,minutes,review_hours,deadline,price_currency)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id,user.id,template,field(form,'title'),field(form,'area',80),
        field(form,'brief',2000),Math.round(Number(amount)*100),asset,route,integer(form,'quantity',1,100),
        integer(form,'minutes',5,180),integer(form,'review_hours',1,168),deadline,currency);
      await audit(user,'draft.created',id);
      return id;
    });
  }
  async function requestPublication(user,id,form) {
    role(user,'buyer');
    return transaction(async () => {
      const row = await assignment(id);
      check(row.buyer === user.id,'Assignment is restricted.',403);
      requirePi(row);
      check(row.status === 'draft' && row.deadline > clock(),'This draft cannot be sent for approval.',409);
      await run("UPDATE assignments SET status='pending',commitment=? WHERE id=?",field(form,'commitment',500),id);
      await audit(user,'publication.requested',id);
    });
  }
  async function publish(user,id,action,form) {
    role(user,'admin');
    const note = field(form,'note',500);
    return transaction(async () => {
      const row = await assignment(id);
      const from = { publish: ['pending','paused'], pause: ['published'], return: ['pending'] };
      check(Object.hasOwn(from,action) && from[action].includes(row.status),'This action does not match the assignment state.',409);
      if (action === 'publish') requirePi(row);
      if (action === 'publish') check(row.commitment && row.deadline > clock(),'An active deadline and verified commitment are required.');
      const status = { publish:'published',pause:'paused',return:'draft' }[action];
      await run('UPDATE assignments SET status=? WHERE id=?',status,id);
      await audit(user,'assignment.'+status,id,note);
    });
  }
  async function count(id) {
    return (await one(`SELECT count(*) AS used FROM claims
      WHERE assignment=? AND (status='submitted' OR (status='claimed' AND expires>?))`,id,clock())).used;
  }
  async function feed({area='',template='',asset='',min=0,maxMinutes=180} = {}) {
    const pattern = '%'+area.replace(/[!%_]/g,character=>'!'+character)+'%';
    return all(`SELECT * FROM (SELECT a.*, (SELECT count(*) FROM claims c WHERE c.assignment=a.id AND
      (c.status='submitted' OR (c.status='claimed' AND c.expires>?))) AS used
      FROM assignments a WHERE a.status='published' AND a.asset='PI' AND a.route='Direct Pi transfer' AND a.deadline>?
        AND lower(a.area) LIKE lower(?) ESCAPE '!'
        AND (?='' OR a.template=?) AND (?='' OR a.asset=?)
        AND a.reward>=? AND a.minutes<=?) available WHERE used<quantity ORDER BY deadline LIMIT 100`,
      clock(),clock(),pattern,template,template,asset,asset,asset ? Math.round(min*100) : 0,maxMinutes);
  }
  async function claim(user,id) {
    role(user,'contributor');
    check(user.onboarded,'Complete the safety and coverage setup first.',403);
    return transaction(async () => {
      const a = await assignment(id);
      requirePi(a);
      const now = clock();
      check(a.status === 'published' && a.deadline > now && await count(id) < a.quantity,'This assignment is unavailable.',409);
      check(!await one("SELECT 1 FROM claims WHERE contributor=? AND status='claimed' AND expires>?",user.id,now),'Finish or release your active claim first.',409);
      check(!await one(`SELECT 1 FROM claims WHERE contributor=? AND assignment=? AND status='submitted'`,user.id,id),'You already submitted for this assignment.',409);
      check((await one('SELECT count(*) AS total FROM claims WHERE contributor=? AND created>?',user.id,now-day)).total < 10,'Daily claim limit reached.',429);
      const claimId = randomUUID();
      await run('INSERT INTO claims(id,assignment,contributor,expires,created) VALUES(?,?,?,?,?)',claimId,id,user.id,Math.min(a.deadline,now+2*hour),now);
      await audit(user,'claim.created',claimId);
      return claimId;
    });
  }
  async function ownedClaim(user,id) {
    role(user,'contributor');
    const row = await one('SELECT * FROM claims WHERE id=? AND contributor=?',id,user.id);
    check(row,'Claim not found.',404);
    return row;
  }
  async function release(user,id) {
    return transaction(async () => {
      const c = await ownedClaim(user,id);
      check(c.status === 'claimed','This claim cannot be released.',409);
      await run("UPDATE claims SET status='released' WHERE id=?",id);
      await audit(user,'claim.released',id);
    });
  }
  async function submit(user,id,form,image,revision = false) {
    role(user,'contributor');
    return transaction(async () => {
      const prior = revision ? await submission(id) : null;
      if (prior) check(prior.contributor === user.id && prior.status === 'clarification','Clarification is unavailable.',409);
      const c = await ownedClaim(user,prior ? prior.claim : id);
      const a = await assignment(c.assignment);
      requirePi(a);
      if (!prior) check(c.status === 'claimed' && c.expires > clock(),'This claim expired or was already submitted.',409);
      const answer = field(form,'answer',100);
      const notes = field(form,'notes',600,true);
      const options = templates[a.template].options;
      check(options ? options.includes(answer) : /^\d{1,9}(\.\d{1,4})?$/.test(answer) && Number(answer)>0,'Enter a valid observation.');
      const submissionId = prior?.id ?? randomUUID();
      const version = (prior?.version ?? 0)+1;
      if (prior) {
        await run("UPDATE submissions SET answer=?,notes=?,version=?,status='submitted',reason=NULL WHERE id=?",answer,notes,version,submissionId);
      } else {
        await run('INSERT INTO submissions(id,claim,answer,notes,created) VALUES(?,?,?,?,?)',submissionId,c.id,answer,notes,clock());
        await run("UPDATE claims SET status='submitted' WHERE id=?",c.id);
      }
      await run('INSERT INTO evidence(submission,version,mime,hash,photo,created,fingerprint) VALUES(?,?,?,?,?,?,?)',submissionId,version,image.mime,hash(image.bytes),image.bytes,clock(),image.fingerprint ?? null);
      await audit(user,prior ? 'submission.revised' : 'submission.received',submissionId,String(version));
      return submissionId;
    });
  }
  async function review(user,id,form) {
    role(user,'reviewer','admin');
    const decision = field(form,'decision');
    const reason = field(form,'reason');
    const notes = field(form,'notes',600,true);
    check(['accepted','rejected','clarification'].includes(decision) && reviewReasons.includes(reason),'Choose a valid decision and reason.');
    check((decision === 'accepted') === (reason === 'Rubric met') && (decision !== 'clarification' || notes),'Match the reason to the decision and describe any requested clarification.');
    return transaction(async () => {
      const row = await submission(id);
      check(![row.buyer,row.contributor].includes(user.id),'A participant cannot review their own task.',403);
      check(row.status === 'submitted' && !row.dispute,'This submission is no longer awaiting review.',409);
      if (decision === 'accepted') {
        const reused = await one(`SELECT 1 FROM evidence current_photo
          JOIN evidence other ON other.hash=current_photo.hash AND other.submission<>current_photo.submission
          JOIN submissions previous ON previous.id=other.submission AND previous.version=other.version
          WHERE current_photo.submission=? AND current_photo.version=? AND previous.status='accepted' LIMIT 1`,id,row.version);
        check(!reused,'This photo already supports an accepted result. Request a fresh photo or reject the submission.',409);
      }
      await run('UPDATE submissions SET status=?,reason=?,reviewer=? WHERE id=?',decision,[reason,notes].filter(Boolean).join(' — '),user.id,id);
      await audit(user,'review.'+decision,id,JSON.stringify({version:row.version,reason,notes}));
    });
  }
  async function appeal(user,id,form) {
    role(user,'contributor');
    return transaction(async () => {
      const row = await submission(id);
      check(row.contributor === user.id && row.status === 'rejected' && !await one('SELECT 1 FROM disputes WHERE submission=?',id),'This submission is not eligible for an appeal.',409);
      const dispute = randomUUID();
      await run('INSERT INTO disputes(id,submission,reason,created) VALUES(?,?,?,?)',dispute,id,field(form,'reason',600),clock());
      await audit(user,'appeal.opened',id,dispute);
    });
  }
  async function resolve(user,id,form) {
    role(user,'admin','reviewer');
    const decision = field(form,'decision');
    const reason = field(form,'reason',600);
    check(['uphold','reopen'].includes(decision),'Choose a resolution.');
    return transaction(async () => {
      const row = await submission(id);
      check(row.dispute && ![row.reviewer,row.buyer,row.contributor].includes(user.id),'An independent reviewer must resolve this appeal.',403);
      await run('UPDATE disputes SET resolution=?,resolved_by=? WHERE id=?',decision+': '+reason,user.id,row.dispute);
      if (decision === 'reopen') await run("UPDATE submissions SET status='submitted',reason=NULL WHERE id=?",id);
      else await run('UPDATE submissions SET reason=? WHERE id=?',row.reason+' · Appeal upheld: '+reason,id);
      await audit(user,'appeal.'+decision,id,reason);
    });
  }
  async function reference(user,id,form) {
    role(user,'buyer');
    let ref = field(form,'reference',120);
    check(/^[A-Za-z0-9._:-]{6,120}$/.test(ref),'Enter a provider transaction reference.');
    return transaction(async () => {
      const row = await submission(id);
      requirePi(row);
      check(row.buyer === user.id,'This settlement is restricted.',403);
      check(row.status === 'accepted','The submission must be accepted first.',409);
      if (row.settlement_network || (settlement && row.asset==='PI')) {
        check(row.settlement_network && /^[a-f0-9]{64}$/i.test(ref),'Use the transaction hash for the bound Pi payment.',409);
        ref = ref.toLowerCase();
      }
      if (row.payment_status === 'pending' && row.reference === ref) return;
      check(!row.payment_status || row.payment_status === 'failed','A reference is already recorded.',409);
      check(!await one("SELECT 1 FROM settlement_references WHERE reference=?",ref.toLowerCase()),'That reference has already been used.',409);
      await run('INSERT INTO settlement_references VALUES(?,?)',ref.toLowerCase(),id);
      await run(`INSERT INTO settlements(submission,buyer,reference) VALUES(?,?,?)
        ON CONFLICT(submission) DO UPDATE SET reference=excluded.reference,status='pending',
        verified_at=NULL,verified_by=NULL,verification=NULL`,id,user.id,ref);
      await audit(user,'settlement.reference',id,ref);
    });
  }
  async function verify(user,id,form) {
    role(user,'admin');
    const decision = field(form,'decision');
    const verification = field(form,'verification',800);
    const reviewedReference = field(form,'reference',120);
    check(['paid','failed'].includes(decision),'Choose a reconciliation decision.');
    if (decision === 'paid') check(form.get('confirmed') === 'yes','Confirm that you checked the provider record, amount and recipient.');
    return transaction(async () => {
      const row = await submission(id);
      requirePi(row);
      check(row.buyer !== user.id && row.contributor !== user.id,'Reconciliation requires independent finance review.',403);
      check(decision !== 'paid' || !row.settlement_network,'Use the Pi Mainnet verifier for this bound payment.',409);
      check(row.payment_status === 'pending' && row.reference === reviewedReference,'This reference is no longer awaiting verification.',409);
      await run('UPDATE settlements SET status=?,verified_by=?,verification=?,verified_at=? WHERE submission=?',decision,user.id,verification,clock(),id);
      await audit(user,'settlement.'+decision,id,verification);
    });
  }
  async function bindPi(user,id,form) {
    role(user,'admin');
    check(settlement,'Pi Mainnet verification is disabled.',503);
    const payer = field(form,'payer',56);
    const payee = field(form,'payee',56);
    check(form.get('confirmed')==='yes' && payer!==payee && settlement.piAccount.test(payer) && settlement.piAccount.test(payee),
      'Confirm the two distinct Pi Mainnet wallets with the buyer and contributor.');
    return transaction(async () => {
      const row = await submission(id);
      check(row.status==='accepted' && row.asset==='PI' && (!row.payment_status || row.payment_status==='failed') && !row.settlement_network,
        'Wallets can only be bound once, before a new reference for accepted Pi work.',409);
      const now = clock();
      await run('INSERT INTO settlement_bindings VALUES(?,?,?,?,?,?,?)',id,payer,payee,'pi-mainnet',Math.floor(now/1000)*1000,now,user.id);
      await audit(user,'settlement.pi_bound',id);
    });
  }
  async function verifyPi(user,id,form) {
    role(user,'admin');
    check(settlement,'Pi Mainnet verification is disabled.',503);
    const reference = field(form,'reference',64);
    function pending(row) {
      check(row?.status==='accepted' && row.payment_status==='pending' && row.reference===reference &&
        row.network==='pi-mainnet','This Pi reference is no longer awaiting verification.',409);
    }
    async function details() {
      const row = await submission(id);
      const binding = await one('SELECT payer,payee,minimum_time,network FROM settlement_bindings WHERE submission=?',id);
      return {...row,...binding};
    }
    const row = await details();
    pending(row);
    const proof = await settlement.verify({...row,reference});
    return transaction(async () => {
      pending(await details());
      await run("UPDATE settlements SET status='paid',verified_by=?,verification=?,verified_at=? WHERE submission=?",user.id,proof,clock(),id);
      await audit(user,'settlement.pi_verified',id,proof);
    });
  }
  return {run,one,all,transaction,audit,role,assignment,submission,evidenceAccess,draft,requestPublication,publish,count,feed,claim,release,ownedClaim,submit,review,appeal,resolve,reference,verify,bindPi,verifyPi};
}
