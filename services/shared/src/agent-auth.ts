import { one } from './db.ts';
import { hashAgentSecret, timingSafeHexEqual } from './crypto.ts';

const AGENT_AUTH_REGEX = /^Agent\s+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{32,})$/i;

export function parseAgentAuthorization(header) {
  const match = AGENT_AUTH_REGEX.exec(String(header || '').trim());
  return match ? { agentId: match[1], secret: match[2] } : null;
}
export async function authenticateAgent(header) {
  const parsed = parseAgentAuthorization(header);
  if (!parsed) return null;
  const agent = await one(
    `select a.*,m.client_id,c.organization_id,c.status client_status,o.status organization_status,m.display_name,m.hostname,c.name client_name,o.name organization_name from ar_agents a
     join ar_machines m on m.id=a.machine_id join ar_clients c on c.id=m.client_id
     join ar_organizations o on o.id=c.organization_id where a.id=$1`, [parsed.agentId]
  );
  if (!agent || agent.revoked_at || ['revoked','blocked'].includes(agent.status)) return null;
  if (agent.organization_status !== 'active' || agent.client_status !== 'active') return null;
  const calculated = hashAgentSecret(parsed.secret);
  if (!timingSafeHexEqual(calculated, agent.secret_hash)) return null;
  return agent;
}
