#!/usr/bin/env bun
/**
 * Documentation Validator Script
 * - Uses Claude API to validate that documentation matches implementation
 * - Checks agent/skill/rule counts, CLI commands, and feature descriptions
 */

import Anthropic from '@anthropic-ai/sdk';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

export interface ImplementationStats {
  agent_count: number;
  agent_names: string[];
  skill_count: number;
  skill_names: string[];
  rule_count: number;
  rule_must_count: number;
  rule_should_count: number;
  rule_may_count: number;
  guide_count: number;
  hook_count: number;
  context_count: number;
}

export interface ValidationResult {
  missingFromReadme: { agents: string[]; skills: string[] };
  extraInReadme: { agents: string[]; skills: string[] };
  countMismatches: { field: string; readme: number; actual: number }[];
}

export interface SlashCommandValidation {
  valid: string[];    // Commands that have a matching SKILL.md
  phantom: string[]; // Commands listed in README but missing SKILL.md
}

/** Count-bearing fields checked across secondary doc files (README_ko, templates/*). */
export type DocCountField = 'agents' | 'skills' | 'rules' | 'guides';

/** A count mismatch discovered in a secondary doc file (not the primary README.md). */
export interface DocCountMismatch {
  file: string;
  field: DocCountField;
  documented: number;
  actual: number;
}

/**
 * Regex patterns tried in priority order per field. The first pattern that matches
 * the file content wins (mirrors the single-match style of `programmaticValidation`
 * for the primary README.md). A field with no matching pattern is skipped entirely —
 * this avoids false positives on files that never mention that count.
 *
 * Patterns cover both English and Korean phrasing observed across README_ko.md,
 * templates/CLAUDE.md.en, templates/CLAUDE.md.ko, and templates/README.md:
 *   - Headings:        "### Agents (49)", "## 에이전트 (49개)"
 *   - Table totals:     "| **Total** | **49** |", "| **총계** | **49** |"
 *   - Tree comments:    "agents/  # Subagent definitions (49 files)",
 *                       "agents/  # 서브에이전트 정의 (49 파일)",
 *                       "skills/  # Skills (118 directories)"
 *   - Inline prose:     "49개 에이전트", "57개 레퍼런스 문서", "23 governance rules"
 */
const DOC_COUNT_PATTERNS: Record<DocCountField, RegExp[]> = {
  agents: [
    /#{1,3}\s*Agents?\s*\((\d+)\)/i,
    /#{1,3}\s*에이전트\s*\((\d+)\s*개?\)/,
    /\*\*(?:Total|총계)\*\*\s*\|\s*\*\*(\d+)\*\*/i,
    /agents\/[^\n]*?(\d+)\s*(?:files?|파일|개)\)/i,
    /(\d+)\s*개\s*에이전트/,
    /(\d+)\s*agents?\b/i,
  ],
  skills: [
    /#{1,3}\s*Skills?\s*\((\d+)\)/i,
    /#{1,3}\s*스킬\s*\((\d+)\s*개?\)/,
    /skills\/[^\n]*?(\d+)\s*(?:directories|파일|디렉토리|개)\)/i,
    /(\d+)\s*개\s*스킬/,
    /(\d+)\s*skills?\b/i,
  ],
  rules: [
    /#{1,3}\s*Rules?\s*\((\d+)\)/i,
    /#{1,3}\s*규칙\s*\((\d+)\s*개?\)/,
    /(\d+)\s*개\s*(?:거버넌스\s*)?규칙/,
    /(\d+)\s*governance rules/i,
    /(\d+)\s*rules?\b/i,
  ],
  guides: [
    /#{1,3}\s*Guides?\s*\((\d+)\)/i,
    /#{1,3}\s*가이드\s*\((\d+)\s*개?\)/,
    /guides\/[^\n]*?(\d+)\s*(?:topics|토픽|개)\)/i,
    /(\d+)\s*개\s*레퍼런스\s*문서/,
    /(\d+)\s*reference documents/i,
    /(\d+)\s*개\s*가이드/,
    /(\d+)\s*guides?\b/i,
  ],
};

const DOC_COUNT_FIELD_TO_STATS_KEY: Record<DocCountField, keyof ImplementationStats> = {
  agents: 'agent_count',
  skills: 'skill_count',
  rules: 'rule_count',
  guides: 'guide_count',
};

/**
 * Checks a single doc file's content for stale agents/skills/rules/guides counts
 * against the actual implementation stats. Returns one mismatch entry per field
 * where a count is documented AND differs from the actual count. Fields whose
 * count is not mentioned in the file (no pattern match) are silently skipped —
 * this is intentional to avoid false positives (see DOC_COUNT_PATTERNS doc comment).
 */
export function validateDocFileCounts(
  file: string,
  content: string,
  stats: ImplementationStats,
): DocCountMismatch[] {
  const mismatches: DocCountMismatch[] = [];

  if (!content) {
    return mismatches;
  }

  for (const field of Object.keys(DOC_COUNT_PATTERNS) as DocCountField[]) {
    const patterns = DOC_COUNT_PATTERNS[field];
    let documented: number | undefined;

    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match?.[1] !== undefined) {
        documented = parseInt(match[1], 10);
        break;
      }
    }

    if (documented === undefined) {
      continue;
    }

    const actual = stats[DOC_COUNT_FIELD_TO_STATS_KEY[field]] as number;
    if (documented !== actual) {
      mismatches.push({ file, field, documented, actual });
    }
  }

  return mismatches;
}

/** Documents whose counts are found with DOC_COUNT_PATTERNS, besides README.md. */
export const ADDITIONAL_DOC_FILES: readonly string[] = [
  'README_ko.md',
  'templates/CLAUDE.md.en',
  'templates/CLAUDE.md.ko',
  'templates/README.md',
];

/** Documents that a check of this script reads but that do not exist: their check did not run. */
export function findMissingDocuments(baseDir: string = '.'): string[] {
  const files = new Set([
    ...ADDITIONAL_DOC_FILES,
    ...COMMAND_TABLE_FILES,
    ...INVENTORY_CLAIMS.map(({ file }) => file),
  ]);
  return [...files].filter((file) => !fs.existsSync(path.join(baseDir, file))).sort();
}

/**
 * Reads and validates the secondary doc files that `programmaticValidation` does
 * NOT cover (it only checks the primary README.md). Extends coverage to
 * README_ko.md, the templates/ mirrors and the documents of INVENTORY_CLAIMS, closing the
 * CI blind spot where a count regression in these files could pass validation silently.
 * Missing files are skipped here; findMissingDocuments reports them.
 */
export async function validateAdditionalDocFiles(
  stats: ImplementationStats,
): Promise<DocCountMismatch[]> {
  const mismatches: DocCountMismatch[] = [];
  for (const file of ADDITIONAL_DOC_FILES.filter((name) => fs.existsSync(name))) {
    mismatches.push(...validateDocFileCounts(file, fs.readFileSync(file, 'utf8'), stats));
  }
  for (const claims of INVENTORY_CLAIMS.filter(({ file }) => fs.existsSync(file))) {
    const content = fs.readFileSync(claims.file, 'utf8');
    mismatches.push(...validateInventoryClaims(claims, content, stats));
  }

  return mismatches;
}

/** Inventory sentences of one document. A named group (agents, skills, …) captures the count. */
export interface InventoryClaims {
  file: string;
  patterns: RegExp[];
}

/**
 * Documents that state the inventory and that no other check reads (#2148). DOC_COUNT_PATTERNS does
 * not fit them: these texts also contain other numbers, such as "2 agents" in an example, so each
 * inventory sentence is listed on its own. A sentence that is absent is skipped here; the test
 * "every inventory sentence is found" fails when one was reworded, so that no check gets lost.
 */
