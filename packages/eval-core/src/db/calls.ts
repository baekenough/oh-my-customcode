import { sql } from 'drizzle-orm';
import { agentInvocations } from './schema.js';

/**
 * Whether a stored row is a call of an agent. Up to v2.0.51 the recorder also wrote rows for internal
 * agents of Claude Code, such as prompt suggestions: their type is empty. They stay in the database and
 * count nowhere. toLedgerRecord() is the same rule for the ledger.
 */
export const IS_AGENT_CALL = sql`${agentInvocations.agentType} IS NOT ''`;
