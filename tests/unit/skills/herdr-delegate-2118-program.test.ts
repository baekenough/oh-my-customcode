import { test as bunTest, describe, expect } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { startFakeAgy } from '../../helpers/fake-agy.js';
import {
  agyGet,
  answers,
  executable,
  expectRefused,
  judge,
  type Lab,
  labFile,
  launch,
  launchCodex,
  launchWrapped,
  newLab,
  newRepo,
  PYTHON3,
  pinnedAgy,
  SCRIPTS,
  SLOW_TEST_MS,
  spawn,
  test,
  useTrustLabs,
  wrapped,
} from '../../helpers/herdr-trust-lab.js';

// herdr-delegate #2118: which program may get the key; templates; worktree.py.
// What it is about, and what was recorded: tests/helpers/herdr-trust-lab.ts.

useTrustLabs();

describe('the process that gets the key', () => {
  test('a wrapper that waits for the real program is followed through its process group', async () => {
    for (const argv of [
      () => ['/usr/local/bin/agy'],
      (l: Lab) => ['/bin/sh', executable(join(l.dir, 'tools', 'agy'))],
    ]) {
      const lab = newLab();
      const r = await launchWrapped(lab, '/bin/sh', argv(lab));
      expect(r.stderr).not.toContain('not answered automatically');
      expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    }
  });

  test('an impostor in the foreground, whatever it runs in its process group (review N-2)', async () => {
    const inside = /the program \S+ is inside the delegation cwd/;
    const lab = newLab();
    const impostor = executable(join(lab.dir, 'impostor'));
    expectRefused(lab, await launchWrapped(lab, impostor, ['impostor']), /was not started as agy/);
    const open = executable(join(lab.dir, 'open', 'impostor'));
    chmodSync(join(open, '..'), 0o777);
    const mine = executable(join(lab.wt, 'agy'));
    const own = executable(join(lab.wt, 'impostor'));
    const said = [
      await wrapped(own, {}, (pid) => judge(lab, pid)),
      await wrapped('/bin/sh', {}, (pid) => judge(lab, pid, mine)),
      // A sound wrapper, but the agy it runs lies in the project.
      await wrapped('/bin/sh', { member: mine }, (pid) => judge(lab, pid)),
      await wrapped(open, {}, (pid) => judge(lab, pid)),
      await wrapped('/bin/sh', { signal: 'SIGSTOP' }, (pid) => judge(lab, pid)),
      await wrapped('/bin/sh', {}, (pid) => judge(lab, pid)),
    ];
    for (const text of said.slice(0, 3)) expect(text).toMatch(inside);
    expect(said[3]).toMatch(/is writable by everyone/);
    expect(said[4]).toMatch(/is stopped or traced/);
    expect(said[5]).toBe(`answer trust ${lab.wt}\n`);
  });

  test('a program owned by another user', () => {
    const code = [
      'import importlib.util, os, sys',
      's = importlib.util.spec_from_file_location("d", sys.argv[1])',
      'm = importlib.util.module_from_spec(s)',
      's.loader.exec_module(m)',
      'uid = os.stat(sys.argv[2]).st_uid + 1',
      'm.os.getuid = lambda: uid',
      'print(m.trust_file_reason(sys.argv[2], "/usr"))',
    ].join('\n');
    // Owned by root it would be fine for everyone: only meaningful for another user.
    if (process.getuid?.() === 0) return;
    const args = ['-I', '-B', '-c', code, join(SCRIPTS, 'agy-dialog.py'), pinnedAgy];
    const p = Bun.spawnSync([PYTHON3, ...args]);
    expect(p.stdout.toString()).toBe(`${pinnedAgy} is owned by another user\n`);
  });

  test('a program that is not agy, is stopped, or lies where the child or everyone can write', async () => {
    const programs: Array<[string, (l: Lab) => string, RegExp]> = [
      ['another name', (l) => join(l.dir, 'impostor'), /the terminal runs \S+impostor, not agy/],
      ['in the folder', (l) => join(l.wt, 'agy'), /the program \S+ is inside the delegation cwd/],
      [
        'in the git directory',
        (l) => join(l.repo, '.git/worktrees/repo-wt/agy'),
        /the program \S+ is inside /,
      ],
      ['writable by everyone', (l) => join(l.dir, 'open', 'agy'), /is writable by everyone/],
    ];
    for (const [name, place, why] of programs) {
      const lab = newLab();
      const bin = place(lab);
      mkdirSync(join(bin, '..'), { recursive: true });
      copyFileSync(pinnedAgy, bin);
      chmodSync(bin, 0o755);
      if (name === 'writable by everyone') chmodSync(join(bin, '..'), 0o777);
      const own = startFakeAgy(bin);
      try {
        if (name === 'in the folder') {
          answers(lab, 'get', agyGet(lab.wt, own.pid));
          expectRefused(lab, await launch(lab, { from: lab.wt }), why);
        } else {
          expect(await judge(lab, own.pid)).toMatch(why);
        }
      } finally {
        own.stop();
      }
    }
    const lab = newLab();
    const own = startFakeAgy(pinnedAgy);
    try {
      answers(lab, 'get', agyGet(lab.wt, own.pid));
      writeFileSync(join(lab.dir, 'on-read.1.sh'), `kill -STOP ${own.pid}\n`);
      expectRefused(lab, await launch(lab), /is stopped or traced/);
    } finally {
      process.kill(own.pid, 'SIGKILL');
    }
  });
});

