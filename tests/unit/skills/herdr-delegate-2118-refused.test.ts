import { describe, expect } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expectFourLooks, fakeClock } from '../../helpers/herdr-fake-clock.js';
import {
  agy,
  agyGet,
  answers,
  codexGet,
  codexTrustScreen,
  cursorOnNo,
  executable,
  expectRefused,
  get,
  type Lab,
  labFile,
  launch,
  launchCodex,
  newLab,
  newRepo,
  SCRIPTS,
  spawn,
  TRUST_STATUS,
  test,
  trustScreen,
  useTrustLabs,
} from '../../helpers/herdr-trust-lab.js';

// herdr-delegate #2118: when agy's folder-trust dialog is left to a person.
// What it is about, and what was recorded: tests/helpers/herdr-trust-lab.ts.

useTrustLabs();

describe('anything else is left to a person (exit 9, no key)', () => {
  test('OMCUSTOM_HERDR_TRUST=0, off, false or no; no other variable turns it off', async () => {
    for (const value of ['0', 'off', 'FALSE', 'no']) {
      const lab = newLab();
      const env = {
        OMCUSTOM_HERDR_TRUST: value,
        OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
        HERDR_DELEGATE_IDLE_SECONDS: '0',
      };
      const r = await launch(lab, { env });
      expectRefused(lab, r, /not answered automatically: OMCUSTOM_HERDR_TRUST turns/);
      expect(r.stderr).toMatch(/Ask the user \(once for all children that show it\)/);
      expect(r.stderr).toMatch(/hc-launch: {3}\S+ send t9 /);
    }
    const on = newLab();
    const answered = await launch(on, { env: { OMCUSTOM_HERDR_AGY_AUTOALLOW: '0' } });
    expect(answered.code).toBe(0);
    expect(labFile(on, 'keys.txt')).toBe('keys t9 enter\n');
  });

  const NOT_REPORTED = /agy does not report its folder-trust dialog|last status blocked, kind /;
  const NOT_THE_SCREEN = /the screen is not exactly agy's folder-trust dialog for/;
  const CHANGED = /the foreground process changed after the launch/;
  const other = (l: Lab, over: Record<string, unknown>) => ({
    foreground: { argv: ['agy'], cwd: l.wt, name: 'agy', pid: agy.pid, ...over },
  });
  const TURN_MOVED = /the turn changed after the dialog appeared/;
  type Case = [string, (lab: Lab) => void, RegExp];
  const cases: Case[] = [
    [
      'the process changed after the launch',
      (l) => answers(l, 'get', agyGet(l.wt, 1, { status: null }), get(l.wt)),
      CHANGED,
    ],
    [
      'the process changed right before the key',
      (l) => answers(l, 'get', get(l.wt), agyGet(l.wt, 1)),
      CHANGED,
    ],
    [
      'argv[0] changed right before the key',
      (l) => answers(l, 'get', get(l.wt), get(l.wt, other(l, { argv: ['sh'] }))),
      CHANGED,
    ],
    [
      'the script of a wrapper changed right before the key',
      (l) => {
        const sh = (dir: string) => ({ argv: ['/bin/sh', executable(join(l.dir, dir, 'agy'))] });
        answers(l, 'get', get(l.wt, other(l, sh('one'))), get(l.wt, other(l, sh('two'))));
      },
      CHANGED,
    ],
    [
      'no argv in either answer of hc get (review L-2)',
      (l) => answers(l, 'get', get(l.wt, other(l, { argv: [] }))),
      /was not started as agy/,
    ],
    [
      'no argv right before the key',
      (l) => answers(l, 'get', get(l.wt), get(l.wt, other(l, { argv: null }))),
      CHANGED,
    ],
    [
      'an interpreter started with a relative script name',
      (l) => answers(l, 'get', get(l.wt, other(l, { argv: ['sh', './agy'] }))),
      /was not started as agy/,
    ],
    [
      'the foreground program is not the launched process',
      (l) => answers(l, 'get', get(l.wt, { pid: 1 })),
      /not the process this launch started/,
    ],
    [
      'past the start',
      (l) => answers(l, 'get', get(l.wt, { turn: 3 })),
      /past its start \(turn 3\)/,
    ],
    ...[true, '1', null, -1, 1.5].map(
      (turn): Case => [
        `a turn that is no count: ${JSON.stringify(turn)}`,
        (l) => answers(l, 'get', get(l.wt, { turn })),
        /past its start/,
      ]
    ),
    [
      'the turn changed right before the key',
      (l) => answers(l, 'get', get(l.wt), get(l.wt, { turn: 1 })),
      TURN_MOVED,
    ],
    [
      'the turn changed right before the key, from 1',
      (l) => answers(l, 'get', get(l.wt, { turn: 1 }), get(l.wt, { turn: 2 })),
      TURN_MOVED,
    ],
    [
      'the turn went back right before the key',
      (l) => answers(l, 'get', get(l.wt, { turn: 1 }), get(l.wt)),
      TURN_MOVED,
    ],
    [
      'another turn between two answers with the same one',
      (l) => {
        const at = (turn: number) => get(l.wt, { turn });
        answers(l, 'get', at(1), at(2), at(1));
      },
      TURN_MOVED,
    ],
    [
      'another kind of block (sign-in)',
      (l) => answers(l, 'get', get(l.wt, { status: { ...TRUST_STATUS, kind: 'auth' } })),
      NOT_REPORTED,
    ],
    [
      'another message',
      (l) => answers(l, 'get', get(l.wt, { status: { ...TRUST_STATUS, msg: 'Run this?' } })),
      NOT_REPORTED,
    ],
    [
      'another message right before the key',
      (l) => {
        const status = { ...TRUST_STATUS, msg: 'Run this?' };
        answers(l, 'get', get(l.wt), get(l.wt, { status }));
      },
      NOT_REPORTED,
    ],
    [
      'the cursor is on No',
      (l) => answers(l, 'screen', cursorOnNo(trustScreen(l.wt))),
      NOT_THE_SCREEN,
    ],
    [
      'the cursor moved between the two looks',
      (l) => answers(l, 'screen', trustScreen(l.wt), cursorOnNo(trustScreen(l.wt))),
      NOT_THE_SCREEN,
    ],
    [
      'a question instead of the status line, at the second look (third review, H-3)',
      (l) => answers(l, 'screen', trustScreen(l.wt), trustScreen(l.wt, 'Run this command?')),
      /does not end with the key hints/,
    ],
    [
      'the script of a wrapper changed to another name and back (third review, M-1)',
      (l) => {
        const sh = (name: string) => ({
          argv: ['/bin/sh', executable(join(l.dir, 'tools', name))],
        });
        const [mine, not] = [get(l.wt, other(l, sh('agy'))), get(l.wt, other(l, sh('other')))];
        answers(l, 'get', mine, not, mine);
      },
      CHANGED,
    ],
    [
      'argv[0] changed to another path of the same name (third review, M-1)',
      (l) => {
        const at = (dir: string) => get(l.wt, other(l, { argv: [join(l.dir, dir, 'agy')] }));
        answers(l, 'get', at('one'), at('two'));
      },
      CHANGED,
    ],
    [
      'the program works in another folder',
      (l) => answers(l, 'get', get(l.wt, other(l, { cwd: l.dir }))),
      /the terminal works in \S+, not in the delegation cwd/,
    ],
    [
      'the working folder changed right before the key',
      (l) => answers(l, 'get', get(l.wt), get(l.wt, other(l, { cwd: l.dir }))),
      /the terminal works in \S+, not in the delegation cwd/,
    ],
  ];
  for (const [name, arrange, why] of cases) {
    test(name, async () => {
      const lab = newLab();
      arrange(lab);
      // One look, except where something changes: that must stay refused, not only once. Four looks
      // then, on a fake clock, so that a slow one does not use up the limit (#2156).
      const env = name.includes('changed')
        ? { HERDR_DELEGATE_IDLE_SECONDS: '3', ...fakeClock(lab.dir) }
        : { HERDR_DELEGATE_IDLE_SECONDS: '0' };
      expectRefused(lab, await launch(lab, { env }), why);
      if ('BASH_ENV' in env) expectFourLooks(lab.dir);
    });
  }

  test('$HOME, also as a checkout, and as the repository codex would trust', async () => {
    const lab = newLab();
    newRepo(lab.dir);
    const why = /is \/, \$HOME or an ancestor of \$HOME/;
    expectRefused(lab, await launch(lab, { from: lab.dir, cwd: lab.dir }), why);
    const c = newLab();
    newRepo(c.dir); // dotfiles kept in git
    const cwd = join(c.dir, 'plain');
    mkdirSync(cwd);
    expectRefused(c, await launchCodex(c, { cwd, screen: codexTrustScreen(cwd, c.dir) }), why);
  });
});

