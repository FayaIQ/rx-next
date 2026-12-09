ALTER TABLE treatment_plans
  ADD COLUMN IF NOT EXISTS diagnoses text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS diagnosis_notes text;
