import { AsyncLocalStorage } from 'node:async_hooks';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { openDatabase } from './db.js';

const current = new AsyncLocalStorage();
const workflowLock = 194202609;
const pgTypes = {
  getTypeParser(oid, format) {
    if (oid === 20 && format !== 'binary') return value => {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new RangeError('Database integer exceeds the safe range.');
      return number;
    };
    return pg.types.getTypeParser(oid,format);
  },
};

export function sqliteStore(path) {
  const db = openDatabase(path);
  let tail = Promise.resolve();
  function schedule(fn) {
    const pending = tail.then(fn);
    tail = pending.catch(() => {});
    return pending;
  }
  const execute = fn => current.getStore() === db ? Promise.resolve().then(fn) : schedule(fn);
  return {
    run: (sql,...args) => execute(() => db.prepare(sql).run(...args)),
    one: (sql,...args) => execute(() => db.prepare(sql).get(...args)),
    all: (sql,...args) => execute(() => db.prepare(sql).all(...args)),
    close: () => schedule(() => db.close()),
    transaction: fn => schedule(async () => {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = await current.run(db,fn);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }),
  };
}

export async function postgresStore(url, pool = new pg.Pool({
  connectionString: url, types: pgTypes, connectionTimeoutMillis: 5000,
  statement_timeout: 8000, idle_in_transaction_session_timeout: 35000,
})) {
  pool.on?.('error', error => console.error({event:'postgres_pool_error',code:error.code}));
  async function transaction(fn) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Use one commit lock across app instances until metrics justify per-entity locks.
      await client.query('SELECT pg_advisory_xact_lock($1)',[workflowLock]);
      const result = await current.run(client,fn);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }
  function query(sql,args) {
    const client = current.getStore() || pool;
    let position = 0;
    return client.query(sql.replaceAll('?', () => '$'+(++position)),args);
  }
  try {
    await transaction(async () => {
      const client = current.getStore();
      await client.query('CREATE TABLE IF NOT EXISTS scout_migrations (version INTEGER PRIMARY KEY)');
      for (const version of [1,2,3]) {
        const existing = await client.query('SELECT version FROM scout_migrations WHERE version=$1',[version]);
        if (existing.rows.length) continue;
        const name = String(version).padStart(3,'0');
        await client.query(await readFile(new URL(`./migrations/${name}-postgres.sql`,import.meta.url),'utf8'));
        await client.query('INSERT INTO scout_migrations VALUES($1)',[version]);
      }
    });
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    run: async (sql,...args) => ({changes:(await query(sql,args)).rowCount}),
    one: async (sql,...args) => (await query(sql,args)).rows[0],
    all: async (sql,...args) => (await query(sql,args)).rows,
    close: () => pool.end(),
    transaction,
  };
}
