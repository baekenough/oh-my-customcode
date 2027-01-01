/**
 * Defects of the review skills (#2148, package A3). The commands are taken from the skills and mode files
 * and run in a scratch repository, in bash and, where it is installed, in zsh.
 *
 * K22 and L8 are covered by skill-shell-blocks.test.ts.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { defined, envWithoutGit } from '../../helpers/git-env';

const SKILLS = resolve(import.meta.dir, '../../../.claude/skills');
const read = (name: string, file = 'SKILL.md'): string =>
  readFileSync(join(SKILLS, name, file), 'utf8');
const SHELLS = ['bash', 'zsh'].filter((shell) => Bun.which(shell) !== null);
const env = defined(envWithoutGit({ pinConfig: true, alsoDrop: ['BASH_ENV', 'ENV'] }));

/** The first match of `pattern`; a missing one fails with the pattern instead of `undefined`. */
function extract(text: string, pattern: RegExp): string {
  const match = text.match(pattern);
  if (!match) throw new Error(`not found: ${pattern}`);
  return match[1];
}

/** The bash block that contains `marker`. */
function bashBlock(text: string, marker: string): string {
  const block = [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].find((m) =>
    m[1].includes(marker)
  );
  if (!block) throw new Error(`no bash block with: ${marker}`);
  return block[1];
}

/** The section of deep-verify that starts with `### Round <n>`. */
const round = (n: number): string =>
  extract(read('deep-verify'), new RegExp(`^### (Round ${n}:[\\s\\S]*?)^##`, 'm'));

/** Names that git accepts for a branch. */
const BRANCHES = ["it's/$lang", 'a$(id>expanded)'];

let repo: string;
let scratch: string;

function run(
  shell: string,
  command: string,
  extraEnv: Record<string, string> = {}
): { code: number; out: string } {
  // -f: zsh does not read the user's startup files.
  const args = shell === 'zsh' ? ['-f', '-c', command] : ['-c', command];
  const result = Bun.spawnSync([shell, ...args], {
    cwd: repo,
    env: { ...env, TMPDIR: scratch, ...extraEnv },
  });
  return { code: result.exitCode, out: result.stdout.toString() };
}

/** Runs git without a shell; returns the exit code. */
const git = (...args: string[]): number =>
  Bun.spawnSync(['git', ...args], { cwd: repo, env }).exitCode;

const changedFiles = (diff: string): string[] =>
  [...diff.matchAll(/^diff --git a\/(\S+) /gm)].map((match) => match[1]);

const write = (file: string, text: string): void => writeFileSync(join(repo, file), text);
const content = (file: string): string => readFileSync(join(repo, file), 'utf8');

/** The bash block of Round 1 for one kind of target, with the names filled in. */
function diffOf(kind: string, base: string, branch = ''): string {
  const section = extract(round(1), new RegExp(`^${kind}[^\\n]*:\\n([\\s\\S]*)`, 'm'));
  return fill(bashBlock(section, 'git diff'), { base, branch });
}

/** Puts values into the placeholders of a command. A `$` in a value has no meaning here. */
const fill = (command: string, values: Record<string, string>): string =>
  Object.entries(values).reduce(
    (text, [key, value]) => text.replaceAll(`{${key}}`, () => value),
    command
  );

/** The documented command that saves the files of a fix; returns the id of the fix. */
function saveBefore(shell: string, ...files: string[]): string {
  const block = bashBlock(round(5), 'fix-files.cjs before');
  const { code, out } = run(shell, inRepo(fill(block, { files: JSON.stringify(files) })));
  expect([code, out]).toEqual([0, expect.stringMatching(/^[A-Za-z0-9]{6}\n$/)]);
  return out.trim();
}

/** Runs a command of the Round 5 table. */
function fixFiles(shell: string, command: 'after' | 'undo' | 'drop', id: string) {
  const text = extract(
    round(5),
    new RegExp(`\\| \`(node [^\`]*fix-files\\.cjs ${command} \\{id\\})\` \\|`)
  );
  return run(shell, inRepo(fill(text, { id })));
}

/** The scratch repository has no copy of the skill. */
const inRepo = (command: string): string =>
  command.replace('.claude/skills/deep-verify/', () => `${SKILLS}/deep-verify/`);

