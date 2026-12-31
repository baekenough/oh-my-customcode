import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Runs the duplicate check of the hada-scout skill against a fake gh. */
const skill = readFileSync(
  resolve(import.meta.dir, '../../../.claude/skills/hada-scout/SKILL.md'),
  'utf8'
);
const block = skill.match(/^ {3}```bash\n([\s\S]*?)^ {3}```$/m)?.[1] ?? '';

const bodies = [
  '**source**: https://news.hada.io/topic?id=101\nsee https://news.hada.io/topic?id=999',
  'https://en.wikipedia.org/wiki/Go_(programming_language)\n[topic](https://news.hada.io/topic?id=102).',
  'no topic address, only https://example.com/topic?id=103',
  '',
  null,
  '**URL**: https://en.wikipedia.org/wiki/Go_(programming_language)',
  '**source**: [post](https://example.com/a_(b)). Also **https://example.com/later**',
  'see <https://example.com/angle>, then more',
  '(read https://example.com/nested.)',
];

const fakeGh = `#!/usr/bin/env bun
const args = process.argv.slice(2);
const rows = ${JSON.stringify(bodies.map((body, index) => ({ number: index + 1, body })))};
const filter = args[args.indexOf('--jq') + 1];
const jq = Bun.spawnSync(['jq', '-r', filter], { stdin: Buffer.from(JSON.stringify(rows)) });
process.stdout.write(jq.stdout);
process.exit(jq.exitCode);
`;

let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'hada-scout-'));
  writeFileSync(join(cwd, 'gh'), fakeGh, { mode: 0o755 });
  writeFileSync(join(cwd, 'dedup.sh'), block);
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

const shells = [['bash'], ...(Bun.which('zsh') ? [['zsh', '-f']] : [])];

describe('hada-scout duplicate check', () => {
  test.each(
    shells
  )('prints the topic id and the first other address of each issue (%s)', (...shell) => {
    const result = Bun.spawnSync([...shell, 'dedup.sh'], {
      cwd,
      env: { PATH: `${cwd}:${process.env.PATH}`, HOME: cwd, TMPDIR: cwd },
    });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(result.stdout.toString().split('\n')).toEqual([
      '1 101',
      '2 102',
      '2 https://en.wikipedia.org/wiki/Go_(programming_language)',
      '3 https://example.com/topic?id=103',
      '6 https://en.wikipedia.org/wiki/Go_(programming_language)',
      '7 https://example.com/a_(b)',
      '8 https://example.com/angle',
      '9 https://example.com/nested',
      '',
    ]);
  });
});
