/**
 * Shell blocks of the retrospective and improvement skills (#2148, package A5), run as they are
 * written, for the `.claude` copy and its `templates/` mirror. Every block runs with a temporary
 * HOME; `gh`, `date` and `omcustom` are stand-ins where the case needs them.
 */
import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runMigrations } from '../../../packages/eval-core/src/db/migrate.js';

const REPO = resolve(import.meta.dir, '../../..');
const ROOTS = ['.claude', 'templates/.claude'] as const;

let box: string;

beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), 'retro-skills-'));
  for (const dir of ['home', 'bin', 'app']) mkdirSync(join(box, dir));
});

afterEach(() => {
  rmSync(box, { recursive: true, force: true });
});

const read = (root: string, name: string, file = 'SKILL.md'): string =>
  readFileSync(join(REPO, root, 'skills', name, file), 'utf8');

/** The one bash block of a skill that contains `marker`, without the indentation of a list. */
function block(root: string, name: string, marker: string, file = 'SKILL.md'): string {
  const found = [...read(root, name, file).matchAll(/^([ \t]*)```bash\n([\s\S]*?)^[ \t]*```/gm)]
    .filter((m) => m[2].includes(marker))
    .map((m) => m[2].replace(new RegExp(`^${m[1]}`, 'gm'), ''));
  expect(found).toHaveLength(1);
  return found[0];
}

/** Replaces the placeholder of `name='<...>'`. */
function fill(code: string, values: Record<string, string>): string {
  return Object.entries(values).reduce((text, [name, value]) => {
    const line = new RegExp(`^${name}='<[^']*>'$`, 'm');
    expect(text).toMatch(line);
    return text.replace(line, () => `${name}='${value}'`);
  }, code);
}

