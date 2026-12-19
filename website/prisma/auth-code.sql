CREATE TABLE IF NOT EXISTS auth_code (
  subject text PRIMARY KEY,
  digest text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  issued timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_code_issued ON auth_code(issued);
