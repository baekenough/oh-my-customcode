/**
 * Which skills and agents of the package a project gets, and how many the entry doc states
 */

import { lstat, readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { readSortedDirectory, resolveTemplatePath } from '../utils/fs.js';

/**
 * Valid scope values for skill filtering.
 * Keep in sync with:
 * - templates/.claude/skills/ SKILL.md frontmatter (scope field)
 * - .claude/rules/MUST-agent-design.md (R006) skill scope table
 */
export type SkillScope = 'core' | 'harness' | 'package';

/**
 * Names of the shipped skills that update must not install: `package`-scope skills that the
 * project does not have yet. One that is already installed stays and keeps being updated.
 */
export async function listSkippedPackageSkills(
  srcSkillsDir: string,
  destSkillsDir: string
): Promise<string[]> {
  const skipped: string[] = [];
  for (const entry of await readSortedDirectory(srcSkillsDir)) {
    if (!entry.isDirectory()) continue;
    let content: string;
    try {
      content = await readFile(join(srcSkillsDir, entry.name, 'SKILL.md'), 'utf-8');
    } catch {
      continue;
    }
    if (shouldInstallSkill(getSkillScope(content))) continue;
    try {
      await lstat(join(destSkillsDir, entry.name));
    } catch {
      skipped.push(entry.name);
    }
  }
  return skipped;
}

/** File names of the shipped agents outside `domain` that the project does not have. */
export async function listSkippedAgents(
  srcAgentsDir: string,
  destAgentsDir: string,
  domain: string | undefined
): Promise<string[]> {
  if (domain === undefined) return [];
  const skipped: string[] = [];
  for (const { name } of await readSortedDirectory(srcAgentsDir)) {
    if (!name.endsWith('.md')) continue;
    const content = await readFile(join(srcAgentsDir, name), 'utf-8');
    if (shouldInstallAgent(getAgentDomain(content), domain)) continue;
    if (!(await lstat(join(destAgentsDir, name)).catch(() => null))) skipped.push(name);
  }
  return skipped;
}

/**
 * Names of the skills in `skillsDir`: folders with a `SKILL.md`, also behind a link, but no hidden
 * ones. None when the folder does not exist.
 */
export async function listSkills(skillsDir: string): Promise<string[]> {
  const names = await readdir(skillsDir).catch(() => []);
  const isSkill = async (name: string): Promise<boolean> =>
    !name.startsWith('.') &&
    (await stat(join(skillsDir, name, 'SKILL.md')).catch(() => null))?.isFile() === true;
  const found = await Promise.all(names.sort().map(isSkill));
  return names.filter((_name, index) => found[index]);
}

/** What the entry doc states in its directory tree. */
export interface EntryDocCounts {
  /** Skills in the project */
  skills: number;
  /** Agents that the package ships, also when a domain leaves some of them out */
  agents: number;
}

/** The counts for a project with that many skills. */
export async function countsFor(skills: number): Promise<EntryDocCounts> {
  const agents = await readdir(resolveTemplatePath('.claude/agents'));
  return { skills, agents: agents.filter((name) => name.endsWith('.md')).length };
}

const SKILL_COUNT = /^(.*\bskills\/[^\n(]*\()\d+( 디렉토리\)| directories\))/;
const AGENT_COUNT = /^(.*\bagents\/[^\n(]*\()\d+( 파일\)| files\))/;

/**
 * Rewrite the counts in the directory tree of the entry doc (`skills/ ... # 스킬 (114 디렉토리)`,
 * `agents/ ... # Subagent definitions (49 files)`). Text without such a line stays as it is.
 */
export function withCounts(content: string, { skills, agents }: EntryDocCounts): string {
  return content
    .replace(new RegExp(SKILL_COUNT, 'm'), `$1${skills}$2`)
    .replace(new RegExp(AGENT_COUNT, 'm'), `$1${agents}$2`);
}

/** The text with every count left out, to compare documents that differ in nothing else. */
export const withoutCounts = (content: string): string =>
  content
    .replace(new RegExp(SKILL_COUNT, 'gm'), '$1$2')
    .replace(new RegExp(AGENT_COUNT, 'gm'), '$1$2');

/** Whether the counts are written as {@link withCounts} writes them: plain numbers, without a zero in front. */
export const hasPlainCounts = (content: string): boolean =>
  [SKILL_COUNT, AGENT_COUNT].every((count) =>
    [...content.matchAll(new RegExp(count, 'gm'))].every(([line, before = '', after = '']) =>
      /^(?:0|[1-9]\d{0,5})$/.test(line.slice(before.length, line.length - after.length))
    )
  );

/** The domains that a user can choose. */
export const KNOWN_DOMAINS = ['backend', 'frontend', 'data-engineering', 'devops'] as const;

/** Valid domain values for agent domain gating */
export type AgentDomain = (typeof KNOWN_DOMAINS)[number] | 'universal';

/**
 * The domain that agents are filtered by; undefined, which filters nothing, for `all` and for an
 * unknown name. `onUnknown` is told the latter.
 */
export function normalizeDomain(
  value: string | undefined,
  onUnknown?: (domain: string) => void
): AgentDomain | undefined {
  if (value === undefined || value === '' || value === 'all') return undefined;
  const known = KNOWN_DOMAINS.find((domain) => domain === value);
  if (known === undefined) onUnknown?.(value);
  return known;
}

/**
 * Parse scope field from SKILL.md frontmatter content.
 * Only matches within YAML frontmatter (between --- delimiters).
 * Returns 'core' as default when scope is absent or file has no frontmatter.
 */
export function getSkillScope(content: string): SkillScope {
  const cleaned = content.replace(/^\uFEFF/, '');
  const frontmatter = cleaned.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) return 'core';
  const match = frontmatter[1].match(/^scope:\s*(core|harness|package)\s*$/m);
  return (match?.[1] as SkillScope) ?? 'core';
}

/**
 * Determine if a skill should be installed based on its scope
 */
export function shouldInstallSkill(scope: SkillScope): boolean {
  return scope !== 'package';
}

/**
 * Parse domain field from agent frontmatter content.
 * Only matches within YAML frontmatter (between --- delimiters).
 * Returns 'universal' as default when domain is absent or file has no frontmatter.
 */
export function getAgentDomain(content: string): AgentDomain {
  const cleaned = content.replace(/^\uFEFF/, '');
  const frontmatter = cleaned.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) return 'universal';
  const match = frontmatter[1].match(
    /^domain:\s*(backend|frontend|data-engineering|devops|universal)\s*$/m
  );
  return (match?.[1] as AgentDomain) ?? 'universal';
}

/**
 * Determine if an agent should be installed based on its domain and the requested domain filter.
 * When no domain filter is provided (undefined), all agents are installed (backward compatible).
 * Universal agents are always installed regardless of the domain filter.
 */
export function shouldInstallAgent(agentDomain: AgentDomain, filterDomain?: string): boolean {
  if (!filterDomain) return true;
  if (agentDomain === 'universal') return true;
  return agentDomain === filterDomain;
}
