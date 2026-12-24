import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2073: (1) read-only codex trust/network pre-check in
// hc-launch.sh, (2) the result file's parent directory is created by
// hc-dispatch.sh (result-file arguments) and hc-launch.sh (the brief's
// "Result file:" line), (3) hc-launch.sh tells "first_message field absent"
// (exit 9 unless the task line is seen on the screen) apart from sent=false
// (exit 6). The real hc, ~/.codex and the per-user state directory are never
// touched: HC is a stub, HOME and CODEX_HOME are lab directories.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS = join(REPO_ROOT, '.claude/skills/herdr-delegate', 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const UNSET = '\u0000unset';
const ID = { HC_TERMINAL_ID: 'tSELF' };

// Stub hc (subset of the one in herdr-delegate.test.ts). State in $STUB_LAB:
//   calls.log; templates.json; run.json/run.rc; run-args.txt;
//   term/<t>/get.<n>.json (the last one repeats); term/<t>/screen.txt (hc read);
//   send.json/send.rc; sent.txt.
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
    cat "$d/get.$n.json"; exit 0 ;;
  run)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/run-args.txt"
    [ -f "$L/run.json" ] && cat "$L/run.json"
    exit "$(cat "$L/run.rc" 2>/dev/null || echo 0)" ;;
  send)
    printf '%s' "$last" > "$L/sent.txt"
    [ -f "$L/send.json" ] && cat "$L/send.json"
    exit "$(cat "$L/send.rc" 2>/dev/null || echo 0)" ;;
  read)
    [ -f "$L/term/$last/screen.txt" ] && cat "$L/term/$last/screen.txt"
    [ -f "$L/term/$last/screen.cmd" ] && sh "$L/term/$last/screen.cmd"
    exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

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
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2073-')));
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

