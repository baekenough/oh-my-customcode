import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';
import { endRecorded, psOf, readPid, waitFor } from '../../helpers/wait-for.js';

// #2145: hc-leftovers.sh lists the orphaned processes whose arguments name one folder, and never
// sends a signal. Two kinds of runs: real probe processes that this file starts and ends itself
// (every folder they name is inside the test's own mktemp directory, so no other process can match),
// and a stub `ps` first on PATH for rows that cannot or must not be produced with real processes.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT_REL = '.claude/skills/herdr-delegate/scripts/hc-leftovers.sh';
const SCRIPT = join(REPO_ROOT, SCRIPT_REL);
const PYTHON3 = Bun.which('python3') ?? 'python3';
const DARWIN = process.platform === 'darwin';
const UID = process.getuid?.() ?? 0;
const TIMEOUT_MS = 30_000;
/** Above TIMEOUT_MS and the limit of one wait, so that these end first and say what is missing. */
const SLOW_TEST_MS = 90_000;
/** How long a wait for a process may last (#2156). */
const WAIT_MS = 20_000;
/** How long one `ps` may take, as in tests/helpers/wait-for.ts. */
const PS_MS = 10_000;

let root: string;
let bin: string;
let stub: string;
let cwd: string;
let folder: string;
/** Probe processes of the current test; only these are ever signalled. */
let probes: number[] = [];
/** The last words of every sleeper, and of no process of another test run: it holds this pid. */
const SLEEP_MARK = `time.sleep(120.${process.pid})`;
/** Named by the shell of the ancestor test. */
const answerFile = (): string => join(root, 'out.txt');

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'omcc-leftovers-')));
  bin = join(root, 'bin');
  stub = join(root, 'stub');
  cwd = join(root, 'cwd');
  folder = join(root, 'child-1');
  for (const dir of [bin, stub, cwd, join(root, 'home'), join(root, 'tmp'), join(root, 'tools')]) {
    mkdirSync(dir);
  }
  probes = [];
});

