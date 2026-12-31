/**
 * Tests for taking the retired RTK hook out of the `hooks` of a settings file.
 *
 * Pure module: no file system, no mocks.
 */

import { describe, expect, it } from 'bun:test';
import { stripRtkInterceptHooks } from '../../../src/core/hook-group-merge.js';

const TAIL = '.claude/hooks/scripts/rtk-intercept.sh';

const userGroup = (command: string, extra: Record<string, unknown> = {}) => ({
  matcher: 'Bash',
  hooks: [{ type: 'command', command }],
  ...extra,
});

describe('stripRtkInterceptHooks', () => {
  const description =
    'RTK auto-intercept — transparently rewrites CLI commands through RTK proxy when available (R013 advisory)';

  it('takes out only the plain call, and keeps the group with the hooks of the user', () => {
    const sibling = { type: 'command', command: 'bash ~/team/audit.sh --strict' };
    const group = {
      ...userGroup(`bash ${TAIL}`, { description, timeout: 7 }),
      hooks: [{ type: 'command', command: `bash ${TAIL}` }, sibling],
    };
    const existing = { PreToolUse: [group], unknown: 'unchanged' };
    const snapshot = structuredClone(existing);

    const stripped = stripRtkInterceptHooks(existing, []);

    expect(stripped).toEqual({
      PreToolUse: [{ ...group, hooks: [sibling] }],
      unknown: 'unchanged',
    });
    expect(stripRtkInterceptHooks(stripped, [])).toBe(stripped);
    expect(existing).toEqual(snapshot);
  });

  it.each([
    ['a pipeline', `bash ${TAIL} | tee log`],
    ['arguments', `bash ${TAIL} --user`],
    ['a longer name', `bash ${TAIL}.backup`],
    ['another project', `bash /opt/project/${TAIL}`],
    ['another interpreter', `sh ${TAIL}`],
    ['another script', 'bash .claude/hooks/scripts/rtk-custom.sh'],
  ])('keeps %s, also under the old description', (_name, command) => {
    const existing = { PreToolUse: [userGroup(command, { description })] };
    expect(stripRtkInterceptHooks(existing, [])).toBe(existing);
  });

  it('keeps unknown shapes and hooks of other types', () => {
    const sibling = { type: 'prompt', command: `bash ${TAIL}`, prompt: 'user prompt' };
    const groups = [null, 'unknown', { matcher: 'Bash', hooks: 'unknown' }, { hooks: [] }];
    const existing = {
      PreToolUse: [...groups, { matcher: 'Bash', hooks: [null, 5, sibling] }],
      OtherEvent: { malformed: 'kept' },
    };
    expect(stripRtkInterceptHooks(existing, [])).toBe(existing);
    for (const unusable of [undefined, null, 'unknown', 5, []]) {
      expect(stripRtkInterceptHooks(unusable, [])).toBe(unusable);
    }
  });
});

describe('stripRtkInterceptHooks quote pairing (#1949)', () => {
  const tail = '.claude/hooks/scripts/rtk-intercept.sh';
  const strip = (command: string) =>
    stripRtkInterceptHooks({ PreToolUse: [userGroup(command)] }, ['/opt/project']) as {
      PreToolUse: unknown[];
    };

  // Positive fixtures: unquoted and correctly paired quotes are the script's wiring
  it.each([
    `bash ${tail}`,
    `bash "${tail}"`,
    `bash "./${tail}"`,
    `bash "\${CLAUDE_PROJECT_DIR:-.}/${tail}"`,
    `bash "$CLAUDE_PROJECT_DIR"/${tail}`,
    `bash "/opt/project/${tail}"`,
    `bash "/opt/project"/${tail}`,
  ])('removes %s', (command) => {
    expect(strip(command).PreToolUse).toBeUndefined();
  });

  // Negative fixtures: an unpaired quote is a broken user command and stays
  it.each([
    `bash "${tail}`,
    `bash ${tail}"`,
    `bash "$CLAUDE_PROJECT_DIR/${tail}`,
    `bash $CLAUDE_PROJECT_DIR"/${tail}`,
    `bash "/opt/project"/${tail}"`,
  ])('keeps %s', (command) => {
    expect(strip(command).PreToolUse).toEqual([userGroup(command)]);
  });
});
