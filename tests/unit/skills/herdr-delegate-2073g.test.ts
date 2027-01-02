import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { useSharedStubs } from '../../helpers/herdr-stub.js';
import { skillEnv } from '../../helpers/skill-env.js';
import { endGroup } from '../../helpers/wait-for.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2073 review round 8 (Lows after an independent PASS):
//   L1  hc-launch.sh's screen fallback match is limited to 2 s: a needle with
//       several spaces and a screen with long space runs made the regex
//       backtrack polynomially (n=80 -> 7 s); a timeout counts as not found
//       (exit 9, never a resend);
//   L2  first_message.sent=false while a direct agent argv holds the exact
//       task line is a conflict: exit 9 ("do not resend; read the screen"),
//       not exit 6 ("then send once");
//   L3  prompt-template.md's "## Report back" carries a --no-report variant,
//       so a --no-report child never runs a report command;
//   I1  the codex pre-check docs say parsing (not the whole check) is limited
//       to 3 s in total.
// The real hc, ~/.codex and the per-user state directory are never touched:
// HC is a stub, HOME and CODEX_HOME are lab directories (asserted in run()).
// HD_2073G_SCRIPTS / HD_2073G_SKILL point the suite at another copy (used to
// show these tests fail on the previous version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SKILL = process.env.HD_2073G_SKILL || join(REPO_ROOT, '.claude/skills/herdr-delegate');
const SCRIPTS = process.env.HD_2073G_SCRIPTS || join(SKILL, 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
// These limits only end a hang (#2156); the limit of a test is above that of its child. It is set
// here, because tests/helpers/default-timeout.ts reaches only the first file of a serial run.
const TIMEOUT_MS = 30_000;
setDefaultTimeout(60_000);
const ID = { HC_TERMINAL_ID: 'tSELF' };

// Stub hc. State in $STUB_LAB: calls.log; templates.json; run.json;
// run-args.txt (one hc run argument per line); term/<t>/get.<n>.sh (the last
// one repeats); term/<t>/screen.cmd (hc read).
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  templates) cat "$L/templates.json"; exit 0 ;;
  get)
    d="$L/term/$last"
    [ -d "$d" ] || exit 3
    n=$(cat "$d/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$d/n"
    max=$(cat "$d/max"); [ "$n" -gt "$max" ] && n="$max"
    sh "$d/get.$n.sh"
    exit 0 ;;
  run)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/run-args.txt"
    cat "$L/run.json"
    exit 0 ;;
  read)
    [ -f "$L/term/$last/screen.cmd" ] && sh "$L/term/$last/screen.cmd"
    exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

type ArgvMode = 'exact' | 'suffix' | 'none';

// A get.<n>.sh answering hc get from the launched argv (everything after "--"
// in run-args.txt): "exact" lists it, "suffix" alters the task line, "none"
// has no argv. sent: true/false adds first_message, null leaves it out.
function getScript(mode: ArgvMode, sent: boolean | null): string {
  return `python3 -I -c '
import json, sys
lines = open(sys.argv[1], encoding="utf-8").read().rstrip("\\n").split("\\n")
argv = lines[lines.index("--") + 1:]
mode, sent = sys.argv[2], sys.argv[3]
fg = {"name": argv[0], "cwd": "/w", "pid": 1}
if mode == "exact":
    fg["argv"] = argv
elif mode == "suffix":
    fg["argv"] = argv[:-1] + [argv[-1] + "x"]
d = {"address": "t9", "state": "live", "turn": 0, "status": {"state": "working", "app": "agy"}, "foreground": fg}
if sent != "null":
    d["first_message"] = {"sent": sent == "true", "reason": "busy"}
print(json.dumps(d))
' "$STUB_LAB/run-args.txt" ${mode} ${sent === null ? 'null' : String(sent)}
`;
}

interface Lab {
  dir: string;
  stub: string;
  work: string;
  state: string;
  codex: string;
}

const linkStub = useSharedStubs();
let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2073g-')));
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  mkdirSync(join(dir, 'term', 't9'), { recursive: true });
  mkdirSync(join(dir, 'work'));
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = linkStub(join(dir, 'hc-stub'), STUB);
  writeFileSync(join(dir, 'templates.json'), JSON.stringify({ templates: [] }));
  // hc run answers with no first_message field (direct argv launch).
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ address: 't9' }));
  return { dir, stub, work: join(dir, 'work'), state, codex };
}

