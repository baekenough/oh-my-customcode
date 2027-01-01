import { afterAll, beforeAll, test as bunTest, expect } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildFakeAgy, installFakeAgy, type RunningAgy, startFakeAgy } from './fake-agy.js';
import { defined, envWithoutGit } from './git-env.js';
import { skillEnv } from './skill-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2118: the folder-trust dialogs of agy and codex are answered by
// hc-launch.sh in the child it has just started - by default; OMCUSTOM_HERDR_TRUST=0
// turns it off - with one `enter`, and only when it is exactly that dialog of that
// program about the folder given as --cwd. Every other dialog is left to a person.
//
// Recorded 2026-12-24, macOS, hc 0.1.23, 200x120 (artifact
// .claude/outputs/sessions/2026-12-24/trust-dialog-raw/, git-untracked):
//   agy 1.6.2 and 1.6.4: `hc run --bg --json --no-notify --name mz-a1 --cwd <dir> -- agy`,
//     then `hc read --lines 0 <t>` (agy-a1.dialog.read.txt) and `hc get --json <t>`;
//   codex-cli 0.178.0: `hc run ... -- codex --no-daemon` (codex-c1.dialog.*);
//   codex-cli 0.180.0, same command, untrusted scratch repository and a linked worktree of
//     it: `hc read --lines 0` and `hc get --json` (CODEX_TRUST below is that text).
// Only the folder path is replaced by the lab's. No real agy, codex or hc runs.
// What depends on the text of the screen only is in herdr-delegate-2118-screens.test.ts.
// HD_2118_SCRIPTS points the suite at another copy of the scripts (mutants).
// ---------------------------------------------------------------------------

export const REPO_ROOT = resolve(import.meta.dir, '../..');
export const SCRIPTS =
  process.env.HD_2118_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
export const PYTHON3 = realpathSync(Bun.which('python3') ?? '/usr/bin/python3');
export const GIT = Bun.which('git') ?? 'git';
export const SLOW_TEST_MS = 60_000;
export const test = (name: string, fn: () => void | Promise<void>) =>
  bunTest(name, fn, SLOW_TEST_MS);

export const STATUS_LINE = `${' '.repeat(175)}auto · Gemini Neon · high`;
/** agy-a1.dialog.read.txt, with `path` in place of the recorded folder. */
export const trustScreen = (path: string, status = STATUS_LINE): string =>
  [
    'Accessing workspace:',
    '',
    path,
    '',
    'Do you trust the contents of this project?',
    '',
    'Antigravity CLI requires permission to read, edit, and execute files here.',
    '',
    '> Yes, I trust this folder',
    '  No, exit',
    '',
    '  ↑/↓ Navigate · enter Confirm',
    status,
    '',
  ].join('\n');
export const cursorOnNo = (screen: string): string =>
  screen.replace('> Yes, I', '  Yes, I').replace('  No, exit', '> No, exit');

/** codex-c1.dialog.read.txt and the fields of codex-c1.dialog.get.json that matter. */
export const CODEX_UPDATE_SCREEN = [
  '',
  '  Update available · 0.178.0 → 0.179.0',
  '  Release notes: https://github.com/openai/codex/releases/latest',
  '',
  '› 1. Update now (runs `sh -c \'s=$(curl -fsSL https://chatgpt.com/codex/install.sh) && CODEX_NON_INTERACTIVE=1 eval "$s"\'`)',
  '  2. Skip',
  '  3. Skip until next version',
  '',
  '  enter continue · esc skip',
].join('\n');

/** codex 0.180.0's trust dialog at 200 columns; `root` when it trusts another folder. */
export const codexTrustScreen = (path: string, root?: string, end = CODEX_END): string =>
  [
    '',
    '  Folder access',
    `  ${path}`,
    '',
    ...(root
      ? [
          '  Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
          `  ${root}`,
          '',
        ]
      : []),
    '  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you',
    '  trust these files. Your trust decision will be saved.',
    '',
    '› 1. Trust and continue',
    ...end,
    '',
  ].join('\n');
export const CODEX_END = [
  '  2. Back to Agent Command Center',
  '',
  '  enter continue · esc back · ⌃c quit',
];

