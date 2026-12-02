/**
 * Tests for the upstream-release-monitor workflow
 * (.github/workflows/upstream-release-monitor.yml) and the two wrapper skills it watches.
 *
 * Three layers:
 *  1. Structural assertions on the parsed workflow YAML (triggers, permissions, SHA pins,
 *     no expression interpolation in `run:` bodies).
 *  2. Behavioural tests: the embedded Python script is extracted and executed with `python3`
 *     against a fake `gh` executable placed first on PATH (no network, no real API) and a
 *     temp copy of the wrapper SKILL.md files. Every negative case has a paired positive case.
 *  3. Guard tests for the wrapper skill directories and their templates mirrors.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const ROOT = resolve(import.meta.dir, '../../..');
const WORKFLOW_PATH = join(ROOT, '.github/workflows/upstream-release-monitor.yml');

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const BODY_MARKER = 'LEAK-MARKER-9f3c1d';
const PUBLISHED = '2026-11-30T12:34:56Z';
const LABELS = 'automated,upstream-release';
const EXPR_OPEN = '${{';

interface Upstream {
  readonly name: string;
  readonly repo: string;
  readonly skill: string;
}

const ARCHIFY: Upstream = {
  name: 'archify',
  repo: 'tt-a1i/archify',
  skill: 'archify-integration',
};

const STACK_DIAGRAM: Upstream = {
  name: 'stack-diagram',
  repo: 'caru-ini/stack-diagram',
  skill: 'stack-diagram-integration',
};

const UPSTREAMS: readonly Upstream[] = [ARCHIFY, STACK_DIAGRAM];

// ---------------------------------------------------------------------------
// Workflow parsing helpers
// ---------------------------------------------------------------------------

interface WorkflowStep {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
}

interface WorkflowDoc {
  on: {
    schedule?: Array<{ cron?: string }>;
    workflow_dispatch?: {
      inputs?: Record<string, { type?: string; default?: unknown; required?: boolean }>;
    };
    [trigger: string]: unknown;
  };
  permissions: Record<string, string>;
  jobs: Record<string, { steps: WorkflowStep[] }>;
}

const WORKFLOW_TEXT = readFileSync(WORKFLOW_PATH, 'utf-8');
const WORKFLOW = parse(WORKFLOW_TEXT) as WorkflowDoc;

function allSteps(): WorkflowStep[] {
  return Object.values(WORKFLOW.jobs).flatMap((job) => job.steps);
}

function monitorStep(): WorkflowStep {
  const step = allSteps().find((s) => typeof s.run === 'string' && s.run.includes('PYEOF'));
  if (!step) {
    throw new Error('monitor step with an embedded PYEOF heredoc not found');
  }
  return step;
}

/** Extracts the Python source between `python3 << 'PYEOF'` and the closing `PYEOF`. */
function extractScript(run: string): string {
  const lines = run.split('\n');
  const start = lines.findIndex((l) => l.trim() === "python3 << 'PYEOF'");
  if (start === -1) {
    throw new Error("heredoc opener python3 << 'PYEOF' not found");
  }
  const end = lines.findIndex((l, i) => i > start && l.trim() === 'PYEOF');
  if (end === -1) {
    throw new Error('heredoc terminator PYEOF not found');
  }
  return `${lines.slice(start + 1, end).join('\n')}\n`;
}

const SCRIPT = extractScript(monitorStep().run ?? '');

