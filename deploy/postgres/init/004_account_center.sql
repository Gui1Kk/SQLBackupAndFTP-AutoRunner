BEGIN;
SELECT pg_advisory_xact_lock(82130, 4);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '004_account_center') THEN
    RETURN;
  END IF;

  -- #51: extended profile for Better Auth users (personal = Pessoa Física, business = Pessoa Jurídica).
  -- user_id has no FK to Better Auth's "user" table: the auth schema is created by `auth migrate`,
  -- which runs after these init scripts on a fresh Docker volume.
  CREATE TABLE IF NOT EXISTS ar_account_profiles (
    user_id text PRIMARY KEY,
    account_type text NOT NULL DEFAULT 'personal' CHECK (account_type IN ('personal','business')),
    full_name text,
    cpf text CHECK (cpf IS NULL OR cpf ~ '^[0-9]{11}$'),
    phone text CHECK (phone IS NULL OR phone ~ '^[0-9]{10,13}$'),
    job_title text,
    legal_name text,
    trade_name text,
    cnpj text CHECK (cnpj IS NULL OR cnpj ~ '^[0-9A-Z]{12}[0-9]{2}$'),
    billing_email text,
    technical_email text,
    address_line text,
    city text,
    state_uf text CHECK (state_uf IS NULL OR state_uf ~ '^[A-Z]{2}$'),
    contact_phone text CHECK (contact_phone IS NULL OR contact_phone ~ '^[0-9]{10,13}$'),
    organization_id uuid REFERENCES ar_organizations(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_ar_account_profiles_org
    ON ar_account_profiles(organization_id)
    WHERE organization_id IS NOT NULL;

  -- Sanitized avatar bytes live in PostgreSQL (source of truth; Vercel has no persistent disk).
  CREATE TABLE IF NOT EXISTS ar_account_avatars (
    user_id text PRIMARY KEY,
    mime_type text NOT NULL CHECK (mime_type IN ('image/png','image/jpeg','image/webp')),
    content bytea NOT NULL,
    byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 524288),
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 4096),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 4096),
    updated_at timestamptz NOT NULL DEFAULT now()
  );

  INSERT INTO ar_schema_migrations(version) VALUES ('004_account_center');
END $$;

COMMIT;
