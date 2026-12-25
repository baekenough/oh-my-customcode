/**
 * `update --backup --dry-run` and the real run name the same, for every state on its own: see
 * dry-run-plan.test.ts.
 */

import { describe, expect, it } from 'bun:test';
import { asRoot, compare, NAMES, named, TEST_MS, unnamed } from '../../helpers/dry-run-plan.js';
import { useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

describe.skipIf(asRoot)('the dry run and the real run with --backup name the same', () => {
  it.each(NAMES)(
    'one change: %s',
    async (name) => {
      const runs = await compare([name], { backup: true });
      expect(named(runs.preview)).toEqual(named(runs.real));
      expect(unnamed(runs)).toEqual([]);
    },
    TEST_MS
  );
});