export const INVENTORY_CLAIMS: readonly InventoryClaims[] = [
  {
    file: 'ARCHITECTURE.md',
    patterns: [
      /(?<agents>\d+) pre-built subagents, (?<skills>\d+) skills, (?<rules>\d+) governing rules/,
      /ships (?<guides>\d+) guide documents/,
      /^#+ .*Agent Taxonomy \((?<agents>\d+) agents\)/m,
      /^#+ .*Skill Catalog \((?<skills>\d+) skills\)/m,
      /^#+ .*Guide Library \((?<guides>\d+) topics\)/m,
    ],
  },
  {
    file: 'ARCHITECTURE_ko.md',
    patterns: [
      /(?<agents>\d+)개의 사전 구축된 서브에이전트, (?<skills>\d+)개의 스킬, (?<rules>\d+)개의 거버넌스 규칙/,
      /(?<guides>\d+)개의 가이드 문서/,
      /^#+ .*에이전트 분류 \((?<agents>\d+)개\)/m,
      /^#+ .*스킬 카탈로그 \((?<skills>\d+)개\)/m,
      /^#+ .*가이드 라이브러리 \((?<guides>\d+)개 토픽\)/m,
    ],
  },
  {
    file: 'docs/index.md',
    patterns: [
      /title: (?<agents>\d+) Pre-built Agents/,
      /title: (?<skills>\d+) Skills/,
      /title: (?<rules>\d+) Rules/,
    ],
  },
  { file: 'docs/reference/agents.md', patterns: [/includes (?<agents>\d+) pre-built agents/] },
  { file: 'docs/reference/rules.md', patterns: [/includes (?<rules>\d+) pre-built rules/] },
  { file: 'docs/reference/skills.md', patterns: [/includes (?<skills>\d+) pre-built skills/] },
  {
    file: '.claude/skills/hada-scout/SKILL.md',
    patterns: [/with (?<agents>\d+) agents, (?<skills>\d+) skills/],
  },
  {
    file: 'guides/agent-eval/README.md',
    patterns: [/(?<agents>\d+)개 전문 에이전트와 (?<skills>\d+)개 스킬/],
  },
  {
    file: 'wiki/Home.md',
    patterns: [/(?<agents>\d+) agents, (?<skills>\d+) skills, (?<guides>\d+) guides/],
  },
  { file: 'wiki/Skills.md', patterns: [/includes \*\*(?<skills>\d+) skills\*\*/] },
  {
    file: 'wiki/architecture/overview.md',
    patterns: [
      /\*\*(?<agents>\d+) agents\*\*, \*\*(?<skills>\d+) skills\*\*, \*\*(?<rules>\d+) rules\*\*, and \*\*(?<guides>\d+) guides\*\*/,
      /\| (?<rules>\d+) files, IDs through/,
      /\| (?<skills>\d+) skill definitions/,
      /\| (?<agents>\d+) specialist definitions/,
      /# (?<agents>\d+) agent definitions/,
      /# (?<skills>\d+) skill directories/,
    ],
  },
  {
    file: 'wiki/architecture/skill-taxonomy.md',
    patterns: [/^(?<skills>\d+) skills are the "source code"/m],
  },
  { file: 'wiki/index.yaml', patterns: [/"(?<skills>\d+) skills are the source code/] },
  { file: 'wiki/rules/r006.md', patterns: [/All (?<agents>\d+) agents, (?<skills>\d+) skill/] },
];

/** Compares the inventory sentences of one document with the actual counts. */
export function validateInventoryClaims(
  { file, patterns }: InventoryClaims,
  content: string,
  stats: ImplementationStats,
): DocCountMismatch[] {
  const mismatches: DocCountMismatch[] = [];
  for (const pattern of patterns) {
    const groups = content.match(pattern)?.groups ?? {};
    for (const field of Object.keys(DOC_COUNT_FIELD_TO_STATS_KEY) as DocCountField[]) {
      if (groups[field] === undefined) {
        continue;
      }
      const documented = Number.parseInt(groups[field], 10);
      const actual = stats[DOC_COUNT_FIELD_TO_STATS_KEY[field]] as number;
      if (documented !== actual) {
        mismatches.push({ file, field, documented, actual });
      }
    }
  }
  return mismatches;
}

// Remove the notices in the first release after v2.0.52 that is at least 14 days
// after its publication. Confirm this provisional date when v2.0.52 ships.
const EARLIEST_NOTICE_REMOVAL = '2027-01-21';

export const MOVED_SKILLS: ReadonlyArray<{
  folder: string;
  command: string;
  successorFolder: string;
  earliestRemoval: string;
}> = [
  {
    folder: 'sec-agentshield-wrapper',
    command: '/adversarial-review --pre',
    successorFolder: 'adversarial-review',
    earliestRemoval: EARLIEST_NOTICE_REMOVAL,
  },
  {
    folder: 'harness-eval',
    command: '/omcustom:agent-eval-framework benchmark',
    successorFolder: 'agent-eval-framework',
    earliestRemoval: EARLIEST_NOTICE_REMOVAL,
  },
  {
    folder: 'instinct-extractor',
    command: '/skill-extractor --days 14',
    successorFolder: 'skill-extractor',
    earliestRemoval: EARLIEST_NOTICE_REMOVAL,
  },
  {
    folder: 'help',
    command: '/omcustom:lists --help',
    successorFolder: 'lists',
    earliestRemoval: EARLIEST_NOTICE_REMOVAL,
  },
  {
    folder: 'optimize-report',
    command: '/optimize-analyze --report',
    successorFolder: 'optimize-analyze',
    earliestRemoval: EARLIEST_NOTICE_REMOVAL,
  },
];

export function warnMovedSkills(now: Date, entries = MOVED_SKILLS): void {
  const today = now.toISOString().slice(0, 10);
  const due = entries.filter((entry) => today > entry.earliestRemoval).map((entry) => entry.folder);
  if (due.length > 0) {
    console.log(`⚠️ Remove the notices and their MOVED_SKILLS entries: ${due.join(', ')}`);
  }
}

/** A command table row whose command a user cannot call. */
export interface StaleCommand {
  file: string;
  line: number;
  command: string;
}

/** Documents with a table of slash commands: `| \`/name\` | … |` (#2148). */
export const COMMAND_TABLE_FILES: readonly string[] = [
  'README.md',
  'README_ko.md',
  'templates/CLAUDE.md.en',
  'templates/CLAUDE.md.ko',
];

/**
 * Stale rows that are known and have a planned fix (#2148). They do not fail the run. The package
 * that removes the row also removes its entry: the test "the known stale commands still exist"
 * fails while an entry has no matching row.
 */
export const KNOWN_STALE_COMMANDS: ReadonlyArray<
  Omit<StaleCommand, 'line'> & { defect: string; fixedBy: string }
> = [];

/**
 * The commands that users can call: the folder and the frontmatter `name` of every skill, without
 * the skills that set `user-invocable: false`.
 */
export function listUserCommands(skillsDir: string): Set<string> {
  const commands = new Set<string>();
  if (!fs.existsSync(skillsDir)) {
    return commands;
  }
  for (const folder of fs.readdirSync(skillsDir)) {
    const file = path.join(skillsDir, folder, 'SKILL.md');
    if (!fs.existsSync(file)) {
      continue;
    }
    const { yaml } = splitFrontmatter(fs.readFileSync(file, 'utf8'));
    const meta = (parseYaml(yaml) ?? {}) as Record<string, unknown>;
    if (String(meta['user-invocable']) === 'false') {
      continue;
    }
    commands.add(folder);
    if (typeof meta.name === 'string') {
      commands.add(meta.name);
    }
  }
  return commands;
}

/**
 * Finds command table rows that name none of `commands`. Unlike extractSlashCommandsFromReadme it
 * also reads indented rows, rows with a prefix (`/omcustom:web`) and rows with arguments
 * (`/pipeline resume [name]`).
 */
export function findStaleCommands(
  file: string,
  content: string,
  commands: ReadonlySet<string>,
): StaleCommand[] {
  const stale: StaleCommand[] = [];
  content.split('\n').forEach((text, index) => {
    const command = text.match(/^\s*\|\s*`\/([a-z][a-z0-9:-]*)[`\s]/)?.[1];
    if (command !== undefined && !commands.has(command)) {
      stale.push({ file, line: index + 1, command });
    }
  });
  return stale;
}

/** Runs findStaleCommands on every existing document of COMMAND_TABLE_FILES. */
export function validateCommandTables(baseDir: string = '.'): StaleCommand[] {
  const skillsDir = path.join(baseDir, 'templates', '.claude', 'skills');
  const commands = listUserCommands(skillsDir);
  return COMMAND_TABLE_FILES.flatMap((file) => {
    const target = path.join(baseDir, file);
    return fs.existsSync(target)
      ? findStaleCommands(file, fs.readFileSync(target, 'utf8'), commands)
      : [];
  });
}

/** True when the row is listed in KNOWN_STALE_COMMANDS. */
export function isKnownStaleCommand(hit: StaleCommand, knownCommands = KNOWN_STALE_COMMANDS): boolean {
  return knownCommands.some((k) => k.file === hit.file && k.command === hit.command);
}

/**
 * Prints the command table result and the documents that are missing. Returns false when a document
 * is missing or a stale row is not a known one.
 */
export function printStaleCommands(
  staleCommands: StaleCommand[],
  missingDocuments: string[],
  knownCommands = KNOWN_STALE_COMMANDS,
): boolean {
  for (const file of missingDocuments) {
    console.log(`❌ ${file}: document is missing, so its counts and commands were not checked`);
  }
  const unlisted = staleCommands.filter((hit) => !isKnownStaleCommand(hit, knownCommands));
  for (const hit of staleCommands) {
    const known = isKnownStaleCommand(hit, knownCommands);
    const note = known ? ' (known, see KNOWN_STALE_COMMANDS)' : '';
    console.log(`${known ? '⚠️' : '❌'} ${hit.file}:${hit.line}: /${hit.command} is no command of a skill that users can call${note}`);
  }
  if (unlisted.length === 0) {
    console.log(`✅ Command tables: no new stale command in ${COMMAND_TABLE_FILES.length} documents`);
  }
  return unlisted.length === 0 && missingDocuments.length === 0;
}

/** A hook-script count claim found on one line of a README (#1903 B). */
export interface HookCountClaim {
  file: string;
  /** 1-based line number of the claim. */
  line: number;
  documented: number;
}

/** A hook-script count claim that differs from the actual hook-script count. */
export interface HookCountMismatch extends HookCountClaim {
  actual: number;
}

/** README files that state how many hook scripts the project ships. */
export const HOOK_COUNT_DOC_FILES: string[] = [
  'README.md',
  'README_ko.md',
  path.join('templates', 'README.md'),
];

/**
 * Hook-script count claim shapes observed in the READMEs (all must keep matching, see
 * the non-vacuity test): "ships 42 lifecycle hook scripts", "# 42 lifecycle hook scripts",
 * "42개의 라이프사이클 훅 스크립트", "42개 라이프사이클 훅 스크립트", "### Hooks (42)",
 * "훅 셸 스크립트 (42개)". The lookbehind rejects version-like and thousands-separated
 * prefixes ("v2 hook scripts", "1,042 hook scripts").
 * Unlike DOC_COUNT_PATTERNS (first match wins) every claim on every line is checked,
 * because each README states the count in more than one place.
 *
 * Known boundaries (measured, not fixed): a claim written without a space after a comma
 * ("a,42 hook scripts") is skipped, because the lookbehind treats that comma as a thousands
 * separator; a space or apostrophe thousands separator ("1 042 hook scripts", "1'042 hook
 * scripts", "1’042 hook scripts") is not rejected and reads as 42; and the default (LLM)
 * mode of main() cannot be tested without an API key, so CI covers only the
 * --programmatic-only wiring.
 */
const HOOK_COUNT_CLAIM_PATTERNS: RegExp[] = [
  /(?<![\w.,])(\d+)\s+(?:lifecycle\s+)?hook\s+scripts?\b/gi,
  /(?<![\w.,])(\d+)\s*개(?:의)?\s*(?:라이프사이클\s*)?훅\s*스크립트/g,
  /#{1,3}\s*Hooks?\s*\((\d+)\)/gi,
  /훅\s*(?:셸\s*)?스크립트\s*\((\d+)\s*개?\)/g,
];

/**
 * Counts the hook scripts a directory ships: regular files whose name ends in `.sh`
 * directly inside `dir` (no recursion). A missing directory counts as 0.
 * Symbolic links are not counted, even when they point at a `.sh` file (`Dirent.isFile()`
 * is false for a symlink), and neither is a directory whose name ends in `.sh`.
 */
export function countHookScripts(dir: string): number {
  if (!fs.existsSync(dir)) {
    return 0;
  }
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.sh')).length;
}

/**
 * Extracts every hook-script count claim from a doc, ordered by line number.
 * A doc without any claim yields an empty array (callers skip it, as with DOC_COUNT_PATTERNS).
 */
export function extractHookCountClaims(file: string, content: string): HookCountClaim[] {
  const claims: HookCountClaim[] = [];
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    for (const pattern of HOOK_COUNT_CLAIM_PATTERNS) {
      for (const match of lines[i].matchAll(pattern)) {
        claims.push({ file, line: i + 1, documented: parseInt(match[1], 10) });
      }
    }
  }

  return claims;
}

