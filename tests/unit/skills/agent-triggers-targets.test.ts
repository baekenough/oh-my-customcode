/**
 * Every entry of agent-triggers.yaml must select something that exists: an agent,
 * a local skill, a guides directory, or a listed external plugin skill (whose
 * installation is not checked here). An entry without a target (the retired
 * `planner` orchestrator) can still be picked by intent detection.
 */
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';

interface Trigger {
  keywords?: { korean?: string[]; english?: string[] };
  routing_rule?: string;
}

const REPO = join(import.meta.dir, '..', '..', '..');
const ROOTS = [REPO, join(REPO, 'templates')];

/** Skills provided by an external plugin, referenced as `plugin:skill`. */
const EXTERNAL_SKILLS = new Set(['superpowers:test-driven-development']);

/** Entries the orchestrator handles itself: they name no agent, skill or guide. */
const ORCHESTRATOR_HANDLED = new Set([
  'research-workflow',
  'code-generation-workflow',
  'skill-best-practices',
]);

function loadEntries(root: string): Record<string, Trigger> {
  const file = join(root, '.claude/skills/intent-detection/patterns/agent-triggers.yaml');
  return parse(readFileSync(file, 'utf8')).agents;
}

function hasTarget(root: string, name: string, entry: Trigger): boolean {
  const skill = (id: string) => existsSync(join(root, '.claude/skills', id, 'SKILL.md'));
  const invoked = entry.routing_rule?.match(/(?:Invoke|MUST use) ([\w:-]+) skill/)?.[1];
  if (invoked) return EXTERNAL_SKILLS.has(invoked) || skill(invoked);
  const guides = entry.routing_rule?.match(/^Reference (?:appropriate )?(guides\/\S*)/)?.[1];
  if (guides) {
    const dir = join(root, guides);
    return existsSync(dir) && statSync(dir).isDirectory();
  }
  return (
    ORCHESTRATOR_HANDLED.has(name) ||
    existsSync(join(root, '.claude/agents', `${name}.md`)) ||
    skill(name) ||
    skill(`${name}-routing`)
  );
}

describe('agent-triggers.yaml targets', () => {
  test('reports an entry that has no agent, skill or guide', () => {
    expect(hasTarget(REPO, 'planner', {})).toBe(false);
    expect(hasTarget(REPO, 'skill-gone', { routing_rule: 'Invoke gone-away skill' })).toBe(false);
    expect(hasTarget(REPO, 'skill-gone', { routing_rule: 'Invoke invalid:gone skill' })).toBe(
      false
    );
    expect(
      hasTarget(REPO, 'guide-gone', {
        routing_rule: 'Reference guides/claude-code/gone/ directory',
      })
    ).toBe(false);
  });

  for (const root of ROOTS) {
    const label = root === REPO ? 'source' : 'templates';

    test(`every ${label} entry has a target`, () => {
      const entries = Object.entries(loadEntries(root));
      expect(entries.length).toBeGreaterThan(40);
      const missing = entries.filter(([name, entry]) => !hasTarget(root, name, entry));
      expect(missing.map(([name]) => name)).toEqual([]);
    });
  }
});
