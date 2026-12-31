// Save steps shared by the pages that create an agent, a skill or a guide.
import { randomUUID } from 'crypto';
import {
	constants,
	copyFile,
	link,
	lstat,
	mkdir,
	realpath,
	rmdir,
	stat,
	unlink,
	writeFile
} from 'fs/promises';
import { join, sep } from 'path';
import { cleanName, fileText } from '../definition.js';
import { parseFrontmatter } from './frontmatter.js';
import {
	InterruptedInitError,
	ProjectBusyError,
	ProjectLockError,
	withProjectLock
} from './project-lock.js';
import { selectProject } from './projects.js';

const MAX_NAME_LENGTH = 64;

export type ProjectToWrite =
	| { root: string; slug: string | null; refusal?: undefined }
	| { refusal: { status: 404 | 409; error: string } };

/**
 * The project that the address selects, for a page that writes. An unknown one is refused, it does
 * not become the default. `shown` is the folder that the page named: another one can have taken its
 * place since then: the server can be started anew, and an address with only the name of a project
 * selects another one when the first is no longer registered.
 */
export async function projectToWrite(url: URL, shown?: string): Promise<ProjectToWrite> {
	const wanted = url.searchParams.get('project');
	const { root, selectedProject, ambiguous, projectNotFound } = await selectProject(wanted);
	const refuse = (status: 404 | 409, error: string): ProjectToWrite => ({
		refusal: { status, error }
	});
	if (ambiguous) return refuse(404, ambiguous);
	if (projectNotFound) return refuse(404, `The project "${wanted}" is not known.`);

	const isFolder = await stat(root).then(
		(found) => found.isDirectory(),
		() => false
	);
	if (!isFolder) return refuse(404, `The folder of the project does not exist: ${root}`);
	if (shown !== undefined && shown !== root) {
		return refuse(409, `This page was opened for ${shown || 'no project'}, but its address now selects ${root}. Reload it.`);
	}
	return { root, slug: selectedProject };
}

/** The cleaned name, or the reason why it cannot be used. A cleaned name holds no path. */
export function checkName(
	raw: string,
	kind: string,
	example: string
): { name: string; error?: string } {
	const name = cleanName(raw);
	if (!raw.trim()) return { name, error: `${kind} name is required` };
	if (!/^[a-z][a-z0-9-]*[a-z0-9]$/.test(name) || name.length > MAX_NAME_LENGTH) {
		return {
			name,
			error: `Invalid ${kind.toLowerCase()} name: "${raw.trim()}". Use kebab-case, starting with a letter a-z, at most ${MAX_NAME_LENGTH} characters (e.g., ${example})`
		};
	}
	// /agents/create, /skills/create and /guides/create are these pages: it could never be opened.
	if (name === 'create') return { name, error: `The name "create" is reserved. Choose a different name.` };
	return { name };
}

const isEmpty = (value: unknown): boolean =>
	value === undefined || value === null || (typeof value === 'string' && !value.trim());

/** The reason why the text is not the definition with this name, or undefined. */
export function checkContent(content: string, name: string, required: string[]): string | undefined {
	const { frontmatter } = parseFrontmatter(content);
	if (Object.keys(frontmatter).length === 0) {
		return 'The text must start with frontmatter in valid YAML between two lines "---"';
	}
	if (frontmatter.name !== name) {
		return `The frontmatter must say "name: ${name}", like the file name`;
	}
	const missing = required.filter((field) => isEmpty(frontmatter[field]));
	return missing.length > 0 ? `The frontmatter needs a value for: ${missing.join(', ')}` : undefined;
}

export interface SaveTarget {
	/** The real folder, all links resolved. */
	dir: string;
	/** Set when a link leads out of the project: the folder that would be written to. */
	outside?: string;
	/** Set when a link leads nowhere: the link. */
	broken?: string;
}

/** Where a fixed folder of the project, such as `.claude/skills`, really is. */
export async function saveTarget(root: string, ...parts: string[]): Promise<SaveTarget> {
	const project = await realpath(root);
	let dir = project;
	for (const part of parts) {
		const next = join(dir, part);
		try {
			dir = await realpath(next);
		} catch {
			const found = await lstat(next).then(
				() => true,
				() => false
			);
			if (found) return { dir: next, broken: next };
			dir = next; // created when the file is saved
		}
	}
	return dir.startsWith(project + sep) ? { dir } : { dir, outside: dir };
}