function term(lab: Lab, gets: string[], screenCmd?: string): void {
  const d = join(lab.dir, 'term', 't9');
  gets.forEach((g, i) => {
    writeFileSync(join(d, `get.${i + 1}.sh`), g);
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
  if (screenCmd !== undefined) {
    writeFileSync(join(d, 'screen.cmd'), screenCmd);
  }
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function run(lab: Lab, argv: string[], extra: Record<string, string> = {}, timeout = TIMEOUT_MS) {
  const inherited = skillEnv();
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
  const codexHome = env.CODEX_HOME ?? join(env.HOME ?? '', '.codex');
  if (!env.HOME?.startsWith(`${root}/`) || !codexHome.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
  const t0 = Date.now();
  const proc = Bun.spawnSync(argv, { cwd: lab.work, env, timeout, detached: true });
  const ms = Date.now() - t0;
  // What it left behind: `detached`, so nothing that this test did not start is in its group (#2156).
  endGroup(proc);
  if (proc.exitedDueToTimeout || proc.signalCode) {
    throw new Error(
      `the script was stopped (${proc.signalCode}) after ${ms} ms, it did not end by itself`
    );
  }
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
    ms,
  };
}

// The default agent takes the task line as its argv prompt (gemini): these
// L1/L2/L3 tests are about the argv/screen delivery proofs. agy/antigravity
// take the idle-then-hc-send path since #2086 (herdr-delegate-2086.test.ts).
function launch(lab: Lab, brief: string, extraArgs: string[] = [], agent = ['gemini']) {
  return run(
    lab,
    [join(SCRIPTS, 'hc-launch.sh'), '--name', 'v', ...extraArgs, brief, ...agent],
    ID
  );
}

const BRIEF_BODY =
  '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';

/** A brief at <lab>/My Work/a b c/brief one.md (spaces in the path) with a result file line. */
function spacedBrief(lab: Lab): string {
  const d = join(lab.dir, 'My Work', 'a b c');
  mkdirSync(d, { recursive: true });
  const p = join(d, 'brief one.md');
  writeFileSync(p, `${BRIEF_BODY}\nResult file: \`${join(lab.dir, 'out', 'r.md')}\`\n`);
  return p;
}

function plainBrief(lab: Lab): string {
  const p = join(lab.dir, 'brief.md');
  writeFileSync(p, BRIEF_BODY);
  return p;
}

const sendCalled = (lab: Lab) => /^(send|keys) /m.test(labFile(lab, 'calls.log'));

describe.skipIf(!PYTHON3 || !existsSync('/bin/bash'))('herdr-delegate #2073 round 8', () => {
  describe('L1: the screen fallback match is time-limited', () => {
    test('spaced needle, 160-space runs: exit 9 on the 2 s limit, no resend', () => {
      const lab = newLab();
      const b = spacedBrief(lab);
      // Each space of the brief path widened to 160 spaces and the last
      // character changed: the old regex needed ~7 s at 80 spaces and grows
      // polynomially, so without the limit this run is cut by run()'s
      // TIMEOUT_MS. The verdict rests on exit 9 and the timeout message; the
      // 20 s bound only catches a missing limit.
      const line = `${b.replace(/ /g, ' '.repeat(160)).slice(0, -1)}X`;
      writeFileSync(join(lab.dir, 'screen-line.txt'), `${line}\n`);
      term(lab, [getScript('none', null)], 'cat "$STUB_LAB/screen-line.txt"\n');
      const r = launch(lab, b, ['--no-report']);
      expect(r.code).toBe(9);
      expect(r.ms).toBeLessThan(20_000);
      expect(r.stderr).toContain('ran out of its 2 s limit, so it counts as not found');
      expect(r.stderr).toContain('never resend blindly');
      expect(sendCalled(lab)).toBe(false);
    });

    test('negative: the spaced brief path on the screen is still found (exit 0)', () => {
      const lab = newLab();
      const b = spacedBrief(lab);
      writeFileSync(join(lab.dir, 'screen-line.txt'), `› Read "${b}" and carry out\n`);
      term(lab, [getScript('none', null)], 'cat "$STUB_LAB/screen-line.txt"\n');
      const r = launch(lab, b, ['--no-report']);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('the brief path is on the screen');
    });
  });

  describe('L2: sent=false versus the launched argv', () => {
    test('sent=false while the direct agent argv holds the exact task line: exit 9, do not resend', () => {
      const lab = newLab();
      term(lab, [getScript('exact', false)]);
      const r = launch(lab, plainBrief(lab));
      expect(r.code).toBe(9);
      expect(r.stderr).toContain('conflict: first_message.sent=false (reason: busy)');
      expect(r.stderr).toContain('Do not resend; read the screen first');
      expect(r.stderr).not.toContain('then send once');
      expect(sendCalled(lab)).toBe(false);
    });

    test('negative: sent=false and the argv does not hold the task line: exit 6', () => {
      const lab = newLab();
      term(lab, [getScript('suffix', false)]);
      const r = launch(lab, plainBrief(lab));
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('the task was NOT sent (reason: busy)');
    });

    test('negative: sent=false and the argv cannot be read: exit 6', () => {
      const lab = newLab();
      term(lab, [getScript('none', false)]);
      const r = launch(lab, plainBrief(lab));
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('the task was NOT sent (reason: busy)');
    });

    test('hc run says sent=false with no foreground: argv read from hc get holds the task line: exit 9', () => {
      const lab = newLab();
      writeFileSync(
        join(lab.dir, 'run.json'),
        JSON.stringify({ address: 't9', first_message: { sent: false, reason: 'busy' } })
      );
      term(lab, [getScript('exact', null)]);
      const r = launch(lab, plainBrief(lab));
      expect(r.code).toBe(9);
      expect(r.stderr).toContain('conflict: first_message.sent=false (reason: busy)');
      expect(r.stderr).not.toContain('then send once');
      expect(labFile(lab, 'calls.log')).toMatch(/^get --json t9$/m);
      expect(sendCalled(lab)).toBe(false);
    });

    test('negative: hc run says sent=false with no foreground and hc get argv lacks the task line: exit 6', () => {
      const lab = newLab();
      writeFileSync(
        join(lab.dir, 'run.json'),
        JSON.stringify({ address: 't9', first_message: { sent: false, reason: 'busy' } })
      );
      term(lab, [getScript('suffix', null)]);
      const r = launch(lab, plainBrief(lab));
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('the task was NOT sent (reason: busy)');
      expect(sendCalled(lab)).toBe(false);
    });

    test('negative: sent=true stays exit 0', () => {
      const lab = newLab();
      term(lab, [getScript('exact', true)]);
      expect(launch(lab, plainBrief(lab)).code).toBe(0);
    });

    test('docs: the header and SKILL.md describe the conflict as exit 9', () => {
      const src = readFileSync(join(SCRIPTS, 'hc-launch.sh'), 'utf8');
      expect(src).toContain('the two disagree: exit 9');
      const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
      expect(skill).toContain('that conflict is exit 9 (do not resend; read the screen)');
      expect(skill).toContain(
        '`first_message.sent=false` while a direct agent argv holds the exact task line'
      );
    });
  });

  describe('L3: the template has a --no-report variant of "## Report back"', () => {
    const VARIANT =
      'If your instruction line carries no report command (`--no-report`), do not run any command to report: write your status and summary into the result file and stop.';

    function templateBrief(lab: Lab): string {
      const tpl = readFileSync(join(SKILL, 'prompt-template.md'), 'utf8');
      const result = join(lab.dir, 'out', 'r.md');
      const body = tpl
        .replace(/<!--[\s\S]*?-->\n*/, '')
        // Not a security review: the template says to delete the section, and an
        // unfilled one now warns (#2102).
        .replace(/## Trust contract[\s\S]*?(?=## Constraints\n)/, '')
        .replace('Result file: `{{absolute path}}`', `Result file: \`${result}\``);
      const p = join(lab.dir, 'brief-from-template.md');
      writeFileSync(p, body);
      return p;
    }

    test('the variant text sits in "## Report back", before the report command form', () => {
      const tpl = readFileSync(join(SKILL, 'prompt-template.md'), 'utf8');
      const section = tpl.slice(tpl.indexOf('\n## Report back\n'));
      expect(section).toContain(VARIANT);
      expect(section.indexOf(VARIANT)).toBeLessThan(section.indexOf('hc-report.sh --token'));
      const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
      expect(skill).toContain('puts the `--no-report` variant first in that section');
    });

    test('a brief built from the template passes hd_check_brief and launches in both modes', () => {
      const lab = newLab();
      const b = templateBrief(lab);
      const chk = run(lab, [
        '/bin/bash',
        '-c',
        '. "$0"; hd_check_brief "$1"; echo "rc=$? why=$HD_BRIEF_WHY"',
        join(SCRIPTS, 'hc-lib.sh'),
        b,
      ]);
      expect(chk.code).toBe(0);
      expect(chk.stdout.trim()).toBe('rc=0 why=');
      for (const extra of [[], ['--no-report']]) {
        const l = newLab();
        const lb = templateBrief(l);
        term(l, [getScript('exact', null)]);
        const r = launch(l, lb, extra);
        expect({ extra, code: r.code, err: r.stderr }).toEqual({ extra, code: 0, err: '' });
      }
    });
  });

  describe('I1: the pre-check time limit covers parsing only', () => {
    test('SKILL.md and hc-lib.sh say "parsing is limited to 3 s in total"', () => {
      const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
      const lib = readFileSync(join(SCRIPTS, 'hc-lib.sh'), 'utf8');
      expect(skill).toContain('parsing is limited to 3 s in total');
      expect(skill).not.toContain('the whole check is limited to 3 seconds');
      expect(lib).toContain('Parsing is limited to 3 s in total');
      expect(lib).not.toContain('The whole check has one time budget');
      expect(lib).not.toContain('the whole pre-check is limited');
    });
  });
});
