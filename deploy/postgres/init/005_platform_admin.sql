BEGIN;
SELECT pg_advisory_xact_lock(82130, 5);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '005_platform_admin') THEN
    RETURN;
  END IF;

  -- Accounts are created by the platform administrator; access can be switched off or end on a date.
  ALTER TABLE ar_account_profiles
    ADD COLUMN IF NOT EXISTS access_status text NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS access_expires_at timestamptz;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_account_profiles_access_status') THEN
    ALTER TABLE ar_account_profiles
      ADD CONSTRAINT chk_ar_account_profiles_access_status
      CHECK (access_status IN ('active','inactive'));
  END IF;

  INSERT INTO ar_schema_migrations(version) VALUES ('005_platform_admin');
END $$;

COMMIT;
