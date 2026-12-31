import type { PageServerLoad } from './$types';
import { getGuide } from '#lib/server/data.js';
import { renderMarkdown } from '#lib/server/markdown.js';
import { guideLink } from '#lib/guide-link.js';
import { error } from '@sveltejs/kit';

export const load: PageServerLoad = async ({ params, parent, url }) => {
	const { root, selectedProject } = await parent();
	const guide = await getGuide(root, params.name, url.searchParams.get('file') ?? undefined);

	if (!guide) {
		error(404, `Guide "${params.name}" not found`);
	}

	const renderedBody = renderMarkdown(guide.body, (href) =>
		guideLink(href, guide.files, selectedProject)
	);
	return { guide, renderedBody };
};
