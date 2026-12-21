// Both the operator console and checkout use this snapshot of play_scan (alias s).
// Scans run every 15 minutes. Allow a short retry window and one settlement lease.
export const playHealthError = `CASE
  WHEN s.last_error ~ '^[A-Z][A-Z_0-9]{1,59}$' THEN s.last_error
  WHEN s.last_error IS NOT NULL THEN 'SCAN_FAILED'
  WHEN s.worker_at IS NULL OR s.worker_at NOT BETWEEN statement_timestamp()-interval '90 seconds' AND statement_timestamp() THEN 'WORKER_STALE'
  WHEN s.through_at IS NULL THEN 'SCAN_PENDING'
  WHEN s.through_at NOT BETWEEN statement_timestamp()-interval '20 minutes' AND statement_timestamp() THEN 'SCAN_STALE'
  WHEN EXISTS (SELECT FROM play_purchases WHERE next_at < statement_timestamp()-interval '2 minutes') THEN 'SETTLEMENT_OVERDUE'
  WHEN EXISTS (SELECT FROM play_purchases
    WHERE order_id IS NOT NULL AND consumed_at IS NULL AND refund_approved_at IS NULL
    AND void_hint IS NULL AND review_resolution IS NULL
    AND (status='review' OR (status='credited' AND attempts>=3 AND last_error IS NOT NULL)))
  THEN 'CONSUMPTION_STALLED'
END`
