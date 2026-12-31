import { afterAll, beforeAll, test as bunTest, describe, expect } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import {
  buildFakeAgy,
  installFakeAgy,
  type RunningAgy,
  startFakeAgy,
} from '../../helpers/fake-agy.js';
import { skillEnv } from '../../helpers/skill-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2119 and #2117 item 3:
//   1  agy-answer.sh answers only when the terminal's foreground program works
//      in --cwd (`hc get --json` .foreground.cwd, by device and inode; never
//      the top-level .cwd), checked again right before the key press;
//      hc-dispatch.sh warns up front when it will not match;
//   2  no program is taken from a relative or empty PATH entry or from inside
//      the delegation folder: every entry script runs with planted tools that
//      leave a marker file, and no marker may appear;
//   3  hc-detect.sh says when this project's omcustom hooks are not wired.
// HD_2119_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the version before #2119).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2119_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
const PYTHON3 = realpathSync(Bun.which('python3') ?? '/usr/bin/python3');
const SLOW_TEST_MS = 30_000;
const test = (name: string, fn: () => void | Promise<void>) => bunTest(name, fn, SLOW_TEST_MS);

// hc stub. `get` prints get.<n>.json (the last one repeats). path.log records
// the PATH that hc inherits.
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
printf '%s\\n' "$PATH" >> "$L/path.log"
case "$1" in
  ls) echo '{"terminals":[]}' ;;
  get)
    n=$(/bin/cat "$L/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$L/n"
    while [ ! -f "$L/get.$n.json" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
    /bin/cat "$L/get.$n.json" ;;
  read) /bin/cat "$L/screen.txt" ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt" ;;
  templates) echo '[]' ;;
  run) echo '{"address":"t9","first_message":{"sent":true}}' ;;
  send) echo '{"turn":0,"status":"idle"}' ;;
esac
exit 0
`;

const TOOL_SCREEN = [
  '╭────────────────────────────╮',
  '│ Grant requested permission?',
  '│ tool:update_steps',
  '│ › 1. Yes',
  "│   2. Yes, and don't ask again for this conversation",
  '╰────────────────────────────╯',
].join('\n');

interface Lab {
  /** HOME and everything else of one test; not a git repository. */
  dir: string;
  /** The delegation folder: <lab>/repo/work inside the git root <lab>/repo. */
  repo: string;
  work: string;
  /** A trusted folder outside the repository, holding `hc` (the stub). */
  bin: string;
  /** A trusted folder outside the repository, holding a python3 link. */
  py: string;
  /** Marker files left by planted programs. */
  ran: string;
}

let root = '';
let labN = 0;
let pinnedAgy = '';
let agy: RunningAgy;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2119-')));
  pinnedAgy = installFakeAgy(buildFakeAgy(root), join(root, 'agy-bin'), join(root, 'agy.log'));
  agy = startFakeAgy(pinnedAgy);
});

afterAll(() => {
  agy?.stop();
  if (root) rmSync(root, { recursive: true, force: true });
});

function executable(path: string, body: string): string {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
  return path;
}

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const lab: Lab = {
    dir,
    repo: join(dir, 'repo'),
    work: join(dir, 'repo', 'work'),
    bin: join(dir, 'bin'),
    py: join(dir, 'py'),
    ran: join(dir, 'ran'),
  };
  for (const d of [lab.work, join(lab.repo, '.git'), lab.bin, lab.py, lab.ran]) {
    mkdirSync(d, { recursive: true, mode: 0o755 });
    chmodSync(d, 0o755);
  }
  mkdirSync(join(dir, 'state'), { mode: 0o700 });
  symlinkSync(PYTHON3, join(lab.py, 'python3'));
  executable(join(lab.bin, 'hc'), STUB);
  writeFileSync(join(dir, 'screen.txt'), TOOL_SCREEN);
  return lab;
}

/** One `hc get --json` answer of a blocked agy terminal. */
function getAnswer(foreground: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return JSON.stringify({
    address: 't2',
    state: 'live',
    turn: 0,
    status: { state: 'blocked', app: 'antigravity' },
    foreground: { name: 'antigravity', argv: ['agy'], pid: agy.pid, ...foreground },
    ...extra,
  });
}

function setGets(lab: Lab, ...answers: string[]): void {
  answers.forEach((a, i) => {
    writeFileSync(join(lab.dir, `get.${i + 1}.json`), a);
  });
}

const labFile = (lab: Lab, name: string): string =>
  existsSync(join(lab.dir, name)) ? readFileSync(join(lab.dir, name), 'utf8') : '';

async function run(
  lab: Lab,
  script: string,
  args: string[],
  extra: Record<string, string> = {},
  cwd = lab.work
) {
  const env: Record<string, string> = {
    ...skillEnv(),
    PATH: `${lab.bin}:${lab.py}:/usr/bin:/bin`,
    HOME: lab.dir,
    CODEX_HOME: join(lab.dir, 'codex-home'),
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: join(lab.dir, 'state'),
    HC_TERMINAL_ID: 'tSELF',
    HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
    HERDR_DELEGATE_CONFIRM_SECONDS: '0',
    ...extra,
  };
  const proc = Bun.spawn([join(SCRIPTS, script), ...args], {
    cwd,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 15_000,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

function brief(lab: Lab): string {
  const p = join(lab.dir, 'brief.md');
  writeFileSync(
    p,
    `## Resource isolation\nResult file: \`${join(lab.dir, 'out', 'r.md')}\`\n## Report back\nwrite it\n`
  );
  return p;
}

