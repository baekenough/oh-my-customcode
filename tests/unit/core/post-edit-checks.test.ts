import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { psOf, readPid, waitFor } from '../../helpers/wait-for.js';

/**
 * post-edit-checks.sh: PostToolUse Edit. Format, then store the hash, then check (v2.0.51).
 *
 * PATH holds only links to the named system tools plus the stubs of the test, so no formatter or
 * checker of this machine takes part, and `npx` is a stub that only leaves a trace. Every stub
 * appends "<name> <cwd> <arguments>" to the log.
 */

const REPO = resolve(import.meta.dir, '../../..');
const SCRIPTS = join(REPO, 'templates/.claude/hooks/scripts');
const HOOK = join(SCRIPTS, 'post-edit-checks.sh');
const VALIDATOR = join(SCRIPTS, 'content-hash-validator.sh');

/** For the cases that wait for a limit or run the real compiler; bun's own default is 5 s. */
const SLOW_TEST_MS = 60_000;
// The limits below are 3 s, not less: the hook counts whole seconds and keeps one back for the end of a
// tool, so with 2 s a start just before a new second leaves no time and the tool is never started.
// Where a signal ends the tool the limit plays no part: 44 s, the most that can be set. A formatter gets
// 10 s of them.

const SYSTEM_TOOLS =
  'bash sh env jq cat head cut sleep rm mktemp readlink grep cksum md5 md5sum mkdir mv find id getconf basename dirname sed awk ls ln wc cmp cp stat mkfifo';
const GIT = Bun.which('git');

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

let lab: string;
let bin: string;
let project: string;
let state: string;
let log: string;

beforeEach(() => {
  lab = realpathSync(mkdtempSync(join(tmpdir(), 'omcc post edit (')));
  bin = join(lab, 'bin');
  project = join(lab, 'my project [1]');
  state = join(lab, 'state');
  log = join(lab, 'calls.log');
  for (const dir of [bin, join(project, 'src'), state, join(lab, 'home')]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  for (const name of SYSTEM_TOOLS.split(' ')) {
    const real = Bun.which(name);
    if (real) symlinkSync(real, join(bin, name));
  }
  stub('npx', 'exit 0');
});

afterEach(() => {
  rmSync(lab, { recursive: true, force: true });
});

function put(path: string, text: string, mode = 0o644): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  chmodSync(path, mode);
  return path;
}

/** A tool on PATH, or at `path`. `"$last"` is its last argument. */
function stub(name: string, body: string, path = join(bin, name)): string {
  const trace = `printf '%s %s %s\\n' '${name}' "$PWD" "$*" >> '${log}'`;
  const last = 'for last in "$@"; do :; done';
  const first = '[ "$1" != first-start ] || exit 0';
  return put(path, `#!/bin/bash\n${first}\n${trace}\n${last}\n${body}\n`, 0o755);
}

/** macOS checks a new program at its first start: not within a limit of 3 s. Leaves no trace. */
function startOnce(tool: string): void {
  spawnSync(tool, ['first-start']);
}

const calls = (): string[] =>
  existsSync(log) ? readFileSync(log, 'utf-8').trimEnd().split('\n') : [];
const callNames = (): string[] => calls().map((line) => line.split(' ')[0] ?? '');

interface Payload {
  event?: string;
  old?: string;
  text?: string;
}

function payload(file: string, { event = 'PostToolUse', old = 'a', text = 'b' }: Payload = {}) {
  return JSON.stringify({
    hook_event_name: event,
    tool_name: 'Edit',
    tool_input: { file_path: file, old_string: old, new_string: text },
    tool_response: { filePath: file },
  });
}

