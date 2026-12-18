CREATE TABLE IF NOT EXISTS ig_enquiry_processed (
  item_id TEXT PRIMARY KEY,
  lead_id TEXT NOT NULL REFERENCES leads(id) ON DELETE CASCADE
);
