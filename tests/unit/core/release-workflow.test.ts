/**
 * Tests for the release workflow (.github/workflows/release.yml), issue #1792.
 *
 * The `test` job skips its duplicate suite only when the step
 * "Detect tree already verified by PR CI" can prove the tag's tree already passed PR CI.
 *
 * Part A: structural contract tests (release.yml + the ci.yml coupling the proof relies on).
 * Part B: offline behavioural tests — the step's shell script is extracted and run against a
 *         fixture git repository with a PATH-shimmed `gh`. No network, no real GitHub API.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

const RELEASE_WORKFLOW = resolve(import.meta.dir, '../../../.github/workflows/release.yml');
const CI_WORKFLOW = resolve(import.meta.dir, '../../../.github/workflows/ci.yml');

const PROVEN_STEP_NAME = 'Detect tree already verified by PR CI';
const TEST_STEP_NAME = 'Run tests with coverage';
const CI_TEST_STEP_NAME = 'Run tests with coverage and check threshold';
/** Job and step of ci.yml that run the tests; the job "Test" judges them */
const CI_RUNS = [
  ['test-coverage', 'Test coverage', 'Run covered tests'],
  ['test-plain', 'Test without coverage', 'Run remaining tests'],
] as const;
const SKIP_TRUE_LINE = 'echo "skip=true" >> "$GITHUB_OUTPUT"';
/** How GitHub starts bash for a step with `shell: bash`; the script follows */
const GITHUB_BASH = ['--noprofile', '--norc', '-e', '-o', 'pipefail'];

// ---------------------------------------------------------------------------
// Workflow model + helpers
// ---------------------------------------------------------------------------

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  shell?: string;
  env?: Record<string, string>;
  'continue-on-error'?: boolean;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  name?: string;
  needs?: string[] | string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface Workflow {
  name?: string;
  jobs?: Record<string, WorkflowJob | undefined>;
}

async function loadWorkflow(path: string): Promise<Workflow> {
  const text = await readFile(path, 'utf-8');
  return parse(text) as Workflow;
}

function findStep(job: WorkflowJob | undefined, predicate: (s: WorkflowStep) => boolean) {
  return job?.steps?.find(predicate);
}

// ---------------------------------------------------------------------------
// Part A — contract tests
// ---------------------------------------------------------------------------

describe('release.yml — test job contract', () => {
  it('keeps job names and the publish/verify dependency chain', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    expect(wf.jobs?.test?.name).toBe('Test');
    expect(wf.jobs?.publish?.needs).toEqual(['test', 'docs-validate']);
    expect(wf.jobs?.['verify-release']?.needs).toEqual(['publish']);
  });

  it('checks out with fetch-depth 0 (second parent + ancestry need full history)', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const checkout = findStep(wf.jobs?.test, (s) => s.name === 'Checkout');
    expect(checkout?.with?.['fetch-depth']).toBe(0);
  });

  it('grants checks/actions read while keeping the original write scopes', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const perms = wf.jobs?.test?.permissions;
    expect(perms?.checks).toBe('read');
    expect(perms?.actions).toBe('read');
    expect(perms?.contents).toBe('write');
    expect(perms?.packages).toBe('write');
    expect(perms?.['id-token']).toBe('write');
  });

  it('runs the prverified step as non-blocking, before the test step', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const steps = wf.jobs?.test?.steps ?? [];
    const proofIdx = steps.findIndex((s) => s.id === 'prverified');
    const testIdx = steps.findIndex((s) => s.name === TEST_STEP_NAME);
    expect(proofIdx).toBeGreaterThanOrEqual(0);
    expect(testIdx).toBeGreaterThanOrEqual(0);
    expect(proofIdx).toBeLessThan(testIdx);
    expect(steps[proofIdx]?.name).toBe(PROVEN_STEP_NAME);
    expect(steps[proofIdx]?.['continue-on-error']).toBe(true);
  });

  it('runs the prverified step with the shell options that the tests below use', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    expect(findStep(wf.jobs?.test, (s) => s.id === 'prverified')?.shell).toBe('bash');
  });

  it('gates the test step on steps.prverified.outputs.skip', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const testStep = findStep(wf.jobs?.test, (s) => s.name === TEST_STEP_NAME);
    expect(testStep?.if).toBe("steps.prverified.outputs.skip != 'true'");
  });

  it('writes skip=true on exactly one line (comments mentioning it do not count)', async () => {
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const proof = findStep(wf.jobs?.test, (s) => s.id === 'prverified');
    const lines = (proof?.run ?? '').split('\n').map((l) => l.trim());
    expect(lines.filter((l) => l === SKIP_TRUE_LINE)).toHaveLength(1);
  });
});

