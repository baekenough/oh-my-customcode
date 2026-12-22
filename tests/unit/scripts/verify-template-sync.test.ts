/**
 * Tests for the entry-doc copy check in .github/scripts/verify-template-sync.sh.
 *
 * templates/CLAUDE.md must stay byte-identical to the root CLAUDE.md. The script runs in
 * release.yml and in the ci.yml "Template Sync" job; the repository-tree assertion below also
 * catches a stale copy in a local test run.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'verify-template-sync.sh');
const FIX_COMMAND = 'cp CLAUDE.md templates/CLAUDE.md';
const ENTRY_DOC = '# Entry doc\n';

interface RunResult {
  status: number | null;
  output: string;
}

let fixture: string;

function put(path: string, content: string): void {
  const target = join(fixture, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

function runScript(): RunResult {
  const r = spawnSync('bash', [SCRIPT], { cwd: fixture, encoding: 'utf8', timeout: 20000 });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

/** Smallest tree the script accepts: it needs one agent, one guide, and a manifest. */
beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'verify-template-sync-'));
  for (const prefix of ['', 'templates/']) {
    mkdirSync(join(fixture, `${prefix}.claude/skills`), { recursive: true });
    put(`${prefix}.claude/agents/a.md`, 'agent\n');
    put(`${prefix}guides/topic/README.md`, 'guide\n');
  }
  put('templates/manifest.json', '{"components":[{"name":"guides","files":1}]}\n');
  put('CLAUDE.md', ENTRY_DOC);
  put('templates/CLAUDE.md', ENTRY_DOC);
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

describe('verify-template-sync.sh entry doc copy', () => {
  it('passes when templates/CLAUDE.md is byte-identical', () => {
    const r = runScript();
    expect(r.status, r.output).toBe(0);
  });

  it('fails on a stale copy, names both files and the fix, and the fix clears it', () => {
    // One byte short: only the trailing newline differs.
    put('templates/CLAUDE.md', ENTRY_DOC.trimEnd());

    const stale = runScript();
    expect(stale.status, stale.output).toBe(1);
    expect(stale.output).toContain('templates/CLAUDE.md differs from CLAUDE.md');
    expect(stale.output).toContain(FIX_COMMAND);

    copyFileSync(join(fixture, 'CLAUDE.md'), join(fixture, 'templates', 'CLAUDE.md'));
    const fixed = runScript();
    expect(fixed.status, fixed.output).toBe(0);
  });

  it('fails when the copy is missing', () => {
    rmSync(join(fixture, 'templates', 'CLAUDE.md'));

    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('templates/CLAUDE.md differs from CLAUDE.md');
    expect(r.output).toContain(FIX_COMMAND);
  });
});

describe('repository entry doc copy', () => {
  it('keeps templates/CLAUDE.md byte-identical to CLAUDE.md', () => {
    const source = readFileSync(join(REPO_ROOT, 'CLAUDE.md'));
    const copy = readFileSync(join(REPO_ROOT, 'templates', 'CLAUDE.md'));
    expect(
      copy.equals(source),
      `templates/CLAUDE.md differs from CLAUDE.md. Run: ${FIX_COMMAND}`
    ).toBe(true);
  });
});
