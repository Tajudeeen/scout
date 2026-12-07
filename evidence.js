import { spawn } from 'node:child_process';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { InputError, check, hash } from './domain.js';

export const maxPhoto = 5 * 1024 * 1024;
const limits = ['-limit','memory','128MiB','-limit','map','128MiB','-limit','disk','0',
  '-limit','area','20MP','-limit','width','6500','-limit','height','6500','-limit','thread','1'];

function transform(raw,args,maxBytes) {
  return new Promise((resolve,reject) => {
    const child = spawn('magick',[...limits,...args],{stdio:['pipe','pipe','ignore'],timeout:7000,killSignal:'SIGKILL'});
    const chunks = [];
    let size = 0;
    child.stdin.on('error',() => {});
    child.stdout.on('data',chunk => {
      size += chunk.length;
      if (size > maxBytes) child.kill('SIGKILL');
      else chunks.push(chunk);
    });
    child.on('error',() => reject(new InputError('Image processing is unavailable. Try again later.',503)));
    child.on('close',code => {
      if (code !== 0 || !size || size > maxBytes) reject(new InputError('This image could not be processed. Try another photo.'));
      else resolve(Buffer.concat(chunks));
    });
    child.stdin.end(raw);
  });
}

export async function normalizeImage(form) {
  check(form.get('privacy') === 'yes','Confirm that you checked the observation and photo for private information.');
  const file = form.get('photo');
  check(file instanceof File && file.size > 0 && file.size <= maxPhoto,'Upload a JPEG or PNG up to 5 MB.');
  const raw = Buffer.from(await file.arrayBuffer());
  const jpeg = raw[0] === 255 && raw[1] === 216 && raw[2] === 255;
  const png = raw.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  check(jpeg || png,'Upload a JPEG or PNG photo.');
  const bytes = await transform(raw,[(jpeg ? 'jpeg:' : 'png:')+'-[0]','-auto-orient','-strip','-resize','1440x1440>',
    '-background','white','-alpha','remove','-quality','82','jpeg:-'],maxPhoto);
  const gray = await transform(bytes,['jpeg:-','-colorspace','Gray','-resize','9x8!','-depth','8','gray:-'],72);
  return {mime:'image/jpeg',bytes,fingerprint:gradientHash(gray)};
}

export function gradientHash(gray) {
  check(gray.length === 72,'The photo could not be fingerprinted.');
  if (Math.max(...gray)-Math.min(...gray)<18) return null;
  let bits = 0n;
  for(let y=0;y<8;y++) for(let x=0;x<8;x++) {
    const i = y*9+x;
    bits = (bits<<1n)|BigInt(gray[i]>gray[i+1]);
  }
  // Uniform gradients have little identifying information.
  const text = bits.toString(16).padStart(16,'0');
  return /^0+$|^f+$/.test(text) ? null : text;
}
export function similar(left,right) {
  if (!left || !right) return false;
  let difference = BigInt('0x'+left)^BigInt('0x'+right);
  for(let distance=0;difference;distance++) {
    if (distance===5) return false;
    difference &= difference-1n;
  }
  return true;
}