describe("agy-answer.sh compares the terminal's real cwd (#2119 1)", () => {
  const ON = () => ({ OMCUSTOM_HERDR_AGY_AUTOALLOW: '1', AGY_BIN: pinnedAgy });
  const answer = (lab: Lab, cwd = lab.work) =>
    run(lab, 'agy-answer.sh', ['t2', '--cwd', cwd], ON());

  test('positive: the same directory is answered once', async () => {
    const lab = newLab();
    setGets(lab, getAnswer({ cwd: lab.work }));
    // The stub never leaves `blocked`: pressed once, then "still blocked" (exit 5).
    await answer(lab);
    expect(labFile(lab, 'keys.txt')).toBe('keys t2 enter\n');
  });

  test('positive: a symlinked spelling on either side is the same directory', async () => {
    const lab = newLab();
    const alias = join(lab.dir, 'alias');
    symlinkSync(lab.work, alias);
    setGets(lab, getAnswer({ cwd: alias }));
    await answer(lab);
    expect(labFile(lab, 'keys.txt')).toBe('keys t2 enter\n');
    setGets(lab, getAnswer({ cwd: lab.work }));
    await answer(lab, alias);
    expect(labFile(lab, 'keys.txt')).toBe('keys t2 enter\nkeys t2 enter\n');
  });

  test('negative: different, missing, empty, relative or unreadable gets no key (exit 5)', async () => {
    const cases: Array<[string, (lab: Lab) => string, RegExp]> = [
      ['another folder', (l) => getAnswer({ cwd: l.bin }), /the terminal works in \S+\/bin, not/],
      ['the parent', (l) => getAnswer({ cwd: l.repo }), /the terminal works in \S+\/repo, not/],
      ['a subfolder', (l) => getAnswer({ cwd: join(l.work, 'sub') }), /works in \S+\/sub, not/],
      ['$HOME', (l) => getAnswer({ cwd: l.dir }), /the terminal works in /],
      ['missing', () => getAnswer({}), /no working directory of the foreground program/],
      ['empty', () => getAnswer({ cwd: '' }), /no working directory of the foreground program/],
      ['a number', () => getAnswer({ cwd: 7 }), /no working directory of the foreground program/],
      ['relative', () => getAnswer({ cwd: '.' }), /is not an absolute path/],
      ['gone', (l) => getAnswer({ cwd: join(l.dir, 'no') }), /could not be inspected/],
      ['a NUL', (l) => getAnswer({ cwd: `${l.work}\0` }), /could not be inspected/],
      ['a file', (l) => getAnswer({ cwd: join(l.dir, 'screen.txt') }), /is not a directory/],
      // The top-level .cwd can be stale, so it never stands in.
      ['only .cwd', (l) => getAnswer({}, { cwd: l.work }), /no working directory/],
    ];
    await Promise.all(
      cases.map(async ([name, json, reason]) => {
        const lab = newLab();
        mkdirSync(join(lab.work, 'sub'));
        setGets(lab, json(lab));
        const r = await answer(lab);
        expect({ name, code: r.code, keys: labFile(lab, 'keys.txt') }).toEqual({
          name,
          code: 5,
          keys: '',
        });
        expect(r.stdout).toMatch(/^not-answered .*nothing is auto-answered$/m);
        expect(r.stdout).toMatch(reason);
        // Refused before the screen is even read.
        expect(labFile(lab, 'calls.log')).toBe('get --json t2\n');
      })
    );
  });

  test('negative: a cwd that changed between classifying and pressing gets no key', async () => {
    const lab = newLab();
    setGets(lab, getAnswer({ cwd: lab.work }), getAnswer({ cwd: lab.dir }));
    const r = await answer(lab);
    expect(labFile(lab, 'keys.txt')).toBe('');
    expect(r.code).toBe(5);
    expect(r.stdout).toMatch(/the terminal works in .* right before pressing/);
  });

  test('hc-dispatch.sh warns, and still sends, when auto-answer can never happen', async () => {
    const idle = { status: { state: 'idle', app: 'antigravity' } };
    const dispatch = async (cwd: (l: Lab) => string, env: Record<string, string>) => {
      const lab = newLab();
      setGets(lab, getAnswer({ cwd: cwd(lab) }, idle));
      const r = await run(lab, 'hc-dispatch.sh', ['--no-watch', 't2', brief(lab)], env);
      expect(r.code).toBe(0);
      expect(labFile(lab, 'calls.log')).toMatch(/^send /m);
      return r.stderr;
    };
    const warning = /WARNING agy auto-answer will not happen for t2: the terminal works in/;
    expect(await dispatch((l) => l.repo, ON())).toMatch(warning);
    expect(await dispatch((l) => l.work, ON())).not.toMatch(/auto-answer will not happen/);
    expect(await dispatch((l) => l.repo, {})).not.toMatch(/auto-answer will not happen/);
  });
});

/** Every program the scripts start by name, plus likely ones. */
const TOOLS = (
  'python3 python3.13 python3.12 python3.11 hc herdr-core agy bash sh env dirname basename ' +
  'readlink stat ls id tr sed awk grep head tail cat cut sort wc mkdir rm date sleep find getconf ' +
  'pgrep ps jq perl git uv sha256sum shasum'
).split(' ');

/** Plants marker programs in `dir`; returns `entry`, the PATH entry that names it. */
function plant(lab: Lab, dir: string, names = TOOLS, entry = dir): string {
  mkdirSync(dir, { recursive: true });
  for (const n of names) executable(join(dir, n), `#!/bin/sh\n: > "${lab.ran}/${n}"\nexit 0\n`);
  return entry;
}

/** Runs every entry script far enough to use its tools; returns name -> result. */
async function runAll(lab: Lab, path: string, extra: Record<string, string> = {}, cwd = lab.work) {
  const settings = join(lab.dir, '.gemini', 'antigravity-cli', 'settings.json');
  mkdirSync(join(settings, '..'), { recursive: true });
  writeFileSync(settings, '{}');
  setGets(lab, getAnswer({ cwd: lab.work }));
  const env = {
    PATH: path,
    OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
    OMCUSTOM_HERDR_AGY_PERSIST: '1', // agy-allow.sh writes only with both
    ...extra,
  };
  const no = 'herdr-delegate-2119-no-such-process';
  const calls: Array<[string, string[]]> = [
    ['hc-detect.sh', ['--codex', '--cwd', lab.work]],
    ['hc-launch.sh', ['--name', 'a1', '--cwd', lab.work, '--no-report', brief(lab), 'claude']],
    ['hc-dispatch.sh', ['--no-watch', 't2', brief(lab)]],
    ['hc-watch.sh', ['t2', '--cwd', lab.work]],
    ['hc-report.sh', ['--token', 'a'.repeat(32), '/abs/r.md', 'ok']],
    ['agy-answer.sh', ['t2', '--cwd', lab.work]],
    ['agy-allow.sh', []],
  ];
  const results = await Promise.all(
    calls.map(([s, a]) => run(lab, s, a, { ...env, HERDR_DELEGATE_AGY_PROCESS: no }, cwd))
  );
  return Object.fromEntries(calls.map(([s], i) => [s, results[i]])) as Record<
    string,
    { code: number; stdout: string; stderr: string }
  >;
}

