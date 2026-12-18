import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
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
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2073 round 2 (hc-launch.sh, hc-lib.sh, hc-detect.sh):
//   A  the launched argv (hc get .foreground.argv) proves the task was sent;
//      the screen is only a fallback when argv cannot be read;
//   B  --name is validated before hc is called;
//   C  the codex pre-check reports approval_policy / approvals_reviewer and
//      hc-detect.sh --codex prints the same read-only summary;
//   D  hc-launch.sh --no-report (no report command, no token file; round 7
//      I3: HC_TERMINAL_ID is not required);
//   E  review Lows: L1 `..`/symlink result paths, L2 hc run failure message,
//      L3 escapes in the summary, L4 python 3.9 parse, L5 whole-word screen
//      match.
// The real hc, ~/.codex and the per-user state directory are never touched:
// HC is a stub, HOME and CODEX_HOME are lab directories.
// HD_2073C_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the round-1 version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2073C_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate', 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const SYS_PY = '/usr/bin/python3';
const UNSET = '\u0000unset';
// Matches C0 control characters (except tab/LF as in the original class: 0x00-0x08, 0x0b-0x1f) and DEL.
// Built from char codes so the pattern source holds no literal control-character escapes.
const ctl = (code: number) => String.fromCharCode(code);
const CONTROL_CHARS = new RegExp(`[${ctl(0)}-${ctl(8)}${ctl(0x0b)}-${ctl(0x1f)}${ctl(0x7f)}]`);
const ID = { HC_TERMINAL_ID: 'tSELF' };

// Stub hc. State in $STUB_LAB: calls.log; templates.json; ls.json;
// run.json/run.rc; run-args.txt (one hc run argument per line);
// term/<t>/get.<n>.json or get.<n>.sh (the last one repeats);
// term/<t>/screen.txt and/or screen.cmd (hc read).
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  templates) cat "$L/templates.json"; exit 0 ;;
  ls) cat "$L/ls.json" 2>/dev/null || echo '{"terminals":[]}'; exit 0 ;;
  get)
    d="$L/term/$last"
    [ -d "$d" ] || exit 3
    n=$(cat "$d/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$d/n"
    max=$(cat "$d/max"); [ "$n" -gt "$max" ] && n="$max"
    if [ -f "$d/get.$n.sh" ]; then sh "$d/get.$n.sh"; else cat "$d/get.$n.json"; fi
    exit 0 ;;
  run)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/run-args.txt"
    [ -f "$L/run.json" ] && cat "$L/run.json"
    exit "$(cat "$L/run.rc" 2>/dev/null || echo 0)" ;;
  read)
    [ -f "$L/term/$last/screen.txt" ] && cat "$L/term/$last/screen.txt"
    [ -f "$L/term/$last/screen.cmd" ] && sh "$L/term/$last/screen.cmd"
    exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

// A get.<n>.sh that answers hc get with the launched argv (everything after
// "--" in run-args.txt), optionally transformed: "exact", "split" (the task
// line as two words), "suffix" (task line + "x"), or "sentfalse" (exact argv
// but first_message.sent=false).
function argvGet(mode: 'exact' | 'split' | 'suffix' | 'sentfalse'): string {
  return `python3 -I -c '
import json, sys
lines = open(sys.argv[1], encoding="utf-8").read().rstrip("\\n").split("\\n")
argv = lines[lines.index("--") + 1:]
mode = sys.argv[2]
if mode == "split":
    t = argv[-1]; argv = argv[:-1] + [t[:20], t[20:]]
elif mode == "suffix":
    argv[-1] = argv[-1] + "x"
d = {"address": "t9", "state": "live", "turn": 0, "status": {"state": "working", "app": "codex"},
     "foreground": {"name": argv[0], "cwd": "/w", "argv": argv, "pid": 1}}
if mode == "sentfalse":
    d["first_message"] = {"sent": False, "reason": "busy"}
print(json.dumps(d))
' "$STUB_LAB/run-args.txt" ${mode}
`;
}

// A screen.cmd that prints the launched task line's report token (or the
// brief path) wrapped in the given text: PRE<word>POST, folded at 30 columns.
function screenWord(word: 'token' | 'brief', pre: string, post: string): string {
  const extract =
    word === 'token'
      ? `tail -n 1 "$STUB_LAB/run-args.txt" | sed -n 's/.*--token \\([0-9a-f]*\\).*/\\1/p'`
      : `tail -n 1 "$STUB_LAB/run-args.txt" | sed -n 's/^Read "\\([^"]*\\)".*/\\1/p'`;
  return `w="$(${extract})"; echo "Starting MCP servers"; printf '%s\\n' '${pre}'"$w"'${post}' | fold -w 30 | sed '2,$s/^/  /'\n`;
}

