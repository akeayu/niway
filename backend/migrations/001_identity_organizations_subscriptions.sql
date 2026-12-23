CREATE TABLE IF NOT EXISTS myfin_users (
  user_id UUID PRIMARY KEY,
  email TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL,
  phone_e164 TEXT,
  locale TEXT NOT NULL CHECK (locale IN ('am-ET','en-ET')),
  account_kind TEXT NOT NULL CHECK (account_kind IN ('personal','organization')),
  email_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  idempotency_key TEXT NOT NULL UNIQUE
);
CREATE UNIQUE INDEX IF NOT EXISTS myfin_users_email_lower_uq ON myfin_users(lower(email));
CREATE TABLE IF NOT EXISTS myfin_organizations (
  organization_id UUID PRIMARY KEY,
  legal_name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  registration_number TEXT,
  country_code CHAR(2) NOT NULL DEFAULT 'ET',
  base_currency CHAR(3) NOT NULL DEFAULT 'ETB',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS myfin_memberships (
  organization_id UUID NOT NULL REFERENCES myfin_organizations(organization_id),
  user_id UUID NOT NULL REFERENCES myfin_users(user_id),
  role TEXT NOT NULL CHECK (role IN ('owner','admin','finance_manager','member','viewer')),
  status TEXT NOT NULL CHECK (status IN ('invited','active','suspended')),
  invited_by UUID REFERENCES myfin_users(user_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id,user_id)
);
CREATE INDEX IF NOT EXISTS myfin_memberships_user_status ON myfin_memberships(user_id,status);
CREATE TABLE IF NOT EXISTS myfin_challenges (
  challenge_id TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES myfin_users(user_id) ON DELETE CASCADE,
  purpose TEXT NOT NULL CHECK (purpose IN ('email_verification','account_recovery')),
  code_hash CHAR(64) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS myfin_challenges_user_purpose ON myfin_challenges(user_id,purpose,created_at DESC);
CREATE TABLE IF NOT EXISTS myfin_sessions (
  session_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES myfin_users(user_id) ON DELETE CASCADE,
  device_id TEXT NOT NULL,
  refresh_token_hash CHAR(64) NOT NULL UNIQUE,
  refresh_expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS myfin_sessions_user_active ON myfin_sessions(user_id,revoked_at);
CREATE TABLE IF NOT EXISTS myfin_rate_limits (
  rate_key TEXT NOT NULL,
  operation TEXT NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  request_count INTEGER NOT NULL CHECK (request_count >= 0),
  PRIMARY KEY(rate_key,operation)
);
CREATE TABLE IF NOT EXISTS myfin_subscriptions (
  subscription_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES myfin_users(user_id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('free','personal_pro','business_pro','enterprise','iroka')),
  status TEXT NOT NULL CHECK (status IN ('active','trialing','past_due','cancelled','expired')),
  started_at TIMESTAMPTZ NOT NULL,
  renews_at TIMESTAMPTZ,
  cancel_at_period_end BOOLEAN NOT NULL DEFAULT false,
  provider_customer_id TEXT,
  provider_subscription_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS myfin_subscriptions_user_current ON myfin_subscriptions(user_id,created_at DESC);
CREATE TABLE IF NOT EXISTS myfin_entitlements (
  user_id UUID NOT NULL REFERENCES myfin_users(user_id) ON DELETE CASCADE,
  entitlement_key TEXT NOT NULL,
  enabled BOOLEAN NOT NULL,
  usage_limit BIGINT,
  used BIGINT NOT NULL DEFAULT 0 CHECK (used >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,entitlement_key)
);
CREATE TABLE IF NOT EXISTS myfin_plan_prices (
  mode TEXT PRIMARY KEY CHECK (mode IN ('free','personal_pro','business_pro','enterprise','iroka')),
  amount_minor BIGINT NOT NULL CHECK (amount_minor >= 0),
  currency CHAR(3) NOT NULL,
  interval TEXT NOT NULL CHECK (interval IN ('month','year')),
  active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS myfin_billing_events (
  provider_event_id TEXT PRIMARY KEY,
  payload_hash CHAR(64) NOT NULL,
  processed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS myfin_audit_events (
  audit_id UUID PRIMARY KEY,
  actor_user_id UUID REFERENCES myfin_users(user_id),
  organization_id UUID REFERENCES myfin_organizations(organization_id),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  request_id TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS myfin_audit_org_time ON myfin_audit_events(organization_id,created_at DESC);