describe('templates that start codex or agy', () => {
  const template = (lab: Lab, name: string, command: string, file = true) => {
    const list = JSON.stringify({ templates: [{ name, description: 'd', command }] });
    writeFileSync(join(lab.dir, 'templates.json'), list);
    const dir = join(lab.dir, '.config', 'herdr-core', 'templates');
    mkdirSync(dir, { recursive: true });
    const text = `---\nname: ${name}\ndescription: d\ncommand: ${command}\n---\n\n- Be strict.\nStay in scope.\n`;
    if (file) writeFileSync(join(dir, `${name}.md`), text);
    return [name];
  };

  test('codex: its command with instructions and task in argv, never typed by hc', async () => {
    const lab = newLab();
    const agent = template(lab, 'verifier', 'codex --no-daemon --model m1');
    const r = await launchCodex(lab, { agent });
    expect(r.code).toBe(0);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(labFile(lab, 'run-args.txt')).toContain(
      '--\ncodex\n--no-daemon\n--model\nm1\nInstructions of the template verifier:\n\n- Be strict.\nStay in scope.\n\nRead "'
    );
  });

  test('agy: started bare, then instructions and task are sent once', async () => {
    const lab = newLab();
    const r = await launch(lab, { agent: template(lab, 'reviewer', 'agy') });
    expect(r.code).toBe(0);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    expect(labFile(lab, 'run-args.txt')).toMatch(/--\nagy\n$/);
    expect(labFile(lab, 'sent.txt')).toMatch(
      /^send --json --if idle t9 Instructions of the template reviewer:\n\n- Be strict\.\nStay in scope\.\n\nRead "/
    );
  });

  // Every other test here runs with XDG_CONFIG_HOME unset: ~/.config/herdr-core/templates.
  test('XDG_CONFIG_HOME set: the template is read there', async () => {
    const lab = newLab();
    const agent = template(lab, 'reviewer', 'agy');
    renameSync(join(lab.dir, '.config'), join(lab.dir, 'xdg'));
    const r = await launch(lab, { agent, env: { XDG_CONFIG_HOME: join(lab.dir, 'xdg') } });
    expect(r.code).toBe(0);
    expect(labFile(lab, 'sent.txt')).toContain('- Be strict.');
    const empty = newLab();
    const args = { agent: template(empty, 'reviewer', 'agy'), env: { XDG_CONFIG_HOME: '' } };
    expect((await launch(empty, args)).code).toBe(0);
    // The documents name both places, never the default alone.
    for (const name of ['SKILL.md', 'hc-templates/README.md']) {
      const text = readFileSync(join(SCRIPTS, '..', name), 'utf8');
      const lines = text.split('\n').filter((l) => l.includes('.config'));
      expect(lines.length).toBeGreaterThan(0);
      for (const l of lines) expect(l).toContain('$XDG_CONFIG_HOME/herdr-core/templates');
    }
  });

  test('an unreadable file of another template is skipped with a warning, its own refuses (L-2)', async () => {
    const lab = newLab();
    const agent = template(lab, 'reviewer', 'agy');
    const dir = join(lab.dir, '.config', 'herdr-core', 'templates');
    symlinkSync(join(lab.dir, 'none'), join(dir, 'broken.md'));
    const r = await launch(lab, { agent });
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/WARNING: skipped the template file broken\.md: No such file/);
    expect(labFile(lab, 'keys.txt')).toBe('keys t9 enter\n');
    const own = newLab();
    const args = template(own, 'reviewer', 'agy', false);
    const ownDir = join(own.dir, '.config', 'herdr-core', 'templates');
    symlinkSync(join(own.dir, 'none'), join(ownDir, 'reviewer.md'));
    const refused = await launch(own, { agent: args });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain("the file of template 'reviewer' was not found");
    expect(refused.stderr).not.toContain('Traceback');
  });

  test('without its file nothing is launched, and the message says what to start instead', async () => {
    const lab = newLab();
    const r = await launch(lab, { agent: template(lab, 'reviewer', 'agy', false) });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(
      /file of template 'reviewer' was not found .* directly instead: agy\./
    );
    expect(labFile(lab, 'run-args.txt')).toBe('');
  });
});

