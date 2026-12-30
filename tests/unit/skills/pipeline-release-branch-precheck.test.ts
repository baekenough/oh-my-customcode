import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// Tier-1 checks for the canonical release-branch-precheck block in auto-dev.yaml
// (release step 0). The block is extracted as written, de-indented and run in
// /bin/bash (3.2 on macOS) and `zsh -f` against throw-away repositories with a
// local bare `origin`. It must delete the local `release` branch only when none of
// its commits would be lost, and never with `git branch -D`.
//
// The last section covers release step c: the merge command carries no
// `--delete-branch`, because gh then removes the local branch with `git branch -D`
// (cli/cli v2.86.0, git/client.go DeleteLocalBranch), reproduced here with git alone.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const AUTO_DEV_COPIES = [
  '.claude/skills/pipeline/workflows/auto-dev.yaml',
  'templates/.claude/skills/pipeline/workflows/auto-dev.yaml',
  'workflows/auto-dev.yaml',
  'templates/workflows/auto-dev.yaml',
] as const;

const BEGIN_MARK = '# BEGIN release-branch-precheck (ONE Bash call)';
const END_MARK = '# END release-branch-precheck';
const HALT = 'HALT [release step 0] local branch "release" kept: ';
const COUNT_GUARD = `[ "$n" = 0 ] || halt_release`;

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

const BLOCK = extractBlock(readFileSync(resolve(REPO_ROOT, AUTO_DEV_COPIES[0]), 'utf8'));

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

interface Sandbox {
  root: string;
  repo: string;
  origin: string;
  git: (...args: string[]) => string;
  commit: (subject: string) => void;
}