/** Returns the claims in `content` whose count differs from `actual`. */
export function validateHookCountClaims(
  file: string,
  content: string,
  actual: number,
): HookCountMismatch[] {
  return extractHookCountClaims(file, content)
    .filter((claim) => claim.documented !== actual)
    .map((claim) => ({ ...claim, actual }));
}

/**
 * Checks the hook-script count claims in README.md, README_ko.md and templates/README.md
 * (resolved against `baseDir`) against `actual`. Missing files are skipped, like
 * `validateAdditionalDocFiles`.
 */
export async function validateHookCountDocs(
  actual: number,
  baseDir: string = '.',
): Promise<HookCountMismatch[]> {
  const mismatches: HookCountMismatch[] = [];
  for (const file of HOOK_COUNT_DOC_FILES) {
    // A missing file reads as '' (extractReadmeClaims catches the error) -> no claims -> skipped.
    const content = await extractReadmeClaims(path.join(baseDir, file));
    mismatches.push(...validateHookCountClaims(file, content, actual));
  }
  return mismatches;
}

/** Which part of an SVG a count claim was read from (#2072). */
export type SvgClaimSource = 'text' | 'title' | 'aria-label';

export type SvgCountField =
  | 'agents'
  | 'skills'
  | 'rules'
  | 'rules-must'
  | 'rules-should'
  | 'rules-may'
  | 'guides'
  | 'hooks';

/** One readable string of an SVG, with tags stripped and XML entities decoded. */
export interface SvgText {
  source: SvgClaimSource;
  /** 1-based line number of the element or attribute start. */
  line: number;
  text: string;
}

export interface SvgCountClaim {
  file: string;
  line: number;
  source: SvgClaimSource;
  field: SvgCountField;
  found: number;
}

export interface SvgCountMismatch extends SvgCountClaim {
  actual: number;
}

/** Directory (relative to the repository root) whose top-level SVG files are checked. */
export const SVG_DIAGRAM_DIR = path.join('assets', 'diagrams');

const SVG_FIELD_TO_STATS_KEY = {
  agents: 'agent_count',
  skills: 'skill_count',
  rules: 'rule_count',
  'rules-must': 'rule_must_count',
  'rules-should': 'rule_should_count',
  'rules-may': 'rule_may_count',
  guides: 'guide_count',
  hooks: 'hook_count',
} as const satisfies Record<SvgCountField, keyof ImplementationStats>;

/**
 * What joins the two numbers of a range: "3-7", "3 – 7", "3~7", "3 to 7", "3—7". The em dash
 * counts only unspaced, because a spaced one is ordinary punctuation ("v2 — 46 hooks").
 */
const SVG_RANGE_JOIN = String.raw`(?:\s*[-–~]\s*|—|\s+[Tt][Oo]\s+)`;

/**
 * The one number boundary of every SVG pattern. A count is a digit run that does not continue
 * a word, a version ("v2", "2.0.39"), an issue number ("#2072"), a thousands group ("1,042")
 * or either end of a range (SVG_RANGE_JOIN). Any "N to M" is read as a range, so neither
 * number of "add 2 to 6 agents" is checked.
 */
const SVG_COUNT = String.raw`(?<![\w.,#\-–~])(?<!\d${SVG_RANGE_JOIN})(\d+)(?!\d|[.,]\d|${SVG_RANGE_JOIN}\d)`;

/** Builds a pattern whose `#` is replaced by the shared count boundary. */
function countPattern(source: string, flags: string = 'gi'): RegExp {
  return new RegExp(source.replace('#', () => SVG_COUNT), flags);
}

// The contexts count, the wiki page count and PNG diagrams are deliberately not checked
// (#2072): the first two have no agreed counting convention, and PNG text is not readable.
//
// The noun must follow the number directly, so subset wording with a qualifier in between
// ("4 routing skills", "3 hard-block hooks", "Routing skills (4)") is not a total.
// Known boundary: an unqualified subset ("up to 4 agents", "2 hooks per event") is read as a
// total and flagged.
//
// "Hooks" means hook scripts, as in "46 hook scripts" of diagram 01 and "### Hooks (46)" of
// templates/README.md; no document states a hooks.json matcher count. Deliberately not checked
// because the meaning is ambiguous: the singular "hook" without "script" ("8 hook events",
// "1 hook per event") and "N hooks.json". The README patterns (HOOK_COUNT_CLAIM_PATTERNS)
// are separate and unchanged.
const SVG_COUNT_PATTERNS: Record<SvgCountField, RegExp[]> = {
  agents: [
    countPattern(String.raw`#\s*(?:sub)?agents?\b`),
    countPattern(String.raw`(?<![\w-])(?:sub)?agents?\s*\(\s*#\s*definitions?\s*\)`),
  ],
  skills: [countPattern(String.raw`#\s*skills?\b`)],
  rules: [countPattern(String.raw`#\s*(?:governance\s+)?rules?\b`)],
  'rules-must': [countPattern(String.raw`(?<![\w-])MUST\s*:?\s*#`, 'g')],
  'rules-should': [countPattern(String.raw`(?<![\w-])SHOULD\s*:?\s*#`, 'g')],
  'rules-may': [countPattern(String.raw`(?<![\w-])MAY\s*:?\s*#`, 'g')],
  guides: [countPattern(String.raw`#\s*guides?\b`)],
  hooks: [
    countPattern(String.raw`#\s*(?:lifecycle\s+)?hook\s+scripts?\b`),
    countPattern(String.raw`#\s*hooks\b(?!\.json)`),
    // "Hooks (N)" only where it starts a label; "Stop hooks (3)" is a subset.
    countPattern(String.raw`(?<=^|^Focus\s+|[·|,:;—]\s*)Hooks?\s*\(\s*#\s*\)`),
    countPattern(String.raw`#\s*개(?:의)?\s*(?:라이프사이클\s*)?훅\s*스크립트`),
    countPattern(String.raw`훅\s*(?:셸\s*)?스크립트\s*\(\s*#\s*개?\s*\)`),
  ],
};

const XML_NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

/** The inverse of {@link decodeXmlEntities} for literal text. */
function escapeXmlText(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

/** Decodes the five XML named entities and numeric references; others are left as written. */
function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (entity, body: string) => {
    if (!body.startsWith('#')) {
      return XML_NAMED_ENTITIES[body.toLowerCase()] ?? entity;
    }
    const hex = body[1] === 'x' || body[1] === 'X';
    const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
  });
}

function lineNumberAt(content: string, index: number): number {
  return content.slice(0, index).split('\n').length;
}

/**
 * Returns every `<text>` and `<title>` element content and every `aria-label` value of an
 * SVG. Inner tags such as `<tspan>` are removed before whitespace is collapsed, so a number
 * and its noun split across tspans are still read together.
 */
export function extractSvgTexts(svg: string): SvgText[] {
  // One pass, so whichever of CDATA, comment, style or script starts first wins. CDATA is
  // literal text: it is re-written with entities so that the tag stripping and decoding below
  // yield it unchanged. The other blocks are blanked, keeping newlines for line numbers.
  const source = svg.replace(
    /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<(style|script)\b[\s\S]*?<\/\2\s*>/g,
    (block, cdata: string | undefined) =>
      cdata === undefined ? block.replace(/[^\n]/g, '') : escapeXmlText(cdata)
  );
  const normalize = (raw: string): string => decodeXmlEntities(raw).replace(/\s+/g, ' ').trim();
  const texts: SvgText[] = [];

  for (const match of source.matchAll(/<(text|title)\b[^>]*?(?<!\/)>([\s\S]*?)<\/\1\s*>/g)) {
    texts.push({
      source: match[1] === 'title' ? 'title' : 'text',
      line: lineNumberAt(source, match.index),
      text: normalize(match[2].replace(/<[^>]*>/g, '')),
    });
  }
  for (const match of source.matchAll(/(?<![\w:-])aria-label\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    texts.push({
      source: 'aria-label',
      line: lineNumberAt(source, match.index),
      text: normalize(match[1] ?? match[2] ?? ''),
    });
  }

  return texts;
}

/** Every count claim in an SVG (all matches, not the first), ordered by line number. */
export function extractSvgCountClaims(file: string, svg: string): SvgCountClaim[] {
  const claims: SvgCountClaim[] = [];

  for (const { source, line, text } of extractSvgTexts(svg)) {
    for (const field of Object.keys(SVG_COUNT_PATTERNS) as SvgCountField[]) {
      for (const pattern of SVG_COUNT_PATTERNS[field]) {
        for (const match of text.matchAll(pattern)) {
          claims.push({ file, line, source, field, found: parseInt(match[1], 10) });
        }
      }
    }
  }

  return claims.sort((a, b) => a.line - b.line);
}

/** Returns the claims in an SVG whose count differs from the implementation stats. */
export function validateSvgCountClaims(
  file: string,
  svg: string,
  stats: ImplementationStats
): SvgCountMismatch[] {
  return extractSvgCountClaims(file, svg)
    .map((claim) => ({ ...claim, actual: stats[SVG_FIELD_TO_STATS_KEY[claim.field]] }))
    .filter((claim) => claim.found !== claim.actual);
}

/**
 * Checks the count claims of every `assets/diagrams/*.svg` under `baseDir` (not recursive).
 * A missing directory yields no mismatch.
 */
export async function validateSvgDiagrams(
  stats: ImplementationStats,
  baseDir: string = '.'
): Promise<SvgCountMismatch[]> {
  const dir = path.join(baseDir, SVG_DIAGRAM_DIR);
  if (!fs.existsSync(dir)) {
    return [];
  }
  const names = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isFile() && d.name.endsWith('.svg'))
    .map((d) => d.name)
    .sort();

  const mismatches: SvgCountMismatch[] = [];
  for (const name of names) {
    const content = await Bun.file(path.join(dir, name)).text();
    mismatches.push(...validateSvgCountClaims(path.join(SVG_DIAGRAM_DIR, name), content, stats));
  }
  return mismatches;
}

/** A developer-specific home path or Claude Code project slug in a deployed file (#2085). */
export interface DeveloperPathHit {
  file: string;
  /** 1-based line number. */
  line: number;
  match: string;
}

/** Trees that are deployed (templates/) or are the source mirrored into them (.claude/). */
export const DEPLOYED_TREES: readonly string[] = ['.claude', 'templates'];

/** Generic names used in examples and container or CI images; they identify no developer. */
const PLACEHOLDER_HOME_NAMES: ReadonlySet<string> = new Set([
  'you',
  'user',
  'username',
  'name',
  'me',
  'yourname',
  'youruser',
  'example',
  'shared',
  'runner',
  'node',
  'app',
  'appuser',
  'linuxbrew',
]);