/** Runs every script with `path`: no planted program may run, and all still work. */
async function expectNothingRuns(lab: Lab, path: string, cwd = lab.work): Promise<void> {
  const r = await runAll(lab, path, {}, cwd);
  expect(readdirSync(lab.ran)).toEqual([]);
  const codes = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v.code]));
  expect(codes).toEqual({
    'hc-detect.sh': 0,
    'hc-launch.sh': 0,
    'hc-dispatch.sh': 1, // blocked terminal
    'hc-watch.sh': 5,
    'hc-report.sh': 1, // no mapping for the token
    'agy-answer.sh': 5, // no agy outside the project
    'agy-allow.sh': 0,
  });
  expect(r['hc-detect.sh']?.stdout).toContain(`active (hc: ${lab.bin}/hc;`);
  expect(r['agy-answer.sh']?.stdout).toContain('no pinned agy executable');
  // hc itself inherits only absolute entries outside the project.
  for (const e of labFile(lab, 'path.log').trim().split(/[:\n]/)) {
    expect(e).toStartWith('/');
    expect(`${realpathSync(e)}/`).not.toStartWith(`${lab.repo}/`);
  }
}

describe('no program from an unsafe PATH entry runs (#2119 2)', () => {
  const variants: Array<[string, (lab: Lab) => string]> = [
    ['`.`', (l) => plant(l, l.work, TOOLS, '.')],
    ['an empty first entry', (l) => plant(l, l.work, TOOLS, '')],
    ['a relative folder', (l) => plant(l, join(l.work, 'tools'), TOOLS, 'tools')],
    ['`..`-relative', (l) => plant(l, join(l.repo, 'tools'), TOOLS, '../tools')],
    ['absolute, inside the cwd', (l) => plant(l, join(l.work, 'tools'))],
    ['absolute, the cwd itself with a slash', (l) => `${plant(l, l.work)}/`],
    ['absolute, inside the git root', (l) => plant(l, join(l.repo, 'node_modules', '.bin'))],
    [
      'an outside symlink into the cwd',
      (l) => {
        symlinkSync(plant(l, join(l.work, 'tools')), join(l.dir, 'link'));
        return join(l.dir, 'link');
      },
    ],
    [
      'an in-project symlink that leaves it',
      (l) => {
        symlinkSync(plant(l, join(l.dir, 'elsewhere')), join(l.work, 'link'));
        return join(l.work, 'link');
      },
    ],
    [
      'a folder reached through a link in the project',
      (l) => {
        // <lab>/a -> <work>/b -> <lab>/elsewhere: a child can retarget the middle.
        plant(l, join(l.dir, 'elsewhere', 'tools'));
        symlinkSync(join(l.dir, 'elsewhere'), join(l.work, 'b'));
        symlinkSync(join(l.work, 'b'), join(l.dir, 'a'));
        return join(l.dir, 'a', 'tools');
      },
    ],
    [
      'a path that leaves and re-enters with `..`',
      (l) => plant(l, join(l.work, 'tools'), TOOLS, `${l.bin}/../repo/work/tools`),
    ],
  ];
  for (const [name, entry] of variants) {
    test(`planted tools in ${name}: no marker, and the scripts still work`, async () => {
      const lab = newLab();
      await expectNothingRuns(lab, `${entry(lab)}:${lab.bin}:${lab.py}:/usr/bin:/bin`);
    });
  }

  test('a tool planted in --cwd is not run when the caller is somewhere else', async () => {
    const lab = newLab();
    const other = join(lab.dir, 'other');
    mkdirSync(other);
    const path = `${plant(lab, join(lab.work, 'tools'))}:${lab.bin}:${lab.py}:/usr/bin:/bin`;
    const env = { PATH: path };
    const r = await run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], env, other);
    expect(r.code).toBe(0);
    const w = await run(lab, 'hc-watch.sh', ['--results-only', '/no'], env);
    expect(w.code).toBe(0);
    expect(readdirSync(lab.ran)).toEqual([]);
  });

  test('hc: a link from outside into the project is skipped, the next one is used', async () => {
    const lab = newLab();
    plant(lab, join(lab.work, 'target'), ['hc']);
    const mine = join(lab.dir, 'mine');
    mkdirSync(mine);
    symlinkSync(join(lab.work, 'target', 'hc'), join(mine, 'hc'));
    const ok = await run(lab, 'hc-detect.sh', [], {
      PATH: `${mine}:${lab.bin}:${lab.py}:/usr/bin:/bin`,
    });
    expect(ok.stdout).toContain(`active (hc: ${lab.bin}/hc;`);
    const none = await run(lab, 'hc-detect.sh', [], { PATH: `${mine}:${lab.py}:/usr/bin:/bin` });
    expect(none.code).toBe(1);
    expect(none.stdout).toMatch(
      /inactive \(herdr CLI not found.*skipped: hc \(inside the delegation cwd or its git root\)\)/
    );
    // A relative HC would be looked up in the cwd as well.
    const rel = await run(lab, 'hc-detect.sh', [], { HC: 'target/hc' });
    expect(rel.stdout).toMatch(/inactive \(herdr CLI not found.*HC is not an absolute path\)/);
    expect(readdirSync(lab.ran)).toEqual([]);
  });
});

