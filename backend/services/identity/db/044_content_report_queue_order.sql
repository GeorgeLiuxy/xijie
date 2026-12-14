CREATE INDEX content_reports_work_order
  ON content_reports (state, created_at, id)
  WHERE state IN ('open','reviewing');
CREATE INDEX content_reports_resolution_order
  ON content_reports (resolved_at DESC, id DESC)
  WHERE state='resolved';