/**
 * Exact (file, name) pairs that are kept on purpose. The entries below are the sample error
 * output of an upstream (superpowers) skill document.
 */
export const DEVELOPER_PATH_ALLOWLIST: ReadonlyArray<{ file: string; name: string }> = [
  { file: '.claude/skills/systematic-debugging/root-cause-tracing.md', name: 'jesse' },
  { file: 'templates/.claude/skills/systematic-debugging/root-cause-tracing.md', name: 'jesse' },
];

/**
 * A project slug ("-Users-<name>-", "-home-<name>-") as Claude Code writes it under
 * ~/.claude/projects, or an absolute "/Users/<name>" or "/home/<name>" path. The lookbehinds
 * skip words that merely contain "-home-" ("fake-home-dir-x") and URL or relative paths
 * ("example.com/home/x", "./home/x").
 */
const DEVELOPER_PATH_PATTERNS: RegExp[] = [
  /(?<![A-Za-z0-9])-(?:Users|home)-([A-Za-z0-9_.]+)-/g,
  /(?<![A-Za-z0-9_.~}-])\/(?:Users|home)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)/g,
];

/** Every developer-specific path in one file; `file` is repo-relative with forward slashes. */
export function findDeveloperPaths(file: string, content: string): DeveloperPathHit[] {
  const hits: DeveloperPathHit[] = [];
  const lines = content.split('\n');

  for (let i = 0; i < lines.length; i++) {
    for (const pattern of DEVELOPER_PATH_PATTERNS) {
      for (const match of lines[i].matchAll(pattern)) {
        const name = match[1].replace(/\.+$/, '');
        const allowed =
          PLACEHOLDER_HOME_NAMES.has(name.toLowerCase()) ||
          DEVELOPER_PATH_ALLOWLIST.some((a) => a.file === file && a.name === name);
        if (!allowed) {
          hits.push({ file, line: i + 1, match: match[0] });
        }
      }
    }
  }

  return hits;
}

/**
 * Files git would carry into a commit under the deployed trees: tracked plus untracked and
 * not ignored, so local-only state (settings.local.json, session outputs) is not scanned.
 * Throws when git fails, so the check cannot pass without having looked.
 */
export function listDeployedFiles(baseDir: string = '.'): string[] {
  // A parent git context (a hook) exports repo-location variables that override `-C`.
  const env = { ...process.env };
  for (const key of [
    'GIT_DIR',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
  ]) {
    delete env[key];
  }
  const listing = execFileSync(
    'git',
    ['-C', baseDir, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--'].concat(
      DEPLOYED_TREES
    ),
    { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 }
  );
  return [...new Set(listing.split('\0').filter((entry) => entry.length > 0))].sort();
}

/**
 * Content git would store for a path: the link target of a symbolic link, the text of a
 * regular file, or null for a binary file, a directory and a path deleted from the tree.
 */
function readDeployedContent(filePath: string): string | null {
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (stat?.isSymbolicLink()) {
    return fs.readlinkSync(filePath);
  }
  if (!stat?.isFile()) {
    return null;
  }
  const content = fs.readFileSync(filePath, 'utf8');
  return content.includes('\0') ? null : content;
}

/** Scans the deployed trees of the git repository at `baseDir` for developer-specific paths. */
export function validateDeployedDeveloperPaths(baseDir: string = '.'): DeveloperPathHit[] {
  return listDeployedFiles(baseDir).flatMap((file) => {
    const content = readDeployedContent(path.join(baseDir, file));
    return content === null ? [] : findDeveloperPaths(file, content);
  });
}

function formatSvgMismatch(m: SvgCountMismatch): string {
  return `❌ ${m.file}:${m.line} (${m.source}): ${m.field} count=${m.found}, actual=${m.actual}`;
}

function formatDeveloperPathHit(hit: DeveloperPathHit): string {
  return `❌ ${hit.file}:${hit.line}: developer-specific path "${hit.match}" in a deployed tree`;
}

/**
 * Instruction budget thresholds, in delivered characters: the text Claude Code puts into the
 * context after dropping the frontmatter and the hidden comments (see `deliveredText`). A raw
 * file length overstates that text, and a length without any comment understates it (#2078).
 *
 * Two tiers (v2.0.26): the always-loaded tier is CLAUDE.md plus every rule file WITHOUT a
 * `paths:` frontmatter key (injected at session start); the total tier is CLAUDE.md plus every
 * rule file (including `paths:`-conditional ones, which load lazily when a matching file is
 * accessed). Limits are exclusive: a value exactly at a limit produces neither a warning nor
 * an error.
 */
export const INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT = 40_000;
export const INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT = 38_000;
export const INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT = 140_000;
export const INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT = 120_000;

/** The CLAUDE.md files an install picks from; each is capped alone and not added to a tier. */
export const CLAUDE_MD_TEMPLATES = [
  'templates/CLAUDE.md',
  'templates/CLAUDE.md.en',
  'templates/CLAUDE.md.ko',
] as const;
export const CLAUDE_MD_TEMPLATE_LENGTH_LIMIT = 4_500;

/** A single instruction file (CLAUDE.md or a .claude/rules/*.md file) fed to the budget check. */
export interface InstructionFileInput {
  file: string;
  content: string;
}

export interface InstructionFileMeasurement {
  file: string;
  rawLength: number;
  /** Length of the trimmed delivered text (`deliveredText`). */
  visibleLength: number;
  /**
   * True when the file is injected at session start. False only for a rule file
   * whose leading YAML frontmatter has a `paths:` key (lazy-loaded on a matching
   * file access). A `globs:`-only frontmatter is NOT a condition for Claude Code,
   * so such a file stays always-loaded.
   */
  alwaysLoaded: boolean;
  /** True when the delivered text still contains a `-->` or `<!--` marker. */
  hasStrayCommentMarker: boolean;
}

export interface InstructionBudgetResult {
  files: InstructionFileMeasurement[];
  totalRawLength: number;
  totalVisibleLength: number;
  /** Visible size of the always-loaded tier (files with `alwaysLoaded === true`). */
  alwaysVisibleLength: number;
  /** Top 3 files by visible size, descending. */
  topFiles: InstructionFileMeasurement[];
  errors: string[];
  warnings: string[];
}

/** Removes every complete HTML comment (non-greedy, dotall), wherever it stands. */
export function stripHtmlComments(content: string): string {
  return content.replace(/<!--[\s\S]*?-->/g, '');
}

/**
 * Splits off the leading YAML frontmatter: the first line is exactly `---` and the header ends
 * at the next line that is exactly `---` (an empty header ends at the second line). How Claude
 * Code treats any other shape was not measured, so such a file has no frontmatter here: all of
 * it is counted and it stays always-loaded. The one definition for `deliveredText` and
 * `hasPathsFrontmatter`.
 */
function splitFrontmatter(content: string): { yaml: string; header: string; body: string } {
  const match = /^---\r?\n((?:[\s\S]*?\r?\n)??)---(?:\r?\n|$)/.exec(content);
  const header = match?.[0] ?? '';
  return { yaml: match?.[1] ?? '', header, body: content.slice(header.length) };
}

/** A piece of delivered text and the source line (1-based) it ends on. */
interface DeliveredPart {
  text: string;
  line: number;
  /** True for text that follows a closing `-->` on the same line. */
  afterComment: boolean;
}

interface DeliveredScan {
  parts: DeliveredPart[];
  /** Source lines (1-based) of hidden comments that start after 1-3 spaces. */
  indentedCommentLines: number[];
  /** Source lines (1-based) where a complete second comment follows `-->`. */
  secondCommentLines: number[];
}

/** The marker of the code fence that `line` opens, or null. */
function openingFence(line: string): string | null {
  return /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1] ?? null;
}

function closesFence(line: string, fence: string): boolean {
  const marker = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1];
  return marker !== undefined && marker[0] === fence[0] && marker.length >= fence.length;
}

/**
 * Index of the line that holds the first `-->` of the comment opening on `lines[start]`, or -1
 * when that line does not open a hidden comment (`<!-->`, `<!--->` and unclosed ones included).
 */
function hiddenBlockEnd(lines: string[], start: number): number {
  const opener = /^ {0,3}<!--(?!-?>)/.exec(lines[start])?.[0];
  if (opener === undefined) {
    return -1;
  }
  if (lines[start].includes('-->', opener.length)) {
    return start;
  }
  return lines.findIndex((line, index) => index > start && line.includes('-->'));
}

function scanDeliveredText(content: string): DeliveredScan {
  const scan: DeliveredScan = { parts: [], indentedCommentLines: [], secondCommentLines: [] };
  const { header, body } = splitFrontmatter(content);
  // Claude Code drops the blank lines after a frontmatter as well.
  const text = header === '' ? body : body.replace(/^(?:[ \t]*\r?\n)+/, '');
  const firstLine = content.slice(0, content.length - text.length).split('\n').length;
  const lines = text.split(/(?<=\n)/);

  let fence: string | null = null;
  let index = 0;
  while (index < lines.length) {
    const current = lines[index];
    const line = firstLine + index;
    const blockEnd = fence === null ? hiddenBlockEnd(lines, index) : -1;
    if (blockEnd === -1) {
      if (fence === null) {
        fence = openingFence(current);
      } else if (closesFence(current, fence)) {
        fence = null;
      }
      scan.parts.push({ text: current, line, afterComment: false });
      index += 1;
      continue;
    }

    if (current.startsWith(' ')) {
      scan.indentedCommentLines.push(line);
    }
    // The hidden block takes the blank lines after it along.
    let next = blockEnd + 1;
    while (next < lines.length && /^\r?\n$/.test(lines[next])) {
      next += 1;
    }
    const rest = stripHtmlComments(lines.slice(index, next).join(''));
    if (rest.trim() !== '') {
      scan.parts.push({ text: rest, line: firstLine + blockEnd, afterComment: true });
    } else if (/-->\s*\S/.test(lines[blockEnd])) {
      scan.secondCommentLines.push(firstLine + blockEnd);
    }
    index = next;
  }

  return scan;
}

/**
 * The text of an instruction file as Claude Code delivers it to the model (#2078). Measured
 * against the `content`/`rawContent` pairs Claude Code 2.1.332-2.1.355 stored in transcripts:
 * - the leading frontmatter and the whitespace after it are dropped;
 * - outside a code fence, a line that starts with `<!--` opens a hidden block, which runs to
 *   the end of the line holding the first `-->` plus the blank lines after it. Complete
 *   comments in the block are dropped, any other text of its last line is delivered;
 * - every other comment is delivered: after text, in a table row, in a fence, or opened behind
 *   the `-->` of another comment.
 */
