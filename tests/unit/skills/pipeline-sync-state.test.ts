import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTO_DEV_TREES, readAutoDev } from '../../helpers/auto-dev.js';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// The sync-state block of auto-dev (pre-triage, Phase 0). It is taken from the joined parts, freed
// of its indentation and run in /bin/bash and `zsh -f` against throw-away repositories whose
// `origin` is a local path. A state that was not measured must never read as "0 behind", and the
// block itself must not move the branch: the fast-forward belongs to mgr-gitnerd (R010).
// ---------------------------------------------------------------------------

const BEGIN_MARK = '# BEGIN sync-state (ONE Bash call)';
const END_MARK = '# END sync-state';

function extractBlock(text: string): string {
  const lines = text.split('\n');
  expect(lines.filter((l) => l.includes(BEGIN_MARK))).toHaveLength(1);
  expect(lines.filter((l) => l.includes(END_MARK))).toHaveLength(1);
  const begin = lines.findIndex((l) => l.includes(BEGIN_MARK));
  const end = lines.findIndex((l) => l.includes(END_MARK));
  expect(end).toBeGreaterThan(begin);
  const body = lines.slice(begin + 1, end);
  const indent = Math.min(
    ...body.filter((l) => l.trim() !== '').map((l) => l.match(/^ */)?.[0].length ?? 0)
  );
  return body.map((l) => l.slice(indent)).join('\n');
}

const phase0 = (text: string): string =>
  text.slice(text.indexOf('Phase 0 — Sync'), text.indexOf('Phase 0.5 —'));
const BLOCK = extractBlock(readAutoDev('.claude'));

const SHELLS = [
  { name: '/bin/bash', argv: ['/bin/bash', '-s'] },
  { name: 'zsh -f', argv: ['zsh', '-f', '-s'] },
];
const HAS_ZSH = Bun.spawnSync(['sh', '-c', 'command -v zsh']).exitCode === 0;

const ENV = defined({
  ...envWithoutGit({ alsoDrop: ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'] }),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'T',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
});

const sandboxes: string[] = [];
afterAll(() => {
  for (const dir of sandboxes) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const res = Bun.spawnSync(['git', ...args], { cwd, env: ENV });
  if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
  return res.stdout.toString().trim();
}

interface Sandbox {
  root: string;
  repo: string;
  git: (...args: string[]) => string;
  /** Two commits of somebody else on `develop` of origin. */
  othersPush: () => void;
}

/** A clone on `develop`, in sync with a local bare `origin`, and a second clone of somebody else. */
function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'omcustom-syncstate-'));
  sandboxes.push(root);
  const origin = join(root, 'origin.git');
  const other = join(root, 'other');
  const repo = join(root, 'repo');
  git(root, 'init', '-q', '--bare', '-b', 'develop', origin);
  git(root, 'init', '-q', '-b', 'develop', other);
  git(other, 'commit', '-q', '--allow-empty', '-m', 'base');
  git(other, 'remote', 'add', 'origin', origin);
  git(other, 'push', '-q', 'origin', 'develop');
  git(root, 'clone', '-q', '--no-hardlinks', origin, repo);
  return {
    root,
    repo,
    git: (...args) => git(repo, ...args),
    othersPush: () => {
      for (const n of [1, 2]) git(other, 'commit', '-q', '--allow-empty', '-m', `other ${n}`);
      git(other, 'push', '-q', 'origin', 'develop');
    },
  };
}

function run(cwd: string, argv: string[], script: string, path?: string) {
  const env = path === undefined ? ENV : { ...ENV, PATH: `${path}:${ENV.PATH}` };
  const res = Bun.spawnSync(argv, { cwd, env, stdin: Buffer.from(`${script}\n`) });
  const lines = (out: Uint8Array) =>
    new TextDecoder()
      .decode(out)
      .split('\n')
      .filter((l) => l.startsWith('[pre-triage]'));
  return { code: res.exitCode, out: lines(res.stdout), err: lines(res.stderr) };
}

const halt = (reason: string) => ({ code: 3, out: [], err: [`[pre-triage] HALT: ${reason}`] });
const go = (code: number, line: string) => ({ code, out: [`[pre-triage] ${line}`], err: [] });

