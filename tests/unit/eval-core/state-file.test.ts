/**
 * The reader of hook state files in eval-core: the end of a large ledger, a file that another process
 * replaces all the time, and a parent folder behind a link. The other cases are in
 * packages/eval-core/src/__tests__/state-file.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as state from '../../../packages/eval-core/src/collect/state-file.js';
import { waitFor } from '../../helpers/wait-for.js';

let sandbox: string;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'omc-eval-state-'));
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

const tailCases = [
  ['limit minus one', 'abc', 4, 'abc', false],
  ['exact limit', 'abc\n', 4, 'abc\n', false],
  ['limit plus one', 'ab\nc\n', 4, 'c\n', true],
  ['inside a UTF-8 character', 'a€\nø\n', 5, 'ø\n', true],
  ['exact line start', 'old\nabc\n', 4, 'abc\n', true],
  ['no LF in the tail', 'old\nabcdef', 4, '', true],
  ['one overlong line', 'abcdef\n', 4, '', true],
  ['last line without LF', 'old\nx\ny', 4, 'x\ny', true],
] as const;

describe('readOwnedStateTail', () => {
  for (const [label, input, limit, text, partial] of tailCases) {
    it(label, () => {
      const file = join(sandbox, 'ledger');
      const bytes = Buffer.from(input);
      writeFileSync(file, bytes);
      const result = state.readOwnedStateTail(file, limit);
      expect(readFileSync(file)).toEqual(bytes);
      expect(result).toEqual({ text, partial });
    });
  }

  it('retries a short read once and refuses a second shrink', () => {
    const file = join(sandbox, 'ledger');
    writeFileSync(file, 'old\nabc\n');
    const calls: number[] = [];
    const result = state.readOwnedStateTailWithSeam(file, 4, {
      afterFstat: (tries) => {
        calls.push(tries);
        truncateSync(file, 7 - tries);
      },
    });
    expect(readFileSync(file, 'utf8')).toBe('old\nab');
    expect(calls).toEqual([0, 1]);
    expect(result).toBeNull();
  });

  it('retries from a fresh size after a single shrink', () => {
    const file = join(sandbox, 'ledger');
    writeFileSync(file, 'abc\nxyz\n');
    const calls: number[] = [];
    const result = state.readOwnedStateTailWithSeam(file, 4, {
      afterFstat: (tries) => {
        calls.push(tries);
        if (tries === 0) truncateSync(file, 4);
      },
    });
    expect(readFileSync(file, 'utf8')).toBe('abc\n');
    expect(calls).toEqual([0, 1]);
    expect(result).toEqual({ text: 'abc\n', partial: false });
  });

  it('uses the fstat size and leaves later appends for the next read', () => {
    const file = join(sandbox, 'ledger');
    writeFileSync(file, 'old\n');
    const result = state.readOwnedStateTailWithSeam(file, 4, {
      afterLstat: () => appendFileSync(file, 'now\n'),
      afterFstat: () => appendFileSync(file, 'new\n'),
    });
    expect(readFileSync(file, 'utf8')).toBe('old\nnow\nnew\n');
    expect(result).toEqual({ text: 'now\n', partial: true });
    expect(state.readOwnedStateTail(file, 4)).toEqual({ text: 'new\n', partial: true });
    expect(readFileSync(file, 'utf8')).toBe('old\nnow\nnew\n');
  });

  it('refuses unsafe parents, foreign owners and links to a large file', () => {
    const file = join(sandbox, 'large');
    const bytes = Buffer.from(`${'x'.repeat(1_048_576)}\nok\n`);
    writeFileSync(file, bytes);
    const uid = lstatSync(file).uid;
    const foreign = () => ({ isDirectory: () => true, mode: 0o40700, uid: uid + 1 });
    const limit = state.DEFAULT_MAX_STATE_BYTES;
    expect(state.readOwnedStateTailWithSeam(file, limit, { statParent: foreign })).toBeNull();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    const original = process.getuid;
    try {
      // The parent now passes, but the file still belongs to the real uid.
      process.getuid = () => uid + 1;
      expect(state.readOwnedStateTailWithSeam(file, limit, { statParent: foreign })).toBeNull();
    } finally {
      process.getuid = original;
    }
    expect(readFileSync(file).equals(bytes)).toBe(true);
    const link = join(sandbox, 'link');
    symlinkSync(file, link);
    expect(state.readOwnedStateTail(link)).toBeNull();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    const hard = join(sandbox, 'hard');
    linkSync(file, hard);
    expect(state.readOwnedStateTail(hard)).toBeNull();
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it('refuses a large file replaced after both lstats', () => {
    const file = join(sandbox, 'ledger');
    const other = join(sandbox, 'replacement');
    writeFileSync(file, 'old\nabc\n');
    const calls: number[] = [];
    const result = state.readOwnedStateTailWithSeam(file, 4, {
      afterLstat: (tries) => {
        calls.push(tries);
        writeFileSync(other, `new\nv${tries}\n`);
        renameSync(other, file);
      },
    });
    expect(readFileSync(file, 'utf8')).toBe('new\nv1\n');
    expect(calls).toEqual([0, 1]);
    expect(result).toBeNull();
  });
});

describe('readOwnedStateTail beside other processes and links', () => {
  it('returns only null or a whole old/new version while another process renames over the name', async () => {
    const file = join(sandbox, '.claude-task-outcomes-5');
    const marker = join(sandbox, 'swapper-started');
    writeFileSync(file, 'AAAA\n');
    const swapper = `
      const fs = require('fs');
      const [file, dir, marker] = process.argv.slice(1);
      const end = Date.now() + 60000;
      let i = 0;
      fs.writeFileSync(marker, '1');
      while (Date.now() < end) {
        const tmp = dir + '/swap-' + (i % 2);
        fs.writeFileSync(tmp, i % 2 ? 'BBBB\\n' : 'AAAA\\n');
        fs.renameSync(tmp, file);
        i++;
      }
    `;
    const child = spawn(process.execPath, ['-e', swapper, file, sandbox, marker], {
      stdio: 'ignore',
    });
    try {
      await waitFor(() => existsSync(marker), 'the start of the swapper');
      const seen = new Set<string | null>();
      const sawBoth = () => seen.has('AAAA\n') && seen.has('BBBB\n');
      // Until both versions were read: before that, nothing shows that the other process swaps
      await waitFor(() => {
        for (let i = 0; i < 3000; i++) seen.add(state.readOwnedStateTail(file)?.text ?? null);
        return sawBoth();
      }, 'both versions');
      for (const value of seen) expect([null, 'AAAA\n', 'BBBB\n']).toContain(value);
    } finally {
      child.kill('SIGKILL');
    }
  }, 60_000);

  it('reads through a symlinked parent directory (sandbox link to a sandbox directory)', () => {
    const real = join(sandbox, 'real');
    mkdirSync(real);
    writeFileSync(join(real, 'f'), 'ok\n');
    symlinkSync(real, join(sandbox, 'link'));
    expect(state.readOwnedStateTail(join(sandbox, 'link', 'f'))?.text).toBe('ok\n');
  });
});