/** Names that the shell would change, split or read as an option, or that end a quoted string. */
const NAMES = [
  'routes/$lang/index.tsx',
  "it's.ts",
  'with space.ts',
  '-option.ts',
  'line\nbreak.ts',
  'double".ts',
  '$(touch expanded).ts',
  '`touch expanded`.ts',
  'back\\nslash.ts',
  'routes/[id].tsx',
];

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'review-skills-'));
  scratch = `${repo}.tmp`;
  mkdirSync(scratch);
  mkdirSync(join(repo, 'routes/$lang'), { recursive: true });
  write('app.ts', 'one\ntwo\n');
  const setup = run(
    'bash',
    'git init -q -b develop && git config user.name t && git config user.email t@example.com &&' +
      ' git add . && git commit -qm base && git checkout -qb feature &&' +
      ' echo committed > committed.ts && git add . && git commit -qm change'
  );
  expect(setup.code).toBe(0);
});

afterEach(() => {
  for (const path of [repo, scratch]) rmSync(path, { recursive: true, force: true });
});

for (const shell of SHELLS) {
  describe(`commands in ${shell}`, () => {
    test('F2, B-23: the diff of the checked-out branch, for any name of the base', () => {
      const untracked = extract(read('deep-verify'), /`(git ls-files --others[^`]*)`/);
      write('app.ts', 'one\nuncommitted\n');
      write('untracked.ts', 'new\n');
      for (const base of ['trunk', ...BRANCHES]) {
        expect(git('branch', base, 'develop')).toBe(0);
        const { code, out } = run(shell, diffOf('Checked-out branch', base));
        expect([code, changedFiles(out)]).toEqual([0, ['app.ts', 'committed.ts']]);
      }
      expect(run(shell, untracked).out).toBe('untracked.ts\n');
      // A missing base is an error, not an empty diff.
      expect(run(shell, diffOf('Checked-out branch', 'missing')).code).toBeGreaterThan(1);
    });

    test('B-23: the diff of another branch does not read the working tree', () => {
      expect(git('checkout', '-q', 'develop')).toBe(0);
      write('app.ts', 'one\nuncommitted\n');
      for (const branch of ['topic', ...BRANCHES]) {
        expect(git('branch', branch, 'feature')).toBe(0);
        const { code, out } = run(shell, diffOf('Another branch', 'develop', branch));
        expect([code, changedFiles(out)]).toEqual([0, ['committed.ts']]);
      }
      expect(run(shell, diffOf('Another branch', 'develop', 'missing')).code).toBeGreaterThan(1);
      expect(existsSync(join(repo, 'expanded'))).toBe(false);
    });

    test('RA-01: undo removes the new file and keeps the file that its name expands to', () => {
      write('routes/index.tsx', 'uncommitted\n');
      const id = saveBefore(shell, 'routes/$lang/index.tsx');
      write('routes/$lang/index.tsx', 'bad fix\n');
      expect(fixFiles(shell, 'after', id).code).toBe(0);
      expect(fixFiles(shell, 'undo', id).code).toBe(0);
      expect(existsSync(join(repo, 'routes/$lang/index.tsx'))).toBe(false);
      expect(content('routes/index.tsx')).toBe('uncommitted\n');
    });

    test('F19, RA-01: undo restores changed and deleted files with any name', () => {
      const before = 'one\nuncommitted\r\nno newline at the end';
      for (const name of NAMES) write(name, before);
      chmodSync(join(repo, NAMES[1]), 0o755);
      const id = saveBefore(shell, ...NAMES);
      const [deleted, ...changed] = NAMES;
      rmSync(join(repo, deleted));
      for (const name of changed) write(name, 'bad fix\n');
      chmodSync(join(repo, NAMES[1]), 0o644);
      expect(fixFiles(shell, 'after', id).code).toBe(0);
      expect(fixFiles(shell, 'undo', id).code).toBe(0);
      for (const name of NAMES) expect([name, content(name)]).toEqual([name, before]);
      expect(statSync(join(repo, NAMES[1])).mode & 0o777).toBe(0o755);
      expect(existsSync(join(repo, 'expanded'))).toBe(false);
      expect(fixFiles(shell, 'drop', id).code).toBe(0);
      expect(readdirSync(scratch)).toEqual([]);
    });

    test('RA-01: undo removes new files with any name', () => {
      const id = saveBefore(shell, ...NAMES);
      for (const name of NAMES) write(name, 'bad fix\n');
      expect(fixFiles(shell, 'after', id).code).toBe(0);
      expect(fixFiles(shell, 'undo', id).code).toBe(0);
      expect(NAMES.filter((name) => existsSync(join(repo, name)))).toEqual([]);
    });

    test('B-02: if one file changed after the fix, nothing is undone', () => {
      for (const later of ['app.ts', 'new.ts']) {
        write('app.ts', 'before\n');
        rmSync(join(repo, 'new.ts'), { force: true });
        const id = saveBefore(shell, 'app.ts', 'new.ts');
        write('app.ts', 'fix A\n');
        write('new.ts', 'fix A\n');
        expect(fixFiles(shell, 'undo', id).code).toBe(2);
        expect(fixFiles(shell, 'after', id).code).toBe(0);
        write(later, 'fix A\nfix B\n');
        expect(fixFiles(shell, 'undo', id).code).toBe(1);
        for (const name of ['app.ts', 'new.ts'])
          expect(content(name)).toBe(name === later ? 'fix A\nfix B\n' : 'fix A\n');
      }
    });

    test('B-37: the generated-code guard finds each marker and reports its own failure', () => {
      const guard = (target: string) =>
        run(shell, fill(bashBlock(read('dev-review'), 'DO NOT EDIT'), { target }));
      write('-generated.ts', 'plain\n');
      expect(guard('-generated.ts')).toEqual({ code: 1, out: '' });
      for (const marker of ['DO NOT EDIT', 'auto-generated', '@generated']) {
        write('-generated.ts', `// ${marker}\n`);
        expect(guard('-generated.ts')).toEqual({ code: 0, out: '-generated.ts\n' });
      }
      expect(guard('missing.ts').code).toBeGreaterThan(1);
      for (const name of NAMES) {
        write(name, '// @generated\n');
        expect(guard(name)).toEqual({ code: 0, out: `${name}\n` });
      }
      expect(existsSync(join(repo, 'expanded'))).toBe(false);
    });

    test('K21, B-37: the formatting guard sees a whitespace-only change, also a staged one', () => {
      const block = fill(bashBlock(read('dev-review'), 'diff -w'), { target: 'app.ts' });
      write('app.ts', '  one\ntwo\n');
      expect(run(shell, block).out.trim()).toMatch(/^1 file changed, [^\n]*$/);
      expect(run('bash', 'git add app.ts').code).toBe(0);
      expect(run(shell, block).out.trim()).toMatch(/^1 file changed, [^\n]*$/);
      write('app.ts', 'three\ntwo\n');
      expect(run(shell, block).out).toContain('+three');
    });

    test('RA-01: the formatting guard reads the named target and no other file', () => {
      const guard = bashBlock(read('dev-review'), 'diff -w');
      for (const name of [...NAMES, 'routes/index.tsx', 'routes/i.tsx']) write(name, 'one\n');
      expect(git('add', '.')).toBe(0);
      expect(git('commit', '-qm', 'names')).toBe(0);
      for (const name of ['routes/index.tsx', 'routes/i.tsx']) write(name, 'other\n');
      for (const name of NAMES) {
        expect([name, run(shell, fill(guard, { target: name }))]).toEqual([
          name,
          { code: 0, out: '' },
        ]);
        write(name, ' one\n');
        expect(run(shell, fill(guard, { target: name })).out.trim()).toMatch(
          /^1 file changed, [^\n]*$/
        );
      }
    });

    test('K21: the linter guard finds one config without the others', () => {
      const block = bashBlock(read('dev-review'), 'biome.json');
      expect(run(shell, block)).toEqual({ code: 0, out: '' });
      write('biome.json', '{}');
      expect(run(shell, block)).toEqual({ code: 0, out: './biome.json\n' });
      write('eslint.config.js', '');
      expect(run(shell, block).out).toContain('./eslint.config.js\n');
    });

    test('K23, B-24: the release guard tells a match, no match and its own failure apart', () => {
      const guard = bashBlock(read('deep-verify'), 'grep -rnE');
      const roots = ['.claude', 'templates/.claude'];
      const plant = (root: string, text: string): string => {
        for (const dir of ['skills/planted', 'agents'])
          mkdirSync(join(repo, root, dir), { recursive: true });
        const file = `${root}/skills/planted/SKILL.md`;
        write(file, `${text}\n`);
        return file;
      };
      expect(run(shell, guard).code).toBeGreaterThan(1);
      // The first round is an installed project, which has no copies in templates/.
      for (const root of roots) {
        plant(root, 'No /tmp staging is needed.');
        expect(run(shell, guard)).toEqual({ code: 1, out: '' });
        for (const line of [
          'You MUST run it via /tmp/*.sh',
          'Use /tmp/*.sh, which is in any case the bypass script',
          'It asks regardless of `bypassPermissions`',
        ]) {
          const file = plant(root, line);
          expect(run(shell, guard)).toEqual({ code: 0, out: `${file}:1:${line}\n` });
        }
        plant(root, 'clean');
      }
    });
  });
}

