ALTER TABLE patient_visits ADD COLUMN IF NOT EXISTS examinations text;
ALTER TABLE medicines ADD COLUMN IF NOT EXISTS imported_catalog_entry boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS medicines_doctor_name_id_idx ON medicines (doctor_id, name, id);
