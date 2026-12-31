import { existsSync } from 'fs';
import { join } from 'path';
import { timeOf } from '../../../../eval-core/src/collect/ledger-record.js';
import { callKey, distinctCalls, type Ledger, readLedger, UNKNOWN_SESSION } from './ledger.js';

// ---------------------------------------------------------------------------
// All calls that are known: those of the ledger files (ledger.ts, which also defines when two rows
// are the same call) and of the eval-core database. The dashboard and the evaluations pages take
// their numbers from here, so that they agree.
// ---------------------------------------------------------------------------

/**
 * Path of the eval-core database. Mirrors eval-core's default `sqlitePath`
 * (packages/eval-core/src/types/config.ts: `~/.omcustom/eval.db`). eval-core has no
 * environment override; its only override is the per-command `--db-path` CLI option,
 * which serve has no counterpart for, so the default is the only path serve reads.
 */
export function resolveEvalCoreDbPath(
	home: string = process.env.HOME ?? process.env.USERPROFILE ?? '~'
): string {
	return join(home, '.omcustom', 'eval.db');
}

/** 'no-sqlite': this runtime has no node:sqlite. 'unreadable': any other cause (damaged, locked). */
export type DatabaseProblem = 'no-sqlite' | 'unreadable';

/** What the numbers lack; see DataNotices.svelte. */
export interface DataGaps {
	/** The ledger was cut: see readOwnedStateTail(). */
	partial: boolean;
	/** Why an existing database was not read, or null. */
	databaseProblem: DatabaseProblem | null;
	/**
	 * A row of a ledger file without a PPID in its name equals a stored call, and was taken for it.
	 * It can also be the call of another process: then one call too few is counted.
	 */
	matchedByGuess: boolean;
}

export const NO_GAPS: DataGaps = { partial: false, databaseProblem: null, matchedByGuess: false };

export interface SessionTotal {
	count: number;
	/** In milliseconds; null when no call of the session has a time that can be read. */
	startedAt: number | null;
}

export interface AgentTotal {
	count: number;
	successCount: number;
	/** In milliseconds; null when no call of the agent has a time that can be read. */
	lastUsed: number | null;
}

export interface KnownCalls extends DataGaps {
	sessions: Map<string, SessionTotal>;
	agents: Map<string, AgentTotal>;
	skills: Map<string, number>;
	/** The sessions of calls that have a row in a cut ledger file: older calls can be missing. */
	partialSessions: Set<string>;
}

/** Some calls of one session, agent or skill. */
interface Part {
	/** 'cut' only names a session of KnownCalls.partialSessions; 'guess' only sets matchedByGuess. */
	kind: 'session' | 'agent' | 'skill' | 'cut' | 'guess';
	name: string;
	count: number;
	successes: number;
	/** The earliest one for a session, the latest one for an agent. */
	timestamp: string;
}

interface SqliteDatabase {
	exec: (sql: string) => void;
	prepare: (sql: string) => { all: (...params: string[]) => unknown[] };
	close: () => void;
}

interface SqliteModule {
	DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDatabase;
}

const CALL_COLUMNS =
	'ppid, timestamp, agent_type, model, outcome, pattern_used, skill_name, description, error_summary';

/** Whether two rows are equal in CALL_COLUMNS without ppid. The first five are never NULL. */
const sameCall = (a: string, b: string): string =>
	`${a}.timestamp = ${b}.timestamp AND ${a}.agent_type = ${b}.agent_type AND ${a}.model = ${b}.model
		AND ${a}.outcome = ${b}.outcome AND ${a}.pattern_used IS ${b}.pattern_used
		AND ${a}.skill_name IS ${b}.skill_name AND ${a}.description IS ${b}.description
		AND ${a}.error_summary IS ${b}.error_summary`;

const storedPpid = (condition: string): string =>
	`(SELECT MIN(stored.session_ppid) FROM agent_invocations AS stored
		WHERE ${sameCall('stored', 'line')} AND ${condition})`;

