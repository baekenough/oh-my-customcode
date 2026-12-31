import { readdir, readFile, realpath, stat } from 'fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'path';
import { parseFrontmatter } from './frontmatter.js';

// ---------------------------------------------------------------------------
// Project root resolution
// ---------------------------------------------------------------------------

async function findProjectRoot(startDir: string): Promise<string> {
	let dir = startDir;
	for (let i = 0; i < 20; i++) {
		try {
			await stat(join(dir, 'CLAUDE.md'));
			return dir;
		} catch {
			const parent = join(dir, '..');
			if (parent === dir) break;
			dir = parent;
		}
	}

	// fallback — use cwd
	return startDir;
}

let _rootPromise: Promise<string> | null = null;

export async function getProjectRoot(): Promise<string> {
	// Always honor env var (may change between server restarts via child_process).
	// Only OMCUSTOM_PROJECT_ROOT is read; the former OMX_PROJECT_ROOT name is not supported.
	if (process.env.OMCUSTOM_PROJECT_ROOT) {
		return process.env.OMCUSTOM_PROJECT_ROOT;
	}
	// Cache the filesystem traversal result for the process lifetime
	if (!_rootPromise) {
		_rootPromise = findProjectRoot(process.cwd());
	}
	return _rootPromise;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface AgentInfo {
	name: string;
	description: string;
	model: string;
	domain: string;
	tools: string[];
	skills: string[];
	frontmatter: Record<string, unknown>;
	body: string;
}

export interface SkillInfo {
	/** `name:` of the file; it can differ from the folder. */
	name: string;
	/** The folder: this is what its page is opened with. */
	folder: string;
	description: string;
	scope: string;
	contextFork: boolean;
	frontmatter: Record<string, unknown>;
	body: string;
}

export interface GuideInfo {
	name: string;
	exists: boolean;
	/** The file that opens first; empty when the guide has no Markdown file. */
	file: string;
}

export interface GuideDetail {
	name: string;
	/** The file in `body`; empty when the guide has no Markdown file. */
	file: string;
	/** All Markdown files of the guide. */
	files: string[];
	body: string;
	frontmatter: Record<string, unknown>;
}

export interface RuleInfo {
	name: string;
	/** The file name without `.md`: this is what its page is opened with. */
	file: string;
	id: string;
	priority: string;
	description: string;
	frontmatter: Record<string, unknown>;
	body: string;
}

// ---------------------------------------------------------------------------
// Agents
// ---------------------------------------------------------------------------

export async function getAgents(root: string): Promise<AgentInfo[]> {
	const dir = join(root, '.claude', 'agents');
	let files: string[];
	try {
		files = await readdir(dir);
	} catch {
		return [];
	}

	const agents: AgentInfo[] = [];
	for (const file of files) {
		if (!file.endsWith('.md')) continue;
		const name = basename(file, '.md');
		let content: string;
		try {
			content = await readFile(join(dir, file), 'utf-8');
		} catch {
			continue; // e.g. a link to nothing
		}
		const { frontmatter, body } = parseFrontmatter(content);

		agents.push({
			name,
			description: String(frontmatter.description ?? ''),
			model: String(frontmatter.model ?? 'sonnet'),
			domain: String(frontmatter.domain ?? ''),
			tools: arrayField(frontmatter.tools),
			skills: arrayField(frontmatter.skills),
			frontmatter,
			body
		});
	}

	return agents.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getAgent(root: string, name: string): Promise<AgentInfo | null> {
	const filePath = join(root, '.claude', 'agents', `${name}.md`);
	let content: string;
	try {
		content = await readFile(filePath, 'utf-8');
	} catch {
		return null;
	}
	const { frontmatter, body } = parseFrontmatter(content);
	return {
		name,
		description: String(frontmatter.description ?? ''),
		model: String(frontmatter.model ?? 'sonnet'),
		domain: String(frontmatter.domain ?? ''),
		tools: arrayField(frontmatter.tools),
		skills: arrayField(frontmatter.skills),
		frontmatter,
		body
	};
}

// ---------------------------------------------------------------------------
// Skills
// ---------------------------------------------------------------------------

export async function getSkills(root: string): Promise<SkillInfo[]> {
	const dir = join(root, '.claude', 'skills');
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return [];
	}

	const skills: SkillInfo[] = [];
	for (const entry of entries) {
		const skillFile = join(dir, entry, 'SKILL.md');
		let content: string;
		try {
			content = await readFile(skillFile, 'utf-8');
		} catch {
			continue;
		}
		const { frontmatter, body } = parseFrontmatter(content);
		skills.push({
			name: String(frontmatter.name ?? entry),
			folder: entry,
			description: String(frontmatter.description ?? ''),
			scope: String(frontmatter.scope ?? 'core'),
			contextFork: frontmatter.context === 'fork',
			frontmatter,
			body
		});
	}

	return skills.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getSkill(root: string, name: string): Promise<SkillInfo | null> {
	const skillFile = join(root, '.claude', 'skills', name, 'SKILL.md');
	let content: string;
	try {
		content = await readFile(skillFile, 'utf-8');
	} catch {
		return null;
	}
	const { frontmatter, body } = parseFrontmatter(content);
	return {
		name: String(frontmatter.name ?? name),
		folder: name,
		description: String(frontmatter.description ?? ''),
		scope: String(frontmatter.scope ?? 'core'),
		contextFork: frontmatter.context === 'fork',
		frontmatter,
		body
	};
}

/** The skill that an agent or another skill refers to: by its folder or by its `name:`. */
export function findSkill(skills: SkillInfo[], reference: string): SkillInfo | undefined {
	return (
		skills.find((skill) => skill.folder === reference) ??
		skills.find((skill) => skill.name === reference)
	);
}

// ---------------------------------------------------------------------------
// Guides
// ---------------------------------------------------------------------------

function isInside(folder: string, path: string): boolean {
	const rest = relative(folder, path);
	return rest !== '' && rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** The real folder of a guide. Null when there is none, or when the name or a link leads out of guides/. */
async function guideFolder(root: string, name: string): Promise<string | null> {
	if (name !== basename(name)) return null;
	try {
		const guides = await realpath(join(root, 'guides'));
		const folder = await realpath(join(guides, name));
		return isInside(guides, folder) && (await stat(folder)).isDirectory() ? folder : null;
	} catch {
		return null;
	}
}

/** The Markdown files directly in a guide's folder, sorted. A link that leads out of it does not count. */
async function guideFiles(folder: string): Promise<string[]> {
	const files: string[] = [];
	for (const file of await readdir(folder)) {
		if (!file.endsWith('.md') || file.startsWith('.')) continue;
		try {
			const path = await realpath(join(folder, file));
			if (isInside(folder, path) && (await stat(path)).isFile()) files.push(file);
		} catch {
			// a link to nothing
		}
	}
	return files.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function mainGuideFile(files: string[]): string | undefined {
	return ['README.md', 'index.md'].find((file) => files.includes(file));
}

export async function getGuides(root: string): Promise<GuideInfo[]> {
	const dir = join(root, 'guides');
	let entries: string[];
	try {
		entries = await readdir(dir);
	} catch {
		return [];
	}

	const guides: GuideInfo[] = [];
	for (const entry of entries) {
		try {
			const folder = await guideFolder(root, entry);
			if (!folder) continue;
			const files = await guideFiles(folder);
			guides.push({ name: entry, exists: true, file: mainGuideFile(files) ?? files[0] ?? '' });
		} catch {
			// skip
		}
	}

	return guides.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * One of the guide's own Markdown files: `file`, or else README.md, index.md or the first one.
 * Null when the guide or the file does not exist.
 */
export async function getGuide(
	root: string,
	name: string,
	file?: string
): Promise<GuideDetail | null> {
	const folder = await guideFolder(root, name);
	if (!folder) return null;
	try {
		const files = await guideFiles(folder);
		if (file !== undefined && !files.includes(file)) return null;
		const shown = file ?? mainGuideFile(files) ?? files[0];
		if (!shown) return { name, file: '', files, body: '', frontmatter: {} };
		const { frontmatter, body } = parseFrontmatter(await readFile(join(folder, shown), 'utf-8'));
		return { name, file: shown, files, body, frontmatter };
	} catch {
		return null;
	}
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export async function getRules(root: string): Promise<RuleInfo[]> {
	const dir = join(root, '.claude', 'rules');
	let files: string[];
	try {
		files = await readdir(dir);
	} catch {
		return [];
	}

	const rules: RuleInfo[] = [];
	for (const file of files) {
		if (!file.endsWith('.md')) continue;
		let content: string;
		try {
			content = await readFile(join(dir, file), 'utf-8');
		} catch {
			continue; // e.g. a link to nothing
		}
		const { frontmatter, body } = parseFrontmatter(content);

		// Extract priority and ID from filename: MUST-agent-design.md or body H1
		const filenameMatch = file.match(/^(MUST|SHOULD|MAY)-(.+)\.md$/i);
		const priority = filenameMatch ? filenameMatch[1].toUpperCase() : 'UNKNOWN';
		const ruleName = filenameMatch ? filenameMatch[2] : basename(file, '.md');

		// Extract ID from body: "R007" pattern
		const idMatch = body.match(/\bR\d{3}\b/);
		const id = idMatch ? idMatch[0] : '';

		rules.push({
			name: ruleName,
			file: basename(file, '.md'),
			id,
			priority,
			description: String(frontmatter.description ?? extractFirstHeading(body)),
			frontmatter,
			body
		});
	}

	return rules.sort((a, b) => {
		// Sort: MUST first, then SHOULD, then MAY; within group by ID
		const order: Record<string, number> = { MUST: 0, SHOULD: 1, MAY: 2, UNKNOWN: 3 };
		const po = (order[a.priority] ?? 3) - (order[b.priority] ?? 3);
		if (po !== 0) return po;
		return a.id.localeCompare(b.id);
	});
}

export async function getRule(root: string, name: string): Promise<RuleInfo | null> {
	// name is the file name, or the part of it after the priority
	const dir = join(root, '.claude', 'rules');
	let files: string[];
	try {
		files = (await readdir(dir)).filter((f) => f.endsWith('.md'));
	} catch {
		return null;
	}

	// The exact file first, then a match by the name portion of the filename
	const matched = files.find((f) => f === `${name}.md`) ?? files.find((f) => {
		const base = basename(f, '.md');
		// name could be "MUST-agent-design" or just "agent-design"
		return base === name || base.toLowerCase().endsWith(`-${name}`) || base === `MUST-${name}` || base === `SHOULD-${name}` || base === `MAY-${name}`;
	});

	if (!matched) return null;

	const content = await readFile(join(dir, matched), 'utf-8');
	const { frontmatter, body } = parseFrontmatter(content);

	const filenameMatch = matched.match(/^(MUST|SHOULD|MAY)-(.+)\.md$/i);
	const priority = filenameMatch ? filenameMatch[1].toUpperCase() : 'UNKNOWN';
	const ruleName = filenameMatch ? filenameMatch[2] : basename(matched, '.md');
	const idMatch = body.match(/\bR\d{3}\b/);
	const id = idMatch ? idMatch[0] : '';

	return {
		name: ruleName,
		file: basename(matched, '.md'),
		id,
		priority,
		description: String(frontmatter.description ?? extractFirstHeading(body)),
		frontmatter,
		body
	};
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function arrayField(val: unknown): string[] {
	if (Array.isArray(val)) return val.map(String);
	if (typeof val === 'string') return [val];
	return [];
}

function extractFirstHeading(body: string): string {
	const match = body.match(/^#{1,3}\s+(.+)$/m);
	return match ? match[1].replace(/\*\*/g, '').trim() : '';
}
