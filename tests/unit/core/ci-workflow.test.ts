/**
 * Tests for the CI GitHub Actions workflow (.github/workflows/ci.yml).
 *
 * These tests validate workflow structure, logic correctness, and the PR-merge
 * duplicate-CI-skip gate by parsing the YAML directly — no actual GitHub Actions
 * runner required.
 *
 * Background (#1550): ci.yml runs on both `pull_request` and `push` (develop),
 * causing a PR merge to trigger CI twice (once on the PR, once again on the
 * resulting merge commit pushed to develop). A `merge_commit` detection gate was
 * added to `changes` job to skip the redundant push-triggered run — but ONLY when
 * the push is a genuine PR-merge commit. This file guards the hard constraint that
 * motivated the gate: feature commits pushed directly to develop must NEVER be
 * skipped, and no job may end up permanently "skipped" for required status checks
 * (which would leave branch protection stuck pending forever).
 */

import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const CI_WORKFLOW = resolve(import.meta.dir, '../../../.github/workflows/ci.yml');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function readWorkflow(): Promise<string> {
  return readFile(CI_WORKFLOW, 'utf-8');
}

interface WorkflowStep {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}

interface WorkflowJob {
  name?: string;
  if?: string;
  needs?: string[];
  outputs?: Record<string, string>;
  steps?: WorkflowStep[];
}

/** As the workflows write it */
const expression = (text: string): string => `\${{ ${text} }}`;

async function loadJobs(): Promise<Record<string, WorkflowJob>> {
  const doc = parse(await readWorkflow()) as { jobs: Record<string, WorkflowJob> };
  return doc.jobs;
}

const RUN_GATE = "needs.changes.outputs.merge_commit != 'true'";
const SKIP_GATE = "needs.changes.outputs.merge_commit == 'true'";
const PR_ONLY_RUN_GATE = `github.event_name == 'pull_request' && ${RUN_GATE}`;
const PR_ONLY_SKIP_GATE = `github.event_name != 'pull_request' || ${SKIP_GATE}`;

interface JobGateSpec {
  /** The step that does the job's real work: required by name, on the exact run gate, with this `run` fragment. */
  keyStep: string;
  keyRun: string;
  noticeName: string;
  skipGate: string;
  runGate: string;
}

const MERGE_NOTICE = 'PR-merge skip notice';
const mergeGated = (keyStep: string, keyRun: string): JobGateSpec => ({
  keyStep,
  keyRun,
  noticeName: MERGE_NOTICE,
  skipGate: SKIP_GATE,
  runGate: RUN_GATE,
});

/**
 * Every job except `changes` (the job that computes merge_commit) and `test` (the job that judges
 * the two test jobs, section F), each gated on merge_commit.
 * `retired-paths-fresh` additionally runs on pull requests only. Adding a job to ci.yml without
 * listing it here fails the completeness assertion below.
 */
const MERGE_GATED_JOBS: Record<string, JobGateSpec> = {
  'lockfile-sync': mergeGated('Verify lockfile consistency', 'bun install --frozen-lockfile'),
  lint: mergeGated('Run Biome lint', 'bun run lint'),
  'validate-docs': mergeGated('Validate documentation', 'validate-docs.ts --programmatic-only'),
  'test-coverage': mergeGated('Run covered tests', 'ci-test.sh coverage'),
  'test-plain': mergeGated('Run remaining tests', 'ci-test.sh plain'),
  'version-sync': mergeGated(
    'Verify package.json / manifest.json / lockfile versions match',
    'verify-version-sync.sh'
  ),
  'retired-paths-fresh': {
    keyStep: 'Verify templates/retired-template-paths.json is up to date',
    keyRun: 'generate-retired-template-paths.ts --check',
    noticeName: 'Skip notice',
    skipGate: PR_ONLY_SKIP_GATE,
    runGate: PR_ONLY_RUN_GATE,
  },
  'template-sync': mergeGated(
    'Verify .claude/ and templates/.claude/ are in sync',
    'src_skills=$(find .claude/skills'
  ),
};

