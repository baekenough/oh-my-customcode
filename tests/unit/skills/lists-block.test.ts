import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

function block(tree: string): string {
  const path = join(import.meta.dir, '../../..', tree, 'skills/lists/SKILL.md');
  const match = readFileSync(path, 'utf8').match(/^# BEGIN lists\n([\s\S]*?)^# END lists$/m);
  if (!match) throw new Error(`Missing lists block in ${path}`);
  return match[1];
}

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lists-block-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(file: string, text: string) {
  const path = join(root, '.claude', file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

test('the installed lists block matches the source', () => {
  expect(block('templates/.claude')).toBe(block('.claude'));
});

describe.each(['/bin/bash', 'zsh'])('lists in %s', (shell) => {
  function run(kind: string, category = 'all') {
    const script = block('.claude')
      .replace("KIND='<commands | agents | rules>'", `KIND='${kind}'`)
      .replace("CATEGORY='<all | core | harness | package>'", `CATEGORY='${category}'`);
    const result = Bun.spawnSync([shell, '-c', script], {
      cwd: root,
      env: { HOME: root, TMPDIR: root, PATH: process.env.PATH },
    });
    return { code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString() };
  }

  test('commands omit hidden and moved skills and keep quoted fields and missing descriptions', () => {
    put(
      'skills/example/SKILL.md',
      [
        '---',
        'name: "omcustom:demo"',
        'description: "A: $5 & [x] # 한글"',
        "argument-hint: '[--path <dir>]'",
        'scope: harness',
        'user-invocable: true',
        '---',
        'description: body',
      ].join('\n')
    );
    put('skills/plain/SKILL.md', '---\nname: plain\nscope: core\n---\n');
    put('skills/private/SKILL.md', '---\nname: hidden\nuser-invocable: false\n---\n');
    put('skills/old/SKILL.md', '---\nname: old\ndescription: "Moved to /new"\n---\n');
    const demo =
      '/omcustom:demo\tA: $5 & [x] # 한글\tharness\t[--path <dir>]\t.claude/skills/example/SKILL.md\n';
    const plain = '/plain\t\tcore\t\t.claude/skills/plain/SKILL.md\n';
    expect(run('commands')).toEqual({ code: 0, out: demo + plain, err: '' });
    expect(run('commands', 'core')).toEqual({ code: 0, out: plain, err: '' });
  });

  test('agents show the frontmatter name, description and path', () => {
    put('agents/a b.md', "---\nname: writer\ndescription: 'A & B: [x]'\n---\n");
    put('agents/z.md', '---\nname: reader\n---\ndescription: body\n');
    expect(run('agents')).toEqual({
      code: 0,
      out: 'reader\t\t.claude/agents/z.md\nwriter\tA & B: [x]\t.claude/agents/a b.md\n',
      err: '',
    });
  });

  test('rules show the ID, priority, title and path', () => {
    put('rules/check.md', '# [MUST] Check & verify\n\n> **Priority**: MUST | **ID**: R012\n');
    expect(run('rules')).toEqual({
      code: 0,
      out: 'R012\tMUST\tCheck & verify\t.claude/rules/check.md\n',
      err: '',
    });
  });

  test('an empty folder succeeds and a missing one fails', () => {
    expect(run('commands')).toEqual({ code: 1, out: '', err: 'no folder .claude/skills\n' });
    mkdirSync(join(root, '.claude/skills'), { recursive: true });
    expect(run('commands')).toEqual({ code: 0, out: '', err: '' });
  });

  test('an unknown KIND fails before reading any folder', () => {
    expect(run('other')).toEqual({
      code: 1,
      out: '',
      err: 'KIND must be commands, agents or rules\n',
    });
  });
});