// A ledger row without a PPID takes the one of a database row with the same call: of a row with the
// same session, else of an old row without a session, else of any. So it is not counted beside that
// row, while the rows of several processes in the database stay different calls. It is a guess: see
// DataGaps.matchedByGuess.
const MATCHING_PPID = `COALESCE(
	${storedPpid("NULLIF(stored.session_id, '') IS line.session")},
	${storedPpid("NULLIF(stored.session_id, '') IS NULL")},
	${storedPpid('1')}, '')`;

// A text with a NUL character is no time. Node would return only what is before that character, which
// timeOf() could then read.
const READABLE_TIME = `CASE WHEN instr(timestamp, char(0)) > 0 THEN '' ELSE timestamp END AS timestamp`;

// The rule of distinctCalls() in SQL, over the rows of the ledger (?1) and of the database.
// A row with an empty agent type is no call; toLedgerRecord() leaves it out of the ledger.
// UNION and EXCEPT drop duplicates and treat NULL as equal. ?2 is '' when the ledger has no PPID.
// MIN and MAX compare texts, which is right only among timestamps in the format of the recorder.
// SQLite returns such a timestamp unchanged; every other text, also '', is an `odd` one and gets a
// group of its own for timeOf().
const PARTS = `
	WITH line AS (
		SELECT value ->> 0 AS ppid, value ->> 1 AS timestamp, value ->> 2 AS agent_type,
			value ->> 3 AS model, value ->> 4 AS outcome, value ->> 5 AS pattern_used,
			value ->> 6 AS skill_name, value ->> 7 AS description, value ->> 8 AS error_summary,
			value ->> 9 AS session, value ->> 10 AS cut
		FROM json_each(?1)
	), ledger AS MATERIALIZED (
		SELECT CASE WHEN ?2 = '' THEN ${MATCHING_PPID} ELSE ppid END AS ppid, timestamp,
			agent_type, model, outcome, pattern_used, skill_name, description, error_summary, session, cut
		FROM line
	), calls AS MATERIALIZED (
		SELECT ${CALL_COLUMNS}, session FROM ledger
		UNION
		SELECT session_ppid, timestamp, agent_type, model, outcome, pattern_used, skill_name, description,
			error_summary, NULLIF(session_id, '')
		FROM agent_invocations WHERE agent_type IS NOT ''
	), counted AS (
		SELECT session, ${READABLE_TIME}, agent_type, outcome, skill_name FROM calls
		WHERE session IS NOT NULL
		UNION ALL
		SELECT '${UNKNOWN_SESSION}', ${READABLE_TIME}, agent_type, outcome, skill_name FROM (
			SELECT ${CALL_COLUMNS} FROM calls WHERE session IS NULL
			EXCEPT SELECT ${CALL_COLUMNS} FROM calls WHERE session IS NOT NULL
		)
	), timed AS MATERIALIZED (
		SELECT *, outcome = 'success' AS success, CASE
			WHEN strftime('%Y-%m-%dT%H:%M:%SZ', timestamp) = timestamp THEN NULL ELSE timestamp END AS odd
		FROM counted
	)
	SELECT 'session' AS kind, session AS name, COUNT(*) AS count, SUM(success) AS successes,
		MIN(timestamp) AS timestamp FROM timed GROUP BY session, odd
	UNION ALL
	SELECT 'agent', agent_type, COUNT(*), SUM(success), MAX(timestamp) FROM timed
	GROUP BY agent_type, odd
	UNION ALL
	SELECT 'skill', skill_name, COUNT(*), SUM(success), '' FROM timed
	WHERE skill_name <> '' GROUP BY skill_name
	UNION ALL
	SELECT DISTINCT 'cut', COALESCE(ledger.session, calls.session, '${UNKNOWN_SESSION}'), 0, 0, ''
	FROM ledger LEFT JOIN calls ON ledger.session IS NULL AND calls.session IS NOT NULL
		AND calls.ppid = ledger.ppid AND ${sameCall('calls', 'ledger')}
	WHERE ledger.cut
	UNION ALL
	SELECT 'guess', '', 0, 0, '' WHERE ?2 = '' AND EXISTS (SELECT 1 FROM ledger WHERE ppid <> '')`;