export function objectStore(env = process.env) {
  if (!env.SCOUT_S3_BUCKET) return null;
  const endpoint = env.SCOUT_S3_ENDPOINT;
  if (endpoint && new URL(endpoint).protocol !== 'https:') throw new Error('Evidence object storage requires HTTPS.');
  if (!env.SCOUT_S3_REGION) throw new Error('Set SCOUT_S3_REGION for private evidence storage.');
  const client = new S3Client({region:env.SCOUT_S3_REGION,endpoint,forcePathStyle:env.SCOUT_S3_PATH_STYLE==='1',maxAttempts:2});
  function send(command) { return client.send(command,{abortSignal:AbortSignal.timeout(4000)}); }
  return {
    async put(key,bytes,mime,checksum) {
      await send(new PutObjectCommand({Bucket:env.SCOUT_S3_BUCKET,Key:key,Body:bytes,ContentType:mime,
        ChecksumSHA256:Buffer.from(checksum,'hex').toString('base64')}));
    },
    async get(key) {
      const response = await send(new GetObjectCommand({Bucket:env.SCOUT_S3_BUCKET,Key:key}));
      if (!response.Body || !response.ContentLength || response.ContentLength>maxPhoto) {
        response.Body?.destroy?.();
        throw new InputError('The stored photo is temporarily unavailable.',503);
      }
      const chunks = [];
      let received = 0;
      for await (const chunk of response.Body) {
        received += chunk.length;
        if (received>maxPhoto) throw new InputError('The stored photo is temporarily unavailable.',503);
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    },
    async remove(key) { await send(new DeleteObjectCommand({Bucket:env.SCOUT_S3_BUCKET,Key:key})); },
  };
}

function keyFor(row) { return `scout/evidence/${row.submission}/${row.version}-${row.hash}.jpg`; }

export async function archiveEvidence(db,storage,limit=25) {
  if (!storage) throw new Error('Configure private object storage before archiving evidence.');
  const candidates = await db.all('SELECT submission,version FROM evidence WHERE photo IS NOT NULL AND purged_at IS NULL ORDER BY created LIMIT ?',limit);
  let archived = 0;
  for (const item of candidates) {
    await db.transaction(async () => {
      const row = await db.one('SELECT * FROM evidence WHERE submission=? AND version=? AND photo IS NOT NULL AND purged_at IS NULL',item.submission,item.version);
      if (!row) return;
      const key = keyFor(row);
      check(hash(row.photo)===row.hash,'Evidence checksum failed.',503);
      await storage.put(key,row.photo,row.mime,row.hash);
      await db.run('UPDATE evidence SET photo=NULL,object_key=? WHERE submission=? AND version=?',key,row.submission,row.version);
      archived++;
    });
  }
  return archived;
}

export function startEvidenceArchive(db,storage,{intervalMs=30_000,logger=console}={}) {
  if (!storage) throw new Error('Configure a private bucket before enabling automatic evidence archiving.');
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const count = await archiveEvidence(db,storage,5);
      if (count) logger.info({event:'evidence_archived',count});
    } catch (error) {
      logger.warn({event:'evidence_archive_retry',type:error.name});
    } finally {
      running = false;
    }
  }
  const timer = setInterval(tick,intervalMs);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}

export async function loadEvidencePhoto(image,storage) {
  check(image?.photo || image?.object_key,'Photo unavailable.',404);
  check(image.photo || storage,'The stored photo is temporarily unavailable.',503);
  try {
    const bytes = image.photo || await storage.get(image.object_key);
    if (hash(bytes)===image.hash) return bytes;
  } catch {
    // Archived photos may be temporarily unavailable while the provider recovers.
  }
  throw new InputError('The stored photo is temporarily unavailable.',503);
}

export async function purgeEvidence(db,storage,cutoff,now=Date.now(),limit=100) {
  const eligible = `SELECT e.submission,e.version,e.object_key,e.hash FROM evidence e JOIN submissions s ON s.id=e.submission
    LEFT JOIN disputes d ON d.submission=s.id AND d.resolution IS NULL
    WHERE e.created<? AND e.purged_at IS NULL AND (e.photo IS NOT NULL OR e.object_key IS NOT NULL)
      AND s.status IN ('accepted','rejected') AND d.id IS NULL`;
  const candidates = await db.all(eligible+' ORDER BY e.created LIMIT ?',cutoff,limit);
  let removed = 0;
  for (const item of candidates) {
    await db.transaction(async () => {
      const row = await db.one(eligible+' AND e.submission=? AND e.version=?',cutoff,item.submission,item.version);
      if (!row) return;
      if (row.object_key && !storage) throw new Error('Configure the evidence bucket before purging archived photos.');
      // Also queue the deterministic key if a previous PUT succeeded before a DB rollback.
      const key = row.object_key || (storage ? keyFor(row) : null);
      await db.run('UPDATE evidence SET photo=NULL,purged_at=?,object_key=? WHERE submission=? AND version=?',now,key,row.submission,row.version);
      removed++;
    });
  }
  await purgeArchivedObjects(db,storage,limit);
  return removed;
}

async function purgeArchivedObjects(db,storage,limit) {
  const pending = await db.all('SELECT submission,version,object_key FROM evidence WHERE purged_at IS NOT NULL AND object_key IS NOT NULL LIMIT ?',limit);
  for (const item of pending) {
    if (!storage) throw new Error('Configure the evidence bucket before purging archived photos.');
    await storage.remove(item.object_key);
    await db.run('UPDATE evidence SET object_key=NULL WHERE submission=? AND version=? AND purged_at IS NOT NULL',item.submission,item.version);
  }
}
