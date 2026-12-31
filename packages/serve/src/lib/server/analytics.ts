import { readdir, readFile } from 'fs/promises';
import { join } from 'path';
import { type DataGaps, isoTime, NO_GAPS, readKnownCalls, type SessionTotal } from './calls.js';

// ---------------------------------------------------------------------------
// Public interfaces
// ---------------------------------------------------------------------------

export interface SessionStats {
	today: number;
	thisWeek: number;
	thisMonth: number;
}

export interface AgentInvocation {
	agentType: string;
	count: number;
	successRate: number;
	lastUsed: string;
}

export interface SkillInvocation {
	skill: string;
	count: number;
}

export interface AnalyticsData extends DataGaps {
	sessions: SessionStats;
	agentInvocations: AgentInvocation[];
	skillInvocations: SkillInvocation[];
	totalInvocations: number;
	successRate: number;
}

// ---------------------------------------------------------------------------
// Date window helpers
// ---------------------------------------------------------------------------

interface DateWindows {
	now: number;
	todayStart: number;
	weekStart: number;
	monthStart: number;
}

/**
 * The calendar day, week and month of now, in the time zone of the server. A week starts on Monday
 * (ISO 8601). Each period ends now: a later start comes from a wrong clock and is in no period.
 */
function getDateWindows(): DateWindows {
	const now = new Date();
	const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()];
	const daysSinceMonday = (now.getDay() + 6) % 7;
	return {
		now: now.getTime(),
		todayStart: new Date(year, month, day).getTime(),
		weekStart: new Date(year, month, day - daysSinceMonday).getTime(),
		monthStart: new Date(year, month, 1).getTime()
	};
}

// ---------------------------------------------------------------------------
// MEMORY.md Metrics table parsing
// Format: | Agent Type | Tasks | Success Rate | Avg Model | Last Used | (R011, "Metrics Section Format")
// ---------------------------------------------------------------------------

interface MemoryMetricRow {
	agentType: string;
	count: number;
	successRate: number;
	lastUsed: string;
}

