CREATE TABLE budgets (
  id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
  category TEXT NOT NULL CHECK(length(category) BETWEEN 1 AND 60),
  currency TEXT NOT NULL CHECK(length(currency) = 3),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  period_start TEXT NOT NULL CHECK(length(period_start) = 10),
  period_end TEXT NOT NULL CHECK(length(period_end) = 10),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_at TEXT NOT NULL,
  CHECK(period_end >= period_start)
);
CREATE INDEX budgets_entity_period ON budgets(entity_id, period_start, period_end, is_active);
CREATE TABLE savings_goals (
  id TEXT PRIMARY KEY NOT NULL,
  entity_id TEXT NOT NULL REFERENCES entities(id),
  name TEXT NOT NULL CHECK(length(name) BETWEEN 2 AND 80),
  currency TEXT NOT NULL CHECK(length(currency) = 3),
  target_minor INTEGER NOT NULL CHECK(target_minor > 0),
  saved_minor INTEGER NOT NULL DEFAULT 0 CHECK(saved_minor >= 0 AND saved_minor <= target_minor),
  target_date TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','paused')),
  created_at TEXT NOT NULL
);
CREATE INDEX savings_goals_entity_status ON savings_goals(entity_id, status, created_at);
CREATE TABLE app_settings (
  setting_key TEXT PRIMARY KEY NOT NULL,
  setting_value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