describe('ci.yml — coupling the proof relies on', () => {
  it('keeps workflow "CI", job "Test" and the real test step name', async () => {
    const ci = await loadWorkflow(CI_WORKFLOW);
    expect(ci.name).toBe('CI');
    expect(ci.jobs?.test?.name).toBe('Test');
    const step = findStep(ci.jobs?.test, (s) => s.name === CI_TEST_STEP_NAME);
    expect(step).toBeDefined();
  });

  it('keeps the names of the two jobs that run the tests, and of their steps', async () => {
    const ci = await loadWorkflow(CI_WORKFLOW);
    for (const [id, job, name] of CI_RUNS) {
      expect(ci.jobs?.[id]?.name).toBe(job);
      expect(findStep(ci.jobs?.[id], (s) => s.name === name)?.run).toContain('ci-test.sh');
    }
  });

  it('knows the files that the preload of bunfig.toml and the script `prepare` name', async () => {
    const read = (path: string) => readFile(resolve(import.meta.dir, '../../..', path), 'utf-8');
    const preload = /^preload = \["\.\/([^"]+)"\]$/m.exec(await read('bunfig.toml'))?.[1];
    const { prepare } = JSON.parse(await read('package.json')).scripts;
    expect(prepare).toBe('sh scripts/setup-hooks.sh || true');
    const known = CHANGED_FILES.map(([file]) => file);
    expect(known).toContain('scripts/setup-hooks.sh');
    expect(known).toContain(preload ?? 'no single preload in bunfig.toml');
  });

  it('names the base branch of the run in a step of Detect Changes', async () => {
    const { changes } = (await loadWorkflow(CI_WORKFLOW)).jobs ?? {};
    expect(changes?.name).toBe('Detect Changes');
    const named = changes?.steps?.filter((s) => s.name?.startsWith('Pull request into '));
    expect(named?.map((s) => s.name)).toEqual([
      `Pull request into \${{ github.base_ref || 'no branch' }}`,
    ]);
  });
});

describe('release.yml — the full suite, when nothing is proven', () => {
  const load = async () => {
    const steps = (await loadWorkflow(RELEASE_WORKFLOW)).jobs?.test?.steps ?? [];
    const at = steps.findIndex((s) => s.name === TEST_STEP_NAME);
    return { suite: steps[at], check: steps[at + 1] };
  };

  it('runs all test files and checks the coverage right after, under the same condition', async () => {
    const { suite, check } = await load();
    expect(suite?.run).toBe('bash .github/scripts/ci-test.sh all');
    expect(check?.if).toBe(suite?.if);
    expect(check?.env).toEqual({
      FUNC_COV: `\${{ steps.${suite?.id}.outputs.func }}`,
      LINE_COV: `\${{ steps.${suite?.id}.outputs.line }}`,
    });
  });

  it('has the limit of ci.yml', async () => {
    const limit = /^ *THRESHOLD=(\d+)$/m;
    const { check } = await load();
    const ci = findStep(
      (await loadWorkflow(CI_WORKFLOW)).jobs?.test,
      (s) => s.name === CI_TEST_STEP_NAME
    );
    expect(limit.exec(check?.run ?? '')?.[1]).toBe('98');
    expect(limit.exec(ci?.run ?? '')?.[1]).toBe('98');
  });

  it.each([
    ['98', '98.00', 0],
    ['100.00', '98.31', 0],
    ['97.99', '99', 1],
    ['99', '97.99', 1],
    ['', '99', 1],
    ['99', '', 1],
    ['NaN', '99', 1],
    ['99', '100.01', 1],
  ])('functions "%s" and lines "%s" end with %i', async (FUNC_COV, LINE_COV, status) => {
    const { check } = await load();
    const res = spawnSync('bash', [...GITHUB_BASH, '-c', check?.run ?? 'exit 99'], {
      env: { PATH: process.env.PATH, FUNC_COV, LINE_COV },
    });
    expect(res.status).toBe(status);
  });
});

// ---------------------------------------------------------------------------
// Part B — offline behavioural tests of the extracted step script
// ---------------------------------------------------------------------------

/** Selects the fixture JSON the `gh` shim serves ('fail' makes every gh call exit non-zero). */
type FixtureMode = string;

const WRONG_SHA = 'f'.repeat(40);
const NO_CHECK_RUN_REASON = 'no single completed successful Test check run on PR head';
const NO_REAL_STEP_REASON = 'did not run the real test step to success';
const NOT_BOTH_REASON = 'has no proof that both test jobs ran to success';

interface FixtureCase {
  label: string;
  mode: string;
  reason: string;
}

