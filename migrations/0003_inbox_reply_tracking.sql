-- Capture inbox confirmation reply tracking & duplicate-reply prevention
ALTER TABLE inbox_drafts ADD COLUMN reply_sent_at TEXT;
ALTER TABLE inbox_drafts ADD COLUMN reply_message_id TEXT;
ALTER TABLE inbox_drafts ADD COLUMN reply_error TEXT;
ALTER TABLE inbox_drafts ADD COLUMN message_dedupe_key TEXT;

CREATE INDEX IF NOT EXISTS idx_inbox_drafts_message_id ON inbox_drafts(message_id);
CREATE INDEX IF NOT EXISTS idx_inbox_drafts_message_dedupe_key ON inbox_drafts(message_dedupe_key);