// ---------------------------------------------------------------------------
// Structural assertions
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - structure', () => {
  it('triggers on a daily schedule and on workflow_dispatch', () => {
    const cron = WORKFLOW.on.schedule?.[0]?.cron;
    expect(cron).toMatch(/^\S+ \S+ \* \* \*$/);
    expect(WORKFLOW.on.workflow_dispatch).toBeDefined();
  });

  it('declares a boolean dry_run input on workflow_dispatch, default false and not required', () => {
    const dryRun = WORKFLOW.on.workflow_dispatch?.inputs?.dry_run;
    expect(dryRun).toBeDefined();
    expect(dryRun?.type).toBe('boolean');
    expect(dryRun?.default).toBe(false);
    expect(dryRun?.required).toBe(false);
  });

  it('does not trigger on push or pull_request events', () => {
    expect(Object.keys(WORKFLOW.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
  });

  it('grants exactly issues: write and contents: read', () => {
    expect(WORKFLOW.permissions).toEqual({ issues: 'write', contents: 'read' });
  });

  it('pins every uses: reference to a 40-hex commit SHA', () => {
    const refs = [...WORKFLOW_TEXT.matchAll(/^\s*-?\s*uses:\s*(\S+)/gm)].map((m) => m[1] ?? '');
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref).toMatch(/^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/);
    }
    // The parsed steps and the raw-text scan must agree (no uses: hidden from the regex).
    const parsedRefs = allSteps()
      .map((s) => s.uses)
      .filter((u): u is string => typeof u === 'string');
    expect(parsedRefs.sort()).toEqual([...refs].sort());
  });

  it('does not use textwrap.dedent (R017 restore-regression guard)', () => {
    expect(WORKFLOW_TEXT).not.toContain('textwrap.dedent');
    expect(SCRIPT).not.toContain('dedent');
  });

  it('passes inputs.dry_run to the script only through env', () => {
    const occurrences = WORKFLOW_TEXT.match(/inputs\.dry_run/g) ?? [];
    expect(occurrences).toHaveLength(1);
    expect(monitorStep().env?.DRY_RUN).toBe(`${EXPR_OPEN} inputs.dry_run }}`);
    expect(SCRIPT).not.toContain('inputs.');
    expect(SCRIPT).toContain('os.environ.get("DRY_RUN"');
  });

  it('has no GitHub expression interpolation inside any run: body or the extracted script', () => {
    for (const step of allSteps()) {
      if (typeof step.run === 'string') {
        expect(step.run).not.toContain(EXPR_OPEN);
      }
    }
    expect(SCRIPT).not.toContain(EXPR_OPEN);
  });

  it('extracts a non-trivial script whose heredoc delimiter is quoted', () => {
    expect(monitorStep().run).toContain("<< 'PYEOF'");
    expect(SCRIPT.split('\n').length).toBeGreaterThan(100);
  });
});

// ---------------------------------------------------------------------------
// Behavioural harness: embedded script + fake gh
// ---------------------------------------------------------------------------

const FAKE_GH = `#!/usr/bin/env python3
import json
import os
import sys

state = os.environ["FAKE_GH_DIR"]
argv = sys.argv[1:]
stdin_text = "" if sys.stdin is None or sys.stdin.isatty() else sys.stdin.read()

with open(os.path.join(state, "calls.jsonl"), "a", encoding="utf-8") as fh:
    fh.write(json.dumps({"argv": argv, "stdin": stdin_text}) + "\\n")

def flag(name):
    return os.path.exists(os.path.join(state, name))

def emit_file(name, default):
    path = os.path.join(state, name)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as fh:
            sys.stdout.write(fh.read())
    else:
        sys.stdout.write(default)

if argv[:1] == ["api"]:
    key = argv[1].replace("repos/", "", 1).replace("/releases", "").replace("/", "__")
    if flag("fail-api-" + key):
        sys.stderr.write("HTTP 500: simulated outage\\n")
        sys.exit(1)
    emit_file("releases-" + key + ".json", "[]")
    sys.exit(0)

if argv[:2] == ["issue", "list"]:
    if flag("fail-list"):
        sys.stderr.write("simulated issue list failure\\n")
        sys.exit(1)
    emit_file("issues.json", "[]")
    sys.exit(0)

if argv[:2] == ["issue", "create"]:
    if flag("fail-create"):
        sys.stderr.write("simulated issue create failure\\n")
        sys.exit(1)
    sys.stdout.write("https://github.com/acme/widgets/issues/1\\n")
    sys.exit(0)

sys.stderr.write("fake gh: unexpected invocation\\n")
sys.exit(2)
`;

interface FakeRelease {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string;
  name?: string;
  body?: string;
}

function release(tag: string, extra: Partial<FakeRelease> = {}): FakeRelease {
  return {
    tag_name: tag,
    draft: false,
    prerelease: false,
    published_at: PUBLISHED,
    name: `Release ${tag} ${BODY_MARKER}`,
    body: `${BODY_MARKER} release notes for ${tag}`,
    ...extra,
  };
}

interface RunOptions {
  /** upstream repo -> releases (array is JSON-encoded; a string is written verbatim). */
  releases?: Record<string, FakeRelease[] | string>;
  /** Titles reported by `gh issue list`. */
  existingTitles?: string[];
  /** Raw DRY_RUN env value; defaults to '' (what a scheduled run passes). */
  dryRun?: string;
  /** Upstream repos whose `gh api` call fails. */
  failApi?: string[];
  failList?: boolean;
  failCreate?: boolean;
  /** Wrapper skill dir name -> replacement SKILL.md content. */
  skillOverrides?: Record<string, string>;
}

interface GhCall {
  argv: string[];
  stdin: string;
}

interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  calls: GhCall[];
  creates: GhCall[];
  callsRaw: string;
}

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function optionValue(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

function installSkills(work: string, overrides: Record<string, string> = {}): void {
  // Temp copy of the wrapper SKILL.md files at the paths the script reads (relative to cwd).
  for (const upstream of UPSTREAMS) {
    const dir = join(work, '.claude/skills', upstream.skill);
    mkdirSync(dir, { recursive: true });
    cpSync(join(ROOT, '.claude/skills', upstream.skill, 'SKILL.md'), join(dir, 'SKILL.md'));
    const override = overrides[upstream.skill];
    if (override !== undefined) {
      writeFileSync(join(dir, 'SKILL.md'), override, 'utf-8');
    }
  }
}

function writeFakeGhState(state: string, options: RunOptions): void {
  for (const [repo, value] of Object.entries(options.releases ?? {})) {
    const key = repo.replace('/', '__');
    const payload = typeof value === 'string' ? value : JSON.stringify(value);
    writeFileSync(join(state, `releases-${key}.json`), payload, 'utf-8');
  }
  const flags: string[] = (options.failApi ?? []).map((r) => `fail-api-${r.replace('/', '__')}`);
  if (options.failList) flags.push('fail-list');
  if (options.failCreate) flags.push('fail-create');
  for (const flag of flags) {
    writeFileSync(join(state, flag), '', 'utf-8');
  }
  if (options.existingTitles) {
    const issues = options.existingTitles.map((title) => ({ title }));
    writeFileSync(join(state, 'issues.json'), JSON.stringify(issues), 'utf-8');
  }
}

function runMonitor(options: RunOptions = {}): RunResult {
  const root = mkdtempSync(join(tmpdir(), 'omcustom-upstream-monitor-'));
  tempDirs.push(root);
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  const work = join(root, 'work');
  mkdirSync(bin, { recursive: true });
  mkdirSync(state, { recursive: true });

  const ghPath = join(bin, 'gh');
  writeFileSync(ghPath, FAKE_GH, 'utf-8');
  chmodSync(ghPath, 0o755);

  installSkills(work, options.skillOverrides);
  writeFakeGhState(state, options);

  const scriptPath = join(root, 'monitor.py');
  writeFileSync(scriptPath, SCRIPT, 'utf-8');

  const proc = spawnSync('python3', [scriptPath], {
    cwd: work,
    input: '',
    encoding: 'utf-8',
    timeout: 60_000,
    env: {
      PATH: `${bin}:${process.env.PATH ?? ''}`,
      HOME: root,
      GH_TOKEN: 'fake-token-not-real',
      GITHUB_REPOSITORY: 'acme/widgets',
      DRY_RUN: options.dryRun ?? '',
      FAKE_GH_DIR: state,
    },
  });

  const callsPath = join(state, 'calls.jsonl');
  const callsRaw = existsSync(callsPath) ? readFileSync(callsPath, 'utf-8') : '';
  const calls = callsRaw
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as GhCall);

  return {
    status: proc.status,
    stdout: proc.stdout ?? '',
    stderr: proc.stderr ?? '',
    calls,
    creates: calls.filter((c) => c.argv[0] === 'issue' && c.argv[1] === 'create'),
    callsRaw,
  };
}

/** Baseline (`source.version`) read from the real wrapper SKILL.md frontmatter. */
function baselineOf(upstream: Upstream): string {
  const text = readFileSync(join(ROOT, '.claude/skills', upstream.skill, 'SKILL.md'), 'utf-8');
  const fm = parse(text.split('---')[1] ?? '') as { source?: { version?: string } };
  const version = fm.source?.version;
  if (!version) {
    throw new Error(`no source.version in ${upstream.skill}`);
  }
  return version;
}

function parts(tag: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = tag.slice(1).split('.').map(Number);
  return [major, minor, patch];
}

/** Next patch above the baseline. */
function patchAbove(tag: string): string {
  const [major, minor, patch] = parts(tag);
  return `v${major}.${minor}.${patch + 1}`;
}

/** Next minor above the baseline. */
function minorAbove(tag: string): string {
  const [major, minor] = parts(tag);
  return `v${major}.${minor + 1}.0`;
}

/** A version whose numeric order differs from its lexical order against the baseline. */
function doubleDigitMinorAbove(tag: string): string {
  const [major, minor] = parts(tag);
  return `v${major}.${minor + 7}.0`;
}

function titleOf(upstream: Upstream, tag: string): string {
  return `Upstream release: ${upstream.name} ${tag}`;
}

function expectedBody(upstream: Upstream, tag: string, published = PUBLISHED): string {
  return (
    `**Tag:** ${tag}\n` +
    `**Published:** ${published}\n` +
    `**Release:** https://github.com/${upstream.repo}/releases/tag/${tag}\n`
  );
}

