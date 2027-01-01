/** The temporary project a run is started in: a few source files and skills without their bodies. */

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, stringify } from 'yaml';
import { PROJECT_FILES } from './project-files';
import type { EvalRequest } from './selection';

export interface SkillSet {
  /** Frontmatter to write, by folder name. */
  frontmatter: Record<string, string>;
  descriptions: Record<string, string>;
  /** Folder name by the `name:` of the skill, which can carry the prefix `omcustom:`. */
  folderByName: Record<string, string>;
  /** Skills that a user can call too; only these are named in the start event of a run. */
  listed: string[];
  hash: string;
}

export function hashOf(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

/** Keys that could start something or widen permissions; they do not appear in the skill list. */
const DROPPED_KEYS = ['hooks', 'allowed-tools'];

export function readFrontmatter(markdown: string): Record<string, unknown> {
  const block = /^---\n([\s\S]*?)\n---/.exec(markdown)?.[1];
  const value: unknown = block === undefined ? null : parse(block);
  if (typeof value !== 'object' || value === null) {
    throw new Error('no frontmatter');
  }
  return value as Record<string, unknown>;
}

export function readSkillSet(skillsDir: string): SkillSet {
  const set: SkillSet = {
    frontmatter: {},
    descriptions: {},
    folderByName: {},
    listed: [],
    hash: '',
  };
  const folders = readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const folder of folders) {
    const path = join(skillsDir, folder, 'SKILL.md');
    let fields: Record<string, unknown>;
    try {
      fields = readFrontmatter(readFileSync(path, 'utf8'));
    } catch (error: unknown) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
    for (const key of DROPPED_KEYS) {
      delete fields[key];
    }
    set.frontmatter[folder] = stringify(fields, { lineWidth: 0 });
    set.descriptions[folder] = String(fields.description ?? '');
    set.folderByName[String(fields.name ?? folder)] = folder;
    if (fields['user-invocable'] !== false) {
      set.listed.push(folder);
    }
  }
  if (folders.length === 0) {
    throw new Error(`no skills in ${skillsDir}`);
  }
  set.hash = hashOf(JSON.stringify(set.frontmatter));
  return set;
}

/** Ids and prompts only: a corrected expectation applies to old and new results alike. */
export function requestsHash(requests: EvalRequest[]): string {
  return hashOf(JSON.stringify(requests.map(({ id, prompt }) => [id, prompt])));
}

export function projectHash(): string {
  return hashOf(JSON.stringify([PROJECT_FILES, SETTINGS]));
}

/**
 * Blocks every Skill call before it takes effect. The run is ended at the call anyway, but without
 * this hook Claude Code still adds the call to `skillUsage` in the user's ~/.claude.json.
 */
const SETTINGS = JSON.stringify({
  hooks: {
    PreToolUse: [
      {
        matcher: 'Skill',
        hooks: [{ type: 'command', command: 'echo "not available" >&2; exit 2' }],
      },
    ],
  },
});

function writeFile(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

/** Creates the project in a new temporary folder. The name must not tell the model about a test. */
export function createWorkingCopy(skills: SkillSet, parent = tmpdir()): string {
  const root = mkdtempSync(join(parent, 'shop-'));
  for (const [path, content] of Object.entries(PROJECT_FILES)) {
    writeFile(join(root, path), content);
  }
  writeFile(join(root, '.claude/settings.json'), `${SETTINGS}\n`);
  for (const [folder, frontmatter] of Object.entries(skills.frontmatter)) {
    writeFile(
      join(root, '.claude/skills', folder, 'SKILL.md'),
      `---\n${frontmatter}---\n\nThe steps of this skill are not available here.\n`
    );
  }
  return root;
}

/** Hash over all files of the working copy, to prove that the runs changed nothing. */
export function hashWorkingCopy(root: string): string {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  return hashOf(files.map((file) => `${file}\0${readFileSync(file, 'utf8')}`).join('\0'));
}

export function removeWorkingCopy(root: string): void {
  rmSync(root, { recursive: true, force: true });
}