// hc stub: get.<n>.json and screen.<n>.txt are the n-th answers (the last one
// repeats); once a key was pressed, get.after.json answers instead. @TASK@ in an answer
// stands for the last argument of `run`, the task line, as in a real terminal. An answer
// `exit N` makes that call of hc fail with N; ls.json, when there, is what `hc ls` answers.
export const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
nth() {
  n=$(/bin/cat "$L/$1.count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$L/$1.count"
  while [ ! -f "$L/$1.$n$2" ] && [ "$n" -gt 1 ]; do n=$((n - 1)); done
  show "$L/$1.$n$2"
}
show() {
  text=$(/bin/cat "$1"; echo .); text=\${text%.}
  case "$text" in 'exit '[0-9]*) exit "\${text#exit }" ;; esac
  case "$text" in *@TASK@*) text="\${text%%@TASK@*}$(/bin/cat "$L/task.json")\${text#*@TASK@}" ;; esac
  printf '%s' "$text"
}
case "$1" in
  templates) if [ -f "$L/templates.json" ]; then /bin/cat "$L/templates.json"; else echo '[]'; fi ;;
  run)
    shift; for a in "$@"; do printf '%s\\n' "$a"; done > "$L/run-args.txt"
    printf '%s\\n' "$a" | awk '{ gsub(/["\\\\]/, "\\\\\\\\&"); printf "%s%s", (NR > 1 ? "\\\\n" : ""), $0 }' > "$L/task.json"
    /bin/cat "$L/run.json" ;;
  get) if [ -f "$L/keys.txt" ]; then show "$L/get.after.json"; else nth get .json; fi ;;
  read)
    nth screen .txt
    c=$(/bin/cat "$L/screen.count")
    if [ -f "$L/on-read.$c.sh" ]; then /bin/sh "$L/on-read.$c.sh"; fi ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt" ;;
  send) printf '%s\\n' "$*" >> "$L/sent.txt"; echo '{"turn":0,"status":"idle"}' ;;
  ls) if [ -f "$L/ls.json" ]; then /bin/cat "$L/ls.json"; else echo '{"terminals":[]}'; fi ;;
esac
exit 0
`;

export let root = '';
export let labN = 0;
export let pinnedAgy = '';
export let agy: RunningAgy;
export let codex: RunningAgy;
export const agys: RunningAgy[] = [];

export function runAgy(): void {
  agy = startFakeAgy(pinnedAgy);
  codex = startFakeAgy(join(pinnedAgy, '..', 'codex'));
  agys.push(agy, codex);
}

export const gitEnv = () => ({
  ...defined(envWithoutGit({})),
  HOME: root,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
});

export function git(cwd: string, ...args: string[]): void {
  const p = Bun.spawnSync([GIT, ...args], { cwd, env: gitEnv(), stdin: 'ignore' });
  if (p.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${p.stderr.toString()}`);
}

/** What the scripts look at in a repository, without starting git for every lab. */
export function newRepo(dir: string): string {
  mkdirSync(join(dir, '.git', 'objects'), { recursive: true });
  writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  return dir;
}

/** The files `git worktree add` writes; one test below uses git itself. */
export function newWorktree(repo: string, wt: string): void {
  const admin = join(repo, '.git', 'worktrees', 'repo-wt');
  for (const dir of [admin, wt]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(admin, 'HEAD'), 'ref: refs/heads/repo-wt\n');
  writeFileSync(join(admin, 'commondir'), '../..\n');
  writeFileSync(join(admin, 'gitdir'), `${wt}/.git\n`);
  writeFileSync(join(wt, '.git'), `gitdir: ${admin}\n`);
}

/** Registers the set-up and clean-up of the labs; call it once per test file. */
export function useTrustLabs(): void {
  beforeAll(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2118-')));
    pinnedAgy = installFakeAgy(buildFakeAgy(root), join(root, 'agy-bin'), join(root, 'agy.log'));
    copyFileSync(pinnedAgy, join(pinnedAgy, '..', 'codex'));
    chmodSync(join(pinnedAgy, '..', 'codex'), 0o755);
    runAgy();
  });

  afterAll(() => {
    for (const a of agys) a.stop();
    if (root) rmSync(root, { recursive: true, force: true });
  });
}

export interface Lab {
  /** HOME; the repository and its sibling worktree live below it. */
  dir: string;
  repo: string;
  wt: string;
}

export function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const lab = { dir, repo: join(dir, 'repo'), wt: join(dir, 'repo-wt') };
  newRepo(lab.repo);
  newWorktree(lab.repo, lab.wt);
  mkdirSync(join(dir, 'state'), { mode: 0o700 });
  writeFileSync(join(dir, 'hc'), STUB);
  chmodSync(join(dir, 'hc'), 0o755);
  mkdirSync(join(dir, '.gemini', 'antigravity-cli'), { recursive: true });
  settings(lab, { trustedWorkspaces: [dir, lab.repo], SECRET: 'never-print-me' });
  writeFileSync(join(dir, 'run.json'), '{"address":"t9"}');
  return lab;
}

export function settings(lab: Lab, value: unknown): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  writeFileSync(join(lab.dir, '.gemini', 'antigravity-cli', 'settings.json'), text);
}