describe('the git directory of the delegation folder is protected too (#2119, review F-1)', () => {
  /** Turns <repo>/work into its own checkout whose `.git` is a file with `text`. */
  function pointerLab(text: (lab: Lab) => string): Lab {
    const lab = newLab();
    rmSync(join(lab.repo, '.git'), { recursive: true });
    writeFileSync(join(lab.work, '.git'), text(lab));
    return lab;
  }
  function files(dir: string, contents: Record<string, string>): string {
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(contents)) writeFileSync(join(dir, name), text);
    return dir;
  }
  /** What `git worktree add` writes: <lab>/main/.git and its worktrees/w1. */
  function linkedLab(): { lab: Lab; common: string; admin: string } {
    const lab = pointerLab((l) => `gitdir: ${l.dir}/main/.git/worktrees/w1\n`);
    const common = files(join(lab.dir, 'main', '.git'), { HEAD: 'ref: refs/heads/main\n' });
    mkdirSync(join(common, 'objects'));
    const admin = files(join(common, 'worktrees', 'w1'), {
      HEAD: 'ref: refs/heads/w1\n',
      commondir: '../..\n',
      gitdir: `${lab.work}/.git\n`,
    });
    return { lab, common, admin };
  }
  const withTools = (lab: Lab, entry: string) => `${entry}:${lab.bin}:${lab.py}:/usr/bin:/bin`;
  // A caller elsewhere, for the scripts that take --cwd.
  async function fromOutside(lab: Lab, path: string): Promise<void> {
    const out = join(lab.dir, 'outside');
    mkdirSync(out, { recursive: true });
    const r = await run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], { PATH: path }, out);
    expect(r.stdout).toContain(`active (hc: ${lab.bin}/hc;`);
    expect(readdirSync(lab.ran)).toEqual([]);
  }

  test('linked worktree: its own and the common git directory, from inside and outside', async () => {
    const places: Array<(l: ReturnType<typeof linkedLab>) => string> = [
      (l) => plant(l.lab, l.admin),
      (l) => plant(l.lab, join(l.common, 'hooks')),
      (l) => plant(l.lab, l.common),
      (l) => {
        symlinkSync(plant(l.lab, join(l.common, 'x')), join(l.lab.dir, 'link'));
        return join(l.lab.dir, 'link');
      },
    ];
    for (const place of places) {
      const l = linkedLab();
      const path = withTools(l.lab, place(l));
      await expectNothingRuns(l.lab, path);
      await fromOutside(l.lab, path);
    }
  });

  test('a forged pointer cannot take the real git directory out', async () => {
    const forge = [
      // A complete, consistent worktree of a repository the child made itself.
      (l: ReturnType<typeof linkedLab>) => {
        const fake = join(l.lab.work, 'fake', '.git', 'worktrees', 'w1');
        files(fake, { HEAD: 'x\n', commondir: '../..\n', gitdir: `${l.lab.work}/.git\n` });
        writeFileSync(join(l.lab.work, '.git'), `gitdir: ${fake}\n`);
      },
      (l: ReturnType<typeof linkedLab>) => rmSync(join(l.admin, 'commondir')),
      (l: ReturnType<typeof linkedLab>) => {
        writeFileSync(join(l.admin, 'commondir'), `${l.lab.work}\n`);
        rmSync(join(l.common, 'HEAD'));
      },
      (l: ReturnType<typeof linkedLab>) => {
        rmSync(join(l.lab.work, '.git'));
        mkdirSync(join(l.lab.work, '.git'));
      },
    ];
    for (const f of forge) {
      const l = linkedLab();
      f(l);
      const entries = `${plant(l.lab, join(l.common, 'hooks'))}:${plant(l.lab, l.admin)}`;
      await expectNothingRuns(l.lab, withTools(l.lab, entries));
      await fromOutside(l.lab, withTools(l.lab, entries));
    }
  });

  test('a git directory under any name: followed by the pointers, not by its name', async () => {
    // No HEAD or objects here, so only the pointer files can say what these folders are.
    const separate = pointerLab(() => 'gitdir: ../../store\n');
    files(join(separate.dir, 'store'), {});
    const tools = plant(separate, join(separate.dir, 'store', 'tools'));
    await expectNothingRuns(separate, withTools(separate, tools));

    const named = pointerLab((l) => `gitdir: ${l.dir}/bare/worktrees/w1\n`);
    files(join(named.dir, 'bare', 'worktrees', 'w1'), { commondir: '../..\n' });
    const common = plant(named, join(named.dir, 'bare', 'tools'));
    await expectNothingRuns(named, withTools(named, common));

    const linked = newLab();
    rmSync(join(linked.repo, '.git'), { recursive: true });
    files(join(linked.dir, 'store'), {});
    symlinkSync(join(linked.dir, 'store'), join(linked.work, '.git'));
    const inside = plant(linked, join(linked.dir, 'store', 'tools'));
    await expectNothingRuns(linked, withTools(linked, inside));

    // By content: a git directory that no pointer names.
    const other = newLab();
    files(join(other.dir, 'mirror'), { HEAD: 'ref: refs/heads/main\n' });
    mkdirSync(join(other.dir, 'mirror', 'objects'));
    await expectNothingRuns(other, withTools(other, plant(other, join(other.dir, 'mirror', 'b'))));
  });

  test('a `.git` the child made below does not hide the checkout around it (third review, H-1)', async () => {
    const nested: Array<(work: string) => void> = [
      (work) => mkdirSync(join(work, '.git')),
      (work) => files(join(work, '.git'), { HEAD: 'ref: refs/heads/main\n' }),
      (work) => symlinkSync('../x', join(work, '.git')),
      (work) => {
        files(join(work, 'own'), { HEAD: 'x\n' });
        writeFileSync(join(work, '.git'), 'gitdir: own\n');
      },
    ];
    for (const make of nested) {
      const lab = newLab();
      mkdirSync(join(lab.repo, 'x'));
      make(lab.work);
      const path = withTools(lab, plant(lab, join(lab.repo, 'tools')));
      await expectNothingRuns(lab, path);
      await fromOutside(lab, path);
    }
    // An outer checkout whose `.git` is a file is followed as well.
    const lab = newLab();
    rmSync(join(lab.repo, '.git'), { recursive: true });
    files(join(lab.dir, 'store'), {});
    writeFileSync(join(lab.repo, '.git'), 'gitdir: ../store\n');
    mkdirSync(join(lab.work, '.git'));
    await fromOutside(lab, withTools(lab, plant(lab, join(lab.dir, 'store', 'tools'))));
  });

  test('a relative $HOME does not hang the lookup', async () => {
    const r = await run(newLab(), 'hc-detect.sh', [], { HOME: 'home' });
    expect(r.stdout).toContain('active (hc: ');
  });

  test('a folder counts as linked-worktree metadata by its files, not by its path (N-4)', async () => {
    // [where HOME's repository keeps .git, what else makes the path look like <common>/worktrees/<id>]
    const cases: Array<(l: Lab) => string> = [
      (l) => {
        const cwd = join(l.dir, 'worktrees');
        files(join(cwd, '.git'), { HEAD: 'ref: refs/heads/main\n', commondir: `${l.dir}\n` });
        mkdirSync(join(cwd, '.git', 'objects'));
        return cwd;
      },
      (l) => {
        // --separate-git-dir ~/worktrees/x: no commondir file.
        files(join(l.dir, 'worktrees', 'x'), { HEAD: 'ref: refs/heads/main\n' });
        files(join(l.dir, 'p'), { '.git': `gitdir: ${l.dir}/worktrees/x\n` });
        return join(l.dir, 'p');
      },
      (l) => {
        // A commondir that names a folder which does not hold this worktree.
        files(join(l.dir, 'store'), { HEAD: 'x\n', commondir: `${l.bin}\n` });
        files(join(l.dir, 'p'), { '.git': `gitdir: ${l.dir}/store\n` });
        return join(l.dir, 'p');
      },
      (l) => {
        // Even complete evidence never protects $HOME as a whole.
        const admin = files(join(l.dir, 'worktrees', 'w1'), { HEAD: 'x\n', commondir: '../..\n' });
        files(join(l.dir, 'p'), { '.git': `gitdir: ${admin}\n` });
        return join(l.dir, 'p');
      },
    ];
    for (const make of cases) {
      const lab = newLab(); // HOME is lab.dir, hc is below it
      const r = await run(lab, 'hc-detect.sh', [], {}, make(lab));
      expect(r.stdout).toContain(`active (hc: ${lab.bin}/hc;`);
    }
  });

  test('$HOME kept in git: its programs stay usable, its git directory does not', async () => {
    const lab = newLab(); // HOME is lab.dir
    rmSync(join(lab.repo, '.git'), { recursive: true });
    const git = files(join(lab.dir, '.git'), { HEAD: 'ref: refs/heads/main\n' });
    mkdirSync(join(git, 'objects'));
    await expectNothingRuns(lab, withTools(lab, plant(lab, join(git, 'hooks'))));
    // The search for `.git` ends below $HOME: a broken one there blocks nothing.
    const broken = newLab();
    rmSync(join(broken.repo, '.git'), { recursive: true });
    writeFileSync(join(broken.dir, '.git'), 'gitdir: none\n');
    expect((await run(broken, 'hc-detect.sh', [])).stdout).toContain('active (hc: ');
    // The home folder itself as --cwd: everything below it is refused.
    const r = await run(lab, 'hc-detect.sh', [], {}, lab.dir);
    expect(r.stdout).toMatch(/inactive \(herdr CLI not found.*skipped: hc \(inside the delegation/);
  });

  test('a pointer that cannot be followed refuses every lookup, without hanging', async () => {
    const cases: Array<[string, (lab: Lab) => void]> = [
      ['a FIFO', (l) => void Bun.spawnSync(['/usr/bin/mkfifo', join(l.work, '.git')])],
      ['empty', (l) => writeFileSync(join(l.work, '.git'), '')],
      ['no gitdir', (l) => writeFileSync(join(l.work, '.git'), 'hello\n')],
      ['gone', (l) => writeFileSync(join(l.work, '.git'), `gitdir: ${l.dir}/none\n`)],
      ['NUL', (l) => writeFileSync(join(l.work, '.git'), `gitdir: ${l.bin}\0x\n`)],
      ['long', (l) => writeFileSync(join(l.work, '.git'), `gitdir: ${'/'.repeat(5000)}bin\n`)],
      ['a dangling link', (l) => symlinkSync(join(l.dir, 'none'), join(l.work, '.git'))],
      [
        'a FIFO as commondir',
        (l) => {
          files(join(l.dir, 'store'), {});
          Bun.spawnSync(['/usr/bin/mkfifo', join(l.dir, 'store', 'commondir')]);
          writeFileSync(join(l.work, '.git'), `gitdir: ${l.dir}/store\n`);
        },
      ],
    ];
    await Promise.all(
      cases.map(async ([name, make]) => {
        const lab = newLab();
        rmSync(join(lab.repo, '.git'), { recursive: true });
        make(lab);
        const t0 = Date.now();
        const env = { PATH: withTools(lab, plant(lab, join(lab.dir, 'trusted-looking'), ['x'])) };
        const r = await run(lab, 'hc-detect.sh', [], env);
        expect({ name, code: r.code }).toEqual({ name, code: 1 });
        // NUL: bash 3.2 reads up to it, so the folder named so far is protected instead.
        const why =
          name === 'NUL'
            ? /^herdr-delegate: inactive \(herdr CLI not found/
            : /^herdr-delegate: inactive \(.*delegation folder could not be followed/;
        expect(r.stdout).toMatch(why);
        expect(Date.now() - t0).toBeLessThan(10_000);
        expect(labFile(lab, 'calls.log')).toBe('');
      })
    );
  });
});

test('every script ends with 8 and does nothing when herdr-delegate is switched off', async () => {
  const lab = newLab();
  const settings = join(lab.dir, '.gemini', 'antigravity-cli', 'settings.json');
  mkdirSync(join(settings, '..'), { recursive: true });
  writeFileSync(settings, '{}');
  const off = {
    OMCUSTOM_HERDR_ORCHESTRATION: 'off',
    OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
    OMCUSTOM_HERDR_AGY_PERSIST: '1',
    HERDR_DELEGATE_AGY_PROCESS: 'herdr-delegate-2119-no-such-process',
  };
  const calls: Array<[string, string[]]> = [
    ['hc-detect.sh', []],
    ['hc-launch.sh', ['--name', 'a1', '--no-report', brief(lab), 'claude']],
    ['hc-dispatch.sh', ['t2', brief(lab)]],
    ['hc-watch.sh', ['t2']],
    ['hc-report.sh', ['--token', 'a'.repeat(32), '/abs/r.md', 'ok']],
    ['agy-answer.sh', ['t2', '--cwd', lab.work]],
    ['agy-allow.sh', []],
    ['agy-allow.sh', ['--check']],
    ['agy-allow.sh', ['--list-tools']],
    ['hc-leftovers.sh', [lab.work]],
  ];
  expect(new Set(calls.map(([script]) => script))).toEqual(
    new Set(readdirSync(SCRIPTS).filter((n) => n.endsWith('.sh') && n !== 'hc-lib.sh'))
  );
  for (const [script, args] of calls) {
    const r = await run(lab, script, args, off);
    expect({ script, args, code: r.code }).toEqual({ script, args, code: 8 });
  }
  expect(readFileSync(settings, 'utf8')).toBe('{}');
  expect(readdirSync(join(settings, '..'))).toEqual(['settings.json']);
  expect(labFile(lab, 'calls.log')).toBe('');
});

describe('names and numbers are checked the same way in every locale', () => {
  // Where the locale is not installed, bash uses C: these hold there without the fix too.
  const locales = [{ LC_ALL: 'C' }, { LC_ALL: 'en_US.UTF-8' }, { LC_ALL: 'ko_KR.UTF-8' }];
  /** What bash itself says at its start: nothing, or one warning when the locale is not there. */
  const bashSays = (env: Record<string, string>): string => {
    const said = Bun.spawnSync(['/bin/bash', '-c', ':'], { env }).stderr.toString();
    expect(said).toMatch(/^(\/bin\/bash: warning: setlocale: LC_ALL: cannot change locale .*\n)?$/);
    return said;
  };

  test('accented letters, a Roman numeral sign and capital hex digits are refused', async () => {
    const lab = newLab();
    // A copy of the skill in a folder whose name the report command cannot carry.
    const copy = join(lab.dir, 'é', 'skills', 'herdr-delegate', 'scripts');
    cpSync(SCRIPTS, copy, { recursive: true });
    const cases: Array<[string, string[], number, RegExp]> = [
      ['agy-allow.sh', ['--list-tools', 'é'], 2, /invalid tool name: é/],
      ['agy-allow.sh', ['--list-tools', ''], 2, /invalid tool name: $/m],
      ['hc-watch.sh', ['té'], 2, /invalid terminal name/],
      ['hc-watch.sh', ['t2', '--max-minutes', '\u2185'], 2, /must be non-negative integers/],
      ['agy-answer.sh', ['té', '--cwd', lab.work], 2, /invalid terminal name/],
      ['hc-dispatch.sh', ['té', brief(lab)], 2, /invalid terminal name/],
      ['hc-report.sh', ['--token', 'A'.repeat(32), '/r.md', 'x'], 2, /invalid token/],
      ['hc-report.sh', ['--token', 'é'.repeat(32), '/r.md', 'x'], 2, /invalid token/],
      [
        'hc-launch.sh',
        ['--name', 'a1', '--no-report', brief(lab), 'claude', '--model', 'é'],
        1,
        /not a valid model id/,
      ],
      [
        relative(SCRIPTS, join(copy, 'hc-launch.sh')),
        ['--name', 'a1', brief(lab), 'claude'],
        1,
        /hc-report\.sh is missing or its path has unsupported characters/,
      ],
    ];
    for (const locale of locales) {
      for (const [script, args, code, why] of cases) {
        const r = await run(lab, script, args, locale);
        expect({ locale, script, args, code: r.code }).toEqual({ locale, script, args, code });
        expect(r.stderr).toMatch(why);
      }
      expect(labFile(lab, 'calls.log')).not.toMatch(/^(run|send|keys|wait) /m);
      const fine = ['aZ09_.-', 'update_steps'];
      const ok = await run(lab, 'agy-allow.sh', ['--list-tools', ...fine], locale);
      expect({ code: ok.code, out: ok.stdout }).toEqual({
        code: 0,
        out: 'update_steps\nmanage_task\nask_question\naZ09_.-\n',
      });
    }
  });

  test('lower case: A to Z only, not the Turkish dotted I or the Kelvin sign', () => {
    const code = '. "$1/hc-lib.sh"; hd_lower "$2"';
    for (const locale of locales) {
      const text = 'OFF aZ \u0130 \u212a É';
      const p = Bun.spawnSync(['/bin/bash', '-c', code, 'x', SCRIPTS, text], {
        env: { PATH: '/usr/bin:/bin', HOME: '/', ...locale },
      });
      expect(p.stdout.toString()).toBe('off az \u0130 \u212a É');
    }
  });

  test('a message shows every character that is not printable as its code point', () => {
    const code = '. "$1/hc-lib.sh"; echo "$2"; echo; echo "-n $3"';
    const text = '한글 é a\u202eb\u200dc\u3000d\ufe0f\u{e0001}\tx\n둘';
    for (const locale of locales) {
      const env = { PATH: '/usr/bin:/bin', HOME: '/', ...locale };
      const p = Bun.spawnSync(['/bin/bash', '-c', code, 'x', SCRIPTS, text, 'plain'], { env });
      expect(p.stdout.toString()).toBe(
        '한글 é a\\u202eb\\u200dc\\u3000d\ufe0f\\U000e0001\\u0009x\n둘\n\n-n plain\n'
      );
      expect(p.stderr.toString()).toBe(bashSays(env));
    }
  });

  test('a locale that is installed nowhere: no script adds a warning to that of bash', async () => {
    const lab = newLab();
    const results = await runAll(lab, `${lab.bin}:${lab.py}:/usr/bin:/bin`, {
      LC_ALL: 'xx_XX.UTF-8',
    });
    for (const [script, { stderr }] of Object.entries(results)) {
      // The start of a bash has no line number; a script's own assignment has one.
      const own = stderr.split('\n').filter((l) => /: line \d+: .*setlocale/.test(l));
      expect({ script, own }).toEqual({ script, own: [] });
    }
  });

  test('no script has a [!...] range of its own: hd_only does it', () => {
    const own = readdirSync(SCRIPTS)
      .filter((name) => name.endsWith('.sh'))
      .flatMap((name) =>
        readFileSync(join(SCRIPTS, name), 'utf8')
          .split('\n')
          // `[!` is a shell pattern; the ranges of Python ([^) go by code point.
          .filter((l) => /^[^#]*\[!\S*[A-Za-z0-9]-[A-Za-z0-9]/.test(l))
          .map((l) => `${name}: ${l.trim()}`)
      );
    expect(own).toEqual([]);
  });
});

describe('a delegation folder that the shell would turn into another one (third review, H-2)', () => {
  const calls = (lab: Lab, cwd: string[]): Array<[string, string[]]> => [
    ['hc-detect.sh', cwd],
    ['hc-launch.sh', ['--name', 'a1', ...cwd, '--no-report', brief(lab), 'claude']],
    ['hc-watch.sh', ['t2', ...cwd]],
    ['agy-answer.sh', ['t2', ...cwd]],
  ];
  const on = { OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };

  test('--cwd with a control character, or a link to such a folder: exit 2, nothing started', async () => {
    const lab = newLab();
    for (const name of ['plain', 'plain\n', 'a\nb', 'a\tb']) mkdirSync(join(lab.dir, name));
    symlinkSync(join(lab.dir, 'plain\n'), join(lab.dir, 'alias'));
    for (const name of ['plain\n', 'a\nb', 'a\tb', 'none\n', 'alias']) {
      for (const [script, args] of calls(lab, ['--cwd', join(lab.dir, name)])) {
        const r = await run(lab, script, args, on);
        expect({ script, name, code: r.code }).toEqual({ script, name, code: 2 });
        expect(r.stderr).toMatch(/--cwd (holds a control character|does not lead to one folder)/);
      }
    }
    expect(labFile(lab, 'calls.log')).toBe('');
    const ok = await run(lab, 'hc-detect.sh', ['--cwd', join(lab.dir, 'plain')]);
    expect(ok.code).toBe(0);
  });

  test('the answer is the same in every locale: C1 (U+0080 to U+009F) refused, others not', async () => {
    const lab = newLab();
    const refused = ['a\u0080b', 'a\u0085b', 'a\u009fb', 'a\u007fb'];
    // Their UTF-8 bytes hold 0x80 to 0x9f as well, and 0xc2 is the lead byte of U+00A0.
    const fine = ['한글 폴더', 'é'.normalize('NFD'), 'a\u00a0b', 'a\u2005b', 'Â©'];
    for (const name of [...refused, ...fine]) mkdirSync(join(lab.dir, name));
    const locales = [{}, { LC_ALL: 'C' }, { LC_ALL: 'en_US.UTF-8' }, { LC_ALL: 'C.UTF-8' }];
    for (const locale of locales) {
      const env = { LANG: '', LC_CTYPE: '', LC_ALL: '', ...locale };
      for (const name of [...refused, ...fine]) {
        const cwd = join(lab.dir, name);
        const code = refused.includes(name) ? 2 : 0;
        const given = await run(lab, 'hc-detect.sh', ['--cwd', cwd], env);
        const standing = await run(lab, 'hc-detect.sh', [], env, cwd);
        expect({ locale, name, codes: [given.code, standing.code] }).toEqual({
          locale,
          name,
          codes: [code, code],
        });
      }
    }
  });

  test('the current directory as the default is checked the same way', async () => {
    const lab = newLab();
    const cwd = join(lab.dir, 'plain\n');
    for (const d of [cwd, join(lab.dir, 'plain')]) mkdirSync(d);
    const dispatch: [string, string[]] = ['hc-dispatch.sh', ['--no-watch', 't2', brief(lab)]];
    setGets(lab, getAnswer({ cwd }, { status: { state: 'idle', app: 'antigravity' } }));
    for (const [script, args] of [...calls(lab, []).slice(0, 2), dispatch]) {
      const r = await run(lab, script, args, on, cwd);
      expect({ script, code: r.code }).toEqual({ script, code: 2 });
    }
    expect(labFile(lab, 'calls.log')).not.toMatch(/^(run|send|keys)/m);
  });
});

describe('the one python3 of the skill (#2119 2)', () => {
  /** A working python3 that leaves the marker `<name>`. */
  function wrapper(lab: Lab, dir: string, name: string): string {
    mkdirSync(dir, { recursive: true, mode: 0o755 });
    chmodSync(dir, 0o755);
    executable(
      join(dir, 'python3'),
      `#!/bin/sh\n: > "${lab.ran}/${name}"\nexec "${PYTHON3}" "$@"\n`
    );
    return dir;
  }
  const detect = (lab: Lab, ...dirs: string[]) =>
    run(lab, 'hc-detect.sh', ['--codex'], {
      PATH: [...dirs, lab.bin, lab.py, '/usr/bin', '/bin'].join(':'),
    });

  test('a group- or world-writable folder or file is skipped; the next python3 is used', async () => {
    const lab = newLab();
    const gwDir = wrapper(lab, join(lab.dir, 'gw-dir'), 'gw-dir');
    chmodSync(gwDir, 0o775);
    const wwFile = wrapper(lab, join(lab.dir, 'ww-file'), 'ww-file');
    chmodSync(join(wwFile, 'python3'), 0o757);
    const good = wrapper(lab, join(lab.dir, 'good'), 'good');
    const r = await detect(lab, gwDir, wwFile, good);
    expect(r.code).toBe(0);
    expect(readdirSync(lab.ran)).toEqual(['good']);
    expect(r.stderr).toContain('python3 (directory is group or world writable)');
    expect(r.stderr).toContain('python3 (file is group or world writable)');
  });

  test('a link in a group-writable folder (Homebrew) to a trusted file is used', async () => {
    const lab = newLab();
    wrapper(lab, join(lab.dir, 'cellar'), 'cellar');
    const brew = join(lab.dir, 'brew');
    mkdirSync(brew);
    chmodSync(brew, 0o775);
    symlinkSync('../cellar/python3', join(brew, 'python3'));
    expect((await detect(lab, brew)).code).toBe(0);
    expect(readdirSync(lab.ran)).toEqual(['cellar']);
  });

  test('a link that passes through the project, and a shim of another name, are skipped', async () => {
    const lab = newLab();
    const good = wrapper(lab, join(lab.dir, 'good'), 'good');
    // <lab>/hop/python3 -> <work>/venv/python3 -> <lab>/good/python3: a child can retarget the middle.
    mkdirSync(join(lab.work, 'venv'));
    symlinkSync(join(good, 'python3'), join(lab.work, 'venv', 'python3'));
    mkdirSync(join(lab.dir, 'hop'));
    symlinkSync(join(lab.work, 'venv', 'python3'), join(lab.dir, 'hop', 'python3'));
    // A version-manager shim: python3 -> <manager>.
    mkdirSync(join(lab.dir, 'shims'));
    executable(join(lab.dir, 'manager'), `#!/bin/sh\n: > "${lab.ran}/manager"\nexit 3\n`);
    symlinkSync(join(lab.dir, 'manager'), join(lab.dir, 'shims', 'python3'));
    const r = await detect(lab, join(lab.dir, 'hop'), join(lab.dir, 'shims'));
    expect(r.code).toBe(0);
    expect(readdirSync(lab.ran)).toEqual([]);
    expect(r.stderr).toContain('python3 (inside the delegation cwd or its git root)');
    expect(r.stderr).toContain('python3 (resolves to a file that is not named python*)');
  });

  test('nothing qualifies (everything is inside the folder `/`): fails closed, hc never called', async () => {
    const lab = newLab();
    const env = { HC: join(lab.bin, 'hc'), OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };
    const d = await run(lab, 'hc-detect.sh', [], env, '/');
    expect(d.code).toBe(1);
    expect(d.stdout).toMatch(/^herdr-delegate: inactive \(python3 not found: no trusted python3/);
    const calls: Array<[string, string[]]> = [
      ['hc-dispatch.sh', ['t2', brief(lab)]],
      ['hc-launch.sh', ['--name', 'a1', brief(lab), 'claude']],
      ['hc-watch.sh', ['t2']],
      ['agy-answer.sh', ['t2', '--cwd', '/']],
      ['hc-report.sh', ['--token', 'a'.repeat(32), '/abs/r.md', 'ok']],
      ['agy-allow.sh', ['--check']],
    ];
    for (const [script, args] of calls) {
      const r = await run(lab, script, args, env, '/');
      expect({ script, code: r.code }).toEqual({ script, code: 2 });
      expect(r.stderr).toMatch(/python3 not found: no trusted python3 on PATH or at /);
    }
    expect(labFile(lab, 'calls.log')).toBe('');
  });
});

describe('hc-detect.sh: hooks wiring line (#2117 3)', () => {
  const hooks = (...scripts: string[]) => ({
    hooks: {
      PreToolUse: [
        {
          matcher: 'x',
          hooks: [
            { type: 'prompt', prompt: 'p' },
            { type: 'command', command: 'echo inline' },
            ...scripts.map((s) => ({
              type: 'command',
              command: `bash "\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/${s}"`,
            })),
          ],
        },
      ],
    },
  });
  const ALL = ['scripts/a.sh', 'scripts/b.sh', 'c-d.sh'];

  async function line(files: Record<string, unknown>, cwd?: (l: Lab) => string) {
    const lab = newLab();
    for (const [name, content] of Object.entries(files)) {
      const p = join(name.startsWith('~') ? lab.dir : lab.repo, name.replace(/^~\//, ''));
      mkdirSync(join(p, '..'), { recursive: true });
      writeFileSync(p, typeof content === 'string' ? content : JSON.stringify(content));
    }
    const r = await run(lab, 'hc-detect.sh', [], {}, cwd?.(lab));
    expect(r.code).toBe(0);
    expect(r.stderr).toBe('');
    return r.stdout.split('\n').filter((l) => l.startsWith('hooks:'));
  }
  const JSON_FILE = '.claude/hooks/hooks.json';
  const PROJECT = '.claude/settings.json';
  const LOCAL = '.claude/settings.local.json';
  const RUN = '; run omcustom update or omcustom doctor --fix';

  test('not wired: no settings, or settings without these scripts', async () => {
    const none = [`hooks: not wired (3 scripts in hooks.json, 0 registered)${RUN}`];
    expect(await line({ [JSON_FILE]: hooks(...ALL) })).toEqual(none);
    const other = { hooks: hooks('scripts/other-a.sh').hooks, permissions: { allow: ['a.sh'] } };
    expect(await line({ [JSON_FILE]: hooks(...ALL), [PROJECT]: other })).toEqual(none);
  });

  test('registered across the three settings files: no line; one missing: partly wired', async () => {
    const files = {
      [JSON_FILE]: hooks(...ALL),
      [PROJECT]: hooks('scripts/a.sh'),
      [LOCAL]: hooks('scripts/b.sh'),
    };
    expect(await line({ ...files, '~/.claude/settings.json': hooks('c-d.sh') })).toEqual([]);
    expect(await line(files)).toEqual([
      `hooks: partly wired (1 of 3 scripts in hooks.json not registered)${RUN}`,
    ]);
  });

  test('preferences.autoRegisterHooks false: no line; anything else in that file changes nothing', async () => {
    const RC = '.omcustomrc.json';
    const off = { preferences: { autoRegisterHooks: false } };
    expect(await line({ [JSON_FILE]: hooks(...ALL), [RC]: off })).toEqual([]);
    for (const rc of [
      { preferences: { autoRegisterHooks: true } },
      { preferences: { autoRegisterHooks: 0 } },
      { autoRegisterHooks: false },
      { preferences: [] },
      '[]',
      '{"SECRET',
      `${JSON.stringify(off)}${' '.repeat(1 << 20)}`,
    ]) {
      expect(await line({ [JSON_FILE]: hooks(...ALL), [RC]: rc })).toEqual([
        `hooks: not wired (3 scripts in hooks.json, 0 registered)${RUN}`,
      ]);
    }
  });

  test('no hooks.json: no line', async () => {
    expect(await line({ [PROJECT]: hooks(...ALL) })).toEqual([]);
  });

  test('malformed or oversized files are named, never printed', async () => {
    expect(await line({ [JSON_FILE]: '{"SECRET' })).toEqual([
      'hooks: cannot check the wiring: .claude/hooks/hooks.json is not valid hooks JSON',
    ]);
    const bad = await line({
      [JSON_FILE]: hooks(...ALL),
      [PROJECT]: '{"SECRET',
      [LOCAL]: `{"x":"${'S'.repeat(1 << 20)}"}`,
    });
    expect(bad).toEqual([
      `hooks: not wired (3 scripts in hooks.json, 0 registered) [not counted: ${PROJECT} is not valid hooks JSON, ${LOCAL} is larger than 1 MiB]${RUN}`,
    ]);
    // Wired elsewhere: a broken settings file is not reported.
    expect(
      await line({ [JSON_FILE]: hooks(...ALL), [PROJECT]: hooks(...ALL), [LOCAL]: '{' })
    ).toEqual([]);
  });

  test('order when active and unwired: status first, hooks second, `candidates: N` last', async () => {
    // herdr-idle-advisor.sh and claude-md-reinject.sh read the first and the last line, and
    // table rows of exactly 5 tab-separated fields in between.
    const lab = newLab();
    mkdirSync(join(lab.repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(lab.repo, JSON_FILE), JSON.stringify(hooks(...ALL)));
    const r = await run(lab, 'hc-detect.sh', []);
    const out = r.stdout.trimEnd().split('\n');
    expect(out).toHaveLength(4);
    expect(out[0]).toStartWith('herdr-delegate: active ');
    expect(out[1]).toStartWith('hooks: not wired ');
    expect(out[1]).not.toContain('\t');
    expect(out[2]).toBe('address\tagent\tstatus\tcwd-match\tcwd');
    expect(out[3]).toBe('candidates: 0');
  });

  test('also printed when inactive; the exit code stays 1', async () => {
    const lab = newLab();
    mkdirSync(join(lab.repo, '.claude', 'hooks'), { recursive: true });
    writeFileSync(join(lab.repo, JSON_FILE), JSON.stringify(hooks(...ALL)));
    const r = await run(lab, 'hc-detect.sh', [], { HC_TERMINAL_ID: '' });
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/^herdr-delegate: inactive .*\nhooks: not wired /);
  });
});
