import { error, fail, redirect } from '@sveltejs/kit';
import { projectLink } from '#lib/project-link.js';
import type { Actions, PageServerLoad } from './$types';
import { getGuides } from '#lib/server/data.js';
import { parseGuideNaturalLanguage } from '#lib/server/guide-generator.js';
import {
	checkName,
	checkTarget,
	createFolder,
	projectToWrite,
	saveLocked,
	saveTarget
} from '#lib/server/save-definition.js';
import { isClaudeAvailable, generateGuideWithClaude } from '#lib/server/claude-cli.js';

export const load: PageServerLoad = async ({ url }) => {
	const project = await projectToWrite(url);
	if (project.refusal) error(project.refusal.status, project.refusal.error);

	const { root } = project;
	const guides = await getGuides(root);
	const claudeAvailable = await isClaudeAvailable();
	const { outside = '' } = await saveTarget(root, 'guides');
	return {
		guideNames: guides.map((g) => g.name),
		claudeAvailable,
		root,
		folder: `${root}/guides`,
		outside
	};
};

export const actions: Actions = {
	// Parse natural language and return structured data (no file write)
	analyze: async ({ request, url }) => {
		const data = await request.formData();
		const input = String(data.get('input') ?? '').trim();

		if (!input) {
			return fail(400, { error: 'Input is required' });
		}

		const project = await projectToWrite(url);
		if (project.refusal) {
			return fail(project.refusal.status, { error: project.refusal.error });
		}

		const claudeAvailable = await isClaudeAvailable();

		if (claudeAvailable) {
			try {
				const rawOutput = await generateGuideWithClaude(input, project.root);

				// Extract name from keyword parser (heading is unused)
				const keywordGuide = parseGuideNaturalLanguage(input);
				const name = keywordGuide.name; // always use keyword parser for name

				return {
					success: true,
					mode: 'claude' as const,
					name,
					body: rawOutput
				};
			} catch (err) {
				// Claude CLI failed — fall back to keyword parser
				console.warn('[claude-cli] Claude generation failed, falling back to keyword parser:', err);
				const generated = parseGuideNaturalLanguage(input);
				return {
					success: true,
					mode: 'keyword-fallback' as const,
					name: generated.name,
					body: generated.body
				};
			}
		} else {
			const generated = parseGuideNaturalLanguage(input);
			return {
				success: true,
				mode: 'keyword' as const,
				name: generated.name,
				body: generated.body
			};
		}
	},

	// Save guide file
	save: async ({ request, url }) => {
		const data = await request.formData();
		const body = String(data.get('body') ?? '');
		const { name, error: nameError } = checkName(String(data.get('name') ?? ''), 'Guide', 'react-hooks');

		if (nameError) {
			return fail(400, { error: nameError });
		}
		if (!body.trim()) {
			return fail(400, { error: 'Guide content is required' });
		}

		const project = await projectToWrite(url, String(data.get('root') ?? ''));
		if (project.refusal) {
			return fail(project.refusal.status, { error: project.refusal.error });
		}
		const refusal = await saveLocked(project.root, async () => {
			const target = await saveTarget(project.root, 'guides');
			const reason = checkTarget(target, String(data.get('outside') ?? ''));
			if (reason) return reason;
			const created = await createFolder(target.dir, name, 'README.md', body);
			return created
				? undefined
				: { error: `Guide "${name}" already exists. Choose a different name.` };
		});
		if (refusal) {
			return fail(409, refusal);
		}

		throw redirect(303, projectLink(`/guides/${name}`, project.slug));
	}
};
