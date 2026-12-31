import type { PageServerLoad } from './$types';
import { getEvaluations, getSessionSummaries } from '#lib/server/eval-reader.js';

export const load: PageServerLoad = async () => {
	const [evaluations, sessionList] = await Promise.all([
		getEvaluations(),
		getSessionSummaries()
	]);
	return { evaluations, ...sessionList };
};
