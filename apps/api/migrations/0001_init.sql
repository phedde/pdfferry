CREATE TABLE jobs (
  id             TEXT PRIMARY KEY,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('queued','processing','done','failed','expired')),
  source_format  TEXT NOT NULL,
  options_json   TEXT NOT NULL,
  input_key      TEXT,
  output_key     TEXT,
  input_bytes    INTEGER,
  output_bytes   INTEGER,
  download_name  TEXT,
  error_code     TEXT,
  attempts       INTEGER NOT NULL DEFAULT 0,
  duration_ms    INTEGER,
  country        TEXT,
  locale         TEXT NOT NULL DEFAULT 'en',
  ip_hash        TEXT NOT NULL
);
CREATE INDEX idx_jobs_status_updated ON jobs(status, updated_at);
CREATE INDEX idx_jobs_iphash_created ON jobs(ip_hash, created_at);
