CREATE TABLE model_memory_account_days (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  utc_day date NOT NULL,
  attempts integer NOT NULL CHECK (attempts > 0),
  PRIMARY KEY (account_id, utc_day)
);

CREATE TABLE model_memory_execution_days (
  utc_day date PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts > 0)
);
