import { readFile, writeFile, readdir, mkdir } from 'fs/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { timeOf } from '../../../../eval-core/src/collect/ledger-record.js';
import { type DataGaps, isoTime, readKnownCalls } from './calls.js';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const HOME = process.env.HOME ?? process.env.USERPROFILE ?? '~';
const EVAL_DIR = join(HOME, '.omcustom', 'evaluations');

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Evaluation {
	id: string;
	sessionId: string;
	turnId?: string;
	score: number; // 1-5
	verdict: string; // pass | fail | needs_refinement
	tags: string[];
	comment: string;
	evaluatedAt: string;
}

export interface SessionSummary {
	sessionId: string;
	partial: boolean;
	/** The earliest known time of its calls. Null when there is none: it is then listed last. */
	startedAt: string | null;
	agentCount: number;
	evaluationCount: number;
	avgScore: number | null;
}

export interface SessionList extends DataGaps {
	/** The newest sessions, at most MAX_LISTED_SESSIONS. */
	sessions: SessionSummary[];
	/** All sessions found, so that a page can say how many it does not list. */
	totalSessions: number;
}

/** Only for the length of the list. Counts and start times always come from all rows. */
const MAX_LISTED_SESSIONS = 20;

// ---------------------------------------------------------------------------
// Evaluations — JSON file per evaluation in ~/.omcustom/evaluations/
// ---------------------------------------------------------------------------

async function ensureEvalDir(): Promise<void> {
	try {
		await mkdir(EVAL_DIR, { recursive: true });
	} catch {
		// already exists or unwritable — ignore
	}
}

/** An evaluation in the list: with the time that it is sorted by, or null when that is unknown. */
export type ListedEvaluation = Omit<Evaluation, 'evaluatedAt'> & { evaluatedAt: string | null };

export async function getEvaluations(): Promise<ListedEvaluation[]> {
	await ensureEvalDir();

	let files: string[];
	try {
		files = await readdir(EVAL_DIR);
	} catch {
		return [];
	}

	const evaluations: Array<[time: number | null, Evaluation]> = [];
	for (const file of files) {
		if (!file.endsWith('.json')) continue;
		try {
			const content = await readFile(join(EVAL_DIR, file), 'utf-8');
			const parsed = JSON.parse(content) as Evaluation;
			// The file is not checked: evaluatedAt can be missing.
			evaluations.push([timeOf(String(parsed.evaluatedAt)), parsed]);
		} catch {
			// Skip malformed files
		}
	}

	// Newest first, an evaluation without a known time last
	return evaluations
		.sort(([a], [b]) => (b ?? -Infinity) - (a ?? -Infinity) || 0)
		.map(([time, evaluation]) => ({
			...evaluation,
			evaluatedAt: time === null ? null : isoTime(time)
		}));
}

export async function getEvaluation(id: string): Promise<Evaluation | null> {
	// Sanitize id — no path traversal
	const safeId = id.replace(/[^a-zA-Z0-9-_]/g, '');
	const filePath = join(EVAL_DIR, `${safeId}.json`);
	try {
		const content = await readFile(filePath, 'utf-8');
		return JSON.parse(content) as Evaluation;
	} catch {
		return null;
	}
}

export async function saveEvaluation(
	data: Omit<Evaluation, 'id'>
): Promise<Evaluation> {
	await ensureEvalDir();
	const id = randomUUID();
	const evaluation: Evaluation = { id, ...data };
	const filePath = join(EVAL_DIR, `${id}.json`);
	await writeFile(filePath, JSON.stringify(evaluation, null, 2), 'utf-8');
	return evaluation;
}

// ---------------------------------------------------------------------------
// Session summaries
// ---------------------------------------------------------------------------

export async function getSessionSummaries(): Promise<SessionList> {
	const known = readKnownCalls();
	const { sessions: totals, partialSessions } = known;

	// Index the evaluations by session, and include sessions that have nothing else.
	const evalsBySession = new Map<string, ListedEvaluation[]>();
	for (const ev of await getEvaluations()) {
		if (!evalsBySession.has(ev.sessionId)) evalsBySession.set(ev.sessionId, []);
		evalsBySession.get(ev.sessionId)!.push(ev);
		if (!totals.has(ev.sessionId)) totals.set(ev.sessionId, { count: 0, startedAt: null });
	}

	// Newest first, then the sessions whose start is unknown. The ID makes the order repeatable.
	const ordered = [...totals].sort(
		([idA, a], [idB, b]) =>
			(b.startedAt ?? -Infinity) - (a.startedAt ?? -Infinity) || (idA < idB ? -1 : 1)
	);
	const summaries: SessionSummary[] = [];
	for (const [sessionId, { count, startedAt }] of ordered.slice(0, MAX_LISTED_SESSIONS)) {
		const sessionEvals = evalsBySession.get(sessionId) ?? [];
		const scores = sessionEvals.map((e) => e.score).filter((s) => s >= 1 && s <= 5);
		const avgScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

		summaries.push({
			sessionId,
			partial: partialSessions.has(sessionId),
			startedAt: startedAt === null ? null : isoTime(startedAt),
			agentCount: count,
			evaluationCount: sessionEvals.length,
			avgScore
		});
	}

	return {
		sessions: summaries,
		totalSessions: ordered.length,
		partial: known.partial,
		databaseProblem: known.databaseProblem,
		matchedByGuess: known.matchedByGuess
	};
}