// Each mode differs from the valid ("ok") evidence in exactly one field, so it fails exactly one
// proof step of the script; a deleted/loosened proof step then turns the run into skip=true.
const CHECK_RUN_FAULTS: FixtureCase[] = [
  {
    label: 'check run from another app (app.id 999)',
    mode: 'cr-app-id',
    reason: NO_CHECK_RUN_REASON,
  },
  { label: 'check run still in_progress', mode: 'cr-in-progress', reason: NO_CHECK_RUN_REASON },
  { label: 'check run completed with failure', mode: 'cr-failure', reason: NO_CHECK_RUN_REASON },
  {
    label: 'two otherwise-valid Test check runs',
    mode: 'cr-two-runs',
    reason: NO_CHECK_RUN_REASON,
  },
  {
    label: 'check run head_sha differs from the PR head',
    mode: 'cr-head-sha',
    reason: NO_CHECK_RUN_REASON,
  },
  {
    label: 'a queued Test check run beside a successful one',
    mode: 'cr-and-queued',
    reason: NO_CHECK_RUN_REASON,
  },
  {
    label: 'a running Test check run beside a successful one',
    mode: 'cr-and-running',
    reason: NO_CHECK_RUN_REASON,
  },
  {
    label: 'more check runs than received',
    mode: 'cr-total',
    reason: NO_CHECK_RUN_REASON,
  },
  { label: 'check_runs is null', mode: 'cr-null', reason: NO_CHECK_RUN_REASON },
];

const JOB_FAULTS: FixtureCase[] = [
  { label: 'job from workflow "Release"', mode: 'job-workflow-name', reason: NO_REAL_STEP_REASON },
  { label: 'job concluded failure', mode: 'job-failure', reason: NO_REAL_STEP_REASON },
  {
    label: 'job head_sha differs from the PR head',
    mode: 'job-head-sha',
    reason: NO_REAL_STEP_REASON,
  },
  {
    label: 'real test step name duplicated',
    mode: 'job-step-duplicated',
    reason: NO_REAL_STEP_REASON,
  },
  { label: 'real test step renamed', mode: 'job-step-renamed', reason: NO_REAL_STEP_REASON },
];

/** What a PR may not change, or its own CI run proves nothing */
const CHANGED_FILES: [string, string, string][] = [
  ['.github/workflows/ci.yml', 'name: CI\n# edited\n', 'the PR changed workflows'],
  ['.github/workflows/other.yml', 'name: Other\n', 'the PR changed workflows'],
  ['.github/scripts/ci-test.sh', 'exit 0\n', 'the PR changed workflows'],
  ['.github/tests-without-coverage.txt', 'a.test.ts\n', 'the PR changed workflows'],
  ['bunfig.toml', '[test]\n', 'the PR changed workflows'],
  ['.bun-version', '1.0.0\n', 'the PR changed workflows'],
  ['.npmrc', 'ignore-scripts=true\n', 'the PR changed workflows'],
  ['scripts/setup-hooks.sh', 'exit 0\n', 'the PR changed workflows'],
  ['tests/helpers/default-timeout.ts', '// edited\n', 'the PR changed workflows'],
  ['.env.test', 'A=1\n', 'the PR changed workflows'],
  ['tsconfig.json', '{}\n', 'the PR changed workflows'],
  ['tests/tsconfig.json', '{}\n', 'the PR changed workflows'],
  ['packages/a/package.json', '{"scripts":{"prepare":"x"}}\n', 'the PR changed workflows'],
  ['package.json', '{"version":"1.0.0","scripts":{"prepare":"x"}}\n', 'the PR changed the scripts'],
  ['package.json', '{"version":"1.0.0"}\n', 'the PR changed the scripts'],
  ['package.json', 'no json\n', 'cannot read package.json of the PR head'],
  // jq prints the scripts, which are those of the base, and then fails
  [
    'package.json',
    '{"version":"1.0.1","scripts":{}}\n}\n',
    'cannot read package.json of the PR head',
  ],
];

/** One thing wrong in the list of the CI runs of the PR head; `run` is the valid one */
const CI_RUN_FAULTS: [string, (run: Record<string, unknown>) => unknown][] = [
  ['a push', (run) => list({ ...run, event: 'push' })],
  ['another workflow file', (run) => list({ ...run, path: '.github/workflows/copy.yml' })],
  ['a failed run', (run) => list({ ...run, conclusion: 'failure' })],
  ['a cancelled run', (run) => list({ ...run, conclusion: 'cancelled' })],
  ['a run without a conclusion', (run) => list({ ...run, conclusion: null })],
  ['a run in progress', (run) => list({ ...run, status: 'in_progress' })],
  ['another run', (run) => list({ ...run, id: 78 })],
  ['a newer attempt', (run) => list({ ...run, run_attempt: 3 })],
  ['another commit', (run) => list({ ...run, head_sha: WRONG_SHA })],
  ['a queued run beside it', (run) => list(run, { ...run, id: 78, status: 'queued' })],
  ['a finished run beside it', (run) => list(run, { ...run, id: 78 })],
  ['more runs than received', (run) => ({ ...list(run), total_count: 2 })],
  ['no run', () => list()],
  ['no list', () => ({ message: 'Not Found' })],
];

const list = (...runs: Record<string, unknown>[]) => ({
  total_count: runs.length,
  workflow_runs: runs,
});

type ApiJob = Record<string, unknown> & { name: string };

