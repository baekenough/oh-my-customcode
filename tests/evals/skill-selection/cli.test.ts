// Starts the command line with a shell script in place of `claude`: no model, no network, no cost.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FAKE_CLAUDE = `#!/bin/sh
case "$1" in
  --version) echo '9.9.9 (Claude Code)'; exit 0 ;;
  purge) echo "$3" > "$FAKE_LOG"; exit 1 ;;
esac
echo '{"type":"system","subtype":"init","model":"m","claude_code_version":"9.9.9","tools":["Skill"],"skills":["wiki"]}'
echo '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.01}'
`;

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-eval-cli-'));
  writeFileSync(join(root, 'claude'), FAKE_CLAUDE);
  chmodSync(join(root, 'claude'), 0o755);
  mkdirSync(join(root, 'skills/wiki'), { recursive: true });
  writeFileSync(join(root, 'skills/wiki/SKILL.md'), '---\nname: wiki\ndescription: Wiki\n---\n');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function cli(args: string[], extraEnv: Record<string, string> = {}): { code: number; out: string } {
  const { CI: _ci, ...env } = process.env;
  const result = Bun.spawnSync(['bun', join(import.meta.dir, 'cli.ts'), ...args], {
    cwd: root,
    env: { ...env, HOME: root, FAKE_LOG: join(root, 'purged'), ...extraEnv },
    stdin: 'ignore',
    stderr: 'pipe',
  });
  return { code: result.exitCode, out: result.stdout.toString() + result.stderr.toString() };
}

const run = (...more: string[]): string[] => [
  ...['run', '--label', 'before', '--out', 'out.jsonl', '--claude', join(root, 'claude')],
  ...['--skills', join(root, 'skills'), ...more],
];

test('runs, continues where it ended, reports, and cleans up after itself', () => {
  const only = ['--only', 'none-union,none-enoent', '--reps', '2'];
  const first = cli(run(...only, '--max-runs', '1'));
  expect(first.out).toContain('4 runs planned, 0 done, 1 to start');
  expect(first.out).toContain('working copy unchanged: true');
  expect(first.code).toBe(0);
  const copy = /working copy: (.*)/.exec(first.out)?.[1] ?? 'missing';
  expect(readFileSync(join(root, 'purged'), 'utf8').trim()).toEndWith(copy);
  expect(() => readFileSync(join(copy, 'README.md'))).toThrow();
  expect(cli(run(...only)).out).toContain('4 runs planned, 1 done, 3 to start');
  expect(cli(run(...only)).out).toContain('4 done, 0 to start');
  expect(cli(['report', 'out.jsonl']).out).toContain('unwanted calls: 0/4');
  const compared = cli(['compare', 'out.jsonl', 'out.jsonl']);
  expect(compared.out).toContain('NOT COMPARABLE: both files measured the same skills');
  expect(compared.code).toBe(1);
});

test('never starts in CI; a plan is allowed there and starts nothing', () => {
  const refused = cli(run(), { CI: 'true' });
  expect([refused.code, refused.out.trim()]).toEqual([2, 'this evaluation is never run in CI']);
  const plan = cli(run('--plan'), { CI: 'true' });
  expect([plan.code, plan.out.trim()]).toEqual([
    0,
    '126 runs at most, model sonnet, Claude Code 9.9.9',
  ]);
});

test('explains wrong use', () => {
  expect(cli([])).toEqual({ code: 2, out: expect.stringContaining('usage:') });
  expect(cli(['run'])).toEqual({ code: 2, out: 'run needs --label and --out\n' });
  expect(cli(run('--reps', '0')).out).toContain('--reps must be a whole number above 0');
  expect(cli(run('--only', 'nope')).out).toContain('unknown request: nope');
});
