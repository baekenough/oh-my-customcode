/**
 * Behavioural tests for .github/workflows/triage-dispatch.yml: each `run:` block is read
 * from the YAML and executed with a fake `gh` first on PATH (no network, no real API).
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const WORKFLOW_PATH = resolve(import.meta.dir, '../../../.github/workflows/triage-dispatch.yml');

const WORKFLOW = parse(readFileSync(WORKFLOW_PATH, 'utf-8')) as {
  jobs: { triage: { steps: { name: string; run: string }[] } };
};

function block(name: string): string {
  const step = WORKFLOW.jobs.triage.steps.find((s) => s.name === name);
  if (!step) throw new Error(`step not found: ${name}`);
  return step.run.replace(/\$\{\{ github\.repository \}\}/g, 'acme/widgets');
}

// `label list` answers LIST_1 on the first call and LIST_2 afterwards; FAIL marks an error.
const FAKE_GH = `#!/bin/bash
echo "$1 $2" >> "$STATE/calls"
case "$1 $2" in
  "label list")
    n=$(grep -c '^label list' "$STATE/calls")
    if [ "$n" -eq 1 ]; then out=$LIST_1; else out=$LIST_2; fi
    [ "$out" = FAIL ] && { echo 'HTTP 500' >&2; exit 1; }
    printf '%s\\n' "$out" ;;
  "label create")
    [ "$CREATE" = FAIL ] && { echo 'simulated create failure' >&2; exit 1; } ;;
  "issue view")
    [ "$VIEW" = FAIL ] && { echo 'HTTP 502' >&2; exit 1; }
    printf '%s\\n' "$VIEW" ;;
esac
exit 0
`;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(step: string, env: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), 'triage-'));
  tempDirs.push(dir);
  writeFileSync(join(dir, 'gh'), FAKE_GH);
  chmodSync(join(dir, 'gh'), 0o755);
  writeFileSync(join(dir, 'calls'), '');
  const result = spawnSync('bash', ['-e', '-c', block(step)], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      STATE: dir,
      ISSUE_NUMBER: '7',
      ...env,
    },
  });
  const calls = readFileSync(join(dir, 'calls'), 'utf-8').split('\n').filter(Boolean);
  return { status: result.status, output: result.stdout + result.stderr, calls };
}

describe('triage-dispatch.yml - ensure triaged label', () => {
  const ensure = (env: Record<string, string>) =>
    run('Ensure triaged label exists', { LIST_1: 'bug', LIST_2: 'bug', CREATE: 'ok', ...env });

  it('leaves an existing label alone', () => {
    const r = ensure({ LIST_1: 'bug\ntriaged' });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['label list']);
  });

  it('creates a missing label after querying', () => {
    const r = ensure({});
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['label list', 'label create']);
  });

  it('fails and creates nothing when the query fails', () => {
    const r = ensure({ LIST_1: 'FAIL' });
    expect(r.status).toBe(1);
    expect(r.calls).toEqual(['label list']);
    expect(r.output).toContain('::error::label query failed');
  });

  it('succeeds when creation fails but the label is there on the second query', () => {
    const r = ensure({ CREATE: 'FAIL', LIST_2: 'triaged' });
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['label list', 'label create', 'label list']);
  });

  it('fails visibly when creation fails and the label is still missing', () => {
    const r = ensure({ CREATE: 'FAIL' });
    expect(r.status).toBe(1);
    expect(r.output).toContain('simulated create failure');
  });

  it('fails when creation and the second query both fail', () => {
    const r = ensure({ CREATE: 'FAIL', LIST_2: 'FAIL' });
    expect(r.status).toBe(1);
    expect(r.output).toContain('HTTP 500');
  });
});

describe('triage-dispatch.yml - triage acknowledgment', () => {
  const post = (VIEW: string) => run('Post triage acknowledgment', { VIEW });

  it('stops before commenting when the issue query fails', () => {
    const r = post('FAIL');
    expect(r.status).toBe(1);
    expect(r.calls).toEqual(['issue view']);
    expect(r.output).toContain('::error::issue label query failed');
  });

  it('comments and labels an issue that is not triaged', () => {
    const r = post('bug');
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['issue view', 'issue comment', 'issue edit']);
  });

  it('skips a triaged issue, whatever the case of the label', () => {
    const r = post('Triaged');
    expect(r.status).toBe(0);
    expect(r.calls).toEqual(['issue view']);
  });
});