function shim(name: string, body: string): void {
  writeFileSync(join(box, 'bin', name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function run(code: string, path = `${join(box, 'bin')}:${process.env.PATH}`, shell = '/bin/bash') {
  const r = spawnSync(shell, ['-c', code], {
    encoding: 'utf8',
    cwd: join(box, 'app'),
    env: { HOME: join(box, 'home'), TMPDIR: box, PATH: path, LANG: 'en_US.UTF-8' },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

/** Writes the two paths between the END_OF_PATHS lines of a block, exactly as they are. */
function withPaths(code: string, title: string, body: string): string {
  const placeholder = '<absolute-title-file>\n<absolute-body-file>\n';
  expect(code.split(placeholder)).toHaveLength(2);
  return code.replace(placeholder, () => `${title}\n${body}\n`);
}

/** A transcript in the temp HOME. Returns its session ID. */
function transcript(id: string, text: string): string {
  const dir = join(box, 'home', '.claude', 'projects', '-app');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.jsonl`), text);
  return id;
}

function write(name: string, text: string): string {
  const file = join(box, name);
  writeFileSync(file, text);
  return file;
}

describe.each([...ROOTS])('transcript rows in homework and skill-extractor (F18, %s)', (root) => {
  const user = (content: unknown, extra: object = {}): string =>
    JSON.stringify({
      type: 'user',
      timestamp: 'T1',
      message: { role: 'user', content },
      ...extra,
    });
  const queued = (kind: string, prompt: string): string =>
    JSON.stringify({
      type: 'attachment',
      timestamp: 'T2',
      attachment: { type: 'queued_command', origin: { kind }, prompt },
    });
  const failed = (content: unknown): object => ({
    type: 'tool_result',
    tool_use_id: 't',
    is_error: true,
    content,
  });

  const SECRETS = [
    'hunter2',
    'sk-ant-0a1B2c3D4e5F6g7H8',
    'owner@example.com',
    'T0AB/B0CD/x9y8',
    'MIIEpAIB',
  ];
  const LINES = [
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 't', name: 'Bash', input: { command: 'x' } }],
      },
    }),
    user(`아니, 다시 하십시오. password is ${SECRETS[0]}`),
    user([{ type: 'text', text: `wrong key ${SECRETS[1]}\nmail ${SECRETS[2]}` }]),
    user([failed(`Exit code 7\ntoken: ${SECRETS[1]}`)]),
    user([failed([{ type: 'text', text: 'Exit code 7\ntoken: sk-ant-9a1B2c3D4e5F6g7H8' }])]),
    queued('human', `stop, see https://hooks.example.com/services/${SECRETS[3]}`),
    '{ broken',
    '',
    'null',
    // Not typed by the user, or not of the main session.
    user('<task-notification> done'),
    user('body of a skill', { isMeta: true }),
    user('subagent prompt', { isSidechain: true }),
    queued('task-notification', 'agent finished'),
    user(`${'가'.repeat(5000)} -----BEGIN KEY-----\n${SECRETS[4]}\n-----END KEY-----`),
    user('see src/core/updater.ts and /Users/me/v2/file-2026.md'),
  ];

  describe.each([
    ['homework', 'SKILL.md'],
    ['skill-extractor', 'cross-session.md'],
  ])('%s', (name, file) => {
    test('lists line, kind, tool, exit code and repetition, and no text (A-32)', () => {
      const SESSION = transcript('s1', LINES.join('\n'));
      const r = run(fill(block(root, name, 'def injected', file), { SESSION }));
      expect(r.stderr).toBe('');
      expect(r.stdout.trimEnd().split('\n')).toEqual([
        '2\tT1\tuser_text\tsignals 다시,아니\t32 chars\tfirst',
        '3\tT1\tuser_text\tsignals wrong\t57 chars\tfirst',
        '4\tT1\ttool_error\tBash exit 7\t43 chars\tfirst',
        '5\tT1\ttool_error\tBash exit 7\t43 chars\tsame as line 4',
        '6\tT2\tuser_text\tsignals stop\t59 chars\tfirst',
        '14\tT1\tuser_text\tsignals -\t5047 chars\tfirst',
        '15\tT1\tuser_text\tsignals -\t53 chars\tfirst',
      ]);
    });

    test('leaves out whole lines that can hold a secret, and says so (A-32)', () => {
      const OUT = '[line left out]';
      const view = (content: unknown): string[] => {
        const SESSION = transcript('s2', user(content));
        const r = run(fill(block(root, name, '--argjson line', file), { SESSION, LINE: '1' }));
        expect([r.status, r.stderr]).toEqual([0, '']);
        return r.stdout.replace(/\n$/, '').split('\n');
      };
      // One line each: no part of the line is shown.
      for (const line of [
        'wrong Authorization: Bearer DEMO',
        'password hunter two',
        'my key is DEMO',
        '비밀번호는 DEMO',
        '인증 값 DEMO',
        'Cookie: a=DEMO',
        'mail owner@example.com',
        'see https://hooks.example.com/services/DEMO',
        'code 0a1B2c3D4e5F6g7H8',
      ]) {
        expect([line, view(`before\n${line}`)]).toEqual([line, ['before', OUT]]);
      }
      // A value can stand on the line after the word.
      expect(view('a\npassword:\n\nhunter2\nb')).toEqual(['a', OUT, '', OUT, 'b']);
      expect(view('x -----BEGIN X-----\nDEMO\nDEMO\n-----END X----- y\nnext\nz')).toEqual([
        OUT,
        OUT,
        'z',
      ]);
      expect(view([failed('Exit code 7\ntoken: DEMO\nx\nmissing file')])).toEqual([
        'Exit code 7',
        OUT,
        OUT,
        'missing file',
      ]);
      const use = (input: object): object => ({
        type: 'tool_use',
        id: 'toolu_0123456789abcdef',
        name: 'Bash',
        input,
      });
      expect(view([use({ command: 'ls\nx' })])).toEqual(['Bash {"command":"ls\\nx"}']);
      expect(view([use({ command: 'login', password: 'DEMO' })])).toEqual([OUT]);
      // What the analysis needs stays.
      const plain =
        '아니, 다시 하십시오: src/core/updater.ts, /Users/me/v2/file-2026.md by the author';
      expect(view(plain)).toEqual([plain]);
    });
  });

  test('both skills use the same two commands', () => {
    for (const marker of ['def injected', '--argjson line']) {
      expect(block(root, 'skill-extractor', marker, 'cross-session.md')).toBe(
        block(root, 'homework', marker)
      );
    }
  });
});

describe.each([...ROOTS])('files that must never replace each other (A-05, A-06, %s)', (root) => {
  const loop = (code: string): string | undefined =>
    /# BEGIN new-file\n[\s\S]*# END new-file\n/.exec(code)?.[0];
  const artifacts = ['homework', 'skill-extractor'];

  test('every skill creates its files with the same loop', () => {
    const save = loop(block(root, 'omcustom-feedback', 'BEGIN feedback-save'));
    expect(save).toContain('set -C');
    for (const name of artifacts) {
      expect(loop(block(root, name, 'ext=md'))).toBe(save);
    }
  });

  for (const shell of ['bash', 'zsh']) {
    test.skipIf(Bun.which(shell) === null)(
      `runs of the same second get their own file (${shell})`,
      () => {
        shim('date', 'echo 2026-12-31/x-101500');
        const dir = join(box, 'app', '.claude', 'outputs', 'sessions', '2026-12-31');
        for (const name of artifacts) {
          const code = block(root, name, 'ext=md');
          const paths = [1, 2, 3].map((n) => {
            const r = run(code, undefined, shell);
            expect([r.status, r.stderr]).toEqual([0, '']);
            const path = r.stdout.trimEnd();
            expect(readFileSync(path, 'utf8')).toBe('');
            writeFileSync(path, `run ${n}`);
            return path;
          });
          expect(paths.map((path) => path.split('/').pop())).toEqual([
            'x-101500.md',
            'x-101500-1.md',
            'x-101500-2.md',
          ]);
          expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual([
            'run 1',
            'run 2',
            'run 3',
          ]);
          rmSync(dir, { recursive: true });
        }
      }
    );
  }

  test('stops when no file can be created', () => {
    shim('date', 'echo 2026-12-31/x-101500');
    const dir = join(box, 'app', '.claude', 'outputs', 'sessions', '2026-12-31');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'x-101500.md'), 'old');
    chmodSync(dir, 0o555);
    const r = run(block(root, 'homework', 'ext=md'));
    chmodSync(dir, 0o755);
    expect([r.status, r.stdout]).toEqual([1, '']);
    expect(r.stderr).toContain('cannot create');
    expect(readFileSync(join(dir, 'x-101500.md'), 'utf8')).toBe('old');
  });
});

describe.each([...ROOTS])('omcustom-feedback (%s)', (root) => {
  const SKILL = 'omcustom-feedback';
  const TITLE = `He said "it's broken" $(touch pwned) \\n`;
  const BODY = 'line 1 "quoted"\nline 2\t\\ `id` $HOME\n\n가나다';

  const savePaths = (paths: { title?: string; body?: string }): string =>
    withPaths(
      block(root, SKILL, 'BEGIN feedback-save'),
      paths.title ?? write('title', `${TITLE}\n`),
      paths.body ?? write('body', BODY)
    );
  const saveBlock = (
    values: Record<string, string> = {},
    paths: { title?: string; body?: string } = {}
  ): string =>
    fill(savePaths(paths), {
      feedback_type: 'bug',
      anonymous: 'false',
      project_context: 'omcustom v2.0.51, Claude Code 2.1.358 (Claude Code), Darwin',
      ...values,
    });
  const submitBlock = (title: string, body: string): string =>
    withPaths(block(root, SKILL, 'BEGIN gh-file-submit'), title, body);
  const savedDir = (): string => join(box, 'home', '.omcustom', 'feedback');

  test('two feedbacks of the same second are both kept and parse (K11, F21)', () => {
    shim('date', 'echo 20261231T101500');
    const code = saveBlock();
    const first = run(code);
    const second = run(saveBlock({}, { body: write('body2', 'another text') }));
    const paths = [first, second].map((r) => {
      expect([r.status, r.stderr]).toEqual([0, '']);
      return r.stdout.replace('[Saved] ', '').trimEnd();
    });
    expect(paths).toEqual(
      ['20261231T101500.json', '20261231T101500-1.json'].map((name) => join(savedDir(), name))
    );
    for (const [index, path] of paths.entries()) {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
        title: TITLE,
        body: [BODY, 'another text'][index],
        feedback_type: 'bug',
        anonymous: false,
        project_context: 'omcustom v2.0.51, Claude Code 2.1.358 (Claude Code), Darwin',
        saved_at: '20261231T101500',
      });
    }
    expect(existsSync(join(box, 'app', 'pwned'))).toBe(false);
  });

  test('says that nothing was saved, and where the text is', () => {
    for (const [code, reason] of [
      [saveBlock({ anonymous: '' }), 'anonymous must be true or false'],
      [saveBlock({}, { body: join(box, 'missing') }), 'jq failed'],
    ]) {
      const r = run(code);
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(`NOT SAVED: ${reason}`);
      expect(r.stderr).toContain(join(box, 'title'));
    }
    const noJq = run(saveBlock(), join(box, 'bin'));
    expect([noJq.status, noJq.stdout]).toEqual([1, '']);
    expect(noJq.stderr).toContain('NOT SAVED: jq is missing');
    expect(existsSync(savedDir()) ? readdirSync(savedDir()) : []).toEqual([]);
  });

  test('reports the version of omcustom, not of the current project (K26)', () => {
    writeFileSync(join(box, 'app', 'package.json'), '{"name":"app","version":"9.9.9"}');
    shim('omcustom', 'echo 2.0.51');
    shim('claude', 'echo "2.1.358 (Claude Code)"');
    const r = run(block(root, SKILL, 'OMCUSTOM_VERSION='));
    expect(r.stdout).toContain('context: omcustom v2.0.51, Claude Code 2.1.358 (Claude Code), ');
    expect(r.stdout).not.toContain('9.9.9');
  });

  test('the submission block sets the labels itself (K26)', () => {
    shim('gh', 'printf "%s\\n" "$@"');
    const submit = (CATEGORY_LABEL: string, ANONYMOUS: string) =>
      run(
        fill(submitBlock(write('title', 'A title\n'), write('body', BODY)), {
          CATEGORY_LABEL,
          ANONYMOUS,
        })
      );
    const labels = (category: string, anonymous: string): string | undefined => {
      const args = submit(category, anonymous).stdout.split('\n');
      return args[args.indexOf('--label') + 1];
    };
    expect(labels('bug', 'false')).toBe('feedback,bug');
    expect(labels('enhancement', 'true')).toBe('feedback,enhancement,anonymous');
    expect(labels('', 'true')).toBe('feedback,anonymous');
    expect(labels('', 'false')).toBe('feedback');
    for (const [category, anonymous] of [
      ['<bug | enhancement | question | empty>', 'true'],
      ['bug', ''],
    ]) {
      const r = submit(category, anonymous);
      expect([r.status, r.stdout]).toEqual([1, '']);
      expect(r.stderr).toContain('HALT');
    }
  });

  test('prints the route, and only the route (A-20)', () => {
    const code = block(root, SKILL, 'gh auth status');
    shim('gh', 'echo "account and token"; exit 0');
    expect(run(code)).toEqual({ status: 0, stdout: 'route=github\n', stderr: '' });
    shim('gh', 'echo "not logged in" >&2; exit 1');
    expect(run(code)).toEqual({ status: 0, stdout: 'route=local\n', stderr: '' });
    expect(run(code, join(box, 'home'))).toEqual({
      status: 0,
      stdout: 'route=local\n',
      stderr: '',
    });
  });

  test('the preview shows the account and the whole body before the question (A-21)', () => {
    const phase = read(root, SKILL).split('### Phase 4A')[1].split('### Phase 4D')[0];
    const order = [
      '├── Labels: feedback',
      '├── Author: {login} (public, also with --anonymous)',
      '{the whole final body}',
      '계정이 작성한 공개 이슈로 표시됩니다',
      '3. Ask for confirmation before creating: submit, save locally only (Phase 4D), or cancel',
      '동의를 받은 문안으로만 제출하십시오',
      'gh issue create',
    ].map((phrase) => phase.indexOf(phrase));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(read(root, SKILL)).not.toContain('supports anonymous submission');
  });

  test('takes a one-line title and keeps the whole text in the body (A-48)', () => {
    const phase = read(root, SKILL).split('### Phase 1')[1].split('### Phase 2')[0];
    expect(phase).toContain('Use the first line of the content as the issue title');
    expect(phase).toContain('prefix included, has at most 80 characters');
    expect(phase).toContain('Use the full original content, with all its lines');
  });

  test('checks the files in the given temporary folder (A-66)', () => {
    shim('gh', ':');
    const log = join(box, 'mktemp.log');
    shim('mktemp', `printf '%s\\n' "$1" >> '${log}'; exec ${Bun.which('mktemp')} "$1"`);
    const r = run(
      fill(submitBlock(write('title', 'A title'), write('body', BODY)), {
        CATEGORY_LABEL: 'bug',
        ANONYMOUS: 'false',
      })
    );
    expect([r.status, r.stderr]).toEqual([0, '']);
    expect(readFileSync(log, 'utf8')).toBe(`${box}/omcustom-gh-byte-dump.XXXXXX\n`);
    expect(readdirSync(box).filter((name) => name.startsWith('omcustom-gh'))).toEqual([]);
  });

  describe('labels (K36, RA-02)', () => {
    /** `gh` logs its arguments, lists `names` and creates labels, or fails for one subcommand. */
    const label = (LABEL: string, names: string[], fails = 'nothing') => {
      const log = write('gh.log', '');
      write('names', names.map((name) => `${name}\n`).join(''));
      shim(
        'gh',
        `echo "$*" >> '${log}'; [ "$2" != ${fails} ] || { echo "HTTP 403 $2" >&2; exit 1; }
[ "$2" != list ] || cat '${join(box, 'names')}'`
      );
      const r = run(fill(block(root, SKILL, 'gh label create'), { LABEL }));
      const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean);
      return { ...r, creates: calls.filter((call) => call.startsWith('label create')) };
    };

    test('uses an existing label as it is', () => {
      for (const names of [['bug', 'feedback'], ['Feedback']]) {
        const r = label('feedback', names);
        expect([r.status, r.stdout, r.creates]).toEqual([0, 'label exists: feedback\n', []]);
      }
    });

    test('creates a missing label without --force', () => {
      for (const name of ['feedback', 'anonymous']) {
        const r = label(name, ['bug', 'user-feedback', 'not anonymous']);
        expect([r.status, r.creates.length]).toEqual([0, 1]);
        expect(r.creates[0]).toStartWith(`label create ${name} --description `);
        expect(r.creates[0]).not.toContain('--force');
      }
    });

    test('a failed query is not a missing label, and errors stay visible', () => {
      const query = label('feedback', [], 'list');
      expect([query.status, query.creates]).toEqual([1, []]);
      expect(query.stderr).toBe('HTTP 403 list\nlabel query failed: nothing created\n');
      const create = label('feedback', [], 'create');
      expect([create.status, create.stderr]).toEqual([1, 'HTTP 403 create\n']);
      expect(label('<feedback | anonymous>', []).status).toBe(1);
    });
  });
});

