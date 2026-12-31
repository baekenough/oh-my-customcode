import type { PageServerLoad } from './$types';
import { getAnalytics, type AnalyticsData } from '#lib/server/analytics.js';
import { NO_GAPS } from '#lib/server/calls.js';
import { getAgents, getGuides, getRules, getSkills } from '#lib/server/data.js';

interface ProjectDetail {
	agentCount: number;
	skillCount: number;
	guideCount: number;
	ruleCount: number;
}

/** Counted by the functions of the list pages, so that both show the same numbers. */
async function getProjectDetail(root: string): Promise<ProjectDetail> {
	const [agents, skills, guides, rules] = await Promise.all([
		getAgents(root),
		getSkills(root),
		getGuides(root),
		getRules(root)
	]);
	return {
		agentCount: agents.length,
		skillCount: skills.length,
		guideCount: guides.length,
		ruleCount: rules.length
	};
}

export const load: PageServerLoad = async ({ parent }) => {
	const { root, selectedProject } = await parent();

	// Analytics loaded separately so a failure doesn't break the entire page
	let analytics: AnalyticsData | null = null;
	let gaps = NO_GAPS;
	try {
		analytics = await getAnalytics(root);
		const { partial, databaseProblem, matchedByGuess } = analytics;
		gaps = { partial, databaseProblem, matchedByGuess };
		// Treat zero-invocation data as "no analytics yet" so the UI can show
		// an appropriate empty state rather than zeros everywhere.
		if (analytics.totalInvocations === 0 && analytics.sessions.thisMonth === 0) {
			analytics = null;
		}
	} catch {
		analytics = null;
	}

	const projectDetail = await getProjectDetail(root);

	return {
		root,
		selectedProject,
		analytics,
		...gaps,
		projectDetail
	};
};