/** What GitHub answers for the jobs of one attempt; each entry breaks one thing of a valid answer */
const ATTEMPT_FAULTS: [string, (jobs: ApiJob[]) => object][] = [
  ['no jobs', () => ({ jobs: [] })],
  ['more jobs than received', (jobs) => ({ total_count: 101, jobs })],
  [
    'a pull request into another branch',
    (jobs) => ({
      jobs: change(jobs, 'Detect Changes', {
        steps: [{ name: 'Pull request into release/v1', conclusion: 'success' }],
      }),
    }),
  ],
  [
    'no job that names the base branch',
    (jobs) => ({ jobs: jobs.filter(({ name }) => name !== 'Detect Changes') }),
  ],
  ['no job list', () => ({ message: 'Not Found' })],
  ['another job as Test', (jobs) => ({ jobs: change(jobs, 'Test', { id: 999 }) })],
  // The CI before the split: "Test" ran everything itself
  ['only the job Test', (jobs) => ({ jobs: jobs.filter(({ name }) => name === 'Test') })],
  ...CI_RUNS.flatMap(([, job, step]): [string, (jobs: ApiJob[]) => object][] => [
    [`${job}: missing`, (jobs) => ({ jobs: jobs.filter(({ name }) => name !== job) })],
    [`${job}: twice`, (jobs) => ({ jobs: [...jobs, ...jobs.filter(({ name }) => name === job)] })],
    ...['failure', 'cancelled', 'skipped'].map((conclusion): [string, (j: ApiJob[]) => object] => [
      `${job}: ${conclusion}`,
      (jobs) => ({ jobs: change(jobs, job, { conclusion }) }),
    ]),
    [
      `${job}: a failed one beside a successful one`,
      (jobs) => ({ jobs: [...jobs, { ...jobs[0], name: job, conclusion: 'failure' }] }),
    ],
    [`${job}: in progress`, (jobs) => ({ jobs: change(jobs, job, { status: 'in_progress' }) })],
    [`${job}: other commit`, (jobs) => ({ jobs: change(jobs, job, { head_sha: WRONG_SHA }) })],
    [`${job}: other run`, (jobs) => ({ jobs: change(jobs, job, { run_id: 78 }) })],
    [`${job}: other attempt`, (jobs) => ({ jobs: change(jobs, job, { run_attempt: 1 }) })],
    [`${job}: other workflow`, (jobs) => ({ jobs: change(jobs, job, { workflow_name: 'Other' }) })],
    [`${job}: no steps`, (jobs) => ({ jobs: change(jobs, job, { steps: [] }) })],
    [
      `${job}: step skipped, as on a PR-merge push`,
      (jobs) => ({
        jobs: change(jobs, job, { steps: [{ name: step, conclusion: 'skipped' }] }),
      }),
    ],
  ]),
];

function change(jobs: ApiJob[], name: string, over: Record<string, unknown>): ApiJob[] {
  return jobs.map((job) => (job.name === name ? { ...job, ...over } : job));
}

/** The four answers of GitHub that the step reads */
interface Evidence {
  runs: unknown;
  job: unknown;
  jobs: object;
  ciRuns: unknown;
}

interface CaseResult {
  status: number | null;
  stdout: string;
  stderr: string;
  output: string;
}