function expectNoMarkerLeak(result: RunResult): void {
  expect(result.callsRaw).not.toContain(BODY_MARKER);
  expect(result.stdout).not.toContain(BODY_MARKER);
  expect(result.stderr).not.toContain(BODY_MARKER);
  for (const call of result.calls) {
    expect(call.stdin).not.toContain(BODY_MARKER);
    expect(call.argv.join('\u0000')).not.toContain(BODY_MARKER);
  }
}

// ---------------------------------------------------------------------------
// (a) releases above baseline -> one create per version
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - releases above baseline', () => {
  it('runs under python3 and reports the interpreter used', () => {
    const version = spawnSync('python3', ['--version'], { encoding: 'utf-8' });
    expect(version.status).toBe(0);
    expect(`${version.stdout}${version.stderr}`).toMatch(/^Python 3\./);
  });

  it('reads each baseline from the wrapper SKILL.md source.version', () => {
    const result = runMonitor();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`baseline=${baselineOf(ARCHIFY)}`);
    expect(result.stdout).toContain(`baseline=${baselineOf(STACK_DIAGRAM)}`);
    expect(result.creates).toHaveLength(0);
  });

  it('creates exactly one issue per newer version with the exact title and labels', () => {
    const base = baselineOf(ARCHIFY);
    const v1 = patchAbove(base);
    const v2 = minorAbove(base);
    const v3 = doubleDigitMinorAbove(base);
    const result = runMonitor({
      // Unsorted on purpose: the script must sort numerically (v3.10.0 > v3.4.0 > v3.3.5).
      releases: { [ARCHIFY.repo]: [release(v3), release(v1), release(v2)] },
    });

    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(3);
    expect(result.creates.map((c) => optionValue(c.argv, '--title'))).toEqual([
      titleOf(ARCHIFY, v1),
      titleOf(ARCHIFY, v2),
      titleOf(ARCHIFY, v3),
    ]);
    for (const create of result.creates) {
      expect(optionValue(create.argv, '--label')).toBe(LABELS);
      expect(optionValue(create.argv, '--repo')).toBe('acme/widgets');
    }
    expect(result.stdout).toContain('3 created, 0 skipped, 0 failure(s)');
  });

  it('puts only tag, date and URL in the body and never the release body text', () => {
    const base = baselineOf(ARCHIFY);
    const v1 = patchAbove(base);
    const v2 = minorAbove(base);
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1), release(v2)] },
    });

    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(2);
    expect(optionValue(result.creates[0]?.argv ?? [], '--body')).toBe(expectedBody(ARCHIFY, v1));
    expect(optionValue(result.creates[1]?.argv ?? [], '--body')).toBe(expectedBody(ARCHIFY, v2));
    // The marker sits in every release body and name; it must appear in no gh argv or stdin.
    expectNoMarkerLeak(result);
  });

  it('checks for an existing issue (gh issue list) before each create', () => {
    const v1 = patchAbove(baselineOf(STACK_DIAGRAM));
    const result = runMonitor({ releases: { [STACK_DIAGRAM.repo]: [release(v1)] } });

    expect(result.status).toBe(0);
    const title = titleOf(STACK_DIAGRAM, v1);
    const listIndex = result.calls.findIndex(
      (c) => c.argv[0] === 'issue' && c.argv[1] === 'list' && c.argv.join(' ').includes(title)
    );
    const createIndex = result.calls.findIndex(
      (c) => c.argv[0] === 'issue' && c.argv[1] === 'create'
    );
    expect(listIndex).toBeGreaterThanOrEqual(0);
    expect(createIndex).toBeGreaterThan(listIndex);
    expect(optionValue(result.calls[createIndex]?.argv ?? [], '--title')).toBe(title);
  });

  it('handles both upstreams in one run and keeps their titles distinct', () => {
    const a1 = patchAbove(baselineOf(ARCHIFY));
    const s1 = patchAbove(baselineOf(STACK_DIAGRAM));
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(a1)], [STACK_DIAGRAM.repo]: [release(s1)] },
    });

    expect(result.status).toBe(0);
    expect(result.creates.map((c) => optionValue(c.argv, '--title'))).toEqual([
      titleOf(ARCHIFY, a1),
      titleOf(STACK_DIAGRAM, s1),
    ]);
    expect(optionValue(result.creates[1]?.argv ?? [], '--body')).toBe(
      expectedBody(STACK_DIAGRAM, s1)
    );
  });

  it('replaces a malformed published_at with "unknown" instead of echoing it', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const hostile = '2026-11-30T12:34:56Z\n**Release:** https://evil.example/x';
    const bad = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1, { published_at: hostile })] },
    });
    expect(bad.status).toBe(0);
    expect(optionValue(bad.creates[0]?.argv ?? [], '--body')).toBe(
      expectedBody(ARCHIFY, v1, 'unknown')
    );
    expect(bad.callsRaw).not.toContain('evil.example');

    // Paired positive: a well-formed date is carried through verbatim.
    const good = runMonitor({ releases: { [ARCHIFY.repo]: [release(v1)] } });
    expect(optionValue(good.creates[0]?.argv ?? [], '--body')).toBe(expectedBody(ARCHIFY, v1));
  });
});