afterEach(() => {
  endRecorded(probes, [SLEEP_MARK, answerFile()]);
  rmSync(root, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}, withStub = false): Record<string, string> {
  const base = defined(
    envWithoutGit({
      alsoDrop: ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'],
      dropPrefixes: ['HC_', 'OMCUSTOM_', 'CLAUDE_', 'BASH_FUNC_'],
    })
  );
  const dirs = [dirname(PYTHON3), '/usr/bin', '/bin'];
  return {
    ...base,
    HOME: join(root, 'home'),
    TMPDIR: join(root, 'tmp'),
    PS_STUB_DIR: stub,
    PATH: (withStub ? [bin, ...dirs] : dirs).join(':'),
    ...extra,
  };
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[], vars: Record<string, string> = env()): Run {
  const p = Bun.spawnSync(['bash', SCRIPT, ...args], {
    env: vars,
    cwd,
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: TIMEOUT_MS,
  });
  if (p.exitedDueToTimeout || p.signalCode) {
    throw new Error(
      `hc-leftovers.sh was stopped (${p.signalCode}) within ${TIMEOUT_MS} ms, it did not end by itself`
    );
  }
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

/** The listed pids; checks the shape of a successful answer. */
function listed(r: Run): number[] {
  expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
  const lines = r.stdout.trimEnd().split('\n');
  const rows = lines.slice(0, -1);
  expect(lines.at(-1)).toBe(`leftovers: ${rows.length}`);
  return rows.map((row) => {
    expect(row.split('\t')).toHaveLength(3);
    return Number(row.split('\t')[0]);
  });
}

// ---------------------------------------------------------------------------
// Real processes
// ---------------------------------------------------------------------------

const SLEEP = `import time; ${SLEEP_MARK}`;

/** Starts a sleeper whose launching shell exits at once, in its own process group. */
function orphan(...args: string[]): number {
  const p = Bun.spawnSync(
    ['bash', '-c', '"$@" >/dev/null 2>&1 </dev/null & echo $!', '_', PYTHON3, '-c', SLEEP, ...args],
    { env: env(), cwd, stdout: 'pipe', stderr: 'pipe', detached: true }
  );
  const pid = readPid(p.stdout.toString(), 'the output of the shell that starts a sleeper');
  probes.push(pid);
  return pid;
}

/** The parent of one of this test's own processes, once its launching shell is gone. */
async function parentOf(pid: number, gone?: number): Promise<number> {
  const deadline = Date.now() + WAIT_MS;
  for (let i = 0; ; i++) {
    const last = Date.now() >= deadline;
    const p = Bun.spawnSync(['ps', '-o', 'ppid=', '-p', String(pid)], {
      stdout: 'pipe',
      timeout: PS_MS, // psOf() cannot ask for the parent
      killSignal: 'SIGKILL',
    });
    if (p.exitedDueToTimeout) throw new Error(`ps did not answer within ${PS_MS} ms`);
    const parent = Number(p.stdout.toString().trim());
    if (last || (parent > 0 && parent !== gone && (parent === 1 || i > 20))) {
      return parent;
    }
    await Bun.sleep(50);
  }
}

const alive = (pid: number): boolean => psOf(pid, 'stat') !== '';

describe('hc-leftovers.sh with real processes', () => {
  // Only a process whose parent is 1 is listed. Where orphans go to a subreaper instead (some Linux
  // hosts), the measured parent says so and the expected list is empty, as the header states.
  async function expectListed(want: number[], skip: number[]): Promise<void> {
    const orphaned: number[] = [];
    for (const pid of want) {
      if ((await parentOf(pid)) === 1) {
        orphaned.push(pid);
      }
    }
    const got = listed(run([folder]));
    expect(got.sort((a, b) => a - b)).toEqual(orphaned.sort((a, b) => a - b));
    for (const pid of [...want, ...skip]) {
      expect(alive(pid)).toBe(true); // nothing is signalled
    }
  }

  test(
    'lists orphans that name the folder or something below it, and no look-alike',
    async () => {
      const want = [
        orphan(folder),
        orphan(`${folder}/server.js`),
        orphan(`--root=${folder}`),
        orphan(`cd ${folder}; sleep 9`),
      ];
      const skip = [
        orphan(`${folder}0`),
        orphan(`${folder}-old/x`),
        orphan(`/elsewhere${folder}`),
        orphan(`${folder}/../other`),
        orphan('unrelated'),
      ];
      expect(existsSync(folder)).toBe(false); // it need not exist
      await expectListed(want, skip);
    },
    SLOW_TEST_MS
  );

  test(
    'a doubled slash is matched, a ".." after a blank that climbs out is not',
    async () => {
      const want = [orphan(`${root}//child-1/x`), orphan(`${folder}/a b/../log`)];
      const skip = [orphan(`${folder}/a b/../../log`)];
      await expectListed(want, skip);
    },
    SLOW_TEST_MS
  );

  test(
    'a process whose parent is alive is not listed',
    async () => {
      // Detached: in the process group of this test, which is also that of the script, it would be
      // left out for that reason, whoever its parent is (#2156).
      const child = Bun.spawn([PYTHON3, '-c', SLEEP, folder], { env: env(), cwd, detached: true });
      probes.push(child.pid);
      // Before ps shows it, an empty list would prove nothing.
      await waitFor(
        () => psOf(child.pid, 'command').includes(folder),
        `ps shows ${folder} in the arguments of process ${child.pid}`,
        WAIT_MS
      );
      expect(listed(run([folder]))).toEqual([]);
      expect(alive(child.pid)).toBe(true);
    },
    SLOW_TEST_MS
  );

  test(
    'the folder is plain data: blanks, quotes, dots, brackets and non-ASCII, under LC_ALL=C too',
    async () => {
      folder = join(root, 'my child (v1.0) [a]*? "q" \'s\' 한글');
      const want = [orphan(folder)];
      const near = [orphan(folder.replace('.', 'x')), orphan(folder.replace('[a]', 'a'))];
      await expectListed(want, near);
      const inC = listed(run([`${folder}/`], env({ LC_ALL: 'C' })));
      expect(inC).toEqual((await parentOf(want[0] ?? 0)) === 1 ? want : []);
    },
    SLOW_TEST_MS
  );

  test(
    'its own ancestor that names the folder is not listed, even from another process group',
    async () => {
      const other = orphan(`${folder}/kept`);
      const out = answerFile();
      // An orphaned shell whose arguments name the folder; `set -m` gives the script its own group,
      // so only the ancestor rule can leave that shell out.
      const p = Bun.spawnSync(
        [
          'bash',
          '-c',
          '( exec bash -c \'while [ "$(ps -o ppid= -p $$ | tr -d " ")" = "$3" ]; do sleep 0.05; done; set -m; bash "$1" "$2" >"$0.tmp" 2>&1; mv "$0.tmp" "$0"\' "$1" "$2" "$3" $$ ) >/dev/null 2>&1 </dev/null & echo $!',
          '_',
          out,
          SCRIPT,
          folder,
        ],
        { env: env(), cwd, stdout: 'pipe', stderr: 'pipe', detached: true }
      );
      const ancestor = readPid(p.stdout.toString(), 'the output of the shell that starts it');
      probes.push(ancestor);
      await waitFor(() => existsSync(out), 'the answer of hc-leftovers.sh in its file', WAIT_MS);
      const rows = readFileSync(out, 'utf-8');
      probes = probes.filter((pid) => pid !== ancestor); // it ends once the answer is written
      const pids = listed({ code: 0, stdout: rows, stderr: '' });
      expect(pids).not.toContain(ancestor);
      expect(pids).toEqual((await parentOf(other)) === 1 ? [other] : []);
    },
    SLOW_TEST_MS
  );
});

// ---------------------------------------------------------------------------
// Stub ps
// ---------------------------------------------------------------------------

interface Row {
  pid: number | string;
  args: string;
  uid?: number;
  ppid?: number | string;
  pgid?: number | string;
  etime?: string;
  /** What the second listing shows differently. */
  again?: Partial<Row>;
}

/** @PGRP@, @SELF@ and @SHELL@ become the script's process group, its python and its bash. */
function installPs(): void {
  writeFileSync(
    join(bin, 'ps'),
    [
      '#!/bin/sh',
      'd="$PS_STUB_DIR"',
      'printf "%s\\n" "$*" >> "$d/calls.log"',
      'case "$*" in *args=*) kind=args ;; *) kind=table ;; esac',
      '[ -f "$d/$kind.rc" ] && exit "$(cat "$d/$kind.rc")"',
      "grp=$(/bin/ps -o pgid= -p $$ | tr -d ' ')",
      'sh_pid=$(/bin/ps -o ppid= -p "$PPID" | tr -d \' \')',
      'LC_ALL=C sed -e "s/@PGRP@/$grp/g" -e "s/@SELF@/$PPID/g" -e "s/@SHELL@/$sh_pid/g" "$d/$kind.txt"',
      '',
    ].join('\n')
  );
  chmodSync(join(bin, 'ps'), 0o755);
}

function setRows(rows: Row[], extraArgsLines: string[] = []): void {
  installPs();
  writeFileSync(join(stub, 'table.txt'), `${rows.map((r) => numbers(r)).join('\n')}\n`);
  const args = rows.map((r) => `${numbers(r.again ?? {}, r)} ${r.args}`);
  writeFileSync(join(stub, 'args.txt'), `${[...args, ...extraArgsLines].join('\n')}\n`);
}

/** A row as ps prints it: uid pid ppid pgid etime; `over` replaces fields in the second listing. */
function numbers(over: Partial<Row>, base?: Row | number): string {
  const r = { ...(typeof base === 'object' ? base : {}), ...over } as Row;
  return `${r.uid ?? UID} ${r.pid} ${r.ppid ?? 1} ${r.pgid ?? 99999} ${r.etime ?? '01:02'}`;
}

const stubbed = (args: string[] = [folder]): Run => run(args, env({}, true));

describe('hc-leftovers.sh with a stub ps', () => {
  test('both boundaries: each allowed character, and only those', () => {
    const left = ['', ' ', '"', "'", '=', ':', '(', ',', ';'];
    const right = ['', '/', ' ', '"', "'", ';', ':', ')', ',', '&', '|'];
    // Not '/': "/" + folder is a doubled slash, which counts as one.
    const badLeft = ['x', '-', '.', '_', '/var', '<', '>', '[', '{', '@'];
    const badRight = ['0', 'x', '-', '.', '_', '>', '<', ']', '}', '=', '+', '~'];
    const rows: Row[] = [];
    const want: number[] = [];
    let pid = 100;
    for (const before of left) {
      want.push(pid);
      rows.push({ pid: pid++, args: before === '' ? folder : `run ${before}${folder}` });
    }
    for (const after of right) {
      want.push(pid);
      rows.push({ pid: pid++, args: `run ${folder}${after}` });
    }
    for (const before of badLeft) {
      rows.push({ pid: pid++, args: `run ${before}${folder}` });
    }
    for (const after of badRight) {
      rows.push({ pid: pid++, args: `run ${folder}${after}tail` });
    }
    setRows(rows);
    expect(listed(stubbed())).toEqual(want);
    expect(readFileSync(join(stub, 'calls.log'), 'utf-8')).toBe(
      '-A -ww -o uid= -o pid= -o ppid= -o pgid= -o etime=\n' +
        '-A -ww -o uid= -o pid= -o ppid= -o pgid= -o etime= -o args=\n'
    );
  });

  test('a later whole occurrence counts after a partial one; ".." may not climb out', () => {
    setRows([
      { pid: 1, args: folder },
      { pid: 201, args: `cp ${folder}0 ${folder}` },
      { pid: 202, args: `x ${folder}/a/../b` },
      { pid: 203, args: `x ${folder}/./a/..` },
      { pid: 204, args: `x ${folder}/..` },
      { pid: 205, args: `x ${folder}/a/../../other` },
      { pid: 206, args: `x ${folder}/../${'child-1'}` },
    ]);
    expect(listed(stubbed())).toEqual([201, 202, 203]);
  });

  test('only this user, only parent 1, and not the own process group or an ancestor', () => {
    setRows(
      [
        { pid: 301, args: folder },
        { pid: 302, args: folder, uid: UID + 1 },
        { pid: 303, args: folder, ppid: 2 },
        { pid: 304, args: folder, pgid: '@PGRP@' },
        // The bash that runs the script, and the parent of that bash.
        { pid: '@SHELL@', args: folder, ppid: 777777 },
        { pid: 777777, args: folder },
        { pid: '@SELF@', args: folder },
      ],
      []
    );
    expect(listed(stubbed())).toEqual([301]);
  });

  test('a pid printed twice is not trusted, and a line for an unknown pid adds nothing', () => {
    setRows(
      [
        { pid: 401, args: 'sleep 9' },
        { pid: 402, args: folder },
        { pid: 403, args: folder },
      ],
      // What a command with a raw line break could print: a second row for 401 and 403, a row for
      // a pid that the number listing does not have, and text without the numbers.
      [
        `${numbers({ pid: 401 })} rm ${folder}`,
        `${numbers({ pid: 403 })} ${folder}`,
        `${numbers({ pid: 999999 })} ${folder}`,
        `401 ${folder}`,
        `no pid ${folder}`,
      ]
    );
    expect(listed(stubbed())).toEqual([402]);
  });

  test('a pid that the number listing shows twice is dropped, in either order', () => {
    for (const uids of [
      [UID + 1, UID],
      [UID, UID + 1],
    ]) {
      setRows([
        { pid: 411, args: folder },
        { pid: 412, args: folder },
      ]);
      const rows = uids.map((uid) => numbers({ pid: 411, uid }));
      writeFileSync(join(stub, 'table.txt'), `${[...rows, numbers({ pid: 412 })].join('\n')}\n`);
      writeFileSync(
        join(stub, 'args.txt'),
        `${numbers({ pid: 411 })} ${folder}\n${numbers({ pid: 412 })} ${folder}\n`
      );
      expect(listed(stubbed())).toEqual([412]);
    }
  });

  test('the second listing must show the same owner, parent and group and no younger age', () => {
    setRows([
      { pid: 421, args: folder, again: { uid: UID + 1 } },
      { pid: 422, args: folder, again: { ppid: 55 } },
      { pid: 423, args: folder, again: { pgid: 88888 } },
      { pid: 424, args: folder, again: { etime: '01:01' } },
      { pid: 425, args: folder, etime: '1-00:00:00', again: { etime: '23:59:59' } },
      { pid: 426, args: folder, again: { etime: '01:03' } },
      { pid: 427, args: folder, etime: '59:59', again: { etime: '01:00:00' } },
      { pid: 428, args: folder, etime: '05-05:29:57' },
    ]);
    const r = stubbed();
    expect(listed(r)).toEqual([426, 427, 428]);
    expect(r.stdout).toContain('426\t01:03\t');
  });

  test.each([
    '--::',
    '1:02',
    '00:00:00:00',
    '5-12:34',
    '12',
    'ELAPSED',
    '00:99',
    '00:60',
    '60:00',
    '01:60:00',
    '1-24:00:00',
  ])('an elapsed time that ps does not print (%s): the row is dropped', (etime) => {
    setRows([
      { pid: 431, args: folder, etime },
      { pid: 432, args: folder },
    ]);
    expect(listed(stubbed())).toEqual([432]);
  });

  test('the largest times ps prints are elapsed times', () => {
    const times = ['00:00', '59:59', '23:59:59', '1-23:59:59', '100-00:00:00'];
    setRows(times.map((etime, i) => ({ pid: 436 + i, args: folder, etime })));
    expect(listed(stubbed())).toEqual([436, 437, 438, 439, 440]);
  });

  test('the number listing has five columns: a row with a sixth is dropped', () => {
    setRows([
      { pid: 471, args: folder },
      { pid: 472, args: folder },
    ]);
    writeFileSync(
      join(stub, 'table.txt'),
      `${numbers({ pid: 471 })}  \n${numbers({ pid: 472 })} extra\n`
    );
    expect(listed(stubbed())).toEqual([471]); // trailing blanks are no column
  });

  test('a second listing without any argument column is a failed lookup', () => {
    setRows([{ pid: 481, args: folder }]);
    expect(listed(stubbed())).toEqual([481]);
    writeFileSync(join(stub, 'args.txt'), `${numbers({ pid: 481 })}\n${numbers({ pid: 482 })}  \n`);
    const r = stubbed();
    expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 1, stdout: '' });
    expect(r.stderr).toStartWith('hc-leftovers: ps ');
  });

  test('a ".." is read across blanks: climbing out drops the row', () => {
    setRows([
      { pid: 441, args: `run "${folder}/a b/../log"` },
      { pid: 442, args: `run "${folder}/a b/../../log"` },
      { pid: 443, args: `run ${folder}/sub dir/../../other` },
      { pid: 444, args: `cd ${folder}/.. && ls` },
      { pid: 445, args: `tail ${folder}/log ../other` },
      { pid: 446, args: `run ${folder} ../other` },
      // A blank cannot be told apart from one inside a name, so the folder itself counts here.
      { pid: 447, args: `run ${folder} 2/server.py` },
    ]);
    expect(listed(stubbed())).toEqual([441, 445, 446, 447]);
  });

  test('a run of slashes in the arguments counts as one', () => {
    setRows([
      { pid: 451, args: `a ${root}//child-1/x` },
      { pid: 452, args: `a ${folder.replaceAll('/', '//')}` },
      { pid: 453, args: `a ${root}//child-10` },
      { pid: 454, args: `a x//${folder.slice(1)}` },
    ]);
    const r = stubbed([`${root}//child-1`]);
    expect(listed(r)).toEqual([451, 452]);
    expect(r.stdout).toContain(`a ${root}//child-1/x`); // shown as printed
  });

  test('a uid without a passwd entry: listed, and the broad folders stay refused', () => {
    setRows([{ pid: 461, args: folder }]);
    // A python3 first on PATH whose pwd lookup raises, as it does for such a uid.
    const real = Bun.spawnSync([PYTHON3, '-c', 'import sys; print(sys.executable)'])
      .stdout.toString()
      .trim();
    writeFileSync(
      join(bin, 'python3'),
      [
        '#!/bin/sh',
        'if [ "$1" = -I ] && [ "$2" = -c ]; then',
        '  code=$3; shift 3',
        `  exec "${real}" -I -c "import pwd`,
        'def missing(uid):',
        '    raise KeyError(uid)',
        'pwd.getpwuid = missing',
        '$code" "$@"',
        'fi',
        `exec "${real}" "$@"`,
        '',
      ].join('\n')
    );
    chmodSync(join(bin, 'python3'), 0o755);
    expect(listed(stubbed())).toEqual([461]);
    expect(stubbed(['/']).code).toBe(2);
    expect(stubbed([join(root, 'home')]).code).toBe(2);
  });

  test('control and format characters are shown as code points, one line per process', () => {
    setRows([{ pid: 501, args: `${folder} a\u001b[2Jb\tc\rd\u0007e\u202ef` }]);
    const r = stubbed();
    expect(listed(r)).toEqual([501]);
    expect(r.stdout).toBe(
      `501\t01:02\t${folder} a\\u001b[2Jb\\u0009c\\u000dd\\u0007e\\u202ef\nleftovers: 1\n`
    );
  });

  test('a very long command is cut at 200 characters', () => {
    setRows([{ pid: 601, args: `${folder} ${'x'.repeat(100_000)}` }]);
    const r = stubbed();
    expect(listed(r)).toEqual([601]);
    const command = r.stdout.split('\n')[0]?.split('\t')[2] ?? '';
    expect(command).toHaveLength(200);
    expect(command).toStartWith(`${folder} xxx`);
  });

  test('the /private spelling of a /tmp folder counts on macOS only', () => {
    const short = '/tmp/omcc-leftovers-none/child-1';
    setRows([
      { pid: 701, args: `a ${short}/x` },
      { pid: 702, args: `a /private${short}/x` },
      { pid: 703, args: `a /var${short}` },
      { pid: 704, args: `a /private/var${short}` },
      { pid: 705, args: `a x/private${short}` },
    ]);
    const both = DARWIN ? [701, 702] : [701];
    expect(listed(stubbed([short]))).toEqual(both);
    expect(listed(stubbed([`/private${short}`]))).toEqual(DARWIN ? [701, 702] : [702]);
  });

  test('no match: "leftovers: 0" and exit 0', () => {
    setRows([{ pid: 801, args: 'sleep 9' }]);
    const r = stubbed();
    expect(r).toEqual({ code: 0, stdout: 'leftovers: 0\n', stderr: '' });
  });

  test.each([
    ['the number listing fails', () => writeFileSync(join(stub, 'table.rc'), '1')],
    ['the argument listing fails', () => writeFileSync(join(stub, 'args.rc'), '1')],
    ['ps prints nothing', () => writeFileSync(join(stub, 'table.txt'), '')],
    ['ps prints no number row', () => writeFileSync(join(stub, 'table.txt'), 'usage: ps\n')],
    ['the argument listing is empty', () => writeFileSync(join(stub, 'args.txt'), '')],
    ['the argument listing has no row', () => writeFileSync(join(stub, 'args.txt'), 'usage\n')],
  ])('%s: exit 1 and no count', (_name, damage) => {
    setRows([{ pid: 901, args: folder }]);
    expect(listed(stubbed())).toEqual([901]);
    damage();
    const r = stubbed();
    expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 1, stdout: '' });
    expect(r.stderr).toStartWith('hc-leftovers: ps ');
  });
});

