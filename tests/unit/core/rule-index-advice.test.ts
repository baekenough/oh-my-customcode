/**
 * Conditional rules rely on the index in CLAUDE.md. When `update` writes rule files but leaves
 * CLAUDE.md alone, and rows of that index are missing there, it says so.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { UpdateOptions } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { createLossLab, type LossLab, put } from '../../helpers/loss-lab.js';

const RULE = '.claude/rules/SHOULD-ecomode.md';
const ENTRY = 'CLAUDE.md';
const CONFIG = '.omcustomrc.json';
const SLOW_TEST_MS = 60_000;
const template = resolveTemplatePath('CLAUDE.md.en');
const rulesOnly: Partial<UpdateOptions> = { components: ['rules'] };

let lab: LossLab;
beforeAll(async () => {
  lab = await createLossLab();
});
afterAll(() => lab.dispose());

const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const editRule = async (project: string): Promise<void> =>
  put(project, RULE, `${await text(project, RULE)}\nMY TEXT\n`);
/** What a project of an older version has: no row for a rule that became conditional. */
async function dropRow(project: string, id = 'R019'): Promise<string> {
  const content = await text(project, ENTRY);
  const row = content.split('\n').find((line) => line.startsWith(`| ${id} |`)) ?? '';
  expect(row).not.toBe('');
  await put(project, ENTRY, content.replace(`${row}\n`, ''));
  return row;
}
async function preserveEntry(project: string): Promise<void> {
  const config = JSON.parse(await text(project, CONFIG));
  config.preserveFiles.push(ENTRY);
  await put(project, CONFIG, JSON.stringify(config));
}
const notSelected = (): string =>
  i18n.t('cli.update.ruleIndexNotSelected', { rules: 'R019', template });
const preserved = (): string =>
  i18n.t('cli.update.ruleIndexPreserved', { rules: 'R019', template });

async function run(project: string, options?: Partial<UpdateOptions>): Promise<string> {
  const { failure, output } = await lab.update(options)(project);
  // Advice is no failure
  expect(failure).toBeNull();
  return output.join('\n');
}
const expectNoAdvice = (output: string): void => {
  expect(output).not.toContain('Conditional rules rely on the index');
};

describe('update that writes rules but not CLAUDE.md', () => {
  it(
    'only the rules were selected: a full update is advised, on a dry run too, and then all is well',
    async () => {
      const project = await lab.project('installed');
      await editRule(project);
      await dropRow(project);

      for (const dryRun of [true, false]) {
        const output = await run(project, { ...rulesOnly, dryRun });
        expect(output).toContain(notSelected());
        expect(output.split('Conditional rules rely').length).toBe(2);
      }

      await editRule(project);
      expectNoAdvice(await run(project));
      expect(await text(project, ENTRY)).toContain('| R019 |');
    },
    SLOW_TEST_MS
  );

  it(
    'CLAUDE.md is preserved: the rows are to be copied by hand; once they are there, no advice',
    async () => {
      const project = await lab.project('installed');
      await editRule(project);
      const row = await dropRow(project);
      await preserveEntry(project);
      const before = await text(project, ENTRY);

      expect(await run(project)).toContain(preserved());
      expect(await text(project, ENTRY)).toBe(before);

      await put(project, ENTRY, `${before}\n${row}\n`);
      await editRule(project);
      expectNoAdvice(await run(project));
    },
    SLOW_TEST_MS
  );

  it(
    'CLAUDE.md is current, or no rule file was written: no advice',
    async () => {
      const project = await lab.project('installed');
      await editRule(project);
      expectNoAdvice(await run(project, rulesOnly));

      await dropRow(project);
      expectNoAdvice(await run(project, { ...rulesOnly, force: true }));
      expectNoAdvice(await run(project, { components: ['agents'], force: true }));
    },
    SLOW_TEST_MS
  );

  it(
    'says it in Korean, and for each project of --all',
    async () => {
      const project = await lab.project('installed');
      await editRule(project);
      await dropRow(project);
      const { update } = await import('../../../src/core/updater.js');
      const { reportProjectUpdateResult } = await import('../../../src/cli/update.js');
      await i18n.changeLanguage('ko');
      try {
        const { output } = await lab.run(project, async () => {
          const result = await update({ targetDir: project, batch: true, ...rulesOnly });
          expect(reportProjectUpdateResult({ name: 'p', version: null }, result, '0')).toBe(
            'updated'
          );
        });
        const line = output.find((shown) =>
          shown.includes('조건부 규칙은 CLAUDE.md의 색인에 의존')
        );
        expect(line).toBe(notSelected());
        expect(line).toContain('R019');
      } finally {
        await i18n.changeLanguage('en');
      }
    },
    SLOW_TEST_MS
  );
});
