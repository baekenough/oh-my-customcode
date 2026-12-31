import { execFile } from 'child_process';
import { promisify } from 'util';
import { parseFrontmatter } from './frontmatter.js';

const execFileAsync = promisify(execFile);

// The text of a web form becomes the prompt of a process in the user's project. Whatever that text
// asks for, the process may only answer.
const ANSWER_ONLY = [
	'--print',
	// No built-in tool: it cannot read, write, run or fetch anything.
	'--tools',
	'',
	// No tools of MCP servers either.
	'--strict-mcp-config',
	// No hooks, plugins, skills or CLAUDE.md of the project or the user: a hook would run commands.
	'--safe-mode',
	// Nothing to resume.
	'--no-session-persistence'
];

// Measured with 2.1.358: 11 to 17 s for a short request, 71 s for a guide with 15 topics.
const TIMEOUT_MS = 180_000;

async function ask(prompt: string, projectRoot: string): Promise<string> {
	const running = execFileAsync('claude', ANSWER_ONLY, {
		timeout: TIMEOUT_MS,
		maxBuffer: 1024 * 1024,
		cwd: projectRoot
	});
	// The prompt goes through stdin: --tools takes a list and would swallow an argument after it, and
	// the text stays out of the process list. An early exit of claude is reported by `running`.
	running.child.stdin?.on('error', () => undefined);
	running.child.stdin?.end(prompt);

	const { stdout } = await running;
	return stripCodeBlock(stdout.trim());
}

export async function isClaudeAvailable(): Promise<boolean> {
	try {
		await execFileAsync('which', ['claude']);
		return true;
	} catch {
		return false;
	}
}

function stripCodeBlock(raw: string): string {
	// Remove leading ```markdown / ```yaml / ``` and trailing ```
	const fenced = raw.match(/^```[a-z]*\n([\s\S]*?)\n```$/);
	if (fenced) return fenced[1].trim();
	return raw;
}

export interface GeneratedDefinition {
	name: string;
	/** One line, for the one-line field of the page. */
	description: string;
	frontmatter: Record<string, unknown>;
	body: string;
	raw: string;
}

const oneLine = (value: unknown): string =>
	typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

/** Reads an answer that must be an agent or a skill. Throws when it is not usable. */
export function readDefinition(raw: string): GeneratedDefinition {
	const { frontmatter, body } = parseFrontmatter(raw);
	const name = oneLine(frontmatter.name);
	const description = oneLine(frontmatter.description);
	if (!name || !description || !body.trim()) {
		throw new Error('the answer has no name, no description or no body');
	}
	return { name, description, frontmatter, body, raw };
}

/** Reads an answer that must be a guide. Throws when it is not usable. */
export function readGuide(raw: string): string {
	if (!/^# \S/.test(raw)) {
		throw new Error('the answer does not start with a title');
	}
	return raw;
}

export async function generateAgentWithClaude(
	naturalLanguageInput: string,
	projectRoot: string
): Promise<GeneratedDefinition> {
	return readDefinition(await ask(buildPrompt(naturalLanguageInput), projectRoot));
}

export async function generateSkillWithClaude(
	naturalLanguageInput: string,
	projectRoot: string
): Promise<GeneratedDefinition> {
	return readDefinition(await ask(buildSkillPrompt(naturalLanguageInput), projectRoot));
}

export async function generateGuideWithClaude(
	naturalLanguageInput: string,
	projectRoot: string
): Promise<string> {
	return readGuide(await ask(buildGuidePrompt(naturalLanguageInput), projectRoot));
}

function buildGuidePrompt(input: string): string {
	return `You are a guide document generator for oh-my-customcode.

Generate a complete guide README.md file based on this description:
"${input}"

Guides are pure markdown reference documents with NO frontmatter. They live in guides/{name}/README.md.

The file must follow this structure:

# {Guide Title}

## Overview
{Brief description of what this guide covers}

## Key Concepts
{Core concepts and terminology}

## Best Practices
{Recommended patterns and approaches}

## Examples
{Practical code examples or scenarios}

## References
{Links to official docs, related guides}

Rules:
- NO frontmatter (no --- blocks)
- Write in English
- Include practical, actionable content
- Use code blocks with language tags for examples
- Keep sections focused and concise

Output ONLY the markdown content. No explanations, no code blocks wrapping the output.`;
}

function buildSkillPrompt(input: string): string {
	return `You are a skill file generator for oh-my-customcode.

Generate a complete skill SKILL.md file based on this description:
"${input}"

The file must follow this exact format:

---
name: {kebab-case-name}
description: {one-line English description}
scope: {core | harness | package}
---

## When to Use

{When this skill should be invoked}

## Instructions

{Step-by-step instructions for the agent executing this skill}

## Checklist

{Verification checklist}

Rules:
- name must be kebab-case
- Use existing naming conventions: *-best-practices for tech expertise, *-routing for orchestration
- description must be in English, one line
- scope: core for universal tools, harness for agent/skill management, package for package-specific
- Do not add "context: fork" to a skill that routes, delegates or needs the conversation; it fits only self-contained work that gets everything from its arguments and starts no agent
- Body sections in English

Output ONLY the markdown file content. No explanations, no code blocks.`;
}

function buildPrompt(input: string): string {
	return `You are an agent file generator for oh-my-customcode.

Generate a complete agent markdown file based on this description:
"${input}"

The file must follow this exact format:

---
name: {kebab-case-name}
description: {one-line English description}
model: {sonnet | opus | haiku | claude-sonnet-5-6 | claude-opus-5-6 | claude-sonnet-5-5 | claude-opus-5-5 | claude-sonnet-5 | claude-opus-5}
tools:
  - Read
  - Write
  - Edit
  - Grep
  - Glob
  - Bash
---

# {Agent Title}

## Role
{What this agent does}

## Capabilities
{Bullet list of capabilities}

## Workflow
{Numbered steps}

Rules:
- name must be kebab-case (e.g., lang-rust-expert, be-fastapi-expert)
- Use existing naming conventions: lang-* for languages, be-* for backends, fe-* for frontends, de-* for data engineering, db-* for databases, infra-* for infrastructure, mgr-* for managers, sec-* for security, qa-* for QA, arch-* for architecture, tool-* for tooling
- description must be in English, one line
- model: use sonnet for general tasks, opus for complex reasoning/architecture, haiku for simple/fast tasks; use the full model ID claude-sonnet-5-6/claude-opus-5-6 when the description explicitly requests the newest model generation, or, when it names a previous generation, the ID of that generation: claude-sonnet-5-5/claude-opus-5-5 for 5.5, claude-sonnet-5/claude-opus-5 for 5 (short aliases like sonnet5/opus5/sonnet5.6/opus5.6 are invalid in frontmatter)
- tools: always include Read, Grep, Glob. Add Write, Edit for code modification. Add Bash for execution.
- Body sections in English

Output ONLY the markdown file content. No explanations, no code blocks, no surrounding text.`;
}
