import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  endGroup,
  endRecorded,
  processesLike,
  psOf,
  readPid,
  waitFor,
} from '../../helpers/wait-for.js';

describe('waitFor', () => {
  it('returns at the first look that holds, for a plain and for an async condition', async () => {
    for (const wrap of [(held: boolean) => held, async (held: boolean) => held]) {
      let looks = 0;
      await waitFor(() => wrap(++looks >= 3), 'the third look');
      expect(looks).toBe(3);
    }
  });

  it('throws an error with the limit and the name of the condition', async () => {
    let looks = 0;
    const waited = waitFor(() => ++looks < 0, 'the marker file', 50);
    await expect(waited).rejects.toThrow('waited 50 ms for: the marker file');
    expect(looks).toBeGreaterThan(1);
  });

  it('looks once even without time left', async () => {
    await waitFor(() => true, 'nothing', 0);
    await expect(waitFor(() => false, 'nothing', 0)).rejects.toThrow('waited 0 ms for: nothing');
  });

  it('passes an error of the condition on', async () => {
    const broken = waitFor(() => {
      throw new Error('broken');
    }, 'nothing');
    await expect(broken).rejects.toThrow('broken');
  });

  it('ends also when the promise of the condition never settles', async () => {
    const waited = waitFor(() => new Promise<boolean>(() => {}), 'an answer', 10);
    await expect(waited).rejects.toThrow('waited 10 ms for: an answer');
  });
});

describe('readPid', () => {
  it('takes one whole number that a process can have', () => {
    expect([' 2\n', '2147483647'].map((text) => readPid(text, 'x'))).toEqual([2, 2147483647]);
  });

  it.each([
    '',
    ' \n',
    '0',
    '1',
    '-5',
    '+5',
    '12abc',
    '1e3',
    '5.5',
    '12\n34',
    '2147483648',
    'NaN',
  ])('throws for %j', (text) => {
    expect(() => readPid(text, 'child.pid')).toThrow('no process number in child.pid');
  });
});

describe('processes', () => {
  let dir: string;
  let children: Bun.Subprocess[];
  /** One process, without a child of its own; it also ends with this test process (end of stdin). */
  const start = (name: string) => {
    const child = Bun.spawn(['sh', '-c', 'read line', join(dir, name)], { stdin: 'pipe' });
    children.push(child);
    return child;
  };

  /** Runs `body` with these shell lines in place of `pgrep` and `ps` */
  const withPrograms = (lines: string, body: () => void) => {
    for (const name of ['pgrep', 'ps']) {
      writeFileSync(join(dir, name), `#!/bin/sh\n${lines}\n`, { mode: 0o755 });
    }
    const path = process.env.PATH;
    process.env.PATH = `${dir}:${path}`;
    try {
      body();
    } finally {
      process.env.PATH = path;
    }
  };

  /** Runs `body` while no signal is sent; returns what it would have sent. */
  const recorded = (body: () => void, code?: string): unknown[][] => {
    const kill = spyOn(process, 'kill').mockImplementation(() => {
      if (code) throw Object.assign(new Error(code), { code });
      return true;
    });
    try {
      body();
      return kill.mock.calls;
    } finally {
      kill.mockRestore();
    }
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'omcustom-processes-'));
    children = [];
  });
  afterEach(async () => {
    for (const child of children) child.kill('SIGKILL');
    await Promise.all(children.map((child) => child.exited));
    rmSync(dir, { recursive: true, force: true });
  });

  it('are found by their command line, and not when they are gone', async () => {
    const child = start('one');
    await waitFor(() => processesLike(`${dir}/one$`).length === 1, 'the process');
    expect(processesLike(`${dir}/one$`)).toEqual([child.pid]);
    expect(processesLike(`${dir}/on$`)).toEqual([]);
    expect(psOf(child.pid, 'command')).toContain(join(dir, 'one'));
    expect(psOf(child.pid, 'stat')).not.toBe('');
    child.kill('SIGKILL');
    await child.exited;
    expect(psOf(child.pid, 'command')).toBe('');
  });

  it('are ended only when they were recorded and still are what was recorded', async () => {
    const [ours, other, unrecorded] = [start('ours'), start('ours-2'), start('ours')];
    await waitFor(() => processesLike(dir).length === 3, 'the processes');
    endRecorded([ours.pid, other.pid], [join(dir, 'ours')]);
    await ours.exited;
    expect([other, unrecorded].map(({ pid }) => psOf(pid, 'command') !== '')).toEqual([true, true]);
  });

  it.each([
    ['the command itself', 'sleep 30.5', 'sleep 30.5', 1],
    ['a whole argument', '/bin/sh /t/gh pr view', '/t/gh', 1],
    ['the last arguments', '/bin/sleep 30.5', 'sleep 30.5', 0],
    ['a longer number', 'sleep 30.51', 'sleep 30.5', 0],
    ['a longer path', '/bin/sh /t/gh-2 pr view', '/t/gh', 0],
    ['a file in the folder', '/bin/sh /t/gh pr view', '/t', 0],
    ['an empty mark', 'sleep 30.5', '', 0],
  ])('recorded mark against a command, %s: %j and %j', (_label, command, mark, signals) => {
    withPrograms(`echo '${command}'`, () => {
      const sent = recorded(() => endRecorded([4321], [mark]));
      expect(sent).toEqual(Array(signals).fill([4321, 'SIGKILL']));
    });
  });

  it('a number that no process can have is an error, and nobody gets a signal', () => {
    withPrograms('echo ours', () => {
      const sent = recorded(() => {
        for (const pid of [0, -5, Number.NaN]) {
          expect(() => endRecorded([pid], ['ours'])).toThrow('no process number');
          expect(() => endGroup({ pid })).toThrow('no process number');
        }
      });
      expect(sent).toEqual([]);
    });
  });

  it('a group gets the signal through its child, and only when that has started', () => {
    expect(recorded(() => endGroup({ pid: undefined }))).toEqual([]);
    expect(recorded(() => endGroup({ pid: 4321 }, 'SIGINT'))).toEqual([[-4321, 'SIGINT']]);
  });

  it('a signal that meets nobody is no error, every other failure is', () => {
    withPrograms('echo ours', () => {
      const one = () => endRecorded([4321], ['ours']);
      expect(() => recorded(one, 'ESRCH')).not.toThrow();
      expect(() => recorded(one, 'EPERM')).toThrow('EPERM');
    });
    const group = () => endGroup({ pid: 4321 });
    expect(() => recorded(group, 'ESRCH')).not.toThrow();
    withPrograms('echo " 4321 Z"; echo "54321 S"', () =>
      expect(() => recorded(group, 'EPERM')).not.toThrow()
    );
    withPrograms('echo " 4321 Z"; echo " 4321 S"', () =>
      expect(() => recorded(group, 'EPERM')).toThrow('EPERM')
    );
  });

  it.each([
    ['cannot look', 'echo "not permitted" >&2; exit 3', 'not permitted'],
    [
      'has an error, with the code for "none found"',
      'echo "not permitted" >&2; exit 1',
      'not perm',
    ],
    ['says nothing, with the code for "found"', 'exit 0', 'failed (0)'],
  ])('a program that %s is an error, and not an empty list', (_label, lines, message) => {
    withPrograms(lines, () => {
      expect(() => processesLike(dir)).toThrow(message);
      expect(() => psOf(4321, 'stat')).toThrow(message);
    });
  });

  it('a program that does not end is an error too', () => {
    withPrograms('trap "" TERM; exec sleep 60', () => {
      expect(() => psOf(4321, 'stat')).toThrow('ETIMEDOUT');
    });
  }, 60_000);
});