interface Lab {
  dir: string;
  stub: string;
  work: string;
  state: string;
  codex: string;
}

let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2073c-')));
});

afterAll(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true });
  }
});

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  mkdirSync(join(dir, 'term'), { recursive: true });
  mkdirSync(join(dir, 'work'));
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(dir, 'templates.json'), JSON.stringify({ templates: [] }));
  return { dir, stub, work: join(dir, 'work'), state, codex };
}

/** Terminal t9: each entry of gets is a JSON object or a get.<n>.sh body. */
function term(lab: Lab, gets: (Record<string, unknown> | string)[], screenCmd?: string): void {
  const d = join(lab.dir, 'term', 't9');
  mkdirSync(d, { recursive: true });
  gets.forEach((g, i) => {
    if (typeof g === 'string') {
      writeFileSync(join(d, `get.${i + 1}.sh`), g);
      return;
    }
    const body = {
      address: 't9',
      state: 'live',
      turn: 0,
      exit_code: null,
      cwd: '/somewhere',
      foreground: { name: 'codex', cwd: '/somewhere', pid: 1 },
      status: { state: 'working', app: 'codex' },
      ...g,
    };
    writeFileSync(join(d, `get.${i + 1}.json`), JSON.stringify(body));
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
  if (screenCmd !== undefined) {
    writeFileSync(join(d, 'screen.cmd'), screenCmd);
  }
}

const GOOD_BRIEF =
  '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';

function brief(lab: Lab, body = GOOD_BRIEF): string {
  const p = join(lab.dir, 'brief.md');
  writeFileSync(p, body);
  return p;
}

function withResult(lab: Lab, result: string): string {
  return brief(lab, `${GOOD_BRIEF}\nResult file: \`${result}\`\n`);
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function runArgs(lab: Lab): string[] {
  return labFile(lab, 'run-args.txt').replace(/\n$/, '').split('\n');
}

function run(lab: Lab, script: string, args: string[], extra: Record<string, string> = {}) {
  const inherited = defined(
    envWithoutGit({
      alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'CODEX_HOME'],
      dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_'],
    })
  );
  const env: Record<string, string> = {
    ...inherited,
    PATH: BASE_PATH,
    HOME: lab.dir,
    CODEX_HOME: lab.codex,
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    ...extra,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === UNSET) {
      delete env[k];
    }
  }
  // Isolation guard: a child that runs the codex pre-check (hc-launch.sh,
  // hc-detect.sh --codex) must read only a lab config, never ~/.codex.
  const codexHome = env.CODEX_HOME ?? join(env.HOME ?? '', '.codex');
  if (!env.HOME?.startsWith(`${root}/`) || !codexHome.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
  const proc = Bun.spawnSync([join(SCRIPTS, script), ...args], { cwd: lab.work, env });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

/** A lab whose hc run answers with no first_message field (codex argv launch). */
function noFieldLab(): Lab {
  const lab = newLab();
  writeFileSync(join(lab.dir, 'run.json'), JSON.stringify({ address: 't9' }));
  return lab;
}

function launch(lab: Lab, b: string, extraArgs: string[] = [], env: Record<string, string> = {}) {
  return run(lab, 'hc-launch.sh', ['--name', 'v', ...extraArgs, b, 'codex', '--no-daemon'], {
    ...ID,
    ...env,
  });
}

const screenSearched = (lab: Lab) => /^read --lines 200 /m.test(labFile(lab, 'calls.log'));
const reportFiles = (lab: Lab) => {
  const d = join(lab.state, 'herdr-delegate');
  return existsSync(d) ? readdirSync(d).filter((f) => f.startsWith('report-')) : [];
};

function globalConfig(lab: Lab, body: string): string {
  const p = join(lab.codex, 'config.toml');
  writeFileSync(p, body);
  return p;
}

function projectConfig(dir: string, body: string): string {
  mkdirSync(join(dir, '.codex'), { recursive: true });
  const p = join(dir, '.codex', 'config.toml');
  writeFileSync(p, body);
  return p;
}

const trust = (path: string, level = 'trusted') =>
  `[projects."${path}"]\ntrust_level = "${level}"\n`;
const NET_ON = '[sandbox_workspace_write]\nnetwork_access = true\n';

/** The python3 -I -c '...' blocks embedded in a script. */
function embeddedPython(file: string): string[] {
  const src = readFileSync(join(SCRIPTS, file), 'utf8');
  return [...src.matchAll(/python3 -I -c '([\s\S]*?)\n'/g)].map((m) => m[1] ?? '');
}

function sysPyMinor(): number {
  if (!existsSync(SYS_PY)) {
    return -1;
  }
  const p = Bun.spawnSync([SYS_PY, '-c', 'import sys; print(sys.version_info[1])']);
  return p.exitCode === 0 ? Number(p.stdout.toString().trim()) : -1;
}

describe.skipIf(!PYTHON3 || !existsSync('/bin/bash'))('herdr-delegate #2073 round 2', () => {
  describe('A: the launched argv proves the task was sent', () => {
    test('argv holds the exact task line: exit 0, short note, no screen search', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')], screenWord('token', '', ''));
      const r = launch(lab, brief(lab));
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('the task line is in the launched argv of t9: sent');
      expect(screenSearched(lab)).toBe(false);
      expect(labFile(lab, 'calls.log')).not.toMatch(/^send/m);
    });

    test('argv readable but the task line is split or longer: exit 9, the screen is not used', () => {
      for (const mode of ['split', 'suffix'] as const) {
        const lab = noFieldLab();
        // The token IS on the screen: the screen must not override a readable argv.
        term(lab, [argvGet(mode)], screenWord('token', '› --token ', ' "x"'));
        const r = launch(lab, brief(lab));
        expect(r.code).toBe(9);
        expect(r.stderr).toContain('does not hold the task line');
        expect(screenSearched(lab)).toBe(false);
      }
    });

    test('first_message.sent=false while argv holds the task line: conflict, exit 9 (2073g L2)', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('sentfalse')]);
      const r = launch(lab, brief(lab));
      expect(r.code).toBe(9);
      expect(r.stderr).toContain('conflict: first_message.sent=false (reason: busy)');
      expect(r.stderr).not.toContain('then send once');
    });

    test('argv shows the task only after the grace: exit 0 via the second hc get', () => {
      const lab = noFieldLab();
      term(lab, [{}, argvGet('exact')]);
      const r = launch(lab, brief(lab));
      expect(r.code).toBe(0);
      expect(labFile(lab, 'calls.log').match(/^get --json t9$/gm)?.length).toBe(2);
      expect(screenSearched(lab)).toBe(false);
    });

    test('a template launch (task typed as text) falls back to the screen', () => {
      const lab = noFieldLab();
      writeFileSync(
        join(lab.dir, 'templates.json'),
        JSON.stringify({ templates: [{ name: 'cx', command: 'codex --no-daemon' }] })
      );
      term(
        lab,
        [{ foreground: { name: 'codex', argv: ['codex', '--no-daemon'] } }],
        screenWord('token', '› --token ', ' "r"')
      );
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'cx'], ID);
      expect(r.code).toBe(0);
      expect(screenSearched(lab)).toBe(true);
    });
  });

  describe('B: --name is validated before hc is called', () => {
    test('lower-case names with . - _ and digits are accepted as given', () => {
      for (const name of ['codex-b01', 'a.b_c', '7up', 't7b']) {
        const lab = noFieldLab();
        term(lab, [argvGet('exact')]);
        const r = run(
          lab,
          'hc-launch.sh',
          ['--name', name, brief(lab), 'codex', '--no-daemon'],
          ID
        );
        expect(r.code).toBe(0);
        const a = runArgs(lab);
        expect(a[a.indexOf('--name') + 1]).toBe(name);
      }
    });

    test('upper case (also in a UTF-8 locale), id shape, bad first char, >32: exit 2, hc never called', () => {
      const bad = ['codex-B01', 't7', 't0042', '.a', '-a', '_a', 'a b', 'x'.repeat(33), 'é'];
      for (const name of bad) {
        const lab = noFieldLab();
        const r = run(lab, 'hc-launch.sh', ['--name', name, brief(lab), 'codex', '--no-daemon'], {
          ...ID,
          LC_ALL: 'en_US.UTF-8',
        });
        expect(r.code).toBe(2);
        expect(r.stderr).toContain('not shaped like an id (t7)');
        expect(r.stderr).toContain('not lowercased');
        expect(labFile(lab, 'calls.log')).toBe('');
      }
    });
  });

  describe('C: approval_policy / approvals_reviewer in the codex pre-check', () => {
    test('unset (trusted, network on): warns with the three choices; summary shows defaults', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      globalConfig(lab, `${NET_ON}${trust(lab.work)}`);
      const r = launch(lab, brief(lab));
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('approval_policy is default and approvals_reviewer is default');
      expect(r.stderr).toContain('approvals_reviewer = "auto_review"');
      expect(r.stderr).toContain('approval_policy = "never"');
      expect(r.stderr).toContain('keep human approval');
      expect(r.stderr).toContain('restart the child');
      expect(r.stdout).toContain('approval_policy=default approvals_reviewer=default');
    });

    test('approval_policy = "never" (global) or approvals_reviewer = "auto_review" (trusted project): no approval warning', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      globalConfig(lab, `approval_policy = "never"\n${NET_ON}${trust(lab.work)}`);
      const r = launch(lab, brief(lab));
      expect(r.stderr).not.toContain('WARNING codex');
      expect(r.stdout).toContain('approval_policy=never');
      const lab2 = noFieldLab();
      term(lab2, [argvGet('exact')]);
      globalConfig(lab2, `${NET_ON}${trust(lab2.work)}`);
      projectConfig(lab2.work, 'approvals_reviewer = "auto_review"\n');
      const r2 = launch(lab2, brief(lab2));
      expect(r2.stderr).not.toContain('WARNING codex');
      expect(r2.stdout).toContain('approvals_reviewer=auto_review');
    });

    test('precedence: a trusted project overrides global; an untrusted project is ignored', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      globalConfig(lab, `approval_policy = "never"\n${NET_ON}${trust(lab.work)}`);
      projectConfig(lab.work, 'approval_policy = "on-request"\n');
      const r = launch(lab, brief(lab));
      expect(r.stderr).toContain('approval_policy is on-request');
      expect(r.stdout).toContain('approval_policy=on-request');
      const lab2 = noFieldLab();
      term(lab2, [argvGet('exact')]);
      projectConfig(lab2.work, 'approvals_reviewer = "auto_review"\n');
      const r2 = launch(lab2, brief(lab2));
      expect(r2.stderr).toContain('approvals_reviewer is default');
      expect(existsSync(join(lab2.codex, 'config.toml'))).toBe(false);
    });

    test('hc-detect.sh --codex prints the summary (active and inactive); without --codex it does not', () => {
      const lab = newLab();
      globalConfig(lab, `approval_policy = "never"\n${NET_ON}${trust(lab.work)}`);
      const before = readFileSync(join(lab.codex, 'config.toml'), 'utf8');
      const r = run(lab, 'hc-detect.sh', ['--codex'], ID);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('candidates: 0');
      expect(r.stdout).toMatch(
        /hc-detect: codex pre-check \(read-only\): trusted=yes .*approval_policy=never approvals_reviewer=default/
      );
      const inactive = run(lab, 'hc-detect.sh', ['--codex'], {});
      expect(inactive.code).toBe(1);
      expect(inactive.stdout).toContain('codex pre-check (read-only)');
      const plain = run(lab, 'hc-detect.sh', [], ID);
      expect(plain.code).toBe(0);
      expect(plain.stdout).not.toContain('codex pre-check');
      expect(readFileSync(join(lab.codex, 'config.toml'), 'utf8')).toBe(before);
    });
  });

  describe('D: --no-report', () => {
    test('no report command, no token, no mapping file; next-step guidance names the result file', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      const result = join(lab.dir, 'out', 'r.md');
      const r = launch(lab, withResult(lab, result), ['--no-report']);
      expect(r.code).toBe(0);
      const task = runArgs(lab).at(-1) ?? '';
      expect(task).toContain('Read "');
      expect(task).not.toContain('hc-report.sh');
      expect(task).not.toContain('--token');
      expect(task).toContain('Do not run any report command');
      expect(reportFiles(lab)).toEqual([]);
      expect(r.stdout).toContain('next (--no-report)');
      expect(r.stdout).toContain('hc wait --children any');
      expect(r.stdout).toContain(`result file: ${result}`);
      expect(r.stdout).toContain('exists and is non-empty');
      expect(r.stdout).toContain('never infer success from silence');
      expect(r.stdout).toContain('report_to=none (--no-report)');
    });

    test('default mode still carries the report command and creates exactly one mapping file', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      const r = launch(lab, withResult(lab, join(lab.dir, 'out', 'r.md')));
      expect(r.code).toBe(0);
      expect(runArgs(lab).at(-1)).toContain('hc-report.sh --token ');
      expect(reportFiles(lab).length).toBe(1);
      expect(r.stdout).not.toContain('--no-report');
    });

    test('round 7 I3: --no-report does not need HC_TERMINAL_ID (unset: launched, exit 0)', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      const r = launch(lab, withResult(lab, join(lab.dir, 'out', 'r.md')), ['--no-report'], {
        HC_TERMINAL_ID: UNSET,
      });
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('HC_TERMINAL_ID');
      expect(labFile(lab, 'calls.log')).toMatch(/^run /m);
      expect(r.stdout).toContain('report_to=none (--no-report)');
      expect(reportFiles(lab)).toEqual([]);
    });

    test('round 7 I3 negative: without --no-report an unset HC_TERMINAL_ID is still exit 2, nothing launched', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      const r = launch(lab, withResult(lab, join(lab.dir, 'out', 'r.md')), [], {
        HC_TERMINAL_ID: UNSET,
      });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('HC_TERMINAL_ID is not set');
      expect(labFile(lab, 'calls.log')).not.toMatch(/^run /m);
      expect(reportFiles(lab)).toEqual([]);
    });

    test('--no-report without an absolute Result file line: exit 2, nothing launched', () => {
      // #2077 F3: a relative declaration is malformed and refuses the brief outright.
      for (const [body, why] of [
        [GOOD_BRIEF, '--no-report needs at least one absolute'],
        [`${GOOD_BRIEF}\nResult file: \`rel/r.md\`\n`, 'malformed Result file declaration'],
        [
          `${GOOD_BRIEF}\n\`\`\`\nResult file: \`/abs/r.md\`\n\`\`\`\n`,
          '--no-report needs at least one absolute',
        ],
      ] as const) {
        const lab = noFieldLab();
        const r = launch(lab, brief(lab, body), ['--no-report']);
        expect(r.code).toBe(2);
        expect(r.stderr).toContain(why);
        expect(labFile(lab, 'calls.log')).not.toMatch(/^run /m);
        expect(reportFiles(lab)).toEqual([]);
      }
    });
  });

  describe('E: review Lows', () => {
    test('L1: a ".." component or a symlinked existing prefix is skipped with a warning; a plain path is created', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      const r = launch(lab, withResult(lab, `${join(lab.dir, 'x')}/../esc/r.md`));
      expect(r.code).toBe(0);
      expect(r.stderr).toContain("'..' component");
      expect(existsSync(join(lab.dir, 'esc'))).toBe(false);
      expect(existsSync(join(lab.dir, 'x'))).toBe(false);

      const lab2 = noFieldLab();
      term(lab2, [argvGet('exact')]);
      mkdirSync(join(lab2.dir, 'real'));
      symlinkSync(join(lab2.dir, 'real'), join(lab2.dir, 'link'));
      const r2 = launch(lab2, withResult(lab2, join(lab2.dir, 'link', 'sub', 'r.md')));
      expect(r2.code).toBe(0);
      expect(r2.stderr).toContain('not a plain directory path');
      expect(existsSync(join(lab2.dir, 'real', 'sub'))).toBe(false);

      const lab3 = noFieldLab();
      term(lab3, [argvGet('exact')]);
      const r3 = launch(lab3, withResult(lab3, join(lab3.dir, 'plain', 'sub', 'r.md')));
      expect(r3.code).toBe(0);
      expect(r3.stderr).not.toContain('WARNING result');
      expect(existsSync(join(lab3.dir, 'plain', 'sub'))).toBe(true);
    });

    test('L2: hc run failure is told apart from a refusal and names the directory it left', () => {
      const lab = noFieldLab();
      writeFileSync(join(lab.dir, 'run.rc'), '1');
      writeFileSync(join(lab.dir, 'run.json'), '{"error":{"kind":"boom"}}');
      const dir = join(lab.dir, 'made', 'here');
      const r = launch(lab, withResult(lab, join(dir, 'r.md')));
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('hc run failed (exit 1) - not a refusal');
      expect(r.stderr).toContain(
        `the result directory created before hc run was left in place: ${dir}`
      );
      expect(r.stderr).not.toContain('refusing');

      const lab2 = noFieldLab();
      const dir2 = join(lab2.dir, 'never');
      const r2 = run(
        lab2,
        'hc-launch.sh',
        ['--name', 'v', withResult(lab2, join(dir2, 'r.md')), 'codex'],
        ID
      );
      expect(r2.code).toBe(1);
      expect(r2.stderr).toContain('refusing');
      expect(r2.stderr).not.toContain('hc run failed');
      expect(existsSync(dir2)).toBe(false);
    });

    test('L3: escape characters in config values never reach the summary line', () => {
      const lab = noFieldLab();
      term(lab, [argvGet('exact')]);
      globalConfig(
        lab,
        `sandbox_mode = "\\u001b[31mbad"\napproval_policy = "\\u001b]0;t\\u0007x"\n${NET_ON}${trust(lab.work)}`
      );
      const r = launch(lab, brief(lab));
      expect(r.code).toBe(0);
      const line = r.stdout.split('\n').find((l) => l.includes('codex pre-check')) ?? '';
      // Round 7 L1: an unknown value is not printed at all (8 chars: ESC [31mbad).
      expect(line).toContain('sandbox_mode=unrecognized(8 chars)');
      expect(line).toContain('approval_policy=unrecognized(7 chars)');
      expect(line).not.toMatch(CONTROL_CHARS);
      expect(r.stderr).not.toMatch(CONTROL_CHARS);
    });

    test.skipIf(!existsSync(SYS_PY))(
      'L4: every embedded python block byte-compiles with /usr/bin/python3',
      () => {
        for (const file of ['hc-lib.sh', 'hc-launch.sh', 'hc-detect.sh']) {
          const blocks = embeddedPython(file);
          expect(blocks.length).toBeGreaterThan(0);
          for (const code of blocks) {
            const p = Bun.spawnSync(
              [SYS_PY, '-I', '-c', 'import sys; compile(sys.stdin.read(), "embedded", "exec")'],
              {
                stdin: Buffer.from(code),
              }
            );
            expect({ file, err: p.stderr.toString() }).toEqual({ file, err: '' });
            expect(p.exitCode).toBe(0);
          }
        }
      }
    );

    test.skipIf(sysPyMinor() < 0 || sysPyMinor() >= 12)(
      'L4 (negative control): /usr/bin/python3 does reject an f-string that reuses its quote',
      () => {
        const p = Bun.spawnSync([SYS_PY, '-I', '-c', 'x = None\nprint(f"{x or "a"}")']);
        expect(p.exitCode).not.toBe(0);
        expect(p.stderr.toString()).toContain('SyntaxError');
      }
    );

    test.skipIf(sysPyMinor() < 0 || sysPyMinor() >= 11)(
      'L4: with python < 3.11 the pre-check prints one clear warning and the launch continues',
      () => {
        const lab = noFieldLab();
        term(lab, [argvGet('exact')]);
        const r = launch(lab, brief(lab), [], { PATH: '/usr/bin:/bin' });
        expect(r.code).toBe(0);
        expect(r.stderr).toContain('needs python >= 3.11 (tomllib)');
        expect(r.stderr).not.toContain('failed to run');
        expect(labFile(lab, 'calls.log')).toMatch(/^run /m);
      }
    );

    test('L5: the screen fallback needs the report token as a whole word (wrapped lines allowed)', () => {
      const ok = noFieldLab();
      term(ok, [{}], screenWord('token', '› ... --token ', ' "<result>" "<summary>"'));
      const r = launch(ok, brief(ok));
      expect(r.code).toBe(0);
      expect(screenSearched(ok)).toBe(true);
      expect(r.stdout).toContain("the task line's report token is on the screen");
      for (const [pre, post] of [
        ['› --token ', '.bak'],
        ['› --token ', 'x'],
        ['› X', ' "r"'],
      ] as const) {
        const lab = noFieldLab();
        term(lab, [{}], screenWord('token', pre, post));
        expect(launch(lab, brief(lab)).code).toBe(9);
      }
      // The brief path alone is not enough when a token exists.
      const lab = noFieldLab();
      term(lab, [{}], screenWord('brief', '› Read "', '" and carry out'));
      expect(launch(lab, brief(lab)).code).toBe(9);
    });

    test('L5 (--no-report): the brief path must be a whole word; "<brief>.bak" is not a match', () => {
      const result = (lab: Lab) => withResult(lab, join(lab.dir, 'o', 'r.md'));
      const ok = noFieldLab();
      term(ok, [{}], screenWord('brief', '› Read "', '" and carry out'));
      const r = launch(ok, result(ok), ['--no-report']);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('the brief path is on the screen');
      for (const [pre, post] of [
        ['› Read "', '.bak" and'],
        ['› Read "', 'x"'],
      ] as const) {
        const lab = noFieldLab();
        term(lab, [{}], screenWord('brief', pre, post));
        expect(launch(lab, result(lab), ['--no-report']).code).toBe(9);
      }
    });
  });
});