export function withSettings(lab: Lab, value: unknown): LaunchOpts {
  settings(lab, value);
  return {};
}

export const TRUST_STATUS = {
  app: 'antigravity',
  state: 'blocked',
  kind: 'permission',
  msg: 'Trust this folder?',
};

/** The fields of agy-a1.dialog.get.json the scripts read. */
export function get(cwd: string, over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    address: 't9',
    state: 'live',
    turn: 0,
    cwd,
    pid: agy.pid,
    foreground: { argv: ['agy'], cwd, name: 'agy', pid: agy.pid },
    status: TRUST_STATUS,
    ...over,
  });
}

/** agy at its trust dialog, as recorded live (the fixture says when): nothing typed before. */
export function recordedAgy(
  version: '1.6.6' | '1.6.7',
  cwd: string
): { get: string; screen: string } {
  const file = join(import.meta.dir, `../fixtures/herdr/agy-${version}-trust-dialog.json`);
  const { get: answer, screen } = JSON.parse(readFileSync(file, 'utf8'));
  return {
    get: JSON.stringify(answer).replaceAll('"@PID@"', String(agy.pid)).replaceAll('@CWD@', cwd),
    screen: `${screen.join('\n').replaceAll('@CWD@', cwd)}\n`,
  };
}

export function answers(lab: Lab, kind: 'get' | 'screen', ...values: string[]): void {
  values.forEach((v, i) => {
    writeFileSync(join(lab.dir, `${kind}.${i + 1}.${kind === 'get' ? 'json' : 'txt'}`), v);
  });
}

export const labFile = (lab: Lab, name: string): string =>
  existsSync(join(lab.dir, name)) ? readFileSync(join(lab.dir, name), 'utf8') : '';

