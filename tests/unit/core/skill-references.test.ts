/**
 * Skills that agents name and that are not installed: which ones are reported, and whether the advice
 * fits the run (R2-19). Known names are those of the real package.
 */

import { describe, expect, it } from 'bun:test';
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { checkSkillReferences } from '../../../src/cli/doctor.js';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import { findBrokenSkillReferences, readSkillNames } from '../../../src/core/skill-references.js';
import { type UpdateOptions, type UpdateResult, update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const SHIPPED = 'dev-review';
const PACKAGE_ONLY = 'npm-publish';
const RETIRED = 'agora';
const MINE = '.claude/agents/mine.md';
const agentWith = (skills: string): string => `---\nname: mine\nskills: ${skills}\n---\nText\n`;
const refer = (project: string, ...skills: string[]): Promise<void> =>
  put(project, MINE, agentWith(`[${skills.map((name) => `"${name}"`).join(', ')}]`));
const removeSkill = (project: string, name: string): Promise<void> =>
  rm(join(project, '.claude/skills', name), { recursive: true });

describe('readSkillNames', () => {
  it('reads both notations and nothing else', () => {
    expect(readSkillNames('---\nskills:\n  - a\n  - b # why\n---\n- c\n')).toEqual(['a', 'b']);
    expect(readSkillNames(agentWith('[a, "b"]'))).toEqual(['a', 'b']);
    expect(readSkillNames(agentWith('a, b ,'))).toEqual(['a', 'b']);
    expect(readSkillNames('\uFEFF---\r\nskills: [a]\r\n---\r\n')).toEqual(['a']);
    for (const text of ['', 'skills: [a]', agentWith(''), agentWith('[1, {}]'), agentWith('[a')]) {
      expect(readSkillNames(text)).toEqual([]);
    }
  });
});

describe('findBrokenSkillReferences', () => {
  it('finds nothing in a new installation', async () => {
    const project = await lab.project('installed');
    expect(await findBrokenSkillReferences(project, { coversSkills: false })).toEqual([]);
    expect(await checkSkillReferences(project)).toBeNull();
  });

  it('reports only names of this package, and the advice fits skill, settings and run', async () => {
    const project = await lab.project('installed');
    await refer(project, SHIPPED, PACKAGE_ONLY, RETIRED, 'never-heard-of', 'plugin:agora');
    await removeSkill(project, SHIPPED);
    const found = async (options: Parameters<typeof findBrokenSkillReferences>[1]) =>
      (await findBrokenSkillReferences(project, options))
        .filter(({ agent }) => agent === MINE)
        .map(({ skill, isInstallable }): [string, boolean] => [skill, isInstallable]);

    expect(await found({ coversSkills: false })).toEqual([
      [SHIPPED, true],
      [PACKAGE_ONLY, false],
      [RETIRED, false],
    ]);
    expect(await found({ coversSkills: true })).toEqual([
      [SHIPPED, false],
      [PACKAGE_ONLY, false],
      [RETIRED, false],
    ]);
    const isKept = (path: string): boolean => path.startsWith(`.claude/skills/${SHIPPED}/`);
    expect((await found({ coversSkills: false, isKept }))[0]).toEqual([SHIPPED, false]);

    // A folder without a SKILL.md is no skill; one of the user with that name is
    await put(project, `.claude/skills/${SHIPPED}/notes.md`, 'x');
    await put(project, `.claude/skills/${RETIRED}/SKILL.md`, 'MINE');
    expect((await found({ coversSkills: true })).map(([skill]) => skill)).toEqual([
      SHIPPED,
      PACKAGE_ONLY,
    ]);
  });

  it('the names in this test are what it takes them for', async () => {
    const project = await lab.project('installed');
    const skills = await readdir(join(project, '.claude/skills'));
    expect(skills).toContain(SHIPPED);
    expect(skills).not.toContain(PACKAGE_ONLY);
    expect(skills).not.toContain(RETIRED);
  });
});

describe('what the commands say', () => {
  const run = async (project: string, options: Partial<UpdateOptions>) => {
    let result: UpdateResult | undefined;
    const { failure, output } = await lab.run(project, async () => {
      result = await update({ targetDir: project, ...options });
      printUpdateResults(result);
    });
    expect(failure).toBeNull();
    if (!result) throw new Error('no result');
    return { result, text: output.join('\n') };
  };

  it('a run without the skills advises a full one, which then has nothing to say', async () => {
    const project = await lab.project('installed');
    await refer(project, SHIPPED);
    await removeSkill(project, SHIPPED);

    const { result, text } = await run(project, { components: ['rules'] });
    expect(text).toContain('that is not installed:');
    expect(text).toContain(
      `  - ${MINE}: ${SHIPPED}. Run 'omcustom update' without component options.`
    );
    expect(result.success).toBe(true);
    // With --all, the command names the project
    const all = await lab.run(project, async () => {
      reportProjectUpdateResult({ name: 'p', version: null, path: project }, result, '0.0.0');
    });
    expect(all.output.join('\n')).toContain(
      `${MINE}: ${SHIPPED}. Run 'cd ${project} && omcustom update'`
    );

    expect((await run(project, {})).result.skillReferences).toBeUndefined();
  });

  it('a retired name is to be changed; a dry run says nothing; no file is touched', async () => {
    const project = await lab.project('installed');
    await refer(project, RETIRED);
    const before = await contentsBelow(project);

    expect((await run(project, { dryRun: true })).result.skillReferences).toBeUndefined();
    const { result, text } = await run(project, {});

    expect(text).toContain('1 skill reference(s) in agents lead to a skill that is not installed:');
    expect(text).toContain(`${MINE}: ${RETIRED}. Change or remove the name in the agent file.`);
    expect(result.unchanged).toBe(true);
    expect(await contentsBelow(project)).toEqual(before);

    expect(await checkSkillReferences(project)).toMatchObject({ status: 'warn', fixable: false });
    await i18n.changeLanguage('ko');
    try {
      const { message, details } = (await checkSkillReferences(project)) ?? {};
      expect(message).toBe('에이전트의 스킬 참조 1개가 설치되지 않은 스킬을 가리킵니다:');
      expect(details).toEqual([
        `${MINE}: ${RETIRED}. 에이전트 파일에서 이름을 고치거나 지우십시오.`,
      ]);
    } finally {
      await i18n.changeLanguage('en');
    }
  });
});
