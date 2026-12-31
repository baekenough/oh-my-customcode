/**
 * scripts/setup-hooks.sh, which `prepare` runs on every `bun install`: it lets git run .husky/, says
 * what it did, and leaves hooks and settings of the user alone. All repositories are temporary.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const REPO = resolve(import.meta.dir, '../../..');
const MARK = '# Pre-commit hook for oh-my-customcode';

let base: string;
let root: string;

interface Result {
  code: number;
  out: string;
}

function run(cwd: string, command: string[], env: Record<string, string> = {}): Result {
  const r = Bun.spawnSync(command, {
    cwd,
    env: { ...envWithoutGit({ pinConfig: true }), ...env },
  });
  return { code: r.exitCode, out: `${r.stdout}${r.stderr}` };
}

function git(cwd: string, ...args: string[]): string {
  const r = run(cwd, ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args]);
  if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.out}`);
  return r.out.trim();
}

const setup = (cwd: string, env?: Record<string, string>): Result =>
  run(cwd, ['sh', 'scripts/setup-hooks.sh'], env);

const hooksPath = (cwd: string): string =>
  run(cwd, ['git', 'config', '--get', 'core.hooksPath']).out.trim();

/** A folder with the script and a hook that writes the name of its folder to the file `ran`. */
function putTree(dir: string): void {
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, '.husky'));
  copyFileSync(join(REPO, 'scripts/setup-hooks.sh'), join(dir, 'scripts/setup-hooks.sh'));
  writeFileSync(join(dir, '.husky/pre-commit'), `#!/bin/sh\n\n${MARK}\npwd -P > ran\n`);
  chmodSync(join(dir, '.husky/pre-commit'), 0o755);
}

