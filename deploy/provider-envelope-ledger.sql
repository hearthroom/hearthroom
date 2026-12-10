CREATE TABLE provider_envelope_control (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  run_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('forward', 'rollback')),
  expires_at INTEGER NOT NULL
);

CREATE TABLE provider_envelope_batches (
  batch_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('forward', 'rollback')),
  row_count INTEGER NOT NULL CHECK (row_count > 0),
  created_at INTEGER NOT NULL
);

CREATE TABLE provider_envelope_ledger (
  run_id TEXT NOT NULL,
  external_id TEXT NOT NULL,
  generation TEXT NOT NULL,
  prior_payload TEXT NOT NULL,
  applied_payload TEXT NOT NULL,
  applied_batch TEXT NOT NULL REFERENCES provider_envelope_batches(batch_id),
  restored_batch TEXT REFERENCES provider_envelope_batches(batch_id),
  PRIMARY KEY (run_id, external_id, generation)
);

CREATE INDEX provider_envelope_pending ON provider_envelope_ledger (run_id, external_id)
  WHERE restored_batch IS NULL;