export async function spawn(
  lab: Lab,
  argv: string[],
  cwd: string,
  extra: Record<string, string | undefined>
) {
  const env = {
    ...skillEnv(),
    PATH: `${join(PYTHON3, '..')}:${join(GIT, '..')}:/usr/bin:/bin`,
    HOME: lab.dir,
    CODEX_HOME: join(lab.dir, 'codex-home'),
    HC: join(lab.dir, 'hc'),
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: join(lab.dir, 'state'),
    HC_TERMINAL_ID: 'tSELF',
    HERDR_DELEGATE_IDLE_SECONDS: '1',
    HERDR_DELEGATE_REPORT_SECONDS: '1',
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    ...extra,
  };
  const proc = Bun.spawn(argv, {
    cwd,
    env,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 40_000,
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
}

export interface LaunchOpts {
  /** Where the caller stands (default: the main checkout). */
  from?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
  agent?: string[];
  /** stderr into stdout, to see the order of the messages. */
  merged?: boolean;
}

export function launch(lab: Lab, opts: LaunchOpts = {}) {
  const brief = join(lab.dir, 'brief.md');
  writeFileSync(
    brief,
    `## Resource isolation\nResult file: \`${join(lab.dir, 'out', 'r.md')}\`\n## Report back\nx\n`
  );
  const cwd = opts.cwd ?? lab.wt;
  if (!existsSync(join(lab.dir, 'get.1.json'))) answers(lab, 'get', get(cwd));
  if (!existsSync(join(lab.dir, 'screen.1.txt'))) answers(lab, 'screen', trustScreen(cwd));
  if (!existsSync(join(lab.dir, 'get.after.json'))) {
    const idle = { status: { app: 'antigravity', state: 'idle' } };
    writeFileSync(join(lab.dir, 'get.after.json'), get(cwd, idle));
  }
  const args = ['--name', 'a1', '--cwd', cwd, '--no-report', brief, ...(opts.agent ?? ['agy'])];
  const shell = opts.merged ? ['/bin/sh', '-c', 'exec "$0" "$@" 2>&1'] : [];
  return spawn(lab, [...shell, join(SCRIPTS, 'hc-launch.sh'), ...args], opts.from ?? lab.repo, {
    ...opts.env,
  });
}

/** Refused: no key, nothing sent, exit 9, and the reason is in the message. */
export function expectRefused(
  lab: Lab,
  r: { code: number; stdout: string; stderr: string },
  why: RegExp
): void {
  expect({ keys: labFile(lab, 'keys.txt'), sent: labFile(lab, 'sent.txt'), code: r.code }).toEqual({
    keys: '',
    sent: '',
    code: 9,
  });
  expect(r.stderr).toMatch(why);
}

/** An agy terminal whose foreground program is `pid`. */
export const agyGet = (cwd: string, pid: number, over: Record<string, unknown> = {}) =>
  get(cwd, { pid, foreground: { argv: ['agy'], cwd, name: 'agy', pid }, ...over });

export function executable(path: string): string {
  mkdirSync(join(path, '..'), { recursive: true });
  copyFileSync(pinnedAgy, path);
  chmodSync(path, 0o755);
  return path;
}

/** An agy running from the usual place below $HOME. */
export function homeAgy(lab: Lab): RunningAgy {
  const own = startFakeAgy(executable(join(lab.dir, '.local', 'bin', 'agy')));
  agys.push(own);
  return own;
}

/**
 * Launches with a foreground program `exe` that has a genuine agy in its process group;
 * `argv` is what hc reports for it.
 */
export async function launchWrapped(lab: Lab, exe: string, argv: string[]) {
  return wrapped(exe, {}, (pid) => {
    const foreground = { argv, cwd: lab.wt, name: 'x', pid };
    answers(lab, 'get', get(lab.wt, { pid, foreground }));
    return launch(lab);
  });
}

/** What agy-dialog.py says about the process `pid` for the right screen. */
export async function judge(lab: Lab, pid: number, script?: string): Promise<string> {
  const args = ['--trust', 'agy', '--cwd', lab.wt, '--agy-pid', String(pid)];
  if (script) args.push('--script', script);
  const p = Bun.spawnSync([PYTHON3, '-I', '-B', join(SCRIPTS, 'agy-dialog.py'), ...args], {
    env: { PATH: '/usr/bin:/bin', HOME: lab.dir },
    stdin: Buffer.from(trustScreen(lab.wt)),
  });
  return p.stdout.toString();
}

/** Waits until ps shows a text that starts with `text` for `field` of the process `pid`. */
async function psShows(pid: number, field: 'args' | 'stat', text: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  let shown = '';
  do {
    const p = Bun.spawnSync(['/bin/ps', '-o', `${field}=`, '-p', String(pid)]);
    shown = p.stdout.toString().trim();
    if (shown.startsWith(text)) return;
    await Bun.sleep(20);
  } while (Date.now() < deadline);
  throw new Error(`The ${field} of process ${pid} never became "${text}": "${shown}"`);
}

/** Runs `use` with the pid of `exe`, which has an agy (`member`) in its process group. */
export async function wrapped<T>(
  exe: string,
  { signal, member = pinnedAgy }: { signal?: 'SIGSTOP'; member?: string },
  use: (pid: number) => Promise<T>
): Promise<T> {
  const start = [
    'import os,sys',
    'os.setpgid(0,0)',
    'os.posix_spawn(sys.argv[1],["agy"],os.environ)',
    'os.execv(sys.argv[2],["x","-c","sleep 30; :"])',
  ].join(';');
  const wrapper = Bun.spawn([PYTHON3, '-I', '-c', start, member, exe]);
  try {
    await psShows(wrapper.pid, 'args', 'x -c'); // `exe` took over, so its agy was started
    if (signal) {
      process.kill(wrapper.pid, signal);
      await psShows(wrapper.pid, 'stat', 'T');
    }
    return await use(wrapper.pid);
  } finally {
    process.kill(-wrapper.pid, 'SIGKILL');
  }
}

/** The fields of codex's `hc get --json` answers the scripts read (0.180.0). */
export function codexGet(
  cwd: string,
  records: unknown,
  over: Record<string, unknown> = {}
): string {
  const argv = ['codex', '--no-daemon', '@TASK@'];
  const foreground = { argv, cwd, name: 'codex', pid: codex.pid };
  return get(cwd, { status: null, pid: codex.pid, foreground, records, ...over });
}
export const CODEX_TRUST = {
  'startup/trust': { app: 'codex', kind: 'permission', state: 'blocked' },
};

export interface CodexOpts extends LaunchOpts {
  screen?: string;
  gets?: string[];
  /** hc run says that it sent the task; all recorded codex launches have no such field. */
  firstMessage?: boolean;
}

/** By default as recorded: hc run names no first_message, pid or foreground. */
export function launchCodex(lab: Lab, opts: CodexOpts = {}) {
  const { screen, gets, firstMessage, ...rest } = opts;
  const cwd = opts.cwd ?? lab.repo;
  if (firstMessage) {
    writeFileSync(join(lab.dir, 'run.json'), '{"address":"t9","first_message":{"sent":true}}');
  }
  answers(lab, 'get', ...(gets ?? [codexGet(cwd, CODEX_TRUST)]));
  answers(lab, 'screen', screen ?? codexTrustScreen(cwd));
  const after = codexGet(cwd, null, { status: { app: 'codex', state: 'working' } });
  writeFileSync(join(lab.dir, 'get.after.json'), after);
  return launch(lab, { agent: ['codex', '--no-daemon'], ...rest, cwd });
}
