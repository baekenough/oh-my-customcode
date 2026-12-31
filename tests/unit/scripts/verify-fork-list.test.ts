/**
 * .github/scripts/verify-fork-list.sh compares the number of fork skills in R006 with the skills.
 * Only the frontmatter counts: several skills show `context: fork` in an example (#2148, B-20).
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO = resolve(import.meta.dir, '../../..');
const SCRIPT = '.github/scripts/verify-fork-list.sh';
const RULE = '.claude/rules/MUST-agent-design.md';

let root: string;

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

const putRule = (count: number): void =>
  put(RULE, `Cap: 12.\nCurrent: ${count}/12 skills\nCurrent: 9/12 in an example\n`);
const putSkill = (name: string, text: string): void => put(`.claude/skills/${name}/SKILL.md`, text);

function run(cwd = root, shell = 'bash'): { code: number; out: string } {
  const r = Bun.spawnSync([shell, join(cwd, SCRIPT)], { cwd: tmpdir() });
  return { code: r.exitCode, out: `${r.stdout}${r.stderr}` };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'verify-fork-list-'));
  mkdirSync(join(root, '.github/scripts'), { recursive: true });
  copyFileSync(join(REPO, SCRIPT), join(root, SCRIPT));
  putSkill('plain', '---\nname: plain\n---\ntext\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('verify-fork-list.sh', () => {
  test('counts the frontmatter key in every valid form', () => {
    putSkill('b', '---\nname: b\ncontext: fork\n---\ntext\n');
    putSkill('a', '---\ncontext:  "fork"  # own context\n---\n');
    putSkill('windows', "---\r\ncontext: 'fork'\r\n---\r\ntext\r\n");
    putRule(3);
    const { code, out } = run();
    expect(code, out).toBe(0);
    expect(out).toContain('Actual fork skill count: 3\n');
    expect(out).toContain('  - a\n  - b\n  - windows\n');
  });

  test('does not count the line in the body, in another key or without frontmatter', () => {
    putSkill('example', '---\nname: x\n---\n```yaml\n---\ncontext: fork\n---\n```\n');
    putSkill('body', '---\nname: x\n---\ncontext: fork\n');
    putSkill('none', 'context: fork\n---\ncontext: fork\n---\n');
    putSkill('other', '---\nmeta:\n  context: fork\nsubcontext: fork\ncontext: forked\n---\n');
    putRule(0);
    const { code, out } = run();
    expect(code, out).toBe(0);
    expect(out).toContain('Actual fork skill count: 0\n');
    expect(out).toContain('(0/12)');
  });

  test('fails when the rule states another number, also against 0 fork skills', () => {
    putRule(1);
    const none = run();
    expect(none.code, none.out).toBe(1);
    expect(none.out).toContain('DRIFT: R006 claims 1 fork skills, actual filesystem has 0');
    putSkill('b', '---\ncontext: fork\n---\n');
    putRule(0);
    expect(run().out).toContain('DRIFT: R006 claims 0 fork skills, actual filesystem has 1');
  });

  test('an unreadable or missing input is an error, not 0', () => {
    putRule(0);
    mkdirSync(join(root, '.claude/skills/broken'));
    symlinkSync('nowhere', join(root, '.claude/skills/broken/SKILL.md'));
    const broken = run();
    expect(broken.code, broken.out).toBe(1);
    rmSync(join(root, '.claude/skills'), { recursive: true });
    const missing = run();
    expect(missing.code, missing.out).toBe(1);
    expect(missing.out).toContain('could not be read');

    putSkill('plain', '---\nname: plain\n---\n');
    put(RULE, 'no number\n');
    expect(run()).toMatchObject({ code: 1, out: expect.stringContaining('no "Current: N/12"') });
    rmSync(join(root, RULE));
    expect(run().code).toBe(1);
  });

  test('zero forks against 3/12 and one fork against 1/12 in /bin/bash', () => {
    putRule(3);
    const none = run(root, '/bin/bash');
    expect(none.code, none.out).toBe(1);
    expect(none.out).toContain('DRIFT: R006 claims 3 fork skills, actual filesystem has 0');
    putSkill('one', '---\ncontext: fork\n---\n');
    putRule(1);
    const one = run(root, '/bin/bash');
    expect(one.code, one.out).toBe(0);
    expect(one.out).toContain('Actual fork skill count: 1\n');
    expect(one.out).toContain('  - one\n');
  });

  test('this repository: R006 states the actual number', () => {
    const { code, out } = run(REPO);
    expect(code, out).toBe(0);
  });
});
