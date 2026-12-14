-- A review has its own decision, commands and audit trail. Never reopen a
-- resolved report, or let removal of its source leave an orphan review.
ALTER TABLE content_reports
  ADD COLUMN appeal_of uuid REFERENCES content_reports(id) ON DELETE CASCADE,
  ADD CONSTRAINT content_reports_distinct_parent CHECK (appeal_of <> id),
  ADD CONSTRAINT content_reports_one_appeal UNIQUE (appeal_of);

ALTER TABLE content_report_commands
  DROP CONSTRAINT content_report_commands_operation_check,
  ADD CONSTRAINT content_report_commands_operation_check
    CHECK (operation IN ('create', 'resolve', 'appeal'));
