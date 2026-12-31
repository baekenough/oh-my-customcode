import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * Runs the Phase 1 block of the omcustom-release-notes skill against a temporary
 * repository and a fake gh.
 */
const skill = readFileSync(
  resolve(import.meta.dir, '../../../.claude/skills/omcustom-release-notes/SKILL.md'),
  'utf8'
);
const block = skill.match(/^```bash\n([\s\S]*?)^```$/m)?.[1] ?? '';

// Closing times: seconds after a tag (closed by that release), and well after it.
const issues = [
  [1, '2026-01-01T10:00:02Z'],
  [2, '2026-01-01T11:00:02Z'],
  [3, '2026-01-01T12:00:00Z'],
  [4, '2026-01-03T11:00:02Z'],
  [5, '2026-01-03T15:00:00Z'],
  // Around three tags that are minutes apart (10:00, 10:04, 10:09).
  [11, '2026-01-05T10:00:02Z'],
  [12, '2026-01-05T10:02:00Z'],
  [13, '2026-01-05T10:04:02Z'],
  [14, '2026-01-05T10:09:02Z'],
  [15, '2026-01-05T10:15:00Z'],
  [16, '2026-01-05T10:30:00Z'],
  // Exactly on the limit between the first two of them.
  [17, '2026-01-05T10:04:00Z'],
].map(([number, closedAt]) => ({ number, title: 't', labels: [], milestone: null, closedAt }));
// An issue of the milestone v1.0.1, closed inside the time span of v1.0.2.
const planned = { number: 6, title: 't', labels: [], closedAt: '2026-01-02T00:00:00Z' };

const fakeGh = `#!/usr/bin/env bun
const args = process.argv.slice(2);
const option = (name) => args[args.indexOf(name) + 1];
const milestones = (process.env.MILESTONES ?? '').split(',').filter(Boolean);
if (args[0] === 'api') {
  for (const title of milestones) console.log(title);
  process.exit(0);
}
const all = ${JSON.stringify(issues)};
if (milestones.includes('v1.0.1')) all.push({ ...${JSON.stringify(planned)}, milestone: { title: 'v1.0.1' } });
let rows;
if (args.includes('--milestone')) {
  rows = all.filter((row) => row.milestone?.title === option('--milestone'));
} else {
  const query = option('--search').slice('closed:'.length);
  const [from, to] = query.split('..');
  rows = all.filter((row) => {
    if (query.startsWith('>')) return row.closedAt > query.slice(1);
    if (query.startsWith('<=')) return row.closedAt <= query.slice(2);
    return row.closedAt >= from && row.closedAt <= to;
  });
}
const jq = Bun.spawnSync(['jq', '-c', option('--jq')], { stdin: Buffer.from(JSON.stringify(rows)) });
process.stdout.write(jq.stdout);
process.exit(jq.exitCode);
`;

let cwd: string;
let env: Record<string, string>;

