/**
 * Shared test helper: a compiled fake Antigravity CLI (`agy`) for the herdr-delegate auto-answer
 * tests (#2087).
 *
 * agy-dialog.py answers a permission dialog only when the terminal's foreground process IS the
 * pinned agy: the real path of the running executable (macOS `proc_pidpath`) must equal the pinned
 * real path. A shebang script cannot play that role (the executable of a running script is its
 * interpreter), so the fake is a tiny C program built once per suite with `/usr/bin/cc`:
 *   - run without arguments it sleeps 300 s (the "agy running in the terminal");
 *   - run as `<path> --version` it execs `/bin/sh <path>.version.sh`, so each test decides the
 *     version output (and side effects such as a marker file) in that sidecar script.
 *
 * Not a test file (no `.test.ts` suffix), so `bun test` does not collect it.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FAKE_AGY_C = `#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "--version") == 0) {
    char script[4096];
    snprintf(script, sizeof script, "%s.version.sh", argv[0]);
    execl("/bin/sh", "sh", script, (char *)0);
    return 127;
  }
  sleep(300);
  return 0;
}
`;

/** Compiles the fake agy into `<dir>/fake-agy` and returns its path; throws when cc fails. */
export function buildFakeAgy(dir: string): string {
  const src = join(dir, 'fake-agy.c');
  const bin = join(dir, 'fake-agy');
  writeFileSync(src, FAKE_AGY_C);
  const cc = Bun.spawnSync(['/usr/bin/cc', '-o', bin, src], { stdin: 'ignore' });
  if (cc.exitCode !== 0) {
    throw new Error(`the fake agy needs /usr/bin/cc: ${cc.stderr.toString()}`);
  }
  return bin;
}

/** A shell line that prints `version` and a newline. */
export const printing = (version: string): string => `printf '%s\\n' '${version}'`;

/**
 * Installs a copy of the compiled fake as `<dir>/agy` (mode 0755) whose `--version` runs `body`
 * (sh) after appending `--version` to `logFile`. Returns the path of the installed agy.
 */
export function installFakeAgy(
  template: string,
  dir: string,
  logFile: string,
  body = printing('1.5.31')
): string {
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, 'agy');
  if (!existsSync(bin)) {
    copyFileSync(template, bin);
    chmodSync(bin, 0o755);
  }
  writeFileSync(`${bin}.version.sh`, `echo --version >> "${logFile}"\n${body}\n`);
  return bin;
}

/** A running fake agy (the terminal's foreground program). */
export interface RunningAgy {
  readonly pid: number;
  stop(): void;
}

/** Starts `bin` without arguments (it sleeps); stop() ends it. */
export function startFakeAgy(bin: string): RunningAgy {
  const proc = Bun.spawn([bin], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  return { pid: proc.pid, stop: () => proc.kill() };
}
