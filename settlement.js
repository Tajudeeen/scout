import { check, InputError } from './domain.js';

const mainnet = 'https://api.mainnet.minepi.com';
export const chainHash = /^[a-f0-9]{64}$/i;
export const piAccount = /^G[A-Z2-7]{55}$/;
export const settlementMemo = id => 'scout-'+id.replaceAll('-','').slice(0,22);

function stroops(value) {
  if (!/^(0|[1-9][0-9]{0,11})(\.[0-9]{1,7})?$/.test(value || '')) return null;
  const [integer,fraction=''] = value.split('.');
  return BigInt(integer)*10_000_000n+BigInt(fraction.padEnd(7,'0'));
}

export function piVerifier(request = fetch) {
  async function read(path) {
    let response;
    try {
      response = await request(mainnet+path,{signal:AbortSignal.timeout(5000),redirect:'error'});
    } catch {
      throw new InputError('Pi Mainnet is temporarily unavailable. The reference is still pending.',503);
    }
    check(response.status!==404,'The reference is not visible on Pi Mainnet yet. Check the hash or retry later.',409);
    check(response.ok,'The Pi provider could not verify this reference. Retry later.',503);
    try { return await response.json(); }
    catch { throw new InputError('The Pi provider returned an unreadable response. Retry later.',503); }
  }
  return async ({id,reference,payer,payee,reward,minimum_time,network}) => {
    check(network==='pi-mainnet' && chainHash.test(reference) && piAccount.test(payer) && piAccount.test(payee),
      'The Pi settlement details are incomplete.',409);
    const tx = await read('/transactions/'+reference);
    check(tx.hash===reference && tx.successful===true && Number.isSafeInteger(tx.ledger) && tx.ledger>0 &&
      Number.isFinite(Date.parse(tx.created_at)) && Date.parse(tx.created_at)>=minimum_time &&
      tx.memo_type==='text' && tx.memo===settlementMemo(id) && tx.operation_count===1,
      'The transaction does not match the recorded task and memo.',409);
    const operations = await read('/transactions/'+reference+'/operations?limit=2');
    const records = operations?._embedded?.records;
    check(Array.isArray(records) && records.length===1,'Scout requires one direct payment operation.',409);
    const [op] = records;
    check(op.transaction_hash===reference && op.transaction_successful===true && op.type==='payment' &&
      op.asset_type==='native' && op.from===payer && op.to===payee && !op.from_muxed && !op.to_muxed &&
      typeof op.amount==='string' && stroops(op.amount)===BigInt(reward)*100_000n,
      'The payment asset, wallets or amount do not match the recorded settlement.',409);
    return `Pi Mainnet ledger ${tx.ledger}; operation ${op.id || '1'}.`;
  };
}
