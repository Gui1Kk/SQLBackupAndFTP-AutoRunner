BEGIN;
SELECT pg_advisory_xact_lock(82130, 3);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM ar_schema_migrations WHERE version = '003_scalability_and_integrity') THEN
    RETURN;
  END IF;

  -- DATA-16: Outbox materialization tracking without expensive LEFT JOIN / NOT EXISTS anti-joins.
  ALTER TABLE ar_outbox_events
    ADD COLUMN IF NOT EXISTS webhook_materialized_at timestamptz;

  UPDATE ar_outbox_events e
  SET webhook_materialized_at = i.processed_at
  FROM ar_event_inbox i
  WHERE i.consumer = 'webhook-materializer'
    AND i.event_id = e.id
    AND e.webhook_materialized_at IS NULL;

  CREATE INDEX IF NOT EXISTS idx_ar_outbox_unmaterialized
    ON ar_outbox_events(created_at, id)
    WHERE webhook_materialized_at IS NULL;

  -- DATA-17: Hot-path, keyset pagination, partial, and FK indexes.
  CREATE INDEX IF NOT EXISTS idx_ar_clients_org_created
    ON ar_clients(organization_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_clients_created_id
    ON ar_clients(created_at DESC, id DESC);

  CREATE INDEX IF NOT EXISTS idx_ar_sites_client
    ON ar_sites(client_id);

  CREATE INDEX IF NOT EXISTS idx_ar_machines_client_created
    ON ar_machines(client_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_machines_created_id
    ON ar_machines(created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_machines_site
    ON ar_machines(site_id)
    WHERE site_id IS NOT NULL;

  CREATE INDEX IF NOT EXISTS idx_ar_agents_machine_active_created
    ON ar_agents(machine_id, (revoked_at IS NULL) DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_agents_online_seen
    ON ar_agents(last_seen_at)
    WHERE status = 'online' AND revoked_at IS NULL;

  CREATE INDEX IF NOT EXISTS idx_ar_agent_version_history_latest
    ON ar_agent_version_history(agent_id, observed_at DESC, id DESC);

  CREATE INDEX IF NOT EXISTS idx_ar_jobs_machine_active_name
    ON ar_jobs(machine_id, name)
    WHERE active = true;

  CREATE INDEX IF NOT EXISTS idx_ar_commands_org_pending
    ON ar_commands(organization_id, created_at DESC)
    WHERE status IN ('queued', 'dispatched', 'accepted', 'running');
  CREATE INDEX IF NOT EXISTS idx_ar_commands_machine
    ON ar_commands(machine_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_commands_job
    ON ar_commands(job_id)
    WHERE job_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_ar_commands_running_started
    ON ar_commands(started_at)
    WHERE status = 'running';
  CREATE INDEX IF NOT EXISTS idx_ar_commands_terminal_created
    ON ar_commands(created_at)
    WHERE status IN ('succeeded', 'failed', 'cancelled', 'expired', 'rejected');

  CREATE INDEX IF NOT EXISTS idx_ar_executions_machine_time_id
    ON ar_executions(machine_id, started_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_executions_job_time_id
    ON ar_executions(job_id, started_at DESC, id DESC)
    WHERE job_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_ar_executions_time_id
    ON ar_executions(started_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_executions_command
    ON ar_executions(command_id)
    WHERE command_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_ar_executions_failed_started
    ON ar_executions(machine_id, started_at DESC)
    WHERE status = 'failed';
  CREATE INDEX IF NOT EXISTS idx_ar_executions_active
    ON ar_executions(started_at)
    WHERE status IN ('queued', 'running');

  CREATE INDEX IF NOT EXISTS idx_ar_enrollment_org_client
    ON ar_enrollment_tokens(organization_id, client_id);

  CREATE INDEX IF NOT EXISTS idx_ar_user_roles_user_active
    ON ar_user_roles(user_id, active);
  CREATE INDEX IF NOT EXISTS idx_ar_user_roles_org
    ON ar_user_roles(organization_id)
    WHERE organization_id IS NOT NULL;

  CREATE INDEX IF NOT EXISTS idx_ar_audit_org_time_id
    ON ar_audit_events(organization_id, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_ar_audit_time_id
    ON ar_audit_events(created_at DESC, id DESC);

  CREATE INDEX IF NOT EXISTS idx_ar_webhook_endpoints_org_enabled
    ON ar_webhook_endpoints(organization_id)
    WHERE enabled = true;

  CREATE INDEX IF NOT EXISTS idx_ar_webhook_deliveries_due
    ON ar_webhook_deliveries(next_attempt_at, created_at)
    WHERE status IN ('pending', 'failed');
  CREATE INDEX IF NOT EXISTS idx_ar_webhook_deliveries_delivering_lease
    ON ar_webhook_deliveries(last_attempt_at, created_at)
    WHERE status = 'delivering';
  CREATE INDEX IF NOT EXISTS idx_ar_webhook_deliveries_event
    ON ar_webhook_deliveries(event_id);

  CREATE INDEX IF NOT EXISTS idx_ar_event_inbox_event
    ON ar_event_inbox(event_id);

  CREATE INDEX IF NOT EXISTS idx_ar_diagnostics_expires
    ON ar_diagnostics(expires_at);
  CREATE INDEX IF NOT EXISTS idx_ar_diagnostics_org_time
    ON ar_diagnostics(organization_id, created_at DESC);

  CREATE INDEX IF NOT EXISTS idx_ar_agent_enrollment_audit_created
    ON ar_agent_enrollment_audit(created_at);

  -- Role integrity: non-platform_owner roles must belong to an organization; deduplicate NULL org global roles.
  DELETE FROM ar_user_roles a
  USING ar_user_roles b
  WHERE a.organization_id IS NULL
    AND b.organization_id IS NULL
    AND a.user_id = b.user_id
    AND a.role = b.role
    AND (a.created_at > b.created_at OR (a.created_at = b.created_at AND a.id > b.id));

  CREATE UNIQUE INDEX IF NOT EXISTS uq_ar_user_roles_global_role
    ON ar_user_roles(user_id, role)
    WHERE organization_id IS NULL;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_user_roles_org_scope') THEN
    ALTER TABLE ar_user_roles
      ADD CONSTRAINT chk_ar_user_roles_org_scope
      CHECK (role = 'platform_owner' OR organization_id IS NOT NULL);
  END IF;

  -- Domain CHECK constraints.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_webhook_deliveries_attempt_count') THEN
    ALTER TABLE ar_webhook_deliveries
      ADD CONSTRAINT chk_ar_webhook_deliveries_attempt_count
      CHECK (attempt_count >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_executions_duration_nonneg') THEN
    ALTER TABLE ar_executions
      ADD CONSTRAINT chk_ar_executions_duration_nonneg
      CHECK (duration_seconds IS NULL OR duration_seconds >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_commands_expires_after_created') THEN
    ALTER TABLE ar_commands
      ADD CONSTRAINT chk_ar_commands_expires_after_created
      CHECK (expires_at > created_at);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_enrollment_tokens_expires_after_created') THEN
    ALTER TABLE ar_enrollment_tokens
      ADD CONSTRAINT chk_ar_enrollment_tokens_expires_after_created
      CHECK (expires_at > created_at);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_ar_diagnostics_expires_after_created') THEN
    ALTER TABLE ar_diagnostics
      ADD CONSTRAINT chk_ar_diagnostics_expires_after_created
      CHECK (expires_at > created_at);
  END IF;

  -- Clean orphaned delivery/inbox records before adding ON DELETE CASCADE foreign keys.
  DELETE FROM ar_webhook_deliveries d
  WHERE NOT EXISTS (SELECT 1 FROM ar_outbox_events e WHERE e.id = d.event_id);

  DELETE FROM ar_event_inbox i
  WHERE NOT EXISTS (SELECT 1 FROM ar_outbox_events e WHERE e.id = i.event_id);

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ar_webhook_deliveries_event') THEN
    ALTER TABLE ar_webhook_deliveries
      ADD CONSTRAINT fk_ar_webhook_deliveries_event
      FOREIGN KEY (event_id) REFERENCES ar_outbox_events(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fk_ar_event_inbox_event') THEN
    ALTER TABLE ar_event_inbox
      ADD CONSTRAINT fk_ar_event_inbox_event
      FOREIGN KEY (event_id) REFERENCES ar_outbox_events(id) ON DELETE CASCADE;
  END IF;

  INSERT INTO ar_schema_migrations(version) VALUES ('003_scalability_and_integrity');
END $$;

COMMIT;