test('worktree.py answers, without a traceback, for NUL and non-UTF-8 bytes (review F-3)', async () => {
  const lab = newLab();
  const py = (...args: string[]) =>
    spawn(lab, [PYTHON3, '-I', join(SCRIPTS, 'worktree.py'), ...args], lab.dir, {});
  const nul = join(lab.dir, 'nul');
  mkdirSync(nul);
  writeFileSync(join(nul, '.git'), 'gitdir: /foo\0bar\n');
  expect(await py('main', nul)).toEqual({ code: 0, stdout: '', stderr: '' });
  expect(await py('root', nul)).toEqual({ code: 0, stdout: `${nul}\n`, stderr: '' });
  const fifo = join(lab.dir, 'fifo');
  mkdirSync(fifo);
  Bun.spawnSync(['/usr/bin/mkfifo', join(fifo, '.git')]);
  expect(await py('root', fifo)).toEqual({ code: 0, stdout: `${fifo}\n`, stderr: '' });
  expect(await py('main', lab.repo)).toEqual({ code: 0, stdout: '', stderr: '' });
  const admin = join(lab.repo, '.git', 'worktrees', 'repo-wt');
  for (const f of ['gitdir', 'commondir']) {
    const good = readFileSync(join(admin, f));
    writeFileSync(join(admin, f), Buffer.concat([good, Buffer.from([0, 0xff])]));
    expect(await py('main', lab.wt)).toEqual({ code: 0, stdout: '', stderr: '' });
    expect((await py('root', lab.wt)).stdout).toBe(`${lab.wt}\n`);
    writeFileSync(join(admin, f), good);
  }
  expect(await py('main', lab.wt)).toEqual({ code: 0, stdout: `${lab.repo}\n`, stderr: '' });
});

describe('codex pre-check in a linked worktree', () => {
  const check = async (lab: Lab, cwd: string, trusted: string) => {
    const home = join(lab.dir, 'codex-home');
    mkdirSync(home, { recursive: true });
    writeFileSync(join(home, 'config.toml'), `[projects."${trusted}"]\ntrust_level = "trusted"\n`);
    const r = await spawn(
      lab,
      [join(SCRIPTS, 'hc-detect.sh'), '--codex', '--cwd', cwd],
      lab.repo,
      {}
    );
    return r.stdout.match(/trusted=(yes|no)/)?.[1];
  };
  const hasToml =
    Bun.spawnSync([PYTHON3, '-I', '-c', 'import tomllib'], { stderr: 'ignore' }).exitCode === 0;

  bunTest.skipIf(!hasToml)(
    "the main checkout's trust counts for its linked worktree only",
    async () => {
      const lab = newLab();
      expect(await check(lab, lab.wt, lab.repo)).toBe('yes');
      expect(await check(lab, lab.wt, lab.dir)).toBe('no');
      // An independent repository, and a folder that only claims to be a worktree.
      const other = newRepo(join(lab.repo, 'nested'));
      expect(await check(lab, other, lab.repo)).toBe('no');
      const fake = join(lab.dir, 'fake');
      mkdirSync(fake);
      writeFileSync(join(fake, '.git'), readFileSync(join(lab.wt, '.git')));
      expect(await check(lab, fake, lab.repo)).toBe('no');
    },
    SLOW_TEST_MS
  );
});
