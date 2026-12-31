import { error, fail, redirect } from '@sveltejs/kit';
import { projectLink } from '#lib/project-link.js';
import type { Actions, PageServerLoad } from './$types';
import { getSkills } from '#lib/server/data.js';
import { parseSkillNaturalLanguage, buildSkillMarkdown } from '#lib/server/skill-generator.js';
import {
	checkContent,
	checkName,
	checkTarget,
	createFolder,
	projectToWrite,
	saveLocked,
	saveTarget
} from '#lib/server/save-definition.js';
import { isClaudeAvailable, generateSkillWithClaude } from '#lib/server/claude-cli.js';

export const load: PageServerLoad = async ({ url }) => {
	const project = await projectToWrite(url);
	if (project.refusal) error(project.refusal.status, project.refusal.error);

	const { root } = project;
	const skills = await getSkills(root);
	const claudeAvailable = await isClaudeAvailable();
	const { outside = '' } = await saveTarget(root, '.claude', 'skills');
	return {
		skillFolders: skills.map((s) => s.folder),
		claudeAvailable,
		root,
		folder: `${root}/.claude/skills`,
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
				const { name, description, frontmatter, body, raw } = await generateSkillWithClaude(input, project.root);

				return {
					success: true,
					mode: 'claude' as const,
					name,
					description,
					scope: String(frontmatter.scope ?? 'core'),
					contextFork: frontmatter.context === 'fork',
					body,
					raw
				};
			} catch (err) {
				// Claude CLI failed — fall back to keyword parser
				console.warn('[claude-cli] Claude generation failed, falling back to keyword parser:', err);
				const generated = parseSkillNaturalLanguage(input);
				const markdown = buildSkillMarkdown(generated);
				return {
					success: true,
					mode: 'keyword-fallback' as const,
					name: generated.name,
					description: generated.description,
					scope: generated.scope,
					contextFork: generated.contextFork,
					body: generated.body,
					raw: markdown
				};
			}
		} else {
			const generated = parseSkillNaturalLanguage(input);
			const markdown = buildSkillMarkdown(generated);
			return {
				success: true,
				mode: 'keyword' as const,
				name: generated.name,
				description: generated.description,
				scope: generated.scope,
				contextFork: generated.contextFork,
				body: generated.body,
				raw: markdown
			};
		}
	},

	// Save skill file
	save: async ({ request, url }) => {
		const data = await request.formData();
		const content = String(data.get('content') ?? '');
		const { name, error: nameError } = checkName(String(data.get('name') ?? ''), 'Skill', 'go-best-practices');

		if (nameError) {
			return fail(400, { error: nameError });
		}
		if (!content.trim()) {
			return fail(400, { error: 'Skill content is required' });
		}
		const mismatch = checkContent(content, name, ['description']);
		if (mismatch) {
			return fail(400, { error: mismatch });
		}

		const project = await projectToWrite(url, String(data.get('root') ?? ''));
		if (project.refusal) {
			return fail(project.refusal.status, { error: project.refusal.error });
		}
		const refusal = await saveLocked(project.root, async () => {
			const target = await saveTarget(project.root, '.claude', 'skills');
			const reason = checkTarget(target, String(data.get('outside') ?? ''));
			if (reason) return reason;
			const created = await createFolder(target.dir, name, 'SKILL.md', content);
			return created
				? undefined
				: { error: `Skill "${name}" already exists. Choose a different name.` };
		});
		if (refusal) {
			return fail(409, refusal);
		}

		throw redirect(303, projectLink(`/skills/${name}`, project.slug));
	}
};
