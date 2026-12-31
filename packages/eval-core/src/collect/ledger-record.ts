// ---------------------------------------------------------------------------
// What a line of the outcome ledger is. collect and the pages of packages/serve use the same rules
// from this file, so that a number does not change when a ledger is collected.
// It has no imports: serve bundles it for Node, where bun:sqlite does not exist.
// ---------------------------------------------------------------------------

/** A ledger record with the fields eval-core stores; optional text fields are null when absent. */
export interface LedgerRecord {
  timestamp: string;
  agentType: string;
  model: string;
  outcome: string;
  patternUsed: string | null;
  skillName: string | null;
  description: string | null;
  errorSummary: string | null;
  sessionId: string | null;
  cwd: string | null;
}

// JSON.parse output is not validated by the parser: a line that is valid JSON but not an object
// with string timestamp/agent_type/model/outcome cannot be stored (NOT NULL columns) and is skipped.
// So is a row with an empty agent_type: the recorder wrote them up to v2.0.51 for internal agents of
// Claude Code, such as prompt suggestions. IS_AGENT_CALL in db/calls.ts is the same rule in SQL.
export function toLedgerRecord(raw: unknown): LedgerRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const fields = raw as Record<string, unknown>;
  const { timestamp, agent_type: agentType, model, outcome } = fields;
  if (
    typeof timestamp !== 'string' ||
    typeof agentType !== 'string' ||
    agentType === '' ||
    typeof model !== 'string' ||
    typeof outcome !== 'string'
  ) {
    return null;
  }
  return {
    timestamp,
    agentType,
    model,
    outcome,
    // Kept verbatim (an empty string stays ''), as rows imported before dedup existed stored them.
    patternUsed: textOrNull(fields.pattern_used),
    skillName: textOrNull(fields.skill),
    description: textOrNull(fields.description),
    errorSummary: textOrNull(fields.error_summary),
    // The recorder writes "" when the SubagentStop payload had no value: treated as absent.
    sessionId: nonEmptyOrNull(fields.session_id),
    cwd: nonEmptyOrNull(fields.cwd),
  };
}

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function nonEmptyOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

const ISO_TIME =
  /^(\d{4})-(\d\d)-(\d\d)(?:[T ]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d)(?:\.(\d+))?)?(?:Z|([+-])(0\d|1[0-4]):([0-5]\d))?)?$/;

/** The end of the year 9999 in UTC. SQLite knows no later time, which a zone can name. */
const LAST_TIME = 253_402_300_799_999;

/**
 * The point in time of an ISO 8601 text in milliseconds, or null when it names none. The recorder
 * writes one format, but older rows and other writers can have fractions or a zone, whose order as
 * text is not their order in time. Without a zone it is UTC, as in SQLite. Digits after the
 * millisecond are cut off. Date.parse is not used: Bun and Node disagree on days such as 2026-02-31,
 * and it takes the zone of the machine. timeOfColumn() in db/time.ts is the same rule in SQL.
 */
export function timeOf(text: string): number | null {
  const match = ISO_TIME.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map((n) => Number(n ?? 0));
  const midnight = new Date(0);
  midnight.setUTCFullYear(year, month - 1, day); // Date.UTC would read the year 50 as 1950.
  if (midnight.getUTCMonth() !== month - 1 || midnight.getUTCDate() !== day) return null;
  const fraction = Number((match[7] ?? '').slice(0, 3).padEnd(3, '0'));
  const offset =
    (Number(match[9] ?? 0) * 60 + Number(match[10] ?? 0)) * (match[8] === '-' ? -1 : 1);
  const time = midnight.getTime() + ((hour * 60 + minute - offset) * 60 + second) * 1000 + fraction;
  return time <= LAST_TIME ? time : null;
}
