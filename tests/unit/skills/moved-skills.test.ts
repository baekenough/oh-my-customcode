import { describe, expect, spyOn, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { MOVED_SKILLS, warnMovedSkills } from '../../../.github/scripts/validate-docs';

const expected = [
  ['sec-agentshield-wrapper', '/adversarial-review --pre', 'adversarial-review'],
  ['harness-eval', '/omcustom:agent-eval-framework benchmark', 'agent-eval-framework'],
  ['instinct-extractor', '/skill-extractor --days 14', 'skill-extractor'],
  ['help', '/omcustom:lists --help', 'lists'],
  ['optimize-report', '/optimize-analyze --report', 'optimize-analyze'],
];

test('the five v2.0.52 moves have the intended successors and earliest removal date', () => {
  expect(MOVED_SKILLS).toEqual(
    expected.map(([folder, command, successorFolder]) => ({
      folder,
      command,
      successorFolder,
      earliestRemoval: '2027-01-21',
    }))
  );
});

function readSkill(file: string) {
  const text = readFileSync(file, 'utf8');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!match) throw new Error(`Missing frontmatter in ${file}`);
  return { meta: parse(match[1]), body: text.slice(match[0].length) };
}

for (const tree of ['.claude/skills', 'templates/.claude/skills']) {
  const dir = join(import.meta.dir, '../../..', tree);

  describe(tree, () => {
    test('each notice is a single file with just the four keys and the successor sentence', () => {
      for (const [folder, command] of expected) {
        const path = join(dir, folder);
        expect(readdirSync(path)).toEqual(['SKILL.md']);
        const { meta, body } = readSkill(join(path, 'SKILL.md'));
        expect(meta).toEqual({
          name: folder === 'help' ? 'omcustom:help' : folder,
          description: `Moved to ${command}`,
          scope: 'package',
          'user-invocable': true,
        });
        expect(body).toContain(`This skill moved in v2.0.52. Its successor is \`${command}\`.`);
      }
    });

    test('each successor documents its option or argument', () => {
      for (const [, command, successorFolder] of expected) {
        const text = readFileSync(join(dir, successorFolder, 'SKILL.md'), 'utf8');
        const argument = command.split(' ')[1];
        expect(text).toMatch(new RegExp(`(?<![\\w-])${argument}(?![\\w-])`));
      }
    });

    test('no other skill has a description starting with "Moved to"', () => {
      const notices = [];
      for (const file of new Bun.Glob('*/SKILL.md').scanSync(dir)) {
        const { meta } = readSkill(join(dir, file));
        if (meta.description?.startsWith('Moved to')) notices.push(file.split('/')[0]);
      }
      expect(notices.sort()).toEqual([
        'harness-eval',
        'help',
        'instinct-extractor',
        'optimize-report',
        'sec-agentshield-wrapper',
      ]);
    });
  });
}

function warningsAt(instant: string, entries = MOVED_SKILLS) {
  const log = spyOn(console, 'log').mockImplementation(() => {});
  try {
    warnMovedSkills(new Date(instant), entries);
    return log.mock.calls.map(([line]) => line);
  } finally {
    log.mockRestore();
  }
}

describe('moved skill reminders by UTC day', () => {
  test('the day before is silent', () => {
    expect(warningsAt('2027-01-20T23:59:59Z')).toEqual([]);
  });

  test('the entire removal day is silent', () => {
    expect(warningsAt('2027-01-22T08:59:59.999+09:00')).toEqual([]);
  });

  test('the next day gives one warning for all due notices', () => {
    expect(warningsAt('2027-01-22T00:00:00Z')).toEqual([
      '⚠️ Remove the notices and their MOVED_SKILLS entries: sec-agentshield-wrapper, harness-eval, instinct-extractor, help, optimize-report',
    ]);
  });

  test('a different removal date applies only to that entry', () => {
    expect(
      warningsAt('2027-01-21T00:00:00Z', [
        ...MOVED_SKILLS,
        {
          folder: 'early',
          command: '/next --use',
          successorFolder: 'next',
          earliestRemoval: '2027-01-20',
        },
      ])
    ).toEqual(['⚠️ Remove the notices and their MOVED_SKILLS entries: early']);
  });
});
