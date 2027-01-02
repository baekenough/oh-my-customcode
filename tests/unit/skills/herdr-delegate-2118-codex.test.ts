import { describe, expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectFourLooks, fakeClock } from '../../helpers/herdr-fake-clock.js';
import {
  agy,
  answers,
  CODEX_TRUST,
  CODEX_UPDATE_SCREEN,
  codex,
  codexGet,
  codexTrustScreen,
  executable,
  expectRefused,
  git,
  type Lab,
  labFile,
  launch,
  launchCodex,
  newLab,
  SCRIPTS,
  spawn,
  test,
  useTrustLabs,
} from '../../helpers/herdr-trust-lab.js';

// herdr-delegate #2118: codex's folder-trust dialog and its other startup records.
// What it is about, and what was recorded: tests/helpers/herdr-trust-lab.ts.

useTrustLabs();

// For a refusal that must last, or a terminal that answers differently later: four looks (one before
// each of 3 s, and the last one), on a fake clock, so that a slow look does not use up the limit and
// no case waits for it (#2156).
const severalLooks = (lab: Lab) => ({
  HERDR_DELEGATE_REPORT_SECONDS: '3',
  ...fakeClock(lab.dir),
});

describe('codex: the folder-trust dialog is answered once, by default', () => {
  test('one enter; the task is in its argv and is not sent again', async () => {
    const lab = newLab();
    const r = await launchCodex(lab);
    expect(r.stderr).not.toContain('not answered automatically');
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(labFile(lab, 'sent.txt')).toBe('');
    expect(r.code).toBe(0);
    expect(r.stdout).toContain(
      `answered codex's folder-trust dialog in t9: ${lab.repo} is now trusted, permanently ([projects."${lab.repo}"] in codex's config.toml)`
    );
  });

  // Recorded for codex: turn 0 at the dialog. Only agy has a start that counts as a turn.
  test('codex past turn 0 is left to a person', async () => {
    const lab = newLab();
    const r = await launchCodex(lab, { gets: [codexGet(lab.repo, CODEX_TRUST, { turn: 1 })] });
    expectRefused(lab, r, /the terminal is past turn 0/);
  });

  const accepted: Array<[string, (l: Lab) => Parameters<typeof launchCodex>[1]]> = [
    [
      'a linked worktree made by git: codex trusts the main checkout, and the output says so',
      (l) => {
        const [main, cwd] = [join(l.dir, 'real'), join(l.dir, 'real wt')];
        mkdirSync(main);
        git(main, 'init', '-q');
        git(main, 'commit', '-q', '--allow-empty', '-m', 'x');
        git(main, 'worktree', 'add', '-q', '-b', 'wt', cwd);
        return { cwd, screen: codexTrustScreen(cwd, main) };
      },
    ],
    [
      'a subfolder: codex trusts the repository',
      (l) => {
        mkdirSync(join(l.repo, 'sub'));
        return {
          cwd: join(l.repo, 'sub'),
          screen: codexTrustScreen(join(l.repo, 'sub'), l.repo),
        };
      },
    ],
    [
      'an npm install: node first, codex once the native program has replaced it',
      (l) => {
        const node = { argv: ['node', 'codex.js'], cwd: l.repo, name: 'node', pid: codex.pid };
        return {
          gets: [codexGet(l.repo, null, { foreground: node }), codexGet(l.repo, CODEX_TRUST)],
        };
      },
    ],
  ];
  test('also answered: started by the path of a file named codex, as the npm package does', async () => {
    const lab = newLab();
    const argv = ['/opt/x/vendor/aarch64-apple-darwin/bin/codex', '--no-daemon', '@TASK@'];
    const foreground = { argv, cwd: lab.repo, name: 'codex', pid: codex.pid };
    const r = await launchCodex(lab, { gets: [codexGet(lab.repo, CODEX_TRUST, { foreground })] });
    expect(r.code).toBe(0);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
  });

  for (const [name, arrange] of accepted) {
    test(`also answered: ${name}`, async () => {
      const lab = newLab();
      const r = await launchCodex(lab, { ...arrange(lab), env: severalLooks(lab) });
      expect(r.stderr).not.toContain('not answered automatically');
      expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
      expect(r.code).toBe(0);
      if (name.includes('checkout')) expect(r.stdout).toContain(`${lab.dir}/real is now trusted`);
    });
  }

  const screenWhy = /the screen is not exactly codex's folder-trust dialog for/;
  const refused: Array<[string, (l: Lab) => Parameters<typeof launchCodex>[1], RegExp]> = [
    ['OMCUSTOM_HERDR_TRUST=0', () => ({ env: { OMCUSTOM_HERDR_TRUST: '0' } }), /turns the auto/],
    [
      'the cursor on the second option',
      (l) => ({
        screen: codexTrustScreen(l.repo).replace('› 1.', '  1.').replace('  2.', '› 2.'),
      }),
      screenWhy,
    ],
    [
      'the update dialog on the screen, whatever the record says',
      () => ({ screen: CODEX_UPDATE_SCREEN }),
      screenWhy,
    ],
    [
      'an update record beside the trust record',
      (l) => ({
        gets: [
          codexGet(l.repo, {
            ...CODEX_TRUST,
            'startup/update': { app: 'codex', kind: 'question', state: 'blocked' },
          }),
        ],
      }),
      /startup\/trust \(codex, permission\), startup\/update \(codex, question\)/,
    ],
    [
      'the folder codex would trust changed during the second look (third review, H-4)',
      (l) => {
        const file = join(l.repo, '.git', 'worktrees', 'repo-wt', 'commondir');
        writeFileSync(join(l.dir, 'on-read.2.sh'), `echo '${l.wt}' > '${file}'\n`);
        return { cwd: l.wt, screen: codexTrustScreen(l.wt, l.repo), env: severalLooks(l) };
      },
      /the folder that codex would trust changed after the launch/,
    ],
    [
      "started under a release file's own name (deliberate, see SKILL.md)",
      (l) => {
        const argv = ['/opt/x/codex-aarch64-apple-darwin', '--no-daemon', '@TASK@'];
        const foreground = { argv, cwd: l.repo, name: 'codex', pid: codex.pid };
        return { gets: [codexGet(l.repo, CODEX_TRUST, { foreground })] };
      },
      /the foreground program was not started as codex/,
    ],
    [
      'agy instead of codex in the terminal',
      (l) => ({
        gets: [
          codexGet(l.repo, CODEX_TRUST, {
            pid: agy.pid,
            foreground: { argv: ['codex', '@TASK@'], cwd: l.repo, name: 'codex', pid: agy.pid },
          }),
        ],
      }),
      /the terminal runs \S+, not codex/,
    ],
  ];
  for (const [name, arrange, why] of refused) {
    test(`left to a person: ${name}`, async () => {
      const lab = newLab();
      const { env, ...opts } = arrange(lab) ?? {};
      const r = await launchCodex(lab, {
        ...opts,
        env: { HERDR_DELEGATE_REPORT_SECONDS: '0', ...env },
      });
      expectRefused(lab, r, why);
      if (env && 'BASH_ENV' in env) expectFourLooks(lab.dir);
      expect(r.stderr).toContain('blocked by a startup dialog');
    });
  }
});

