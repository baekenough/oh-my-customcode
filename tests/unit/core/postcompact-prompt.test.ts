/**
 * PostCompact prompt hygiene (#2036 / #2048).
 * The prompt string cannot run helpers and $PPID is not expanded there, so the
 * /tmp/.claude-* autonomous/task-state lines were removed. All four copies must match.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..');
const FILES = [
  '.claude/hooks/hooks.json',
  '.claude/settings.json',
  'templates/.claude/hooks/hooks.json',
  'templates/.claude/settings.json',
];

// Measured from HEAD 89d2a37a; must stay unchanged so mergeHookBlocks replaces consumer groups.
const DESCRIPTION =
  'Reinforce enforced rules after context compaction — prevents rule amnesia (v2.1.76+)';

interface Group {
  description?: string;
  hooks: Array<{ type: string; prompt?: string }>;
}

function postCompact(file: string): Group {
  const json = JSON.parse(readFileSync(join(ROOT, file), 'utf-8'));
  const groups = json.hooks.PostCompact as Group[];
  expect(groups).toHaveLength(1);
  return groups[0] as Group;
}

describe('PostCompact prompt', () => {
  const prompts = FILES.map((f) => postCompact(f).hooks[0]?.prompt ?? '');

  it('is identical in all four copies', () => {
    for (const p of prompts) {
      expect(p.length).toBeGreaterThan(0);
      expect(p).toBe(prompts[0] as string);
    }
  });

  it('carries no /tmp/.claude- state references or autonomous git permission', () => {
    for (const p of prompts) {
      expect(p).not.toContain('/tmp/.claude-');
      expect(p).not.toContain('may run directly');
      expect(p).not.toContain('simple git');
    }
  });

  it('keeps the group description unchanged', () => {
    for (const f of FILES) {
      expect(postCompact(f).description).toBe(DESCRIPTION);
    }
  });
});
