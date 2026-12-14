-- Keep old browser / WeChat handoffs valid while rolling out the Android account picker.
ALTER TABLE native_auth_handoffs DROP CONSTRAINT native_auth_handoffs_transport_check;
ALTER TABLE native_auth_handoffs ADD CONSTRAINT native_auth_handoffs_transport_check
  CHECK (transport IN ('browser','wechat_sdk','google_sdk'));
