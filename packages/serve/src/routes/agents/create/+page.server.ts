import { error, fail, redirect } from '@sveltejs/kit';
import { projectLink } from '#lib/project-link.js';
import type { Actions, PageServerLoad } from './$types';
import { getAgents, getSkills } from '#lib/server/data.js';
import { parseNaturalLanguage, buildAgentMarkdown } from '#lib/server/agent-generator.js';
import {
	checkContent,
	checkName,
	checkTarget,
	createFile,
	projectToWrite,
	saveLocked,
	saveTarget
} from '#lib/server/save-definition.js';
import { isClaudeAvailable, generateAgentWithClaude } from '#lib/server/claude-cli.js';

export const load: PageServerLoad = async ({ url }) => {
	const project = await projectToWrite(url);
	if (project.refusal) error(project.refusal.status, project.refusal.error);

	const { root } = project;
	const [agents, skills] = await Promise.all([getAgents(root), getSkills(root)]);
	const claudeAvailable = await isClaudeAvailable();
	const { outside = '' } = await saveTarget(root, '.claude', 'agents');
	return {
		agentNames: agents.map((a) => a.name),
		skillNames: skills.map((s) => s.name),
		claudeAvailable,
		root,
		folder: `${root}/.claude/agents`,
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
				const { name, description, frontmatter, body, raw } = await generateAgentWithClaude(input, project.root);

				return {
					success: true,
					mode: 'claude' as const,
					name,
					description,
					model: String(frontmatter.model ?? 'sonnet'),
					domain: String(frontmatter.domain ?? 'universal'),
					tools: arrayField(frontmatter.tools),
					skills: arrayField(frontmatter.skills),
					body,
					raw
				};
			} catch (err) {
				// Claude CLI failed — fall back to keyword parser
				console.warn('[claude-cli] Claude generation failed, falling back to keyword parser:', err);
				const generated = parseNaturalLanguage(input);
				const markdown = buildAgentMarkdown(generated);
				return {
					success: true,
					mode: 'keyword-fallback' as const,
					name: generated.name,
					description: generated.description,
					model: generated.model,
					domain: generated.domain,
					tools: generated.tools,
					skills: generated.skills,
					body: generated.body,
					raw: markdown
				};
			}
		} else {
			const generated = parseNaturalLanguage(input);
			const markdown = buildAgentMarkdown(generated);
			return {
				success: true,
				mode: 'keyword' as const,
				name: generated.name,
				description: generated.description,
				model: generated.model,
				domain: generated.domain,
				tools: generated.tools,
				skills: generated.skills,
				body: generated.body,
				raw: markdown
			};
		}
	},

	// Save agent file
	save: async ({ request, url }) => {
		const data = await request.formData();
		const content = String(data.get('content') ?? '');
		const { name, error: nameError } = checkName(String(data.get('name') ?? ''), 'Agent', 'my-agent-expert');

		if (nameError) {
			return fail(400, { error: nameError });
		}
		if (!content.trim()) {
			return fail(400, { error: 'Agent content is required' });
		}
		const mismatch = checkContent(content, name, ['description', 'model', 'tools']);
		if (mismatch) {
			return fail(400, { error: mismatch });
		}

		const project = await projectToWrite(url, String(data.get('root') ?? ''));
		if (project.refusal) {
			return fail(project.refusal.status, { error: project.refusal.error });
		}
		const refusal = await saveLocked(project.root, async () => {
			const target = await saveTarget(project.root, '.claude', 'agents');
			const reason = checkTarget(target, String(data.get('outside') ?? ''));
			if (reason) return reason;
			const created = await createFile(target.dir, `${name}.md`, content);
			return created
				? undefined
				: { error: `Agent "${name}" already exists. Choose a different name.` };
		});
		if (refusal) {
			return fail(409, refusal);
		}

		throw redirect(303, projectLink(`/agents/${name}`, project.slug));
	}
};

function arrayField(val: unknown): string[] {
	if (Array.isArray(val)) return val.map(String);
	if (typeof val === 'string') return [val];
	return [];
}
