-- Keep the browser return destination bound to the initiating WebView.
-- Existing handoffs and older service versions keep the original return path.
ALTER TABLE native_auth_handoffs ADD COLUMN internal_android_return boolean NOT NULL DEFAULT false;
