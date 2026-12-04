-- Keep the accepted scope on the source job when later attempts use a new
-- authorization version. Existing jobs predate chat-only grants.
ALTER TABLE generation_jobs ADD COLUMN direct_chat_only boolean NOT NULL DEFAULT false;
