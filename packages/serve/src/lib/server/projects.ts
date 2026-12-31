import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import { homedir, userInfo } from 'os';
import { basename, join } from 'path';
import { getProjectRoot } from './data.js';

export interface ServeProjectInfo {
	name: string;
	slug: string;
	path: string;
}

/** The part of the registry file (src/core/registry.ts) that is used here: the paths are the keys. */
interface Registry {
	projects: Record<string, unknown>;
}

const CACHE_TTL_MS = 30_000;

// Module-level cache
let _cachedProjects: ServeProjectInfo[] | null = null;
let _cacheTimestamp = 0;

function slugify(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '');
}

/**
 * The part of an address that selects a project. The hash of the registered path is always there:
 * the slug then never depends on other projects, so a bookmark cannot open another one, and a
 * folder name without Latin letters or digits has a slug too.
 */
export function projectSlug(projectPath: string): string {
	const hash = createHash('sha256').update(projectPath).digest('hex').slice(0, 8);
	return `${slugify(basename(projectPath)) || 'project'}-${hash}`;
}

/** Where the CLI keeps the registry: the rule of `registryDir()` in src/core/registry.ts. */
function registryPath(): string {
	const home = () => process.env.HOME || homedir() || userInfo().homedir;
	const dir = process.env.OMCUSTOM_REGISTRY_DIR || join(home(), '.oh-my-customcode');
	return join(dir, 'projects.json');
}

/**
 * Read the local registry file directly.
 * Avoids cross-package imports by reading the JSON file via fs.
 */
async function readLocalRegistry(): Promise<Registry> {
	try {
		const content = await readFile(registryPath(), 'utf-8');
		const parsed = JSON.parse(content) as unknown;
		if (
			typeof parsed === 'object' &&
			parsed !== null &&
			'projects' in parsed &&
			typeof (parsed as Registry).projects === 'object'
		) {
			return parsed as Registry;
		}
		return { projects: {} };
	} catch {
		return { projects: {} };
	}
}

/**
 * Find all omcustom projects on the machine via the local registry, sorted by the name of their
 * folder and, for the same name, by path.
 * Falls back gracefully to an empty list if the registry cannot be read.
 * Results are cached for 30 seconds.
 */
export async function findProjectsForServe(): Promise<ServeProjectInfo[]> {
	const now = Date.now();
	if (_cachedProjects && now - _cacheTimestamp < CACHE_TTL_MS) {
		return _cachedProjects;
	}

	const results: ServeProjectInfo[] = [];

	try {
		const registry = await readLocalRegistry();

		for (const path of Object.keys(registry.projects)) {
			results.push({ name: basename(path), slug: projectSlug(path), path });
		}
	} catch {
		// Registry unavailable — return empty list rather than crashing
	}

	results.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));

	_cachedProjects = results;
	_cacheTimestamp = now;

	return results;
}

/**
 * The project that `?project=` selects, for the pages and for what they save. Besides the slug the
 * name of the folder is accepted, as in addresses from before the hash, when only one project has it.
 */
export async function selectProject(wanted: string | null): Promise<{
	projects: ServeProjectInfo[];
	root: string;
	/** The slug of the project, or `wanted` when nobody knows it. */
	selectedProject: string | null;
	/** Set when several projects have the name: what to use instead. */
	ambiguous?: string;
	/** True when nobody knows the project; `root` is then the default one, to show, not to write. */
	projectNotFound: boolean;
}> {
	const projects = await findProjectsForServe();
	const bySlug = projects.filter((p) => p.slug === wanted);
	const found =
		bySlug.length > 0
			? bySlug
			: projects.filter((p) => wanted && (p.name === wanted || slugify(p.name) === wanted));
	const match = found.length === 1 ? found[0] : undefined;
	return {
		projects,
		root: match?.path ?? (await getProjectRoot()),
		selectedProject: match?.slug ?? wanted,
		ambiguous:
			found.length > 1
				? `Several projects are named "${wanted}". Use one of these:\n${found.map((p) => `?project=${p.slug} (${p.path})`).join('\n')}`
				: undefined,
		projectNotFound: Boolean(wanted) && !match
	};
}
