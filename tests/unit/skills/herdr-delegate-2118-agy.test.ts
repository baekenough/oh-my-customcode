import { describe, expect } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  agy,
  agyGet,
  answers,
  cursorOnNo,
  expectRefused,
  get,
  homeAgy,
  type Lab,
  type LaunchOpts,
  labFile,
  launch,
  newLab,
  newRepo,
  PYTHON3,
  pinnedAgy,
  recordedAgy,
  SCRIPTS,
  settings,
  spawn,
  test,
  trustScreen,
  useTrustLabs,
  withSettings,
} from '../../helpers/herdr-trust-lab.js';

// herdr-delegate #2118: agy's folder-trust dialog, answered; what stays separate from it.
// What it is about, and what was recorded: tests/helpers/herdr-trust-lab.ts.

useTrustLabs();

describe('agy: the folder-trust dialog is answered once, by default', () => {
  test('one enter, then the task line is sent once', async () => {
    const lab = newLab();
    const auth = { app: 'antigravity', state: 'blocked', kind: 'auth', msg: 'Sign in required' };
    // Recorded on a first launch: no status, then a transient auth block, then the dialog.
    answers(lab, 'get', get(lab.wt, { status: null }), get(lab.wt, { status: auth }), get(lab.wt));
    const r = await launch(lab, { env: { HERDR_DELEGATE_IDLE_SECONDS: '10' } });
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(r.code).toBe(0);
    expect(labFile(lab, 'sent.txt').match(/^send --json --if idle t9 Read "/gm)).toHaveLength(1);
    expect(r.stdout).toMatch(/pre-check \(read-only\): .* it is answered automatically$/m);
    expect(r.stdout).toContain(
      `answered agy's folder-trust dialog in t9: ${lab.wt} is now trusted, permanently (trustedWorkspaces in agy's settings.json)`
    );
    expect(r.stdout + r.stderr).not.toContain('never-print-me');
    expect(labFile(lab, 'calls.log')).not.toContain('--force');
  });

  // hc counts a turn each time the status leaves `working`; agy 1.6.6 says `working` at its start.
  for (const version of ['1.6.6', '1.6.7'] as const) {
    test(`agy ${version} as recorded: the start itself was turn 1`, async () => {
      const lab = newLab();
      const recorded = recordedAgy(version, lab.wt);
      expect(JSON.parse(recorded.get).turn).toBe(1);
      const starting = get(lab.wt, { status: { app: 'antigravity', state: 'working' } });
      answers(lab, 'get', get(lab.wt, { status: null }), starting, recorded.get);
      answers(lab, 'screen', recorded.screen);
      const r = await launch(lab, { env: { HERDR_DELEGATE_IDLE_SECONDS: '10' } });
      expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
      expect(r.code).toBe(0);
      expect(labFile(lab, 'sent.txt').match(/^send --json --if idle t9 Read "/gm)).toHaveLength(1);
    });
  }

  const nearMisses: Array<[string, (screen: string, l: Lab) => string, RegExp]> = [
    ['another folder', (s, l) => s.replace(l.wt, l.repo), /is not exactly agy's folder-trust/],
    ['the cursor on No', (s) => cursorOnNo(s), /is not exactly agy's folder-trust/],
    ['a line more below', (s) => `${s}Run this command?\n`, /does not end with the key hints/],
  ];
  for (const [name, change, why] of nearMisses) {
    test(`agy 1.6.7 as recorded, but ${name}: no key`, async () => {
      const lab = newLab();
      const recorded = recordedAgy('1.6.7', lab.wt);
      const screen = change(recorded.screen, lab);
      expect(screen).not.toBe(recorded.screen);
      answers(lab, 'get', recorded.get);
      answers(lab, 'screen', screen);
      expectRefused(lab, await launch(lab), why);
    });
  }

  test('a sign-in block before the dialog may count one more turn', async () => {
    const lab = newLab();
    const auth = { app: 'antigravity', state: 'blocked', kind: 'auth', msg: 'Sign in required' };
    answers(lab, 'get', get(lab.wt, { status: auth, turn: 1 }), get(lab.wt, { turn: 2 }));
    const r = await launch(lab, { env: { HERDR_DELEGATE_IDLE_SECONDS: '10' } });
    expect({ code: r.code, keys: labFile(lab, 'keys.txt') }).toEqual({
      code: 0,
      keys: 'keys t9 enter\n',
    });
  });

  test('a trust dialog after the task line was sent is left alone', async () => {
    const lab = newLab();
    const idle = get(lab.wt, { status: { app: 'antigravity', state: 'idle' }, turn: 1 });
    answers(lab, 'get', idle, get(lab.wt, { turn: 1 }));
    await launch(lab);
    expect(labFile(lab, 'sent.txt')).toContain('send --json --if idle t9');
    expect(labFile(lab, 'keys.txt')).toBe('');
  });

  const accepted: Array<[string, (l: Lab) => LaunchOpts & { screen?: string }]> = [
    [
      '$HOME kept in git, agy below it, a folder outside any other repository (review N-3)',
      (l) => {
        newRepo(l.dir);
        const cwd = join(l.dir, 'plain');
        mkdirSync(cwd);
        answers(l, 'get', agyGet(cwd, homeAgy(l).pid));
        return { cwd, from: cwd };
      },
    ],
    [
      'a repository named worktrees in $HOME, agy below $HOME (review N-4)',
      (l) => {
        const cwd = newRepo(join(l.dir, 'worktrees'));
        answers(l, 'get', agyGet(cwd, homeAgy(l).pid));
        return { cwd, from: cwd };
      },
    ],
    [
      'a folder that is not in any repository, with a space in its name',
      (l) => {
        const cwd = join(l.dir, 'plain folder');
        mkdirSync(cwd);
        return { cwd };
      },
    ],
    [
      'a composed name on the screen for a decomposed one on disk (macOS)',
      (l) => {
        const cwd = join(l.dir, '한글'.normalize('NFD'));
        mkdirSync(cwd);
        return { cwd, screen: trustScreen(cwd.normalize('NFC')) };
      },
    ],
    [
      'a shell wrapper (Homebrew cask) that becomes agy before the dialog',
      (l) => {
        const sh = { argv: ['/bin/sh', 'agy'], cwd: l.wt, name: 'sh', pid: agy.pid };
        answers(l, 'get', get(l.wt, { status: null, foreground: sh }), get(l.wt));
        return { env: { HERDR_DELEGATE_IDLE_SECONDS: '5' } };
      },
    ],
    ['an unreadable settings file', (l) => withSettings(l, 'x')],
    ['a folder the settings already list', (l) => withSettings(l, { trustedWorkspaces: [l.wt] })],
    [
      'a --cwd given through a symlink: launched and trusted by its physical path',
      (l) => {
        symlinkSync(l.wt, join(l.dir, 'alias'));
        answers(l, 'get', get(l.wt));
        writeFileSync(
          join(l.dir, 'get.after.json'),
          get(l.wt, { status: { app: 'antigravity', state: 'idle' } })
        );
        return { cwd: join(l.dir, 'alias'), screen: trustScreen(l.wt) };
      },
    ],
  ];
  for (const [name, arrange] of accepted) {
    test(`also answered: ${name}`, async () => {
      const lab = newLab();
      const { screen, ...opts } = arrange(lab);
      if (screen) answers(lab, 'screen', screen);
      const r = await launch(lab, opts);
      expect(r.stderr).not.toContain('not answered automatically');
      expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
      expect(r.code).toBe(0);
    });
  }

  test('still blocked after the key: not pressed again, exit 9', async () => {
    const lab = newLab();
    writeFileSync(join(lab.dir, 'get.after.json'), get(lab.wt));
    const r = await launch(lab);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(labFile(lab, 'sent.txt')).toBe('');
    expect(r.code).toBe(9);
    expect(r.stderr).toMatch(/enter was pressed once and is not pressed again/);
  });
});

describe('the scripts that answer tool dialogs', () => {
  test('hc-watch.sh / agy-answer.sh keep refusing the dialog, with every opt-in on', async () => {
    const lab = newLab();
    answers(lab, 'get', get(lab.wt));
    answers(lab, 'screen', trustScreen(lab.wt));
    const env = {
      AGY_BIN: pinnedAgy,
      OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
      OMCUSTOM_HERDR_AGY_PERSIST: '1',
      HERDR_DELEGATE_CONFIRM_SECONDS: '0',
    };
    const args = ['t9', '--cwd', lab.wt];
    const a = await spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), ...args], lab.repo, env);
    expect(a.code).toBe(5);
    expect(a.stdout).toContain('not a recognized agy permission dialog');
    const w = await spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), ...args], lab.repo, env);
    expect(w.code).toBe(5);
    expect(labFile(lab, 'keys.txt')).toBe('');
  });

  test('agy-dialog.py answers with a word: `reject` exits 0, and no caller presses on it', async () => {
    const lab = newLab();
    answers(lab, 'screen', cursorOnNo(trustScreen(lab.wt)));
    const dialog = (...args: string[]) =>
      Bun.spawnSync([PYTHON3, '-I', '-B', join(SCRIPTS, 'agy-dialog.py'), ...args], {
        stdin: Buffer.from(cursorOnNo(trustScreen(lab.wt))),
        env: { PATH: '/usr/bin:/bin', HOME: lab.dir },
      });
    for (const args of [['--trust', 'agy', '--cwd', lab.wt], ['--cwd', lab.wt], ['--bad']]) {
      const said = dialog(...args);
      expect(said.stdout.toString()).toMatch(/^reject [^\n]+\n$/);
      expect(said.exitCode).toBe(0);
    }
    const r = await launch(lab, { env: { HERDR_DELEGATE_IDLE_SECONDS: '0' } });
    expect(r.code).toBe(9);
    const env = { AGY_BIN: pinnedAgy, OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };
    const args = [join(SCRIPTS, 'agy-answer.sh'), 't9', '--cwd', lab.wt];
    expect((await spawn(lab, args, lab.repo, env)).code).toBe(5);
    expect(labFile(lab, 'keys.txt')).toBe('');
    // These two are all the callers that ask for a verdict.
    const callers = ['agy-allow', 'agy-answer', 'hc-detect', 'hc-dispatch', 'hc-launch']
      .concat(['hc-lib', 'hc-report', 'hc-watch'])
      .flatMap((name) => {
        const code = readFileSync(join(SCRIPTS, `${name}.sh`), 'utf8').replace(/^ *#.*$/gm, '');
        return [...code.matchAll(/agy-dialog\.py"(?! --signature)/g)].map(() => name);
      });
    expect(callers).toEqual(['agy-answer', 'hc-launch']);
  });

  test('agy-answer.sh: an agy on PATH that links into the project is skipped, like hc (F-4)', async () => {
    const lab = newLab();
    const mine = join(lab.dir, 'mine');
    mkdirSync(mine);
    copyFileSync(pinnedAgy, join(lab.wt, 'agy'));
    symlinkSync(join(lab.wt, 'agy'), join(mine, 'agy'));
    answers(lab, 'get', get(lab.wt));
    answers(
      lab,
      'screen',
      '╭──╮\n│ Grant requested permission?\n│ tool:update_steps\n│ › 1. Yes\n╰──╯'
    );
    const env = {
      OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
      HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
      PATH: `${mine}:${join(pinnedAgy, '..')}:/usr/bin:/bin`,
    };
    const args = ['t9', '--cwd', lab.wt];
    await spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), ...args], lab.repo, env);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
  });
});

