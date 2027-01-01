/**
 * The two copies of the state-file reader where the system is asked for something: the temporary
 * folder of a macOS user from getconf, and the closing of a file that was read.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as evalState from '../../../packages/eval-core/src/collect/state-file.js';
import * as serveState from '../../../packages/serve/src/lib/server/state-file.js';

const UID = 4242;
const privateDir = () => ({ isDirectory: () => true, uid: UID, mode: 0o40700 });

let root: string;
let savedHome: string | undefined;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'state-file-v2053-'));
  savedHome = process.env.HOME;
  process.env.HOME = join(root, 'home');
});

afterEach(() => {
  mock.restore();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  rmSync(root, { recursive: true, force: true });
});

/** The state directory that the system's getconf stands for here: null where it has no such value. */
function fromGetconf(): string | null {
  const { status, stdout } = childProcess.spawnSync('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {
    encoding: 'utf8',
  });
  const base = status === 0 ? stdout.trim().replace(/\/+$/, '') : '';
  return base === '' ? null : `${base}/omcustom-state-${UID}`;
}

for (const [copy, state] of [
  ['eval-core', evalState],
  ['serve', serveState],
] as const) {
  describe(`state-file (${copy})`, () => {
    it('asks the getconf of the system for the folder of a macOS user', () => {
      const asked: string[] = [];
      const dir = state.resolveStateDir({
        env: {},
        platform: 'darwin',
        uid: UID,
        lstat: (path) => {
          asked.push(path);
          return privateDir();
        },
      });

      const expected = fromGetconf();
      expect(dir).toBe(expected);
      expect(asked).toEqual(expected === null ? [] : [expected]);
    });

    // The answer is kept for the life of the process. A macOS host may hold one already; elsewhere
    // getconf has none, so the stand-in is the first one. Keep this after the test above.
    it.skipIf(process.platform === 'darwin')(
      'asks again after a failure or an empty answer, and only once after a good one',
      () => {
        const answers: (string | Error)[] = [new Error('no getconf'), '\n', '/fake/tmp/\n'];
        const spy = spyOn(childProcess, 'execFileSync').mockImplementation((() => {
          const answer = answers.shift() ?? new Error('asked once too often');
          if (answer instanceof Error) throw answer;
          return answer;
        }) as unknown as typeof childProcess.execFileSync);
        const ask = (): string | null =>
          state.resolveStateDir({ env: {}, platform: 'darwin', uid: UID, lstat: privateDir });

        const kept = `/fake/tmp/omcustom-state-${UID}`;
        expect([ask(), ask(), ask(), ask()]).toEqual([null, null, kept, kept]);
        expect(spy).toHaveBeenCalledTimes(3);
      }
    );

    it('keeps what it read when the file cannot be closed', () => {
      const file = join(root, 'ledger');
      writeFileSync(file, 'one line\n');
      const real = fs.closeSync;
      const spy = spyOn(fs, 'closeSync').mockImplementation((fd) => {
        real(fd);
        throw Object.assign(new Error('EIO'), { code: 'EIO' });
      });

      expect(state.readOwnedStateFile(file)).toBe('one line\n');
      expect(spy).toHaveBeenCalledTimes(1);
    });
  });
}
