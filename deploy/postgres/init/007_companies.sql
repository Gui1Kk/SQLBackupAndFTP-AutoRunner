BEGIN;
SELECT pg_advisory_xact_lock(82130, 7);

DO $$
DECLARE
  v_tenant uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '007_companies') THEN
    RETURN;
  END IF;

  -- Company (customer of the platform) above organizations: Empresa -> Organizações -> Clientes.
  CREATE TABLE IF NOT EXISTS ar_tenants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(trim(name)) >= 2),
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
    access_expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  ALTER TABLE ar_organizations ADD COLUMN IF NOT EXISTS tenant_id uuid REFERENCES ar_tenants(id) ON DELETE RESTRICT;
  CREATE INDEX IF NOT EXISTS idx_ar_organizations_tenant ON ar_organizations(tenant_id);

  -- One company per user; the role applies to every organization of that company.
  CREATE TABLE IF NOT EXISTS ar_tenant_members (
    user_id text PRIMARY KEY,
    tenant_id uuid NOT NULL REFERENCES ar_tenants(id) ON DELETE CASCADE,
    role text NOT NULL CHECK (role IN ('support_admin','support_operator','viewer','auditor')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_ar_tenant_members_tenant ON ar_tenant_members(tenant_id);

  -- Every organization that exists today belongs to Alpha Software, the first customer
  -- (access until 26/11/2027, as agreed with the owner).
  IF EXISTS (SELECT 1 FROM ar_organizations WHERE tenant_id IS NULL) THEN
    INSERT INTO ar_tenants(name, access_expires_at)
    VALUES ('Alpha Software', TIMESTAMPTZ '2027-11-26 23:59:59-03')
    RETURNING id INTO v_tenant;

    UPDATE ar_organizations SET tenant_id = v_tenant WHERE tenant_id IS NULL;

    -- Users already linked to an organization join the company with their strongest role.
    -- The pinned platform owner (services/shared/src/platform-owner.ts) never joins a company.
    IF to_regclass('public."user"') IS NOT NULL THEN
      -- The account that used to hold platform_owner (the bootstrap account used by Alpha) becomes
      -- Alpha's Administrador; it is checked first so a weaker organization role does not win.
      INSERT INTO ar_tenant_members(user_id, tenant_id, role)
      SELECT DISTINCT r.user_id, v_tenant, 'support_admin'
        FROM ar_user_roles r
        JOIN "user" u ON u.id = r.user_id
       WHERE r.role = 'platform_owner'
         AND encode(sha256(convert_to(lower(trim(u.email)), 'UTF8')), 'hex') <> '8e597a8eb5566e67235e475a8e94ec43ed3f9889337f2fa590d2499c7ee2e642'
      ON CONFLICT (user_id) DO NOTHING;

      INSERT INTO ar_tenant_members(user_id, tenant_id, role)
      SELECT DISTINCT ON (r.user_id) r.user_id, v_tenant, r.role
        FROM ar_user_roles r
        JOIN "user" u ON u.id = r.user_id
       WHERE r.active = true
         AND r.organization_id IS NOT NULL
         AND r.role <> 'platform_owner'
         AND encode(sha256(convert_to(lower(trim(u.email)), 'UTF8')), 'hex') <> '8e597a8eb5566e67235e475a8e94ec43ed3f9889337f2fa590d2499c7ee2e642'
       ORDER BY r.user_id,
                array_position(ARRAY['support_admin','support_operator','auditor','viewer'], r.role),
                r.created_at
      ON CONFLICT (user_id) DO NOTHING;
    END IF;
  END IF;

  INSERT INTO ar_schema_migrations(version) VALUES ('007_companies');
END $$;

COMMIT;