export function deliveredText(content: string): string {
  return scanDeliveredText(content)
    .parts.map((part) => part.text)
    .join('');
}

function formatLines(lines: number[]): string {
  const shown = lines.slice(0, 5).join(', ');
  const more = lines.length > 5 ? ` and ${lines.length - 5} more` : '';
  return `line${lines.length === 1 ? '' : 's'} ${shown}${more}`;
}

/**
 * Errors for comments that are not hidden, or whose hiding was not measured. The rule for
 * authors: `<!--` starts its line and nothing follows `-->` on its line, a complete comment
 * included.
 */
function findCommentErrors(file: string, content: string): string[] {
  const { parts, indentedCommentLines, secondCommentLines } = scanDeliveredText(content);
  const errors: string[] = [];

  const hasMarker = (part: DeliveredPart): boolean => /<!--|-->/.test(part.text);
  const marked = parts.filter(hasMarker);
  if (marked.length > 0) {
    const delivered = deliveredText(content);
    const commentLength = delivered.length - stripHtmlComments(delivered).length;
    errors.push(
      `${file}: stray HTML comment marker (--> or <!--) reaches the model at ${formatLines(marked.map((part) => part.line))} (${commentLength} chars of comments delivered) — put each comment on its own lines, and check for an orphan, nested or unclosed <!-- --> comment`,
    );
  }

  const trailing = parts.filter((part) => part.afterComment && !hasMarker(part));
  if (trailing.length > 0) {
    errors.push(
      `${file}: text after --> at ${formatLines(trailing.map((part) => part.line))} — end the line at the comment and move the text to its own line`,
    );
  }
  if (secondCommentLines.length > 0) {
    errors.push(
      `${file}: second comment after --> at ${formatLines(secondCommentLines)} — put each comment on its own lines`,
    );
  }
  if (indentedCommentLines.length > 0) {
    errors.push(
      `${file}: indented HTML comment at ${formatLines(indentedCommentLines)} — start <!-- at the first column`,
    );
  }

  return errors;
}

/**
 * Comment and size errors for the CLAUDE.md templates. Only one of them ends up in an install,
 * so each is held against its own cap. A file without content is an error, so that a renamed
 * template cannot drop out of the check.
 */
export function checkClaudeMdTemplates(
  files: InstructionFileInput[],
  limit: number = CLAUDE_MD_TEMPLATE_LENGTH_LIMIT,
): string[] {
  return files.flatMap(({ file, content }) => {
    const length = deliveredText(content).trim().length;
    const errors = findCommentErrors(file, content);
    if (length === 0) {
      errors.push(`${file}: missing or empty CLAUDE.md template`);
    } else if (length > limit) {
      errors.push(`${file}: ${length} delivered chars > ${limit} cap`);
    }
    return errors;
  });
}

/**
 * True when the file's leading YAML frontmatter (`splitFrontmatter`) declares a
 * `paths:` key — Claude Code then lazy-loads the file instead of injecting it at
 * session start. Only the `paths:` key counts (probe, CC 2.1.325): a `globs:` key
 * is ignored, and a `paths:` string in the body is not frontmatter.
 * Two conditions must both hold: a line starts with `paths:` followed by a blank or
 * the line end, and the YAML parser finds a top-level `paths` with a non-empty string
 * or a non-empty list of such strings. Everything else (another spelling of the key,
 * an empty value, a header that does not parse) keeps the file in the always-loaded
 * count, which errs on the safe side.
 */
export function hasPathsFrontmatter(content: string): boolean {
  const { yaml } = splitFrontmatter(content);
  return /^paths:(?=[ \t]|\r?$)/m.test(yaml) && hasPathsValue(yaml);
}

/** True when `yaml` is a mapping whose own `paths` holds at least one glob and only globs. */
function hasPathsValue(yaml: string): boolean {
  let data: unknown;
  try {
    data = parseYaml(yaml);
  } catch {
    return false; // An unreadable header is counted as always-loaded.
  }
  if (typeof data !== 'object' || data === null || !Object.hasOwn(data, 'paths')) {
    return false;
  }
  const { paths } = data as { paths: unknown };
  const globs: unknown[] = Array.isArray(paths) ? paths : [paths];
  return globs.length > 0 && globs.every((glob) => typeof glob === 'string' && glob.trim() !== '');
}

/**
 * Pure measuring logic for the instruction-file context budget (#1717). Takes
 * file contents directly (no filesystem access) so it is unit-testable in
 * isolation. Computes the delivered ("visible") size of each file, reports
 * comments that are not hidden from the model, and checks two tiers against the error/warning thresholds: the always-loaded tier
 * (CLAUDE.md + rules without `paths:` frontmatter) and the total tier (all files).
 */
export function measureInstructionBudget(
  files: InstructionFileInput[],
  options: {
    errorLimit?: number;
    warnLimit?: number;
    alwaysErrorLimit?: number;
    alwaysWarnLimit?: number;
  } = {},
): InstructionBudgetResult {
  const errorLimit = options.errorLimit ?? INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT;
  const warnLimit = options.warnLimit ?? INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT;
  const alwaysErrorLimit =
    options.alwaysErrorLimit ?? INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT;
  const alwaysWarnLimit = options.alwaysWarnLimit ?? INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT;

  const measurements: InstructionFileMeasurement[] = files.map(({ file, content }) => {
    const visible = deliveredText(content);
    return {
      file,
      rawLength: content.length,
      visibleLength: visible.trim().length,
      // CLAUDE.md is always injected; only rule files can be path-conditional.
      alwaysLoaded: path.basename(file) === 'CLAUDE.md' || !hasPathsFrontmatter(content),
      hasStrayCommentMarker: visible.includes('-->') || visible.includes('<!--'),
    };
  });

  const totalRawLength = measurements.reduce((sum, m) => sum + m.rawLength, 0);
  const totalVisibleLength = measurements.reduce((sum, m) => sum + m.visibleLength, 0);
  const alwaysVisibleLength = measurements
    .filter((m) => m.alwaysLoaded)
    .reduce((sum, m) => sum + m.visibleLength, 0);

  const topFiles = [...measurements]
    .sort((a, b) => b.visibleLength - a.visibleLength)
    .slice(0, 3);

  const errors = files.flatMap(({ file, content }) => findCommentErrors(file, content));
  const warnings: string[] = [];

  if (alwaysVisibleLength > alwaysErrorLimit) {
    errors.push(
      `Instruction budget exceeded (always-loaded tier: CLAUDE.md + rules without paths: frontmatter): ${alwaysVisibleLength} visible chars > ${alwaysErrorLimit} limit`,
    );
  } else if (alwaysVisibleLength > alwaysWarnLimit) {
    warnings.push(
      `Instruction budget warning (always-loaded tier: CLAUDE.md + rules without paths: frontmatter): ${alwaysVisibleLength} visible chars > ${alwaysWarnLimit} (error limit ${alwaysErrorLimit})`,
    );
  }

  if (totalVisibleLength > errorLimit) {
    errors.push(
      `Instruction budget exceeded (total tier: CLAUDE.md + all rules): ${totalVisibleLength} visible chars > ${errorLimit} limit`,
    );
  } else if (totalVisibleLength > warnLimit) {
    warnings.push(
      `Instruction budget warning (total tier: CLAUDE.md + all rules): ${totalVisibleLength} visible chars > ${warnLimit} (error limit ${errorLimit})`,
    );
  }

  return {
    files: measurements,
    totalRawLength,
    totalVisibleLength,
    alwaysVisibleLength,
    topFiles,
    errors,
    warnings,
  };
}

/** One-line summary of both budget tiers for the validate-docs console report. */
function formatInstructionBudgetSummary(result: InstructionBudgetResult): string {
  const alwaysCount = result.files.filter((f) => f.alwaysLoaded).length;
  return `📏 Instruction budget: always-loaded ${result.alwaysVisibleLength.toLocaleString()} visible chars across ${alwaysCount} files (error limit ${INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT.toLocaleString()}, warn limit ${INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT.toLocaleString()}) | total ${result.totalVisibleLength.toLocaleString()} visible chars across ${result.files.length} files (error limit ${INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT.toLocaleString()}, warn limit ${INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT.toLocaleString()})`;
}

/**
 * Reads the actual instruction files Claude Code auto-injects every session:
 * repo-root CLAUDE.md + every repo-root `.claude/rules/*.md` file. Distinct
 * from `collectImplementationStats`, which reads `templates/.claude/rules`
 * (the distributable template, not this repo's own live rules).
 */
async function collectInstructionFiles(): Promise<InstructionFileInput[]> {
  const files: InstructionFileInput[] = [];

  const claudeMdPath = 'CLAUDE.md';
  if (fs.existsSync(claudeMdPath)) {
    files.push({ file: claudeMdPath, content: await extractReadmeClaims(claudeMdPath) });
  }

  const rulesDir = path.join('.claude', 'rules');
  if (fs.existsSync(rulesDir)) {
    const ruleFiles = fs
      .readdirSync(rulesDir)
      .filter((f) => f.endsWith('.md'))
      .sort();
    for (const f of ruleFiles) {
      const filePath = path.join(rulesDir, f);
      files.push({ file: filePath, content: await extractReadmeClaims(filePath) });
    }
  }

  return files;
}

/** The budget of the live instruction files plus the checks on the CLAUDE.md templates. */
export async function measureRepositoryInstructions(): Promise<InstructionBudgetResult> {
  const budget = measureInstructionBudget(await collectInstructionFiles());
  const templates = await Promise.all(
    CLAUDE_MD_TEMPLATES.map(async (file) => ({ file, content: await extractReadmeClaims(file) })),
  );
  return { ...budget, errors: [...budget.errors, ...checkClaudeMdTemplates(templates)] };
}

/**
 * Description budget (#2078): Claude Code lists every agent and skill `description` in each
 * session's context, so each one is capped. A value exactly at the cap passes.
 */
export const DESCRIPTION_MAX_LENGTH = 150;

export type DescriptionKind = 'agent' | 'skill';

/** A single agent or skill file fed to the description check. */
export interface DescriptionFileInput {
  kind: DescriptionKind;
  file: string;
  content: string;
}

export interface DescriptionBudgetResult {
  /** Number of measured descriptions, and the sum of their lengths, per kind. */
  totals: Record<DescriptionKind, { count: number; length: number }>;
  errors: string[];
}

