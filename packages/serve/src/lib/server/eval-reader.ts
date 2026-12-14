import { readFile, writeFile, readdir, mkdir } from 'fs/promises';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { findTaskOutcomeFiles, readOwnedStateFile } from './state-file.js';

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

const HOME = process.env.HOME ?? process.env.USERPROFILE ?? '~';
const EVAL_DIR = join(HOME, '.omcustom', 'evaluations');

/**
 * Path of the eval-core database. Mirrors eval-core's default `sqlitePath`
 * (packages/eval-core/src/types/config.ts: `~/.omcustom/eval.db`). eval-core has no
 * environment override; its only override is the per-command `--db-path` CLI option,
 * which serve has no counterpart for, so the default is the only path serve reads.
 */
export function resolveEvalCoreDbPath(home: string = HOME): string {
	return join(home, '.omcustom', 'eval.db');
}

const EVAL_CORE_DB_PATH = resolveEvalCoreDbPath();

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
	startedAt: string;
	agentCount: number;
	evaluationCount: number;
	avgScore: number | null;
}

export interface TaskOutcome {
	agent_type?: string;
	outcome?: string;
	model?: string;
	timestamp?: string;
	session_id?: string;
}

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

export async function getEvaluations(): Promise<Evaluation[]> {
	await ensureEvalDir();

	let files: string[];
	try {
		files = await readdir(EVAL_DIR);
	} catch {
		return [];
	}

	const evaluations: Evaluation[] = [];
	for (const file of files) {
		if (!file.endsWith('.json')) continue;
		try {
			const content = await readFile(join(EVAL_DIR, file), 'utf-8');
			const parsed = JSON.parse(content) as Evaluation;
			evaluations.push(parsed);
		} catch {
			// Skip malformed files
		}
	}

	// Sort newest first
	return evaluations.sort(
		(a, b) => new Date(b.evaluatedAt).getTime() - new Date(a.evaluatedAt).getTime()
	);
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
// Session summaries — derived from <state dir>/.claude-task-outcomes-<PPID> JSONL files (state dir =
// OMCUSTOM_STATE_DIR or the per-user omcustom-state-<uid> directory, #2048), or only
// OMCUSTOM_TASK_OUTCOMES_FILE when set (#2021; see state-file.ts)
// ---------------------------------------------------------------------------

function readTaskOutcomesSync(): TaskOutcome[] {
	const outcomes: TaskOutcome[] = [];
	for (const file of findTaskOutcomeFiles()) {
		// null = refused (FIFO, symlink, hard link, foreign owner, oversized) or unreadable
		const content = readOwnedStateFile(file);
		if (content === null) continue;
		for (const line of content.split('\n')) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				outcomes.push(JSON.parse(trimmed) as TaskOutcome);
			} catch {
				// Skip malformed lines
			}
		}
	}
	return outcomes;
}

function readEvalCoreSessionsSync(): TaskOutcome[] {
	try {
		// eslint-disable-next-line @typescript-eslint/no-require-imports
		const { Database } = require('bun:sqlite') as { Database: new (path: string, options?: { readonly?: boolean }) => { query: (sql: string) => { all: () => unknown[] }; close: () => void } };
		const db = new Database(EVAL_CORE_DB_PATH, { readonly: true });
		const rows = db.query(`
			SELECT agent_type, outcome, model, timestamp, session_id
			FROM agent_invocations
			ORDER BY timestamp DESC
			LIMIT 1000
		`).all() as Array<{
			agent_type: string;
			outcome: string;
			model: string;
			timestamp: string;
			session_id: string;
		}>;
		db.close();

		return rows.map((r) => ({
			agent_type: r.agent_type,
			outcome: r.outcome,
			model: r.model,
			timestamp: r.timestamp,
			session_id: r.session_id
		}));
	} catch {
		return [];
	}
}

export async function getSessionSummaries(): Promise<SessionSummary[]> {
	// Primary: eval-core DB (persistent across sessions)
	const dbOutcomes = readEvalCoreSessionsSync();
	// Secondary: hook state-dir JSONL (live session data)
	const tmpOutcomes = readTaskOutcomesSync();

	// Merge, deduplicating by session_id + timestamp + agent_type
	const seen = new Set<string>();
	const outcomes: TaskOutcome[] = [];

	for (const o of [...tmpOutcomes, ...dbOutcomes]) {
		const key = `${o.session_id ?? ''}:${o.timestamp ?? ''}:${o.agent_type ?? ''}`;
		if (!seen.has(key)) {
			seen.add(key);
			outcomes.push(o);
		}
	}

	const evaluations = await getEvaluations();

	// Group outcomes by session_id
	const sessionMap = new Map<string, TaskOutcome[]>();
	for (const outcome of outcomes) {
		const sid = outcome.session_id ?? 'unknown';
		if (!sessionMap.has(sid)) sessionMap.set(sid, []);
		sessionMap.get(sid)!.push(outcome);
	}

	// Build evaluation index by sessionId
	const evalsBySession = new Map<string, Evaluation[]>();
	for (const ev of evaluations) {
		if (!evalsBySession.has(ev.sessionId)) evalsBySession.set(ev.sessionId, []);
		evalsBySession.get(ev.sessionId)!.push(ev);
	}

	// Include sessions that have evaluations but no JSONL data
	for (const ev of evaluations) {
		if (!sessionMap.has(ev.sessionId)) {
			sessionMap.set(ev.sessionId, []);
		}
	}

	const summaries: SessionSummary[] = [];
	for (const [sessionId, sessionOutcomes] of sessionMap) {
		const timestamps = sessionOutcomes
			.map((o) => o.timestamp)
			.filter(Boolean)
			.sort() as string[];
		const startedAt = timestamps[0] ?? new Date().toISOString();
		const sessionEvals = evalsBySession.get(sessionId) ?? [];
		const scores = sessionEvals.map((e) => e.score).filter((s) => s >= 1 && s <= 5);
		const avgScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

		summaries.push({
			sessionId,
			startedAt,
			agentCount: sessionOutcomes.length,
			evaluationCount: sessionEvals.length,
			avgScore
		});
	}

	// Sort by startedAt descending (most recent first)
	return summaries
		.sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
		.slice(0, 20); // Show latest 20 sessions
}