// ---------------------------------------------------------------------------
// (b) ineligible releases -> no create (each paired with a positive)
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - ineligible releases', () => {
  function ineligibleFor(upstream: Upstream): FakeRelease[] {
    const base = baselineOf(upstream);
    const [major, minor, patch] = parts(base);
    const higher = minorAbove(base);
    return [
      release(higher, { draft: true }),
      release(higher, { prerelease: true }),
      release(`${upstream.name}-dsh-v1.2.0`),
      release(`${upstream.name}-v${major}.${minor + 1}.0`),
      release(`${higher}-rc1`),
      release(`v${major + 1}`),
      release(base),
      release(`v${major}.${minor}.${Math.max(patch - 1, 0)}`, patch === 0 ? { draft: true } : {}),
      release(`v${major}.0.0`, base === `v${major}.0.0` ? { draft: true } : {}),
    ];
  }

  it('creates nothing for drafts, prereleases, foreign-prefix tags, non-semver tags and versions <= baseline', () => {
    const result = runMonitor({
      releases: {
        [ARCHIFY.repo]: ineligibleFor(ARCHIFY),
        [STACK_DIAGRAM.repo]: ineligibleFor(STACK_DIAGRAM),
      },
    });
    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(0);
    expect(result.stdout).toContain('0 created, 0 skipped, 0 failure(s)');
    expect(result.stdout).toContain('0 release(s) newer than baseline.');
  });

  it('creates only the single eligible release when it is added to the same ineligible set', () => {
    const base = baselineOf(ARCHIFY);
    const eligible = patchAbove(base);
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [...ineligibleFor(ARCHIFY), release(eligible)] },
    });
    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(1);
    expect(optionValue(result.creates[0]?.argv ?? [], '--title')).toBe(titleOf(ARCHIFY, eligible));
    expectNoMarkerLeak(result);
  });

  it('ignores a draft above baseline but creates the same version once published (pair)', () => {
    const higher = minorAbove(baselineOf(ARCHIFY));
    const draft = runMonitor({
      releases: { [ARCHIFY.repo]: [release(higher, { draft: true })] },
    });
    expect(draft.creates).toHaveLength(0);

    const published = runMonitor({ releases: { [ARCHIFY.repo]: [release(higher)] } });
    expect(published.creates).toHaveLength(1);
  });

  it('ignores a prerelease above baseline but creates the same version once stable (pair)', () => {
    const higher = minorAbove(baselineOf(STACK_DIAGRAM));
    const pre = runMonitor({
      releases: { [STACK_DIAGRAM.repo]: [release(higher, { prerelease: true })] },
    });
    expect(pre.creates).toHaveLength(0);

    const stable = runMonitor({ releases: { [STACK_DIAGRAM.repo]: [release(higher)] } });
    expect(stable.creates).toHaveLength(1);
  });

  it('ignores archify-dsh-v1.2.0 style tags but accepts a plain vX.Y.Z tag (pair)', () => {
    const higher = minorAbove(baselineOf(ARCHIFY));
    const foreign = runMonitor({
      releases: { [ARCHIFY.repo]: [release('archify-dsh-v1.2.0'), release(`dsh-${higher}`)] },
    });
    expect(foreign.creates).toHaveLength(0);

    const plain = runMonitor({ releases: { [ARCHIFY.repo]: [release(higher)] } });
    expect(plain.creates).toHaveLength(1);
  });

  it('treats a version equal to the baseline as not new but the next patch as new (pair)', () => {
    const base = baselineOf(STACK_DIAGRAM);
    const equal = runMonitor({ releases: { [STACK_DIAGRAM.repo]: [release(base)] } });
    expect(equal.creates).toHaveLength(0);

    const next = runMonitor({ releases: { [STACK_DIAGRAM.repo]: [release(patchAbove(base))] } });
    expect(next.creates).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// (c) existing issue with the same title -> no create
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - duplicate detection', () => {
  it('skips a version whose exact title already exists and still creates the next one', () => {
    const base = baselineOf(ARCHIFY);
    const v1 = patchAbove(base);
    const v2 = minorAbove(base);
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1), release(v2)] },
      existingTitles: [titleOf(ARCHIFY, v1)],
    });

    expect(result.status).toBe(0);
    expect(result.creates.map((c) => optionValue(c.argv, '--title'))).toEqual([
      titleOf(ARCHIFY, v2),
    ]);
    expect(result.stdout).toContain(`SKIP   ${titleOf(ARCHIFY, v1)} - issue already exists`);
    expect(result.stdout).toContain('1 created, 1 skipped, 0 failure(s)');
  });

  it('creates when the only existing issue is a near-miss title (pair)', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1)] },
      existingTitles: [
        titleOf(STACK_DIAGRAM, v1),
        `${titleOf(ARCHIFY, v1)} (follow-up)`,
        titleOf(ARCHIFY, `${v1}0`),
      ],
    });

    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(1);
    expect(optionValue(result.creates[0]?.argv ?? [], '--title')).toBe(titleOf(ARCHIFY, v1));
  });

  it('skips every version when all titles already exist (nothing created, exit 0)', () => {
    const base = baselineOf(STACK_DIAGRAM);
    const v1 = patchAbove(base);
    const v2 = minorAbove(base);
    const result = runMonitor({
      releases: { [STACK_DIAGRAM.repo]: [release(v1), release(v2)] },
      existingTitles: [titleOf(STACK_DIAGRAM, v1), titleOf(STACK_DIAGRAM, v2)],
    });
    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(0);
    expect(result.stdout).toContain('0 created, 2 skipped, 0 failure(s)');
  });
});

