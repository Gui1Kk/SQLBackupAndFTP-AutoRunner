import { pool, tx } from './db.ts';
import pg from 'pg';
import { config } from './config.ts';
import { id } from './ids.ts';
import { log } from './logger.ts';
import { redactObject } from './redaction.ts';

export async function appendEvent(client, { organizationId = null, type, aggregateType = null, aggregateId = null, payload = {}, eventId = id() }) {
  const sanitized = redactObject(payload);
  await client.query(
    `insert into ar_outbox_events(id,organization_id,event_type,aggregate_type,aggregate_id,payload)
     values($1,$2,$3,$4,$5,$6::jsonb) on conflict(id) do nothing`,
    [eventId, organizationId, type, aggregateType, aggregateId, JSON.stringify(sanitized)]
  );
  await client.query(`select pg_notify('ar_domain_events',$1)`, [eventId]);
  if (type.startsWith('command.')) await client.query(`select pg_notify('ar_command_dispatch',$1)`, [eventId]);
  return eventId;
}

export async function publishEvent(event) {
  return tx(async (client) => appendEvent(client, event));
}

export async function listen(channel, onNotification, onDisconnect = null) {
  if (!/^[a-z_][a-z0-9_]*$/i.test(channel)) throw new Error('Canal PostgreSQL inválido.');
  const client = new pg.Client({connectionString:config.databaseListenUrl,connectionTimeoutMillis:5000});
  client.on('error',()=>{});
  try{
    await client.connect();
    await client.query(`LISTEN ${channel}`);
  }catch(error){
    await client.end().catch(()=>{});
    throw error;
  }
  const handler = (msg) => {
    if (msg.channel !== channel) return;
    Promise.resolve()
      .then(() => onNotification(msg.payload))
      .catch((error) => {
        log('warn', 'pg_notification_handler_failed', { channel, error: error?.message || String(error) });
      });
  };
  client.on('notification', handler);
  let ending;
  const disconnected = () => {
    client.removeListener('error', disconnected);
    client.removeListener('end', disconnected);
    onDisconnect?.();
  };
  if(onDisconnect){
    client.once('error', disconnected);
    client.once('end', disconnected);
  }
  const close = () => {
    client.removeListener('notification', handler);
    client.removeListener('error', disconnected);
    client.removeListener('end', disconnected);
    return ending ??= client.end();
  };
  return { close };
}

export async function readPendingEvents(consumer, limit = 100) {
  const result = await pool.query(
    `select e.* from ar_outbox_events e
     left join ar_event_inbox i on i.consumer=$1 and i.event_id=e.id
     where i.event_id is null
     order by e.created_at,e.id limit $2`, [consumer, limit]
  );
  return result.rows;
}

export async function markEventProcessed(consumer, eventId, client = pool) {
  await client.query(`insert into ar_event_inbox(consumer,event_id) values($1,$2) on conflict do nothing`, [consumer,eventId]);
}
