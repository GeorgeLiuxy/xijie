-- Run only in the migrated Identity database, as the table owner.
-- The existing Identity API and rights worker share xijie_identity_app.
-- These grants cover data rights only. The dedicated pg-boss schema must
-- already belong to that non-superuser role. Verify with rights-ready.mjs check-db.
BEGIN;
GRANT USAGE ON SCHEMA public TO xijie_identity_app;
GRANT SELECT, INSERT, UPDATE ON public.data_requests TO xijie_identity_app;
GRANT SELECT, INSERT ON public.data_request_receipts, public.data_rights_commands TO xijie_identity_app;
GRANT INSERT ON public.outbox_events TO xijie_identity_app;
GRANT SELECT, INSERT, DELETE ON public.data_exports, public.data_export_grants TO xijie_identity_app;
GRANT SELECT, UPDATE ON public.accounts, public.auth_identities, public.auth_attempts,
  public.app_sessions TO xijie_identity_app;
-- FOR UPDATE in withLockedSession requires UPDATE on at least one column.
GRANT SELECT, UPDATE (updated_at) ON public.app_session_slots TO xijie_identity_app;
GRANT SELECT ON public.service_terms_documents TO xijie_identity_app;
-- The Google binding cleanup trigger also runs for local and Logto identities.
GRANT SELECT, DELETE ON public.account_google_emails, public.account_credentials,
  public.account_auth_receipts, public.account_terms_receipts, public.auth_sms_challenges,
  public.auth_password_challenges, public.auth_password_logins, public.auth_credential_fences,
  public.native_auth_handoffs, public.current_consents, public.consent_events,
  public.account_profile_commands, public.model_executions, public.model_execution_days,
  public.model_memory_account_days, public.content_reports, public.governance_actions,
  public.referral_attributions, public.referral_join_intents, public.referral_reward_receipts,
  public.referral_commands, public.referral_links TO xijie_identity_app;
COMMIT;
