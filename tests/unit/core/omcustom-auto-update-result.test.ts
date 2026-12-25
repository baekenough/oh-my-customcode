/**
 * omcustom-auto-update.sh reports the real result of `npm install` and `omcustom update --force`.
 * The hook asks on /dev/tty, so each run gets a pseudo-terminal from python3; `npm` and `omcustom`
 * are stubs and the latest version comes from a fresh cache, so nothing reaches the network.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const HOOK = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/omcustom-auto-update.sh'
);
const INPUT = '{"hook_event_name":"SessionStart"}';

/**
 * Runs `bash HOOK` as the owner of a new terminal, with stdin, stdout and stderr on files in DIR,
 * and answers every `[y/N]` with y. Exits with the hook's code, or 124 after 25 seconds.
 */
const ON_TERMINAL = `
import os, pty, select, signal, sys, time
hook, folder = sys.argv[1:3]
pid, terminal = pty.fork()
if pid == 0:
    os.set_inheritable(os.dup(0), True)  # the terminal hangs up when nobody holds it open
    for name, flags, fd in (("in", os.O_RDONLY, 0), ("out", os.O_WRONLY | os.O_CREAT, 1), ("err", os.O_WRONLY | os.O_CREAT, 2)):
        os.dup2(os.open(os.path.join(folder, name), flags, 0o600), fd)
    os.execvp("bash", ["bash", hook])
seen, answered, end = b"", 0, time.time() + 25
while time.time() < end:
    if select.select([terminal], [], [], 0.2)[0]:
        try:
            data = os.read(terminal, 4096)
        except OSError:
            data = b""
        if not data:
            break
        seen += data
        while seen.count(b"[y/N]") > answered:
            answered += 1
            os.write(terminal, b"y\\n")
else:
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    sys.exit(124)
status = os.waitpid(pid, 0)[1]
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 125)
`;

/** Why there is no pseudo-terminal here; empty when there is one. */
function missingTerminal(): string {
  if (!Bun.which('python3')) return 'python3 is not installed';
  const probe = `
import os, pty
pid, terminal = pty.fork()
if pid == 0:
    os.close(os.open("/dev/tty", os.O_RDWR))
    os._exit(0)
raise SystemExit(os.waitpid(pid, 0)[1] != 0)`;
  const { exitCode } = Bun.spawnSync(['python3', '-c', probe], { stderr: 'ignore' });
  return exitCode === 0 ? '' : 'python3 cannot open a pseudo-terminal';
}

const MISSING = missingTerminal();
const TITLE = 'omcustom-auto-update.sh says what really happened';

describe.skipIf(MISSING !== '')(MISSING ? `${TITLE} (skipped: ${MISSING})` : TITLE, () => {
  const INSTALLED = '✓ Updated to v9.9.9';
  const HARNESS_OK = '✓ Project harness updated';
  const HARNESS_FAILED =
    '⚠ Harness update failed or was only partly done (non-blocking); see the messages above';
  let base: string;

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'omcc-auto-update-'));
    mkdirSync(join(base, 'bin'));
    mkdirSync(join(base, 'project'));
    mkdirSync(join(base, 'home', '.oh-my-customcode'), { recursive: true });
    writeFileSync(join(base, 'in'), INPUT);
    writeFileSync(join(base, 'project', '.omcustomrc.json'), '{ "version": "1.0.0" }\n');
    writeFileSync(
      join(base, 'home', '.oh-my-customcode', 'self-update-cache.json'),
      `{ "version": "9.9.9", "timestamp": ${Math.floor(Date.now() / 1000)} }\n`
    );
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** Runs the hook with stubs that log their call, print a line and exit with the given codes. */
  function run(npm: number, omcustom: number) {
    for (const [name, code] of Object.entries({ npm, omcustom })) {
      const log = join(base, `${name}.log`);
      const body = `#!/bin/sh\necho "$*" >> '${log}'\necho "${name} output"\nexit ${code}\n`;
      writeFileSync(join(base, 'bin', name), body, { mode: 0o755 });
    }
    const { exitCode } = Bun.spawnSync(['python3', '-c', ON_TERMINAL, HOOK, base], {
      cwd: join(base, 'project'),
      env: {
        ...envWithoutGit({ pinConfig: true }),
        PATH: `${join(base, 'bin')}:${process.env.PATH}`,
        HOME: join(base, 'home'),
        CLAUDE_PROJECT_DIR: join(base, 'project'),
        OMCUSTOM_SKIP_AUTO_UPDATE: '',
      },
    });
    const read = (name: string) =>
      existsSync(join(base, name)) ? readFileSync(join(base, name), 'utf-8') : '';
    // The hook ends with 0 and passes its input on, whatever failed.
    expect({ exitCode, stdout: read('out') }).toEqual({ exitCode: 0, stdout: `${INPUT}\n` });
    expect(read('npm.log')).toBe('install -g oh-my-customcode@latest\n');
    return { stderr: read('err'), updateCalls: read('omcustom.log') };
  }

  it('omcustom update succeeds: success line, no warning', () => {
    const { stderr, updateCalls } = run(0, 0);
    expect(updateCalls).toBe('update --force\n');
    expect(stderr).toContain(INSTALLED);
    expect(stderr).toContain(`omcustom output\n  ${HARNESS_OK}\n`);
    expect(stderr).not.toContain('⚠');
  });

  it('omcustom update fails: warning, no success line', () => {
    const { stderr, updateCalls } = run(0, 1);
    expect(updateCalls).toBe('update --force\n');
    expect(stderr).toContain(INSTALLED);
    expect(stderr).toContain(`omcustom output\n  ${HARNESS_FAILED}\n`);
    expect(stderr).not.toContain(HARNESS_OK);
  });

  it('npm install fails: warning, no success line, no harness update', () => {
    const { stderr, updateCalls } = run(1, 0);
    expect(updateCalls).toBe('');
    expect(stderr).toContain('⚠ Update failed (non-blocking, continuing session)');
    expect(stderr).not.toContain('✓');
  });
});
