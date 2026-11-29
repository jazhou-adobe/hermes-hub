-- Design Reviews (design-review spec, revision-contents spec). A Revision is a Round; these tables
-- hold what outlives one Round: the Design Review record, each Revision's document and token, and
-- the manifest of the Contents the Hub copied into contents/sha256/.
CREATE TABLE design_reviews (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('in_review', 'open', 'approved', 'rejected', 'closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE revisions (
  round_id TEXT PRIMARY KEY REFERENCES rounds (id),
  design_review_id TEXT NOT NULL REFERENCES design_reviews (id),
  n INTEGER NOT NULL,
  -- The submitted hermes.round/v2 document, as received (supersedes removed).
  document TEXT NOT NULL,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('file', 'image', 'bundle', 'screenshots', 'dev_server')),
  -- The absolute path or URL the Hub read at submit.
  source TEXT NOT NULL,
  -- 128 random bits, base64url: the /r/<token>/ path. Reachable only through /cc/* responses.
  token TEXT NOT NULL UNIQUE,
  warnings TEXT NOT NULL DEFAULT '[]',
  total_bytes INTEGER NOT NULL,
  file_count INTEGER NOT NULL,
  got_approve INTEGER NOT NULL DEFAULT 0,
  pruned_at TEXT
);
CREATE INDEX revisions_by_review ON revisions (design_review_id, n);

-- One row per stored file: its path relative to the source ("/"-separated), hash and type.
CREATE TABLE revision_files (
  round_id TEXT NOT NULL REFERENCES revisions (round_id),
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  PRIMARY KEY (round_id, path)
);