/**
 * Pure measuring logic for the description cap. Every input file yields either a measured
 * description or an error, so none can pass by being unmeasurable. The length is that of the
 * parsed YAML value (quoted, folded and block scalars count by their value, surrounding
 * whitespace excluded), in code points. A leading BOM and blanks after a `---` delimiter are
 * accepted and measured.
 */
export function measureDescriptionBudget(
  files: DescriptionFileInput[],
  limit: number = DESCRIPTION_MAX_LENGTH,
): DescriptionBudgetResult {
  const result: DescriptionBudgetResult = {
    totals: { agent: { count: 0, length: 0 }, skill: { count: 0, length: 0 } },
    errors: [],
  };

  for (const { kind, file, content } of files) {
    const read = readDescription(content);
    if ('problem' in read) {
      result.errors.push(`Description unreadable: ${file}: ${read.problem}`);
      continue;
    }
    const length = [...read.description].length;
    result.totals[kind].count += 1;
    result.totals[kind].length += length;
    if (length > limit) {
      result.errors.push(`Description too long: ${file}: ${length} chars > ${limit} cap`);
    }
  }

  return result;
}

/** The trimmed frontmatter `description` of one file, or why it cannot be measured. */
function readDescription(content: string): { description: string } | { problem: string } {
  const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(
    content,
  )?.[1];
  if (frontmatter === undefined) {
    return { problem: 'no frontmatter between `---` lines at the start of the file' };
  }

  let data: unknown;
  try {
    data = parseYaml(frontmatter);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error);
    return { problem: `invalid YAML frontmatter (${reason})` };
  }
  if (typeof data !== 'object' || data === null || !('description' in data)) {
    return { problem: 'no description in the frontmatter' };
  }

  const { description } = data;
  if (typeof description !== 'string') {
    return { problem: 'description is not a string' };
  }
  const trimmed = description.trim();
  return trimmed === '' ? { problem: 'description is empty' } : { description: trimmed };
}

/** Reads `.claude/agents/*.md` and `.claude/skills/<name>/SKILL.md` under `baseDir`. */
export function collectDescriptionFiles(baseDir: string = '.'): DescriptionFileInput[] {
  const list = (dir: string): string[] => {
    const full = path.join(baseDir, dir);
    return fs.existsSync(full) ? fs.readdirSync(full).sort() : [];
  };
  const agents = list(path.join('.claude', 'agents'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => ({ kind: 'agent' as const, file: path.join('.claude', 'agents', name) }));
  const skills = list(path.join('.claude', 'skills'))
    .map((name) => ({
      kind: 'skill' as const,
      file: path.join('.claude', 'skills', name, 'SKILL.md'),
    }))
    .filter(({ file }) => fs.existsSync(path.join(baseDir, file)));

  return [...agents, ...skills].map((entry) => ({
    ...entry,
    content: fs.readFileSync(path.join(baseDir, entry.file), 'utf-8'),
  }));
}

/** Prints the totals and every violation of the description cap. */
function printDescriptionBudget(result: DescriptionBudgetResult): void {
  const { agent, skill } = result.totals;
  console.log(
    `📏 Description budget: agents ${agent.length.toLocaleString()} chars across ${agent.count} files | skills ${skill.length.toLocaleString()} chars across ${skill.count} files (cap ${DESCRIPTION_MAX_LENGTH} chars each)`,
  );
  for (const error of result.errors) {
    console.log(`❌ ${error}`);
  }
  if (result.errors.length === 0) {
    console.log('✅ Description budget: within cap');
  }
}

export async function collectImplementationStats(): Promise<ImplementationStats> {
  const stats: ImplementationStats = {
    agent_count: 0,
    agent_names: [],
    skill_count: 0,
    skill_names: [],
    rule_count: 0,
    rule_must_count: 0,
    rule_should_count: 0,
    rule_may_count: 0,
    guide_count: 0,
    hook_count: 0,
    context_count: 0,
  };

  const templatesDir = 'templates';

  // Count agents
  const agentsDir = path.join(templatesDir, '.claude/agents');
  if (fs.existsSync(agentsDir)) {
    const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'));
    stats.agent_count = files.length;
    stats.agent_names = files.map((f) => f.replace('.md', ''));
  }

  // Count skills (directories with SKILL.md)
  const skillsDir = path.join(templatesDir, '.claude/skills');
  if (fs.existsSync(skillsDir)) {
    const dirs = fs
      .readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .filter((d) => fs.existsSync(path.join(skillsDir, d.name, 'SKILL.md')));
    stats.skill_count = dirs.length;
    stats.skill_names = dirs.map((d) => d.name);
  }

  // Count rules (total and per-priority breakdown by filename prefix)
  const rulesDir = path.join(templatesDir, '.claude/rules');
  if (fs.existsSync(rulesDir)) {
    const ruleFiles = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.md'));
    stats.rule_count = ruleFiles.length;
    stats.rule_must_count = ruleFiles.filter((f) => f.startsWith('MUST-')).length;
    stats.rule_should_count = ruleFiles.filter((f) => f.startsWith('SHOULD-')).length;
    stats.rule_may_count = ruleFiles.filter((f) => f.startsWith('MAY-')).length;
  }

  // Count guides (subdirectories)
  const guidesDir = path.join(templatesDir, 'guides');
  if (fs.existsSync(guidesDir)) {
    stats.guide_count = fs
      .readdirSync(guidesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory()).length;
  }

  // Count hook scripts (*.sh files in templates/.claude/hooks/scripts, #1903 B).
  // Previously this counted *.json files in templates/.claude/hooks (always 1: hooks.json),
  // which no README claim refers to; hook_count has no other consumer.
  stats.hook_count = countHookScripts(path.join(templatesDir, '.claude/hooks/scripts'));

  // Count contexts
  const contextsDir = path.join(templatesDir, '.claude/contexts');
  if (fs.existsSync(contextsDir)) {
    stats.context_count = fs.readdirSync(contextsDir).filter((f) => f.endsWith('.md')).length;
  }

  return stats;
}

async function extractReadmeClaims(path: string): Promise<string> {
  try {
    const file = Bun.file(path);
    return await file.text();
  } catch {
    return '';
  }
}

export function extractNamesFromReadme(readme: string): { agents: string[]; skills: string[] } {
  const agents: string[] = [];
  const skills: string[] = [];

  // Extract from "Canonical agent IDs" code block
  const agentMatch = readme.match(/Canonical agent IDs[^`]*```(?:text)?\n([\s\S]*?)```/);
  if (agentMatch) {
    agents.push(...agentMatch[1].trim().split('\n').map((l) => l.trim()).filter(Boolean));
  }

  // Extract from "Canonical skill IDs" code block
  const skillMatch = readme.match(/Canonical skill IDs[^`]*```(?:text)?\n([\s\S]*?)```/);
  if (skillMatch) {
    skills.push(...skillMatch[1].trim().split('\n').map((l) => l.trim()).filter(Boolean));
  }

  return { agents, skills };
}

/**
 * Extracts slash command names from the README slash-commands table.
 * Matches table rows of the form: | `/command-name` | Description |
 */
export function extractSlashCommandsFromReadme(readmeContent: string): string[] {
  const commands: string[] = [];
  const pattern = /^\|\s*`\/([a-z][a-z0-9-]*)`\s*\|/gm;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(readmeContent)) !== null) {
    commands.push(match[1]);
  }
  return commands;
}

/**
 * Validates that every slash command listed in the README has a corresponding
 * SKILL.md file under templates/.claude/skills/<command-name>/SKILL.md.
 */
export function validateSlashCommands(readmeContent: string, skillsDir: string): SlashCommandValidation {
  const commands = extractSlashCommandsFromReadme(readmeContent);

  const valid: string[] = [];
  const phantom: string[] = [];

  for (const command of commands) {
    const skillPath = path.join(skillsDir, command, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      valid.push(command);
    } else {
      phantom.push(command);
    }
  }

  return { valid, phantom };
}

export function programmaticValidation(stats: ImplementationStats, readmeEn: string): ValidationResult {
  const readme = extractNamesFromReadme(readmeEn);

  // If canonical ID blocks are not found, skip name comparison
  // to avoid false positives when README uses table format instead
  const hasCanonicalBlocks = readme.agents.length > 0 || readme.skills.length > 0;

  const missingFromReadme = hasCanonicalBlocks
    ? {
        agents: stats.agent_names.filter((a) => !readme.agents.includes(a)),
        skills: stats.skill_names.filter((s) => !readme.skills.includes(s)),
      }
    : { agents: [], skills: [] };

  const extraInReadme = hasCanonicalBlocks
    ? {
        agents: readme.agents.filter((a) => !stats.agent_names.includes(a)),
        skills: readme.skills.filter((s) => !stats.skill_names.includes(s)),
      }
    : { agents: [], skills: [] };

  const countMismatches: { field: string; readme: number; actual: number }[] = [];

  // Check counts mentioned in README (look for patterns like "42 agents" or "Agents (42)")
  const agentCountMatch = readmeEn.match(/(?:Agents?\s*\(?(\d+)\)?|(\d+)\s*agents?)/i);
  if (agentCountMatch) {
    const readmeCount = parseInt(agentCountMatch[1] || agentCountMatch[2]);
    if (readmeCount !== stats.agent_count) {
      countMismatches.push({ field: 'agents', readme: readmeCount, actual: stats.agent_count });
    }
  }

  const skillCountMatch = readmeEn.match(/(?:Skills?\s*\(?(\d+)\)?|(\d+)\s*skills?)/i);
  if (skillCountMatch) {
    const readmeCount = parseInt(skillCountMatch[1] || skillCountMatch[2]);
    if (readmeCount !== stats.skill_count) {
      countMismatches.push({ field: 'skills', readme: readmeCount, actual: stats.skill_count });
    }
  }

  // Check rules total count: matches "Rules (N)" or "N governance rules"
  const ruleCountMatch = readmeEn.match(/(?:Rules\s*\((\d+)\)|(\d+)\s*governance rules)/i);
  if (ruleCountMatch) {
    const readmeCount = parseInt(ruleCountMatch[1] || ruleCountMatch[2]);
    if (readmeCount !== stats.rule_count) {
      countMismatches.push({ field: 'rules', readme: readmeCount, actual: stats.rule_count });
    }
  }

  // Check guides count: matches "Guides (N)" or "N reference documents"
  const guideCountMatch = readmeEn.match(/(?:Guides\s*\((\d+)\)|(\d+)\s*reference documents)/i);
  if (guideCountMatch) {
    const readmeCount = parseInt(guideCountMatch[1] || guideCountMatch[2]);
    if (readmeCount !== stats.guide_count) {
      countMismatches.push({ field: 'guides', readme: readmeCount, actual: stats.guide_count });
    }
  }

  // Check rule priority breakdown: matches table rows like "| **MUST** | N |"
  const mustMatch = readmeEn.match(/\|\s*\*\*MUST\*\*\s*\|\s*(\d+)\s*\|/);
  if (mustMatch) {
    const readmeCount = parseInt(mustMatch[1]);
    if (readmeCount !== stats.rule_must_count) {
      countMismatches.push({ field: 'rules-must', readme: readmeCount, actual: stats.rule_must_count });
    }
  }

  const shouldMatch = readmeEn.match(/\|\s*\*\*SHOULD\*\*\s*\|\s*(\d+)\s*\|/);
  if (shouldMatch) {
    const readmeCount = parseInt(shouldMatch[1]);
    if (readmeCount !== stats.rule_should_count) {
      countMismatches.push({ field: 'rules-should', readme: readmeCount, actual: stats.rule_should_count });
    }
  }

  const mayMatch = readmeEn.match(/\|\s*\*\*MAY\*\*\s*\|\s*(\d+)\s*\|/);
  if (mayMatch) {
    const readmeCount = parseInt(mayMatch[1]);
    if (readmeCount !== stats.rule_may_count) {
      countMismatches.push({ field: 'rules-may', readme: readmeCount, actual: stats.rule_may_count });
    }
  }

  // Check internal sum consistency: README breakdown MUST+SHOULD+MAY should equal README rules total
  if (ruleCountMatch && mustMatch && shouldMatch && mayMatch) {
    const readmeTotal = parseInt(ruleCountMatch[1] || ruleCountMatch[2]);
    const readmeMust = parseInt(mustMatch[1]);
    const readmeShould = parseInt(shouldMatch[1]);
    const readmeMay = parseInt(mayMatch[1]);
    const readmeBreakdownSum = readmeMust + readmeShould + readmeMay;
    if (readmeBreakdownSum !== readmeTotal) {
      countMismatches.push({ field: 'rules-breakdown-sum', readme: readmeTotal, actual: readmeBreakdownSum });
    }
  }

  return { missingFromReadme, extraInReadme, countMismatches };
}

