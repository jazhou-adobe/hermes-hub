-- Sparks (sparks spec): ideas the Human writes down in the Command Center and later hands off, as
-- markdown or a ready-to-paste agent command. Never pruned; they ride along in every backup.
CREATE TABLE sparks (
  id TEXT PRIMARY KEY,
  -- One line, 1–200 characters after trimming.
  title TEXT NOT NULL,
  -- Markdown, 0–64 KiB of UTF-8; '' when there is none.
  note TEXT NOT NULL DEFAULT '',
  -- A projects.json root (absolute path), or none.
  project TEXT,
  status TEXT NOT NULL CHECK (status IN ('captured', 'handed_off', 'dropped')),
  captured_at TEXT NOT NULL,
  -- The last change of title, note, project or status.
  updated_at TEXT NOT NULL
);
CREATE INDEX sparks_by_captured ON sparks (captured_at);

-- One immutable row per Handoff: the form copied and the Spark's values at that moment (the snapshot).
CREATE TABLE spark_handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  spark_id TEXT NOT NULL REFERENCES sparks (id),
  at TEXT NOT NULL,
  form TEXT NOT NULL CHECK (form IN ('markdown', 'agent_command')),
  agent TEXT CHECK (agent IN ('claude', 'codex', 'omp')),
  title TEXT NOT NULL,
  note TEXT NOT NULL,
  project TEXT,
  CHECK ((form = 'markdown') = (agent IS NULL))
);
CREATE INDEX spark_handoffs_by_spark ON spark_handoffs (spark_id, at);

-- Search over titles and notes (the list's search box). Kept in step by the Engine on every change
-- to a Spark's title or note, as log_fts is (004_log_fts.sql), not by triggers.
CREATE VIRTUAL TABLE sparks_fts USING fts5(spark_id UNINDEXED, title, note);