describe.each([...ROOTS])('documented order and commands (%s)', (root) => {
  /** The positions of the phrases, which must all exist and come in this order. */
  const expectOrder = (text: string, phrases: string[]): void => {
    const positions = phrases.map((phrase) => text.indexOf(phrase));
    expect(phrases.filter((_, i) => positions[i] === -1)).toEqual([]);
    expect(positions).toEqual([...positions].sort((x, y) => x - y));
  };

  test('homework writes one artifact in every run, before the question (F17, A-53)', () => {
    const text = read(root, 'homework');
    expectOrder(text, [
      'In every case, write the artifact now, before Phase 5',
      '### Phase 5',
      '**NEVER auto-submit.** User approval is always required before any GitHub issue is created.',
      '**Every run writes exactly one artifact**: with or without `--dry-run`',
      'Write it at the end of Phase 4, before the Phase 5 gate',
    ]);
    expect(text).not.toContain('If Phase 5 is skipped');
  });

  test('skill-extractor writes nothing with --dry-run, and lists the files it reads (A-50)', () => {
    const text = read(root, 'skill-extractor');
    expect(text).toContain(
      '`--dry-run` wins over every other instruction in this skill, in both modes'
    );
    const state = join(box, 'state');
    mkdirSync(join(box, 'app', '.claude', 'hooks', 'scripts'), { recursive: true });
    mkdirSync(state);
    writeFileSync(
      join(box, 'app', '.claude', 'hooks', 'scripts', 'omcustom-state-dir.sh'),
      `echo '${state}'\n`
    );
    shim('git', `echo '${join(box, 'app')}'`);
    writeFileSync(join(state, `.claude-task-outcomes-${process.pid}`), '{}\n');
    writeFileSync(join(state, '.claude-task-outcomes-1'), '{}\n');
    writeFileSync(join(state, '.claude-task-outcomes-2'), '');
    writeFileSync(join(state, '.claude-task-count-1'), '3');
    const files = (SESSIONS: string): string[] =>
      run(fill(block(root, 'skill-extractor', 'SESSIONS='), { SESSIONS }))
        .stdout.split('\n')
        .filter((line) => line !== '')
        .map((path) => path.slice(state.length + 1))
        .sort();
    const current = `.claude-task-outcomes-${process.pid}`;
    expect(files('current')).toEqual([current]);
    expect(files('all')).toEqual(['.claude-task-outcomes-1', current].sort());
    expect(run(block(root, 'skill-extractor', 'SESSIONS=')).status).toBe(1);
  });

  test('the confidence table covers every qualified pattern once (A-63)', () => {
    const table = read(root, 'skill-extractor').split('**Confidence scoring**:')[1].split('###')[0];
    const rows = [...table.matchAll(/^\| >= (\d+) \| >= ([\d.]+) \| (\w+) \|$/gm)];
    expect(table).toContain('Take the first row that fits, from the top');
    expect(table).toMatch(/\| every other pattern that qualified in Phase 2 \| \| low \|/);
    const level = (count: number, rate: number): string =>
      rows.find((m) => count >= Number(m[1]) && rate >= Number(m[2]))?.[3] ?? 'low';
    expect([level(10, 1), level(10, 0.8), level(8, 0.8), level(6, 0.9), level(2, 1)]).toEqual([
      'high',
      'low',
      'low',
      'medium',
      'low',
    ]);
  });

  test('omcustom-auto-improve verifies the commit before the push (K32)', () => {
    const step = read(root, 'omcustom-auto-improve').split('### Step 7')[1].split('\n## ')[0];
    const order = ['commit in the worktree branch', 'second full verification', 'push that HEAD'];
    const positions = order.map((phrase) => step.indexOf(phrase));
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  /** Runs `bun run <cli> <arguments>` as a skill documents it, on a database in the temp HOME. */
  const evalCore = (command: string) => {
    const [, path, args] = /^bun run (\S+) (.+)$/.exec(command.replace('{root}', REPO)) ?? [];
    shim('gh', 'echo "[]"');
    const r = spawnSync(process.execPath, ['run', resolve(REPO, path), ...args.split(' ')], {
      encoding: 'utf8',
      cwd: join(box, 'app'),
      env: {
        ...process.env,
        HOME: join(box, 'home'),
        PATH: `${join(box, 'bin')}:${process.env.PATH}`,
      },
    });
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const dbPath = (): string => join(box, 'home', '.omcustom', 'eval.db');
  const seed = (): void => {
    mkdirSync(join(box, 'home', '.omcustom'));
    runMigrations(dbPath());
    const db = new Database(dbPath());
    for (const agent of ['agent-a', 'agent-b', 'agent-c']) {
      for (let i = 0; i < 5; i++) {
        db.run(
          "INSERT INTO agent_invocations (session_ppid, timestamp, agent_type, model, outcome) VALUES ('1', '2026-12-01', ?, 'sonnet', 'failure')",
          [agent]
        );
      }
    }
    db.close();
  };

  test('omcustom-improve-report: its command reports and creates nothing (K9)', () => {
    const [command] = /^bun run .+$/m.exec(read(root, 'omcustom-improve-report')) ?? [''];
    const r = evalCore(command);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Sessions recorded: 0');
    expect(existsSync(dbPath())).toBe(false);
  });

  test('omcustom-auto-improve: the documented commands take a selection to applied (A-24, A-25, A-53)', () => {
    seed();
    const text = read(root, 'omcustom-auto-improve');
    const documented = (step: string, next: string, part: string): string => {
      const section = text.slice(text.indexOf(step), text.indexOf(next));
      const commands = [...section.matchAll(/`(bun run [^`]+)`/g)].map((m) => m[1]);
      const found = commands.filter((command) => command.includes(part));
      expect([part, found.length]).toEqual([part, 1]);
      return found[0];
    };
    const json = (command: string) => {
      const r = evalCore(command);
      expect([command, r.status]).toEqual([command, 0]);
      return JSON.parse(r.stdout);
    };
    expect(text).not.toContain('--save');
    expect(text).toContain(
      'A leftover and a current suggestion with the same `key` are the same item'
    );
    expect(text).not.toContain('that has the same target and action');

    // Steps 1 to 3 save nothing, so a cancelled run leaves no trace.
    const before = readFileSync(dbPath());
    const { suggestions } = json(documented('### Step 1', '### Step 2', 'analyze'));
    const leftovers = documented('### Step 1', '### Step 2', 'actions list');
    expect(json(leftovers)).toEqual([]);
    expect(suggestions).toHaveLength(3);
    expect(readFileSync(dbPath()).equals(before)).toBe(true);
    expect(text.indexOf('### Step 3: Worktree')).toBeLessThan(text.indexOf('### Step 4: Record'));

    // Step 4 saves the two that the user selected.
    const keys = suggestions.slice(0, 2).map((s: { key: string }) => s.key);
    const approve = documented('### Step 4', '### Step 5', 'actions approve');
    const ids = json(approve.replace('<key>...', keys.join(' '))).map((a: { id: number }) => a.id);
    expect(json(leftovers).map((a: { id: number }) => a.id)).toEqual(ids);

    // Step 5: one cannot be applied. Step 7 finishes the other one alone.
    const reject = documented('### Step 5', '### Step 6', 'set-status rejected');
    expect(evalCore(reject.replace('<id>', String(ids[0]))).status).toBe(0);
    const apply = documented('### Step 7', '## Safety', 'set-status applied');
    expect(apply).toContain('<id>...');
    expect(evalCore(apply.replace('<id>...', ids.join(' '))).status).toBe(1);
    expect(evalCore(apply.replace('<id>...', String(ids[1]))).status).toBe(0);
    expect(json(leftovers)).toEqual([]);
    expect(text).toContain('Transition the applied items, without the rejected ones, to `applied`');
  });
});

describe.each([...ROOTS])('temporary files of every skill (A-66, %s)', (root) => {
  /** A `mktemp` call whose template starts at /tmp, whatever TMPDIR says. */
  const FIXED = /\bmktemp\b[^;|)\n]*\s["']?(\/private)?\/tmp\//;

  test('no mktemp call has a fixed /tmp path', () => {
    const dir = join(REPO, root, 'skills');
    const files = readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((file) =>
      /\.(md|ya?ml|sh)$/.test(file)
    );
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap((file) =>
      readFileSync(join(dir, file), 'utf8')
        .split('\n')
        .flatMap((line, index) => (FIXED.test(line) ? [`${file}:${index + 1}`] : []))
    );
    expect(hits).toEqual([]);
  });

  test('the check knows a fixed path from one that follows TMPDIR', () => {
    for (const line of [
      'x=$(mktemp /tmp/a.XXXXXX)',
      'mktemp -d "/tmp/a.XXXXXX"',
      "mktemp '/private/tmp/a.X'",
    ]) {
      expect([line, FIXED.test(line)]).toEqual([line, true]);
    }
    for (const line of [
      `mktemp "\${TMPDIR:-/tmp}/a.XXXXXX"`,
      'mktemp -d',
      'd=$(mktemp -d); cp a /tmp/b',
    ]) {
      expect([line, FIXED.test(line)]).toEqual([line, false]);
    }
  });
});

describe.each([...ROOTS])('paths of submitted files (A-48, %s)', (root) => {
  const BLOCKS: Array<[string, Record<string, string>]> = [
    ['omcustom-feedback', { CATEGORY_LABEL: 'bug', ANONYMOUS: 'false' }],
    ['scout', {}],
    ['claude-native', {}],
  ];

  for (const shell of ['bash', 'zsh']) {
    test.skipIf(Bun.which(shell) === null)(`may hold quotes, spaces and $ (${shell})`, () => {
      shim('gh', 'printf "%s\\n" "$@"');
      const dir = join(box, `Sam's "own" $(touch pwned) \\ dir`);
      mkdirSync(dir);
      const title = join(dir, 'title');
      const body = join(dir, ' body ');
      writeFileSync(title, 'A title\n');
      writeFileSync(body, 'text');
      for (const [name, values] of BLOCKS) {
        const code = fill(
          withPaths(block(root, name, 'BEGIN gh-file-submit'), title, body),
          values
        );
        const r = run(code, undefined, shell);
        expect([name, r.status, r.stderr]).toEqual([name, 0, '']);
        const args = r.stdout.split('\n');
        expect(args[args.indexOf('--title') + 1]).toBe('A title');
        expect(args[args.indexOf('--body-file') + 1]).toBe(body);
      }
      const save = fill(
        withPaths(block(root, 'omcustom-feedback', 'BEGIN feedback-save'), title, body),
        { feedback_type: 'bug', anonymous: 'true', project_context: '' }
      );
      const r = run(save, undefined, shell);
      expect([r.status, r.stderr]).toEqual([0, '']);
      expect(existsSync(join(box, 'app', 'pwned'))).toBe(false);
    });
  }
});

describe.each([...ROOTS])('labels of every skill (RA-02, %s)', (root) => {
  /** A command that overwrites the color or description of a label that exists. */
  const overwrites = (text: string): string[] =>
    text
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .filter((line) => /\bgh label (edit\b|create\b[^;|&`]*\s(--force|-f)\b)/.test(line));

  test('no skill overwrites a label that exists', () => {
    const dir = join(REPO, root, 'skills');
    const hits = readdirSync(dir, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.(md|ya?ml|sh)$/.test(file))
      .flatMap((file) =>
        overwrites(readFileSync(join(dir, file), 'utf8')).map((line) => [file, line])
      );
    expect(hits).toEqual([]);
  });

  test('the check finds every form of it', () => {
    for (const command of [
      'gh label create a --force',
      'gh label create a -f --color x',
      'x || gh label create "a" \\\n  --color x \\\n  --force || exit 1',
      'gh label edit a --color x',
    ]) {
      expect([command, overwrites(command).length]).toEqual([command, 1]);
    }
    for (const command of ['gh label create a --color x', 'gh label create a; git push --force']) {
      expect([command, overwrites(command)]).toEqual([command, []]);
    }
  });

  const LABELS: Array<[string, string[]]> = [
    ['scout', ['scout:internalize', 'scout:integrate', 'scout:skip']],
    ['claude-native', ['automated', 'claude-code-release']],
  ];
  for (const [name, labels] of LABELS) {
    test(`${name} creates only the labels that are missing`, () => {
      const code = block(root, name, 'gh label create');
      const log = join(box, 'gh.log');
      const calls = (existing: string[], fails = 'nothing') => {
        write('gh.log', '');
        write('names', existing.map((label) => `${label}\n`).join(''));
        shim(
          'gh',
          `echo "$2 $3" >> '${log}'; [ "$2" != ${fails} ] || { echo "HTTP 403" >&2; exit 4; }
[ "$2" != list ] || cat '${join(box, 'names')}'`
        );
        const { status, stderr } = run(code);
        const created = readFileSync(log, 'utf8')
          .split('\n')
          .flatMap((line) => (line.startsWith('create ') ? [line.slice(7)] : []));
        return { status, stderr, created };
      };
      const [first, ...others] = labels;
      expect(calls([])).toEqual({ status: 0, stderr: '', created: labels });
      expect(calls(labels)).toEqual({ status: 0, stderr: '', created: [] });
      expect(calls([first.toUpperCase(), `x-${others[0]}`]).created).toEqual(others);
      const query = calls([], 'list');
      expect([query.status, query.created]).toEqual([1, []]);
      expect(query.stderr).toBe('HTTP 403\nlabel query failed: nothing created\n');
      expect(calls([], 'create')).toEqual({ status: 4, stderr: 'HTTP 403\n', created: [first] });
    });
  }
});
