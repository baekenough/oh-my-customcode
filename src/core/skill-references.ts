/**
 * Skills that the agents of a project name and that are not installed. Only skills that this package
 * ships, or once shipped, are reported: any other name can be one of a plugin or of the home folder.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readSortedDirectory, resolveTemplatePath } from '../utils/fs.js';
import { parseYaml } from '../utils/parse-yaml.js';
import { unitOf } from './called-files.js';
import { loadRetiredTemplatePaths } from './retired-template-paths.js';
import { getSkillScope, listSkills, shouldInstallSkill } from './scope-filter.js';

const AGENTS = '.claude/agents';
const SKILLS = '.claude/skills';

export interface SkillReference {
  /** Project path of the agent */
  agent: string;
  skill: string;
  /** Whether a full update installs the skill; otherwise only the agent file can be changed */
  isInstallable: boolean;
}

export interface SkillReferenceOptions {
  /** Whether the run that asks has just updated the skills: another one brings nothing new */
  coversSkills: boolean;
  /** Whether the user's settings keep a path from being written */
  isKept?: (path: string) => boolean;
}

/** The `skills:` of an agent, a list or names with commas; none when it cannot be parsed. */
export function readSkillNames(content: string): string[] {
  const [, frontmatter] = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(content) ?? [];
  if (frontmatter === undefined) return [];
  let parsed: unknown;
  try {
    parsed = parseYaml(frontmatter);
  } catch {
    return [];
  }
  const { skills } = (parsed ?? {}) as { skills?: unknown };
  const names =
    typeof skills === 'string' ? skills.split(',') : Array.isArray(skills) ? skills : [];
  return names
    .filter((name): name is string => typeof name === 'string')
    .map((name) => name.trim())
    .filter((name) => name !== '');
}

/** The skills of the package by name, with whether `init` and `update` install each. */
async function listShippedSkills(): Promise<Map<string, boolean>> {
  const folder = resolveTemplatePath(SKILLS);
  const shipped = new Map<string, boolean>();
  for (const name of await listSkills(folder)) {
    const content = await readFile(join(folder, name, 'SKILL.md'), 'utf-8');
    shipped.set(name, shouldInstallSkill(getSkillScope(content)));
  }
  return shipped;
}

const listRetiredSkills = async (): Promise<string[]> =>
  (await loadRetiredTemplatePaths())
    .map(({ path }) => unitOf(path))
    .filter((unit) => unit.startsWith(`${SKILLS}/`))
    .map((unit) => unit.slice(SKILLS.length + 1));

/** Every reference to a missing skill, by agent. Reads only. */
export async function findBrokenSkillReferences(
  targetDir: string,
  { coversSkills, isKept = () => false }: SkillReferenceOptions
): Promise<SkillReference[]> {
  const installed = new Set(await listSkills(join(targetDir, SKILLS)));
  const shipped = await listShippedSkills();
  const known = new Set([...shipped.keys(), ...(await listRetiredSkills())]);
  const found: SkillReference[] = [];
  for (const entry of await readSortedDirectory(join(targetDir, AGENTS)).catch(() => [])) {
    if (!entry.name.endsWith('.md')) continue;
    const agent = `${AGENTS}/${entry.name}`;
    const content = await readFile(join(targetDir, agent), 'utf-8').catch(() => '');
    for (const skill of new Set(readSkillNames(content))) {
      if (installed.has(skill) || !known.has(skill)) continue;
      const isInstallable =
        !coversSkills && shipped.get(skill) === true && !isKept(`${SKILLS}/${skill}/SKILL.md`);
      found.push({ agent, skill, isInstallable });
    }
  }
  return found;
}
