import { describe, expect } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
  test,
  useTrustLabs,
} from '../../helpers/herdr-trust-lab.js';

// herdr-delegate #2118: codex's folder-trust dialog and its other startup records.
// What it is about, and what was recorded: tests/helpers/herdr-trust-lab.ts.

useTrustLabs();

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
  for (const [name, arrange] of accepted) {
    test(`also answered: ${name}`, async () => {
      const lab = newLab();
      const env = { HERDR_DELEGATE_REPORT_SECONDS: '5' };
      const r = await launchCodex(lab, { ...arrange(lab), env });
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
        const env = { HERDR_DELEGATE_REPORT_SECONDS: '2' };
        return { cwd: l.wt, screen: codexTrustScreen(l.wt, l.repo), env };
      },
      /the folder that codex would trust changed after the launch/,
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
        const env = { HERDR_DELEGATE_REPORT_SECONDS: '2' };
        const r = await launchCodex(lab, { gets: gets(lab), firstMessage, env });
        expectRefused(lab, r, /the foreground process changed after the launch/);
      });
    }
  }

  test('nothing changes, with first_message: answered as without it', async () => {
    const lab = newLab();
    const r = await launchCodex(lab, { firstMessage: true });
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(r.code).toBe(0);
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

  test('without such a record the old "not reported" message stays', async () => {
    const lab = newLab();
    answers(lab, 'get', codexGet(lab.wt, null));
    const r = await launch(lab, { agent: ['codex', '--no-daemon'] });
    expectRefused(lab, r, /has not reported its agent yet/);
  });
});
