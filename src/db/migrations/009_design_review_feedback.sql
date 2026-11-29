-- Comments and the persisted page × state Verdict (design-review spec: Feedback). Both outlive any
-- one Revision; the Human's unsent new Comments, Reopens and Withdrawals live on the Design Review
-- itself (Drafts), so they survive dismiss, redirect, cancel, Supersede, Close and the gap between
-- Revisions.
ALTER TABLE design_reviews ADD COLUMN comment_drafts TEXT NOT NULL DEFAULT '{"new":[],"resolve":[],"reopen":[],"withdraw":[]}';

-- id is c1, c2, … per Design Review, in sequence, assigned at Send.
CREATE TABLE comments (
  id TEXT NOT NULL,
  design_review_id TEXT NOT NULL REFERENCES design_reviews (id),
  page TEXT NOT NULL,
  state TEXT NOT NULL,
  variant TEXT,
  -- The first thread entry's text; fixed after Send.
  text TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'declined', 'withdrawn')),
  created_revision INTEGER NOT NULL,
  viewport INTEGER NOT NULL CHECK (viewport IN (1440, 834, 390)),
  theme TEXT NOT NULL CHECK (theme IN ('light', 'dark')),
  hmr_generation INTEGER,
  PRIMARY KEY (design_review_id, id)
);

-- One row per entry in a Comment's thread, oldest first (by rowid).
CREATE TABLE comment_thread (
  design_review_id TEXT NOT NULL,
  comment_id TEXT NOT NULL,
  by TEXT NOT NULL CHECK (by IN ('human', 'agent')),
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('comment', 'resolved', 'declined', 'reply', 'reopened', 'withdrawn')),
  text TEXT NOT NULL,
  FOREIGN KEY (design_review_id, comment_id) REFERENCES comments (design_review_id, id)
);
CREATE INDEX comment_thread_by_comment ON comment_thread (design_review_id, comment_id);

-- The Verdict for one page × state, carried forward Revision to Revision until the Agent lists it
-- in `changed`. verdict_revision is the Revision it was given on (a carried Verdict keeps pointing
-- there).
CREATE TABLE scopes (
  design_review_id TEXT NOT NULL REFERENCES design_reviews (id),
  page TEXT NOT NULL,
  state TEXT NOT NULL,
  verdict TEXT CHECK (verdict IN ('approve', 'reject')),
  verdict_revision INTEGER,
  PRIMARY KEY (design_review_id, page, state)
);
