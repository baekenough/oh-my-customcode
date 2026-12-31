import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

/**
 * Runs the Python unit tests of the backfill script that ships with the
 * omcustom-release-notes skill, so that `bun test` (pre-commit and CI) covers it.
 */
const REPO_ROOT = resolve(import.meta.dir, '../../..');

describe('omcustom-release-notes backfill_changelog.py', () => {
  test('python unit tests pass', () => {
    // Fail, never skip: without python3 the shipped script would go untested.
    const python = Bun.which('python3');
    expect(python, 'python3 is required for this test and was not found on PATH').not.toBeNull();

    const result = Bun.spawnSync(
      [python as string, 'tests/unit/skills/test_backfill_changelog.py'],
      {
        cwd: REPO_ROOT,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      }
    );
    const output = result.stderr.toString();

    expect(result.exitCode, output).toBe(0);
    expect(output).toMatch(/Ran [1-9]\d* tests/);
  });
});