function parseMetricsTable(content: string): MemoryMetricRow[] {
	// (?![\s\S]) is the end of the text: with the m flag, $ would already match after the heading.
	const metricsMatch = content.match(/^## Metrics.*$([\s\S]*?)(?=^## |(?![\s\S]))/m);
	if (!metricsMatch) return [];

	const rows: MemoryMetricRow[] = [];
	const tableLines = metricsMatch[1].split('\n');

	for (const line of tableLines) {
		// Match table data rows: | agent-type | 12 | 92% | sonnet | 2026-03-15 |
		const cellMatch = line.match(/^\|\s*([^|]+?)\s*\|\s*(\d+)\s*\|\s*(\d+(?:\.\d+)?)(%?)\s*\|/);
		if (!cellMatch) continue;

		const agentType = cellMatch[1].trim();
		// Skip header and separator rows
		if (agentType === 'Agent Type' || agentType.startsWith('-') || agentType.startsWith('=')) continue;

		const count = parseInt(cellMatch[2], 10);
		const successRateRaw = parseFloat(cellMatch[3]);
		// Handle both "92" (percent) and "0.92" (ratio)
		const isPercent = cellMatch[4] === '%' || successRateRaw > 1;
		const successRate = isPercent ? successRateRaw / 100 : successRateRaw;

		// Extract last used date from last column if present
		const lastUsedMatch = line.match(/\|\s*(\d{4}-\d{2}-\d{2})\s*\|?\s*$/);
		const lastUsed = lastUsedMatch ? lastUsedMatch[1] : '';

		if (agentType && !isNaN(count) && !isNaN(successRate)) {
			rows.push({ agentType, count, successRate, lastUsed });
		}
	}

	return rows;
}

// sys-memory-keeper has the memory scope "local" since v1.1.13; before that it was "project".
const MEMORY_SCOPES = ['agent-memory-local', 'agent-memory'];

async function readMemoryMetrics(root: string): Promise<MemoryMetricRow[]> {
	// Per agent, the first scope with a table counts: an old project copy must not be added to it.
	const rowsByAgentDir = new Map<string, MemoryMetricRow[]>();
	for (const scope of MEMORY_SCOPES) {
		const memoryBaseDir = join(root, '.claude', scope);
		let agentDirs: string[];
		try {
			agentDirs = await readdir(memoryBaseDir);
		} catch {
			continue; // No memory of this scope
		}

		for (const agentDir of agentDirs) {
			if (rowsByAgentDir.has(agentDir)) continue;
			try {
				const content = await readFile(join(memoryBaseDir, agentDir, 'MEMORY.md'), 'utf-8');
				const rows = parseMetricsTable(content);
				if (rows.length > 0) rowsByAgentDir.set(agentDir, rows);
			} catch {
				// No MEMORY.md or unreadable — skip
			}
		}
	}

	return [...rowsByAgentDir.values()].flat();
}

/** A session belongs to the period in which it started. An unknown start is in none. */
function countPeriods(sessions: Iterable<SessionTotal>): SessionStats {
	const { now, todayStart, weekStart, monthStart } = getDateWindows();
	const stats: SessionStats = { today: 0, thisWeek: 0, thisMonth: 0 };
	for (const { startedAt } of sessions) {
		if (startedAt === null || startedAt > now) continue;
		if (startedAt >= todayStart) stats.today++;
		if (startedAt >= weekStart) stats.thisWeek++;
		if (startedAt >= monthStart) stats.thisMonth++;
	}
	return stats;
}

/** Most calls first. The name makes the order repeatable. */
function byCount<T extends { count: number }>(name: (item: T) => string): (a: T, b: T) => number {
	return (a, b) => b.count - a.count || (name(a) < name(b) ? -1 : 1);
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export async function getAnalytics(root: string): Promise<AnalyticsData> {
	// A later error must not erase what the numbers lack.
	let gaps = NO_GAPS;
	try {
		const known = readKnownCalls();
		const { partial, databaseProblem, matchedByGuess } = known;
		gaps = { partial, databaseProblem, matchedByGuess };

		const sessions = countPeriods(known.sessions.values());
		const agents = [...known.agents];
		let agentInvocations: AgentInvocation[];
		let skillInvocations: SkillInvocation[];
		let totalInvocations = agents.reduce((sum, [, agent]) => sum + agent.count, 0);
		let successRate: number;

		if (totalInvocations > 0) {
			agentInvocations = agents
				.filter(([agentType]) => agentType && agentType !== 'unknown')
				.map(([agentType, { count, successCount, lastUsed }]): AgentInvocation => ({
					agentType,
					count,
					successRate: successCount / count,
					lastUsed: lastUsed === null ? '' : isoTime(lastUsed)
				}))
				.sort(byCount((agent) => agent.agentType));

			skillInvocations = [...known.skills]
				.map(([skill, count]): SkillInvocation => ({ skill, count }))
				.sort(byCount((row) => row.skill));

			successRate =
				agents.reduce((sum, [, agent]) => sum + agent.successCount, 0) / totalInvocations;
		} else {
			// Fallback to MEMORY.md metrics written by sys-memory-keeper
			const memoryRows = await readMemoryMetrics(root);

			agentInvocations = memoryRows
				.map((row): AgentInvocation => ({
					agentType: row.agentType,
					count: row.count,
					successRate: row.successRate,
					lastUsed: row.lastUsed
				}))
				.sort((a, b) => b.count - a.count);

			skillInvocations = [];

			totalInvocations = memoryRows.reduce((sum, r) => sum + r.count, 0);
			const totalSuccessFromMemory = memoryRows.reduce(
				(sum, r) => sum + Math.round(r.count * r.successRate),
				0
			);
			successRate = totalInvocations > 0 ? totalSuccessFromMemory / totalInvocations : 0;
		}

		return {
			...gaps,
			sessions,
			agentInvocations,
			skillInvocations,
			totalInvocations,
			successRate
		};
	} catch {
		return emptyAnalytics(gaps);
	}
}

function emptyAnalytics(gaps: DataGaps): AnalyticsData {
	return {
		...gaps,
		sessions: { today: 0, thisWeek: 0, thisMonth: 0 },
		agentInvocations: [],
		skillInvocations: [],
		totalInvocations: 0,
		successRate: 0
	};
}
