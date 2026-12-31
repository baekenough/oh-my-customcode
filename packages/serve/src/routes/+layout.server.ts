import { error } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { selectProject } from '#lib/server/projects.js';

export const load: LayoutServerLoad = async ({ url }) => {
	const { projects, root, selectedProject, ambiguous, projectNotFound } = await selectProject(
		url.searchParams.get('project')
	);
	if (ambiguous) error(404, ambiguous);

	return { projects, selectedProject, root, projectNotFound };
};