/** Commits an empty change and returns the folder in which our hook ran, if it ran. */
function commit(cwd: string): string | undefined {
  rmSync(join(cwd, 'ran'), { force: true });
  git(cwd, 'commit', '-q', '--allow-empty', '-m', 'x');
  return existsSync(join(cwd, 'ran')) ? readFileSync(join(cwd, 'ran'), 'utf8').trim() : undefined;
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'setup-hooks-')));
  root = join(base, 'main folder');
  putTree(root);
  git(root, 'init', '-q');
  git(root, 'add', '.husky', 'scripts');
  git(root, 'commit', '-q', '-m', 'first');
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('setup-hooks.sh', () => {
  test('main folder: activates the hook, and a second run changes nothing', () => {
    expect(commit(root)).toBeUndefined();
    const first = setup(root);
    expect(first).toEqual({ code: 0, out: 'Git hooks: active, core.hooksPath is now .husky.\n' });
    expect(commit(root)).toBe(root);
    expect(setup(root)).toEqual({ code: 0, out: 'Git hooks: already active (.husky).\n' });
    expect(readdirSync(join(root, '.git/hooks')).filter((f) => !f.endsWith('.sample'))).toEqual([]);
  });

  test('linked worktree: every checkout runs its own hook', () => {
    const linked = join(base, 'linked');
    git(root, 'worktree', 'add', '-q', linked);
    expect(setup(linked)).toEqual({
      code: 0,
      out: 'Git hooks: active, core.hooksPath is now .husky.\n',
    });
    expect(commit(linked)).toBe(linked);
    expect(commit(root)).toBe(root);
  });

  test('exported tree: nothing to do, also below another repository', () => {
    const exported = join(base, 'exported');
    putTree(exported);
    const inside = join(root, 'node_modules/exported');
    putTree(inside);
    for (const dir of [exported, inside]) {
      const r = setup(dir);
      expect(r.code).toBe(0);
      expect(r.out).toContain('is not the top folder of a git repository, nothing to set up');
    }
    expect(hooksPath(root)).toBe('');
  });

  test('leaves a hooks path alone that is already set, for the repository or for the user', () => {
    git(root, 'config', 'core.hooksPath', '/somewhere/hooks');
    const local = setup(root);
    expect(local.code).toBe(0);
    expect(local.out).toContain("core.hooksPath is '/somewhere/hooks', left as it is");
    expect(hooksPath(root)).toBe('/somewhere/hooks');

    git(root, 'config', '--unset', 'core.hooksPath');
    const global = join(base, 'gitconfig');
    writeFileSync(global, '[core]\n\thooksPath = /home/me/hooks\n');
    expect(setup(root, { GIT_CONFIG_GLOBAL: global }).out).toContain("is '/home/me/hooks'");
    expect(hooksPath(root)).toBe('');
  });

  test('an absolute path to .husky counts as active', () => {
    git(root, 'config', 'core.hooksPath', join(root, '.husky'));
    expect(setup(root).out).toContain('already active');
  });

  test('keeps hooks of the user, whatever their name, and says how to switch', () => {
    const hooks = join(root, '.git/hooks');
    mkdirSync(hooks, { recursive: true });
    for (const name of ['pre-commit', 'commit-msg']) {
      const file = join(hooks, name);
      writeFileSync(file, '#!/bin/sh\necho mine\n');
      const linked = join(base, `linked-${name}`);
      git(root, 'worktree', 'add', '-q', linked);
      for (const dir of [root, linked]) {
        const r = setup(dir);
        expect(r.code).toBe(0);
        expect(r.out).toContain('found your hook');
        expect(r.out).toContain('nothing was changed');
        expect(hooksPath(dir)).toBe('');
      }
      expect(readFileSync(file, 'utf8')).toBe('#!/bin/sh\necho mine\n');
      rmSync(file);
    }
  });

  /** Adds the hook file to the versions that the script knows as shipped. */
  function ship(file: string): void {
    const script = join(root, 'scripts/setup-hooks.sh');
    const text = readFileSync(script, 'utf8');
    expect(text).toMatch(/^SHIPPED="$/m);
    writeFileSync(
      script,
      text.replace(/^SHIPPED="$/m, `SHIPPED="\n${git(root, 'hash-object', file)}`)
    );
  }

  test('an unchanged copy of our hook, present or older, is no hook of the user', () => {
    const copy = join(root, '.git/hooks/pre-commit');
    mkdirSync(join(root, '.git/hooks'), { recursive: true });
    copyFileSync(join(root, '.husky/pre-commit'), copy);
    expect(setup(root).out).toContain('active, core.hooksPath is now .husky');

    git(root, 'config', '--unset', 'core.hooksPath');
    writeFileSync(copy, `#!/bin/sh\n${MARK}\necho older\n`);
    expect(setup(root).out).toContain('found your hook');
    ship(copy);
    expect(setup(root).out).toContain('active, core.hooksPath is now .husky');
    expect(readFileSync(copy, 'utf8')).toContain('echo older');
  });

  test('a copy of our hook that the user extended keeps running (RB-01)', () => {
    const copy = join(root, '.git/hooks/pre-commit');
    mkdirSync(join(root, '.git/hooks'), { recursive: true });
    const ours = readFileSync(join(root, '.husky/pre-commit'), 'utf8');
    for (const text of [`${ours}exit 1\n`, ours.replace('\n\n', '\nexit 1\n'), `${ours}\n`]) {
      writeFileSync(copy, text);
      const r = setup(root);
      expect(r.code).toBe(0);
      expect(r.out).toContain('found your hook');
      expect(hooksPath(root)).toBe('');
    }
    // Our text under another name was put there by the user.
    writeFileSync(copy, ours);
    writeFileSync(join(root, '.git/hooks/pre-push'), ours);
    expect(setup(root).out).toContain('found your hook .git/hooks/pre-push');
  });

  test('changes nothing when git fails to answer', () => {
    const stubs = join(base, 'stubs');
    mkdirSync(stubs);
    for (const question of ['config --get', 'rev-parse --git-common-dir', 'hash-object']) {
      const copy = join(root, '.git/hooks/pre-commit');
      mkdirSync(join(root, '.git/hooks'), { recursive: true });
      // Only the last question is about a hook; the others must stop the script without one.
      if (question === 'hash-object') writeFileSync(copy, `#!/bin/sh\n${MARK}\necho mine\n`);
      writeFileSync(
        join(stubs, 'git'),
        `#!/bin/sh\ncase "$*" in "${question}"*) exit 3 ;; esac\nexec "${Bun.which('git')}" "$@"\n`
      );
      chmodSync(join(stubs, 'git'), 0o755);
      const r = setup(root, { PATH: `${stubs}:${process.env.PATH}` });
      expect([question, hooksPath(root)]).toEqual([question, '']);
      expect(r.out).not.toMatch(/active/);
    }
  });

  test('knows every version of the hook that the script used to copy', () => {
    const last = 'ffce0b3c'; // v2.0.51: later versions of the script copy nothing
    const log = run(REPO, ['git', 'log', '--format=%h', last, '--', '.husky/pre-commit']);
    if (
      log.code !== 0 ||
      run(REPO, ['git', 'rev-parse', '--is-shallow-repository']).out !== 'false\n'
    )
      return;
    const text = readFileSync(join(REPO, 'scripts/setup-hooks.sh'), 'utf8');
    const commits = log.out.trim().split('\n');
    expect(commits.length).toBe(12);
    for (const id of commits) {
      expect(text).toContain(`\n${git(REPO, 'rev-parse', `${id}:.husky/pre-commit`)}\n`);
    }
  });

  test('reports a missing hook and a setting that cannot be written, without a success line', () => {
    writeFileSync(join(root, '.git/config.lock'), '');
    const locked = setup(root);
    expect(locked.code).toBe(1);
    expect(locked.out).toContain('could not be set, nothing was set up');
    rmSync(join(root, '.git/config.lock'));

    rmSync(join(root, '.husky/pre-commit'));
    const missing = setup(root);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain('missing or not executable');
    for (const { out } of [locked, missing]) expect(out).not.toMatch(/active/);
  });

  test('works without git', () => {
    const bin = join(base, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'dirname'), `#!/bin/sh\necho "\${1%/*}"\n`);
    chmodSync(join(bin, 'dirname'), 0o755);
    expect(run(root, [Bun.which('sh') ?? 'sh', 'scripts/setup-hooks.sh'], { PATH: bin })).toEqual({
      code: 0,
      out: 'Git hooks: git not found, nothing to set up.\n',
    });
  });

  test('`bun install` cannot fail because of it, and the hook of this repository has the mark', () => {
    const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
    expect(scripts.prepare).toBe('sh scripts/setup-hooks.sh || true');
    expect(readFileSync(join(REPO, '.husky/pre-commit'), 'utf8').split('\n')).toContain(MARK);
  });
});
