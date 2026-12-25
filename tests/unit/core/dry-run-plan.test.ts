/**
 * `omcustom update --dry-run` and the real run share one plan: for any project state, the paths and
 * the failures that the dry run names are those of the real run, and the dry run changes nothing.
 * Here every state on its own; `--backup`, random states and single findings have files beside this.
 */

import { describe, expect, it } from 'bun:test';
import { asRoot, compare, NAMES, named, TEST_MS, unnamed } from '../../helpers/dry-run-plan.js';
import { useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

describe.skipIf(asRoot)('the dry run and the real run name the same', () => {
  it.each(NAMES)(
    'one change: %s',
    async (name) => {
      const runs = await compare([name], name.startsWith('closed') ? { force: true } : {});
      expect(named(runs.preview)).toEqual(named(runs.real));
      expect(unnamed(runs)).toEqual([]);
    },
    TEST_MS
  );
});