test('a tool dialog of an agy below a $HOME that is kept in git is answered (review N-3)', async () => {
  const lab = newLab();
  newRepo(lab.dir);
  const cwd = join(lab.dir, 'plain');
  mkdirSync(cwd);
  answers(lab, 'get', agyGet(cwd, homeAgy(lab).pid));
  answers(
    lab,
    'screen',
    '╭──╮\n│ Grant requested permission?\n│ tool:update_steps\n│ › 1. Yes\n╰──╯'
  );
  const env = {
    AGY_BIN: join(lab.dir, '.local', 'bin', 'agy'),
    OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
    HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
  };
  await spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), 't9', '--cwd', cwd], cwd, env);
  expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
});

describe('agy trust pre-check (read-only)', () => {
  const OFF = { OMCUSTOM_HERDR_TRUST: '0' };
  const NOT_LISTED = /is not in agy's trustedWorkspaces, so agy will show its folder-trust dialog/;

  test('trusted only as the exact folder; anything unreadable cannot decide; nothing is refused', async () => {
    const cases: Array<[string, (l: Lab) => unknown, RegExp]> = [
      ['listed', (l) => ({ trustedWorkspaces: [l.wt] }), /is in agy's trustedWorkspaces$/m],
      ['only parents', (l) => ({ trustedWorkspaces: [l.dir, l.repo, '/'] }), NOT_LISTED],
      ['a trailing slash', (l) => ({ trustedWorkspaces: [`${l.wt}/`] }), NOT_LISTED],
      ['no list', () => ({}), NOT_LISTED],
      ['not a list', (l) => ({ trustedWorkspaces: l.wt }), /cannot decide .*is not a list/],
      ['not JSON', () => '{"SECRET":"never-print-me"', /cannot decide .*is not a JSON object/],
      ['too large', () => ({ x: 'S'.repeat(1 << 20) }), /cannot decide .*larger than 1 MiB/],
    ];
    await Promise.all(
      cases.map(async ([name, value, want]) => {
        const lab = newLab();
        settings(lab, value(lab));
        answers(lab, 'get', get(lab.wt, { status: { app: 'antigravity', state: 'idle' } }));
        const r = await launch(lab, { env: OFF, merged: true });
        expect({ name, code: r.code }).toEqual({ name, code: 0 });
        const out = r.stdout;
        expect(out).toMatch(want);
        expect(out.indexOf('trust pre-check')).toBeLessThan(out.indexOf('hc-launch: name=a1'));
        expect(out).not.toContain('never-print-me');
      })
    );
  });

  test('a linked settings file is not followed; codex gets no agy pre-check', async () => {
    const lab = newLab();
    const file = join(lab.dir, '.gemini', 'antigravity-cli', 'settings.json');
    rmSync(file);
    writeFileSync(join(lab.dir, 'elsewhere.json'), JSON.stringify({ trustedWorkspaces: [lab.wt] }));
    symlinkSync(join(lab.dir, 'elsewhere.json'), file);
    answers(lab, 'get', get(lab.wt, { status: { app: 'antigravity', state: 'idle' } }));
    const r = await launch(lab, { env: OFF });
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/cannot decide whether agy trusts .*symbolic link/);
    const c = newLab();
    const s = await launch(c, { env: OFF, agent: ['claude'] });
    expect(s.stdout + s.stderr).not.toContain('agy trust pre-check');
  });
});