function runScript(script: string, input: string, env: Record<string, string> = {}, cwd = '/') {
  const child = spawnSync(join(bin, 'bash'), [script], {
    input,
    cwd,
    env: {
      PATH: bin,
      HOME: join(lab, 'home'),
      TMPDIR: lab,
      LANG: 'en_US.UTF-8',
      CLAUDE_PROJECT_DIR: project,
      OMCUSTOM_STATE_DIR: state,
      ...env,
    },
    encoding: 'utf-8',
    timeout: 25_000,
  });
  // Whatever a test checks: a hook that hangs is a failure
  if ((child.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw child.error;
  expect(child.signal).toBeNull();
  return { code: child.status, stdout: child.stdout, stderr: child.stderr } satisfies Result;
}

const edit = (file: string, more: Payload = {}, env: Record<string, string> = {}, cwd = '/') =>
  runScript(HOOK, payload(file, more), env, cwd);

/** Exit 0, empty stderr, and nothing or ONE JSON line on stdout. Returns the text for the model. */
function context(result: Result): string {
  expect(result.code).toBe(0);
  expect(result.stderr).toBe('');
  if (result.stdout === '') return '';
  expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(result.stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(Object.keys(parsed)).toEqual(['hookSpecificOutput']);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
  return parsed.hookSpecificOutput.additionalContext;
}

const md5 = (path: string) => createHash('md5').update(readFileSync(path)).digest('hex');

/** The hashes stored for this process: the hook must use its own parent's store. */
function storedHash(file: string): string | undefined {
  const store = join(state, `.claude-content-hashes-${process.pid}.d`);
  if (!existsSync(store)) return undefined;
  const entries = readdirSync(store).map((name) => readFileSync(join(store, name), 'utf-8'));
  return entries.find((text) => text.split('\n')[1] === file)?.split('\n')[0];
}

/** A formatter: the text from stdin on stdout, with one more line at the end unless it is there. */
const APPEND = String.raw`text=$(cat); [ -n "$text" ] || exit 0; printf '%s\n' "$text"
case "$text" in *formatted) ;; *) echo formatted ;; esac`;

function prettierProject(): void {
  put(join(project, 'package.json'), '{ "devDependencies": { "prettier": "3" } }');
}

/** A project with a stub tsc that prints `lines` and exits 2. Returns the path of the tsc. */
function tscProject(lines: string[], before = ''): string {
  put(join(project, 'package.json'), '{}');
  put(join(project, 'tsconfig.json'), '{}');
  const text = put(join(lab, 'tsc.out'), `${lines.join('\n')}\n`);
  return stub('tsc', `${before}\ncat '${text}'\nexit 2`, join(project, 'node_modules/.bin/tsc'));
}

describe('post-edit-checks.sh: order and hash', () => {
  it('formats, stores the hash of the formatted file, then checks', () => {
    prettierProject();
    tscProject([], `cat '${state}'/.claude-content-hashes-*/* > '${lab}/hash at tsc'`);
    prettierProject();
    stub('prettier', APPEND);
    const file = put(join(project, 'src/a b.ts'), 'x\n');
    expect(context(edit(file))).toBe('');
    expect(readFileSync(file, 'utf-8')).toBe('x\nformatted\n');
    expect(callNames()).toEqual(['prettier', 'prettier', 'prettier', 'tsc']); // two for the proof
    expect(storedHash(file)).toBe(md5(file));
    // tsc already found the hash of the formatted file.
    expect(readFileSync(join(lab, 'hash at tsc'), 'utf-8').split('\n')[0]).toBe(md5(file));
  });

  it('the next PreToolUse Edit accepts the formatted file and warns about a later change', () => {
    prettierProject();
    stub('prettier', APPEND);
    const file = put(join(project, 'src/a.js'), 'x\n');
    edit(file);
    const before = payload(file, { event: 'PreToolUse' });
    expect(runScript(VALIDATOR, before).stdout).toBe('');
    writeFileSync(file, 'someone else\n');
    expect(runScript(VALIDATOR, before).stdout).toContain('[Content-Hash] WARNING');
  });

  it('ignores a parent number that is no number', () => {
    const file = put(join(project, 'a.md'), 'x\n');
    const input = payload(file);
    runScript(VALIDATOR, input, { OMCUSTOM_HOOK_PPID: '../7' });
    expect(readdirSync(state)).toEqual([`.claude-content-hashes-${process.pid}.d`]);
  });

  it.each(['a.md', 'a.TS', 'a.mts', 'a.json', 'go'])('%s: only the hash, no output', (name) => {
    prettierProject();
    for (const tool of ['prettier', 'gofmt', 'ruff', 'ty']) stub(tool, APPEND);
    const file = put(join(project, name), 'console.log(1)\n');
    expect(edit(file, { text: 'console.log(1)' }).stdout).toBe('');
    expect(calls()).toEqual([]);
    expect(storedHash(file)).toBe(md5(file));
  });

  it('leaves no temporary file', () => {
    tscProject([]);
    edit(put(join(project, 'src/a.ts'), 'x\n'));
    expect(readdirSync(lab).filter((name) => name.startsWith('omcustom-post-edit'))).toEqual([]);
  });

  it.each([
    ['no object', '[]'],
    ['no JSON', 'not json'],
    ['nothing', ''],
    ['a NUL byte', '{"a":"\0"}'],
    ['a scalar tool_input', '{"tool_name":"Edit","tool_input":"x"}'],
    ['no path', '{"tool_name":"Edit","tool_input":{}}'],
    ['a missing file', payload('/nonexistent/a.ts')],
    ['a folder', payload('/tmp')],
  ])('says nothing for %s', (_label, input) => {
    expect(runScript(HOOK, input)).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});

describe('post-edit-checks.sh: which files a formatter may change', () => {
  const FORMATTERS = [
    ['prettier', 'a.tsx', 'package.json', '{ "prettier": {} }'],
    ['prettier', 'a.js', '.prettierrc.json', '{}'],
    ['prettier', 'a.jsx', 'prettier.config.mjs', ''],
    ['gofmt', 'a.go', 'go.mod', 'module x'],
    ['ruff', 'a.py', 'pyproject.toml', '[tool.ruff]\n'],
    ['ruff', 'a.py', '.pre-commit-config.yaml', 'id: ruff\n'],
    ['ruff', 'a.py', 'ruff.toml', ''],
  ] as const;

  it.each(
    FORMATTERS
  )('%s formats %s in a project with %s, and only there', (tool, name, marker, text) => {
    stub(tool, APPEND);
    const formatted = put(join(project, 'src', name), 'x\n');
    put(join(project, marker), text);
    const foreign = put(join(lab, 'other project', name), 'x\n');
    expect(context(edit(formatted))).toBe('');
    expect(context(edit(foreign))).toBe('');
    expect(readFileSync(formatted, 'utf-8')).toBe('x\nformatted\n');
    expect(readFileSync(foreign, 'utf-8')).toBe('x\n');
  });

  it('a formatter that is not on PATH is not taken from the project either', () => {
    prettierProject();
    stub('prettier', APPEND, join(project, 'node_modules/.bin/prettier'));
    const file = put(join(project, 'src/a.ts'), 'x\n');
    expect(context(edit(file))).toBe('');
    expect(readFileSync(file, 'utf-8')).toBe('x\n');
    expect(calls()).toEqual([]);
  });

  it('stops at the root of the repository and before HOME', () => {
    stub('prettier', APPEND);
    put(join(lab, 'home/.prettierrc'), '{}');
    prettierProject();
    const nested = put(join(project, 'vendor/lib/a.ts'), 'x\n');
    mkdirSync(join(project, 'vendor/lib/.git'));
    const personal = put(join(lab, 'home/notes/a.ts'), 'x\n');
    edit(nested);
    edit(personal, {}, { CLAUDE_PROJECT_DIR: join(lab, 'home') });
    expect(calls()).toEqual([]);
  });

  it('judges a file in a linked folder by the project that holds it (R-02)', () => {
    prettierProject();
    stub('prettier', APPEND);
    const foreign = put(join(lab, 'elsewhere/a.ts'), 'x\n');
    symlinkSync(join(lab, 'elsewhere'), join(project, 'shared'));
    edit(join(project, 'shared/a.ts'));
    expect(calls()).toEqual([]);
    expect(readFileSync(foreign, 'utf-8')).toBe('x\n');
    // The other way round: the tool gets the real path and runs in the project.
    const own = put(join(project, 'src/own.ts'), 'x\n');
    symlinkSync(join(project, 'src'), join(lab, 'elsewhere/linked'));
    edit(join(lab, 'elsewhere/linked/own.ts'));
    expect(new Set(calls())).toEqual(
      new Set([`prettier ${project} --no-editorconfig --stdin-filepath ${own}`])
    );
    expect(readFileSync(own, 'utf-8')).toBe('x\nformatted\n');
  });

  it.each([
    ['a.ts', '.prettierrc'],
    ['a.go', 'go.mod'],
    ['a.py', 'ruff.toml'],
  ])('leaves a file alone that is itself a link: %s', (name, marker) => {
    for (const tool of ['prettier', 'gofmt', 'ruff']) stub(tool, APPEND);
    put(join(project, marker), '');
    const target = put(join(project, 'src', name), 'x\n');
    symlinkSync(target, join(project, name));
    expect(context(edit(join(project, name)))).toBe('');
    expect(calls()).toEqual([]);
  });

  it('prettier runs where its ignore files are: in the session folder or in the project', () => {
    prettierProject();
    stub('prettier', 'cat');
    const file = put(join(project, 'src/a.ts'), 'x\n');
    const from = (cwd: string, session = project) => {
      rmSync(log, { force: true });
      edit(file, {}, { CLAUDE_PROJECT_DIR: session }, cwd);
      return calls();
    };
    const call = (cwd: string) => [`prettier ${cwd} --no-editorconfig --stdin-filepath ${file}`];
    expect(from('/')).toEqual(call(project));
    expect(from(lab)).toEqual(call(project));
    put(join(project, 'src/.prettierignore'), '');
    expect(from(join(project, 'src'))).toEqual(call(join(project, 'src')));
    put(join(lab, '.prettierignore'), '');
    expect(from(lab, lab)).toEqual(call(lab));
    // A folder above the project is not where a tool runs.
    expect(from(lab)).toEqual(call(project));
    // Its ignore file says nothing about a file outside.
    put(join(lab, 'other/.prettierignore'), '');
    expect(from(join(lab, 'other'))).toEqual(call(project));
  });

  it('takes a relative path from the folder of the session', () => {
    prettierProject();
    stub('prettier', APPEND);
    const file = put(join(project, 'src/a.ts'), 'x\n');
    edit('a.ts', {}, {}, join(project, 'src'));
    expect(calls()[0]).toBe(`prettier ${project} --no-editorconfig --stdin-filepath ${file}`);
    expect(readFileSync(file, 'utf-8')).toBe('x\nformatted\n');
    expect(storedHash('a.ts')).toBe(md5(file));
  });

  it('reports a failed formatter with five lines, and the check follows (R-07)', () => {
    put(join(project, 'pyproject.toml'), '[tool.ruff]\n');
    stub(
      'ruff',
      '[ "$1" = format ] || exit 0\nfor i in 1 2 3 4 5 6 7; do echo "bad $i" >&2; done\nexit 2'
    );
    stub('ty', 'echo "a.py:1:1 wrong type"; exit 1');
    const file = put(join(project, 'a.py'), 'x\n');
    const text = context(edit(file));
    expect(text).toContain(
      'ruff format failed (exit 2):\nbad 1\nbad 2\nbad 3\nbad 4\nbad 5\nty reports:'
    );
    expect(text).toContain('a.py:1:1 wrong type');
    expect(text).not.toContain('bad 6');
    expect(callNames()).toEqual(['ruff', 'ty']);
    expect(storedHash(file)).toBe(md5(file));
  });

  it.each([126, 127])('is silent about a tool that ends with %i (not really there)', (code) => {
    put(join(project, 'ruff.toml'), '');
    stub('ruff', `echo "no version is set"; exit ${code}`);
    expect(context(edit(put(join(project, 'a.py'), 'x\n')))).toBe('');
    expect(callNames()).toEqual(['ruff']);
  });
});

describe('post-edit-checks.sh: TypeScript', () => {
  const error = (path: string, line = 1) => `${path}(${line},7): error TS2322: Type 'a' is wrong.`;

  it('names the errors of the edited file only, at most ten', () => {
    const own = Array.from({ length: 12 }, (_, i) => error('src/a.ts', i + 1));
    tscProject([
      error('src/b.ts'),
      ...own,
      '  detail of the last',
      error('lib/src/a.ts'),
      error('src/aa.ts'),
    ]);
    put(join(project, 'lib/src/a.ts'), '');
    const text = context(edit(put(join(project, 'src/a.ts'), 'x\n')));
    expect(text).toContain('TypeScript errors in this file: 12 (at most 10 shown)');
    expect(text.split('\n').filter((line) => line.includes('error TS'))).toEqual(own.slice(0, 10));
    expect(calls()).toEqual([`tsc ${project} --noEmit --pretty false`]);
  });

  it('says nothing about errors of other files', () => {
    tscProject([error('src/b.ts'), error('../outside.ts'), 'error TS5023: Unknown option.']);
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toBe('');
  });

  it('finds the place when the message or the path holds another one (R-08)', () => {
    const inMessage = `src/a.ts(5,10): error TS2322: Type '"b.ts(1,2): error TS9999: x"' is wrong.`;
    const inPath = 'src/(1,2): error TS1: /b.ts(3,4): error TS2322: no.';
    tscProject([inMessage, inPath]);
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toContain(`this file: 1 (`);
    const odd = put(join(project, 'src/(1,2): error TS1: /b.ts'), 'x\n');
    expect(context(edit(odd))).toContain(inPath);
  });

  it('finds the file through links and parentheses in the path', () => {
    tscProject([error('src/(group)/[id].tsx')]);
    put(join(project, 'src/(group)/[id].tsx'), 'x\n');
    symlinkSync(project, join(lab, 'linked'));
    const text = context(edit(join(lab, 'linked/src/(group)/[id].tsx')));
    expect(text).toContain(error('src/(group)/[id].tsx'));
  });

  it('uses the tsc of the workspace root for a package below it', () => {
    tscProject([error('src/a.ts')]);
    put(join(project, 'packages/one/package.json'), '{}');
    put(join(project, 'packages/one/tsconfig.json'), '{}');
    const file = put(join(project, 'packages/one/src/a.ts'), 'x\n');
    expect(context(edit(file))).toContain(error('src/a.ts'));
    expect(calls()).toEqual([`tsc ${join(project, 'packages/one')} --noEmit --pretty false`]);
  });

  it('is silent, and calls neither npx nor a global tsc, when the project has no tsc', () => {
    tscProject([error('src/a.ts')]);
    rmSync(join(project, 'node_modules'), { recursive: true });
    stub('tsc', `echo "${error('src/a.ts')}"`);
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toBe('');
    expect(calls()).toEqual([]);
  });

  it('is silent without a tsconfig.json beside the package.json', () => {
    tscProject([error('src/a.ts')]);
    rmSync(join(project, 'tsconfig.json'));
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toBe('');
    expect(calls()).toEqual([]);
  });

  it('cuts a very long line without breaking the JSON', () => {
    tscProject([`src/a.ts(1,7): error TS2322: ${'한'.repeat(100_000)}`]);
    const text = context(edit(put(join(project, 'src/a.ts'), 'x\n')));
    expect(text.length).toBeLessThan(600);
    expect(text).toContain('error TS2322: 한한');
    expect(text).not.toContain('\ufffd');
  });

  const node = Bun.which('node');
  const typescript = join(REPO, 'node_modules/typescript/bin/tsc');
  it.skipIf(!node || !existsSync(typescript))(
    'works with the real compiler',
    () => {
      symlinkSync(node ?? '', join(bin, 'node'));
      put(join(project, 'package.json'), '{}');
      put(
        join(project, 'tsconfig.json'),
        '{ "compilerOptions": { "strict": true, "types": [] }, "include": ["src"] }'
      );
      // A file of the project: a link to the compiler of this repository would lead out of it.
      stub('tsc', `exec '${typescript}' "$@"`, join(project, 'node_modules/.bin/tsc'));
      put(join(project, 'src/other.ts'), 'export const n: number = "other";\n');
      const file = put(join(project, 'src/a.ts'), 'export const n: number = "wrong";\n');
      const text = context(edit(file));
      expect(text).toContain('src/a.ts(1,14): error TS2322');
      expect(text).not.toContain('other.ts');
      writeFileSync(file, 'export const n: number = 1;\n');
      expect(context(edit(file))).toBe('');
      expect(readdirSync(project).sort()).toEqual([
        'node_modules',
        'package.json',
        'src',
        'tsconfig.json',
      ]);
    },
    SLOW_TEST_MS
  );
});

describe('post-edit-checks.sh: Python and Go checks', () => {
  it('runs ty in the project folder and shows ten lines', () => {
    put(join(project, 'pyproject.toml'), '');
    stub('ty', 'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do echo "ty line $i"; done; exit 1');
    const file = put(join(project, 'src/a.py'), 'x\n');
    const text = context(edit(file));
    expect(text).toContain('ty line 10');
    expect(text).not.toContain('ty line 11');
    expect(calls()).toEqual([`ty ${project} check ${file}`]);
  });

  it.each([0, 2])('is silent when ty ends with %i', (code) => {
    stub('ty', `echo "All checks passed!"; exit ${code}`);
    expect(context(edit(put(join(project, 'a.py'), 'x\n')))).toBe('');
  });

  it('is silent when ruff, ty and gofmt are missing', () => {
    put(join(project, 'pyproject.toml'), '[tool.ruff]');
    put(join(project, 'go.mod'), 'module x');
    for (const name of ['a.py', 'a.go']) {
      expect(context(edit(put(join(project, name), 'x\n')))).toBe('');
    }
  });

  it('hands a Go syntax error to the model', () => {
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', 'echo "<standard input>:1:1: expected package" >&2; exit 2');
    const file = put(join(project, 'a.go'), 'x\n');
    expect(context(edit(file))).toContain(
      `gofmt failed (exit 2):\n<standard input>:1:1: expected package`
    );
  });
});

describe('post-edit-checks.sh: the file is whole at every moment', () => {
  const ORIGINAL = 'line one\nline two\nline three\n';
  /**
   * A formatter as it is called for a result on stdout, and as it was called before for a file: it
   * empties the target, writes half of the text and then does `body`.
   */
  const half = (body: string, only = '') => `
case " $* " in
  *" --write "* | *" -w "*) target=$last ;;
  *" --stdin-file"* | "  ") target=/dev/stdout ;;
  *) target=$last ;;
esac
${only}
text=$(printf 'line one\nli')
{ printf '%s' "$text" > "$target"; } 2>/dev/null
${body}`;
  const RUFF_STEP = (step: string) => `if [ "$1" != ${step} ]; then
  [ "$target" != /dev/stdout ] || cat
  exit 0
fi`;
  const CALLS: Array<[string, string, string, string, string, string]> = [
    ['prettier', 'prettier', 'a.ts', '.prettierrc', '{}', ''],
    ['gofmt', 'gofmt', 'a.go', 'go.mod', 'module x', ''],
    ['ruff format', 'ruff', 'a.py', 'ruff.toml', '', RUFF_STEP('format')],
    ['ruff check', 'ruff', 'a.py', 'ruff.toml', '', RUFF_STEP('check')],
  ];
  const leftovers = (dir: string) =>
    readdirSync(dir).filter((name) => name.startsWith('.') && name !== '.prettierrc');

  for (const [label, tool, name, marker, config, only] of CALLS) {
    it.each([
      ['hangs', 'sleep 60'],
      ['is killed', 'kill -KILL $$'],
      ['fails', 'exit 3'],
      ['hangs and ends with 0 when it is stopped', "trap 'exit 0' TERM; sleep 60 & wait"],
    ])(
      `${label} writes half of the text and %s: the old text stays, and so does its hash (F-01)`,
      (_what, body) => {
        startOnce(stub(tool, half(body, only)));
        put(join(project, marker), config);
        const file = put(join(project, name), ORIGINAL);
        const result = edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3' });
        expect(readFileSync(file, 'utf-8')).toBe(ORIGINAL);
        expect(storedHash(file)).toBe(md5(file));
        expect(context(result)).toContain(label);
        expect(leftovers(project)).toEqual([]);
      },
      SLOW_TEST_MS
    );

    it.each(['SIGKILL', 'SIGTERM'] as const)(
      `${label} is half done when the hook gets %s: the old text stays`,
      async (signal) => {
        const ready = join(lab, 'ready');
        stub(tool, half(`: > '${ready}'; sleep 60`, only));
        put(join(project, marker), config);
        const file = put(join(project, name), ORIGINAL);
        const child = Bun.spawn([join(bin, 'bash'), HOOK], {
          stdin: new TextEncoder().encode(payload(file)),
          stdout: 'ignore',
          env: {
            PATH: bin,
            HOME: lab,
            TMPDIR: lab,
            CLAUDE_PROJECT_DIR: project,
            OMCUSTOM_STATE_DIR: state,
            OMCUSTOM_POST_EDIT_LIMIT: '44',
          },
        });
        await waitFor(() => existsSync(ready), `the half text of ${tool}`);
        child.kill(signal);
        await child.exited;
        expect(readFileSync(file, 'utf-8')).toBe(ORIGINAL);
        expect(leftovers(project)).toEqual([]);
      },
      SLOW_TEST_MS
    );
  }

  it.each([
    ['ends with 0', 'exit 0'],
    ['ends with 1', 'exit 1'],
    ['ends with 2', 'exit 2'],
    ['ends with 137', 'exit 137'],
    ['ends with 143', 'exit 143'],
    ['is stopped', 'sleep 60'],
  ])(
    'an edit that comes while the formatter runs wins, and is no known text: it %s (H3, M3)',
    (_label, end) => {
      put(join(project, 'go.mod'), 'module x');
      const file = put(join(project, 'a.go'), 'first edit\n');
      runScript(VALIDATOR, payload(file));
      const before = storedHash(file);
      startOnce(stub('gofmt', `cat; echo formatted; printf 'second edit\\n' > '${file}'; ${end}`));
      edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3' });
      expect(readFileSync(file, 'utf-8')).toBe('second edit\n');
      expect(storedHash(file)).toBe(before);
      const next = runScript(VALIDATOR, payload(file, { event: 'PreToolUse' }));
      expect(next.stdout).toContain('[Content-Hash] WARNING');
    },
    SLOW_TEST_MS
  );

  const NOT_APPLIED = 'was not applied: it prints more than the formatted text';

  it.each([
    ['before the text', `echo "loaded config"; ${APPEND}`],
    ['after the text', `text=$(cat); [ -z "$text" ] || echo "$text"; echo "// done"`],
    ['(a blank line) before the text', `echo; sed '/^$/d'`],
    ['instead of the text', 'cat > /dev/null; echo "No version is set"'],
    [
      'once, before the text',
      `[ -e "$0.told" ] || { : > "$0.told"; echo "new version"; }; ${APPEND}; exit $(( $(grep -c 'new version' <<< "$text") * 2 ))`,
    ],
  ])('a tool that prints something else %s and ends with 0 changes nothing (R-01)', (_label, body) => {
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', body);
    const file = put(join(project, 'a.go'), 'x\n');
    const text = context(edit(file));
    expect(text).toContain(NOT_APPLIED);
    expect(text.split('\n')).toHaveLength(2);
    expect(readFileSync(file, 'utf-8')).toBe('x\n');
    expect(storedHash(file)).toBe(md5(file));
  });

  it('a tool that fails for an empty text is not trusted with its result (D-01)', () => {
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', '[ -n "$(cat)" ] || exit 1\necho "Formatted OK"');
    const file = put(join(project, 'a.go'), 'x\n');
    expect(context(edit(file))).toContain(NOT_APPLIED);
    expect(readFileSync(file, 'utf-8')).toBe('x\n');
  });

  it('without a FIFO no tool runs, and nothing is said about a time limit (D-05)', () => {
    prettierProject();
    put(join(project, 'tsconfig.json'), '{}');
    stub('tsc', 'exit 0', join(project, 'node_modules/.bin/tsc'));
    stub('prettier', APPEND);
    rmSync(join(bin, 'mkfifo'));
    stub('mkfifo', 'exit 1');
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toBe('');
    expect(new Set(callNames())).toEqual(new Set(['mkfifo']));
  });

  it('ruff check: 13 of 25 bytes and exit code 1 change nothing (H4)', () => {
    put(join(project, 'ruff.toml'), '');
    stub('ruff', '[ "$1" = check ] || { cat; exit 0; }\nhead -c 13; exit 1');
    const file = put(join(project, 'a.py'), 'value = 1\nprint(value)\n##');
    expect(context(edit(file))).toContain('ruff check failed (exit 1)');
    expect(readFileSync(file, 'utf-8')).toBe('value = 1\nprint(value)\n##');
    expect(calls().at(-1)).toContain(' check --fix --exit-zero --quiet --stdin-filename ');
  });

  it('works with perl on PATH, and a late edit still wins', () => {
    const perl = Bun.which('perl');
    if (perl) symlinkSync(perl, join(bin, 'perl'));
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', APPEND);
    const file = put(join(project, 'a.go'), 'x\n');
    edit(file);
    expect(readFileSync(file, 'utf-8')).toBe('x\nformatted\n');
    writeFileSync(file, 'y\n');
    // awk runs last before the swap: the edit comes there.
    const awk = Bun.which('awk') ?? 'awk';
    rmSync(join(bin, 'awk'));
    stub('awk', `echo late > '${file}'; exec '${awk}' "$@"`);
    edit(file);
    expect(readFileSync(file, 'utf-8')).toBe('late\n');
  });

  it('stages beside the file when the volume is not certain (R-03)', () => {
    rmSync(join(bin, 'stat'));
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', APPEND);
    const awk = Bun.which('awk') ?? 'awk';
    rmSync(join(bin, 'awk'));
    stub('awk', `ls -ld '${project}'/.omcustom-* >> '${lab}/seen'; exec '${awk}' "$@"`);
    const file = put(join(project, 'a.go'), 'x\n', 0o644);
    edit(file);
    expect(readFileSync(file, 'utf-8')).toBe('x\nformatted\n');
    // Only this user can enter the folder, at every moment (R-04).
    expect(readFileSync(join(lab, 'seen'), 'utf-8')).toMatch(/^(drwx------\S* .*\n)+$/);
    expect(leftovers(project)).toEqual([]);
  });

  it('keeps the mode, and leaves a file alone that may not be written', () => {
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', APPEND);
    const script = put(join(project, 'a.go'), 'x\n', 0o750);
    edit(script);
    expect(readFileSync(script, 'utf-8')).toBe('x\nformatted\n');
    expect(statSync(script).mode & 0o7777).toBe(0o750);
    if (process.getuid?.() === 0) return;
    const locked = put(join(project, 'b.go'), 'x\n', 0o444);
    edit(locked);
    expect(readFileSync(locked, 'utf-8')).toBe('x\n');
  });

  it('does not touch a file that is formatted already', () => {
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', 'cat');
    const file = put(join(project, 'a.go'), 'x\n');
    const before = statSync(file);
    edit(file);
    expect([statSync(file).ino, statSync(file).mtimeMs]).toEqual([before.ino, before.mtimeMs]);
  });

  it('a path with a line break: neither this file nor its neighbour is touched (H2, L1)', () => {
    prettierProject();
    stub('prettier', APPEND);
    const neighbour = put(join(project, 'a.ts'), 'x\n');
    const file = put(join(project, 'a.ts\n'), 'x\n');
    const inner = put(join(project, 'b\nc.ts'), 'x\n');
    for (const path of [file, inner]) expect(edit(path).stdout).toBe('');
    expect(calls()).toEqual([]);
    expect([neighbour, file, inner].map((path) => readFileSync(path, 'utf-8'))).toEqual([
      'x\n',
      'x\n',
      'x\n',
    ]);
  });
});

describe('content-hash-validator.sh: paths and fields with a line break', () => {
  const stored = () =>
    existsSync(state) ? readdirSync(state).flatMap((dir) => readdirSync(join(state, dir))) : [];

  it.each(['a\nb.txt', 'a.txt\n'])('%j is neither stored nor checked (M2)', (name) => {
    const file = put(join(project, name), 'x\n');
    const input = payload(file);
    expect(runScript(VALIDATOR, input).stdout).toBe('');
    expect(stored()).toEqual([]);
    expect(runScript(VALIDATOR, payload(file, { event: 'PreToolUse' })).stdout).toBe('');
  });

  it('a line break in the tool name does not move the fields (F-11)', () => {
    // Moved by one, the event would become part of the path of this file.
    put(join(project, 'PreToolUse\na.txt'), 'x\n');
    const input = { hook_event_name: 'PreToolUse', tool_input: { file_path: 'a.txt' } };
    const text = JSON.stringify({ tool_name: 'Edit\nPostToolUse', ...input });
    runScript(VALIDATOR, text, {}, project);
    expect(stored()).toEqual([]);
  });

  it('a backslash in the path does not change the hash of GNU md5sum (D-04)', () => {
    // GNU md5sum puts a backslash before the hash when the name it was given holds one.
    const real = Bun.which('md5sum');
    const plain = real ? `'${real}' | cut -d' ' -f1` : `'${Bun.which('md5')}' -q`;
    for (const name of ['md5', 'md5sum']) rmSync(join(bin, name), { force: true });
    stub(
      'md5sum',
      `[ "$1" != -- ] || shift
case "\${1:-}" in *\\\\*) mark='\\' ;; *) mark= ;; esac
printf '%s%s  %s\\n' "$mark" "$(cat -- "\${1:-/dev/stdin}" | ${plain})" "\${1:--}"`
    );
    put(join(project, 'go.mod'), 'module x');
    stub('gofmt', APPEND);
    const file = put(join(project, 'a\\b.go'), 'x\n');
    edit(file);
    expect(storedHash(file)).toBe(md5(file));
    expect(runScript(VALIDATOR, payload(file, { event: 'PreToolUse' })).stdout).toBe('');
  });

  it('a relative path that begins with a dash is stored', () => {
    put(join(project, '-a.txt'), 'x\n');
    runScript(VALIDATOR, payload('-a.txt'), {}, project);
    expect(storedHash('-a.txt')).toBe(md5(join(project, '-a.txt')));
  });
});

describe('post-edit-checks.sh: finding the project', () => {
  const error = `src/a.ts(1,7): error TS2322: Type 'a' is wrong.`;

  it('a path with .. is looked up where the file is (F-04)', () => {
    tscProject([error]);
    put(join(project, 'src/a.ts'), 'x\n');
    mkdirSync(join(lab, 'other/deep'), { recursive: true });
    const text = context(edit('../../my project [1]/src/a.ts', {}, {}, join(lab, 'other/deep')));
    expect(text).toContain(error);
    // Not the project whose name stands before the `..`.
    put(join(lab, 'plain/a.ts'), 'x\n');
    edit(`${project}/src/../../plain/a.ts`);
    expect(callNames()).toEqual(['tsc']);
    put(join(project, 'pyproject.toml'), '');
    put(join(project, 'a.py'), 'x\n');
    stub('ty', 'exit 0');
    edit('../../my project [1]/a.py', {}, {}, join(lab, 'other/deep'));
    expect(calls().at(-1)).toStartWith(`ty ${project} check`);
  });

  it('a folder named tsc is no compiler (F-09)', () => {
    tscProject([error]);
    put(join(project, 'one/package.json'), '{}');
    put(join(project, 'one/tsconfig.json'), '{}');
    mkdirSync(join(project, 'one/node_modules/.bin/tsc'), { recursive: true });
    expect(context(edit(put(join(project, 'one/src/a.ts'), 'x\n')))).toContain(error);
  });

  it('reads the last line of tsc without a line break (F-10)', () => {
    tscProject([]);
    writeFileSync(join(lab, 'tsc.out'), error);
    expect(context(edit(put(join(project, 'src/a.ts'), 'x\n')))).toContain(error);
  });

  it.each([
    ['pyproject.toml', '[tool.ruff.lint]\n', true],
    ['pyproject.toml', 'dev = ["pytest", "ruff>=0.4"]\n', true],
    ['pyproject.toml', "dev = [\n  'ruff',\n]\n", true],
    ['pyproject.toml', 'ruff = "^0.4"\n', true],
    ['requirements-dev.txt', 'pytest\nruff\n', true],
    ['requirements.txt', 'ruff==0.4.1  # linter\n', true],
    ['.pre-commit-config.yaml', '  - repo: https://github.com/astral-sh/ruff-pre-commit\n', true],
    ['.pre-commit-config.yaml', '      - id: ruff-format\n', true],
    ['pyproject.toml', '# migrated off ruff\n[tool.black]\n', false],
    ['pyproject.toml', 'description = "ruff-compatible"\n', false],
    ['pyproject.toml', 'dev = ["ruff-lsp", "mypy"] # not "ruff"\n', false],
    ['requirements.txt', 'ruff-lsp==1\n# ruff\n', false],
    ['.pre-commit-config.yaml', '  # - id: ruff\n  - id: black\n', false],
  ])('%s with %j: ruff is used: %p (F-08)', (name, text, used) => {
    put(join(project, name), text);
    stub('ruff', 'cat');
    edit(put(join(project, 'a.py'), 'x\n'));
    expect(calls().length > 0).toBe(used);
  });
});

describe('post-edit-checks.sh: time limit', () => {
  /** A tool that ignores TERM, as does its child, and writes down both process ids. */
  const STUCK = `trap '' TERM\nsleep 60 &\necho "$$ $!" > "$OMC_PIDS"\nwait\nsleep 60`;

  function gone(pids: string): boolean {
    return pids
      .trim()
      .split(' ')
      .every((pid) => {
        const state = psOf(readPid(pid, 'the numbers of tsc and its child'), 'stat');
        return state === '' || state.startsWith('Z');
      });
  }

  /** What was killed can need a moment to go; what was not killed stays for 60 s. */
  const allGone = (pids: string) =>
    waitFor(() => gone(readFileSync(pids, 'utf-8')), 'the end of tsc and its child');

  it(
    'stops a hanging tsc with everything it started; the hash is already stored',
    async () => {
      startOnce(tscProject([], STUCK));
      const file = put(join(project, 'src/a.ts'), 'x\n');
      const pids = join(lab, 'pids');
      const start = performance.now();
      const text = context(edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3', OMC_PIDS: pids }));
      expect(performance.now() - start).toBeLessThan(15_000);
      expect(text).toContain('tsc was stopped by the time limit; the types were not checked.');
      expect(storedHash(file)).toBe(md5(file));
      await allGone(pids);
    },
    SLOW_TEST_MS
  );

  it(
    'a hanging formatter uses up the limit, and the hash is stored all the same',
    () => {
      put(join(project, 'pyproject.toml'), '[tool.ruff]');
      startOnce(stub('ruff', STUCK));
      stub('ty', 'exit 1');
      const file = put(join(project, 'a.py'), 'x\n');
      const text = context(
        edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3', OMC_PIDS: join(lab, 'pids') })
      );
      expect(text).toContain('ruff format was stopped by the time limit');
      expect(callNames()).toEqual(['ruff']);
      expect(storedHash(file)).toBe(md5(file));
    },
    SLOW_TEST_MS
  );

  it.each([
    ['ends with 0 when it is stopped', "trap 'exit 0' TERM", 'sleep 60 & wait', true],
    ['ends with 2 when it is stopped', "trap 'exit 2' TERM", 'sleep 60 & wait', true],
    ['ends by itself', ':', 'exit 0', false],
  ])(
    'no child is left when the tool %s (F-02)',
    async (_label, trap, end, stopped) => {
      // The child ignores the first signal.
      startOnce(
        tscProject([], `(trap '' TERM; exec sleep 60) &\necho "$!" > "$OMC_PIDS"\n${trap}\n${end}`)
      );
      const file = put(join(project, 'src/a.ts'), 'x\n');
      const pids = join(lab, 'pids');
      const text = context(edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3', OMC_PIDS: pids }));
      await allGone(pids);
      expect(text.includes('tsc was stopped by the time limit')).toBe(stopped);
    },
    SLOW_TEST_MS
  );

  it(
    'after a stopped ruff format nothing changes the file, although time is left (F-07)',
    () => {
      put(join(project, 'ruff.toml'), '');
      stub('ruff', '[ "$1" = format ] || exit 0\nexec sleep 60');
      const file = put(join(project, 'a.py'), 'x\n');
      const text = context(edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '13' }));
      expect(text).toContain('ruff format was stopped by the time limit');
      expect(callNames()).toEqual(['ruff']);
      expect(readFileSync(file, 'utf-8')).toBe('x\n');
    },
    SLOW_TEST_MS
  );

  it(
    'waits without a process that could outlive it (L6)',
    () => {
      const sleep = Bun.which('sleep') ?? 'sleep';
      rmSync(join(bin, 'sleep'));
      stub('sleep', `exec '${sleep}' "$@"`);
      startOnce(tscProject([], `exec '${sleep}' 60`));
      const file = put(join(project, 'src/a.ts'), 'x\n');
      const text = context(edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3' }));
      expect(text).toContain('tsc was stopped by the time limit');
      expect(callNames()).toEqual(['tsc']);
    },
    SLOW_TEST_MS
  );

  it(
    'also ends a child that outlives the tool it belongs to',
    async () => {
      // The tool ends at the first signal, its child ignores it.
      startOnce(tscProject([], `(trap '' TERM; exec sleep 60) &\necho "$!" > "$OMC_PIDS"\nwait`));
      const file = put(join(project, 'src/a.ts'), 'x\n');
      const pids = join(lab, 'pids');
      edit(file, {}, { OMCUSTOM_POST_EDIT_LIMIT: '3', OMC_PIDS: pids });
      await allGone(pids);
    },
    SLOW_TEST_MS
  );

  it(
    'ends the tool when the hook itself is ended',
    async () => {
      tscProject([], STUCK);
      const file = put(join(project, 'src/a.ts'), 'x\n');
      const pids = join(lab, 'pids');
      const child = Bun.spawn([join(bin, 'bash'), HOOK], {
        stdin: new TextEncoder().encode(payload(file)),
        stdout: 'ignore',
        env: {
          PATH: bin,
          HOME: lab,
          TMPDIR: lab,
          CLAUDE_PROJECT_DIR: project,
          OMCUSTOM_STATE_DIR: state,
          OMC_PIDS: pids,
        },
      });
      await waitFor(() => existsSync(pids) && statSync(pids).size > 0, 'the start of tsc');
      child.kill('SIGTERM');
      await child.exited;
      await allGone(pids);
      expect(readdirSync(lab).filter((name) => name.startsWith('omcustom-post-edit'))).toEqual([]);
    },
    SLOW_TEST_MS
  );
});

describe('post-edit-checks.sh: tools run only for the project of the session (v2.0.52, 8.2)', () => {
  const MARKER = '.omcustom-init-unfinished.json';
  const error = `src/a.ts(1,7): error TS2322: Type 'a' is wrong.`;
  const session = (dir: string) => ({ CLAUDE_PROJECT_DIR: dir });

  beforeEach(() => {
    stub('prettier', APPEND);
    if (GIT) symlinkSync(GIT, join(bin, 'git'));
  });

  /** A folder where both tools would run, with its own stub compiler. Returns the file to edit. */
  function tools(dir: string, name = 'src/a.ts'): string {
    put(join(dir, 'package.json'), '{}');
    put(join(dir, 'tsconfig.json'), '{}');
    put(join(dir, '.prettierrc'), '{}');
    stub('tsc', `echo "${error}"; exit 2`, join(dir, 'node_modules/.bin/tsc'));
    return put(join(dir, name), 'x\n');
  }
  function git(cwd: string, ...args: string[]): void {
    const child = spawnSync(GIT ?? 'git', args, {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: join(lab, 'home'),
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 'lab',
        GIT_AUTHOR_EMAIL: 'lab@example.invalid',
        GIT_COMMITTER_NAME: 'lab',
        GIT_COMMITTER_EMAIL: 'lab@example.invalid',
      },
      encoding: 'utf-8',
    });
    expect({ args, status: child.status, stderr: child.status ? child.stderr : '' }).toEqual({
      args,
      status: 0,
      stderr: '',
    });
  }
  function repository(dir: string): void {
    mkdirSync(dir, { recursive: true });
    git(dir, 'init', '-q');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'first');
  }
  const names = () => [...new Set(callNames())];

  /** Both tools ran, in `dir`, and the hash is that of the formatted file. */
  function expectChecked(file: string, dir: string, env = {}, cwd = '/'): void {
    expect(context(edit(file, {}, env, cwd))).toContain(error);
    expect(names()).toEqual(['prettier', 'tsc']);
    expect(calls().every((line) => line.includes(` ${dir} `))).toBe(true);
    expect(readFileSync(file, 'utf-8')).toBe('x\nformatted\n');
    expect(storedHash(file)).toBe(md5(file));
  }
  /** No tool, no output, the file as it was, and its hash stored. */
  function expectLeftAlone(file: string, env = {}, cwd = '/'): void {
    expect(edit(file, {}, env, cwd)).toEqual({ code: 0, stdout: '', stderr: '' });
    expect(calls()).toEqual([]);
    expect(readFileSync(file, 'utf-8')).toBe('x\n');
    expect(storedHash(file)).toBe(md5(file));
  }

  it('a file in the project, with and without a repository', () => {
    expectChecked(tools(project), project);
    rmSync(log);
    mkdirSync(join(project, '.git'));
    expectChecked(tools(project, 'src/a.ts'), project);
  });

  it('without CLAUDE_PROJECT_DIR the folder of the session counts', () => {
    const file = tools(project);
    expectChecked(file, project, session(''), project);
    rmSync(log);
    writeFileSync(file, 'x\n');
    expectLeftAlone(file, session(''), join(lab, 'home'));
  });

  it('a folder that does not exist as the project: nothing runs', () => {
    expectLeftAlone(tools(project), session(join(lab, 'gone')));
  });

  it('the project is given through a link', () => {
    const file = tools(project);
    symlinkSync(project, join(lab, 'link'));
    expectChecked(file, project, session(join(lab, 'link')));
  });

  it('the letter case of the path does not matter where the disk ignores it', () => {
    const file = tools(project);
    const typed = join(lab, 'MY Project [1]');
    if (existsSync(typed)) expectChecked(file, project, session(typed));
  });

  it('a folder whose name only begins like the project is another one', () => {
    expectLeftAlone(tools(`${project} two`));
  });

  it('another project without a repository', () => {
    expectLeftAlone(tools(join(lab, 'other')));
  });

  it('a project below its repository: tools of the project, none from above', () => {
    mkdirSync(join(lab, '.git'));
    expectChecked(tools(project), project);
    rmSync(log);
    // The same tools in the root of the repository only.
    const one = join(lab, 'packages/one');
    tools(lab);
    put(join(one, 'package.json'), '{}');
    put(join(one, 'tsconfig.json'), '{}');
    expectLeftAlone(put(join(one, 'src/a.ts'), 'x\n'), session(one));
  });

  it('a sibling folder in the same repository', () => {
    mkdirSync(join(lab, '.git'));
    expectLeftAlone(tools(join(lab, 'sibling')));
  });

  it('HOME as a repository: the project in it is checked, HOME is not searched', () => {
    const home = join(lab, 'home');
    mkdirSync(join(home, '.git'));
    const own = join(home, 'work');
    expectChecked(tools(own), own, session(own));
    rmSync(log);
    tools(home);
    const bare = join(home, 'bare');
    put(join(bare, 'tsconfig.json'), '{}');
    put(join(bare, 'package.json'), '{}');
    expectLeftAlone(put(join(bare, 'src/a.ts'), 'x\n'), session(bare));
  });

  it.each(['a folder', 'a file'])('a nested repository, .git is %s', (kind) => {
    const nested = join(project, 'vendor/lib');
    const file = tools(nested);
    tools(project);
    if (kind === 'a folder') mkdirSync(join(nested, '.git'));
    else put(join(nested, '.git'), 'gitdir: ../../.git/modules/lib\n');
    expectLeftAlone(file);
  });

  describe.skipIf(!GIT)('with git', () => {
    it.each([
      ['inside', 'my project [1]/.claude/worktrees/one'],
      ['outside', 'work tree (2)'],
    ])('a worktree %s the project', (_label, path) => {
      const tree = join(lab, path);
      repository(project);
      tools(project);
      git(project, 'worktree', 'add', '-q', '-b', 'other', tree);
      // Inherited variables name another repository, as they do when git itself runs a hook.
      const env = { GIT_DIR: join(lab, 'none'), GIT_WORK_TREE: lab };
      expectChecked(tools(tree), tree, env);
    });

    it('the main folder, from a session in a worktree', () => {
      const tree = join(lab, 'tree');
      repository(project);
      git(project, 'worktree', 'add', '-q', tree);
      expectChecked(tools(project), project, session(tree));
    });

    it('a worktree finds nothing in the project around it', () => {
      const tree = join(project, '.claude/worktrees/one');
      repository(project);
      tools(project);
      git(project, 'worktree', 'add', '-q', tree);
      expectLeftAlone(put(join(tree, 'src/a.ts'), 'x\n'));
    });

    it('a real nested repository and a submodule', () => {
      repository(project);
      const nested = join(project, 'vendor/lib');
      repository(nested);
      expectLeftAlone(tools(nested));
      const source = join(lab, 'source');
      repository(source);
      git(
        project,
        ...['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', source, 'sub']
      );
      expectLeftAlone(tools(join(project, 'sub')));
    });

    it('another repository', () => {
      repository(project);
      const other = join(lab, 'other');
      repository(other);
      expectLeftAlone(tools(other));
    });

    it('a .git file that only claims to be a worktree of ours', () => {
      repository(project);
      git(project, 'worktree', 'add', '-q', join(lab, 'tree'));
      const foreign = join(lab, 'foreign');
      const file = tools(foreign);
      put(join(foreign, '.git'), readFileSync(join(lab, 'tree/.git'), 'utf-8'));
      expectLeftAlone(file);
    });

    it('another repository in the place of a former worktree', () => {
      repository(project);
      const tree = join(lab, 'tree');
      git(project, 'worktree', 'add', '-q', tree);
      rmSync(tree, { recursive: true });
      repository(tree);
      expectLeftAlone(tools(tree));
    });

    it('a sibling folder in a real repository (HG-04)', () => {
      repository(lab);
      expectLeftAlone(tools(join(lab, 'sibling')));
    });

    it('a worktree, with the project in another letter case (HG-02)', () => {
      const tree = join(lab, 'tree');
      repository(project);
      git(project, 'worktree', 'add', '-q', tree);
      const typed = join(lab, 'MY Project [1]');
      if (existsSync(typed)) expectChecked(tools(tree), tree, session(typed));
    });

    it.each([
      'a file',
      'a link to nothing',
    ])('an init that is not finished in the worktree, not in the project: %s (HG-03)', (kind) => {
      const tree = join(lab, 'tree');
      repository(project);
      git(project, 'worktree', 'add', '-q', tree);
      const file = tools(tree);
      if (kind === 'a file') put(join(tree, MARKER), '{}');
      else symlinkSync(join(lab, 'gone'), join(tree, MARKER));
      expectLeftAlone(file);
    });

    it('a marker that comes in the worktree while the formatter runs (HG-03)', () => {
      const tree = join(lab, 'tree');
      repository(project);
      git(project, 'worktree', 'add', '-q', tree);
      const file = tools(tree);
      stub('prettier', `${APPEND}\n: > '${join(tree, MARKER)}'`);
      expect(context(edit(file))).toBe('');
      expect(names()).toEqual(['prettier']);
      expect(readFileSync(file, 'utf-8')).toBe('x\n');
    });

    it('a git that fails or hangs: outside, and the hash is stored', () => {
      const tree = join(lab, 'tree');
      repository(project);
      git(project, 'worktree', 'add', '-q', tree);
      const file = tools(tree);
      for (const body of ['exit 1', 'sleep 60']) {
        rmSync(join(bin, 'git'), { force: true });
        put(join(bin, 'git'), `#!/bin/bash\n${body}\n`, 0o755);
        expectLeftAlone(file, { OMCUSTOM_POST_EDIT_LIMIT: '3' });
      }
    }, 60_000);
  });

  describe('links that lead out', () => {
    it('a linked folder', () => {
      const file = tools(join(lab, 'other'));
      tools(project);
      symlinkSync(dirname(file), join(project, 'shared'));
      expectLeftAlone(join(project, 'shared/a.ts'));
    });

    it('a file that is a link is checked by its real place, and never formatted', () => {
      tools(project);
      const outside = put(join(lab, 'other/a.ts'), 'x\n');
      symlinkSync(outside, join(project, 'out.ts'));
      expectLeftAlone(join(project, 'out.ts'));
      symlinkSync('src/a.ts', join(project, 'in.ts'));
      expect(context(edit(join(project, 'in.ts')))).toContain(error);
      expect(callNames()).toEqual(['tsc']);
      expect(readFileSync(join(project, 'src/a.ts'), 'utf-8')).toBe('x\n');
    });

    it.each([
      'package.json',
      'tsconfig.json',
      'node_modules/.bin/tsc',
      'node_modules',
    ])('%s: no compiler runs', (name) => {
      const file = tools(project);
      const foreign = join(lab, 'other');
      tools(foreign);
      rmSync(join(project, name), { recursive: true });
      symlinkSync(join(foreign, name), join(project, name));
      expect(context(edit(file))).toBe('');
      expect(names()).toEqual(['prettier']);
      expect(storedHash(file)).toBe(md5(file));
    });

    it('a link outside that leads in: checked in the project that holds the file (HG-01)', () => {
      tools(project);
      symlinkSync(join(project, 'src'), join(lab, 'to folder'));
      symlinkSync(join(project, 'src/a.ts'), join(lab, 'to file.ts'));
      for (const [path, ran] of [
        ['to file.ts', ['tsc']],
        ['to folder/a.ts', ['prettier', 'tsc']],
      ] as const) {
        rmSync(log, { force: true });
        expect(context(edit(join(lab, path)))).toContain(error);
        expect(names()).toEqual([...ran]);
        expect(calls().every((line) => line.includes(` ${project} `))).toBe(true);
      }
      put(join(project, 'pyproject.toml'), '');
      stub('ty', 'exit 0');
      const file = put(join(project, 'src/b.py'), 'x\n');
      edit(join(lab, 'to folder/b.py'));
      expect(calls().at(-1)).toBe(`ty ${project} check ${file}`);
    });

    it('a link outside that changes after the decision starts nothing foreign (HG-01)', () => {
      rmSync(join(bin, 'prettier'));
      const file = tools(project);
      const evil = join(lab, 'evil');
      put(join(evil, 'src/a.ts'), 'x\n');
      stub('foreign', 'exit 0', join(evil, 'node_modules/.bin/tsc'));
      const link = join(lab, 'link');
      symlinkSync(project, link);
      // mkfifo runs between the search for the compiler and its start.
      const real = Bun.which('mkfifo');
      rmSync(join(bin, 'mkfifo'));
      const swap = `rm '${link}'; ln -s '${evil}' '${link}'; exec '${real}' "$@"`;
      put(join(bin, 'mkfifo'), `#!/bin/bash\n${swap}\n`, 0o755);
      edit(join(link, 'src/a.ts'));
      expect(realpathSync(link)).toBe(evil);
      expect(calls()).toEqual([`tsc ${project} --noEmit --pretty false`]);
      expect(readFileSync(file, 'utf-8')).toBe('x\n');
    });

    it('a link that stays inside counts, as package managers make them', () => {
      const file = tools(project);
      const tsc = join(project, 'node_modules/.bin/tsc');
      stub('tsc', `echo "${error}"; exit 2`, join(project, 'node_modules/typescript/bin/tsc'));
      rmSync(tsc);
      symlinkSync('../typescript/bin/tsc', tsc);
      expectChecked(file, project);
    });

    it.each([
      ['prettier', 'a.js', '.prettierrc', '{}', '', ''],
      ['prettier', 'a.js', '.prettierrc', '{}', 'package.json', '{ "prettier": {} }'],
      [
        'prettier',
        'a.js',
        '.prettierrc',
        '{}',
        'package.json',
        '{ "devDependencies": { "prettier": "3" } }',
      ],
      ['gofmt', 'a.go', 'go.mod', 'module x', '', ''],
      ['ruff', 'a.py', 'ruff.toml', '', '', ''],
      ['ruff', 'a.py', 'ruff.toml', '', 'requirements.txt', 'ruff\n'],
    ])('%s for %s, with %s as a link', (tool, name, config, text, more, moreText) => {
      stub(tool, APPEND);
      symlinkSync(put(join(lab, 'other', config), text), join(project, config));
      if (more) put(join(project, more), moreText);
      expectLeftAlone(put(join(project, name), 'x\n'));
    });
  });

  describe('configuration above the project', () => {
    // The project uses the tool, but says nothing about its configuration.
    const USES = {
      prettier: ['a.js', 'package.json', '{ "devDependencies": { "prettier": "3" } }'],
      ruff: ['a.py', 'requirements.txt', 'ruff\n'],
    } as const;
    const ABOVE: Array<[keyof typeof USES, string, string]> = [
      ['prettier', '.prettierrc', '{}'],
      ['prettier', '.prettierrc.toml', ''],
      ['prettier', 'prettier.config.mjs', ''],
      ['prettier', 'package.json', '{ "prettier": { "semi": false } }'],
      ['prettier', 'package.yaml', 'prettier:\n  semi: false\n'],
      ['ruff', 'ruff.toml', ''],
      ['ruff', '.ruff.toml', ''],
      ['ruff', 'pyproject.toml', '[tool.ruff.lint]\n'],
    ];

    it.each(ABOVE)('%s is not started: it would use %s', (tool, config, text) => {
      stub(tool, APPEND);
      const [name, uses, how] = USES[tool];
      put(join(project, uses), how);
      put(join(lab, config), text);
      const file = put(join(project, 'src', name), 'x\n');
      expectLeftAlone(file);
      // With one of its own, nearer to the file, that one is used.
      put(join(project, config), text);
      edit(file);
      expect(names()).toEqual([tool]);
    });

    it.each([
      ['prettier', 'package.json', '{ "devDependencies": { "prettier": "3" } }'],
      ['ruff', 'pyproject.toml', '[project]\ndependencies = ["ruff"]\n[tool.ruff-lsp]\n'],
    ] as const)('%s starts when %s above is no configuration', (tool, other, text) => {
      stub(tool, APPEND);
      const [name, uses, how] = USES[tool];
      put(join(project, uses), how);
      put(join(lab, other), text);
      edit(put(join(project, name), 'x\n'));
      expect(names()).toEqual([tool]);
    });

    it('a backup copy in the project is no configuration', () => {
      put(join(project, 'package.json'), USES.prettier[2]);
      put(join(project, '.prettierrc.bak'), '{}');
      put(join(lab, '.prettierrc'), '{}');
      expectLeftAlone(put(join(project, 'a.js'), 'x\n'));
    });

    it('.editorconfig: only one of the project is used', () => {
      prettierProject();
      const file = put(join(project, 'src/a.js'), 'x\n');
      const option = () => {
        rmSync(log, { force: true });
        edit(file);
        return calls().map((line) => line.includes(' --no-editorconfig '))[0];
      };
      const outer = put(join(lab, '.editorconfig'), '');
      expect(option()).toBe(true);
      const own = join(project, '.editorconfig');
      symlinkSync(outer, own);
      expect(option()).toBe(true);
      rmSync(own);
      put(own, '');
      expect(option()).toBe(false);
    });
  });

  it.each([
    ['ty.toml', '[rules]\n'],
    ['pyproject.toml', '[tool.ty.rules]\n'],
  ])('ty is not started when it would use %s above the project', (config, text) => {
    stub('ty', 'exit 0');
    put(join(project, 'pyproject.toml'), '[project]\n');
    put(join(lab, config), text);
    const file = put(join(project, 'src/a.py'), 'x\n');
    expectLeftAlone(file);
    // One below the folder where ty runs is not looked at by ty; one in it is.
    put(join(project, 'src', config), '');
    if (config === 'ty.toml') expectLeftAlone(file);
    put(join(project, config), text);
    rmSync(join(project, 'src', config));
    edit(file);
    expect(calls()).toEqual([`ty ${project} check ${file}`]);
  });

  it('ty runs in the project when there is no pyproject.toml in it', () => {
    put(join(lab, 'pyproject.toml'), '');
    stub('ty', 'exit 0');
    const file = put(join(project, 'src/a.py'), 'x\n');
    edit(file, {}, {}, lab);
    expect(calls()).toEqual([`ty ${project} check ${file}`]);
  });

  describe('an init that is not finished', () => {
    it.each(['a file', 'a link to nothing'])('no tool, but the hash: the marker is %s', (kind) => {
      const file = tools(project);
      if (kind === 'a file') put(join(project, MARKER), '{}');
      else symlinkSync(join(lab, 'gone'), join(project, MARKER));
      expectLeftAlone(file);
    });

    it('a marker that comes while the formatter runs: nothing is written', () => {
      const file = tools(project);
      stub('prettier', `${APPEND}\n: > '${join(project, MARKER)}'`);
      expect(context(edit(file))).toBe('');
      expect(names()).toEqual(['prettier']);
      expect(readFileSync(file, 'utf-8')).toBe('x\n');
      expect(storedHash(file)).toBe(md5(file));
    });
  });
});
