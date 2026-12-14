CREATE INDEX media_moderation_manual_decisions ON media_moderation_audit(case_id,account_id,action)
  WHERE action IN ('rejected','restricted') AND command_id IS NOT NULL;
