import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

/**
 * #2115: hooks and skill shell blocks that did not work on Linux (bash 4.4-5.2, jq 1.7,
 * GNU stat/date/find). Every case runs the shipped file in its own temp sandbox, for both the
 * `.claude` copy and its `templates/` mirror.
 */

const REPO = resolve(import.meta.dir, '../../..');
const ROOTS = ['.claude', 'templates/.claude'] as const;

let box: string;

beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), 'linux-2115-'));
  for (const dir of ['home', 'state', 'bin', 'proj', 'tmp']) {
    mkdirSync(join(box, dir), { mode: 0o700 });
  }
});

afterEach(() => {
  rmSync(box, { recursive: true, force: true });
});

interface Result {
  status: number | null;
  stdout: string;
  stderr: string;
}

function bash(args: string[], input: string, env: Record<string, string> = {}): Result {
  const childEnv = envWithoutGit({
    alsoDrop: [
      'BASH_ENV',
      'ENV',
      'CLAUDE_STUCK_THRESHOLD',
      'CLAUDE_PROJECT_DIR',
      'CLAUDE_CODE_SESSION_ID',
    ],
    dropPrefixes: ['BASH_FUNC_', 'OMCUSTOM_'],
  });
  const r = spawnSync('bash', args, {
    input,
    encoding: 'utf8',
    timeout: 20000,
    env: {
      ...childEnv,
      HOME: join(box, 'home'),
      TMPDIR: join(box, 'tmp'),
      OMCUSTOM_STATE_DIR: join(box, 'state'),
      ...env,
    },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe('stuck-detector.sh with a command substitution (bash 4.4-5.2)', () => {
  const run = (root: string, command: string): Result[] =>
    [1, 2, 3].map(() =>
      bash(
        [join(REPO, root, 'hooks/scripts/stuck-detector.sh')],
        JSON.stringify({
          tool_name: 'Bash',
          tool_input: { command },
          tool_output: { is_error: false, output: '' },
        }),
        { OMCUSTOM_STUCK_HISTORY_FILE: join(box, 'state', 'history') }
      )
    );

  for (const root of ROOTS) {
    // bash 3.2 and 5.3 parse the broken form, so the source is pinned as well as the behaviour.
    test(`no quoted "$(" inside a %% or # pattern (${root})`, () => {
      const source = readFileSync(join(REPO, root, 'hooks/scripts/stuck-detector.sh'), 'utf8');
      const hits = source
        .split('\n')
        .filter((line) => /\$\{\w+(##?|%%?)[^}]*'[^']*(\$\(|<\()/.test(line));
      expect(hits).toEqual([]);
    });

    test(`a repeated write command reaches the hard block (${root})`, () => {
      const results = run(root, 'rm "$(cat list.txt)"');
      expect(results.map((r) => r.status)).toEqual([0, 0, 2]);
      expect(results[0]?.stderr).not.toContain('unexpected EOF');
    });

    test(`a repeated read-only command passes through (${root})`, () => {
      const results = run(root, 'ls "$(git rev-parse --show-toplevel)"');
      expect(results.map((r) => r.status)).toEqual([0, 0, 0]);
      expect(results[2]?.stdout).toContain('"tool_name":"Bash"');
      expect(results[2]?.stderr).not.toContain('unexpected EOF');
    });
  }
});

describe('transcript search blocks in homework and skill-extractor', () => {
  const blocks = (root: string, skill: string, file = 'SKILL.md'): string[] => {
    const text = readFileSync(join(REPO, root, 'skills', skill, file), 'utf8');
    return [...text.matchAll(/^[ \t]*```bash\n([\s\S]*?)^[ \t]*```/gm)]
      .map((m) => m[1] ?? '')
      .filter((block) => /find ~\/\.claude\/projects/.test(block) && !block.includes('SESSION='));
  };

  /** The block with the number of days written into its first line. */
  const withDays = (block: string | undefined, days: number | string): string => {
    expect(block).toMatch(/^DAYS='<.*>'$/m);
    return (block ?? '').replace(/^DAYS='<.*>'$/m, `DAYS='${days}'`);
  };

  const uuid = (n: number): string => `0a1b2c3d-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const projectDir = (): string => join(box, 'proj');
  /** Claude Code's directory name for a project: every other character becomes "-". */
  const slug = (): string => projectDir().replace(/[^A-Za-z0-9-]/g, '-');

  /** Write `~/.claude/projects/<relative>` in the sandbox, last modified at `at` (epoch ms). */
  const transcript = (relative: string, at: number): void => {
    const file = join(box, 'home', '.claude', 'projects', relative);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, '{}\n');
    utimesSync(file, new Date(at), new Date(at));
  };

  /** Transcripts the block printed, relative to the projects directory, in output order. */
  const run = (block: string, env: Record<string, string> = {}): string[] => {
    const r = bash(['-c', block], '', { CLAUDE_PROJECT_DIR: projectDir(), ...env });
    return r.stdout
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => line.split('/.claude/projects/')[1] ?? line);
  };

  const found = (block: string, env: Record<string, string> = {}): string[] =>
    run(block, env).sort();

  const main = (n: number): string => `${slug()}/${uuid(n)}.jsonl`;
  const otherProject = `-elsewhere-repo/${uuid(7)}.jsonl`;

  /** Main sessions 0, 10 and 30 days old, one of another project, and files that are not one. */
  const transcripts = (): void => {
    const now = Date.now();
    for (const age of [0, 10, 30]) {
      transcript(main(age), now - age * 86_400_000);
    }
    transcript(otherProject, now);
    for (const decoy of [
      `${slug()}/${uuid(0)}/subagents/agent-a1b2c3.jsonl`,
      `${slug()}/${uuid(0)}/subagents/${uuid(9)}.jsonl`,
      `${slug()}/vercel-plugin/skill-injections.jsonl`,
      `${slug()}/session-new.jsonl`,
      `${slug()}/notes.jsonl`,
    ]) {
      transcript(decoy, now);
    }
  };

  /** Calendar date (YYYY-MM-DD) in `tz` right now. */
  const today = (tz: string): string =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

  /** Offset of `tz` from UTC, in ms, at the instant `at`. */
  const utcOffset = (tz: string, at: number): number => {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' })
      .formatToParts(new Date(at))
      .find((part) => part.type === 'timeZoneName')?.value;
    const m = /([+-])(\d\d):(\d\d)/.exec(name ?? '');
    return m === null ? 0 : Number(`${m[1]}1`) * (Number(m[2]) * 60 + Number(m[3])) * 60_000;
  };

  /** Epoch ms of 00:00 in `tz`, `daysBack` calendar days before `date`. */
  const midnight = (tz: string, date: string, daysBack: number): number => {
    const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
    const utc = Date.UTC(y, m - 1, d - daysBack);
    return utc - utcOffset(tz, utc - utcOffset(tz, utc));
  };

  /** Seconds relative to local midnight; "m1" is one second before it. */
  const BOUNDARY = { m1: -1, p1: 1, p7199: 7199, p7201: 7201, p43200: 43200 };

  /** Run `block` over transcripts placed around the local midnight `days` days ago. */
  const aroundMidnight = (tz: string, days: number, block: string): string[] => {
    const names = Object.keys(BOUNDARY);
    let date: string;
    let printed: string[];
    do {
      date = today(tz);
      for (const [index, offset] of Object.values(BOUNDARY).entries()) {
        transcript(main(index), midnight(tz, date, days) + offset * 1000);
      }
      printed = run(withDays(block, days), { TZ: tz });
    } while (today(tz) !== date); // the calendar day turned while the block ran
    return printed.map((path) => names.find((_, i) => path === main(i)) ?? path).sort();
  };

  const AFTER_MIDNIGHT = Object.keys(BOUNDARY)
    .filter((name) => name !== 'm1')
    .sort();

  for (const root of ROOTS) {
    for (const tz of ['Asia/Seoul', 'UTC', 'America/New_York']) {
      test(`the cut-off is local midnight in ${tz} (${root})`, () => {
        const [, lastDays = ''] = blocks(root, 'homework');
        const [crossSession = ''] = blocks(root, 'skill-extractor', 'cross-session.md');
        // 100 days back also crosses a daylight-saving change for most of the year.
        for (const days of [1, 4, 100]) {
          expect(aroundMidnight(tz, days, lastDays)).toEqual(AFTER_MIDNIGHT);
          expect(aroundMidnight(tz, days, crossSession)).toEqual(AFTER_MIDNIGHT);
        }
      });
    }

    test(`homework finds this project's main sessions only (${root})`, () => {
      transcripts();
      const [, lastDays, ...rest] = blocks(root, 'homework');
      expect(rest).toEqual([]);
      expect(found(withDays(lastDays, 14))).toEqual([main(0), main(10)]);
      const fromPwd = `cd "${projectDir()}" || exit 1\n${withDays(lastDays, 14)}`;
      expect(found(fromPwd, { CLAUDE_PROJECT_DIR: '' })).toEqual([main(0), main(10)]);
    });

    test(`homework finds the current conversation by its session ID (${root})`, () => {
      transcripts();
      const [current = ''] = blocks(root, 'homework');
      // main(0) is the newest file of the project, but it is another conversation.
      expect(run(current, { CLAUDE_CODE_SESSION_ID: uuid(10) })).toEqual([main(10)]);
      expect(run(current, { CLAUDE_CODE_SESSION_ID: uuid(99) })).toEqual([]);
      const without = bash(['-c', current], '');
      expect([without.status, without.stdout]).toEqual([1, '']);
      expect(without.stderr).toContain('no session ID');
    });

    test(`the searches stop when the number of days or the date is wrong (${root})`, () => {
      transcripts();
      writeFileSync(join(box, 'bin', 'date'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      for (const block of [
        blocks(root, 'homework')[1],
        blocks(root, 'skill-extractor', 'cross-session.md')[0],
      ]) {
        for (const days of ['', 'x', '-1', '<n>']) {
          const r = bash(['-c', withDays(block, days)], '');
          expect([days, r.status, r.stdout]).toEqual([days, 1, '']);
          expect(r.stderr).toContain('DAYS must be a whole number');
        }
        const PATH = `${join(box, 'bin')}:${process.env.PATH}`;
        const r = bash(['-c', withDays(block, 7)], '', { PATH });
        expect([r.status, r.stdout]).toEqual([1, '']);
        expect(r.stderr).toContain('cannot calculate the start date');
      }
    });

    test(`skill-extractor finds main sessions of every project (${root})`, () => {
      transcripts();
      const [block, ...rest] = blocks(root, 'skill-extractor', 'cross-session.md');
      expect(rest).toEqual([]);
      expect(found(withDays(block, 14))).toEqual([otherProject, main(0), main(10)].sort());
      expect(found(withDays(block, 5))).toEqual([otherProject, main(0)].sort());
    });
  }
});
