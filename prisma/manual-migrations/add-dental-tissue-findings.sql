CREATE TABLE IF NOT EXISTS dental_tissue_findings (
  chart_id bigint NOT NULL REFERENCES dental_charts(id) ON DELETE CASCADE,
  region varchar(32) NOT NULL,
  diagnoses text[] NOT NULL DEFAULT '{}',
  notes text,
  PRIMARY KEY (chart_id, region)
);
