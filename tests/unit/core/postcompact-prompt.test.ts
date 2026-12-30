/**
 * Hooks taken out in v2.0.51 because nobody received what they said: a prompt hook does not run on
 * PostCompact, and stderr of a hook that exits 0 is shown nowhere (measured: Claude Code 2.1.358).
 * A registration that names a script which is gone is an error at every event, so all four copies
 * and both script folders are checked together.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..');
const FILES = [
  '.claude/hooks/hooks.json',
  '.claude/settings.json',
  'templates/.claude/hooks/hooks.json',
  'templates/.claude/settings.json',
];

const EVENTS = [
  'PostCompact',
  'Notification',
  'TeammateIdle',
  'TaskCreated',
  'TaskCompleted',
  'CwdChanged',
  'FileChanged',
];
const SCRIPTS = [
  'scripts/skill-extractor-analyzer.sh',
  'scripts/feedback-collector.sh',
  'scripts/model-escalation-advisor.sh',
  'scripts/stall-detection-advisor.sh',
  'scripts/auto-continue-guard.sh',
  'scripts/auto-dev-token-tracker.sh',
  'scripts/auto-dev-token-summary.sh',
  'scripts/stale-todo-scanner.sh',
  'scripts/adaptive-harness-scan.sh',
  'scripts/cwd-change-detector.sh',
  'scripts/file-change-validator.sh',
  'scripts/stop-console-audit.sh',
  'skill-count-reminder.sh',
];
/** Text of the inline hooks that went; the last one stands for the six Edit hooks. */
const INLINE = ['[Spawn]', '[SubagentStart]', 'Non-interactive mode', 'PR created', 'prettier'];

describe.each(FILES)('retired hooks in %s', (file) => {
  const text = readFileSync(join(ROOT, file), 'utf-8');
  const { hooks } = JSON.parse(text) as { hooks: Record<string, unknown> };

  it('registers nothing on an event without a listener', () => {
    expect(Object.keys(hooks).filter((event) => EVENTS.includes(event))).toEqual([]);
  });

  it('names no script and holds no text that is gone', () => {
    expect([...SCRIPTS, ...INLINE].filter((part) => text.includes(part))).toEqual([]);
  });

  it('checks an edited file with one hook', () => {
    expect(text.split('/.claude/hooks/scripts/post-edit-checks.sh')).toHaveLength(2);
  });
});

it('the script files are gone from both folders', () => {
  const left = ['.claude', 'templates/.claude'].flatMap((tree) =>
    SCRIPTS.map((script) => join(tree, 'hooks', script)).filter((path) =>
      existsSync(join(ROOT, path))
    )
  );
  expect(left).toEqual([]);
});
