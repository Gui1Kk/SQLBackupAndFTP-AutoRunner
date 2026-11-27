BEGIN;
SELECT pg_advisory_xact_lock(82130, 6);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '006_pin_platform_owner') THEN
    RETURN;
  END IF;

  -- platform_owner is pinned in code (services/shared/src/platform-owner.ts) to a single e-mail.
  -- Rows for any other account are switched off so the database matches what the code enforces.
  -- The Better Auth "user" table may not exist yet on a fresh Docker volume (auth migrate runs later).
  IF to_regclass('public."user"') IS NOT NULL THEN
    UPDATE ar_user_roles r
       SET active = false
     WHERE r.role = 'platform_owner'
       AND r.active = true
       AND NOT EXISTS (
         SELECT 1 FROM "user" u
          WHERE u.id = r.user_id
            AND encode(sha256(convert_to(lower(trim(u.email)), 'UTF8')), 'hex') = '8e597a8eb5566e67235e475a8e94ec43ed3f9889337f2fa590d2499c7ee2e642');
  END IF;

  INSERT INTO ar_schema_migrations(version) VALUES ('006_pin_platform_owner');
END $$;

COMMIT;
