BEGIN;
SELECT pg_advisory_xact_lock(82130, 2);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '002_panel_management') THEN
    RETURN;
  END IF;

  -- The imported code describes the customer installation. Distinct folders can share it.
  ALTER TABLE ar_clients DROP CONSTRAINT IF EXISTS ar_clients_organization_id_code_key;
  CREATE INDEX IF NOT EXISTS idx_ar_clients_org_code ON ar_clients(organization_id, code);
  UPDATE ar_clients
  SET code = substring(name FROM '^[0-9]{4}-[0-9]{4}'), updated_at = now()
  WHERE code IS NULL AND name ~ '^[0-9]{4}-[0-9]{4}_';

  ALTER TABLE ar_clients DROP CONSTRAINT IF EXISTS ar_clients_organization_id_fkey,
    ADD CONSTRAINT ar_clients_organization_id_fkey FOREIGN KEY (organization_id) REFERENCES ar_organizations(id) ON DELETE RESTRICT;
  ALTER TABLE ar_machines DROP CONSTRAINT IF EXISTS ar_machines_client_id_fkey,
    ADD CONSTRAINT ar_machines_client_id_fkey FOREIGN KEY (client_id) REFERENCES ar_clients(id) ON DELETE RESTRICT;

  INSERT INTO ar_schema_migrations(version) VALUES ('002_panel_management');
END $$;

COMMIT;
