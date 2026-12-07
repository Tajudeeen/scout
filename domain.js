import { createHash, randomUUID } from 'node:crypto';

export const templates = {
  price: { name: 'Retail price check', prompt: 'Displayed price in NGN (numbers only)', photo: 'Frame the shelf label so the item and price are legible.' },
  stock: { name: 'Stock availability', prompt: 'Stock status', options: ['In stock', 'Out of stock'], photo: 'Show the item on the shelf, or the empty shelf and its product label.' },
  business: { name: 'Public business status', prompt: 'Observed status', options: ['Open', 'Closed', 'Unable to confirm'], photo: 'From a public area, frame the storefront sign without people or plates.' },
};
export const reviewReasons = ['Evidence unreadable', 'Wrong location or item', 'Required detail missing', 'Evidence reused', 'Privacy concern', 'Rubric met'];
export const roles = ['contributor', 'buyer', 'reviewer', 'admin'];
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

export function makeDomain(db, clock = Date.now) {
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function audit(user, action, entity, detail = null) {
    run('INSERT INTO audit(actor,action,entity,detail,created) VALUES(?,?,?,?,?)', user.id, action, entity, detail, clock());
  }
  function role(user, ...allowed) { check(user && allowed.includes(user.role), 'This action requires a different role.', 403); }
  function assignment(id) {
    const row = one('SELECT * FROM assignments WHERE id=?', id);
    check(row, 'Assignment not found.', 404);
    return row;
  }
  function submission(id) {
    const row = one(`SELECT s.*, c.contributor, a.buyer, a.title, a.reward, a.asset, a.route, a.brief, a.template,
      p.status AS payment_status, p.reference, d.id AS dispute, d.reason AS appeal
      FROM submissions s JOIN claims c ON c.id=s.claim JOIN assignments a ON a.id=c.assignment
      LEFT JOIN settlements p ON p.submission=s.id LEFT JOIN disputes d ON d.submission=s.id AND d.resolution IS NULL
      WHERE s.id=?`, id);
    check(row, 'Submission not found.', 404);
    return row;
  }
  function evidenceAccess(user, id) {
    const row = submission(id);
    check(user && (row.contributor === user.id || ['reviewer','admin'].includes(user.role) ||
      (row.buyer === user.id && row.status === 'accepted')), 'Evidence is restricted.', 403);
    return row;
  }
  function draft(user, form) {
    role(user,'buyer');
    const id = randomUUID();
    const template = field(form,'template');
    const asset = field(form,'asset');
    const route = field(form,'route');
    const deadlineText = field(form,'deadline');
    const deadline = Date.parse(deadlineText + '+01:00');
    check(Object.hasOwn(templates, template), 'Choose a task template.');
    check((asset === 'NGN' && route === 'Bank transfer') || (asset === 'PI' && route === 'Direct Pi transfer'), 'Choose a matching asset and payment route.');
    check(/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(deadlineText) && deadline > clock() && deadline <= clock() + 90*day, 'Set a deadline within the next 90 days (Abuja time).');
    const amount = field(form,'reward');
    check(/^\d{1,7}(\.\d{1,2})?$/.test(amount) && Number(amount) > 0, 'Enter a positive reward with up to two decimals.');
    return transaction(() => {
      run(`INSERT INTO assignments (id,buyer,template,title,area,brief,reward,asset,route,quantity,minutes,review_hours,deadline)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`, id,user.id,template,field(form,'title'),field(form,'area',80),
        field(form,'brief',2000),Math.round(Number(amount)*100),asset,route,integer(form,'quantity',1,100),
        integer(form,'minutes',5,180),integer(form,'review_hours',1,168),deadline);
      audit(user,'draft.created',id);
      return id;
    });
  }
  function requestPublication(user,id,form) {
    role(user,'buyer');
    transaction(() => {
      const row = assignment(id);
      check(row.buyer === user.id,'Assignment is restricted.',403);
      check(row.status === 'draft' && row.deadline > clock(),'This draft cannot be sent for approval.',409);
      run("UPDATE assignments SET status='pending',commitment=? WHERE id=?",field(form,'commitment',500),id);
      audit(user,'publication.requested',id);
    });
  }
  function publish(user,id,action,form) {
    role(user,'admin');
    const note = field(form,'note',500);
    transaction(() => {
      const row = assignment(id);
      const from = { publish: ['pending','paused'], pause: ['published'], return: ['pending'] };
      check(Object.hasOwn(from,action) && from[action].includes(row.status),'This action does not match the assignment state.',409);
      if (action === 'publish') check(row.commitment && row.deadline > clock(),'An active deadline and verified commitment are required.');
      const status = { publish:'published',pause:'paused',return:'draft' }[action];
      run('UPDATE assignments SET status=? WHERE id=?',status,id);
      audit(user,'assignment.'+status,id,note);
    });
  }
  function count(id) {
    return one(`SELECT count(*) AS used FROM claims
      WHERE assignment=? AND (status='submitted' OR (status='claimed' AND expires>?))`,id,clock()).used;
  }
  function feed() {
    return all(`SELECT a.*, (SELECT count(*) FROM claims c WHERE c.assignment=a.id AND
      (c.status='submitted' OR (c.status='claimed' AND c.expires>?))) AS used
      FROM assignments a WHERE a.status='published' AND a.deadline>? AND used<a.quantity ORDER BY a.deadline LIMIT 100`,clock(),clock());
  }
  function claim(user,id) {
    role(user,'contributor');
    check(user.onboarded,'Complete the safety and coverage setup first.',403);
    return transaction(() => {
      const a = assignment(id);
      const now = clock();
      check(a.status === 'published' && a.deadline > now && count(id) < a.quantity,'This assignment is unavailable.',409);
      check(!one("SELECT 1 FROM claims WHERE contributor=? AND status='claimed' AND expires>?",user.id,now),'Finish or release your active claim first.',409);
      check(!one(`SELECT 1 FROM claims WHERE contributor=? AND assignment=? AND status='submitted'`,user.id,id),'You already submitted for this assignment.',409);
      check(one('SELECT count(*) AS total FROM claims WHERE contributor=? AND created>?',user.id,now-day).total < 10,'Daily claim limit reached.',429);
      const claimId = randomUUID();
      run('INSERT INTO claims(id,assignment,contributor,expires,created) VALUES(?,?,?,?,?)',claimId,id,user.id,Math.min(a.deadline,now+2*hour),now);
      audit(user,'claim.created',claimId);
      return claimId;
    });
  }
  function ownedClaim(user,id) {
    role(user,'contributor');
    const row = one('SELECT * FROM claims WHERE id=? AND contributor=?',id,user.id);
    check(row,'Claim not found.',404);
    return row;
  }
  function release(user,id) {
    transaction(() => {
      const c = ownedClaim(user,id);
      check(c.status === 'claimed','This claim cannot be released.',409);
      run("UPDATE claims SET status='released' WHERE id=?",id);
      audit(user,'claim.released',id);
    });
  }
  function submit(user,id,form,image,revision = false) {
    role(user,'contributor');
    return transaction(() => {
      const prior = revision ? submission(id) : null;
      if (prior) check(prior.contributor === user.id && prior.status === 'clarification','Clarification is unavailable.',409);
      const c = ownedClaim(user,prior ? prior.claim : id);
      const a = assignment(c.assignment);
      if (!prior) check(c.status === 'claimed' && c.expires > clock(),'This claim expired or was already submitted.',409);
      const answer = field(form,'answer',100);
      const notes = field(form,'notes',600,true);
      const options = templates[a.template].options;
      check(options ? options.includes(answer) : /^\d{1,9}(\.\d{1,2})?$/.test(answer) && Number(answer)>0,'Enter a valid observation.');
      const submissionId = prior?.id ?? randomUUID();
      const version = (prior?.version ?? 0)+1;
      if (prior) {
        run("UPDATE submissions SET answer=?,notes=?,version=?,status='submitted',reason=NULL WHERE id=?",answer,notes,version,submissionId);
      } else {
        run('INSERT INTO submissions(id,claim,answer,notes,created) VALUES(?,?,?,?,?)',submissionId,c.id,answer,notes,clock());
        run("UPDATE claims SET status='submitted' WHERE id=?",c.id);
      }
      run('INSERT INTO evidence VALUES(?,?,?,?,?,?)',submissionId,version,image.mime,hash(image.bytes),image.bytes,clock());
      audit(user,prior ? 'submission.revised' : 'submission.received',submissionId,String(version));
      return submissionId;
    });
  }
  function review(user,id,form) {
    role(user,'reviewer','admin');
    const decision = field(form,'decision');
    const reason = field(form,'reason');
    const notes = field(form,'notes',600,true);
    check(['accepted','rejected','clarification'].includes(decision) && reviewReasons.includes(reason),'Choose a valid decision and reason.');
    check((decision === 'accepted') === (reason === 'Rubric met') && (decision !== 'clarification' || notes),'Match the reason to the decision and describe any requested clarification.');
    transaction(() => {
      const row = submission(id);
      check(![row.buyer,row.contributor].includes(user.id),'A participant cannot review their own task.',403);
      check(row.status === 'submitted' && !row.dispute,'This submission is no longer awaiting review.',409);
      run('UPDATE submissions SET status=?,reason=?,reviewer=? WHERE id=?',decision,[reason,notes].filter(Boolean).join(' — '),user.id,id);
      audit(user,'review.'+decision,id,JSON.stringify({version:row.version,reason,notes}));
    });
  }
  function appeal(user,id,form) {
    role(user,'contributor');
    transaction(() => {
      const row = submission(id);
      check(row.contributor === user.id && row.status === 'rejected' && !one('SELECT 1 FROM disputes WHERE submission=?',id),'This submission is not eligible for an appeal.',409);
      const dispute = randomUUID();
      run('INSERT INTO disputes(id,submission,reason,created) VALUES(?,?,?,?)',dispute,id,field(form,'reason',600),clock());
      audit(user,'appeal.opened',id,dispute);
    });
  }
  function resolve(user,id,form) {
    role(user,'admin','reviewer');
    const decision = field(form,'decision');
    const reason = field(form,'reason',600);
    check(['uphold','reopen'].includes(decision),'Choose a resolution.');
    transaction(() => {
      const row = submission(id);
      check(row.dispute && ![row.reviewer,row.buyer,row.contributor].includes(user.id),'An independent reviewer must resolve this appeal.',403);
      run('UPDATE disputes SET resolution=?,resolved_by=? WHERE id=?',decision+': '+reason,user.id,row.dispute);
      if (decision === 'reopen') run("UPDATE submissions SET status='submitted',reason=NULL WHERE id=?",id);
      else run('UPDATE submissions SET reason=? WHERE id=?',row.reason+' · Appeal upheld: '+reason,id);
      audit(user,'appeal.'+decision,id,reason);
    });
  }
  function reference(user,id,form) {
    role(user,'buyer');
    const ref = field(form,'reference',120);
    check(/^[A-Za-z0-9._:-]{6,120}$/.test(ref),'Enter a provider transaction reference.');
    transaction(() => {
      const row = submission(id);
      check(row.buyer === user.id,'This settlement is restricted.',403);
      check(row.status === 'accepted','The submission must be accepted first.',409);
      if (row.payment_status === 'pending' && row.reference === ref) return;
      check(!row.payment_status || row.payment_status === 'failed','A reference is already recorded.',409);
      check(!one("SELECT 1 FROM settlements WHERE reference=? COLLATE NOCASE",ref),'That reference has already been used.',409);
      run(`INSERT INTO settlements(submission,buyer,reference) VALUES(?,?,?)
        ON CONFLICT(submission) DO UPDATE SET reference=excluded.reference,status='pending',
        verified_at=NULL,verified_by=NULL,verification=NULL`,id,user.id,ref);
      audit(user,'settlement.reference',id,ref);
    });
  }
  function verify(user,id,form) {
    role(user,'admin');
    const decision = field(form,'decision');
    const verification = field(form,'verification',800);
    const reviewedReference = field(form,'reference',120);
    check(['paid','failed'].includes(decision),'Choose a reconciliation decision.');
    if (decision === 'paid') check(form.get('confirmed') === 'yes','Confirm that you checked the provider record, amount and recipient.');
    transaction(() => {
      const row = submission(id);
      check(row.buyer !== user.id && row.contributor !== user.id,'Reconciliation requires independent finance review.',403);
      check(row.payment_status === 'pending' && row.reference === reviewedReference,'This reference is no longer awaiting verification.',409);
      run('UPDATE settlements SET status=?,verified_by=?,verification=?,verified_at=? WHERE submission=?',decision,user.id,verification,clock(),id);
      audit(user,'settlement.'+decision,id,verification);
    });
  }
  return {run,one,all,transaction,audit,role,assignment,submission,evidenceAccess,draft,requestPublication,publish,count,feed,claim,release,ownedClaim,submit,review,appeal,resolve,reference,verify};
}