describe('the block for a pull request that is not checked out', () => {
  /** Stands in for GitHub: `upstream` holds the pull requests, `bin/gh` answers `gh pr view`. */
  let hub: string;
  const pulls: Record<string, { expected: string; files: number }> = {};

  /** `gh pr view <n> --json <fields> --jq <expression>` and nothing else; records every call. */
  const FAKE_GH = `#!/bin/bash
printf '%s\\n' "$*" >> "$HUB/calls"
[ $# = 7 ] && [ "$1 $2 $4 $6" = 'pr view --json --jq' ] || exit 64
[ -f "$HUB/$3.json" ] || { echo 'GraphQL: Could not resolve to a PullRequest' >&2; exit 1; }
jq -r --arg fields "$5" "with_entries(select(.key as \\$k | \\$fields | split(\\",\\") | index(\\$k))) | $7" "$HUB/$3.json"
`;

  const at = (folder: string, ...args: string[]): string => {
    const result = Bun.spawnSync(['git', ...args], { cwd: join(hub, folder), env });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
    return result.stdout.toString().trimEnd();
  };

  /** Commits `count` new files and returns the commit. */
  const commit = (folder: string, name: string, count = 1): string => {
    for (let i = 0; i < count; i++) writeFileSync(join(hub, folder, `${name}-${i}.ts`), `${i}\n`);
    at(folder, 'add', '.');
    at(folder, 'commit', '-qm', name);
    return at(folder, 'rev-parse', 'HEAD');
  };

  const identify = (folder: string): void => {
    at(folder, 'config', 'user.name', 't');
    at(folder, 'config', 'user.email', 't@example.com');
  };

  /** Registers a pull request. The expected diff goes from the commit it was started on. */
  const pull = (n: number, start: string, base: string, head: string): void => {
    writeFileSync(
      join(hub, `${n}.json`),
      JSON.stringify({
        url: `file://${hub}/upstream/pull/${n}`,
        baseRefOid: base,
        headRefOid: head,
        baseRefName: 'develop',
      })
    );
    const names = at('upstream', 'diff', '--name-only', start, head);
    pulls[n] = {
      expected: withoutIndex(at('upstream', 'diff', start, head)),
      files: names.split('\n').length,
    };
  };

  /** The abbreviated ids in the `index` lines depend on the size of the repository. */
  const withoutIndex = (diff: string): string => diff.trimEnd().replace(/^index .*\n/gm, '');

  /** Everything that a fetch could change besides objects. */
  const state = (): string => {
    const fetchHead = join(repo, '.git/FETCH_HEAD');
    return [
      run('bash', 'git for-each-ref && git symbolic-ref HEAD && git status --porcelain').out,
      content('.git/config'),
      existsSync(fetchHead) ? content('.git/FETCH_HEAD') : 'no FETCH_HEAD',
    ].join('\n');
  };

  const block = (pr: string): string => fill(bashBlock(round(1), 'gh pr view'), { pr });
  const runBlock = (shell: string, pr: string) =>
    run(shell, block(pr), { PATH: `${hub}/bin:${process.env.PATH}`, HUB: hub });

  beforeAll(() => {
    hub = mkdtempSync(join(tmpdir(), 'review-pulls-'));
    for (const dir of ['bin', 'upstream']) mkdirSync(join(hub, dir));
    writeFileSync(join(hub, 'bin/gh'), FAKE_GH, { mode: 0o755 });

    at('upstream', 'init', '-q', '-b', 'develop');
    identify('upstream');
    // GitHub serves any commit by its id.
    at('upstream', 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    const start = commit('upstream', 'start');

    // 7: merged, more than 300 files, branch deleted; develop got a commit of its own before.
    at('upstream', 'checkout', '-qb', 'big');
    const big = commit('upstream', 'big', 301);
    at('upstream', 'checkout', '-q', 'develop');
    const beforeMerge = commit('upstream', 'other');
    at('upstream', 'merge', '-q', '--no-ff', '-m', 'merge', 'big');
    at('upstream', 'branch', '-q', '-D', 'big');
    at('upstream', 'update-ref', 'refs/pull/7/head', big);
    pull(7, start, beforeMerge, big);

    // 8: open; develop moved on after the branch was started.
    const openStart = at('upstream', 'rev-parse', 'develop');
    at('upstream', 'checkout', '-qb', 'topic');
    const topic = commit('upstream', 'topic', 2);
    at('upstream', 'checkout', '-q', 'develop');
    const later = commit('upstream', 'later');
    at('upstream', 'update-ref', 'refs/pull/8/head', topic);
    pull(8, openStart, later, topic);

    // 9: from a fork; upstream has its commit only through refs/pull/9/head.
    at('.', 'clone', '-q', 'upstream', 'fork');
    identify('fork');
    const fork = commit('fork', 'fork', 3);
    at('fork', 'push', '-q', 'origin', 'HEAD:refs/pull/9/head');
    pull(9, later, later, fork);
    expect(at('upstream', 'for-each-ref', '--contains', fork, '--format=%(refname)')).toBe(
      'refs/pull/9/head'
    );

    // 11: no common history with develop, so git diff itself fails after a good fetch.
    at('upstream', 'checkout', '-q', '--orphan', 'lone');
    const lone = commit('upstream', 'lone');
    at('upstream', 'checkout', '-q', 'develop');
    at('upstream', 'update-ref', 'refs/pull/11/head', lone);
    pull(11, later, later, lone);
  });

  afterAll(() => rmSync(hub, { recursive: true, force: true }));

  // A repository that knows upstream and is behind it, so that a normal fetch would move a ref.
  beforeEach(() => {
    rmSync(join(hub, 'calls'), { force: true });
    expect(git('remote', 'add', 'origin', `file://${hub}/upstream`)).toBe(0);
    expect(git('update-ref', 'refs/remotes/origin/develop', 'feature')).toBe(0);
  });

  for (const shell of SHELLS) {
    for (const [n, kind, files] of [
      ['7', 'merged, more than 300 files', 301],
      ['8', 'open, the base has moved on', 2],
      ['9', 'from a fork', 3],
    ] as const) {
      test(`${shell}: ${kind}`, () => {
        const before = state();
        const { code, out } = runBlock(shell, n);
        expect(code).toBe(0);
        expect(changedFiles(out)).toHaveLength(files);
        expect(pulls[n].files).toBe(files);
        expect(withoutIndex(out)).toBe(pulls[n].expected);
        expect(state()).toBe(before);
      });
    }

    test(`${shell}: a missing pull request or commit is an error, not an empty diff`, () => {
      const missing = runBlock(shell, '404');
      expect([missing.code === 0, missing.out]).toEqual([false, '']);
      // GitHub names a pull request whose commits cannot be fetched.
      const url = `file://${hub}/upstream/pull/10`;
      const oid = '1'.repeat(40);
      writeFileSync(
        join(hub, '10.json'),
        JSON.stringify({ url, baseRefOid: oid, headRefOid: oid })
      );
      const gone = runBlock(shell, '10');
      expect([gone.code === 0, gone.out]).toEqual([false, '']);
    });

    test(`${shell}: a value that is not a number is not run and does not reach gh`, () => {
      const before = state();
      const values = [
        '',
        '7; touch expanded',
        '$(touch expanded)',
        '`touch expanded`',
        "'; touch expanded; '",
        '"; touch expanded; "',
        '7 | touch expanded',
        '7 --web',
        '-7',
        '--web',
        '--repo=other/repo',
        '7 8',
        '7\n8',
        '7\ntouch expanded',
        '7\n',
        '\n7',
        '../7',
      ];
      for (const value of values) {
        const { code, out } = runBlock(shell, value);
        expect([value, code === 0, out]).toEqual([value, false, '']);
      }
      expect(existsSync(join(repo, 'expanded'))).toBe(false);
      expect(existsSync(join(hub, 'calls'))).toBe(false);
      expect(state()).toBe(before);
      // F11: the message shows the value as it is, without its escape sequences being applied.
      expect(run(shell, `{\n${block('a\\033b\\nc')}} 2>&1`).out).toBe(
        'not a pull request number: a\\033b\\nc\n'
      );
    });

    test(`${shell}: F12: a part of the diff can be printed, and a failed git diff stays visible`, () => {
      const hint = extract(round(1), /^(A large diff does not fit [^\n]*)$/m);
      const first = extract(hint, /with `([^`]+)` as its first line/);
      const filter = extract(hint, /`(\| [^`]+)` at the end of its last line/);
      const part = (pr: string) =>
        run(shell, `${first}\n${block(pr).trimEnd()} ${filter}\n`, {
          PATH: `${hub}/bin:${process.env.PATH}`,
          HUB: hub,
        });
      const whole = runBlock(shell, '7').out.split('\n');
      expect(part('7')).toEqual({ code: 0, out: `${whole.slice(500, 1000).join('\n')}\n` });
      for (const pr of ['11', '404', '7 8']) {
        expect([pr, runBlock(shell, pr).code === 0, part(pr).code === 0]).toEqual([
          pr,
          false,
          false,
        ]);
      }
    });
  }

  test('F1, F2, F3: the value is judged before the first command, in both files', () => {
    for (const text of [read('deep-verify'), read('dev-review', 'pull-request.md')]) {
      const steps = extract(text, /^## Workflow\n([\s\S]*)/m).replace(/\s+/g, ' ');
      const rule = steps.search(/only when it consists of digits alone/);
      expect(rule).toBeGreaterThan(-1);
      expect(rule).toBeLessThan(steps.search(/\b(gh|git) [a-z]/));
      expect(steps).toMatch(
        /Write anything else \(spaces, several lines, options\) into no command, (the )?here-documents included: stop and report it/
      );
    }
  });
});

test('F19: no round of deep-verify runs more agents at once than R009 allows', () => {
  const spawning = [1, 2, 3, 4, 5, 6, 7].filter((n) => /\bspawn\b/i.test(round(n)));
  expect(spawning).toEqual([2, 3, 5]);
  expect(round(2)).toMatch(
    /Reviewers 1-4 run in parallel; reviewers 5-6 start when that batch has finished/
  );
  expect(round(3)).toMatch(/at most 4 at a time/);
  expect(round(5)).toMatch(/spawn fix agent, one at a time\. The next fix starts only when/);
});

test('B-45: commands that discard the whole change appear in Round 5 only as forbidden', () => {
  const discard = /git (restore|checkout|reset|clean|stash)\b/;
  const lines = round(5)
    .split('\n')
    .filter((line) => discard.test(line));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toStartWith(
    '- Never undo a fix by hand, and never with `git restore`, `git checkout --`'
  );
});

test('K21, K23: no pattern that GNU grep reads differently', () => {
  // GNU grep has no \d in -E, and [^\n] excludes a backslash and the letter n.
  for (const name of ['deep-verify', 'dev-review']) {
    const greps = read(name)
      .replaceAll('\\\n', ' ')
      .split('\n')
      .filter((line) => /\bgrep -/.test(line));
    expect(greps.length).toBeGreaterThan(0);
    expect(greps.filter((line) => /\\d|\[\^?[^\]]*\\n/.test(line))).toEqual([]);
  }
});

test('F22: plain Java goes to the agent that dev-lead-routing names', () => {
  const owner = extract(read('dev-lead-routing'), /^\| `\.java` \| (\S+) \|$/m);
  for (const name of ['dev-review', 'dev-refactor']) {
    expect(extract(read(name), /^\| \.java \| (\S+) \|/m)).toBe(owner);
  }
});

test('severity_gate: one Major issue fails the round, whatever the score is', () => {
  const text = read('evaluator-optimizer');
  const preset = extract(text, /### Code Preset\n[\s\S]*?```yaml\n([\s\S]*?)\n```/);
  const gate = parse(preset)['evaluator-optimizer'].quality_gate;
  expect(gate.type).toBe('severity_gate');
  expect(gate.limits).toEqual({ critical: 0, major: 0 });
  const rule = extract(text, /^- \*\*severity_gate\*\*: (.*)$/m);
  expect(rule).toContain('Count the entries of `issues` per severity and compare with `limits`.');
  expect(rule).toContain(
    'With `severity_gate`, one Critical or Major issue fails the round, whatever the score is.'
  );
});

test('dev-review requires an explicit request and approval for --pr', () => {
  expect(read('dev-review')).toContain(
    '`--pr` runs only when the user asks for it in this request; it reports and changes nothing without approval.'
  );
});

test('E26: the CRG tools have their real names', () => {
  for (const text of [
    read('dev-review'),
    read('adversarial-review'),
    read('adversarial-review', 'pre-flight.md'),
  ]) {
    const tools = text.match(
      /\b(get_impact_radius|query_graph|get_minimal_context|detect_changes)\w*/g
    );
    expect(tools?.length).toBeGreaterThan(0);
    expect(tools?.filter((tool) => !tool.endsWith('_tool'))).toEqual([]);
  }
});

test('RA-01: no command of a review skill contains a placeholder for a name', () => {
  for (const text of [
    read('deep-verify'),
    read('dev-review'),
    read('dev-review', 'multi-model.md'),
    read('dev-review', 'pull-request.md'),
    read('dev-refactor'),
    read('adversarial-review'),
    read('adversarial-review', 'pre-flight.md'),
    read('sec-agentshield-wrapper'),
    read('evaluator-optimizer'),
    read('agent-eval-framework', 'se-benchmark.md'),
  ]) {
    const blocks = [...text.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((match) =>
      match[1].replace(/<<'(\w+)'\n[\s\S]*?^\1$/gm, '')
    );
    const spans = [...text.matchAll(/`((?:git|gh|grep|cp|cmp|rm|node|bash|diff) [^`\n]*)`/g)].map(
      (m) => m[1]
    );
    const placeholders = [...blocks, ...spans].flatMap(
      (command) => command.match(/\{[a-z]+\}/g) ?? []
    );
    // An id and the number of a pull request have no special characters.
    expect(placeholders.filter((p) => p !== '{id}' && p !== '{pr}')).toEqual([]);
  }
});

describe('fix-files.cjs refuses wrong input and changes nothing', () => {
  const call = (args: string[], input: string) => {
    const result = Bun.spawnSync(
      ['node', join(SKILLS, 'deep-verify/scripts/fix-files.cjs'), ...args],
      {
        cwd: repo,
        env: { ...env, TMPDIR: scratch },
        stdin: Buffer.from(input),
      }
    );
    return { code: result.exitCode, out: result.stdout.toString().trim() };
  };

  test('names that are not files of the project', () => {
    symlinkSync(tmpdir(), join(repo, 'outside'));
    symlinkSync('app.ts', join(repo, 'link.ts'));
    const inputs = ['', 'app.ts', '[]', '[1]', '[""]', '{"a":1}'];
    const names = ['../x.ts', '/etc/hosts', '.', 'routes', 'link.ts', 'outside/x.ts'];
    for (const input of [...inputs, ...names.map((name) => JSON.stringify(['app.ts', name]))])
      expect([input, call(['before'], input).code]).toEqual([input, 2]);
    expect(readdirSync(scratch)).toEqual([]);
  });

  test('wrong commands and ids', () => {
    for (const args of [
      [],
      ['toString'],
      ['undo'],
      ['undo', '../abc'],
      ['drop', 'abcdef'],
      ['after', 'abcdef', 'x'],
    ])
      expect([args, call(args, '["app.ts"]').code]).toEqual([args, 2]);
  });

  test('a file added later is saved, the first copy of a file is kept', () => {
    const id = call(['before'], '["app.ts"]').out;
    write('app.ts', 'fix\n');
    expect(call(['before', id], '["app.ts", "./app.ts", "later.ts"]')).toEqual({
      code: 0,
      out: id,
    });
    write('later.ts', 'fix\n');
    expect(call(['after', id], '').code).toBe(0);
    expect(call(['after', id], '').code).toBe(2);
    expect(call(['before', id], '["more.ts"]').code).toBe(2);
    expect(call(['undo', id], '').code).toBe(0);
    expect(content('app.ts')).toBe('one\ntwo\n');
    expect(existsSync(join(repo, 'later.ts'))).toBe(false);
  });
});