test('hc-launch.sh: a terminal state that is neither live nor finished is not called an exit', async () => {
  for (const agent of [['agy'], ['codex', '--no-daemon']]) {
    const lab = newLab();
    const odd = { state: 'paused', status: null };
    const answer = agent[0] === 'agy' ? get(lab.wt, odd) : codexGet(lab.wt, null, odd);
    answers(lab, 'get', answer);
    const env = { HERDR_DELEGATE_IDLE_SECONDS: '0', HERDR_DELEGATE_REPORT_SECONDS: '0' };
    const r = await launch(lab, { agent, env });
    expect(r.code).toBe(9);
    expect(r.stderr).toContain("the terminal state 'paused' of t9, neither live nor finished");
    expect(r.stderr).not.toMatch(/exited|launch failed/);
  }
});

describe('a folder name with a format character (Unicode Cf)', () => {
  const names = { 'U+202E': 'a\u202ebc', 'U+200D': 'a\u200dbc' };
  const locales = ['en_US.UTF-8', 'ko_KR.UTF-8'];
  const FORMAT = /\p{Cf}/u;
  const place = (lab: Lab, name: string): string => {
    const cwd = join(lab.dir, name);
    mkdirSync(cwd);
    return cwd;
  };
  const PROGRAMS = ['agy', 'codex'] as const;
  const AGENTS = { agy: ['agy'], codex: ['codex', '--no-daemon'] };
  const ready = {
    agy: (cwd: string) => get(cwd, { status: { app: 'antigravity', state: 'idle' } }),
    codex: (cwd: string) => codexGet(cwd, null, { status: { app: 'codex', state: 'working' } }),
  };
  const start = (lab: Lab, cwd: string, program: string, env: Record<string, string>) =>
    program === 'agy' ? launch(lab, { cwd, env }) : launchCodex(lab, { cwd, env });

  for (const [point, name] of Object.entries(names)) {
    const code = `a\\u${point.slice(2).toLowerCase()}bc`;
    for (const program of PROGRAMS) {
      test(`${point}, ${program}: a person is announced, no key, nothing raw is printed`, async () => {
        for (const LC_ALL of locales) {
          const lab = newLab();
          const cwd = place(lab, name);
          const env = {
            LC_ALL,
            HERDR_DELEGATE_IDLE_SECONDS: '0',
            HERDR_DELEGATE_REPORT_SECONDS: '0',
          };
          const r = await start(lab, cwd, program, env);
          const out = r.stdout + r.stderr;
          expectRefused(lab, r, /the folder name holds a character that is not printable/);
          expect(out).not.toMatch(FORMAT);
          expect(out).toContain(`cwd=${lab.dir}/${code} `);
          expect(out).toMatch(/person must answer.*holds a character that is not printable/);
          expect(out).not.toMatch(/answered automatically$|answers automatically/m);
          // The program itself gets the real folder.
          expect(labFile(lab, 'run-args.txt')).toContain(`--cwd\n${cwd}\n`);
        }
      });

      test(`${point}, ${program}: without a dialog the folder works as before`, async () => {
        for (const LC_ALL of locales) {
          const lab = newLab();
          const cwd = place(lab, name);
          answers(lab, 'get', ready[program](cwd));
          const r = await launch(lab, { cwd, agent: AGENTS[program], env: { LC_ALL } });
          expect(r.code).toBe(0);
          expect(labFile(lab, 'keys.txt')).toBe('');
          expect(r.stdout + r.stderr).not.toMatch(FORMAT);
        }
      });
    }

    test(`${point}, codex: the person is announced once, whether or not the config can be read`, async () => {
      const setups: Array<[string, (home: string) => void, Record<string, string>]> = [
        ['no config', () => {}, {}],
        ['not TOML', (home) => writeFileSync(join(home, 'config.toml'), '{{'), {}],
        ['not a file', (home) => mkdirSync(join(home, 'config.toml')), {}],
        // On macOS this python3 is 3.9, without tomllib.
        ['the system python3', () => {}, { PATH: '/usr/bin:/bin' }],
      ];
      for (const [setup, arrange, env] of setups) {
        const lab = newLab();
        const cwd = place(lab, name);
        mkdirSync(join(lab.dir, 'codex-home'));
        arrange(join(lab.dir, 'codex-home'));
        const seams = { HERDR_DELEGATE_REPORT_SECONDS: '0', ...env };
        const r = await launchCodex(lab, { cwd, env: seams, merged: true });
        expect(r.code).toBe(9);
        const out = r.stdout;
        const before = out.slice(0, out.indexOf('hc-launch: name=a1'));
        expect({ setup, said: before.match(/a person must answer/g) }).toEqual({
          setup,
          said: ['a person must answer'],
        });
        expect(before).toMatch(
          /dialog if codex shows it for \S+: the folder name holds a character/
        );
        expect(out).not.toContain('answers automatically');
        expect(labFile(lab, 'keys.txt')).toBe('');
      }
    });

    test(`${point}: the other scripts show the code point as well`, async () => {
      const lab = newLab();
      const cwd = place(lab, name);
      const file = join(cwd, 'r.md');
      const brief = join(cwd, 'brief.md');
      writeFileSync(brief, '## Resource isolation\nx\n## Report back\nx\n');
      answers(lab, 'get', get(cwd, { status: { app: 'antigravity', state: 'idle' } }));
      answers(lab, 'screen', `at ${cwd}\n`);
      writeFileSync(join(lab.dir, 'ls.json'), '{"terminals":[{"address":"t9","state":"live"}]}');
      const calls: Array<[string, string[]]> = [
        ['hc-detect.sh', ['--cwd', cwd, '--codex']],
        ['hc-watch.sh', ['--results-only', file]],
        ['hc-watch.sh', ['t9', '--cwd', cwd, file]],
        ['hc-dispatch.sh', ['--no-watch', 't9', brief, file]],
        ['hc-dispatch.sh', ['--no-watch', 't9', join(cwd, 'none.md')]],
      ];
      for (const LC_ALL of locales) {
        for (const [script, args] of calls) {
          const env = { LC_ALL, HERDR_DELEGATE_CONFIRM_SECONDS: '0' };
          const r = await spawn(lab, [join(SCRIPTS, script), ...args], lab.repo, env);
          expect(r.code).toBeLessThan(128); // ended by itself, not by the limit of spawn()
          const out = r.stdout + r.stderr;
          expect({ script, args, raw: FORMAT.test(out) }).toEqual({ script, args, raw: false });
          expect(out).toContain(code);
        }
      }
    });
  }

  test('the table of hc-detect.sh: control characters and blanks other than the space are code points', async () => {
    const lab = newLab();
    for (const [blank, seen] of [
      [' ', 'a_b'],
      ['\u00a0', 'a\\u00a0b'],
      ['\u3000', 'a\\u3000b'],
      ['\u2028', 'a\\u2028b'],
      ['\t', 'a\\u0009b'],
      ['\n', 'a\\u000ab'],
      ['\u0085', 'a\\u0085b'],
    ] as const) {
      const cwd = place(lab, `a${blank}b`);
      answers(lab, 'get', get(cwd, { status: { app: 'antigravity', state: 'idle' } }));
      writeFileSync(join(lab.dir, 'ls.json'), '{"terminals":[{"address":"t9","state":"live"}]}');
      // A control character is refused in --cwd, but another terminal may work there.
      const args = [join(SCRIPTS, 'hc-detect.sh'), '--all'];
      const r = await spawn(lab, args, lab.repo, {});
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`t9\tantigravity\tidle\tno\t${lab.dir}/${seen}\n`);
    }
  });
});
