ALTER TABLE leads ADD COLUMN fu_log_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE messages ADD COLUMN client_key TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS messages_lead_client_key ON messages(lead_id, client_key);
CREATE UNIQUE INDEX IF NOT EXISTS followup_log_unique_event ON followup_log(lead_id, followup_key, at);

CREATE INDEX IF NOT EXISTS leads_name_prefix ON leads(name COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_phone_prefix ON leads(phone COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_email_prefix ON leads(email COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_course_prefix ON leads(course COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_exam_prefix ON leads(exam COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_city_prefix ON leads(city COLLATE NOCASE, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS leads_waiting_scan ON leads(stage, last_in, last_out);
