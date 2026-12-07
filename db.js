import { DatabaseSync } from 'node:sqlite';

export function openDatabase(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL,
      area TEXT, onboarded INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY, organization TEXT NOT NULL, email TEXT NOT NULL,
      scope TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS safety_reports (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      report TEXT NOT NULL, created INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assignments (
      id TEXT PRIMARY KEY, buyer TEXT NOT NULL REFERENCES users(id),
      template TEXT NOT NULL, title TEXT NOT NULL, area TEXT NOT NULL,
      brief TEXT NOT NULL, reward INTEGER NOT NULL, asset TEXT NOT NULL,
      route TEXT NOT NULL, quantity INTEGER NOT NULL, minutes INTEGER NOT NULL,
      review_hours INTEGER NOT NULL, deadline INTEGER NOT NULL,
      commitment TEXT, status TEXT NOT NULL DEFAULT 'draft'
    );
    CREATE INDEX IF NOT EXISTS assignment_feed ON assignments(status, deadline, area);
    CREATE TABLE IF NOT EXISTS claims (
      id TEXT PRIMARY KEY, assignment TEXT NOT NULL REFERENCES assignments(id),
      contributor TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL,
      created INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'claimed'
    );
    CREATE INDEX IF NOT EXISTS claim_assignment ON claims(assignment, status, expires);
    CREATE INDEX IF NOT EXISTS claim_contributor ON claims(contributor, status, expires);
    CREATE TABLE IF NOT EXISTS submissions (
      id TEXT PRIMARY KEY, claim TEXT NOT NULL UNIQUE REFERENCES claims(id),
      answer TEXT NOT NULL, notes TEXT NOT NULL, created INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'submitted', version INTEGER NOT NULL DEFAULT 1,
      reviewer TEXT REFERENCES users(id), reason TEXT
    );
    CREATE INDEX IF NOT EXISTS review_queue ON submissions(status, created);
    CREATE TABLE IF NOT EXISTS evidence (
      submission TEXT NOT NULL REFERENCES submissions(id), version INTEGER NOT NULL,
      mime TEXT NOT NULL, hash TEXT NOT NULL, photo BLOB,
      created INTEGER NOT NULL, PRIMARY KEY(submission, version)
    );
    CREATE INDEX IF NOT EXISTS evidence_hash ON evidence(hash);
    CREATE TABLE IF NOT EXISTS settlements (
      submission TEXT PRIMARY KEY REFERENCES submissions(id), buyer TEXT NOT NULL REFERENCES users(id),
      reference TEXT NOT NULL COLLATE NOCASE UNIQUE, status TEXT NOT NULL DEFAULT 'pending',
      verified_by TEXT REFERENCES users(id), verification TEXT, verified_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS disputes (
      id TEXT PRIMARY KEY, submission TEXT NOT NULL REFERENCES submissions(id),
      reason TEXT NOT NULL, created INTEGER NOT NULL, resolution TEXT,
      resolved_by TEXT REFERENCES users(id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS open_dispute ON disputes(submission) WHERE resolution IS NULL;
    CREATE TABLE IF NOT EXISTS audit (
      id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL,
      entity TEXT NOT NULL, detail TEXT, created INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit
      BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
    CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit
      BEGIN SELECT RAISE(ABORT, 'Audit records are append-only'); END;
  `);
  const version = db.prepare('PRAGMA user_version').get().user_version;
  if (version < 2) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE evidence ADD COLUMN fingerprint TEXT;
      ALTER TABLE evidence ADD COLUMN object_key TEXT;
      ALTER TABLE evidence ADD COLUMN purged_at INTEGER;
      CREATE INDEX evidence_pending_storage ON evidence(created) WHERE photo IS NOT NULL;
      CREATE INDEX evidence_fingerprint_recent ON evidence(created) WHERE fingerprint IS NOT NULL;
      CREATE TABLE settlement_bindings (
        submission TEXT PRIMARY KEY REFERENCES submissions(id),
        payer TEXT NOT NULL, payee TEXT NOT NULL, network TEXT NOT NULL,
        minimum_time INTEGER NOT NULL, created INTEGER NOT NULL,
        bound_by TEXT NOT NULL REFERENCES users(id)
      );
      CREATE TABLE settlement_references (
        reference TEXT PRIMARY KEY, submission TEXT NOT NULL REFERENCES submissions(id)
      );
      INSERT INTO settlement_references(reference, submission)
        SELECT lower(reference), submission FROM settlements;
      PRAGMA user_version = 2;
      COMMIT;`);
  }
  if (version < 3) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE assignments ADD COLUMN price_currency TEXT;
      UPDATE assignments SET price_currency='NGN' WHERE template='price';
      PRAGMA user_version = 3;
      COMMIT;`);
  }
  return db;
}