/** Why nothing was saved. `outside` is set when the page has to show that place first. */
export interface SaveRefusal {
	error: string;
	outside?: string;
}

/** Why nobody can tell whether a run holds the lock; as `lock.reason` in src/i18n/locales/en.json. */
function stuckReason({ record, reason }: ProjectBusyError): string {
	if (reason === 'other-host' && record) {
		return `'${record.command}' on ${record.host}, process ${record.pid}, since ${record.startedAt}`;
	}
	return reason === 'takeover'
		? 'another run is taking over the lock, or stopped while it did'
		: 'its file cannot be read';
}

/** What holds the project, and what the author can do; as `lockErrorText` says it in the CLI. */
function busyText(error: ProjectBusyError): string {
	const { project, record, reason, files } = error;
	if (reason === 'running' && record) {
		return `'${record.command}' is running in ${project} (process ${record.pid}, since ${record.startedAt}). Nothing was written. Try again when it has ended.`;
	}
	return `The lock of ${project} cannot be released automatically (${stuckReason(error)}). Nothing was written. Make sure that no omcustom command runs in this project, also on another computer or in a container. Then delete: ${files.join(' ')}`;
}

/**
 * Runs a save step, from its first look at the folder to the write, while no `omcustom` command can
 * change the project. The author keeps the text when that is not possible: it is a refusal as well.
 */
export async function saveLocked(
	root: string,
	save: () => Promise<SaveRefusal | undefined>
): Promise<SaveRefusal | undefined> {
	try {
		return await withProjectLock(root, 'web', save);
	} catch (error) {
		if (error instanceof ProjectBusyError) return { error: busyText(error) };
		if (error instanceof InterruptedInitError) {
			return {
				error: `An init was interrupted in ${error.project}. Nothing was written. In this folder, run 'omcustom init' to install again, or 'omcustom init --rollback' to get the old state back.`
			};
		}
		if (error instanceof ProjectLockError) return { error: `${error.message}.` };
		throw error;
	}
}

/**
 * The reason not to write there yet. A folder shared through a link is a normal setup, so it is
 * used, but only after the page has shown the real place: `seen` is what the page showed.
 */
export function checkTarget(
	target: SaveTarget,
	seen: string
): { error: string; outside: string } | undefined {
	if (target.broken) {
		return { error: `${target.broken} is a link to a folder that cannot be opened.`, outside: '' };
	}
	if (target.outside && target.outside !== seen) {
		return {
			error: `This is saved outside the project, in ${target.outside}, because a folder is a link. Save again to write there.`,
			outside: target.outside
		};
	}
	return undefined;
}

const exists = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'EEXIST';

// A hard link fails when the name is taken, does not follow a link there, and never shows half a
// file. The copy is for file systems without hard links; it does not replace anything either.
async function publish(from: string, to: string): Promise<void> {
	try {
		await link(from, to);
	} catch (error) {
		if (exists(error)) throw error;
		await copyFile(from, to, constants.COPYFILE_EXCL);
	}
}

/** Writes a new file, completely or not at all. False when the name is taken. */
export async function createFile(dir: string, file: string, text: string): Promise<boolean> {
	await mkdir(dir, { recursive: true });
	const temporary = join(dir, `.${randomUUID()}.tmp`);
	try {
		await writeFile(temporary, fileText(text), { encoding: 'utf-8', flag: 'wx' });
		await publish(temporary, join(dir, file));
		return true;
	} catch (error) {
		if (exists(error)) return false;
		throw error;
	} finally {
		await unlink(temporary).catch(() => undefined);
	}
}

/** Writes a file into a new folder. False when the folder exists, also as a link. */
export async function createFolder(
	parent: string,
	name: string,
	file: string,
	text: string
): Promise<boolean> {
	const dir = join(parent, name);
	await mkdir(parent, { recursive: true });
	try {
		await mkdir(dir);
	} catch (error) {
		if (exists(error)) return false;
		throw error;
	}
	try {
		return await createFile(dir, file, text);
	} catch (error) {
		// Without this an empty folder would block the next attempt.
		await rmdir(dir).catch(() => undefined);
		throw error;
	}
}
