/**
 * What the manager agents and three rules tell an agent to do (#2148, review findings B-12, B-14 to
 * B-17, and the fork measurement). A subagent cannot start another agent, so its own text must not
 * tell it to, and a check must not lead to a write.
 *
 * The `.claude/` tree is read; verify-template-sync.sh compares the copies in `templates/`. Only the
 * check of the context packs reads `templates/`, because git ignores `.claude/contexts/`.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const CLAUDE = resolve(import.meta.dir, '../../../.claude');
const read = (file: string): string => readFileSync(join(CLAUDE, file), 'utf8');

/** The text below a heading, up to the next heading of the same or a higher level. */
function section(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`no heading "${heading}"`);
  const level = heading.indexOf(' ');
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#+ /.test(l) && l.indexOf(' ') <= level);
  return rest.slice(0, end === -1 ? undefined : end).join('\n');
}

/** Whole lines that Claude Code hides: comments that open in the first column. */
const visible = (text: string): string => text.replace(/^<!--[\s\S]*?-->[^\n]*\n?/gm, '');

describe('agents', () => {
  test('mgr-sauron does the checks itself and edits only when allowed (B-15)', () => {
    const text = read('agents/mgr-sauron.md');
    expect(text).not.toMatch(/Execute mgr-[\w-]+:\w+/);
    expect(text).toContain('cannot start another agent (R010)');
    expect(text).toContain('Never report such a check as passed');
    expect(text).toMatch(/Fix simple issues .* only when the delegation allows edits/);
  });

  test('mgr-creator and mgr-updater ask for the audit instead of running it (B-15)', () => {
    for (const agent of ['mgr-creator', 'mgr-updater']) {
      expect(read(`agents/${agent}.md`)).toMatch(
        /cannot start other agents: where (the|a) skill says to run `mgr-supplier:audit`, ask the orchestrator/
      );
    }
  });

  test('mgr-updater: a check writes nothing, and the workflow is for external sources (B-17)', () => {
    const flow = section(read('agents/mgr-updater.md'), '## Workflow');
    const gate = flow.indexOf('Only for updates from external sources');
    expect(gate).toBeGreaterThanOrEqual(0);
    expect(gate).toBeLessThan(flow.indexOf('1. Scan'));
    expect(flow).toMatch(
      /With `--check`.* steps 1-2, report and stop: fetch, install and write nothing/
    );
    for (const step of flow.match(/^[12]\. .*$/gm) ?? []) {
      expect(step).not.toMatch(/fetch|update|apply|write/i);
    }
  });

  test('mgr-updater changes only the counts of the root CLAUDE.md (B-16)', () => {
    expect(read('agents/mgr-updater.md')).toContain(
      'In the root `CLAUDE.md`, change only the counts; report any other text change for arch-documenter'
    );
  });

  test('tool-optimizer hands the changes over (B-14)', () => {
    const modes = section(read('agents/tool-optimizer.md'), '## Modes');
    expect(modes).not.toMatch(/apply changes/i);
    expect(modes).toContain('return the change list to the orchestrator');
  });

  test('wiki-curator reseeds only when every changed source was handled (B-12)', () => {
    const text = read('agents/wiki-curator.md');
    const rule = section(text, '### Manifest Reseed');
    expect(rule).toContain('only when every source that the comparison printed was handled');
    expect(rule).toMatch(
      /If one was not handled, or if the comparison failed, report the list and leave/
    );
    expect(rule).toContain('never newly made hashes');
    expect(rule).toContain('a single page, a category, an ingest and a lint fix alike');
    const batch = section(text, '### Batch Update (Category)');
    expect(batch).toContain('only as described in "Manifest Reseed"');
    expect(batch).not.toContain('Reseed `wiki/.source-hashes.json` as the last write');
  });
});

describe('rules', () => {
  test('R010: reference corrections belong to mgr-creator (B-16)', () => {
    const text = read('rules/MUST-orchestrator-coordination.md');
    const excluded = section(text, '### Protected Paths (mgr-creator Required)')
      .split('\n')
      .filter((l) => l.startsWith('- '));
    expect(excluded.filter((l) => /mgr-supplier|fix-refs/.test(l))).toEqual([]);
    expect(text).toContain('`mgr-creator` edits the agent files (`fix-refs` skill)');
  });

  test('R006: no fork for skills that route or delegate', () => {
    const forks = section(read('rules/MUST-agent-design.md'), '### Context Fork Criteria');
    expect(visible(forks)).toContain('No `context: fork` for skills that route or delegate');
    expect(visible(forks)).not.toContain('orchestration skills only');
    const [useFork, noFork] = (forks.match(/^\| (?!Use)(.*) \|$/m)?.[1] ?? '').split(' | ');
    expect(useFork).not.toMatch(/rout|coordinat|orchestrat|decomposition/i);
    expect(noFork).toMatch(/^Routing skills, skills that delegate/);
  });

  // Official docs of 2026-12-31: hooks "Exit code output", sub-agents "Supported frontmatter fields".
  test('R006 agrees with the Claude Code docs on blocking hooks and on isolation', () => {
    const text = read('rules/MUST-agent-design.md');
    expect(text).toMatch(/^\| `exit 1` .* \| Does NOT block: .* use `exit 2` \| All \|$/m);
    expect(text).toContain('"permissionDecision": "defer"');
    expect(text).not.toContain('{"decision": "defer"}');
    expect(text).not.toMatch(/isolation: .*sandbox/);
    const agents = readdirSync(join(CLAUDE, 'agents')).filter((name) => name.endsWith('.md'));
    const values = agents.flatMap((name) => read(`agents/${name}`).match(/^isolation: .*$/m) ?? []);
    expect(values.filter((value) => value !== 'isolation: worktree')).toEqual([]);
  });

  test('R007: only a skill that was called is named', () => {
    const text = visible(read('rules/MUST-agent-identification.md'));
    expect(text).toContain('Name only a skill really called, not one that fits.');
    expect(text).toContain('{skill-name} (if called)');
    expect(text).not.toContain('Routing active');
  });

  test('R022 points to the snapshot step, and no rule or context pack makes new hashes', () => {
    const wiki = read('rules/SHOULD-wiki-sync.md');
    expect(visible(wiki)).toMatch(/`wiki` 스킬 전체 갱신 Step 6.*Step 2.*스냅샷을 기록합니다/);
    expect(read('skills/wiki/SKILL.md')).toMatch(/^\*\*Step 6 — Reseed the manifest/m);
    const templates = resolve(CLAUDE, '../templates/.claude');
    const files = ['rules', 'contexts'].flatMap((dir) =>
      readdirSync(join(templates, dir)).map((name) => join(templates, dir, name))
    );
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/source-hash\.sh generate wiki\//);
    }
  });

  test('R008: every skill header example also gives the form of a called routing skill (RB-18)', () => {
    const examples = read('rules/MUST-tool-identification.md')
      .split('\n')
      .filter((l) => l.includes('claude → {skill-name}'));
    expect(examples.length).toBeGreaterThanOrEqual(3);
    expect(examples.filter((l) => !l.includes('claude ({routing-skill})'))).toEqual([]);
  });
});
