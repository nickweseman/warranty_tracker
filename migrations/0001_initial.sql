-- Warranty Tracker initial D1 schema (Phase 0 + core Phase 1-3 tables)
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS payment_cards (
  id TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  issuer TEXT NOT NULL,
  network TEXT NOT NULL,
  last4 TEXT NOT NULL CHECK (length(last4) = 4 AND last4 GLOB '[0-9][0-9][0-9][0-9]'),
  extended_warranty_json TEXT NOT NULL,
  return_protection_json TEXT NOT NULL,
  purchase_protection_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS retailer_presets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  default_return_days INTEGER NOT NULL CHECK (default_return_days >= 0),
  return_anchor TEXT NOT NULL CHECK (return_anchor IN ('delivery', 'purchase')),
  free_return INTEGER NOT NULL DEFAULT 1 CHECK (free_return IN (0, 1)),
  restocking_fee_note TEXT,
  return_portal_url TEXT,
  support_phone TEXT,
  holiday_window_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_templates (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  default_duration_months INTEGER NOT NULL CHECK (default_duration_months > 0),
  stack_mode TEXT NOT NULL CHECK (stack_mode IN ('concurrent', 'stacked_after_mfg')),
  default_deductible_usd REAL NOT NULL DEFAULT 0 CHECK (default_deductible_usd >= 0),
  claim_portal_url TEXT,
  support_phone TEXT,
  required_docs_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  brand TEXT,
  model TEXT,
  serial_number TEXT,
  category TEXT,
  notes TEXT,
  channel TEXT NOT NULL CHECK (channel IN ('online', 'in_person')),
  merchant_name TEXT NOT NULL,
  retailer_preset_id TEXT REFERENCES retailer_presets(id) ON DELETE SET NULL,
  order_number TEXT,
  purchase_date TEXT NOT NULL,
  delivery_date TEXT,
  subtotal_usd REAL,
  tax_usd REAL,
  total_usd REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  payment_card_id TEXT REFERENCES payment_cards(id) ON DELETE SET NULL,
  order_url TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (
    status IN (
      'active',
      'return_dismissed',
      'return_pending_refund',
      'claim_open',
      'returned',
      'replaced',
      'archived'
    )
  ),
  refund_expected_usd REAL,
  refund_confirmed_date TEXT,
  active_claim_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_items_status ON items(status);
CREATE INDEX IF NOT EXISTS idx_items_purchase_date ON items(purchase_date);

CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN ('receipt', 'serial_photo', 'item_photo', 'warranty_terms', 'card_statement', 'claim_doc')
  ),
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  r2_key TEXT NOT NULL UNIQUE,
  uploaded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_item_id ON attachments(item_id);

CREATE TABLE IF NOT EXISTS coverage_layers (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (
    kind IN (
      'merchant_return',
      'card_return_protection',
      'card_purchase_protection',
      'manufacturer_warranty',
      'third_party_warranty',
      'card_extended_warranty'
    )
  ),
  provider_name TEXT NOT NULL,
  policy_number TEXT,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  free_return INTEGER CHECK (free_return IN (0, 1)),
  deductible_usd REAL,
  coverage_cap_usd REAL,
  portal_url TEXT,
  phone TEXT,
  terms_summary TEXT,
  required_docs_json TEXT NOT NULL,
  alerts_muted INTEGER NOT NULL DEFAULT 0 CHECK (alerts_muted IN (0, 1)),
  snoozed_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_coverage_layers_item_id ON coverage_layers(item_id);
CREATE INDEX IF NOT EXISTS idx_coverage_layers_end_date ON coverage_layers(end_date);

CREATE TABLE IF NOT EXISTS alert_log (
  id TEXT PRIMARY KEY,
  item_id TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  layer_id TEXT REFERENCES coverage_layers(id) ON DELETE CASCADE,
  trigger_type TEXT NOT NULL CHECK (
    trigger_type IN (
      'return_7d',
      'return_2d',
      'return_0d',
      'warranty_30d',
      'warranty_7d',
      'refund_watchdog_10d'
    )
  ),
  channel TEXT NOT NULL CHECK (channel IN ('email', 'push')),
  sent_at TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_alert_log_item_id ON alert_log(item_id);