export function buildPrompt(
  stats: ImplementationStats,
  readmeEn: string,
  readmeKo: string,
  validation: ValidationResult,
  slashCommandValidation: SlashCommandValidation,
): string {
  const statsJson = JSON.stringify(stats, null, 2);

  return `당신은 oh-my-customcode 프로젝트의 문서 검증 전문가입니다.
구현 현황과 README 문서를 비교하여 불일치 사항을 찾아주세요.

---

## 구현 현황 (실제 파일 기반)

\`\`\`json
${statsJson}
\`\`\`

---

## 프로그래밍적 검증 결과 (확정 - 변경 금지)

다음은 코드로 검증한 확정적 결과입니다. 이 결과를 절대 변경하거나 재해석하지 마세요.

${validation.missingFromReadme.agents.length === 0 && validation.missingFromReadme.skills.length === 0 && validation.extraInReadme.agents.length === 0 && validation.extraInReadme.skills.length === 0 && validation.countMismatches.length === 0
  ? '✅ 모든 agent/skill 이름과 개수가 README와 실제 구현에서 정확히 일치합니다.'
  : `불일치 발견:
${validation.missingFromReadme.agents.length > 0 ? `- README에 누락된 agents: ${validation.missingFromReadme.agents.join(', ')}` : ''}
${validation.missingFromReadme.skills.length > 0 ? `- README에 누락된 skills: ${validation.missingFromReadme.skills.join(', ')}` : ''}
${validation.extraInReadme.agents.length > 0 ? `- README에만 있는 agents (실제 미존재): ${validation.extraInReadme.agents.join(', ')}` : ''}
${validation.extraInReadme.skills.length > 0 ? `- README에만 있는 skills (실제 미존재): ${validation.extraInReadme.skills.join(', ')}` : ''}
${validation.countMismatches.map((m) => `- ${m.field} 개수: README=${m.readme}, 실제=${m.actual}`).join('\n')}`
}

### 슬래시 커맨드 검증 (확정 - 변경 금지)

${slashCommandValidation.phantom.length === 0
  ? `✅ README의 모든 슬래시 커맨드(${slashCommandValidation.valid.length}개)에 대응하는 SKILL.md가 존재합니다.`
  : `❌ Phantom 슬래시 커맨드 발견 (README에 있으나 SKILL.md 미존재):
${slashCommandValidation.phantom.map((c) => `- /${c}`).join('\n')}
유효한 커맨드(${slashCommandValidation.valid.length}개): ${slashCommandValidation.valid.map((c) => `/${c}`).join(', ')}`
}

---

## README.md (English)

\`\`\`markdown
${readmeEn}
\`\`\`

---

## README_ko.md (Korean)

\`\`\`markdown
${readmeKo}
\`\`\`

---

## 검증 항목

**중요**: agent/skill 이름 목록과 개수 비교는 위의 프로그래밍적 검증 결과를 그대로 사용하세요.
이름 목록을 직접 비교하거나 재해석하지 마세요. 프로그래밍적 결과가 최종입니다.

당신은 다음만 검증하세요:

1. **언어 일관성**: README.md와 README_ko.md의 정보가 일치하는가?
2. **오래된 정보**: 더 이상 존재하지 않는 기능이 문서에 남아있는가?
3. **의미적 일관성**: 기능 설명이 실제 구현과 맞는가?
4. **누락된 기능**: 새로 추가된 기능이 문서에 반영되었는가?

---

## 마커 사용 규칙 (엄격히 준수)

| 마커 | 사용 조건 | 예시 |
|------|----------|------|
| ✅ | EN과 KO가 동일하거나 정확한 번역일 때 | 숫자, 목록, 구조가 양쪽 일치 |
| ⚠️ | EN과 KO 사이에 **구체적이고 명확한 사실적 불일치**가 있을 때만 | EN에는 있는 정보가 KO에 없음, 숫자 불일치, 항목 누락 |
| ❌ | 실제 구현과 문서가 불일치할 때 | 삭제된 기능이 문서에 남아있음 |
| ℹ️ | 의미적 제안, 분류 의견, 개선 아이디어 (CI에 영향 없음) | "이 분류가 더 적합할 수 있음", "톤 차이" |

**중요**: 다음은 ⚠️가 아닌 ℹ️로 표시하세요:
- 스킬/에이전트 분류에 대한 의견 (예: "X는 Y 카테고리가 더 적합")
- 번역 톤이나 스타일의 사소한 차이
- 슬래시 커맨드 등재 여부에 대한 제안 (실제 EN↔KO 불일치가 아닌 경우)
- 양쪽 README에서 동일하게 존재하는 잠재적 문제 (이것은 EN↔KO 불일치가 아님)

## 응답 형식 (Markdown)

> 🔍 **Documentation Validator**

### 검증 결과

(✅ 일치 / ⚠️ 불일치 / ❌ 오류 / ℹ️ 참고)

### 발견된 불일치

| 항목 | README.md 값 | README_ko.md 값 | 판정 |
|------|-------------|----------------|------|
| (⚠️ 또는 ❌ 항목만 나열) |

### 참고사항 (선택)

(ℹ️ 항목 나열 — CI에 영향 없음)

### 권장 수정사항

(⚠️/❌ 항목에 대한 수정 제안만)

### 최종 판정

**PASS** 또는 **FAIL**

- FAIL: ⚠️ 또는 ❌가 1개 이상 존재
- PASS: ✅와 ℹ️만 존재 (ℹ️는 참고사항이므로 PASS)

### 요약

(전체 검증 결과 요약 1-2문장)

---
_이 검증은 Claude API에 의해 자동 수행되었습니다._
`;
}