// ---------------------------------------------------------------------------
// (d) dry_run
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - dry_run', () => {
  it('prints what it would create and creates nothing when DRY_RUN=true', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1)] },
      dryRun: 'true',
    });

    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(0);
    expect(result.stdout).toContain('DRY_RUN=True');
    expect(result.stdout).toContain(`DRYRUN ${titleOf(ARCHIFY, v1)}`);
    expect(result.stdout).toContain(expectedBody(ARCHIFY, v1));
    expect(result.stdout).toContain('0 created, 0 skipped, 0 failure(s)');
    expectNoMarkerLeak(result);
  });

  it('is case-insensitive about the dry_run value ("TRUE" is a dry run)', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const result = runMonitor({ releases: { [ARCHIFY.repo]: [release(v1)] }, dryRun: 'TRUE' });
    expect(result.creates).toHaveLength(0);
    expect(result.stdout).toContain('DRYRUN');
  });

  it('creates the issue when DRY_RUN is "false" or empty (pair)', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    for (const dryRun of ['false', '']) {
      const result = runMonitor({ releases: { [ARCHIFY.repo]: [release(v1)] }, dryRun });
      expect(result.status).toBe(0);
      expect(result.creates).toHaveLength(1);
      expect(result.stdout).toContain('DRY_RUN=False');
      expect(result.stdout).not.toContain('DRYRUN ');
    }
  });

  it('still consults existing issues during a dry run (dry run skips duplicates too)', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1)] },
      existingTitles: [titleOf(ARCHIFY, v1)],
      dryRun: 'true',
    });
    expect(result.creates).toHaveLength(0);
    expect(result.stdout).toContain('SKIP');
    expect(result.stdout).not.toContain('DRYRUN ');
  });
});

// ---------------------------------------------------------------------------
// (e) failures -> exit 1
// ---------------------------------------------------------------------------

