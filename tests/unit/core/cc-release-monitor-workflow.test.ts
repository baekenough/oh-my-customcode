/**
 * Behavioural tests for .github/workflows/cc-release-monitor.yml: the embedded Python is
 * read from the YAML and executed with a fake `gh` first on PATH (no network).
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const WORKFLOW_PATH = resolve(import.meta.dir, '../../../.github/workflows/cc-release-monitor.yml');

const WORKFLOW = parse(readFileSync(WORKFLOW_PATH, 'utf-8')) as {
  jobs: { monitor: { steps: { run: string }[] } };
};

const SCRIPT = (WORKFLOW.jobs.monitor.steps[0]?.run ?? '')
  .split("python3 << 'PYEOF'\n")[1]
  ?.split('\nPYEOF')[0];

const RELEASES = JSON.stringify(
  ['v2.1.901', 'v2.1.902'].map((tag_name) => ({ tag_name, published_at: 'x', body: 'b' }))
);

// FAIL_LIST / FAIL_CREATE name the one version whose call fails.
const FAKE_GH = `#!/bin/bash
case "$1 $2" in
  "issue list")
    [[ -n "$FAIL_LIST" && "$*" == *"$FAIL_LIST"* ]] && { echo 'list outage' >&2; exit 1; }
    echo '[]' ;;
  "issue create")
    [[ -n "$FAIL_CREATE" && "$*" == *"$FAIL_CREATE"* ]] && { echo 'create refused' >&2; exit 1; }
    echo 'https://github.com/acme/widgets/issues/1' ;;
  *) cat "$STATE/releases.json" ;;
esac
`;

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function run(env: Record<string, string>) {
  if (!SCRIPT) throw new Error('embedded PYEOF script not found');
  const dir = mkdtempSync(join(tmpdir(), 'cc-monitor-'));
  tempDirs.push(dir);
  writeFileSync(join(dir, 'gh'), FAKE_GH);
  chmodSync(join(dir, 'gh'), 0o755);
  writeFileSync(join(dir, 'releases.json'), RELEASES);
  return spawnSync('python3', ['-c', SCRIPT], {
    encoding: 'utf-8',
    env: {
      ...process.env,
      PATH: `${dir}:${process.env.PATH}`,
      STATE: dir,
      GH_TOKEN: 'fake',
      GITHUB_REPOSITORY: 'acme/widgets',
      MIN_PATCH: '151',
      FAIL_LIST: '',
      FAIL_CREATE: '',
      ...env,
    },
  });
}

describe('cc-release-monitor.yml - failed gh calls', () => {
  it('exits 0 and reports no failure when every call succeeds', () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('2 created, 0 skipped, 0 failure(s)');
  });

  it('exits 1 when one issue list fails, after handling the other release', () => {
    const r = run({ FAIL_LIST: 'v2.1.901' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('list outage');
    expect(r.stdout).toContain('CREATE v2.1.902');
    expect(r.stdout).toContain('1 created, 0 skipped, 1 failure(s)');
  });

  it('exits 1 when one issue creation fails, after handling the other release', () => {
    const r = run({ FAIL_CREATE: 'v2.1.901' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('create refused');
    expect(r.stdout).toContain('CREATE v2.1.902');
    expect(r.stdout).toContain('1 created, 0 skipped, 1 failure(s)');
  });
});