function printProgrammaticResults(
  stats: ImplementationStats,
  validation: ValidationResult,
  slashCommandValidation: SlashCommandValidation,
  additionalDocMismatches: DocCountMismatch[] = [],
  instructionBudget?: InstructionBudgetResult,
  hookCountMismatches: HookCountMismatch[] = [],
  svgCountMismatches: SvgCountMismatch[] = [],
  developerPathHits: DeveloperPathHit[] = [],
  descriptionBudget?: DescriptionBudgetResult,
  staleCommands: StaleCommand[] = [],
  missingDocuments: string[] = [],
): boolean {
  console.log('📋 Programmatic Validation Results');

  const hasProgrammaticIssues =
    validation.missingFromReadme.agents.length > 0 ||
    validation.missingFromReadme.skills.length > 0 ||
    validation.extraInReadme.agents.length > 0 ||
    validation.extraInReadme.skills.length > 0 ||
    validation.countMismatches.length > 0 ||
    slashCommandValidation.phantom.length > 0 ||
    additionalDocMismatches.length > 0 ||
    hookCountMismatches.length > 0 ||
    svgCountMismatches.length > 0 ||
    developerPathHits.length > 0 ||
    (instructionBudget !== undefined && instructionBudget.errors.length > 0) ||
    (descriptionBudget !== undefined && descriptionBudget.errors.length > 0);

  // Agent count line
  const agentMismatch = validation.countMismatches.find((m) => m.field === 'agents');
  if (agentMismatch) {
    console.log(`❌ Agent count: README=${agentMismatch.readme}, actual=${agentMismatch.actual}`);
  } else {
    console.log(`✅ Agent count: ${stats.agent_count} (matched)`);
  }

  // Skill count line
  const skillMismatch = validation.countMismatches.find((m) => m.field === 'skills');
  if (skillMismatch) {
    console.log(`❌ Skill count: README=${skillMismatch.readme}, actual=${skillMismatch.actual}`);
  } else {
    console.log(`✅ Skill count: ${stats.skill_count} (matched)`);
  }

  // Missing/extra agents
  if (validation.missingFromReadme.agents.length > 0) {
    console.log(`❌ Agents missing from README: ${validation.missingFromReadme.agents.join(', ')}`);
  }
  if (validation.extraInReadme.agents.length > 0) {
    console.log(`❌ Phantom agents in README: ${validation.extraInReadme.agents.join(', ')}`);
  }

  // Missing/extra skills
  if (validation.missingFromReadme.skills.length > 0) {
    console.log(`❌ Skills missing from README: ${validation.missingFromReadme.skills.join(', ')}`);
  }
  if (validation.extraInReadme.skills.length > 0) {
    console.log(`❌ Phantom skills in README: ${validation.extraInReadme.skills.join(', ')}`);
  }

  // Rule total count line
  const ruleMismatch = validation.countMismatches.find((m) => m.field === 'rules');
  if (ruleMismatch) {
    console.log(`❌ Rule count: README=${ruleMismatch.readme}, actual=${ruleMismatch.actual}`);
  } else {
    console.log(`✅ Rule count: ${stats.rule_count} (matched)`);
  }

  // Rule breakdown lines
  const mustMismatch = validation.countMismatches.find((m) => m.field === 'rules-must');
  if (mustMismatch) {
    console.log(`❌ MUST rule count: README=${mustMismatch.readme}, actual=${mustMismatch.actual}`);
  } else {
    console.log(`✅ MUST rule count: ${stats.rule_must_count} (matched)`);
  }

  const shouldMismatch = validation.countMismatches.find((m) => m.field === 'rules-should');
  if (shouldMismatch) {
    console.log(`❌ SHOULD rule count: README=${shouldMismatch.readme}, actual=${shouldMismatch.actual}`);
  } else {
    console.log(`✅ SHOULD rule count: ${stats.rule_should_count} (matched)`);
  }

  const mayMismatch = validation.countMismatches.find((m) => m.field === 'rules-may');
  if (mayMismatch) {
    console.log(`❌ MAY rule count: README=${mayMismatch.readme}, actual=${mayMismatch.actual}`);
  } else {
    console.log(`✅ MAY rule count: ${stats.rule_may_count} (matched)`);
  }

  // Rules breakdown internal sum consistency
  const breakdownSumMismatch = validation.countMismatches.find((m) => m.field === 'rules-breakdown-sum');
  if (breakdownSumMismatch) {
    console.log(`❌ Rules breakdown sum (${breakdownSumMismatch.actual}) ≠ README rules total (${breakdownSumMismatch.readme})`);
  }

  // Guide count line
  const guideMismatch = validation.countMismatches.find((m) => m.field === 'guides');
  if (guideMismatch) {
    console.log(`❌ Guide count: README=${guideMismatch.readme}, actual=${guideMismatch.actual}`);
  } else {
    console.log(`✅ Guide count: ${stats.guide_count} (matched)`);
  }

  // Slash commands
  if (slashCommandValidation.phantom.length > 0) {
    console.log(`❌ Phantom slash commands: ${slashCommandValidation.phantom.map((c) => `/${c}`).join(', ')}`);
    console.log(`✅ Slash commands: ${slashCommandValidation.valid.length} valid, ${slashCommandValidation.phantom.length} phantom`);
  } else {
    console.log(`✅ Slash commands: ${slashCommandValidation.valid.length} valid, 0 phantom`);
  }

  // Secondary doc files (README_ko.md, templates/CLAUDE.md.en/.ko, templates/README.md)
  if (additionalDocMismatches.length > 0) {
    for (const m of additionalDocMismatches) {
      console.log(`❌ ${m.file}: ${m.field} count=${m.documented}, actual=${m.actual}`);
    }
  } else {
    console.log(
      `✅ Secondary docs (README_ko.md, templates/CLAUDE.md.*, templates/README.md and ${INVENTORY_CLAIMS.length} more): counts matched`,
    );
  }

  const commandTablesPassed = printStaleCommands(staleCommands, missingDocuments);

  // README hook-script count claims (#1903 B)
  if (hookCountMismatches.length > 0) {
    for (const m of hookCountMismatches) {
      console.log(`❌ ${m.file}:${m.line}: hook script count=${m.documented}, actual=${m.actual}`);
    }
  } else {
    console.log(`✅ Hook script count: ${stats.hook_count} (README.md, README_ko.md, templates/README.md matched)`);
  }

  // Diagram count claims (#2072)
  if (svgCountMismatches.length > 0) {
    for (const m of svgCountMismatches) {
      console.log(formatSvgMismatch(m));
    }
  } else {
    console.log(`✅ Diagram counts: ${SVG_DIAGRAM_DIR}/*.svg matched`);
  }

  // Developer-specific paths in deployed trees (#2085)
  if (developerPathHits.length > 0) {
    for (const hit of developerPathHits) {
      console.log(formatDeveloperPathHit(hit));
    }
  } else {
    console.log(`✅ Developer paths: none in ${DEPLOYED_TREES.join(', ')}`);
  }

  // Instruction budget (#1717): CLAUDE.md + .claude/rules/*.md, delivered size
  if (instructionBudget) {
    const topFilesText = instructionBudget.topFiles
      .map((f) => `${f.file} (${f.visibleLength.toLocaleString()})`)
      .join(', ');
    console.log(formatInstructionBudgetSummary(instructionBudget));
    console.log(`   top 3 by visible size: ${topFilesText}`);
    for (const warning of instructionBudget.warnings) {
      console.log(`⚠️ ${warning}`);
    }
    for (const error of instructionBudget.errors) {
      console.log(`❌ ${error}`);
    }
    if (instructionBudget.errors.length === 0 && instructionBudget.warnings.length === 0) {
      console.log('✅ Instruction budget: within limit');
    }
  }

  if (descriptionBudget) {
    printDescriptionBudget(descriptionBudget);
  }

  return !hasProgrammaticIssues && commandTablesPassed;
}

async function main() {
  const programmaticOnly = process.argv.includes('--programmatic-only');

  try {
    const stats = await collectImplementationStats();
    const readmeEn = await extractReadmeClaims('README.md');

    if (!readmeEn) {
      console.log('⚠️ README.md를 찾을 수 없습니다.');
      console.log('\n<!-- VALIDATION_STATUS: FAIL -->');
      process.exit(1);
    }

    const validation = programmaticValidation(stats, readmeEn);
    const skillsDir = path.join('templates', '.claude/skills');
    const slashCommandValidation = validateSlashCommands(readmeEn, skillsDir);
    const additionalDocMismatches = await validateAdditionalDocFiles(stats);
    const hookCountMismatches = await validateHookCountDocs(stats.hook_count);
    const svgCountMismatches = await validateSvgDiagrams(stats);
    const developerPathHits = validateDeployedDeveloperPaths();
    const instructionBudget = await measureRepositoryInstructions();
    const descriptionBudget = measureDescriptionBudget(collectDescriptionFiles());
    const staleCommands = validateCommandTables();
    const missingDocuments = findMissingDocuments();
    warnMovedSkills(new Date());

    if (programmaticOnly) {
      const passed = printProgrammaticResults(
        stats,
        validation,
        slashCommandValidation,
        additionalDocMismatches,
        instructionBudget,
        hookCountMismatches,
        svgCountMismatches,
        developerPathHits,
        descriptionBudget,
        staleCommands,
        missingDocuments,
      );
      const status = passed ? 'PASS' : 'FAIL';
      console.log(`\n<!-- VALIDATION_STATUS: ${status} -->`);
      if (!passed) {
        process.exit(1);
      }
      return;
    }

    const readmeKo = await extractReadmeClaims('README_ko.md');

    const client = new Anthropic();
    const message = await client.messages.create({
      model: process.env.CLAUDE_MODEL || 'claude-sonnet-5-6',
      max_tokens: 8192,
      messages: [
        {
          role: 'user',
          content: buildPrompt(stats, readmeEn, readmeKo, validation, slashCommandValidation),
        },
      ],
    });

    const resultParts: string[] = [];
    for (const block of message.content) {
      if (block.type === 'text') {
        resultParts.push(block.text);
      }
    }
    const result = resultParts.join('\n');
    console.log(result);

    if (additionalDocMismatches.length > 0) {
      console.log('📋 Secondary Doc File Validation');
      for (const m of additionalDocMismatches) {
        console.log(`❌ ${m.file}: ${m.field} count=${m.documented}, actual=${m.actual}`);
      }
    }

    if (hookCountMismatches.length > 0) {
      console.log('📋 README Hook Script Count Validation');
      for (const m of hookCountMismatches) {
        console.log(`❌ ${m.file}:${m.line}: hook script count=${m.documented}, actual=${m.actual}`);
      }
    }

    for (const m of svgCountMismatches) {
      console.log(formatSvgMismatch(m));
    }
    for (const hit of developerPathHits) {
      console.log(formatDeveloperPathHit(hit));
    }

    const topFilesText = instructionBudget.topFiles
      .map((f) => `${f.file} (${f.visibleLength.toLocaleString()})`)
      .join(', ');
    console.log(formatInstructionBudgetSummary(instructionBudget));
    console.log(`   top 3 by visible size: ${topFilesText}`);
    for (const warning of instructionBudget.warnings) {
      console.log(`⚠️ ${warning}`);
    }
    for (const error of instructionBudget.errors) {
      console.log(`❌ ${error}`);
    }
    printDescriptionBudget(descriptionBudget);
    const commandTablesPassed = printStaleCommands(staleCommands, missingDocuments);

    // Determine pass/fail from programmatic validation and LLM output
    const hasProgrammaticIssues =
      validation.missingFromReadme.agents.length > 0 ||
      validation.missingFromReadme.skills.length > 0 ||
      validation.extraInReadme.agents.length > 0 ||
      validation.extraInReadme.skills.length > 0 ||
      validation.countMismatches.length > 0 ||
      slashCommandValidation.phantom.length > 0 ||
      additionalDocMismatches.length > 0 ||
      hookCountMismatches.length > 0 ||
      svgCountMismatches.length > 0 ||
      developerPathHits.length > 0 ||
      instructionBudget.errors.length > 0 ||
      descriptionBudget.errors.length > 0 ||
      !commandTablesPassed;
    // Check for explicit LLM verdict first, fall back to marker detection
    const hasExplicitFail = /최종 판정[\s\S]*?\*\*(❌\s*)?FAIL\*\*/i.test(result);
    const hasExplicitPass = /최종 판정[\s\S]*?\*\*(✅\s*)?PASS\*\*/i.test(result);
    const hasLlmIssues = hasExplicitFail || (!hasExplicitPass && result.includes('❌'));
    const status = hasProgrammaticIssues || hasLlmIssues ? 'FAIL' : 'PASS';
    console.log(`\n<!-- VALIDATION_STATUS: ${status} -->`);
  } catch (error) {
    if (error instanceof Anthropic.APIError) {
      console.error(`⚠️ Claude API 호출 중 오류가 발생했습니다: ${error.message}`);
      console.error('⚠️ 문서 검증에 실패했습니다.');
      process.exit(1);
    } else {
      console.error(`⚠️ 예기치 않은 오류: ${error}`);
      console.error('⚠️ 문서 검증 중 오류가 발생했습니다.');
      process.exit(1);
    }
  }
}

if (import.meta.main) {
  main();
}