/** A clone on `develop` whose `develop` is pushed to a local bare `origin`. */
function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'omcustom-relpre-'));
  sandboxes.push(root);
  const repo = join(root, 'repo');
  const origin = join(root, 'origin.git');
  const run = (cwd: string, args: string[]): string => {
    const res = Bun.spawnSync(['git', ...args], { cwd, env: ENV });
    if (res.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${res.stderr.toString()}`);
    return res.stdout.toString().trim();
  };
  run(root, ['init', '-q', '--bare', '-b', 'develop', origin]);
  run(root, ['init', '-q', '-b', 'develop', repo]);
  const git = (...args: string[]): string => run(repo, args);
  let n = 0;
  const commit = (subject: string): void => {
    n += 1;
    writeFileSync(join(repo, `f${n}-${Math.random().toString(36).slice(2)}`), `${subject}\n`);
    git('add', '-A');
    git('commit', '-q', '-m', subject);
  };
  commit('base');
  git('remote', 'add', 'origin', origin);
  git('push', '-q', 'origin', 'develop');
  git('fetch', '-q', 'origin');
  return { root, repo, origin, git, commit };
}

/** `release` with one commit of its own; HEAD returns to develop. */
function releaseWithCommit(box: Sandbox, subject: string): void {
  box.git('checkout', '-q', '-b', 'release');
  box.commit(subject);
  box.git('checkout', '-q', 'develop');
}

function hasRelease(box: Sandbox): boolean {
  return box.git('for-each-ref', '--format=%(refname)', 'refs/heads/release') !== '';
}

function runBlock(box: Sandbox, argv: string[], block: string = BLOCK) {
  const res = Bun.spawnSync(argv, { cwd: box.repo, env: ENV, stdin: Buffer.from(`${block}\n`) });
  return { code: res.exitCode, out: res.stdout.toString(), err: res.stderr.toString() };
}

describe('release-branch-precheck block text', () => {
  test('is identical in all four auto-dev.yaml copies', () => {
    for (const rel of AUTO_DEV_COPIES) {
      expect(extractBlock(readFileSync(resolve(REPO_ROOT, rel), 'utf8'))).toBe(BLOCK);
    }
  });

  test('never force-deletes a branch', () => {
    expect(BLOCK).not.toMatch(/branch\s+(-D\b|--delete\s+--force|-d\s+-f|-f\b)/);
    expect(BLOCK).toContain('git branch -d release');
  });

  test('a bare release ref blocks release/v* and deleting it unblocks', () => {
    const box = sandbox();
    box.git('branch', 'release');
    expect(() => box.git('branch', 'release/v1.0.0')).toThrow();
    box.git('branch', '-d', 'release');
    box.git('branch', 'release/v1.0.0');
  });
});

for (const shell of SHELLS) {
  const skip = shell.argv[0] === 'zsh' && !HAS_ZSH;

  describe.skipIf(skip)(`release-branch-precheck under ${shell.name}`, () => {
    function expectHalt(box: Sandbox, reason: string, count: string): string {
      const res = runBlock(box, shell.argv);
      expect(res.err).toContain(`${HALT}${reason}`);
      expect(res.err).toContain(`commits on no origin branch: ${count}`);
      expect(res.err).toContain('git branch -m release release-backup-');
      expect(res.code).toBe(3);
      expect(hasRelease(box)).toBe(true);
      return res.err;
    }

    function expectDeleted(box: Sandbox): void {
      const res = runBlock(box, shell.argv);
      expect(res.err).not.toContain('HALT');
      expect(res.code).toBe(0);
      expect(hasRelease(box)).toBe(false);
    }

    test('no release branch: does nothing', () => {
      const box = sandbox();
      const res = runBlock(box, shell.argv);
      expect(res).toEqual({ code: 0, out: '', err: '' });
    });

    test('branch already merged into origin/develop: deleted', () => {
      const box = sandbox();
      box.git('branch', 'release');
      box.commit('develop moves on');
      expectDeleted(box);
    });

    test('one commit not pushed: kept, with its number and subject', () => {
      const box = sandbox();
      releaseWithCommit(box, 'only here');
      const err = expectHalt(box, 'it holds commits that are on no origin branch', '1');
      expect(err).toContain('only here');
    });

    test('merged into local develop but not pushed: kept', () => {
      const box = sandbox();
      releaseWithCommit(box, 'local merge only');
      box.git('merge', '-q', '--ff-only', 'release');
      expectHalt(box, 'it holds commits that are on no origin branch', '1');
      // Control: without the count guard `git branch -d` alone would delete it.
      const mutant = BLOCK.split('\n')
        .filter((l) => !l.includes(COUNT_GUARD))
        .join('\n');
      expect(mutant).not.toBe(BLOCK);
      expect(runBlock(box, shell.argv, mutant).code).toBe(0);
      expect(hasRelease(box)).toBe(false);
    });

    test('pushed but not merged, no upstream: git branch -d refuses and the branch stays', () => {
      const box = sandbox();
      releaseWithCommit(box, 'pushed elsewhere');
      box.git('push', '-q', 'origin', 'release:refs/heads/keep');
      expectHalt(box, 'git branch -d refused', '0');
    });

    test('pushed to its upstream but not merged: deleted, the commit stays on origin', () => {
      const box = sandbox();
      releaseWithCommit(box, 'on upstream');
      box.git('push', '-q', '-u', 'origin', 'release');
      expectDeleted(box);
      expect(box.git('log', '-1', '--format=%s', 'origin/release')).toBe('on upstream');
    });

    test('origin/develop missing: kept, number unknown', () => {
      const box = sandbox();
      releaseWithCommit(box, 'unknown state');
      Bun.spawnSync(['git', '--git-dir', box.origin, 'update-ref', '-d', 'refs/heads/develop'], {
        env: ENV,
      });
      expectHalt(box, 'origin/develop is missing', 'unknown');
    });

    test('stale tracking ref of a branch deleted on origin does not count as pushed', () => {
      const box = sandbox();
      releaseWithCommit(box, 'gone from origin');
      box.git('push', '-q', 'origin', 'release:refs/heads/keep');
      Bun.spawnSync(['git', '--git-dir', box.origin, 'update-ref', '-d', 'refs/heads/keep'], {
        env: ENV,
      });
      expectHalt(box, 'it holds commits that are on no origin branch', '1');
    });

    test('fetch fails: kept', () => {
      const box = sandbox();
      box.git('branch', 'release');
      box.git('remote', 'set-url', 'origin', join(box.root, 'nowhere.git'));
      expectHalt(box, 'fetch of origin failed', 'unknown');
    });

    test('checked out in another worktree: kept', () => {
      const box = sandbox();
      box.git('branch', 'release');
      box.git('worktree', 'add', '-q', join(box.root, 'wt'), 'release');
      expectHalt(box, 'it is checked out in a worktree', '0');
    });

    test('checked out here: kept', () => {
      const box = sandbox();
      box.git('checkout', '-q', '-b', 'release');
      expectHalt(box, 'it is checked out in a worktree', '0');
    });

    test('detached HEAD: kept', () => {
      const box = sandbox();
      box.git('branch', 'release');
      box.git('checkout', '-q', '--detach');
      expectHalt(box, 'HEAD is detached', '0');
    });
  });
}

describe('release step c merge command', () => {
  const mergeLines = (rel: string): string[] =>
    readFileSync(resolve(REPO_ROOT, rel), 'utf8')
      .split('\n')
      .filter((l) => l.includes('mgr-gitnerd merges PR: gh pr merge'));

  test('has no branch deletion flag in any auto-dev.yaml copy', () => {
    for (const rel of AUTO_DEV_COPIES) {
      const lines = mergeLines(rel);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain('gh pr merge {n} --merge (');
      expect(lines[0]).not.toMatch(/\s(--delete-branch|-d)\b/);
    }
  });

  test('git branch -D (what --delete-branch runs) orphans a local-only commit, -d refuses', () => {
    const box = sandbox();
    box.git('checkout', '-q', '-b', 'release/v1');
    box.commit('in the pull request');
    box.git('push', '-q', '-u', 'origin', 'release/v1');
    box.commit('local only');
    const localOnly = box.git('rev-parse', 'HEAD');
    // The merge on the remote takes the pushed head; gh then switches to the base and pulls.
    box.git('checkout', '-q', 'develop');
    box.git('merge', '-q', '--no-ff', '-m', 'merge pr', 'origin/release/v1');
    box.git('push', '-q', 'origin', 'develop');

    expect(() => box.git('branch', '-d', 'release/v1')).toThrow();
    box.git('branch', '-D', 'release/v1');
    expect(box.git('for-each-ref', '--contains', localOnly)).toBe('');
    expect(box.git('log', '--format=%s', 'develop')).not.toContain('local only');
  });
});
