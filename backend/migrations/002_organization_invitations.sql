CREATE TABLE IF NOT EXISTS myfin_org_invitations (
  invitation_id UUID PRIMARY KEY,
  organization_id UUID NOT NULL REFERENCES myfin_organizations(organization_id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','finance_manager','member','viewer')),
  invited_by UUID NOT NULL REFERENCES myfin_users(user_id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','revoked','expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (organization_id, email, status)
);
CREATE INDEX IF NOT EXISTS myfin_org_invitations_email ON myfin_org_invitations(lower(email),status);
