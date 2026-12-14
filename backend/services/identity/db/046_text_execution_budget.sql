-- Keep the global spend guard anonymous. Erasing an account must not create
-- fresh capacity for other accounts or identify the erased account.
CREATE TABLE model_text_execution_days (
  utc_day date PRIMARY KEY,
  attempts integer NOT NULL CHECK (attempts > 0)
);

-- Carry forward any text traffic from before the first managed release.
INSERT INTO model_text_execution_days(utc_day, attempts)
SELECT (claimed_at AT TIME ZONE 'UTC')::date, count(*)::int
FROM model_executions
WHERE purpose='text_reply' AND claimed_at >= date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
GROUP BY 1;