function git(args: string[], date: string) {
  const result = Bun.spawnSync(['git', ...args], {
    cwd,
    env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'release-notes-block-'));
  mkdirSync(join(cwd, 'bin'));
  writeFileSync(join(cwd, 'bin/gh'), fakeGh, { mode: 0o755 });
  writeFileSync(join(cwd, 'notes.sh'), block);
  env = {
    PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
    HOME: cwd,
    TMPDIR: cwd,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  git(['init', '-q'], '2026-01-01T09:00:00Z');
  for (const [tag, date] of [
    ['v1.0.0', '2026-01-01T10:00:00Z'],
    ['v1.0.1', '2026-01-01T11:00:00Z'],
    ['v1.0.2', '2026-01-03T11:00:00Z'],
  ]) {
    writeFileSync(join(cwd, tag), tag);
    git(['add', tag], date);
    git(['commit', '-q', '-m', tag], date);
    git(['tag', tag], date);
  }
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

// Commits one new file at the given time and puts the given tags on the commit.
function commit(name: string, date: string, ...tags: string[]) {
  writeFileSync(join(cwd, name), name);
  git(['add', name], date);
  git(['commit', '-q', '-m', name], date);
  for (const tag of tags) git(['tag', tag], date);
}

const shells = [['bash'], ...(Bun.which('zsh') ? [['zsh', '-f']] : [])];
let shell = shells[0];

function notes(version: string, extra: Record<string, string> = {}) {
  const result = Bun.spawnSync([...shell, 'notes.sh'], {
    cwd,
    env: { ...env, VERSION: version, ...extra },
  });
  const numbers = result.stdout
    .toString()
    .split('\n')
    .filter((line) => line.startsWith('{'))
    .map((line) => JSON.parse(line).number)
    .sort((a, b) => a - b);
  return {
    code: result.exitCode,
    numbers,
    out: result.stdout.toString(),
    log: result.stderr.toString(),
  };
}

// Every test below runs once with each shell that is installed.
function forEachShell(title: string, tests: () => void) {
  for (const candidate of shells) {
    describe(`${title} (${candidate[0]})`, () => {
      beforeEach(() => {
        shell = candidate;
      });
      tests();
    });
  }
}

forEachShell('omcustom-release-notes Phase 1 block without milestones', () => {
  test('splits issues at the time of each tag, not at the calendar day', () => {
    expect(notes('1.0.1')).toMatchObject({ code: 0, numbers: [2] });
    expect(notes('1.0.2')).toMatchObject({ code: 0, numbers: [3, 4] });
  });

  test('does not depend on a filter whose failure a heredoc would hide', () => {
    writeFileSync(join(cwd, 'bin/sed'), '#!/bin/sh\nexit 15\n', { mode: 0o755 });
    expect(notes('1.0.2')).toMatchObject({ code: 0, numbers: [3, 4] });
  });

  test('fails when the last filter fails', () => {
    writeFileSync(join(cwd, 'bin/sort'), '#!/bin/sh\nexit 15\n', { mode: 0o755 });
    expect(notes('1.0.2').code).toBe(15);
  });
});

forEachShell('omcustom-release-notes Phase 1 block with a milestone', () => {
  const range = { PREVIOUS_TAG: 'v1.0.0', MILESTONES: 'v1.0.1' };

  test('takes each version of the range from its milestone or else from its time span', () => {
    // v1.0.1 has a milestone (issue 6). v1.0.2 has none, so its time span is searched,
    // and issue 6, which belongs to a version milestone, is not taken twice.
    expect(notes('1.0.2', range)).toMatchObject({ code: 0, numbers: [3, 4, 6] });
    expect(notes('1.0.1', range)).toMatchObject({ code: 0, numbers: [6] });
  });
});

forEachShell('omcustom-release-notes Phase 1 block with tags minutes apart', () => {
  beforeEach(() => {
    commit('a', '2026-01-05T10:00:00Z', 'v1.1.0');
    commit('b', '2026-01-05T10:04:00Z', 'v1.1.1');
    commit('c', '2026-01-05T10:09:00Z', 'v1.1.2');
  });

  test('puts every issue into exactly one release', () => {
    expect(notes('1.1.0').numbers).toEqual([5, 11, 12, 17]);
    expect(notes('1.1.1').numbers).toEqual([13]);
    expect(notes('1.1.2').numbers).toEqual([14, 15]);
    expect(notes('1.1.3').numbers).toEqual([16]);
  });

  test('gives nothing to a second version tag on the same commit', () => {
    git(['tag', 'v1.1.3'], '2026-01-05T10:09:00Z');
    expect(notes('1.1.2').numbers).toEqual([14, 15]);
    expect(notes('1.1.3')).toMatchObject({ code: 0, numbers: [] });
  });
});

forEachShell('omcustom-release-notes Phase 1 block before the release is tagged', () => {
  test('takes the issues closed after the commit that will get the tag', () => {
    commit('a', '2026-01-05T10:00:00Z', 'v1.1.0');
    commit('b', '2026-01-05T10:03:00Z');
    expect(notes('1.1.1').numbers).toEqual([13, 14, 15, 16, 17]);
    git(['tag', 'v1.1.1'], '2026-01-05T10:03:00Z');
    expect(notes('1.1.0').numbers).toEqual([5, 11, 12]);
  });
});

forEachShell('omcustom-release-notes Phase 1 block for the first release', () => {
  const first = { FIRST_RELEASE: '1' };

  beforeEach(() => {
    git(['tag', '-d', 'v1.0.0', 'v1.0.1', 'v1.0.2'], '2026-01-03T11:00:00Z');
  });

  test('takes the whole history and all closed issues up to now', () => {
    const result = notes('0.1.0', first);
    expect(result).toMatchObject({
      code: 0,
      numbers: [1, 2, 3, 4, 5, 11, 12, 13, 14, 15, 16, 17],
    });
    for (const subject of ['v1.0.0', 'v1.0.1', 'v1.0.2']) {
      expect(result.out).toContain(` ${subject}\n`);
      expect(result.out).toContain(`A\t${subject}\n`);
    }
  });

  test('ends at its tag when HEAD is already tagged', () => {
    git(['tag', 'v0.1.0'], '2026-01-03T11:00:00Z');
    expect(notes('0.1.0', first)).toMatchObject({ code: 0, numbers: [1, 2, 3, 4] });
  });

  test('stops without the explicit form', () => {
    const result = notes('0.1.0');
    expect(result).toMatchObject({ code: 1, out: '' });
    expect(result.log).toContain('No release tag below v0.1.0');
  });

  test('stops when a previous tag is named or an older release tag exists', () => {
    const stopped = (extra: Record<string, string>) => {
      const result = notes('0.1.0', { ...first, ...extra });
      expect(result).toMatchObject({ code: 1, out: '' });
      expect(result.log).toContain('FIRST_RELEASE=1 needs an empty previous tag');
    };
    git(['tag', 'start', 'HEAD~1'], '2026-01-03T11:00:00Z');
    stopped({ PREVIOUS_TAG: 'start' });
    git(['tag', 'v0.0.1', 'HEAD~1'], '2026-01-03T11:00:00Z');
    stopped({});
  });
});