describe('hc-leftovers.sh arguments', () => {
  test.each<[string, () => string[]]>([
    ['no argument', () => []],
    ['two arguments', () => [folder, folder]],
    ['an empty path', () => ['']],
    ['a relative path', () => ['child-1']],
    ['"."', () => ['.']],
    ['a .. component', () => [`${folder}/../child-1`]],
    ['/', () => ['/']],
    ['//', () => ['//']],
    ['/.', () => ['/.']],
    ['$HOME', () => [join(root, 'home')]],
    ['$HOME with a slash', () => [`${join(root, 'home')}/`]],
    ['the folder above $HOME', () => [root]],
    ['/tmp', () => ['/tmp']],
    ['/tmp/', () => ['/tmp/']],
    ['/var/tmp', () => ['/var/tmp']],
    ['/var', () => ['/var']],
    ['$TMPDIR', () => [join(root, 'tmp')]],
    [
      'a link to $HOME',
      () => {
        symlinkSync(join(root, 'home'), join(root, 'link'));
        return [join(root, 'link')];
      },
    ],
    ['a line break', () => [`${folder}\nx`]],
    ['-h', () => ['-h']],
  ])('refused (%s): exit 2, ps never runs', (_name, args) => {
    setRows([{ pid: 11, args: folder }]);
    const r = stubbed(args());
    expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 2, stdout: '' });
    expect(r.stderr).not.toBe('');
    expect(existsSync(join(stub, 'calls.log'))).toBe(false);
  });

  test.if(DARWIN)('refused: /private/tmp is /tmp', () => {
    setRows([{ pid: 11, args: folder }]);
    expect(stubbed(['/private/tmp']).code).toBe(2);
    expect(stubbed(['/private']).code).toBe(2);
  });

  test('folders inside the refused ones are accepted', () => {
    setRows([{ pid: 11, args: 'sleep 9' }]);
    for (const path of [folder, '/tmp/omcc-none', '/var/tmp/omcc-none', join(root, 'tmp/x')]) {
      expect(listed(stubbed([path]))).toEqual([]);
    }
  });

  test('disabled: exit 8, ps never runs', () => {
    setRows([{ pid: 11, args: folder }]);
    const r = run([folder], env({ OMCUSTOM_HERDR_ORCHESTRATION: 'off' }, true));
    expect({ code: r.code, stdout: r.stdout }).toEqual({ code: 8, stdout: '' });
    expect(existsSync(join(stub, 'calls.log'))).toBe(false);
  });

  test('both trees: identical and executable', () => {
    const mirror = join(REPO_ROOT, 'templates', SCRIPT_REL);
    expect(readFileSync(mirror, 'utf-8')).toBe(readFileSync(SCRIPT, 'utf-8'));
    expect(statSync(SCRIPT).mode & 0o777).toBe(0o755);
    expect(statSync(mirror).mode & 0o777).toBe(0o755);
  });

  test('the script holds no signal call', () => {
    const code = readFileSync(SCRIPT, 'utf-8')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      .join('\n');
    expect(code).not.toMatch(/\b(kill|pkill|killpg|killall)\b|\bsignal\./);
  });
});