describe('codex: the first answer of hc is what every later one is compared with (fourth review)', () => {
  const at = (l: Lab, records: unknown, over: Record<string, unknown>) =>
    codexGet(l.repo, records, {
      foreground: {
        argv: ['codex', '--no-daemon', '@TASK@'],
        cwd: l.repo,
        name: 'codex',
        pid: codex.pid,
        ...over,
      },
    });
  const script = (l: Lab, name: string) =>
    at(l, CODEX_TRUST, { argv: ['/bin/sh', executable(join(l.dir, 'tools', name)), '@TASK@'] });
  const path = (l: Lab, dir: string) =>
    at(l, CODEX_TRUST, { argv: [join(l.dir, dir, 'codex'), '--no-daemon', '@TASK@'] });
  const changes: Array<[string, (l: Lab) => string[]]> = [
    [
      'another foreground pid before the first startup record, the same terminal pid',
      (l) => [at(l, null, { pid: agy.pid }), at(l, CODEX_TRUST, {})],
    ],
    ['another path of the same name', (l) => [path(l, '.local/bin'), path(l, 'second')]],
    ['another script, then codex', (l) => [script(l, 'other'), script(l, 'codex')]],
    [
      'codex, another script, then codex (third review, M-1)',
      (l) => [script(l, 'codex'), script(l, 'other'), script(l, 'codex')],
    ],
  ];
  for (const [name, gets] of changes) {
    for (const firstMessage of [false, true]) {
      test(`${name}; ${firstMessage ? 'with' : 'without'} first_message`, async () => {
        const lab = newLab();
        const r = await launchCodex(lab, { gets: gets(lab), firstMessage, env: severalLooks(lab) });
        expectRefused(lab, r, /the foreground process changed after the launch/);
        expectFourLooks(lab.dir);
      });
    }
  }

  test('nothing changes, with first_message: answered as without it', async () => {
    const lab = newLab();
    const r = await launchCodex(lab, { firstMessage: true });
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(r.code).toBe(0);
  });

  // hc run may name the terminal's own pid only; recorded answers name neither.
  const ran = (lab: Lab, fields: Record<string, unknown>) =>
    writeFileSync(join(lab.dir, 'run.json'), JSON.stringify({ address: 't9', ...fields }));

  test("the terminal's pid of hc run is compared with the terminal's pid of hc get (fifth review)", async () => {
    for (const first of [{}, { first_message: { sent: true } }]) {
      const lab = newLab();
      ran(lab, { pid: agy.pid, ...first });
      const env = severalLooks(lab);
      expectRefused(lab, await launchCodex(lab, { env }), /process changed after the launch/);
      expectFourLooks(lab.dir);
    }
    // agy: the same rule for the other program and the send mode.
    const lab = newLab();
    ran(lab, { pid: codex.pid });
    const env = { HERDR_DELEGATE_IDLE_SECONDS: '3', ...fakeClock(lab.dir) };
    expectRefused(lab, await launch(lab, { env }), /process changed after the launch/);
    expectFourLooks(lab.dir);
  });

  test('a pid below `terminal` in the answer of hc run is compared as well', async () => {
    const nested = [
      { terminal: { pid: agy.pid } },
      { terminal: { foreground: { pid: agy.pid } } },
      { foreground: { argv: [] }, terminal: { foreground: { pid: agy.pid } } },
      { address: undefined, terminal: { address: 't9', pid: agy.pid } },
    ];
    for (const fields of nested) {
      const lab = newLab();
      ran(lab, fields);
      const env = severalLooks(lab);
      expectRefused(lab, await launchCodex(lab, { env }), /process changed after the launch/);
      expectFourLooks(lab.dir);
    }
  });

  test('an answer of hc get that has the process only below `terminal` gets no key', async () => {
    const lab = newLab();
    const { pid, foreground, ...rest } = JSON.parse(codexGet(lab.repo, CODEX_TRUST));
    const argv = ['codex', '--no-daemon', '@TASK@'];
    const below = { ...rest, terminal: { pid, foreground: { ...foreground, argv } } };
    const env = { HERDR_DELEGATE_REPORT_SECONDS: '0' };
    const r = await launchCodex(lab, { gets: [JSON.stringify(below)], env });
    expectRefused(lab, r, /the foreground program is not the process this launch started/);
  });

  test('the same pid of either kind in hc run: answered', async () => {
    const foreground = { pid: codex.pid };
    const both = { pid: codex.pid, foreground };
    for (const fields of [{ pid: codex.pid }, { foreground }, both, { terminal: both }]) {
      const lab = newLab();
      ran(lab, fields);
      expect((await launchCodex(lab)).code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    }
  });

  test('hc-launch.sh has one place that asks hc get', () => {
    const code = readFileSync(join(SCRIPTS, 'hc-launch.sh'), 'utf8').replace(/^ *#.*$/gm, '');
    expect(code.match(/"\$HC_BIN"\s+get\b/g)).toHaveLength(1);
    expect(code).not.toMatch(/\bhd_probe\b|\bhc get --json [^$]/);
  });
});

describe('blocked startup records (codex 0.178.0)', () => {
  test('the update dialog is named, never answered, and the child is not called gone', async () => {
    const lab = newLab();
    answers(
      lab,
      'get',
      codexGet(lab.wt, {
        'startup/update': { app: 'codex', kind: 'question', state: 'blocked' },
        'startup/x\u001b[31m': { app: 'codex', kind: 'permission', state: 'blocked' },
        'startup/done': { app: 'codex', kind: 'question', state: 'done' },
      })
    );
    answers(lab, 'screen', CODEX_UPDATE_SCREEN);
    const env = { OMCUSTOM_HERDR_AGY_AUTOALLOW: '1', HERDR_DELEGATE_REPORT_SECONDS: '0' };
    const r = await launch(lab, { agent: ['codex', '--no-daemon'], env });
    expectRefused(
      lab,
      r,
      /blocked by a startup dialog: startup\/update \(codex, question\), startup\/x\?\[31m \(codex, permission\)\. Ask the user/
    );
    expect(r.stderr).toContain('do not press a key there yourself');
    expect(r.stderr).not.toContain('has not reported');
    expect(r.stderr).not.toContain('startup/done');
  });

  const watch = (lab: Lab) =>
    spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), 't9'], lab.repo, {
      HERDR_DELEGATE_CONFIRM_SECONDS: '0',
    });

  test('hc-watch.sh names the record, and a person is needed: the agent has not exited', async () => {
    const lab = newLab();
    const update = { 'startup/update': { app: 'codex', kind: 'question', state: 'blocked' } };
    answers(lab, 'get', codexGet(lab.wt, update));
    const r = await watch(lab);
    expect(r.stdout).toMatch(
      /^result {3}: blocked by a startup dialog: startup\/update \(codex, question\); ask the user .* \(exit 5\)$/m
    );
    expect(r.code).toBe(5);
    answers(lab, 'get', codexGet(lab.wt, CODEX_TRUST));
    const trust = await watch(lab);
    expect(trust.stdout).toContain('startup/trust (codex, permission)');
    expect(trust.code).toBe(5);
    expect(labFile(lab, 'keys.txt')).toBe('');
  });

  test('without such a record the old "not reported" message stays', async () => {
    const lab = newLab();
    answers(lab, 'get', codexGet(lab.wt, null));
    const r = await launch(lab, { agent: ['codex', '--no-daemon'] });
    expectRefused(lab, r, /has not reported its agent yet/);
  });
});

