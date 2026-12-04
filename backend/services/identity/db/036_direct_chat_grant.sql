-- A distinct stored decision keeps older identity readers from treating a
-- chat-only grant as permission for background processing during rollout.
ALTER TABLE consent_events DROP CONSTRAINT consent_events_check;
ALTER TABLE consent_events ADD CONSTRAINT consent_events_direct_chat_decision CHECK (
  (purpose = 'privacy_notice' AND decision = 'acknowledge')
  OR (purpose <> 'privacy_notice' AND decision IN ('grant', 'revoke'))
  OR (purpose = 'ai_text_processing' AND decision = 'grant_direct_chat')
);
ALTER TABLE consent_events DROP CONSTRAINT consent_events_ai_notice_binding;
ALTER TABLE consent_events ADD CONSTRAINT consent_events_ai_notice_binding CHECK (CASE
  WHEN purpose NOT IN ('privacy_notice', 'private_story_storage') AND decision IN ('grant', 'grant_direct_chat')
    THEN notice_authorization_version IS NOT NULL AND notice_authorization_version > 0
  WHEN purpose = 'private_story_storage' AND decision = 'grant'
    THEN notice_authorization_version IS NULL OR notice_authorization_version > 0
  ELSE notice_authorization_version IS NULL END
);
