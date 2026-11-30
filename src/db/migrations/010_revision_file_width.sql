-- An image's pixel width, read from its header at ingest (design-review-viewer spec: Screenshots):
-- the viewer offers only the viewport preset nearest to it. Null for anything else, and for files
-- stored before this migration.
ALTER TABLE revision_files ADD COLUMN width INTEGER;
