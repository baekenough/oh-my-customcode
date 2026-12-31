import { basename } from 'path';
// The one place where serve uses eval-core: both must agree on what a call is and when it was.
import { type LedgerRecord, toLedgerRecord } from '../../../../eval-core/src/collect/ledger-record.js';
import { findTaskOutcomeFiles, readOwnedStateTail } from './state-file.js';

// ---------------------------------------------------------------------------
// The calls in the ledger files: <state dir>/.claude-task-outcomes-<PPID> (state dir =
// OMCUSTOM_STATE_DIR or the per-user omcustom-state-<uid> directory, #2048), or only
// OMCUSTOM_TASK_OUTCOMES_FILE when set (#2021; see state-file.ts)
//
// Two rows are the same call when the process (PPID) and all stored fields except the session are
// equal. Such a call counts once for each session that is known for it, or once as 'unknown' when
// none is. That is what `eval-core collect` leaves in the database, in whatever order it meets the
// rows (recordKey in packages/eval-core/src/collect/index.ts): it adds no row that is stored
// already, and completes an old row without a session.
// ---------------------------------------------------------------------------

export const UNKNOWN_SESSION = 'unknown';

export interface LedgerRow extends LedgerRecord {
	/** '' when the name of the file holds none. */
	ppid: string;
	/** The file was cut: older rows of the same session can be missing. */
	cut: boolean;
}

export interface Ledger {
	rows: LedgerRow[];
	/** False for a single file whose name holds no PPID: see MATCHING_PPID in calls.ts. */
	ppidKnown: boolean;
	/** A file was cut: see readOwnedStateTail(). */
	partial: boolean;
}

export function readLedger(): Ledger {
	const ledger: Ledger = { rows: [], ppidKnown: true, partial: false };
	for (const file of findTaskOutcomeFiles()) {
		const tail = readOwnedStateTail(file);
		if (tail === null) continue;
		const ppid = /^\.claude-task-outcomes-(\d+)$/.exec(basename(file))?.[1];
		ledger.ppidKnown &&= ppid !== undefined;
		ledger.partial ||= tail.partial;
		for (const line of tail.text.split('\n')) {
			let record: LedgerRecord | null;
			try {
				record = toLedgerRecord(JSON.parse(line));
			} catch {
				continue; // An empty or malformed line
			}
			if (record === null) continue;
			ledger.rows.push({ ...record, ppid: ppid ?? '', cut: tail.partial });
		}
	}
	return ledger;
}

/** The fields that make two rows the same call, in the order of CALL_COLUMNS in calls.ts. */
export function callKey(row: LedgerRow): Array<string | null> {
	return [
		row.ppid,
		row.timestamp,
		row.agentType,
		row.model,
		row.outcome,
		row.patternUsed,
		row.skillName,
		row.description,
		row.errorSummary
	];
}

/** A call with its session. */
export interface Call extends LedgerRow {
	session: string;
}

/** Every call once. All rows of a call are in one file, so they are all `cut` or none is. */
export function distinctCalls(rows: LedgerRow[]): Call[] {
	const bySession = new Map<string, Map<string | null, LedgerRow>>();
	for (const row of rows) {
		const key = JSON.stringify(callKey(row));
		const sessions = bySession.get(key) ?? new Map<string | null, LedgerRow>();
		if (!sessions.has(row.sessionId)) sessions.set(row.sessionId, row);
		bySession.set(key, sessions);
	}
	return [...bySession.values()].flatMap((sessions) => {
		if (sessions.size > 1) sessions.delete(null);
		return [...sessions].map(([id, row]) => ({ ...row, session: id ?? UNKNOWN_SESSION }));
	});
}