/** Extract the top-level `on:` trigger block (between `on:` and `jobs:`). */
function extractTriggerBlock(content: string): string {
  const lines = content.split('\n');
  const onSection = lines.findIndex((l) => l.startsWith('on:'));
  const jobsSection = lines.findIndex((l) => l.startsWith('jobs:'));
  expect(onSection).toBeGreaterThan(-1);
  expect(jobsSection).toBeGreaterThan(onSection);
  return lines.slice(onSection, jobsSection).join('\n');
}

// ---------------------------------------------------------------------------
// A. File existence and basic structure
// ---------------------------------------------------------------------------

describe('ci.yml — file existence', () => {
  it('should exist at .github/workflows/ci.yml', async () => {
    const content = await readWorkflow();
    expect(content.length).toBeGreaterThan(0);
  });

  it('should be valid UTF-8 text (no binary content)', async () => {
    const content = await readWorkflow();
    expect(() => content.toString()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// B. Trigger preservation (hard-constraint guard)
// ---------------------------------------------------------------------------

describe('ci.yml — trigger preservation', () => {
  it('should keep the push trigger on develop — removing it leaves feature commits unverified', async () => {
    const content = await readWorkflow();
    const triggerBlock = extractTriggerBlock(content);
    expect(triggerBlock).toMatch(/^ {2}push:/m);
    // develop must be listed under the push trigger's branches
    const pushIndex = triggerBlock.indexOf('push:');
    const pullRequestIndex = triggerBlock.indexOf('pull_request:');
    const pushBlock =
      pullRequestIndex > pushIndex
        ? triggerBlock.slice(pushIndex, pullRequestIndex)
        : triggerBlock.slice(pushIndex);
    expect(pushBlock).toContain('develop');
  });

  it('should trigger on pull_request for develop and release/** branches', async () => {
    const content = await readWorkflow();
    const triggerBlock = extractTriggerBlock(content);
    expect(triggerBlock).toMatch(/^ {2}pull_request:/m);
    const pullRequestIndex = triggerBlock.indexOf('pull_request:');
    const pushIndex = triggerBlock.indexOf('push:');
    const pullRequestBlock =
      pushIndex > pullRequestIndex && pushIndex > -1
        ? triggerBlock.slice(pullRequestIndex, pushIndex)
        : triggerBlock.slice(pullRequestIndex);
    expect(pullRequestBlock).toContain('develop');
    expect(pullRequestBlock).toContain('release/**');
  });
});

// ---------------------------------------------------------------------------
// C. merge-commit gate logic
// ---------------------------------------------------------------------------

describe('ci.yml — merge-commit gate logic', () => {
  it('should declare a merge_commit output on the changes job', async () => {
    const content = await readWorkflow();
    expect(content).toMatch(
      /merge_commit:\s*\$\{\{\s*steps\.mergecheck\.outputs\.merge_commit\s*\}\}/
    );
  });

  it('should have a mergecheck step', async () => {
    const content = await readWorkflow();
    expect(content).toContain('id: mergecheck');
  });

  it('should combine a structural signal (rev-list --parents) AND a textual signal (Merge pull request #) with &&', async () => {
    const content = await readWorkflow();
    // Structural signal: parent-count check via rev-list --parents
    expect(content).toContain('rev-list --parents');
    // Textual signal: commit subject pattern
    expect(content).toContain('Merge pull request #');
    // The two signals must be combined with a logical AND — not used independently
    expect(content).toMatch(
      /if\s*\[\s*"\$PARENTS"\s*=\s*"3"\s*\]\s*&&\s*\[\s*"\$TEXTUAL"\s*=\s*"true"\s*\]/
    );
  });

  it('should default merge_commit=false (fail-safe) when the event is not a push', async () => {
    const content = await readWorkflow();
    const mergecheckIndex = content.indexOf('id: mergecheck');
    expect(mergecheckIndex).toBeGreaterThan(-1);
    // The mergecheck step body extends to the next top-level step ("- name:")
    const afterMergecheck = content.slice(mergecheckIndex);
    const nextStepIndex = afterMergecheck.indexOf('\n      - name:');
    const mergecheckBlock =
      nextStepIndex > -1 ? afterMergecheck.slice(0, nextStepIndex) : afterMergecheck;
    expect(mergecheckBlock).toMatch(/github\.event_name.*!=\s*"push"/);
    expect(mergecheckBlock).toContain('merge_commit=false');
  });
});

// ---------------------------------------------------------------------------
// D. Structural safeguards (most critical)
// ---------------------------------------------------------------------------

describe('ci.yml — structural safeguards', () => {
  it('should have no job-level `if` except always() on the judging job — a skipped required check does not block a merge', async () => {
    const content = await readWorkflow();
    // Job-level properties (name, runs-on, needs, outputs, steps, if) are indented
    // exactly 4 spaces under "  <job-id>:" (2-space indent). Step-level `if:` is
    // nested inside a step list item and is indented 8 spaces (or more).
    // A job-level `if:` would appear as an exactly-4-space-indented "if:" line.
    const jobLevelIfPattern = /^ {4}if:/m;
    expect(content.match(new RegExp(jobLevelIfPattern, 'gm'))).toHaveLength(1);
    // Parsed check too: a re-indented job body (valid YAML) can evade the text pattern above.
    const jobs = await loadJobs();
    for (const [jobId, job] of Object.entries(jobs)) {
      expect([jobId, job.if]).toEqual([jobId, jobId === 'test' ? 'always()' : undefined]);
    }
  });

  it('should have no continue-on-error, which would turn a failed job into a successful one', async () => {
    expect(await readWorkflow()).not.toContain('continue-on-error');
  });

  it('should have one job per name, so that no other job reports as "Test"', async () => {
    const names = Object.values(await loadJobs()).map((job) => job.name);
    expect(names).not.toContain(undefined);
    expect(new Set(names).size).toBe(names.length);
  });

  it('should preserve the exact job names used as required status checks', async () => {
    const content = await readWorkflow();
    // 'Rust Tests' is intentionally absent: the rust-test job was removed with ontology-rag (#1960).
    const requiredNames = ['Lint', 'Test', 'Version Sync', 'Template Sync'];
    for (const name of requiredNames) {
      // Anchor to end-of-line so a rename like "Lint" -> "Linting" does NOT
      // satisfy this check via substring containment.
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      expect(content).toMatch(new RegExp(`name: ${escaped}$`, 'm'));
    }
  });

  it('should never gate the changes job itself on merge_commit (it computes the output, so it must always run)', async () => {
    const content = await readWorkflow();
    const changesIndex = content.indexOf('  changes:');
    expect(changesIndex).toBeGreaterThan(-1);
    const nextJobIndex = content.indexOf('\n  lockfile-sync:');
    expect(nextJobIndex).toBeGreaterThan(changesIndex);
    const changesJobBlock = content.slice(changesIndex, nextJobIndex);
    expect(changesJobBlock).not.toContain('merge_commit ==');
    expect(changesJobBlock).not.toContain('merge_commit !=');
  });
});

// ---------------------------------------------------------------------------
// E. Gate application scope
// ---------------------------------------------------------------------------

// Scope: this block pins the gates (exact `if` strings), the set of jobs, each skip notice's position and
// keys, the presence of each key step, and that its `run` contains its real command fragment. It does not
// check step order, other step keys (e.g. `continue-on-error`), or the shell semantics of a `run`
// (e.g. `|| true`, or the fragment placed inside an echo or a comment).
describe('ci.yml — gate application scope', () => {
  it('should list every job except changes and test in the merge-gated set (no unchecked job)', async () => {
    const jobs = await loadJobs();
    const checked = Object.keys(MERGE_GATED_JOBS).sort();
    const actual = Object.keys(jobs)
      .filter((id) => id !== 'changes' && id !== 'test')
      .sort();
    expect(actual).toEqual(checked);
  });

  it('should gate every step of every merge-gated job on exactly its gate and nothing else', async () => {
    const jobs = await loadJobs();
    // rust-test was a merge-gated job too; it was removed with ontology-rag (#1960).
    for (const [jobId, spec] of Object.entries(MERGE_GATED_JOBS)) {
      const steps = jobs[jobId]?.steps ?? [];
      // Each job must keep its real work step: on the exact run gate, with the fragment of its real command
      // in `run`. This is a presence check only; it does not evaluate shell semantics (e.g. `|| true`).
      const keyStep = steps.find((st) => st.name === spec.keyStep);
      expect(`${jobId} / ${spec.keyStep}: ${keyStep?.if}`).toBe(
        `${jobId} / ${spec.keyStep}: ${spec.runGate}`
      );
      expect(keyStep?.run ?? '').toContain(spec.keyRun);
      // Exactly one skip notice, first, with the exact skip gate and only the keys if/name/run; its `run` must
      // be a single `echo "..."` with no `$`, backtick, backslash or inner double quote.
      const notices = steps.filter((st) => st.name === spec.noticeName);
      expect(notices.length).toBe(1);
      const notice = steps[0] ?? {};
      expect(notice.name).toBe(spec.noticeName);
      expect(notice.if).toBe(spec.skipGate);
      expect(Object.keys(notice).sort()).toEqual(['if', 'name', 'run']);
      expect(notice.run ?? '').toMatch(/^echo "[^"$`\\]*"$/);
      // Every other step runs on the exact run gate: no extra term, other output, or missing `if`.
      for (const step of steps.slice(1)) {
        expect(`${jobId} / ${step.name ?? step.uses ?? step.run}: ${step.if}`).toBe(
          `${jobId} / ${step.name ?? step.uses ?? step.run}: ${spec.runGate}`
        );
      }
    }
  });

  it('should run the source lockfile drift check (#2005) in version-sync, after setup-bun, on the exact run gate', async () => {
    const jobs = await loadJobs();
    const steps = jobs['version-sync']?.steps ?? [];
    const checkIndex = steps.findIndex((st) =>
      (st.run ?? '').includes('sync-source-lockfile.ts --check')
    );
    expect(checkIndex).toBeGreaterThan(0);
    expect(steps[checkIndex]?.if).toBe(RUN_GATE);
    // The script needs bun and (per #2005) no `bun install`: setup-bun must come first, also gated.
    const setupBunIndex = steps.findIndex((st) => (st.uses ?? '').startsWith('oven-sh/setup-bun'));
    expect(setupBunIndex).toBeGreaterThan(0);
    expect(setupBunIndex).toBeLessThan(checkIndex);
    expect(steps[setupBunIndex]?.if).toBe(RUN_GATE);
  });

  it('should expose only merge_commit as an output of the changes job', async () => {
    const jobs = await loadJobs();
    expect(Object.keys(jobs.changes?.outputs ?? {})).toEqual(['merge_commit']);
  });

  it('should have no docs-only path classification: the changes job only computes merge_commit', async () => {
    const content = await readWorkflow();
    expect(content).not.toContain('outputs.code');
    expect(content).not.toMatch(/Docs-only skip notice/i);
    expect(content).not.toContain('id: filter');
    expect(content).not.toContain('pkg_version_only');
  });

  it('should have validate-docs, version-sync, and template-sync depend on the changes job', async () => {
    const content = await readWorkflow();
    const alwaysRunJobs = ['validate-docs:', 'version-sync:', 'template-sync:'];
    for (const jobId of alwaysRunJobs) {
      const jobIndex = content.indexOf(`\n  ${jobId}`);
      expect(jobIndex).toBeGreaterThan(-1);
      const rest = content.slice(jobIndex + 1);
      const nextJobMatch = rest.slice(1).match(/\n {2}[a-z-]+:\n/);
      const jobBlock = nextJobMatch ? rest.slice(0, (nextJobMatch.index ?? rest.length) + 1) : rest;
      expect(jobBlock).toMatch(/needs:\s*\[[^\]]*changes[^\]]*\]/);
      expect(jobBlock).toContain("needs.changes.outputs.merge_commit != 'true'");
    }
  });
});

// ---------------------------------------------------------------------------
// F. The required check "Test", which judges the two test jobs
// ---------------------------------------------------------------------------

describe('ci.yml — the required check "Test"', () => {
  const ALL = ['changes', 'lockfile-sync', 'test-coverage', 'test-plain'];

  it('should wait for both test jobs and take its input from their results and outputs', async () => {
    const jobs = await loadJobs();
    expect(jobs.test?.name).toBe('Test');
    expect(jobs.test?.needs).toEqual(ALL);
    expect(jobs.test?.steps).toHaveLength(1);
    const step = jobs.test?.steps?.[0];
    expect(step?.if).toBeUndefined();
    expect(step?.env).toEqual({
      EVENT: expression('github.event_name'),
      MERGE_COMMIT: expression('needs.changes.outputs.merge_commit'),
      CHANGES: expression('needs.changes.result'),
      LOCKFILE: expression('needs.lockfile-sync.result'),
      COVERAGE: expression('needs.test-coverage.result'),
      PLAIN: expression('needs.test-plain.result'),
      COVERAGE_RAN: expression('needs.test-coverage.outputs.ran'),
      PLAIN_RAN: expression('needs.test-plain.outputs.ran'),
      FUNC_COV: expression('needs.test-coverage.outputs.func'),
      LINE_COV: expression('needs.test-coverage.outputs.line'),
    });
    const output = (name: string) => expression(`steps.suite.outputs.${name}`);
    expect(jobs['test-coverage']?.outputs).toEqual({
      ran: output('ran'),
      func: output('func'),
      line: output('line'),
    });
    expect(jobs['test-plain']?.outputs).toEqual({ ran: output('ran') });
  });

  const PASSED = {
    EVENT: 'pull_request',
    MERGE_COMMIT: 'false',
    CHANGES: 'success',
    LOCKFILE: 'success',
    COVERAGE: 'success',
    PLAIN: 'success',
    COVERAGE_RAN: 'yes',
    PLAIN_RAN: 'yes',
    FUNC_COV: '98.06',
    LINE_COV: '98.31',
  };
  const MERGE_PUSH = {
    EVENT: 'push',
    MERGE_COMMIT: 'true',
    COVERAGE_RAN: '',
    PLAIN_RAN: '',
    FUNC_COV: '',
    LINE_COV: '',
  };

  async function judge(input: Partial<typeof PASSED>): Promise<number | null> {
    const script = (await loadJobs()).test?.steps?.[0]?.run ?? 'exit 99';
    // The options that `shell: bash` has on a runner
    return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      env: { PATH: process.env.PATH, ...PASSED, ...input },
    }).status;
  }

  it.each<[string, Partial<typeof PASSED>]>([
    ['both jobs of a pull request', {}],
    ['exactly 98 twice', { FUNC_COV: '98', LINE_COV: '98.00' }],
    ['100 percent', { FUNC_COV: '100.00' }],
    ['a direct push', { EVENT: 'push' }],
    ['the push of a PR-merge commit, where neither ran', MERGE_PUSH],
  ])('passes with %s', async (_name, input) => {
    expect(await judge(input)).toBe(0);
  });

  const notSuccess = ['failure', 'cancelled', 'skipped', ''];
  const JOBS = ['CHANGES', 'LOCKFILE', 'COVERAGE', 'PLAIN'] as const;
  it.each<[string, Partial<typeof PASSED>]>([
    ...JOBS.flatMap((job) =>
      notSuccess.map((result): [string, Partial<typeof PASSED>] => [
        `${job} "${result}"`,
        { [job]: result },
      ])
    ),
    ['no run with coverage', { COVERAGE_RAN: '' }],
    ['no run without coverage', { PLAIN_RAN: '' }],
    ['functions below 98', { FUNC_COV: '97.99' }],
    ['lines below 98', { LINE_COV: '97.99' }],
    ['no function value', { FUNC_COV: '' }],
    ['no line value', { LINE_COV: '' }],
    ['no number', { FUNC_COV: 'NaN' }],
    ['more than 100', { LINE_COV: '100.01' }],
    ['a value with more than a number', { LINE_COV: '99 98' }],
    ['the merge exception on a pull request', { ...MERGE_PUSH, EVENT: 'pull_request' }],
    ['no merge_commit value', { MERGE_COMMIT: '' }],
    ['another event', { EVENT: 'workflow_dispatch' }],
    ['a merge push that ran one job', { ...MERGE_PUSH, PLAIN_RAN: 'yes' }],
    ['a merge push with a failed job', { ...MERGE_PUSH, PLAIN: 'failure' }],
    ['a merge push with a skipped job', { ...MERGE_PUSH, COVERAGE: 'skipped' }],
  ])('fails with %s', async (_name, input) => {
    expect(await judge(input)).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// G. The weekly run of all kill points (reinstall-kill-all.yml)
// ---------------------------------------------------------------------------

interface KillWorkflow {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: Record<string, WorkflowJob & { strategy: { matrix: { include: KillShard[] } } }>;
}
interface KillShard {
  kind: string;
  title: string;
}

describe('reinstall-kill-all.yml', () => {
  const read = async (path: string) =>
    readFile(resolve(import.meta.dir, '../../..', path), 'utf-8');
  const load = async () =>
    parse(await read('.github/workflows/reinstall-kill-all.yml')) as KillWorkflow;

  it('runs weekly and by hand only, with read access and no name of another check', async () => {
    const doc = await load();
    expect(Object.keys(doc.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(doc.permissions).toEqual({ contents: 'read' });
    const names = Object.values(doc.jobs).map((job) => job.name);
    expect(names).toEqual([`All kill points (${expression('matrix.kind')})`]);
  });

  it('has one shard per kind of stop, each with the title of one test', async () => {
    const shards = (await load()).jobs['all-points']?.strategy.matrix.include ?? [];
    const source = await read('tests/unit/core/reinstall-kill.test.ts');
    const titles = [...source.matchAll(/^ {4}`(.*\$\{titleOf\('(\w+)'\)\}.*)`,$/gm)];
    expect(titles.map((match) => match[2]).sort()).toEqual(shards.map(({ kind }) => kind).sort());
    for (const { kind, title } of shards) {
      const kinds = titles.filter((match) => match[1]?.includes(title)).map((match) => match[2]);
      expect([title, kinds]).toEqual([title, [kind]]);
    }
  });

  /** The step with a `bun` that prints `output` */
  async function runStep(output: string, exit = 0): Promise<number | null> {
    const dir = await mkdtemp(join(tmpdir(), 'kill-all-'));
    try {
      const stub = '#!/bin/sh\nprintf "%s\\n" "$STUB_OUTPUT"\nexit "$STUB_EXIT"\n';
      await writeFile(join(dir, 'bun'), stub, { mode: 0o755 });
      const steps = (await load()).jobs['all-points']?.steps ?? [];
      const script = steps.at(-1)?.run ?? 'exit 99';
      return spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
        env: {
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          KIND: 'killed',
          TITLE: 'killed anywhere:',
          STUB_OUTPUT: output,
          STUB_EXIT: `${exit}`,
        },
      }).status;
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  const COUNT = 'kill points: 180 of 180 (killed 180/180)';

  it('passes when both tests passed and every stop was taken', async () => {
    expect(await runStep(`${COUNT}\n\n 2 pass\n 0 fail`)).toBe(0);
  });

  it.each([
    ['no test matched', 'error: regex matched 0 tests', 1],
    ['no test matched and bun succeeds', ' 0 pass', 0],
    ['one test only', `${COUNT}\n 1 pass`, 0],
    ['twelve tests', `${COUNT}\n 12 pass`, 0],
    ['no count', ' 2 pass', 0],
    ['a selection', 'kill points: 28 of 180 (killed 28/180); OMCUSTOM_KILL_ALL=1\n 2 pass', 0],
    ['no stop', 'kill points: 0 of 0 (killed 0/0)\n 2 pass', 0],
    ['another kind', 'kill points: 180 of 180 (error 180/180)\n 2 pass', 0],
    ['a failed run', `${COUNT}\n 2 pass`, 1],
  ])('fails with %s', async (_name, output, exit) => {
    expect(await runStep(output, exit)).toBe(1);
  });
});