describe('upstream-release-monitor.yml - failure handling', () => {
  it('exits 1 when gh api fails, and still processes the other upstream', () => {
    const s1 = patchAbove(baselineOf(STACK_DIAGRAM));
    const result = runMonitor({
      releases: {
        [ARCHIFY.repo]: [release(patchAbove(baselineOf(ARCHIFY)))],
        [STACK_DIAGRAM.repo]: [release(s1)],
      },
      failApi: [ARCHIFY.repo],
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`gh api failed for ${ARCHIFY.repo}`);
    expect(result.creates.map((c) => optionValue(c.argv, '--title'))).toEqual([
      titleOf(STACK_DIAGRAM, s1),
    ]);
    expect(result.stdout).toContain('1 created, 0 skipped, 1 failure(s)');
  });

  it('exits 0 for the same releases when the API works (pair)', () => {
    const result = runMonitor({
      releases: {
        [ARCHIFY.repo]: [release(patchAbove(baselineOf(ARCHIFY)))],
        [STACK_DIAGRAM.repo]: [release(patchAbove(baselineOf(STACK_DIAGRAM)))],
      },
    });
    expect(result.status).toBe(0);
    expect(result.creates).toHaveLength(2);
  });

  it('exits 1 and creates nothing when the releases payload is not valid JSON', () => {
    const result = runMonitor({ releases: { [ARCHIFY.repo]: '[{"tag_name": "v9.9.9"' } });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`cannot parse releases JSON for ${ARCHIFY.repo}`);
    expect(result.creates).toHaveLength(0);
  });

  it('exits 1 and does not create when gh issue list fails', () => {
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(patchAbove(baselineOf(ARCHIFY)))] },
      failList: true,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('issue list failed');
    expect(result.creates).toHaveLength(0);
  });

  it('exits 1 when gh issue create fails', () => {
    const v1 = patchAbove(baselineOf(ARCHIFY));
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release(v1)] },
      failCreate: true,
    });
    expect(result.status).toBe(1);
    expect(result.creates).toHaveLength(1);
    expect(result.stderr).toContain(`ERROR  ${titleOf(ARCHIFY, v1)} - create failed`);
    expect(result.stdout).toContain('0 created, 0 skipped, 1 failure(s)');
  });

  it('exits 1 without calling gh api when the baseline cannot be read', () => {
    const noVersion = '---\nname: archify-integration\nscope: package\n---\n\n# body\n';
    const result = runMonitor({
      releases: { [ARCHIFY.repo]: [release('v99.0.0')] },
      skillOverrides: { [ARCHIFY.skill]: noVersion },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('cannot read a vX.Y.Z baseline');
    expect(result.calls.some((c) => c.argv[0] === 'api' && c.argv[1]?.includes(ARCHIFY.repo))).toBe(
      false
    );
    expect(result.creates).toHaveLength(0);
  });

  it('rejects a baseline that is not in vX.Y.Z form (pair with the valid pin)', () => {
    const real = readFileSync(join(ROOT, '.claude/skills', ARCHIFY.skill, 'SKILL.md'), 'utf-8');
    const bare = real.replace(/^(\s+version:\s*)v/m, '$1');
    expect(bare).not.toBe(real);
    const bad = runMonitor({ skillOverrides: { [ARCHIFY.skill]: bare } });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('cannot read a vX.Y.Z baseline');

    const good = runMonitor();
    expect(good.status).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Wrapper skill guards (.claude/skills and templates mirror)
//
// The pin is NOT hard-coded: it is read from each SKILL.md frontmatter (source.version), and the
// install command in the same file must carry exactly that tag. Bumping only the SKILL.md pair
// (as the documented upgrade procedure says) keeps this guard green; a half-bump turns it red.
// ---------------------------------------------------------------------------

const SKILL_ROOTS = ['.claude/skills', 'templates/.claude/skills'] as const;
const VERSION_RE = /^v\d+\.\d+\.\d+$/;

interface WrapperInspection {
  entries: string[];
  name?: string;
  scope?: string;
  sourceType?: string;
  sourceUrl?: string;
  version?: string;
  /** True when SKILL.md contains `npx skills add <repo>@<source.version> ` (trailing space). */
  hasPinnedInstall: boolean;
}

/** Inspects one wrapper skill dir under `<repoRoot>/<skillRoot>/<skill>`. */
function inspectWrapper(
  repoRoot: string,
  skillRoot: string,
  upstream: Upstream
): WrapperInspection {
  const dir = join(repoRoot, skillRoot, upstream.skill);
  const text = readFileSync(join(dir, 'SKILL.md'), 'utf-8');
  const fm = parse(text.split('---')[1] ?? '') as {
    name?: string;
    scope?: string;
    source?: { type?: string; url?: string; version?: string };
  };
  const version = fm.source?.version;
  return {
    entries: readdirSync(dir),
    name: fm.name,
    scope: fm.scope,
    sourceType: fm.source?.type,
    sourceUrl: fm.source?.url,
    version,
    hasPinnedInstall:
      typeof version === 'string' && text.includes(`npx skills add ${upstream.repo}@${version} `),
  };
}

describe('wrapper skills - thin-wrapper guard', () => {
  for (const upstream of UPSTREAMS) {
    for (const base of SKILL_ROOTS) {
      describe(`${base}/${upstream.skill}`, () => {
        const inspected = inspectWrapper(ROOT, base, upstream);

        it('contains only SKILL.md (the upstream skill is not vendored)', () => {
          expect(inspected.entries).toEqual(['SKILL.md']);
        });

        it('has scope: package, external source and a vX.Y.Z source.version', () => {
          expect(inspected.name).toBe(upstream.skill);
          expect(inspected.scope).toBe('package');
          expect(inspected.sourceType).toBe('external');
          expect(inspected.sourceUrl).toBe(`https://github.com/${upstream.repo}`);
          expect(inspected.version).toMatch(VERSION_RE);
        });

        it('carries an install command pinned to exactly source.version', () => {
          expect(inspected.hasPinnedInstall).toBe(true);
        });
      });
    }

    it(`${upstream.skill}: templates mirror is byte-identical to the source copy`, () => {
      const source = readFileSync(join(ROOT, '.claude/skills', upstream.skill, 'SKILL.md'));
      const mirror = readFileSync(
        join(ROOT, 'templates/.claude/skills', upstream.skill, 'SKILL.md')
      );
      expect(mirror.equals(source)).toBe(true);
    });
  }
});

// ---------------------------------------------------------------------------
// Proof that the guard follows the SKILL.md pin instead of a constant: a temp tree whose pin
// (source.version + install-command tag) is bumped consistently stays green, a half-bump fails,
// and the monitor itself takes its baseline from the bumped file.
// ---------------------------------------------------------------------------

/** Copies both wrapper skills (both roots) into a temp repo root, applying `rewrite` to each text. */
function makeTempTree(rewrite: (text: string, upstream: Upstream) => string): string {
  const root = mkdtempSync(join(tmpdir(), 'omcustom-wrapper-pin-'));
  tempDirs.push(root);
  for (const upstream of UPSTREAMS) {
    for (const base of SKILL_ROOTS) {
      const dir = join(root, base, upstream.skill);
      mkdirSync(dir, { recursive: true });
      const text = readFileSync(join(ROOT, base, upstream.skill, 'SKILL.md'), 'utf-8');
      writeFileSync(join(dir, 'SKILL.md'), rewrite(text, upstream), 'utf-8');
    }
  }
  return root;
}

/** Frontmatter `source.version` line only (prose mentions of the old tag are left alone). */
function bumpFrontmatter(text: string, from: string, to: string): string {
  return text.replace(
    new RegExp(`^(\\s+version:\\s*)${from.replace(/\./g, '\\.')}\\s*$`, 'm'),
    `$1${to}`
  );
}

/** Install-command tag only. */
function bumpInstall(text: string, repo: string, from: string, to: string): string {
  return text.replaceAll(`npx skills add ${repo}@${from} `, `npx skills add ${repo}@${to} `);
}

describe('wrapper skills - guard follows the SKILL.md pin (not a constant)', () => {
  for (const upstream of UPSTREAMS) {
    const current = baselineOf(upstream);
    const bumped = minorAbove(current);

    it(`${upstream.skill}: pin + install tag bumped together in both copies stays green`, () => {
      const root = makeTempTree((text, u) =>
        u === upstream
          ? bumpInstall(bumpFrontmatter(text, current, bumped), u.repo, current, bumped)
          : text
      );
      for (const base of SKILL_ROOTS) {
        const inspected = inspectWrapper(root, base, upstream);
        expect(inspected.version).toBe(bumped);
        expect(inspected.version).not.toBe(current);
        expect(inspected.version).toMatch(VERSION_RE);
        expect(inspected.hasPinnedInstall).toBe(true);
        expect(inspected.entries).toEqual(['SKILL.md']);
      }
    });

    it(`${upstream.skill}: bumping only source.version (half-bump) is detected`, () => {
      const root = makeTempTree((text, u) =>
        u === upstream ? bumpFrontmatter(text, current, bumped) : text
      );
      for (const base of SKILL_ROOTS) {
        expect(inspectWrapper(root, base, upstream).hasPinnedInstall).toBe(false);
      }
    });

    it(`${upstream.skill}: bumping only the install tag (half-bump) is detected`, () => {
      const root = makeTempTree((text, u) =>
        u === upstream ? bumpInstall(text, u.repo, current, bumped) : text
      );
      for (const base of SKILL_ROOTS) {
        expect(inspectWrapper(root, base, upstream).hasPinnedInstall).toBe(false);
      }
    });

    it(`${upstream.skill}: a bumped pin becomes the monitor baseline`, () => {
      const real = readFileSync(join(ROOT, '.claude/skills', upstream.skill, 'SKILL.md'), 'utf-8');
      const text = bumpInstall(
        bumpFrontmatter(real, current, bumped),
        upstream.repo,
        current,
        bumped
      );
      const result = runMonitor({
        skillOverrides: { [upstream.skill]: text },
        releases: {
          [upstream.repo]: [release(current), release(bumped), release(patchAbove(bumped))],
        },
      });
      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`baseline=${bumped}`);
      // Only the release above the bumped pin is new; the old pin and the new pin are not.
      expect(result.creates.map((c) => optionValue(c.argv, '--title'))).toEqual([
        titleOf(upstream, patchAbove(bumped)),
      ]);
    });
  }
});
