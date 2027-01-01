/**
 * An `init` over an existing installation that is killed, or that fails, anywhere: the project is the
 * old one or the new one, never something in between, and nothing of the user is lost. The same for the
 * way back. Copying the packaged files is a few hundred equal operations, of which some are taken.
 *
 * Every stop needs a project of its own and several processes, so that all of them take minutes. By
 * default only a selection runs, see `chosen`, and a line at the end says how many. Run all of them,
 * alone, after a change of `init`, the rollback, the backup or the project lock:
 *
 *   OMCUSTOM_KILL_ALL=1 bun test tests/unit/core/reinstall-kill.test.ts
 */

import { afterAll, describe, expect, it } from 'bun:test';
import { chmod, cp, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type FileOpPlan, runWithPlan } from '../../helpers/kill-at.js';
import { backupFolders, contentsBelow, lab, put, useLossLab } from '../../helpers/loss-lab.js';
import { addOwnFiles, linkFolders, MARKER, stateOf } from '../../helpers/reinstall-lab.js';

useLossLab();

const CHILD = join(import.meta.dir, '../../fixtures/init-child.ts');
const SLOW_TEST_MS = 900_000;
/** Of the operations that copy packaged files, every how many-th is taken */
const COPY_STEP = 150;
const AT_ONCE = 4;
const ALL = process.env.OMCUSTOM_KILL_ALL === '1';

/** What an operation is for, by the path in the project; what is none of these is the user's */
const STEPS: [string, RegExp][] = [
  ['lock', /^\.omcustom-lock/],
  ['marker', /^\.omcustom-init-unfinished/],
  ['backup', /^\.claude-backup-/],
  ['old folder', /^(CLAUDE\.md|\.claude|guides|\.omcustomrc\.json|\.omcustom\.lock\.json)$/],
  ['record', /^\.omcustom(rc|\.lock)\.json\./],
  ['settings', /^(\.claude\/settings|config\/)/],
  ['copy', /^(\.claude\/(?!agent-memory|skills\/agora)|guides\/)/],
];

/** One operation of a command, by its number */
interface Point {
  n: number;
  step: string;
}