// hc-lib.sh hd_state: one rule for hc-watch.sh and hc-dispatch.sh. The first answer of hc get
// is the row; times are 0, so that what lasts is judged at once.
describe('terminal state x foreground x status: exit code and words', () => {
  const ALL_EXITS = /agent exited|terminal finished|terminal not found/;
  const TRUST = CODEX_TRUST;
  const DONE = { 'startup/trust': { ...CODEX_TRUST['startup/trust'], state: 'done' } };
  const status = (state: string) => ({ status: { app: 'codex', state } });
  const zsh = { argv: ['-zsh'], name: 'zsh', pid: codex?.pid };
  const NAMED = /blocked by a startup dialog: startup\/trust \(codex, permission\); ask the user/;
  const EXITED = /agent exited to the shell \(no agent status; foreground: zsh\)/;
  const SILENT =
    /no agent status is reported \(status: \S+, foreground: \S+\); that is no evidence/;
  type Row = [string, string | ((l: Lab) => string), number, RegExp, number, RegExp];
  const rows: Row[] = [
    ['missing', 'exit 3', 4, /terminal not found/, 1, /not found or hc get failed/],
    ['hc get fails', 'exit 1', 7, /hc get keeps failing/, 1, /not found or hc get failed/],
    [
      'finished, whatever the status says',
      (l) => codexGet(l.repo, null, { state: 'finished', exit_code: 0, ...status('idle') }),
      4,
      /terminal finished \(exit_code 0\)/,
      1,
      /is not live \(finished\)/,
    ],
    [
      'neither live nor finished',
      (l) => codexGet(l.repo, null, { state: 'paused' }),
      9,
      /neither live nor finished/,
      1,
      /is not live \(paused\)/,
    ],
    [
      'live, a shell, no status',
      (l) => codexGet(l.repo, null, { foreground: zsh }),
      4,
      EXITED,
      1,
      EXITED,
    ],
    [
      'live, a shell, no status, hc still names the agent',
      (l) => codexGet(l.repo, null, { foreground: zsh, agent: 'codex' }),
      4,
      EXITED,
      1,
      EXITED,
    ],
    [
      'live, a shell, no status, a startup record left behind',
      (l) => codexGet(l.repo, TRUST, { foreground: zsh }),
      4,
      EXITED,
      1,
      EXITED,
    ],
    [
      'live, codex, no status, a blocked startup record',
      (l) => codexGet(l.repo, TRUST),
      5,
      NAMED,
      1,
      NAMED,
    ],
    [
      'live, nothing in the foreground, a blocked startup record',
      (l) => codexGet(l.repo, TRUST, { foreground: null }),
      5,
      NAMED,
      1,
      NAMED,
    ],
    ['live, codex, no status', (l) => codexGet(l.repo, null), 9, SILENT, 1, SILENT],
    [
      'live, codex, no status, the startup record is done',
      (l) => codexGet(l.repo, DONE),
      9,
      SILENT,
      1,
      SILENT,
    ],
    [
      'live, nothing in the foreground, no status',
      (l) => codexGet(l.repo, null, { foreground: null }),
      9,
      SILENT,
      1,
      SILENT,
    ],
    [
      'live, codex, a status that is not known',
      (l) => codexGet(l.repo, null, status('starting')),
      9,
      SILENT,
      1,
      SILENT,
    ],
    [
      'live, blocked',
      (l) => codexGet(l.repo, null, status('blocked')),
      5,
      /blocked: a person is needed/,
      1,
      /status is 'blocked': a person is needed/,
    ],
    [
      'live, error',
      (l) => codexGet(l.repo, null, status('error')),
      5,
      /error: read why/,
      1,
      /status is 'error': a person is needed/,
    ],
    [
      'live, working',
      (l) => codexGet(l.repo, null, status('working')),
      3,
      /max time reached/,
      1,
      /is 'working'; refusing/,
    ],
    ['live, idle', (l) => codexGet(l.repo, null, status('idle')), 0, /stopped \(idle\)/, 0, /^/],
    [
      'live, a shell, but the agent reports idle',
      (l) => codexGet(l.repo, null, { foreground: zsh, ...status('idle') }),
      0,
      /stopped \(idle\)/,
      0,
      /^/,
    ],
    ['live, done', (l) => codexGet(l.repo, null, status('done')), 0, /stopped \(done\)/, 0, /^/],
  ];
  const arranged = (answer: Row[1]): Lab => {
    const lab = newLab();
    answers(lab, 'get', typeof answer === 'string' ? answer : answer(lab));
    answers(lab, 'screen', '');
    return lab;
  };
  const watch = (lab: Lab, env: Record<string, string> = {}) =>
    spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), 't9'], lab.repo, {
      HERDR_DELEGATE_CONFIRM_SECONDS: '0',
      HERDR_DELEGATE_RETRY_SECONDS: '0',
      HERDR_DELEGATE_REPORT_SECONDS: '0',
      HERDR_DELEGATE_MAX_SECONDS: '0',
      ...env,
    });
  const dispatch = (lab: Lab) => {
    const brief = join(lab.dir, 'brief.md');
    const file = `Result file: \`${join(lab.dir, 'out', 'r.md')}\`\n`;
    writeFileSync(brief, `## Resource isolation\n${file}## Report back\nx\n`);
    const args = ['--no-watch', '--no-report', 't9', brief];
    return spawn(lab, [join(SCRIPTS, 'hc-dispatch.sh'), ...args], lab.repo, {});
  };

  for (const [name, answer, code, words, refused, why] of rows) {
    test(`hc-watch.sh: ${name}: exit ${code}`, async () => {
      const r = await watch(arranged(answer));
      expect(r.stdout.match(/^result {3}: .*$/m)?.[0]).toMatch(words);
      expect(r.code).toBe(code);
      if (code !== 4) expect(r.stdout + r.stderr).not.toMatch(ALL_EXITS);
    });

    test(`hc-dispatch.sh: ${name}: ${refused === 0 ? 'sent' : 'nothing sent'}`, async () => {
      const lab = arranged(answer);
      const r = await dispatch(lab);
      expect({ code: r.code, sent: labFile(lab, 'sent.txt') !== '' }).toEqual({
        code: refused,
        sent: refused === 0,
      });
      expect(r.stderr).toMatch(why);
      if (code !== 4) expect(r.stderr).not.toMatch(/agent exited|terminal finished/);
    });
  }

  test('hc-launch.sh: a shell with the agent still named by hc is an exit as well: exit 4', async () => {
    const lab = newLab();
    const argv = ['-zsh', '@TASK@']; // keeps the delivery proof of the launch
    const foreground = { ...zsh, argv, cwd: lab.repo };
    answers(lab, 'get', codexGet(lab.repo, null, { foreground, agent: 'codex' }));
    const env = { HERDR_DELEGATE_REPORT_SECONDS: '0' };
    const r = await launch(lab, { cwd: lab.repo, agent: ['codex', '--no-daemon'], env });
    expect(r.code).toBe(4);
    expect(r.stderr).toContain('no longer the foreground program of t9 (status -, foreground zsh)');
  });

  test('hc-launch.sh: agy was idle, then a shell with agy still named: exit 4, sent once', async () => {
    const lab = newLab();
    const agent = 'antigravity';
    const idle = { agent, status: { app: agent, state: 'idle' } };
    const shell = { agent, status: null, foreground: { ...zsh, cwd: lab.wt } };
    answers(lab, 'get', codexGet(lab.wt, null, idle), codexGet(lab.wt, null, shell));
    const r = await launch(lab);
    expect(r.code).toBe(4);
    expect(labFile(lab, 'sent.txt').match(/^send /gm)).toHaveLength(1);
  });

  test('hc-watch.sh: a gap in the status is asked again: the next answer decides', async () => {
    const gap = (l: Lab) => codexGet(l.repo, null);
    for (const [next, code] of [
      [status('idle'), 0],
      [{ foreground: zsh }, 4],
      [{ state: 'finished' }, 4],
    ] as const) {
      const lab = newLab();
      answers(lab, 'get', gap(lab), gap(lab), codexGet(lab.repo, null, next));
      answers(lab, 'screen', '');
      const env = { HERDR_DELEGATE_REPORT_SECONDS: '20', HERDR_DELEGATE_MAX_SECONDS: '30' };
      expect((await watch(lab, env)).code).toBe(code);
    }
  });

  test('hc-watch.sh: the gap lasts: exit 9 at the limit, after more than one question', async () => {
    const lab = arranged((l) => codexGet(l.repo, null));
    const env = { ...severalLooks(lab), HERDR_DELEGATE_MAX_SECONDS: '600' };
    const r = await watch(lab, env);
    expect(r.code).toBe(9);
    expect(r.stdout).toMatch(/not reported for 3 s: .* do not resend, and leave it running/);
    expectFourLooks(lab.dir);
  });

  const second: Array<[string, string | ((l: Lab) => string), RegExp]> = [
    ['a startup dialog', (l) => codexGet(l.repo, TRUST), NAMED],
    ['a shell', (l) => codexGet(l.repo, null, { foreground: zsh }), EXITED],
    ['no status', (l) => codexGet(l.repo, null), SILENT],
    ['blocked', (l) => codexGet(l.repo, null, status('blocked')), /status is 'blocked': a person/],
    ['working', (l) => codexGet(l.repo, null, status('working')), /status is 'working'/],
    ['finished', (l) => codexGet(l.repo, null, { state: 'finished' }), /terminal finished/],
    ['hc get fails', 'exit 1', /hc get t9 failed right before the send, so its state is unknown/],
    ['missing', 'exit 3', /hc get t9 failed right before the send, so its state is unknown/],
  ];
  for (const [name, answer, why] of second) {
    test(`hc-dispatch.sh: done, then ${name}: nothing sent, the second answer is named`, async () => {
      const lab = newLab();
      const next = typeof answer === 'string' ? answer : answer(lab);
      answers(lab, 'get', codexGet(lab.repo, null, status('done')), next);
      const r = await dispatch(lab);
      expect({ code: r.code, sent: labFile(lab, 'sent.txt') }).toEqual({ code: 1, sent: '' });
      expect(r.stderr).toMatch(why);
      expect(r.stderr).not.toContain("'done'");
      expect(labFile(lab, 'calls.log').match(/^get /gm)).toHaveLength(2);
    });
  }
});
