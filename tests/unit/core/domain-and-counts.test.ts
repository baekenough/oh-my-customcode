/**
 * Which agents a project gets by its domain, and the numbers of skills and agents in CLAUDE.md
 * (sections 7.2 and 8.1 of the design). Real templates, real commands.
 */

import { describe, expect, it } from 'bun:test';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import { getAgentDomain, KNOWN_DOMAINS, listSkills } from '../../../src/core/scope-filter.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { CONFIG, compare, edit, editJson, run, text } from '../../helpers/dry-run-plan.js';
import { contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const AGENTS = '.claude/agents';
const agentsIn = async (folder: string): Promise<string[]> =>
  (await readdir(folder)).filter((name) => name.endsWith('.md')).sort();
const agentsOf = (project: string): Promise<string[]> => agentsIn(join(project, AGENTS));

/** The names of the shipped agents of some domains, and of the universal ones. */
async function shipped(...domains: string[]): Promise<string[]> {
  const folder = resolveTemplatePath(AGENTS);
  const found: string[] = [];
  for (const name of await agentsIn(folder)) {
    const domain = getAgentDomain(await readFile(join(folder, name), 'utf-8'));
    if ([...domains, 'universal'].includes(domain)) found.push(name);
  }
  return found;
}

const initWith = async (domain?: string) => {
  const project = await lab.project('empty');
  const { failure, output } = await lab.run(project, async () => {
    const result = await initCommand({ yes: true, lang: 'en', domain });
    if (result.failed) throw new Error(result.message);
  });
  expect(failure).toBeNull();
  return { project, output: output.join('\n') };
};
const setDomain = (project: string, domain: string): Promise<void> =>
  editJson(project, CONFIG, (config) => {
    Object.assign(config, { domain });
  });

describe('the domain', () => {
  it('update adds no agent from outside, and the second run writes nothing', async () => {
    const { project } = await initWith('backend');
    const backend = await shipped('backend');
    expect(await agentsOf(project)).toEqual(backend);
    const before = await contentsBelow(project);

    for (const options of [{}, { components: ['agents' as const] }]) {
      expect((await run(project, options)).unchanged).toBe(true);
    }
    expect(await contentsBelow(project)).toEqual(before);

    await run(project, { force: true });
    expect(await agentsOf(project)).toEqual(backend);
    expect((await run(project, {})).unchanged).toBe(true);
  });

  it('another domain adds its agents; those from outside stay, are updated, and do not come back', async () => {
    const { project } = await initWith('backend');
    const deleted = 'be-express-expert.md';
    const outside = 'be-fastapi-expert.md';
    await rm(join(project, AGENTS, deleted));
    await edit(project, `${AGENTS}/${outside}`);
    await setDomain(project, 'frontend');

    const { updatedComponents } = await run(project, { components: ['agents'] });

    expect(updatedComponents).toEqual(['agents']);
    const expected = (await shipped('backend', 'frontend')).filter((name) => name !== deleted);
    expect(await agentsOf(project)).toEqual(expected);
    expect(await text(project, `${AGENTS}/${outside}`)).not.toContain('MY TEXT');
    expect((await run(project, { components: ['agents'] })).unchanged).toBe(true);
  });

  it('all is no filter, for init and update', async () => {
    const all = await shipped(...KNOWN_DOMAINS);
    const { project, output } = await initWith('all');
    expect(await agentsOf(project)).toEqual(all);
    expect(output).not.toContain('is not known');
    expect(JSON.parse(await text(project, CONFIG)).domain).toBeUndefined();

    await setDomain(project, 'all');
    await rm(join(project, AGENTS, 'be-express-expert.md'));
    const result = await run(project, {});
    expect(result.unknownDomain).toBeUndefined();
    expect(await agentsOf(project)).toEqual(all);
  });

  it('an unknown one filters nothing and is named, once per command', async () => {
    const all = await shipped(...KNOWN_DOMAINS);
    const warning =
      'The domain "bakend" is not known, so agents are not filtered. Known: backend, frontend, data-engineering, devops.';
    const { project, output } = await initWith('bakend');
    expect(await agentsOf(project)).toEqual(all);
    expect(output.split(warning)).toHaveLength(2);

    await setDomain(project, 'bakend');
    await rm(join(project, AGENTS, 'be-express-expert.md'));
    const result = await run(project, {});
    expect(await agentsOf(project)).toEqual(all);
    const prints = [
      () => printUpdateResults(result, project),
      () => {
        reportProjectUpdateResult({ name: 'p', version: null, path: project }, result, '0.0.0');
      },
    ];
    for (const print of prints) {
      const { output: said } = await lab.run(project, async () => print());
      expect(said.join('\n').split(warning)).toHaveLength(2);
    }
    // Also by a run that has nothing to copy
    expect((await run(project, {})).unknownDomain).toBe('bakend');
  });
});

describe('the counts in CLAUDE.md', () => {
  const countsOf = async (project: string): Promise<{ skills: number; agents: number }> => {
    const doc = await text(project, 'CLAUDE.md');
    const read = (pattern: RegExp): number => Number(pattern.exec(doc)?.[1]);
    return {
      skills: read(/skills\/ .*\((\d+) directories\)/),
      agents: read(/agents\/ .*\((\d+) files\)/),
    };
  };
  const addSkill = (project: string): Promise<void> =>
    put(project, '.claude/skills/own/SKILL.md', 'MINE');

  it('init states the installed skills and the shipped agents, also with a domain', async () => {
    const { project } = await initWith('backend');
    expect(await countsOf(project)).toEqual({
      skills: (await listSkills(join(project, '.claude/skills'))).length,
      agents: (await shipped(...KNOWN_DOMAINS)).length,
    });
  });

  it('a wrong count alone is no reason for a run', async () => {
    const project = await lab.project('installed');
    await addSkill(project);
    const before = await contentsBelow(project);

    for (const options of [{ dryRun: true }, {}, { backup: true }]) {
      expect((await run(project, options)).unchanged).toBe(true);
    }
    expect(await contentsBelow(project)).toEqual(before);
  });

  // Files to copy, only a registration to repair, and a skill that moves away
  it.each([
    'missing agent',
    'no hooks registered',
    'RTK leftovers',
  ])('a full run with another reason corrects it, and the dry run says so: %s', async (reason) => {
    const { skills } = await countsOf(await lab.project('installed'));

    const { project, preview, real } = await compare(['own skill', reason], {});

    expect((await countsOf(project)).skills).toBe(skills + 1);
    // A run that copies nothing writes the lockfile only for the record of the new document
    const written = ['CLAUDE.md', ...(reason === 'missing agent' ? [] : ['.omcustom.lock.json'])];
    expect(preview.rewrittenRootFiles).toEqual(written);
    expect(real.rewrittenRootFiles).toEqual(written);
    expect((await run(project, {})).unchanged).toBe(true);
  });

  it('a partial run and preserve settings leave the document alone', async () => {
    const project = await lab.project('installed');
    await addSkill(project);
    await rm(join(project, AGENTS, 'arch-documenter.md'));
    const before = await text(project, 'CLAUDE.md');
    expect((await run(project, { components: ['agents'] })).updatedComponents).toEqual(['agents']);
    expect(await text(project, 'CLAUDE.md')).toBe(before);

    await rm(join(project, AGENTS, 'arch-documenter.md'));
    await editJson(project, CONFIG, (config) => {
      Object.assign(config, { preserveFiles: ['CLAUDE.md'] });
    });
    expect((await run(project, {})).rewrittenRootFiles).toEqual([]);
    expect(await text(project, 'CLAUDE.md')).toBe(before);
  });
});