function pointAt(line: string, index: number): Point {
  const path = /'[^']*\/project[^/]*\/([^']*)'/.exec(line)?.[1] ?? '';
  const step = STEPS.find(([, pattern]) => pattern.test(path))?.[0] ?? 'own';
  return { n: index + 1, step };
}

/** Per test: how many stops it takes by default, about how many there are, and the ones never left out */
const RUNS = {
  // The marker has to be there before the first folder moves: a review found no test that saw it
  killed: { some: 14, all: 90, always: (points: Point[]) => aroundMarker(points) },
  error: { some: 8, all: 90, always: () => [] },
  // The last folder comes back, then marker, note and lock go: reviews found faults here
  rollback: { some: 13, all: 40, always: (points: Point[]) => points.slice(-8) },
};
type Run = keyof typeof RUNS;

function aroundMarker(points: Point[]): Point[] {
  const first = points.findIndex(({ step }) => step === 'marker');
  return points.slice(first, first + 4);
}

const titleOf = (run: Run): string => {
  const { some, all } = RUNS[run];
  return ALL
    ? `all of about ${all} stops`
    : `${some} of about ${all} stops, OMCUSTOM_KILL_ALL=1 takes all`;
};

type End = 'first' | 'last';

/** How many stops ended, and how many there are, of the tests that ran */
const taken = new Map<Run, { ended: number; of: number }>();

// The titles say it too, but bun leaves out those of passing tests when an agent runs it (CLAUDECODE)
afterAll(() => {
  if (taken.size === 0) return;
  const counts = [...taken.values()];
  const sum = (key: 'ended' | 'of'): number => counts.reduce((all, count) => all + count[key], 0);
  const parts = [...taken].map(([run, { ended, of }]) => `${run} ${ended}/${of}`).join(', ');
  const hint = ALL ? '' : '; OMCUSTOM_KILL_ALL=1 takes all';
  process.stderr.write(`kill points: ${sum('ended')} of ${sum('of')} (${parts})${hint}\n`);
});

/**
 * The stops of one test: the ones never left out, the first or the last one of each step, and an even
 * stride over the rest. The two start states take different ends of the steps.
 */
function chosen(run: Run, points: Point[], end: End): Point[] {
  const { some, all, always } = RUNS[run];
  // Or the title is wrong
  expect(Math.abs(points.length - all)).toBeLessThan(10);
  const count = taken.get(run) ?? { ended: 0, of: 0 };
  taken.set(run, { ...count, of: count.of + points.length });
  if (ALL) return points;
  const ordered = end === 'first' ? points : [...points].reverse();
  // Of equal keys, a map keeps the last value
  const ofSteps = new Map([...ordered].reverse().map((point) => [point.step, point])).values();
  const picked = new Set([...always(points), ...ofSteps]);
  const rest = points.filter((point) => !picked.has(point));
  const missing = some - picked.size;
  expect(missing).toBeGreaterThanOrEqual(0);
  for (let i = 0; i < missing; i++) {
    const point = rest[Math.floor(((i + 0.5) * rest.length) / missing)];
    if (point !== undefined) picked.add(point);
  }
  return points.filter((point) => picked.has(point));
}

interface Bench {
  /** The start state, never changed */
  start: string;
  folder: string;
  env: Record<string, string>;
}

async function benchOf(prepare: (project: string) => Promise<void>): Promise<Bench> {
  const start = await lab.project('installed');
  await prepare(start);
  const folder = dirname(start);
  const bin = join(folder, 'bin');
  await mkdir(bin);
  await writeFile(join(bin, 'codex'), '#!/bin/sh\necho 1.0.0\n');
  await chmod(join(bin, 'codex'), 0o755);
  return { start, folder, env: { PATH: `${bin}:${process.env.PATH}` } };
}

async function copyOf({ start, folder }: Bench, name: string): Promise<string> {
  const project = join(folder, `project-${name}`);
  await cp(start, project, { recursive: true, verbatimSymlinks: true });
  return project;
}

const run = ({ env, folder }: Bench, project: string, command: string, plan: FileOpPlan = {}) =>
  runWithPlan(
    [CHILD, join(folder, 'registry'), command],
    { below: project, ...plan },
    {
      cwd: project,
      env,
    }
  );

/** The operations of `command` to stop at; of the ones that copy, every {@link COPY_STEP}-th */
async function pointsOf(bench: Bench, project: string, command: string): Promise<Point[]> {
  const log = join(bench.folder, `log-${command}`);
  const { exitCode, output } = await run(bench, project, command, { log });
  expect([output, exitCode]).toEqual([expect.any(String), 0]);
  const lines = (await readFile(log, 'utf-8')).trim().split('\n');
  let copies = 0;
  return lines.map(pointAt).filter(({ step }) => step !== 'copy' || copies++ % COPY_STEP === 0);
}

async function eachPoint(run: Run, points: readonly Point[], check: (n: number) => Promise<void>) {
  for (let first = 0; first < points.length; first += AT_ONCE) {
    const group = points.slice(first, first + AT_ONCE);
    await Promise.all(group.map(({ n }) => check(n)));
    const count = taken.get(run);
    if (count) count.ended += group.length;
  }
}

const TEXTS = ['MY AGORA', 'MORE', 'MY NESTED NOTES', 'MY MEMORY', 'MY GUIDE', '# MINE'];

/** Every text of the user is somewhere below the project, or where a link of the project leads */
async function expectAllTexts(n: number, project: string, texts = TEXTS): Promise<void> {
  const outside = await contentsBelow(join(dirname(project), 'guides-outside')).catch(() => []);
  const all = [...(await contentsBelow(project)), ...outside].map(([, text]) => text).join('\n');
  expect([n, texts.filter((text) => !all.includes(text))]).toEqual([n, []]);
}

/** Of a file that is being written, or a lock: a killed run leaves it */
const LEFT_BEHIND = /\.omcustom-(lock|init-unfinished|\d+-)/;
/** Files behind links, which are written when the new installation is in place already */
const WRITTEN_LAST = /^(config|real)\//;

/** Without a marker, nobody would repair it: everything that moves is all old or all new */
function expectWhole(n: number, now: string[], before: string[], after: string[]): void {
  const mine = now.filter((line) => !LEFT_BEHIND.test(line));
  const known = new Set([...before, ...after]);
  expect([n, mine.filter((line) => !known.has(line))]).toEqual([n, []]);
  const missingOf = (state: string[]): string[] =>
    state.filter((line) => !WRITTEN_LAST.test(line) && !mine.includes(line));
  const [old, next] = [missingOf(before), missingOf(after)];
  expect([n, old.length === 0 ? old : next]).toEqual([n, []]);
}

/** A copy with its backup has other inodes: it is undone when every root had moved, or not at all */
async function expectCopy(bench: Bench, n: number, project: string, before: string[]) {
  const copy = join(bench.folder, `project-${n}-copy`);
  await cp(project, copy, { recursive: true, verbatimSymlinks: true });
  const state = await stateOf(copy);
  const { exitCode } = await run(bench, copy, 'rollback');
  const left = (await stateOf(copy)).filter((line) => !LEFT_BEHIND.test(line));
  const wanted = exitCode === 0 ? before : state.filter((line) => !LEFT_BEHIND.test(line));
  expect([n, exitCode, left]).toEqual([n, exitCode, wanted]);
  await expectAllTexts(n, copy);
  await rm(copy, { recursive: true });
}

/** With a marker, every command but `init` stops, and the way back leads to the start state */
async function expectRepair(bench: Bench, n: number, project: string, before: string[]) {
  if (n % 3 === 0) await expectCopy(bench, n, project, before);
  const now = await contentsBelow(project);
  for (const command of n % 5 === 0 ? ['update', 'doctor', 'export'] : ['update']) {
    const { exitCode, output } = await run(bench, project, command);
    expect([n, command, exitCode]).toEqual([n, command, 1]);
    expect(output).toContain('omcustom init --rollback');
  }
  const left = await contentsBelow(project);
  left.delete('.omcustom-lock');
  now.delete('.omcustom-lock');
  expect([...left]).toEqual([...now]);

  const { exitCode, output } = await run(bench, project, 'rollback');
  expect([n, output, exitCode]).toEqual([n, expect.any(String), 0]);
  expect([n, await stateOf(project)]).toEqual([n, before]);
  await expectAllTexts(n, project);
}

interface MarkedRoot {
  path: string;
  existed: boolean;
  back?: true;
}

/**
 * Edit every root that the marker calls back, as an editor does that makes a new file. Returns the
 * paths that differ from the start state now, with their content.
 */
async function editWhatIsBack(project: string, n: number): Promise<Map<string, string>> {
  const edited = new Map<string, string>();
  if (!(await hasMarker(project))) return edited;
  const { roots } = JSON.parse(await readFile(join(project, MARKER), 'utf-8'));
  for (const { path } of (roots as MarkedRoot[]).filter(({ existed, back }) => existed && back)) {
    const isFolder = path === '.claude' || path === 'guides';
    const place = isFolder ? `${path}/edited-${n}.md` : path;
    const text = `${isFolder ? '' : await readFile(join(project, path), 'utf-8')}\nEDIT ${n}\n`;
    await writeFile(join(project, 'editor.tmp'), text);
    await rename(join(project, 'editor.tmp'), join(project, place));
    edited.set(place, text);
  }
  return edited;
}

/** The project is as at the start, except for what was edited after it was back */
async function expectEdits(
  n: number,
  project: string,
  before: string[],
  edited: Map<string, string>
) {
  for (const [path, content] of edited) {
    const now = await readFile(join(project, path), 'utf-8');
    expect([n, path, now]).toEqual([n, path, content]);
  }
  const paths = [...edited.keys()];
  const [now, start] = [await stateOf(project), before].map((state) =>
    // A new file in a linked folder is also in the folder behind the link
    state.filter(
      (line) =>
        !line.includes(`/edited-${n}.md `) && !paths.some((path) => line.startsWith(`${path} `))
    )
  );
  expect([n, now]).toEqual([n, start]);
}

/** Whichever run was the last one to know of them, somebody has named every folder. How many? */
async function expectNamed(n: number, project: string, outputs: string[]): Promise<number> {
  const folders = await backupFolders(project);
  const names = await Promise.all(
    folders.map(async (folder) =>
      (await readdir(join(project, folder))).map((name) => join(project, folder, name))
    )
  );
  const places = names.flat().filter((place) => place.includes('/set-aside-'));
  const said = outputs.join('\n');
  expect([n, places.filter((place) => !said.includes(place))]).toEqual([n, []]);
  return places.length;
}

/** A second rollback; one that was killed while it took over a lock names what to delete */
async function repeatRollback(bench: Bench, project: string): Promise<string> {
  const said = (await run(bench, project, 'rollback')).output;
  if (said.includes('another run is taking over the lock')) {
    for (const line of said.split('\n')) if (line.startsWith('  - ')) await rm(line.slice(4));
  }
  return said;
}

const hasMarker = async (project: string): Promise<boolean> =>
  (await readdir(project)).includes(MARKER);

const BENCHES: [string, End, (project: string) => Promise<void>][] = [
  ['own files', 'first', addOwnFiles],
  [
    'own files behind links',
    'last',
    async (project) => {
      await addOwnFiles(project);
      await linkFolders(project);
    },
  ],
];

describe.each(BENCHES)('init over an installation with %s', (_name, end, prepare) => {
  it(
    `killed anywhere: the next init ends as without the kill, and a rollback at the start (${titleOf('killed')})`,
    async () => {
      const bench = await benchOf(prepare);
      const before = await stateOf(bench.start);
      const whole = await copyOf(bench, 'whole');
      const points = chosen('killed', await pointsOf(bench, whole, 'init'), end);
      const after = await stateOf(whole);
      expect(after).not.toEqual(before);

      const seen = { marker: 0, none: 0 };
      await eachPoint('killed', points, async (n) => {
        const project = await copyOf(bench, `${n}`);
        expect((await run(bench, project, 'init', { at: n })).killed).toBe(true);
        await expectAllTexts(n, project);
        const isUnfinished = await hasMarker(project);
        seen[isUnfinished ? 'marker' : 'none']++;
        if (isUnfinished) await expectRepair(bench, n, project, before);
        else expectWhole(n, await stateOf(project), before, after);
        const { exitCode, output } = await run(bench, project, 'init');
        expect([n, output, exitCode]).toEqual([n, expect.any(String), 0]);
        expect([n, await stateOf(project)]).toEqual([n, after]);
        await expectAllTexts(n, project);
      });
      expect(seen.marker).toBeGreaterThan(ALL ? 20 : 5);
      expect(seen.none).toBeGreaterThan(2);
    },
    SLOW_TEST_MS
  );

  it(
    `with an error anywhere: the start state, or a marker with a message, or the new one named as incomplete (${titleOf('error')})`,
    async () => {
      const bench = await benchOf(prepare);
      const before = await stateOf(bench.start);
      const whole = await copyOf(bench, 'whole');
      const other = end === 'first' ? 'last' : 'first';
      const points = chosen('error', await pointsOf(bench, whole, 'init'), other);
      const codes = ['ENOSPC', 'EBUSY', 'EPERM'];
      await eachPoint('error', points, async (n) => {
        const project = await copyOf(bench, `${n}`);
        const error = codes[n % codes.length] ?? '';
        const { exitCode, output } = await run(bench, project, 'init', { at: n, error });
        await expectAllTexts(n, project);
        if (await hasMarker(project)) {
          expect([n, exitCode]).toEqual([n, 1]);
          expect(output).toMatch(/could not be put back|could not be removed/);
          expect((await run(bench, project, 'rollback')).exitCode).toBe(0);
          expect([n, await stateOf(project)]).toEqual([n, before]);
        } else if (output.includes('The project is as it was before')) {
          expect([n, exitCode, await stateOf(project)]).toEqual([n, 1, before]);
        } else if (output.includes('Nothing was changed')) {
          expect([n, exitCode, await stateOf(project)]).toEqual([n, 1, before]);
        } else if (exitCode === 1) {
          expect([n, output]).toEqual([
            n,
            expect.stringMatching(/The new installation is in place|cannot be locked/),
          ]);
        }
      });
    },
    SLOW_TEST_MS
  );

  it(
    `the way back killed anywhere, and files that appear before each attempt (${titleOf('rollback')})`,
    async () => {
      const bench = await benchOf(prepare);
      const before = await stateOf(bench.start);
      // Stopped with every root moved and a part of the new files there
      const probe = await copyOf(bench, 'probe');
      const points = await pointsOf(bench, probe, 'init');
      const middle = points[Math.floor(points.length / 2)]?.n ?? 0;
      const stopped = async (name: string): Promise<string> => {
        const project = await copyOf(bench, name);
        expect((await run(bench, project, 'init', { at: middle })).killed).toBe(true);
        expect(await hasMarker(project)).toBe(true);
        return project;
      };
      const plain = await pointsOf(bench, await stopped('plain'), 'rollback');
      const stops = chosen('rollback', plain, end);
      const seen = { edited: 0, setAside: 0 };

      await eachPoint('rollback', stops, async (n) => {
        const project = await stopped(`back-${n}`);
        await put(project, 'guides/new.md', `NEW GUIDE ${n}\n`).catch(() => undefined);
        const outputs = [(await run(bench, project, 'rollback', { at: n })).output];
        await expectAllTexts(n, project, [...TEXTS, `NEW GUIDE ${n}`]);
        const doc = join(project, 'CLAUDE.md');
        const isThere = (await readdir(project)).includes('CLAUDE.md');
        if (!isThere) await writeFile(doc, `NEW DOC ${n}\n`);
        const edited = await editWhatIsBack(project, n);
        if (edited.size > 0) seen.edited++;

        outputs.push(await repeatRollback(bench, project));
        const { exitCode, output } = await run(bench, project, 'rollback');
        outputs.push(output);
        const added = [`NEW GUIDE ${n}`, ...(isThere ? [] : [`NEW DOC ${n}`])];
        await expectAllTexts(n, project, [...TEXTS, ...added]);
        expect([n, output, exitCode]).toEqual([n, expect.any(String), 0]);
        await expectEdits(n, project, before, edited);
        seen.setAside += await expectNamed(n, project, outputs);
      });
      expect(seen.edited).toBeGreaterThan(3);
      expect(seen.setAside).toBeGreaterThan(ALL ? 10 : 3);
    },
    SLOW_TEST_MS
  );
});