describe('release.yml — prverified step script (offline fixture repo)', () => {
  let root = '';
  let repoDir = '';
  let shimDir = '';
  let fixtureDir = '';
  let stepScript = '';
  const shas = {
    merge: '',
    nonMerge: '',
    treeDiffers: '',
    treeDiffersAncestorOk: '',
    ancestryMasked: '',
    ancestryMaskedHead: '',
  };
  /** Merges into develop after `shas.merge`, and histories of develop without it on the first line */
  const develop = { movedOn: '', without: '', aside: '' };
  /** A merge of a PR that repairs a package.json with something after its JSON, and its head */
  const repaired = { merge: '', head: '' };
  /** Per entry of CHANGED_FILES: a merge of a PR that changed this file, and its head */
  const changed: { merge: string; head: string }[] = [];

  const gitEnv = (): Record<string, string> => ({
    PATH: process.env.PATH ?? '',
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
  });

  function git(...args: string[]): string {
    const res = spawnSync(
      'git',
      [
        '-c',
        'user.name=t',
        '-c',
        'user.email=t@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { cwd: repoDir, env: gitEnv(), encoding: 'utf-8' }
    );
    if (res.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
    }
    return res.stdout.trim();
  }

  async function commitFile(file: string, content: string, message: string): Promise<void> {
    await mkdir(dirname(join(repoDir, file)), { recursive: true });
    await writeFile(join(repoDir, file), content);
    git('add', file);
    git('commit', '-m', message);
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'release-workflow-test-'));
    repoDir = join(root, 'repo');
    shimDir = join(root, 'shim');
    fixtureDir = join(root, 'fixtures');
    await Promise.all([mkdir(repoDir), mkdir(shimDir), mkdir(fixtureDir)]);

    // Extract the step script from the real workflow.
    const wf = await loadWorkflow(RELEASE_WORKFLOW);
    const proof = findStep(wf.jobs?.test, (s) => s.id === 'prverified');
    if (!proof?.run) {
      throw new Error('prverified step run script not found in release.yml');
    }
    stepScript = join(root, 'step.sh');
    await writeFile(stepScript, proof.run);

    // Fixture history: A (main) -> B (head) ; M = merge(main, head) ; M2 = merge(C, head).
    git('init', '-q', '-b', 'main');
    git('init', '-q', '--bare', join(root, 'origin.git'));
    git('remote', 'add', 'origin', join(root, 'origin.git'));
    await commitFile('.github/workflows/ci.yml', 'name: CI\n', 'workflow');
    await commitFile('package.json', '{"version":"1.0.0","scripts":{}}\n', 'package');
    await commitFile('base.txt', 'base\n', 'A');
    for (const [i, [file, content]] of CHANGED_FILES.entries()) {
      git('checkout', '-q', '-b', `changes-${i}`, 'main');
      await commitFile(file, content, `change ${file}`);
      const head = git('rev-parse', 'HEAD');
      git('checkout', '-q', '-b', `merge-${i}`, 'main');
      git('merge', '--no-ff', '-q', '-m', 'M', `changes-${i}`);
      changed.push({ merge: git('rev-parse', 'HEAD'), head });
    }
    git('checkout', '-q', 'main');
    git('branch', 'main2');
    git('branch', 'main3');
    git('checkout', '-q', '-b', 'pr-head');
    // As every release PR does
    await commitFile('package.json', '{"scripts":{},"version":"1.0.1"}\n', 'version');
    await commitFile('feature.txt', 'feature\n', 'B');
    shas.nonMerge = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('merge', '--no-ff', '-q', '-m', 'M', 'pr-head');
    shas.merge = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main2');
    await commitFile('other.txt', 'other\n', 'C');
    git('merge', '--no-ff', '-q', '-m', 'M2', 'pr-head');
    shas.treeDiffers = git('rev-parse', 'HEAD');

    // "Evil merge": base IS an ancestor of the PR head, but the merge commit adds an extra file,
    // so only the tree-equality check (not the ancestry check) can reject it.
    git('checkout', '-q', 'main3');
    git('merge', '--no-ff', '--no-commit', '-q', 'pr-head');
    await writeFile(join(repoDir, 'smuggled.txt'), 'not in the PR head\n');
    git('add', 'smuggled.txt');
    git('commit', '-q', '-m', 'M3');
    shas.treeDiffersAncestorOk = git('rev-parse', 'HEAD');

    // M4 (ancestry-only fault): main4 adds dup.txt; pr-head2 (branched before that) adds an
    // identical dup.txt plus its own file. The --no-ff merge tree equals the PR-head tree, but the
    // first parent is not an ancestor of the PR head, so only the ancestry check can reject it.
    git('checkout', '-q', '-b', 'main4', git('rev-parse', 'main2'));
    await commitFile('dup.txt', 'dup\n', 'D');
    git('checkout', '-q', '-b', 'pr-head2', git('rev-parse', 'main2'));
    await commitFile('dup.txt', 'dup\n', 'D-identical');
    await commitFile('feature2.txt', 'feature2\n', 'E');
    shas.ancestryMaskedHead = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main4');
    git('merge', '--no-ff', '-q', '-m', 'M4', 'pr-head2');
    shas.ancestryMasked = git('rev-parse', 'HEAD');

    git('checkout', '-q', '-b', 'later-pr', shas.merge);
    await commitFile('later.txt', 'later\n', 'F');
    git('checkout', '-q', '-b', 'moved-on', shas.merge);
    await commitFile('direct.txt', 'direct\n', 'G');
    git('merge', '--no-ff', '-q', '-m', 'M5', 'later-pr');
    develop.movedOn = git('rev-parse', 'HEAD');
    // develop went on from the base of the PR, and somebody merged the PR into the old base by hand
    git('checkout', '-q', '-b', 'without', `${shas.merge}^1`);
    await commitFile('newer.txt', 'newer\n', 'H');
    develop.without = git('rev-parse', 'HEAD');
    git('merge', '--no-ff', '-q', '-m', 'M6', shas.merge);
    develop.aside = git('rev-parse', 'HEAD');
    git('push', '-q', 'origin', `${shas.merge}:refs/heads/develop`);

    git('checkout', '-q', '-b', 'broken', `${shas.merge}^1`);
    await commitFile('package.json', '{"version":"1.0.0","scripts":{}}\n}\n', 'break');
    git('checkout', '-q', '-b', 'repair');
    await commitFile('package.json', '{"version":"1.0.0","scripts":{}}\n', 'repair');
    repaired.head = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'broken');
    git('merge', '--no-ff', '-q', '-m', 'M7', 'repair');
    repaired.merge = git('rev-parse', 'HEAD');

    // gh shim: serves fixture JSON chosen by GH_FIXTURE_MODE.
    const shim = [
      '#!/usr/bin/env bash',
      'mode="$GH_FIXTURE_MODE"',
      'if [ "$mode" = "fail" ]; then',
      '  echo "gh: HTTP 403: Resource not accessible by integration" >&2',
      '  exit 1',
      'fi',
      'case "$2" in',
      '  *check-runs*) cat "$GH_FIXTURE_DIR/$mode.check-runs.json" ;;',
      '  *actions/runs/77/attempts/2/jobs*) cat "$GH_FIXTURE_DIR/$mode.jobs.json" ;;',
      '  *actions/workflows/ci.yml/runs\\?head_sha=*) cat "$GH_FIXTURE_DIR/$mode.ci-runs.json" ;;',
      '  *actions/jobs/*) cat "$GH_FIXTURE_DIR/$mode.job.json" ;;',
      '  *) echo "gh shim: unexpected args: $*" >&2; exit 1 ;;',
      'esac',
      '',
    ].join('\n');
    await writeFile(join(shimDir, 'gh'), shim, { mode: 0o755 });

    const checkRun = (head: string, over: Record<string, unknown> = {}) => ({
      id: 123,
      name: 'Test',
      app: { id: 15368 },
      head_sha: head,
      status: 'completed',
      conclusion: 'success',
      ...over,
    });
    const checkRuns = (runs: unknown) => ({
      total_count: Array.isArray(runs) ? runs.length : 1,
      check_runs: runs,
    });
    const ciRun = (sha: string) => ({
      id: 77,
      run_attempt: 2,
      head_sha: sha,
      event: 'pull_request',
      path: '.github/workflows/ci.yml',
      status: 'completed',
      conclusion: 'success',
    });
    const job = (head: string, over: Record<string, unknown> = {}) => ({
      id: 123,
      run_id: 77,
      run_attempt: 2,
      status: 'completed',
      workflow_name: 'CI',
      name: 'Test',
      head_sha: head,
      conclusion: 'success',
      steps: [{ name: CI_TEST_STEP_NAME, conclusion: 'success' }],
      ...over,
    });

    const head = shas.nonMerge;
    const attemptJobs = (sha: string): ApiJob[] => [
      job(sha),
      job(sha, {
        id: 199,
        name: 'Detect Changes',
        steps: [{ name: 'Pull request into develop', conclusion: 'success' }],
      }),
      ...CI_RUNS.map(([, name, step], i) =>
        job(sha, { id: 200 + i, name, steps: [{ name: step, conclusion: 'success' }] })
      ),
    ];
    /** All the evidence that a commit needs */
    const proofOf = (sha: string): Evidence => ({
      runs: checkRuns([checkRun(sha)]),
      job: job(sha),
      jobs: { jobs: attemptJobs(sha) },
      ciRuns: list(ciRun(sha)),
    });
    const modes: Record<string, Partial<Evidence>> = {
      ok: { runs: checkRuns([checkRun(head)]), job: job(head) },
      // valid evidence for the M4 PR head (ancestry is then the only failing proof step)
      'ok-m4': proofOf(shas.ancestryMaskedHead),
      'cr-and-queued': {
        runs: checkRuns([
          checkRun(head),
          checkRun(head, { id: 124, status: 'queued', conclusion: null }),
        ]),
      },
      'cr-and-running': {
        runs: checkRuns([
          checkRun(head, { id: 124, status: 'in_progress', conclusion: null }),
          checkRun(head),
        ]),
      },
      'cr-total': { runs: { total_count: 2, check_runs: [checkRun(head)] } },
      'no-ci-runs': {},
      'no-run-id': { runs: checkRuns([checkRun(head)]), job: job(head, { run_id: null }) },
      'no-attempt': { runs: checkRuns([checkRun(head)]), job: job(head, { run_attempt: null }) },
      'other-attempt': {
        job: job(head, { run_attempt: 3 }),
        ciRuns: list({ ...ciRun(head), run_attempt: 3 }),
      },
      vacuous: {
        runs: checkRuns([checkRun(head)]),
        job: job(head, { steps: [{ name: CI_TEST_STEP_NAME, conclusion: 'skipped' }] }),
      },
      // check-run faults (job evidence stays valid)
      'cr-app-id': { runs: checkRuns([checkRun(head, { app: { id: 999 } })]), job: job(head) },
      'cr-in-progress': {
        runs: checkRuns([checkRun(head, { status: 'in_progress', conclusion: 'success' })]),
        job: job(head),
      },
      'cr-failure': {
        runs: checkRuns([checkRun(head, { conclusion: 'failure' })]),
        job: job(head),
      },
      'cr-two-runs': {
        runs: checkRuns([checkRun(head), checkRun(head, { id: 124 })]),
        job: job(head),
      },
      'cr-head-sha': {
        runs: checkRuns([checkRun(WRONG_SHA)]),
        job: job(head),
      },
      'cr-null': { runs: checkRuns(null), job: job(head) },
      // job faults (check-run evidence stays valid)
      'job-workflow-name': {
        runs: checkRuns([checkRun(head)]),
        job: job(head, { workflow_name: 'Release' }),
      },
      'job-failure': {
        runs: checkRuns([checkRun(head)]),
        job: job(head, { conclusion: 'failure' }),
      },
      'job-head-sha': {
        runs: checkRuns([checkRun(head)]),
        job: job(WRONG_SHA),
      },
      'job-step-duplicated': {
        runs: checkRuns([checkRun(head)]),
        job: job(head, {
          steps: [
            { name: CI_TEST_STEP_NAME, conclusion: 'success' },
            { name: CI_TEST_STEP_NAME, conclusion: 'success' },
          ],
        }),
      },
      'job-step-renamed': {
        runs: checkRuns([checkRun(head)]),
        job: job(head, { steps: [{ name: 'Run tests', conclusion: 'success' }] }),
      },
    };
    for (const [i, [, answer]] of ATTEMPT_FAULTS.entries()) {
      modes[`attempt-${i}`] = {
        runs: checkRuns([checkRun(head)]),
        job: job(head),
        jobs: answer(attemptJobs(head)),
      };
    }
    for (const [i, [, answer]] of CI_RUN_FAULTS.entries()) {
      modes[`ci-run-${i}`] = { ciRuns: answer(ciRun(head)) };
    }
    for (const [i, { head: changedHead }] of changed.entries()) {
      modes[`changed-${i}`] = proofOf(changedHead);
    }
    modes.repaired = proofOf(repaired.head);
    for (const [mode, parts] of Object.entries(modes)) {
      const fixture = { ...proofOf(head), ...parts };
      const jobs = { total_count: (fixture.jobs as { jobs?: [] }).jobs?.length, ...fixture.jobs };
      await writeFile(join(fixtureDir, `${mode}.jobs.json`), JSON.stringify(jobs));
      if (mode !== 'no-ci-runs') {
        await writeFile(join(fixtureDir, `${mode}.ci-runs.json`), JSON.stringify(fixture.ciRuns));
      }
      await writeFile(join(fixtureDir, `${mode}.check-runs.json`), JSON.stringify(fixture.runs));
      await writeFile(join(fixtureDir, `${mode}.job.json`), JSON.stringify(fixture.job));
    }
  }, 60_000);

  afterAll(async () => {
    if (root) {
      await rm(root, { recursive: true, force: true });
    }
  });

  /** `tip` is what the remote has as develop: by default the tagged commit, as right after a merge */
  async function runCase(
    label: string,
    sha: string,
    mode: FixtureMode,
    tip: string | null = sha
  ): Promise<CaseResult> {
    git('push', '-q', '-f', 'origin', `${tip ?? ''}:refs/heads/develop`);
    const outFile = join(root, `out-${label}`);
    const res = spawnSync('bash', [...GITHUB_BASH, stepScript], {
      cwd: repoDir,
      encoding: 'utf-8',
      env: {
        ...gitEnv(),
        PATH: `${shimDir}:${process.env.PATH ?? ''}`,
        GITHUB_OUTPUT: outFile,
        GITHUB_REPOSITORY: 'owner/repo',
        GITHUB_SHA: sha,
        GH_FIXTURE_MODE: mode,
        GH_FIXTURE_DIR: fixtureDir,
      },
    });
    const output = await readFile(outFile, 'utf-8').catch(() => '');
    return { status: res.status, stdout: res.stdout, stderr: res.stderr, output };
  }

  it('fixture sanity: merge tree equals PR-head tree, base is an ancestor', () => {
    expect(git('rev-parse', `${shas.merge}^{tree}`)).toBe(
      git('rev-parse', `${shas.nonMerge}^{tree}`)
    );
    expect(git('rev-parse', `${shas.treeDiffers}^{tree}`)).not.toBe(
      git('rev-parse', `${shas.nonMerge}^{tree}`)
    );
  });

  it('skips when the merge tree was proven by a successful real PR test step', async () => {
    const r = await runCase('positive', shas.merge, 'ok');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=true');
    expect(r.output).not.toContain('skip=false');
    expect(r.stdout).toContain('skipping duplicate test run');
  });

  it('skips also when develop has moved on since the merge', async () => {
    const r = await runCase('moved-on', shas.merge, 'ok', develop.movedOn);
    expect([r.status, r.output]).toEqual([0, 'skip=true\n']);
  });

  it('runs the suite for a merge by hand that develop does not have, or has beside its first line', async () => {
    for (const [label, tip] of Object.entries({ hand: develop.without, aside: develop.aside })) {
      const r = await runCase(label, shas.merge, 'ok', tip);
      expect([label, r.status, r.output]).toEqual([label, 0, 'skip=false\n']);
      expect(r.stdout).toContain('is not on the first-parent line of develop');
    }
  });

  it('asks the remote for develop, and runs the suite when it does not answer', async () => {
    // What the checkout knew of develop would be enough
    git('update-ref', 'refs/remotes/origin/develop', shas.merge);
    const r = await runCase('no-develop', shas.merge, 'ok', null);
    expect([r.status, r.output]).toEqual([0, 'skip=false\n']);
    expect(r.stdout).toContain('cannot fetch develop');
  });

  it('runs the suite when the package.json of the base has something after its JSON', async () => {
    const r = await runCase('repaired', repaired.merge, 'repaired');
    expect([r.status, r.output]).toEqual([0, 'skip=false\n']);
    expect(r.stdout).toContain('cannot read package.json of the base parent');
  });

  it('runs the suite for a non-merge commit', async () => {
    const r = await runCase('non-merge', shas.nonMerge, 'ok');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('not a 2-parent merge commit (fields=2)');
  });

  it('runs the suite when the merge tree differs from the PR-head tree', async () => {
    const r = await runCase('tree-differs', shas.treeDiffers, 'ok');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('differs from PR-head tree');
  });

  it('runs the suite when the merge adds changes even though the base is an ancestor', async () => {
    const r = await runCase('tree-differs-ancestor', shas.treeDiffersAncestorOk, 'ok');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('differs from PR-head tree');
  });

  it('runs the suite when the gh API lookup fails', async () => {
    const r = await runCase('gh-fail', shas.merge, 'fail');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('check-runs lookup failed');
  });

  it('runs the suite when the PR Test job never ran the real test step to success', async () => {
    const r = await runCase('vacuous', shas.merge, 'vacuous');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('did not run the real test step to success');
  });

  it('fixture sanity: M4 tree equals PR-head tree while the base is not an ancestor', () => {
    expect(git('rev-parse', `${shas.ancestryMasked}^{tree}`)).toBe(
      git('rev-parse', `${shas.ancestryMaskedHead}^{tree}`)
    );
    expect(git('rev-parse', `${shas.ancestryMasked}^2`)).toBe(shas.ancestryMaskedHead);
    const res = spawnSync(
      'git',
      ['merge-base', '--is-ancestor', `${shas.ancestryMasked}^1`, shas.ancestryMaskedHead],
      { cwd: repoDir, env: gitEnv(), encoding: 'utf-8' }
    );
    expect(res.status).toBe(1);
  });

  it('runs the suite when the tree is equal but the base is not an ancestor of the PR head (M4)', async () => {
    const r = await runCase('ancestry', shas.ancestryMasked, 'ok-m4');
    expect(r.status).toBe(0);
    expect(r.output).toContain('skip=false');
    expect(r.output).not.toContain('skip=true');
    expect(r.stdout).toContain('not an ancestor of the PR head');
  });

  for (const c of CHECK_RUN_FAULTS) {
    it(`runs the suite on a single-fault check-run response: ${c.label}`, async () => {
      const r = await runCase(c.mode, shas.merge, c.mode);
      expect(r.status).toBe(0);
      expect(r.output).toContain('skip=false');
      expect(r.output).not.toContain('skip=true');
      expect(r.stdout).toContain(c.reason);
    });
  }

  for (const c of JOB_FAULTS) {
    it(`runs the suite on a single-fault job response: ${c.label}`, async () => {
      const r = await runCase(c.mode, shas.merge, c.mode);
      expect(r.status).toBe(0);
      expect(r.output).toContain('skip=false');
      expect(r.output).not.toContain('skip=true');
      expect(r.stdout).toContain(c.reason);
    });
  }

  const attemptCases: [string, string, string][] = [
    ...ATTEMPT_FAULTS.map(([label], i): [string, string, string] => [
      label,
      `attempt-${i}`,
      NOT_BOTH_REASON,
    ]),
    ['no run id', 'no-run-id', 'no run id for Test job'],
    ['no attempt number', 'no-attempt', 'no run attempt for Test job'],
    ['a failed lookup of the jobs', 'other-attempt', 'jobs lookup failed'],
    ['a failed lookup of the CI runs', 'no-ci-runs', 'CI runs lookup failed'],
    ...CI_RUN_FAULTS.map(([label], i): [string, string, string] => [
      `among the CI runs, ${label}`,
      `ci-run-${i}`,
      'is not the only CI run of PR head',
    ]),
  ];
  it.each(attemptCases)('runs the suite when the attempt has: %s', async (_label, mode, reason) => {
    const r = await runCase(mode, shas.merge, mode);
    expect(r.status).toBe(0);
    expect(r.output).toBe('skip=false\n');
    expect(r.stdout).toContain(reason);
  });

  it.each(
    CHANGED_FILES.map(([file, , reason], i): [string, number, string] => [file, i, reason])
  )('runs the suite when the PR changed what its own proof rests on: %s (%i)', async (_file, i, reason) => {
    const r = await runCase(`changed-${i}`, changed[i]?.merge ?? '', `changed-${i}`);
    expect(r.status).toBe(0);
    expect(r.output).toBe('skip=false\n');
    expect(r.stdout).toContain(reason);
  });
});
