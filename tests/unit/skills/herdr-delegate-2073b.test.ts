import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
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
import { buildFakeAgy, installFakeAgy, startFakeAgy } from '../../helpers/fake-agy.js';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// #2073 L6: `agy-answer.sh --cwd ""` must fail closed (agy-dialog.py refuses an
// empty/relative cwd) instead of skipping the broad-cwd check. Since #2073e a
// missing --cwd presses no key either (fail closed). A stub `hc` in a
// mktemp lab stands in for herdr; no real agent or terminal is touched.
// H2073B_SCRIPTS (test-only) points at another copy of the scripts directory.
// Every answer needs the pinned agy running in the terminal (#2087 identity):
// a compiled fake agy (tests/helpers/fake-agy.ts) whose pid the stub reports.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.H2073B_SCRIPTS ?? join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;

const STUB = `#!/bin/sh
L="$STUB_LAB"
cmd="$1"; shift
case "$cmd" in
  get)
    st=blocked; [ -f "$L/keys.txt" ] && st=working
    pid=$(cat "$L/agy.pid" 2>/dev/null || echo null)
    printf '{"state":"live","turn":0,"foreground":{"name":"antigravity","cwd":"%s/work","pid":%s,"argv":["agy"]},"status":{"state":"%s","app":"antigravity"}}' "$L" "$pid" "$st"
    exit 0 ;;
  read) cat "$L/screen.txt"; exit 0 ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt"; exit 0 ;;
esac
exit 64
`;

const SCREEN = [
  '╭────────────────────────────╮',
  '│ Grant requested permission?',
  '│ tool:update_steps',
  '│ › 1. Yes',
  "│   2. Yes, and don't ask again for this conversation",
  "│   3. Yes, and always allow 'tool:update_steps' (Persist to settings.json)",
  '│   4. No',
  '╰────────────────────────────╯',
].join('\n');

let root = '';
let n = 0;
let agyRoot = '';
let pinnedAgy = '';

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'herdr-2073b-'));
  agyRoot = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2073b-agy-')));
  pinnedAgy = installFakeAgy(
    buildFakeAgy(agyRoot),
    join(agyRoot, 'bin'),
    join(agyRoot, 'calls.log')
  );
});
afterAll(() => {
  for (const d of [root, agyRoot]) {
    if (d) {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

function lab() {
  n += 1;
  const dir = join(root, `lab${n}`);
  const work = join(dir, 'work');
  const state = join(dir, 'state');
  mkdirSync(work, { recursive: true });
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  writeFileSync(join(dir, 'screen.txt'), SCREEN);
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  return { dir, stub, state, work: realpathSync(work) };
}

function answer(l: ReturnType<typeof lab>, args: string[]) {
  const inherited = defined(
    envWithoutGit({
      alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH'],
      dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_'],
    })
  );
  const agy = startFakeAgy(pinnedAgy);
  writeFileSync(join(l.dir, 'agy.pid'), String(agy.pid));
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync([join(SCRIPTS, 'agy-answer.sh'), 't2', ...args], {
      cwd: l.work,
      env: {
        ...inherited,
        PATH: BASE_PATH,
        HOME: l.dir,
        HC: l.stub,
        STUB_LAB: l.dir,
        OMCUSTOM_STATE_DIR: l.state,
        OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
        HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
        AGY_BIN: pinnedAgy,
      },
    });
  } finally {
    agy.stop();
  }
  const keysFile = join(l.dir, 'keys.txt');
  return {
    code: proc.exitCode,
    stdout: proc.stdout?.toString() ?? '',
    keys: existsSync(keysFile) ? readFileSync(keysFile, 'utf8').trim() : '',
  };
}

describe('agy-answer.sh --cwd fail-closed (#2073 L6)', () => {
  test('positive: an explicit empty --cwd presses no key (exit 5)', () => {
    const l = lab();
    const r = answer(l, ['--cwd', '']);
    expect(r.keys).toBe('');
    expect(r.code).toBe(5);
    expect(r.stdout).toContain('the delegation cwd is not an existing absolute directory');
  });

  test('positive: a relative --cwd presses no key (exit 5)', () => {
    const l = lab();
    const r = answer(l, ['--cwd', 'work']);
    expect(r.keys).toBe('');
    expect(r.code).toBe(5);
  });

  test('negative: a valid absolute --cwd still answers the allow-listed tool dialog', () => {
    const l = lab();
    const r = answer(l, ['--cwd', l.work]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/option1 tool:update_steps$/m);
    expect(r.keys).toBe('t2 enter');
  });

  test('positive: --cwd not given presses no key (exit 5, fail closed since #2073e)', () => {
    const l = lab();
    const r = answer(l, []);
    expect(r.keys).toBe('');
    expect(r.code).toBe(5);
    expect(r.stdout).toContain('no --cwd');
  });
});