const STATES: { state: string; prepare: (box: Sandbox) => void; want: ReturnType<typeof run> }[] = [
  {
    state: 'in sync',
    prepare: () => {},
    want: go(0, 'in sync: 0 commits behind origin/develop, 0 ahead'),
  },
  {
    state: 'ahead',
    prepare: (box) => box.git('commit', '-q', '--allow-empty', '-m', 'mine'),
    want: go(0, 'in sync: 0 commits behind origin/develop, 1 ahead'),
  },
  {
    state: 'a branch that was never pushed, with a command in its name',
    prepare: (box) => box.git('checkout', '-q', '-b', 'topic/$(date>pwned)'),
    want: go(0, 'NOT COMPARED: this clone has no origin/topic/$(date>pwned)'),
  },
  {
    state: 'a branch whose remote copy was deleted',
    prepare: (box) => {
      box.git('checkout', '-q', '-b', 'gone');
      box.git('push', '-q', '-u', 'origin', 'gone');
      git(join(box.root, 'other'), 'push', '-q', 'origin', ':gone');
    },
    want: go(0, 'NOT COMPARED: this clone has no origin/gone'),
  },
  {
    state: 'behind',
    prepare: (box) => box.othersPush(),
    want: go(2, 'BEHIND: 2 commits behind origin/develop, working tree clean'),
  },
  {
    state: 'behind without an upstream setting',
    prepare: (box) => {
      box.git('branch', '-q', '--unset-upstream');
      box.othersPush();
    },
    want: go(2, 'BEHIND: 2 commits behind origin/develop, working tree clean'),
  },
  {
    state: 'behind with an untracked file',
    prepare: (box) => {
      box.othersPush();
      writeFileSync(join(box.repo, 'new'), 'x\n');
    },
    want: halt('2 commits behind, working tree dirty — manual reconcile required'),
  },
  {
    state: 'diverged',
    prepare: (box) => {
      box.othersPush();
      box.git('commit', '-q', '--allow-empty', '-m', 'mine');
    },
    want: halt(
      '2 commits behind and 1 ahead of origin/develop (diverged) — manual reconcile required'
    ),
  },
  {
    state: 'detached HEAD',
    prepare: (box) => {
      box.othersPush();
      box.git('checkout', '-q', '--detach');
    },
    want: halt('no branch is checked out (detached HEAD)'),
  },
  {
    state: 'offline (the path of origin is gone)',
    prepare: (box) => box.git('remote', 'set-url', 'origin', join(box.root, 'gone.git')),
    want: halt('fetch of origin failed, so the remote state is unknown'),
  },
];

/** Git commands that can fail after the fetch; each must stop the run instead of reading as 0. */
const FAILURES = [
  { command: 'show-ref', reason: 'lookup of origin/develop failed' },
  { command: 'rev-list', reason: 'commit count failed' },
  { command: 'status', reason: 'git status failed' },
];

function shim(box: Sandbox, command: string): string {
  const bin = join(box.root, 'bin');
  mkdirSync(bin);
  const real = Bun.which('git', { PATH: ENV.PATH });
  writeFileSync(
    join(bin, 'git'),
    `#!/bin/sh\n[ "$1" = ${command} ] && exit 128\nexec '${real}' "$@"\n`
  );
  chmodSync(join(bin, 'git'), 0o755);
  return bin;
}

for (const shell of SHELLS) {
  describe.skipIf(shell.argv[0] === 'zsh' && !HAS_ZSH)(`sync-state in ${shell.name}`, () => {
    test.each(STATES)('$state', ({ prepare, want }) => {
      const box = sandbox();
      prepare(box);
      const before = [box.git('rev-parse', 'HEAD'), box.git('status', '--short')];
      expect(run(box.repo, shell.argv, BLOCK)).toEqual(want);
      expect([box.git('rev-parse', 'HEAD'), box.git('status', '--short')]).toEqual(before);
    });

    test.each(FAILURES)('a failing git $command stops the run', ({ command, reason }) => {
      const box = sandbox();
      box.othersPush();
      expect(run(box.repo, shell.argv, BLOCK, shim(box, command))).toEqual(halt(reason));
    });

    test('the fast-forward of item 3 leads to "in sync", also without an upstream setting', () => {
      const pull = phase0(readAutoDev('.claude')).match(/^ *(git pull --ff-only .*)$/m)?.[1] ?? '';
      expect(pull).toContain('git pull --ff-only origin');
      const box = sandbox();
      box.git('branch', '-q', '--unset-upstream');
      box.othersPush();
      expect(run(box.repo, shell.argv, BLOCK).code).toBe(2);
      expect(run(box.repo, shell.argv, pull).code).toBe(0);
      expect(run(box.repo, shell.argv, BLOCK)).toEqual(
        go(0, 'in sync: 0 commits behind origin/develop, 0 ahead')
      );
    });
  });
}

describe.each([...AUTO_DEV_TREES])('Phase 0 in %s', (tree) => {
  const text = phase0(readAutoDev(tree));

  test('the block is the one that is tested here, and it does not pull', () => {
    expect(extractBlock(text)).toBe(BLOCK);
    expect(BLOCK).not.toMatch(/git (pull|merge|rebase|reset|checkout|switch)\b/);
  });

  test('mgr-gitnerd does the fast-forward, and every other exit code stops the run', () => {
    expect(text).toContain('Only for `BEHIND`: delegate the fast-forward to mgr-gitnerd (R010)');
    expect(text.match(/^ *git pull/gm)).toHaveLength(1);
    expect(text).toContain('- 3 or anything else: HALT with the printed line.');
    expect(text).not.toContain('synced or 0');
  });

  test('items 4 and 5 keep the numbers that other parts cite', () => {
    expect(text).toMatch(/^ {6}4\. Report current state:$/m);
    expect(text).toMatch(/^ {6}5\. Cross-reference checks/m);
  });
});
