ALTER TABLE evidence ADD COLUMN fingerprint TEXT;
ALTER TABLE evidence ADD COLUMN object_key TEXT;
ALTER TABLE evidence ADD COLUMN purged_at BIGINT;
CREATE INDEX evidence_pending_storage ON evidence(created) WHERE photo IS NOT NULL;
CREATE INDEX evidence_fingerprint_recent ON evidence(created) WHERE fingerprint IS NOT NULL;

CREATE TABLE settlement_bindings (
  submission TEXT PRIMARY KEY REFERENCES submissions(id),
  payer TEXT NOT NULL, payee TEXT NOT NULL, network TEXT NOT NULL,
  minimum_time BIGINT NOT NULL, created BIGINT NOT NULL,
  bound_by TEXT NOT NULL REFERENCES users(id)
);

CREATE TABLE settlement_references (
  reference TEXT PRIMARY KEY, submission TEXT NOT NULL REFERENCES submissions(id)
);
INSERT INTO settlement_references(reference, submission)
SELECT lower(reference), submission FROM settlements;
