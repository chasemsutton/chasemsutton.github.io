-- Run once on a database made before December 22, 2026, then apply schema.sql.
-- Replaces the single Discord webhook and its timer list with the hooks and queues tables.
DROP INDEX IF EXISTS due_jobs;
ALTER TABLE accounts DROP COLUMN webhook;
ALTER TABLE villages DROP COLUMN jobs;
ALTER TABLE villages DROP COLUMN due;
ALTER TABLE villages DROP COLUMN attempts;
