/**
 * `update --dry-run` and the real run name the same, for random states with several changes: see
 * dry-run-plan.test.ts.
 */

import { describe, expect, it } from 'bun:test';
import type { UpdateOptions } from '../../../src/core/updater.js';
import {
  asRoot,
  type Change,
  compare,
  NAMES,
  named,
  OPTIONS,
  REPAIRS,
  TEST_MS,
  unnamed,
} from '../../helpers/dry-run-plan.js';
import { useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

/** A small generator with a seed, so that a failure can be run again. */
function randomNumbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

describe.skipIf(asRoot)('the dry run and the real run name the same', () => {
  const SEEDS = Array.from({ length: 60 }, (_, i) => i + 1);
  /** The project state and the options that belong to a seed. */
  function stateOf(seed: number): { changes: Change[]; options: Partial<UpdateOptions> } {
    const random = randomNumbers(seed);
    const isRepair = random() < 0.4;
    const share = 0.1 + random() * 0.4;
    const changes = (isRepair ? REPAIRS : NAMES).filter((name) => {
      // These two stop nearly everything where a component has to be written, so they are rare
      const rare = !isRepair && ['read-only config', 'closed project'].includes(name);
      return random() < (rare ? 0.05 : share);
    });
    const options = isRepair && random() < 0.5 ? { backup: true } : undefined;
    return { changes, options: options ?? OPTIONS[Math.floor(random() * OPTIONS.length)] ?? {} };
  }

  it('the seeds hold the states in which the runs once differed', () => {
    const states = SEEDS.map(stateOf);
    const has = (options: Partial<UpdateOptions>, ...names: Change[]): boolean =>
      states.some(
        (state) =>
          names.every((name) => state.changes.includes(name)) &&
          Object.keys(options).every((key) => key in state.options)
      );
    expect(has({}, 'missing rules index', 'closed rules folder')).toBe(true);
    expect(has({}, 'unreadable deprecated file')).toBe(true);
    expect(has({ backup: true }, 'unreadable deprecated file')).toBe(true);
    expect(has({ backup: true }, 'no hooks registered', 'closed project')).toBe(true);
    expect(has({}, 'hard link to a private script outside')).toBe(true);
    expect(has({}, 'local settings linked inside', 'no hooks registered')).toBe(true);
    expect(has({}, 'backups un-ignored in .gitignore', 'deprecated files')).toBe(true);
    expect(has({}, 'backups un-ignored in info/exclude', 'deprecated files')).toBe(true);
  });

  it.each(SEEDS)(
    'a random state, seed %i',
    async (seed) => {
      const { changes, options } = stateOf(seed);

      const runs = await compare(changes, options);

      const state = { changes, options };
      expect({ ...state, ...named(runs.preview) }).toEqual({ ...state, ...named(runs.real) });
      expect({ ...state, unnamed: unnamed(runs) }).toEqual({ ...state, unnamed: [] });
    },
    TEST_MS
  );
});
