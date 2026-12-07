import { stat } from 'node:fs/promises';
import { openDatabase } from '../db.js';
import { postgresStore } from '../persistence.js';

const tables = [
  'users','leads','safety_reports','assignments','claims','submissions','evidence',
  'settlements','settlement_bindings','settlement_references','disputes','audit',
];
const path = process.argv[2];
if (!path || !process.env.DATABASE_URL) throw new Error('Pass a SQLite backup path and set DATABASE_URL for the empty destination.');
if (!(await stat(path)).isFile()) throw new Error('The SQLite backup must be a file.');
const source = openDatabase(path);
try {
  if (source.prepare('SELECT 1 FROM evidence WHERE object_key IS NOT NULL LIMIT 1').get() &&
      process.env.SCOUT_CONFIRM_SAME_BUCKET !== '1') throw new Error('Archived evidence requires the destination to use the same bucket. Set SCOUT_CONFIRM_SAME_BUCKET=1 after checking.');
  const target = await postgresStore(process.env.DATABASE_URL);
  try {
    const counts = await target.transaction(async () => {
      for (const table of [...tables,'sessions']) {
        if (await target.one(`SELECT 1 FROM ${table} LIMIT 1`)) throw new Error(`Destination is not empty (${table}).`);
      }
      const copied = {};
      for (const table of tables) {
        const statement = source.prepare(`SELECT * FROM ${table}`);
        const columns = statement.columns().map(column=>column.name);
        if (!columns.every(name=>/^[a-z_]+$/.test(name))) throw new Error('Unexpected column name in '+table);
        const values = columns.map(()=>'?').join(',');
        copied[table] = 0;
        for (const row of statement.iterate()) {
          await target.run(`INSERT INTO ${table}(${columns.join(',')}) VALUES(${values})`,
            ...columns.map(name=>row[name] instanceof Uint8Array ? Buffer.from(row[name]) : row[name]));
          copied[table]++;
        }
      }
      await target.one("SELECT setval(pg_get_serial_sequence('audit','id'),COALESCE(max(id),1),max(id) IS NOT NULL) FROM audit");
      return copied;
    });
    console.table(counts);
    console.log('Import complete. Existing users must sign in again.');
  } finally { await target.close(); }
} finally { source.close(); }