function partsOfLedger(ledger: Ledger): Part[] {
	return distinctCalls(ledger.rows).flatMap((call) => {
		const part = {
			count: 1,
			successes: call.outcome === 'success' ? 1 : 0,
			timestamp: call.timestamp
		};
		return [
			{ kind: 'session' as const, name: call.session, ...part },
			{ kind: 'agent' as const, name: call.agentType, ...part },
			...(call.skillName ? [{ kind: 'skill' as const, name: call.skillName, ...part }] : []),
			...(call.cut ? [{ kind: 'cut' as const, name: call.session, ...part }] : [])
		];
	});
}

/** The parts of ledger and database, or of the ledger alone when there is no readable database. */
function readParts(ledger: Ledger): { parts: Part[]; databaseProblem: DatabaseProblem | null } {
	const ledgerOnly = (databaseProblem: DatabaseProblem | null) => ({
		parts: partsOfLedger(ledger),
		databaseProblem
	});
	const path = resolveEvalCoreDbPath();
	if (!existsSync(path)) return ledgerOnly(null);
	// The server runs under Node, where bun:sqlite is missing. Bun has node:sqlite too; Node has it
	// without a flag since 22.13. Much older versions have no getBuiltinModule either.
	const sqlite = process.getBuiltinModule?.('node:sqlite') as unknown as SqliteModule | undefined;
	if (!sqlite) return ledgerOnly('no-sqlite');
	try {
		const db = new sqlite.DatabaseSync(path, { readOnly: true });
		try {
			// Temporary tables in memory: a quarter less time with 100,000 rows.
			db.exec('PRAGMA busy_timeout = 1000; PRAGMA temp_store = MEMORY');
			const rows = JSON.stringify(ledger.rows.map((row) => [...callKey(row), row.sessionId, row.cut]));
			const parts = db.prepare(PARTS).all(rows, ledger.ppidKnown ? 'known' : '');
			return { parts: parts as Part[], databaseProblem: null };
		} finally {
			db.close();
		}
	} catch {
		return ledgerOnly('unreadable');
	}
}

export function readKnownCalls(): KnownCalls {
	const ledger = readLedger();
	const { parts, databaseProblem } = readParts(ledger);
	const known: KnownCalls = {
		sessions: new Map(),
		agents: new Map(),
		skills: new Map(),
		partial: ledger.partial,
		partialSessions: new Set(),
		databaseProblem,
		matchedByGuess: false
	};
	for (const { kind, name, count, successes, timestamp } of parts) {
		const time = timeOf(timestamp);
		if (kind === 'session') {
			const session = known.sessions.get(name) ?? { count: 0, startedAt: null };
			session.count += count;
			if (time !== null && time < (session.startedAt ?? Infinity)) session.startedAt = time;
			known.sessions.set(name, session);
		} else if (kind === 'agent') {
			const agent = known.agents.get(name) ?? { count: 0, successCount: 0, lastUsed: null };
			agent.count += count;
			agent.successCount += successes;
			if (time !== null && time > (agent.lastUsed ?? -Infinity)) agent.lastUsed = time;
			known.agents.set(name, agent);
		} else if (kind === 'skill') {
			known.skills.set(name, (known.skills.get(name) ?? 0) + count);
		} else if (kind === 'cut') {
			known.partialSessions.add(name);
		} else {
			known.matchedByGuess = true;
		}
	}
	return known;
}

/** As the recorder writes it, with a fraction only when there is one. */
export function isoTime(time: number): string {
	return new Date(time).toISOString().replace('.000Z', 'Z');
}
