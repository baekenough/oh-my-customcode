import { describe, expect } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  agy,
  agyGet,
  answers,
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
    await launch(on, { env: { OMCUSTOM_HERDR_AGY_AUTOALLOW: '0' } });
    expect(labFile(on, 'keys.txt')).toBe('keys t9 enter\n');
  });

  const NOT_REPORTED = /agy does not report its folder-trust dialog|last status blocked, kind /;
  const NOT_THE_SCREEN = /the screen is not exactly agy's folder-trust dialog for/;
  const CHANGED = /the foreground process changed after the launch/;
  const other = (l: Lab, over: Record<string, unknown>) => ({
    foreground: { argv: ['agy'], cwd: l.wt, name: 'agy', pid: agy.pid, ...over },
  });
  const cases: Array<[string, (lab: Lab) => void, RegExp]> = [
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
    ['not turn 0', (l) => answers(l, 'get', get(l.wt, { turn: 1 })), /past turn 0/],
    [
      'the turn changed right before the key',
      (l) => answers(l, 'get', get(l.wt), get(l.wt, { turn: 1 })),
      /past turn 0/,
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
      // One look, except where something changes: that must stay refused, not only once.
      const wait = name.includes('after the launch') ? '4' : '2';
      const env = { HERDR_DELEGATE_IDLE_SECONDS: name.includes('changed') ? wait : '0' };
      expectRefused(lab, await launch(lab, { env }), why);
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
