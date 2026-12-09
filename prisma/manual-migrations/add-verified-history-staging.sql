ALTER TABLE legacy_import_batches DROP CONSTRAINT IF EXISTS legacy_import_batches_status_check;
ALTER TABLE legacy_import_batches ADD CONSTRAINT legacy_import_batches_status_check
  CHECK (status IN ('staging', 'staged', 'complete'));
