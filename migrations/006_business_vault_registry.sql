CREATE TABLE business_vault_registry (
  business_id TEXT PRIMARY KEY NOT NULL,
  owner_id TEXT NOT NULL,
  entity_id TEXT NOT NULL UNIQUE,
  database_name TEXT NOT NULL UNIQUE
    CHECK(database_name GLOB 'myfin_business_[a-f0-9]*'),
  legal_name TEXT NOT NULL CHECK(length(legal_name) BETWEEN 2 AND 180),
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 2 AND 120),
  registration_number TEXT,
  country_code TEXT NOT NULL DEFAULT 'ET' CHECK(length(country_code) = 2),
  base_currency TEXT NOT NULL DEFAULT 'ETB' CHECK(length(base_currency) = 3),
  password_mode TEXT NOT NULL CHECK(password_mode IN ('personal','business')),
  status TEXT NOT NULL DEFAULT 'provisioning' CHECK(status IN ('provisioning','active','suspended')),
  created_at TEXT NOT NULL
);
CREATE INDEX business_vault_registry_owner_status
  ON business_vault_registry(owner_id, status, created_at);