function term(lab: Lab, name: string, gets: Record<string, unknown>[], screen?: string): void {
  const d = join(lab.dir, 'term', name);
  mkdirSync(d, { recursive: true });
  gets.forEach((g, i) => {
    const body = {
      address: name,
      state: 'live',
      turn: 0,
      exit_code: null,
      cwd: '/somewhere',
      cols: 80,
      rows: 40,
      foreground: { name: 'codex', cwd: '/somewhere', argv: ['codex'], pid: 1 },
      status: { state: 'idle', app: 'codex' },
      ...g,
    };
    writeFileSync(join(d, `get.${i + 1}.json`), JSON.stringify(body));
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
  if (screen !== undefined) {
    writeFileSync(join(d, 'screen.txt'), screen);
  }
}

const GOOD_BRIEF =
  '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';

function brief(lab: Lab, body = GOOD_BRIEF): string {
  const p = join(lab.dir, 'brief.md');
  writeFileSync(p, body);
  return p;
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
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

function launchLab(runJson: unknown = { address: 't9', first_message: { sent: true } }): Lab {
  const lab = newLab();
  writeFileSync(join(lab.dir, 'run.json'), JSON.stringify(runJson));
  term(lab, 't9', [{ status: { state: 'working', app: 'codex' } }], 'nothing here\n');
  return lab;
}

/** hc-launch.sh with codex --no-daemon in the lab's work dir. */
function launchCodex(lab: Lab, extra: Record<string, string> = {}) {
  return run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'codex', '--no-daemon'], {
    ...ID,
    ...extra,
  });
}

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
const NET_OFF = '[sandbox_workspace_write]\nnetwork_access = false\n';
// #2073 item 6: without this (or approval_policy = "never") the pre-check
// warns that approval prompts stop the child for a person. Top-level key: it
// must come before any [table] in the TOML.
const AUTO = 'approvals_reviewer = "auto_review"\n';

describe.skipIf(!PYTHON3 || !existsSync('/bin/bash'))('herdr-delegate #2073', () => {
  describe('item 3: first_message field absent vs sent=false (hc-launch.sh)', () => {
    test('sent=false is still exit 6 (NOT sent); no screen probe changes that', () => {
      const lab = launchLab({ address: 't9', first_message: { sent: false, reason: 'not ready' } });
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
      expect(r.code).toBe(6);
      expect(r.stderr).toContain('the task was NOT sent (reason: not_ready)');
      expect(labFile(lab, 'calls.log')).not.toMatch(/^send/m);
    });

    test('field absent, argv unreadable, task line on the screen (wrapped, indented): exit 0 with a note', () => {
      const lab = launchLab({ address: 't9' });
      const b = brief(lab);
      // #2073c: argv is the primary proof; the screen is searched only when
      // argv cannot be read, and for the report token (whole word). The stub
      // screen shows the launched task line wrapped at 30 columns, indented.
      term(lab, 't9', [
        { status: { state: 'working', app: 'codex' }, foreground: { name: 'codex' } },
      ]);
      writeFileSync(
        join(lab.dir, 'term', 't9', 'screen.cmd'),
        'echo "Starting MCP servers"; printf "› %s\\n" "$(tail -n 1 "$STUB_LAB/run-args.txt")" | fold -w 30 | sed "2,\\$s/^/  /"\n'
      );
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', b, 'codex', '--no-daemon'], ID);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('no first_message field');
      expect(r.stdout).toContain("the task line's report token is on the screen");
      const log = labFile(lab, 'calls.log');
      expect(log).toMatch(/^get --json t9$/m);
      expect(log).toMatch(/^read .*t9$/m);
      expect(log).not.toMatch(/^send/m);
    });

    test('field absent, brief path NOT on the screen: new exit 9, read the screen, never resend', () => {
      const lab = launchLab({ address: 't9' });
      term(
        lab,
        't9',
        [{ status: { state: 'working', app: 'codex' } }],
        'Starting MCP servers\n› \n'
      );
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'codex', '--no-daemon'], ID);
      expect(r.code).toBe(9);
      expect(r.stderr).toContain('not confirmed');
      expect(r.stderr).toContain('never resend blindly');
      expect(r.stdout).toContain('Starting MCP servers');
      expect(labFile(lab, 'calls.log')).not.toMatch(/^send/m);
    });

    test('field absent at launch, the grace re-check of hc get says sent=true: exit 0', () => {
      const lab = launchLab({ address: 't9' });
      term(lab, 't9', [{}, { first_message: { sent: true } }], '');
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
      expect(r.code).toBe(0);
      expect(labFile(lab, 'calls.log').match(/^get --json t9$/gm)?.length).toBe(2);
    });

    test('field absent and the re-check says sent=false: exit 6', () => {
      const lab = launchLab({ address: 't9' });
      term(lab, 't9', [{}, { first_message: { sent: false, reason: 'busy' } }], '');
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
      expect(r.code).toBe(6);
    });

    test('the screen of another terminal is never read; no address in the output: exit 9', () => {
      const lab = launchLab({ name: 'v' });
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
      expect(r.code).toBe(9);
      expect(labFile(lab, 'calls.log')).not.toMatch(/^(read|get)/m);
    });

    test('the header comment lists exit 9', () => {
      const src = readFileSync(join(SCRIPTS, 'hc-launch.sh'), 'utf8');
      expect(src).toMatch(/^#\s+9 /m);
    });
  });

  describe('item 2: the result file parent directory is created', () => {
    test('hc-dispatch.sh creates the parent of an absolute result file (0700) before the send', () => {
      const lab = newLab();
      term(lab, 't1', [{}]);
      const result = join(lab.dir, 'out', 'deep', 'r.md');
      const r = run(lab, 'hc-dispatch.sh', ['--no-watch', 't1', brief(lab), result], ID);
      expect(r.code).toBe(0);
      expect(statSync(join(lab.dir, 'out', 'deep')).isDirectory()).toBe(true);
      expect(statSync(join(lab.dir, 'out')).mode & 0o777).toBe(0o700);
      expect(statSync(join(lab.dir, 'out', 'deep')).mode & 0o777).toBe(0o700);
      expect(existsSync(result)).toBe(false);
    });

    test('hc-dispatch.sh skips a relative result file and creates nothing when refused', () => {
      const lab = newLab();
      term(lab, 't1', [{}]);
      const r = run(lab, 'hc-dispatch.sh', ['--no-watch', 't1', brief(lab), 'rel/out/r.md'], ID);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('not an absolute path');
      expect(existsSync(join(lab.work, 'rel'))).toBe(false);
      const lab2 = newLab();
      term(lab2, 't1', [{ status: { state: 'blocked', app: 'codex' } }]);
      const abs = join(lab2.dir, 'out2', 'r.md');
      expect(run(lab2, 'hc-dispatch.sh', ['--no-watch', 't1', brief(lab2), abs], ID).code).toBe(1);
      expect(existsSync(join(lab2.dir, 'out2'))).toBe(false);
    });

    test('hc-launch.sh creates the parent of the brief\'s "Result file:" path', () => {
      const lab = launchLab();
      const result = join(lab.dir, 'res', 'a', 'out.md');
      const b = brief(lab, `${GOOD_BRIEF}\nResult file: \`${result}\` (write here)\n`);
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', b, 'claude'], ID);
      expect(r.code).toBe(0);
      expect(statSync(join(lab.dir, 'res', 'a')).isDirectory()).toBe(true);
      expect(statSync(join(lab.dir, 'res', 'a')).mode & 0o777).toBe(0o700);
    });

    test('hc-launch.sh ignores a "Result file:" line in a code block or comment, and relative paths', () => {
      const lab = launchLab();
      const body =
        `${GOOD_BRIEF}\n\`\`\`\nResult file: \`${join(lab.dir, 'fenced', 'x.md')}\`\n\`\`\`\n` +
        `<!-- Result file: \`${join(lab.dir, 'commented', 'x.md')}\` -->\n` +
        'Result file: `rel/x.md`\n';
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab, body), 'claude'], ID);
      expect(r.code).toBe(0);
      expect(existsSync(join(lab.dir, 'fenced'))).toBe(false);
      expect(existsSync(join(lab.dir, 'commented'))).toBe(false);
      expect(existsSync(join(lab.work, 'rel'))).toBe(false);
    });

    test('a refused launch creates nothing', () => {
      const lab = launchLab();
      const b = brief(lab, `${GOOD_BRIEF}\nResult file: \`${join(lab.dir, 'nope', 'x.md')}\`\n`);
      expect(run(lab, 'hc-launch.sh', ['--name', 'v', b, 'codex'], ID).code).toBe(1);
      expect(existsSync(join(lab.dir, 'nope'))).toBe(false);
    });
  });

  describe('item 1: codex trust / network pre-check (read-only, advisory)', () => {
    test('trusted + project network_access=true: no warning, launch proceeds', () => {
      const lab = launchLab();
      const g = globalConfig(lab, `${AUTO}${trust(lab.work)}`);
      const p = projectConfig(lab.work, NET_ON);
      const before = [readFileSync(g, 'utf8'), readFileSync(p, 'utf8')];
      const r = launchCodex(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('WARNING codex');
      expect(r.stdout).toContain('codex pre-check');
      expect([readFileSync(g, 'utf8'), readFileSync(p, 'utf8')]).toEqual(before);
      expect(labFile(lab, 'calls.log')).toMatch(/^run /m);
    });

    test('untrusted (no codex config at all): trust and network warnings, still launched, nothing written', () => {
      const lab = launchLab();
      const r = launchCodex(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('WARNING codex');
      // The trust dialog is answered automatically (#2118): said, but not a warning.
      expect(r.stdout).toMatch(/not trusted .* which hc-launch\.sh answers automatically/);
      expect(r.stderr).not.toContain('not trusted');
      expect(r.stderr).toContain('network_access');
      expect(existsSync(join(lab.codex, 'config.toml'))).toBe(false);
      expect(existsSync(join(lab.work, '.codex'))).toBe(false);
      expect(labFile(lab, 'calls.log')).toMatch(/^run /m);
    });

    test('untrusted: the project .codex/config.toml is not applied', () => {
      const lab = launchLab();
      projectConfig(lab.work, NET_ON);
      const r = launchCodex(lab);
      expect(r.stdout).toContain('not trusted');
      expect(r.stderr).toMatch(/network_access is off/);
    });

    test('explicitly untrusted entry: trust warning', () => {
      const lab = launchLab();
      globalConfig(lab, `${NET_ON}${trust(lab.work, 'untrusted')}`);
      const r = launchCodex(lab);
      expect(r.stderr).toMatch(/not trusted .* a person must answer \(it is set to untrusted\)/);
      expect(r.stderr).not.toMatch(/network_access is off/);
    });

    test('OMCUSTOM_HERDR_TRUST=0: the trust note is a warning that a person must answer', () => {
      const lab = launchLab();
      const env = { ...ID, OMCUSTOM_HERDR_TRUST: '0' };
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'codex', '--no-daemon'], env);
      expect(r.stderr).toMatch(
        /not trusted .* a person must answer \(OMCUSTOM_HERDR_TRUST is off\)/
      );
    });

    test('trusted but network off (default, and project false over global true): network warning only', () => {
      const lab = launchLab();
      globalConfig(lab, trust(lab.work));
      const r = launchCodex(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('not trusted');
      expect(r.stderr).toMatch(/network_access is off/);
      expect(r.stderr).toContain('.codex/config.toml');
      const lab2 = launchLab();
      globalConfig(lab2, `${NET_ON}${trust(lab2.work)}`);
      projectConfig(lab2.work, NET_OFF);
      expect(launchCodex(lab2).stderr).toMatch(/network_access is off/);
    });

    test('trusted via the git root; global network on: no warning', () => {
      const lab = launchLab();
      mkdirSync(join(lab.work, '.git'));
      mkdirSync(join(lab.work, 'sub'));
      globalConfig(lab, `${AUTO}${NET_ON}${trust(lab.work)}`);
      const r = run(
        lab,
        'hc-launch.sh',
        ['--name', 'v', '--cwd', join(lab.work, 'sub'), brief(lab), 'codex', '--no-daemon'],
        ID
      );
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('WARNING codex');
    });

    test('CODEX_HOME unset: ~/.codex/config.toml (HOME is the lab) is read', () => {
      const lab = launchLab();
      mkdirSync(join(lab.dir, '.codex'));
      writeFileSync(join(lab.dir, '.codex', 'config.toml'), `${AUTO}${NET_ON}${trust(lab.work)}`);
      const r = launchCodex(lab, { CODEX_HOME: UNSET });
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('WARNING codex');
    });

    test('unparsable config: warning, launch continues', () => {
      const lab = launchLab();
      globalConfig(lab, '[projects\nbroken = = =\n');
      const r = launchCodex(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('cannot parse');
      expect(labFile(lab, 'calls.log')).toMatch(/^run /m);
    });

    test('not codex: no codex pre-check', () => {
      const lab = launchLab();
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('WARNING codex');
      expect(r.stdout).not.toContain('codex pre-check');
    });

    test('a codex template is pre-checked too', () => {
      const lab = launchLab();
      writeFileSync(
        join(lab.dir, 'templates.json'),
        JSON.stringify({ templates: [{ name: 'cx', command: 'codex --no-daemon' }] })
      );
      const dir = join(lab.dir, '.config', 'herdr-core', 'templates');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'cx.md'), '---\nname: cx\ncommand: codex --no-daemon\n---\nx\n');
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'cx'], ID);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('not trusted');
    });
  });
});
