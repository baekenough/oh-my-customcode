import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  buildPrompt,
  CLAUDE_MD_TEMPLATE_LENGTH_LIMIT,
  CLAUDE_MD_TEMPLATES,
  COMMAND_TABLE_FILES,
  checkClaudeMdTemplates,
  collectDescriptionFiles,
  collectImplementationStats,
  countHookScripts,
  DESCRIPTION_MAX_LENGTH,
  DEVELOPER_PATH_ALLOWLIST,
  deliveredText,
  extractHookCountClaims,
  extractNamesFromReadme,
  extractSlashCommandsFromReadme,
  extractSvgCountClaims,
  extractSvgTexts,
  findDeveloperPaths,
  findMissingDocuments,
  findStaleCommands,
  HOOK_COUNT_DOC_FILES,
  hasPathsFrontmatter,
  type ImplementationStats,
  INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT,
  INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT,
  INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT,
  INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT,
  INVENTORY_CLAIMS,
  type InstructionFileInput,
  type InventoryClaims,
  KNOWN_STALE_COMMANDS,
  listDeployedFiles,
  listUserCommands,
  measureDescriptionBudget,
  measureInstructionBudget,
  measureRepositoryInstructions,
  printStaleCommands,
  programmaticValidation,
  type SlashCommandValidation,
  stripHtmlComments,
  type ValidationResult,
  validateAdditionalDocFiles,
  validateCommandTables,
  validateDeployedDeveloperPaths,
  validateHookCountClaims,
  validateHookCountDocs,
  validateInventoryClaims,
  validateSvgCountClaims,
  validateSvgDiagrams,
} from '../../../.github/scripts/validate-docs';

// ---------------------------------------------------------------------------
// cwd fixture — collectImplementationStats() resolves repo-relative paths
// (`templates/.claude/agents`, `templates/.claude/skills`, `templates/.claude/rules`,
// `templates/guides`, etc.) against process.cwd(), so this suite must run with cwd
// at the repo root even though the test file itself now lives under tests/unit/scripts/.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
let originalCwd: string;

beforeAll(() => {
  originalCwd = process.cwd();
  process.chdir(REPO_ROOT);
});

afterAll(() => {
  process.chdir(originalCwd);
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STATS_ALL_MATCH: ImplementationStats = {
  agent_count: 3,
  agent_names: ['lang-go-expert', 'lang-python-expert', 'lang-typescript-expert'],
  skill_count: 2,
  skill_names: ['typescript-best-practices', 'react-best-practices'],
  rule_count: 23,
  rule_must_count: 14,
  rule_should_count: 8,
  rule_may_count: 1,
  guide_count: 57,
  hook_count: 5,
  context_count: 2,
};

const README_WITH_CANONICAL_BLOCKS = `
# oh-my-customcode

We have Agents (3) in the system.

There are 2 skills available.

### Rules (23)

| Priority | Count | Description |
|----------|-------|-------------|
| **MUST** | 14 | Safety, permissions |
| **SHOULD** | 8 | Interaction, error handling |
| **MAY** | 1 | Optimization |

### Guides (57)

Reference documentation covering best practices.

## Canonical agent IDs

\`\`\`text
lang-go-expert
lang-python-expert
lang-typescript-expert
\`\`\`

## Canonical skill IDs

\`\`\`text
typescript-best-practices
react-best-practices
\`\`\`
`;

const README_MISSING_AGENT = `
# oh-my-customcode

We have Agents (3) in the system.

There are 2 skills available.

## Canonical agent IDs

\`\`\`text
lang-go-expert
lang-python-expert
\`\`\`

## Canonical skill IDs

\`\`\`text
typescript-best-practices
react-best-practices
\`\`\`
`;

const README_EXTRA_AGENT = `
# oh-my-customcode

We have Agents (3) in the system.

## Canonical agent IDs

\`\`\`text
lang-go-expert
lang-python-expert
lang-typescript-expert
lang-rust-expert
\`\`\`

## Canonical skill IDs

\`\`\`text
typescript-best-practices
react-best-practices
\`\`\`
`;

const README_COUNT_MISMATCH = `
# oh-my-customcode

We have Agents (99) in the system.

There are 99 skills available.
`;

// README with SHOULD mismatch: claims 6 SHOULD but actual is 8
const README_SHOULD_MISMATCH = `
# oh-my-customcode

We have Agents (3) in the system.

There are 2 skills available.

### Rules (23)

| Priority | Count | Description |
|----------|-------|-------------|
| **MUST** | 14 | Safety, permissions |
| **SHOULD** | 6 | Interaction, error handling |
| **MAY** | 1 | Optimization |

### Guides (57)

Reference documentation.
`;

// README with internal breakdown sum mismatch: MUST(14)+SHOULD(6)+MAY(1)=21 ≠ header total 23
const README_BREAKDOWN_SUM_MISMATCH = `
# oh-my-customcode

### Rules (23)

| Priority | Count | Description |
|----------|-------|-------------|
| **MUST** | 14 | Safety, permissions |
| **SHOULD** | 6 | Interaction, error handling |
| **MAY** | 1 | Optimization |
`;

// README with guide count mismatch: claims 42 guides but actual is 57
const README_GUIDE_COUNT_MISMATCH = `
# oh-my-customcode

We have Agents (3) in the system.

There are 2 skills available.

### Rules (23)

| Priority | Count | Description |
|----------|-------|-------------|
| **MUST** | 14 | Safety, permissions |
| **SHOULD** | 8 | Interaction, error handling |
| **MAY** | 1 | Optimization |

### Guides (42)

Reference documentation.
`;

// README with all rules/guides correctly stated (no breakdown, no mismatches)
const README_RULES_ALL_MATCH = `
# oh-my-customcode

We have Agents (3) in the system.

There are 2 skills available.

### Rules (23)

| Priority | Count | Description |
|----------|-------|-------------|
| **MUST** | 14 | Safety, permissions |
| **SHOULD** | 8 | Interaction, error handling |
| **MAY** | 1 | Optimization |

### Guides (57)

Reference documentation.
`;

const README_NO_CANONICAL_BLOCKS = `
# oh-my-customcode

| Agent | Type |
|-------|------|
| lang-go-expert | language |
| lang-python-expert | language |
`;

const README_EMPTY = '';

const VALIDATION_ALL_CLEAN: ValidationResult = {
  missingFromReadme: { agents: [], skills: [] },
  extraInReadme: { agents: [], skills: [] },
  countMismatches: [],
};

const VALIDATION_WITH_ISSUES: ValidationResult = {
  missingFromReadme: { agents: ['lang-typescript-expert'], skills: ['react-best-practices'] },
  extraInReadme: { agents: ['phantom-agent'], skills: ['phantom-skill'] },
  countMismatches: [
    { field: 'agents', readme: 5, actual: 3 },
    { field: 'skills', readme: 10, actual: 2 },
  ],
};

const SLASH_COMMAND_VALIDATION_CLEAN: SlashCommandValidation = {
  valid: ['analysis', 'dev-review'],
  phantom: [],
};

const SLASH_COMMAND_VALIDATION_WITH_PHANTOM: SlashCommandValidation = {
  valid: ['analysis'],
  phantom: ['nonexistent-command'],
};

// ---------------------------------------------------------------------------
// extractNamesFromReadme
// ---------------------------------------------------------------------------

/**
 * Initializes a fixture git repository. Inherited GIT_* variables are dropped because a
 * pre-commit hook running `bun test` exports them and they would redirect git to this repo.
 */
function initFixtureRepo(dir: string): void {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
  );
  for (const args of [
    ['init', '--quiet'],
    // A user-level excludes file must not hide fixture files from `ls-files --others`.
    ['config', 'core.excludesFile', '/dev/null'],
  ]) {
    const proc = Bun.spawnSync(['git', ...args], { cwd: dir, env });
    if (proc.exitCode !== 0) {
      throw new Error(`git ${args[0]} failed: ${proc.stderr.toString()}`);
    }
  }
}

describe('extractNamesFromReadme', () => {
  test('extracts agents and skills from canonical blocks', () => {
    const result = extractNamesFromReadme(README_WITH_CANONICAL_BLOCKS);

    expect(result.agents).toEqual([
      'lang-go-expert',
      'lang-python-expert',
      'lang-typescript-expert',
    ]);
    expect(result.skills).toEqual(['typescript-best-practices', 'react-best-practices']);
  });

  test('returns empty arrays for empty string input', () => {
    const result = extractNamesFromReadme(README_EMPTY);

    expect(result.agents).toEqual([]);
    expect(result.skills).toEqual([]);
  });

  test('returns empty arrays when no canonical blocks exist', () => {
    const result = extractNamesFromReadme(README_NO_CANONICAL_BLOCKS);

    expect(result.agents).toEqual([]);
    expect(result.skills).toEqual([]);
  });

  test('returns empty arrays for empty canonical blocks', () => {
    const readme = `
## Canonical agent IDs

\`\`\`text
\`\`\`

## Canonical skill IDs

\`\`\`text
\`\`\`
`;
    const result = extractNamesFromReadme(readme);

    expect(result.agents).toEqual([]);
    expect(result.skills).toEqual([]);
  });

  test('trims whitespace from extracted names', () => {
    const readme = `
## Canonical agent IDs

\`\`\`text
  lang-go-expert
  lang-python-expert
\`\`\`
`;
    const result = extractNamesFromReadme(readme);

    expect(result.agents).toEqual(['lang-go-expert', 'lang-python-expert']);
  });

  test('handles readme with only agent block (no skill block)', () => {
    const readme = `
## Canonical agent IDs

\`\`\`text
lang-go-expert
\`\`\`
`;
    const result = extractNamesFromReadme(readme);

    expect(result.agents).toEqual(['lang-go-expert']);
    expect(result.skills).toEqual([]);
  });

  test('handles readme with only skill block (no agent block)', () => {
    const readme = `
## Canonical skill IDs

\`\`\`text
typescript-best-practices
\`\`\`
`;
    const result = extractNamesFromReadme(readme);

    expect(result.agents).toEqual([]);
    expect(result.skills).toEqual(['typescript-best-practices']);
  });
});

// ---------------------------------------------------------------------------
// extractSlashCommandsFromReadme
// ---------------------------------------------------------------------------

describe('extractSlashCommandsFromReadme', () => {
  test('extracts slash commands from table rows', () => {
    const readme = `
| Command | Description |
|---------|-------------|
| \`/analysis\` | Analyze project |
| \`/dev-review\` | Code review |
| \`/help\` | Show help |
`;
    const result = extractSlashCommandsFromReadme(readme);

    expect(result).toEqual(['analysis', 'dev-review', 'help']);
  });

  test('returns empty array when no slash commands found', () => {
    const result = extractSlashCommandsFromReadme(README_NO_CANONICAL_BLOCKS);

    expect(result).toEqual([]);
  });

  test('returns empty array for empty string', () => {
    const result = extractSlashCommandsFromReadme('');

    expect(result).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// programmaticValidation
// ---------------------------------------------------------------------------

describe('programmaticValidation', () => {
  test('returns no issues when all names and counts match', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_WITH_CANONICAL_BLOCKS);

    expect(result.missingFromReadme.agents).toEqual([]);
    expect(result.missingFromReadme.skills).toEqual([]);
    expect(result.extraInReadme.agents).toEqual([]);
    expect(result.extraInReadme.skills).toEqual([]);
    expect(result.countMismatches).toEqual([]);
  });

  test('detects agent missing from readme', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_MISSING_AGENT);

    expect(result.missingFromReadme.agents).toContain('lang-typescript-expert');
    expect(result.missingFromReadme.skills).toEqual([]);
  });

  test('detects extra agent in readme that does not exist in implementation', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_EXTRA_AGENT);

    expect(result.extraInReadme.agents).toContain('lang-rust-expert');
    expect(result.extraInReadme.skills).toEqual([]);
  });

  test('detects agent count mismatch', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_COUNT_MISMATCH);

    const agentMismatch = result.countMismatches.find((m) => m.field === 'agents');
    expect(agentMismatch).toBeDefined();
    expect(agentMismatch?.readme).toBe(99);
    expect(agentMismatch?.actual).toBe(3);
  });

  test('detects skill count mismatch', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_COUNT_MISMATCH);

    const skillMismatch = result.countMismatches.find((m) => m.field === 'skills');
    expect(skillMismatch).toBeDefined();
    expect(skillMismatch?.readme).toBe(99);
    expect(skillMismatch?.actual).toBe(2);
  });

  test('skips name comparison when no canonical blocks present', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_NO_CANONICAL_BLOCKS);

    expect(result.missingFromReadme.agents).toEqual([]);
    expect(result.missingFromReadme.skills).toEqual([]);
    expect(result.extraInReadme.agents).toEqual([]);
    expect(result.extraInReadme.skills).toEqual([]);
  });

  test('skips name comparison for empty readme', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_EMPTY);

    expect(result.missingFromReadme.agents).toEqual([]);
    expect(result.missingFromReadme.skills).toEqual([]);
    expect(result.extraInReadme.agents).toEqual([]);
    expect(result.extraInReadme.skills).toEqual([]);
    expect(result.countMismatches).toEqual([]);
  });

  test('does not report count mismatch when counts match', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_WITH_CANONICAL_BLOCKS);

    expect(result.countMismatches).toEqual([]);
  });

  test('detects missing skills in readme', () => {
    const statsWithExtraSkill: ImplementationStats = {
      ...STATS_ALL_MATCH,
      skill_count: 3,
      skill_names: ['typescript-best-practices', 'react-best-practices', 'golang-best-practices'],
    };
    const result = programmaticValidation(statsWithExtraSkill, README_WITH_CANONICAL_BLOCKS);

    expect(result.missingFromReadme.skills).toContain('golang-best-practices');
  });

  test('detects extra skills in readme', () => {
    const readme = `
## Canonical agent IDs

\`\`\`text
lang-go-expert
lang-python-expert
lang-typescript-expert
\`\`\`

## Canonical skill IDs

\`\`\`text
typescript-best-practices
react-best-practices
phantom-skill
\`\`\`
`;
    const result = programmaticValidation(STATS_ALL_MATCH, readme);

    expect(result.extraInReadme.skills).toContain('phantom-skill');
  });

  // ---------------------------------------------------------------------------
  // Rule priority breakdown validation
  // ---------------------------------------------------------------------------

  test('detects SHOULD classification mismatch (README 6 vs actual 8)', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_SHOULD_MISMATCH);

    const shouldMismatch = result.countMismatches.find((m) => m.field === 'rules-should');
    expect(shouldMismatch).toBeDefined();
    expect(shouldMismatch?.readme).toBe(6);
    expect(shouldMismatch?.actual).toBe(8);
  });

  test('does not report MUST or MAY mismatch when only SHOULD is wrong', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_SHOULD_MISMATCH);

    expect(result.countMismatches.find((m) => m.field === 'rules-must')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-may')).toBeUndefined();
  });

  test('detects internal breakdown sum mismatch (14+6+1=21 ≠ header 23)', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_BREAKDOWN_SUM_MISMATCH);

    const sumMismatch = result.countMismatches.find((m) => m.field === 'rules-breakdown-sum');
    expect(sumMismatch).toBeDefined();
    // readme field holds the README header total (23), actual holds the sum (21)
    expect(sumMismatch?.readme).toBe(23);
    expect(sumMismatch?.actual).toBe(21);
  });

  test('detects guide count mismatch (README 42 vs actual 57)', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_GUIDE_COUNT_MISMATCH);

    const guideMismatch = result.countMismatches.find((m) => m.field === 'guides');
    expect(guideMismatch).toBeDefined();
    expect(guideMismatch?.readme).toBe(42);
    expect(guideMismatch?.actual).toBe(57);
  });

  test('returns no rule/guide mismatches when all match', () => {
    const result = programmaticValidation(STATS_ALL_MATCH, README_RULES_ALL_MATCH);

    expect(result.countMismatches.find((m) => m.field === 'rules')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-must')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-should')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-may')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-breakdown-sum')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'guides')).toBeUndefined();
    expect(result.countMismatches).toEqual([]);
  });

  test('skips rules/guides checks when patterns are absent from README', () => {
    // README_NO_CANONICAL_BLOCKS has no rules/guides count lines → no false positives
    const result = programmaticValidation(STATS_ALL_MATCH, README_NO_CANONICAL_BLOCKS);

    expect(result.countMismatches.find((m) => m.field === 'rules')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-must')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-should')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-may')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'guides')).toBeUndefined();
    expect(result.countMismatches.find((m) => m.field === 'rules-breakdown-sum')).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// buildPrompt
// ---------------------------------------------------------------------------

describe('buildPrompt', () => {
  const readmeKo = '# 한국어 README';

  test('includes stats JSON in the prompt', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).toContain('"agent_count": 3');
    expect(prompt).toContain('"skill_count": 2');
    expect(prompt).toContain('"rule_count": 23');
  });

  test('includes success message when validation has no issues', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).toContain(
      '✅ 모든 agent/skill 이름과 개수가 README와 실제 구현에서 정확히 일치합니다.'
    );
  });

  test('includes mismatch details when validation has issues', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_WITH_ISSUES,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).toContain('불일치 발견');
    expect(prompt).toContain('lang-typescript-expert');
    expect(prompt).toContain('react-best-practices');
    expect(prompt).toContain('phantom-agent');
    expect(prompt).toContain('phantom-skill');
    expect(prompt).toContain('agents 개수: README=5, 실제=3');
    expect(prompt).toContain('skills 개수: README=10, 실제=2');
  });

  test('includes slash command success message when no phantom commands', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).toContain('README의 모든 슬래시 커맨드');
    expect(prompt).toContain('SKILL.md가 존재합니다');
  });

  test('includes phantom slash command details when present', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_WITH_PHANTOM
    );

    expect(prompt).toContain('Phantom 슬래시 커맨드 발견');
    expect(prompt).toContain('/nonexistent-command');
  });

  test('includes readme content in the prompt', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).toContain('oh-my-customcode');
    expect(prompt).toContain('한국어 README');
  });

  test('does not include success message when issues are present', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_WITH_ISSUES,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(prompt).not.toContain(
      '✅ 모든 agent/skill 이름과 개수가 README와 실제 구현에서 정확히 일치합니다.'
    );
  });

  test('returns a non-empty string', () => {
    const prompt = buildPrompt(
      STATS_ALL_MATCH,
      README_WITH_CANONICAL_BLOCKS,
      readmeKo,
      VALIDATION_ALL_CLEAN,
      SLASH_COMMAND_VALIDATION_CLEAN
    );

    expect(typeof prompt).toBe('string');
    expect(prompt.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// LLM verdict regex — inline tests for emoji-prefixed and plain formats
// ---------------------------------------------------------------------------

describe('LLM verdict regex parsing', () => {
  // Mirrors the verdict regexes in validate-docs.ts main() (hasExplicitFail, hasExplicitPass)
  const hasExplicitFail = (result: string) => /최종 판정[\s\S]*?\*\*(❌\s*)?FAIL\*\*/i.test(result);
  const hasExplicitPass = (result: string) => /최종 판정[\s\S]*?\*\*(✅\s*)?PASS\*\*/i.test(result);

  test('detects PASS with emoji prefix (**✅ PASS**)', () => {
    const result = '최종 판정\n**✅ PASS**';
    expect(hasExplicitPass(result)).toBe(true);
    expect(hasExplicitFail(result)).toBe(false);
  });

  test('detects FAIL with emoji prefix (**❌ FAIL**)', () => {
    const result = '최종 판정\n**❌ FAIL**';
    expect(hasExplicitFail(result)).toBe(true);
    expect(hasExplicitPass(result)).toBe(false);
  });

  test('detects PASS without emoji (**PASS**)', () => {
    const result = '최종 판정\n**PASS**';
    expect(hasExplicitPass(result)).toBe(true);
    expect(hasExplicitFail(result)).toBe(false);
  });

  test('detects FAIL without emoji (**FAIL**)', () => {
    const result = '최종 판정\n**FAIL**';
    expect(hasExplicitFail(result)).toBe(true);
    expect(hasExplicitPass(result)).toBe(false);
  });

  test('detects PASS with emoji and no space (**✅PASS**)', () => {
    const result = '최종 판정: **✅PASS**';
    expect(hasExplicitPass(result)).toBe(true);
  });

  test('detects FAIL with emoji and no space (**❌FAIL**)', () => {
    const result = '최종 판정: **❌FAIL**';
    expect(hasExplicitFail(result)).toBe(true);
  });

  test('returns false for PASS when result contains only FAIL', () => {
    const result = '최종 판정\n**❌ FAIL**\n문서에 불일치가 있습니다.';
    expect(hasExplicitPass(result)).toBe(false);
    expect(hasExplicitFail(result)).toBe(true);
  });

  test('returns false for FAIL when result contains only PASS', () => {
    const result = '최종 판정\n**✅ PASS**\n모든 항목이 일치합니다.';
    expect(hasExplicitFail(result)).toBe(false);
    expect(hasExplicitPass(result)).toBe(true);
  });

  test('returns false when 최종 판정 section is absent', () => {
    const result = '**✅ PASS**';
    expect(hasExplicitPass(result)).toBe(false);
    expect(hasExplicitFail(result)).toBe(false);
  });

  // ---------------------------------------------------------------------------
  // Additional edge cases (v0.33.0)
  // ---------------------------------------------------------------------------

  test('detects PASS with multiple spaces between emoji and verdict (**✅  PASS**)', () => {
    // \s* in the regex matches zero or more whitespace characters including multiple spaces
    const result = '최종 판정\n**✅  PASS**';
    expect(hasExplicitPass(result)).toBe(true);
    expect(hasExplicitFail(result)).toBe(false);
  });

  test('detects FAIL with multiple spaces between emoji and verdict (**❌  FAIL**)', () => {
    const result = '최종 판정\n**❌  FAIL**';
    expect(hasExplicitFail(result)).toBe(true);
    expect(hasExplicitPass(result)).toBe(false);
  });

  test('detects PASS when verdict appears inline with surrounding text', () => {
    // [\s\S]*? in the section regex is lazy and spans lines, so inline text on the same
    // line as the verdict is allowed
    const result = '최종 판정: 결과 **✅ PASS** 완료';
    expect(hasExplicitPass(result)).toBe(true);
  });

  test('detects FAIL when verdict appears inline with surrounding text', () => {
    const result = '최종 판정: 결과 **❌ FAIL** 오류 발생';
    expect(hasExplicitFail(result)).toBe(true);
  });

  test('detects lowercase pass (**✅ pass**) due to case-insensitive flag', () => {
    // /i flag makes the regex case-insensitive
    const result = '최종 판정\n**✅ pass**';
    expect(hasExplicitPass(result)).toBe(true);
  });

  test('detects mixed-case Pass (**✅ Pass**) due to case-insensitive flag', () => {
    const result = '최종 판정\n**✅ Pass**';
    expect(hasExplicitPass(result)).toBe(true);
  });

  test('detects lowercase fail (**❌ fail**) due to case-insensitive flag', () => {
    const result = '최종 판정\n**❌ fail**';
    expect(hasExplicitFail(result)).toBe(true);
  });

  test('detects mixed-case Fail (**❌ Fail**) due to case-insensitive flag', () => {
    const result = '최종 판정\n**❌ Fail**';
    expect(hasExplicitFail(result)).toBe(true);
  });

  test('handles verdict split across lines with multiple newlines between', () => {
    // [\s\S]*? spans across all whitespace including multiple newline characters
    const result = '최종 판정\n\n\n**PASS**';
    expect(hasExplicitPass(result)).toBe(true);
    expect(hasExplicitFail(result)).toBe(false);
  });

  test('does not match PASS in bold text that lacks 최종 판정 prefix', () => {
    // The regex requires 최종 판정 before the verdict — a bold PASS alone is not matched
    const result = '다른 섹션\n**PASS**';
    expect(hasExplicitPass(result)).toBe(false);
    expect(hasExplicitFail(result)).toBe(false);
  });

  test('handles both PASS and FAIL in same output — both predicates return true', () => {
    // When the LLM output contains two 최종 판정 sections (edge case),
    // hasExplicitPass and hasExplicitFail can both be true simultaneously.
    // The [\s\S]*? lazy match will find whichever verdict appears first after each section header.
    const result = '최종 판정\n**PASS**\n\n다른 최종 판정\n**FAIL**';
    expect(hasExplicitPass(result)).toBe(true);
    // hasExplicitFail: 최종 판정[\s\S]*?FAIL — the lazy quantifier finds the second section
    expect(hasExplicitFail(result)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// collectImplementationStats — smoke test (uses real templates/ directory)
// ---------------------------------------------------------------------------

describe('collectImplementationStats', () => {
  // Expected values below are computed from ABSOLUTE paths (rooted at REPO_ROOT),
  // independent of process.cwd() — mirroring the exact directory/filter logic that
  // collectImplementationStats() (.github/scripts/validate-docs.ts) applies to its
  // (cwd-relative) `templates/...` paths. Because the expected side does not depend
  // on the cwd pin above, a broken pin (collectImplementationStats() reading from
  // the wrong cwd, e.g. an empty/unrelated directory) makes `stats.*` diverge from
  // these expected values instead of both sides vacuously agreeing on zero.
  const TEMPLATES_DIR = join(REPO_ROOT, 'templates');

  const mdFileNames = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.md'));

  const skillDirNames = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .filter((d) => existsSync(join(dir, d.name, 'SKILL.md')))
      .map((d) => d.name);

  test('returns an object with all required numeric fields', async () => {
    const stats = await collectImplementationStats();

    expect(typeof stats.agent_count).toBe('number');
    expect(typeof stats.skill_count).toBe('number');
    expect(typeof stats.rule_count).toBe('number');
    expect(typeof stats.rule_must_count).toBe('number');
    expect(typeof stats.rule_should_count).toBe('number');
    expect(typeof stats.rule_may_count).toBe('number');
    expect(typeof stats.guide_count).toBe('number');
    expect(typeof stats.hook_count).toBe('number');
    expect(typeof stats.context_count).toBe('number');
  });

  test('agent_count/agent_names match templates/.claude/agents on disk (catches a broken cwd pin)', async () => {
    const stats = await collectImplementationStats();
    const expectedNames = mdFileNames(join(TEMPLATES_DIR, '.claude', 'agents')).map((f) =>
      f.replace('.md', '')
    );

    expect(stats.agent_count).toBeGreaterThan(0);
    expect(stats.agent_count).toBe(expectedNames.length);
    expect([...stats.agent_names].sort()).toEqual([...expectedNames].sort());
  });

  test('skill_count/skill_names match templates/.claude/skills on disk (catches a broken cwd pin)', async () => {
    const stats = await collectImplementationStats();
    const expectedNames = skillDirNames(join(TEMPLATES_DIR, '.claude', 'skills'));

    expect(stats.skill_count).toBeGreaterThan(0);
    expect(stats.skill_count).toBe(expectedNames.length);
    expect([...stats.skill_names].sort()).toEqual([...expectedNames].sort());
  });

  test('rule_count and MUST/SHOULD/MAY breakdown match templates/.claude/rules on disk (catches a broken cwd pin)', async () => {
    const stats = await collectImplementationStats();
    const ruleFiles = mdFileNames(join(TEMPLATES_DIR, '.claude', 'rules'));

    expect(stats.rule_count).toBeGreaterThan(0);
    expect(stats.rule_count).toBe(ruleFiles.length);
    expect(stats.rule_must_count).toBe(ruleFiles.filter((f) => f.startsWith('MUST-')).length);
    expect(stats.rule_should_count).toBe(ruleFiles.filter((f) => f.startsWith('SHOULD-')).length);
    expect(stats.rule_may_count).toBe(ruleFiles.filter((f) => f.startsWith('MAY-')).length);
  });

  test('rule breakdown sum equals rule_count', async () => {
    const stats = await collectImplementationStats();

    expect(stats.rule_must_count + stats.rule_should_count + stats.rule_may_count).toBe(
      stats.rule_count
    );
  });

  test('rule breakdown counts are non-negative integers', async () => {
    const stats = await collectImplementationStats();

    expect(stats.rule_must_count).toBeGreaterThanOrEqual(0);
    expect(stats.rule_should_count).toBeGreaterThanOrEqual(0);
    expect(stats.rule_may_count).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(stats.rule_must_count)).toBe(true);
    expect(Number.isInteger(stats.rule_should_count)).toBe(true);
    expect(Number.isInteger(stats.rule_may_count)).toBe(true);
  });

  test('returns agent_names array consistent with agent_count', async () => {
    const stats = await collectImplementationStats();

    expect(Array.isArray(stats.agent_names)).toBe(true);
    expect(stats.agent_names.length).toBe(stats.agent_count);
  });

  test('returns skill_names array consistent with skill_count', async () => {
    const stats = await collectImplementationStats();

    expect(Array.isArray(stats.skill_names)).toBe(true);
    expect(stats.skill_names.length).toBe(stats.skill_count);
  });

  test('agent_count is a non-negative integer', async () => {
    const stats = await collectImplementationStats();

    expect(stats.agent_count).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(stats.agent_count)).toBe(true);
  });

  test('skill_count is a non-negative integer', async () => {
    const stats = await collectImplementationStats();

    expect(stats.skill_count).toBeGreaterThanOrEqual(0);
    expect(Number.isInteger(stats.skill_count)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// stripHtmlComments / deliveredText / measureInstructionBudget — instruction budget gate
// (#1717, #2078)
// ---------------------------------------------------------------------------

describe('stripHtmlComments', () => {
  test('removes a single HTML comment', () => {
    expect(stripHtmlComments('before<!-- hidden -->after')).toBe('beforeafter');
  });

  test('removes multi-line HTML comments (dotall)', () => {
    const input = 'a<!--\nline1\nline2\n-->b';
    expect(stripHtmlComments(input)).toBe('ab');
  });

  test('removes multiple non-overlapping comments (non-greedy)', () => {
    const input = 'x<!-- one -->y<!-- two -->z';
    expect(stripHtmlComments(input)).toBe('xyz');
  });

  test('leaves stray --> when a nested comment closes the outer comment early', () => {
    // <!-- a <!-- b --> is matched first (non-greedy up to the FIRST -->),
    // leaving " c -->" behind as visible text with a stray closer.
    const input = '<!-- a <!-- b --> c -->';
    expect(stripHtmlComments(input)).toBe(' c -->');
  });

  test('leaves an unclosed <!-- untouched', () => {
    expect(stripHtmlComments('before<!-- never closed')).toBe('before<!-- never closed');
  });

  test('returns input unchanged when there are no comments', () => {
    expect(stripHtmlComments('plain text, no markers')).toBe('plain text, no markers');
  });
});

describe('deliveredText', () => {
  // Expected values follow the content/rawContent pairs Claude Code stores in transcripts.
  test.each([
    ['text then comment', 'text<!-- a -->\nnext\n', 'text<!-- a -->\nnext\n'],
    ['text then multi-line comment', 'text<!-- a\nb\n-->\nnext\n', 'text<!-- a\nb\n-->\nnext\n'],
    ['own-line comment', 'text\n\n<!-- a -->\n\nnext\n', 'text\n\nnext\n'],
    ['own-line multi-line comment', 'text\n\n<!-- a\n\nb\n-->\nnext\n', 'text\n\nnext\n'],
    ['comment opened behind -->', '<!-- a\n--><!-- b\nc\n-->\nnext\n', '<!-- b\nc\n-->\nnext\n'],
    ['two complete comments on one line', '<!-- a --><!-- b -->\n\nnext\n', 'next\n'],
    ['text after -->', '<!-- a --> tail\nnext\n', ' tail\nnext\n'],
    ['comment in a table row', '| x | <!-- a --> |\n', '| x | <!-- a --> |\n'],
    ['comment in a backtick fence', '```\n<!-- a -->\n```\n', '```\n<!-- a -->\n```\n'],
    ['comment in a tilde fence', '~~~\n```\n<!-- a -->\n~~~\n', '~~~\n```\n<!-- a -->\n~~~\n'],
    ['comment after a closed fence', '```\nx\n```\n<!-- a -->\ny\n', '```\nx\n```\ny\n'],
    ['shorter fence does not close', '````\n```\n<!-- a -->\n', '````\n```\n<!-- a -->\n'],
    ['inline code is not a fence', '```a``` b\n<!-- a -->\nc\n', '```a``` b\nc\n'],
    ['fence inside a hidden comment', '<!--\n```\n-->\n<!-- a -->\nx\n', 'x\n'],
    ['four spaces are a code block', '    <!-- a -->\n', '    <!-- a -->\n'],
    ['unclosed comment', 'x\n<!-- a\ny\n', 'x\n<!-- a\ny\n'],
    ['comment closed at once', '<!-->\nx\n-->\n', '<!-->\nx\n-->\n'],
    ['nested comment', '<!-- a <!-- b --> c -->\n', ' c -->\n'],
    ['frontmatter and the blank line after it', '---\npaths: x\n---\n\n# T\n', '# T\n'],
    ['frontmatter then comment', '---\npaths: x\n---\n<!-- a -->\n# T\n', '# T\n'],
    ['empty frontmatter', '---\n---\nA\n---\nC\n', 'A\n---\nC\n'],
    ['blank header line', '---\n\n---\nA\n---\nC\n', 'A\n---\nC\n'],
    ['no frontmatter keeps leading blank lines', '\n\nA\n', '\n\nA\n'],
    ['indentation after the frontmatter stays', '---\na: b\n---\n\n  A\n', '  A\n'],
    ['opening line with a trailing blank', '--- \na: b\n---\nA\n', '--- \na: b\n---\nA\n'],
    ['closing line with a suffix', '---\na: b\n---x\nA\n', '---\na: b\n---x\nA\n'],
    ['closing line with a trailing blank', '---\na: b\n--- \nA\n', '---\na: b\n--- \nA\n'],
    ['suffixed line before the real closing line', '---\na: b\n---x\n---\nA\n', 'A\n'],
    ['CRLF frontmatter', '---\r\na: b\r\n---\r\n\r\nA\r\n', 'A\r\n'],
    ['CRLF', 'x\r\n<!-- a\r\n-->\r\n\r\ny\r\n', 'x\r\ny\r\n'],
  ])('%s', (_label, content, expected) => {
    expect(deliveredText(content)).toBe(expected);
  });
});

describe('measureInstructionBudget', () => {
  const makeFiles = (entries: Array<[string, string]>): InstructionFileInput[] =>
    entries.map(([file, content]) => ({ file, content }));

  test('the visible length leaves out own-line comments and frontmatter', () => {
    const content = '---\nname: x\n---\nvisible\n\n<!-- not counted -->\n\nmore\n';
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', content]]));

    expect(result.files[0].rawLength).toBe(content.length);
    expect(result.files[0].visibleLength).toBe('visible\n\nmore'.length);
    expect(result.totalVisibleLength).toBe('visible\n\nmore'.length);
    expect(result.errors).toEqual([]);
  });

  test('a comment the model receives counts toward the visible length', () => {
    const content = 'visible text<!-- delivered -->';
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', content]]));

    expect(result.files[0].visibleLength).toBe(content.length);
  });

  test('reports no errors/warnings when total is well under the warn limit', () => {
    const files = makeFiles([['CLAUDE.md', 'a'.repeat(1000)]]);
    const result = measureInstructionBudget(files);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.totalVisibleLength).toBe(1000);
  });

  // A path-conditional rule file with exactly `visibleLength` delivered chars (frontmatter is
  // not delivered).
  const PATHS_HEADER = '---\npaths:\n  - "src/**/*.ts"\n---\n';
  const conditionalRule = (visibleLength: number): string =>
    PATHS_HEADER + 'a'.repeat(visibleLength);
  const hasMessage = (messages: string[], needle: string): boolean =>
    messages.some((m) => m.includes(needle));

  test('limits are the session-decided two-tier values', () => {
    expect(INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT).toBe(38_000);
    expect(INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT).toBe(40_000);
    expect(INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT).toBe(120_000);
    expect(INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT).toBe(140_000);
  });

  test('total > 140,000 visible chars produces a total-tier error only', () => {
    // Small always-loaded CLAUDE.md + conditional rule so only the total tier is over.
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(1000)],
      ['.claude/rules/MUST-big.md', conditionalRule(139_001)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.totalVisibleLength).toBe(140_001);
    expect(result.alwaysVisibleLength).toBe(1000);
    expect(hasMessage(result.errors, 'Instruction budget exceeded (total tier')).toBe(true);
    expect(hasMessage(result.errors, 'always-loaded')).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  test('total exactly at 140,000 does not error (boundary is exclusive) but still warns', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(1000)],
      [
        '.claude/rules/MUST-big.md',
        conditionalRule(INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT - 1000),
      ],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.totalVisibleLength).toBe(INSTRUCTION_VISIBLE_LENGTH_TOTAL_ERROR_LIMIT);
    expect(result.errors).toEqual([]);
    expect(hasMessage(result.warnings, 'Instruction budget warning (total tier')).toBe(true);
  });

  test('total in (120,000, 140,000] range produces a total-tier warning only, no error', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(1000)],
      ['.claude/rules/MUST-big.md', conditionalRule(119_001)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.totalVisibleLength).toBe(120_001);
    expect(result.errors).toEqual([]);
    expect(hasMessage(result.warnings, 'Instruction budget warning (total tier')).toBe(true);
    expect(hasMessage(result.warnings, 'always-loaded')).toBe(false);
  });

  test('total exactly at 120,000 does not warn (boundary is exclusive)', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(1000)],
      [
        '.claude/rules/MUST-big.md',
        conditionalRule(INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT - 1000),
      ],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.totalVisibleLength).toBe(INSTRUCTION_VISIBLE_LENGTH_TOTAL_WARN_LIMIT);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  test('always-loaded > 40,000 produces an always-tier error (total tier under limit)', () => {
    const files = makeFiles([['CLAUDE.md', 'a'.repeat(40_001)]]);
    const result = measureInstructionBudget(files);

    expect(result.alwaysVisibleLength).toBe(40_001);
    expect(hasMessage(result.errors, 'Instruction budget exceeded (always-loaded tier')).toBe(true);
    expect(hasMessage(result.errors, 'total tier')).toBe(false);
    expect(result.warnings).toEqual([]);
  });

  test('always-loaded exactly at 40,000 does not error (boundary is exclusive) but warns', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(INSTRUCTION_VISIBLE_LENGTH_ALWAYS_ERROR_LIMIT)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.errors).toEqual([]);
    expect(hasMessage(result.warnings, 'Instruction budget warning (always-loaded tier')).toBe(
      true
    );
  });

  test('always-loaded in (38,000, 40,000] range produces an always-tier warning only', () => {
    const files = makeFiles([['CLAUDE.md', 'a'.repeat(38_001)]]);
    const result = measureInstructionBudget(files);

    expect(result.alwaysVisibleLength).toBe(38_001);
    expect(result.errors).toEqual([]);
    expect(hasMessage(result.warnings, 'Instruction budget warning (always-loaded tier')).toBe(
      true
    );
  });

  test('always-loaded exactly at 38,000 does not warn (boundary is exclusive)', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(INSTRUCTION_VISIBLE_LENGTH_ALWAYS_WARN_LIMIT)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  test('a paths: frontmatter file is excluded from the always-loaded tier but kept in total', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(100)],
      ['.claude/rules/MUST-cond.md', conditionalRule(70_000)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.files[1].alwaysLoaded).toBe(false);
    expect(result.alwaysVisibleLength).toBe(100);
    expect(result.totalVisibleLength).toBe(70_100);
    // 70,000 visible chars would breach the 40,000 always error if it were counted.
    expect(result.errors).toEqual([]);
  });

  test('a rule file without frontmatter is counted in the always-loaded tier (paired existence)', () => {
    const files = makeFiles([
      ['CLAUDE.md', 'a'.repeat(100)],
      ['.claude/rules/MUST-plain.md', 'b'.repeat(70_000)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.files[1].alwaysLoaded).toBe(true);
    expect(result.alwaysVisibleLength).toBe(70_100);
    expect(hasMessage(result.errors, 'always-loaded tier')).toBe(true);
  });

  test('a scalar `paths: "glob"` frontmatter also makes the file conditional', () => {
    const content = '---\npaths: "src/**/*.ts"\n---\nbody';
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-s.md', content]]));

    expect(result.files[0].alwaysLoaded).toBe(false);
    expect(result.alwaysVisibleLength).toBe(0);
  });

  test('a globs:-only frontmatter file stays in the always-loaded tier', () => {
    const content = `---\nglobs:\n  - "src/**/*.ts"\n---\n${'a'.repeat(100)}`;
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-g.md', content]]));

    expect(result.files[0].alwaysLoaded).toBe(true);
    expect(result.alwaysVisibleLength).toBe(100);
  });

  test('`paths:` text outside the frontmatter does not make a file conditional', () => {
    const cases: Array<[string, string]> = [
      ['no frontmatter, paths: in body', 'Intro\n\npaths: not a key here\n'],
      ['frontmatter without paths, paths: in body', '---\nname: x\n---\nuse paths: in prose\n'],
      ['paths: before the first --- (not at file start)', 'preamble\n---\npaths: x\n---\nbody'],
      ['horizontal rules in the body', '# Title\n\n---\npaths: x\n---\nbody'],
      ['paths: only as a suffix of another key', '---\nsubpaths: x\n---\nbody'],
    ];
    for (const [label, content] of cases) {
      const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-b.md', content]]));
      expect({ label, alwaysLoaded: result.files[0].alwaysLoaded }).toEqual({
        label,
        alwaysLoaded: true,
      });
    }
  });

  test('CLAUDE.md is always loaded even with a paths: frontmatter', () => {
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', '---\npaths: x\n---\nbody']]));

    expect(result.files[0].alwaysLoaded).toBe(true);
  });

  test('hasPathsFrontmatter: positive and negative pair', () => {
    expect(hasPathsFrontmatter('---\npaths:\n  - a\n---\nbody')).toBe(true);
    expect(hasPathsFrontmatter('---\r\npaths: a\r\n---\r\nbody')).toBe(true);
    expect(hasPathsFrontmatter('---\nglobs: a\n---\nbody')).toBe(false);
    expect(hasPathsFrontmatter('body only')).toBe(false);
  });

  test('hasPathsFrontmatter reads the header that deliveredText removes', () => {
    expect(hasPathsFrontmatter('---\npaths: x\n---suffix\nbody')).toBe(false);
    expect(hasPathsFrontmatter('---\npaths: x\n--- \nbody')).toBe(false);
    expect(hasPathsFrontmatter('---\npaths: x\nbody')).toBe(false);
    expect(hasPathsFrontmatter('--- \npaths: x\n---\nbody')).toBe(false);
    expect(hasPathsFrontmatter('---\n---\npaths: x\n---\nbody')).toBe(false);
    expect(hasPathsFrontmatter('---\na: b\n---x: c\npaths: x\n---\nbody')).toBe(true);
    expect(hasPathsFrontmatter('---\npaths: x\n---')).toBe(true);
  });

  test('only a plain top-level `paths:` key makes a rule conditional', () => {
    for (const key of [
      'paths: x',
      'paths:\n  x',
      'paths: [x, y]',
      'a: b\npaths:\n  - x\n  - "**/*.ts"',
    ]) {
      expect({ key, paths: hasPathsFrontmatter(`---\n${key}\n---\nbody`) }).toEqual({
        key,
        paths: true,
      });
    }
    for (const key of [
      'paths:example: true',
      '"paths": x\npaths:example: true',
      'paths : x',
      '"paths": x',
      "'paths': x",
      ' paths: x',
      'a:\n  paths: x',
      '{ paths: x }',
      'paths:[x]',
      '# paths: x',
      // A line that starts with `paths:` without being the top-level key.
      '{description: "line\npaths: x"}',
      '{a: {\npaths: x}}',
      'description: "line\npaths: x"',
      // Values and headers that name no glob.
      'paths:',
      'paths: null',
      'paths: ""',
      'paths: " "',
      'paths: []',
      'paths: [x, ""]',
      'paths: [x, 1]',
      'paths: 1',
      'paths: true',
      'paths:\n  a: x',
      'paths: x\npaths: y',
      'paths: **/*.ts',
      'paths: [x',
    ]) {
      expect({ key, paths: hasPathsFrontmatter(`---\n${key}\n---\nbody`) }).toEqual({
        key,
        paths: false,
      });
    }

    const content = `---\npaths:example: true\n---\n${'x'.repeat(40_001)}`;
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-x.md', content]]));
    expect(result.alwaysVisibleLength).toBe(40_001);
    expect(hasMessage(result.errors, 'Instruction budget exceeded (always-loaded tier')).toBe(true);
  });

  test('`paths:` text in a block scalar or a comment is not the key', () => {
    for (const yaml of ['description: |\n  paths: x', 'a: b\n# paths:\n#   - x']) {
      expect(hasPathsFrontmatter(`---\n${yaml}\n---\nbody`)).toBe(false);
    }
  });

  test('the conditional rules of this repository and their mirrors stay conditional', () => {
    for (const dir of ['.claude/rules', 'templates/.claude/rules']) {
      const conditional = readdirSync(join(REPO_ROOT, dir))
        .filter((name) => name.endsWith('.md'))
        .filter((name) => hasPathsFrontmatter(readFileSync(join(REPO_ROOT, dir, name), 'utf-8')));

      expect(conditional.sort()).toEqual([
        'MUST-agent-design.md',
        'MUST-agent-teams.md',
        'MUST-continuous-improvement.md',
        'MUST-enforcement-policy.md',
        'MUST-sync-verification.md',
        'SHOULD-hud-statusline.md',
        'SHOULD-ontology-rag-routing.md',
        'SHOULD-verification-ladder.md',
        'SHOULD-wiki-sync.md',
      ]);
    }
  });

  test('an empty frontmatter hides neither the size nor the comments of the body', () => {
    const long = `---\n---\n${'x'.repeat(40_001)}\n---\nC`;
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', long]]));
    expect(result.alwaysVisibleLength).toBe(40_007);
    expect(hasMessage(result.errors, 'Instruction budget exceeded (always-loaded tier')).toBe(true);
    expect(checkClaudeMdTemplates([{ file: 't', content: long }])).toEqual([
      't: 40007 delivered chars > 4500 cap',
    ]);

    const marked = '---\n---\ntext<!-- c -->\n---\nC';
    expect(measureInstructionBudget(makeFiles([['CLAUDE.md', marked]])).errors).toEqual([
      expect.stringContaining(
        'stray HTML comment marker (--> or <!--) reaches the model at line 3'
      ),
    ]);
  });

  test('a rule whose header never closes is counted as always-loaded', () => {
    const content = `---\npaths: x\n---suffix\n${'z'.repeat(40_001)}`;
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-x.md', content]]));

    expect(result.files[0].alwaysLoaded).toBe(true);
    expect(result.alwaysVisibleLength).toBe(content.length);
    expect(hasMessage(result.errors, 'Instruction budget exceeded (always-loaded tier')).toBe(true);
  });

  test.each([
    ['one-line comments', '<!-- a --><!-- b -->\nC\n', 1],
    ['no-break space between', '<!-- a -->\u00a0<!-- b -->\nC\n', 1],
    ['U+FEFF between', '<!-- a -->\ufeff<!-- b -->\nC\n', 1],
    ['after a multi-line comment', 'x\n\n<!-- a\n--> <!-- b -->\nC\n', 4],
  ])('a second comment after --> is an error although it is hidden: %s', (_label, content, line) => {
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', content]]));

    expect(result.files[0].hasStrayCommentMarker).toBe(false);
    expect(result.errors).toEqual([
      expect.stringContaining(`CLAUDE.md: second comment after --> at line ${line} `),
    ]);
  });

  test('blanks after --> are not a second comment', () => {
    const result = measureInstructionBudget(
      makeFiles([['CLAUDE.md', '<!-- a --> \t\u00a0\ufeff\r\nC\n']])
    );

    expect(result.errors).toEqual([]);
  });

  test('respects custom alwaysErrorLimit/alwaysWarnLimit options', () => {
    const files = makeFiles([['CLAUDE.md', 'a'.repeat(50)]]);
    const result = measureInstructionBudget(files, { alwaysErrorLimit: 40, alwaysWarnLimit: 20 });

    expect(hasMessage(result.errors, 'always-loaded tier')).toBe(true);
    expect(hasMessage(result.errors, 'total tier')).toBe(false);
  });

  test('a stray --> outside any comment produces an error', () => {
    const files = makeFiles([['MUST-safety.md', 'some text --> more text, no opener at all']]);
    const result = measureInstructionBudget(files);

    expect(result.files[0].hasStrayCommentMarker).toBe(true);
    expect(
      result.errors.some(
        (e) => e.includes('MUST-safety.md') && e.includes('stray HTML comment marker')
      )
    ).toBe(true);
  });

  test('nested comment `<!-- a <!-- b --> c -->` leaves a stray --> and errors', () => {
    const files = makeFiles([['MUST-orchestrator-coordination.md', '<!-- a <!-- b --> c -->']]);
    const result = measureInstructionBudget(files);

    expect(result.files[0].visibleLength).toBeGreaterThan(0);
    expect(result.files[0].hasStrayCommentMarker).toBe(true);
    expect(
      result.errors.some(
        (e) => e.includes('MUST-orchestrator-coordination.md') && e.includes('nested')
      )
    ).toBe(true);
  });

  // Each defect next to the form that repairs it.
  test.each([
    ['text then comment', 'a\n\ntext<!-- c -->\n', 'line 3 (10 chars'],
    ['comment opened behind -->', '<!-- a\n--><!-- b\nc\n-->\n', 'lines 2, 4 (12 chars'],
    ['comment before text on one line', 'x <!-- c --> y\n', 'line 1 (10 chars'],
    ['comment in a table row', '| x | <!-- c --> |\n', 'line 1 (10 chars'],
    ['comment in a list item', '- <!-- c -->\n', 'line 1 (10 chars'],
    ['comment in a fence', '---\npaths: x\n---\n```\n<!-- c -->\n```\n', 'line 5 (10 chars'],
    ['unclosed comment', 'x\n<!-- c\n', 'line 2 (0 chars'],
  ])('a delivered comment is an error with its place and size: %s', (_label, content, place) => {
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-x.md', content]]));

    expect(result.files[0].hasStrayCommentMarker).toBe(true);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('.claude/rules/MUST-x.md: stray HTML comment marker');
    expect(result.errors[0]).toContain(place);
  });

  test('text after --> is an error even though no marker is delivered', () => {
    const content = '<!-- a\n--> tail\n';
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', content]]));

    expect(result.files[0].hasStrayCommentMarker).toBe(false);
    expect(result.errors).toEqual([expect.stringContaining('CLAUDE.md: text after --> at line 2')]);
  });

  test('an indented comment is an error', () => {
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', 'x\n\n  <!-- a -->\n']]));

    expect(result.errors).toEqual([
      expect.stringContaining('CLAUDE.md: indented HTML comment at line 3'),
    ]);
  });

  test('own-line comments do not error', () => {
    const content = 'text\n\n<!-- one -->\n\n<!-- two\n```\nx\n-->\n\n```\ncode\n```\n';
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', content]]));

    expect(result.files[0].hasStrayCommentMarker).toBe(false);
    expect(result.errors).toEqual([]);
  });

  test('a path-conditional rule is checked for delivered comments too', () => {
    const content = `${PATHS_HEADER}text<!-- c -->\n`;
    const result = measureInstructionBudget(makeFiles([['.claude/rules/MUST-c.md', content]]));

    expect(result.files[0].alwaysLoaded).toBe(false);
    expect(result.errors).toEqual([expect.stringContaining('line 5')]);
  });

  test('more than five places are counted, not listed', () => {
    const result = measureInstructionBudget(makeFiles([['CLAUDE.md', 'x<!-- c -->\n'.repeat(7)]]));

    expect(result.errors).toEqual([expect.stringContaining('lines 1, 2, 3, 4, 5 and 2 more')]);
  });

  test('computes total across multiple files and sorts topFiles by visible size descending', () => {
    const files = makeFiles([
      ['small.md', 'a'.repeat(10)],
      ['big.md', 'b'.repeat(1000)],
      ['medium.md', 'c'.repeat(100)],
      ['tiny.md', 'd'.repeat(5)],
    ]);
    const result = measureInstructionBudget(files);

    expect(result.totalVisibleLength).toBe(10 + 1000 + 100 + 5);
    expect(result.topFiles.map((f) => f.file)).toEqual(['big.md', 'medium.md', 'small.md']);
    expect(result.topFiles).toHaveLength(3);
  });

  test('respects custom errorLimit/warnLimit options', () => {
    const files = makeFiles([['CLAUDE.md', 'a'.repeat(50)]]);
    const result = measureInstructionBudget(files, { errorLimit: 40, warnLimit: 20 });

    expect(result.errors.some((e) => e.includes('Instruction budget exceeded'))).toBe(true);
  });

  test('returns empty result for no files', () => {
    const result = measureInstructionBudget([]);

    expect(result.files).toEqual([]);
    expect(result.totalVisibleLength).toBe(0);
    expect(result.totalRawLength).toBe(0);
    expect(result.topFiles).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });
});

describe('checkClaudeMdTemplates', () => {
  const file = 'templates/CLAUDE.md.en';

  test('the cap is exclusive and counts delivered characters only', () => {
    const atCap = `${'a'.repeat(CLAUDE_MD_TEMPLATE_LENGTH_LIMIT)}\n\n<!-- hidden -->\n`;

    expect(CLAUDE_MD_TEMPLATE_LENGTH_LIMIT).toBe(4_500);
    expect(checkClaudeMdTemplates([{ file, content: atCap }])).toEqual([]);
    expect(checkClaudeMdTemplates([{ file, content: `a${atCap}` }])).toEqual([
      `${file}: 4501 delivered chars > 4500 cap`,
    ]);
  });

  test('a delivered comment and a missing file are errors', () => {
    expect(checkClaudeMdTemplates([{ file, content: 'x<!-- c -->\n' }])).toEqual([
      expect.stringContaining(`${file}: stray HTML comment marker`),
    ]);
    expect(checkClaudeMdTemplates([{ file, content: '' }])).toEqual([
      `${file}: missing or empty CLAUDE.md template`,
    ]);
  });
});

describe('measureRepositoryInstructions', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'validate-docs-budget-'));
    mkdirSync(join(dir, '.claude/rules'), { recursive: true });
    mkdirSync(join(dir, 'templates'));
    writeFileSync(join(dir, 'CLAUDE.md'), 'root');
    writeFileSync(join(dir, '.claude/rules/MUST-a.md'), 'rule');
    for (const file of CLAUDE_MD_TEMPLATES) {
      writeFileSync(join(dir, file), `${file}<!-- c -->\n`);
    }
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('checks every CLAUDE.md template without adding it to a tier', async () => {
    const previousCwd = process.cwd();
    process.chdir(dir);
    try {
      const result = await measureRepositoryInstructions();

      expect(result.files.map((f) => f.file)).toEqual(['CLAUDE.md', '.claude/rules/MUST-a.md']);
      expect(result.totalVisibleLength).toBe('rootrule'.length);
      expect(result.errors).toEqual(
        CLAUDE_MD_TEMPLATES.map((file) => expect.stringContaining(`${file}: stray HTML comment`))
      );
    } finally {
      process.chdir(previousCwd);
    }
  });
});

// ---------------------------------------------------------------------------
// README hook-script count claims (#1903 B)
// ---------------------------------------------------------------------------

describe('countHookScripts', () => {
  let dir: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'validate-docs-hooks-'));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test('counts only regular *.sh files directly inside the directory', () => {
    const scripts = join(dir, 'scripts');
    mkdirSync(join(scripts, 'nested.sh'), { recursive: true }); // directory named *.sh
    writeFileSync(join(scripts, 'a.sh'), '');
    writeFileSync(join(scripts, 'b.sh'), '');
    writeFileSync(join(scripts, 'notes.md'), '');
    writeFileSync(join(scripts, 'config.json'), '');
    writeFileSync(join(scripts, 'nested.sh', 'inner.sh'), '');

    expect(countHookScripts(scripts)).toBe(2);
  });

  test('documented boundary: a symlink is not counted, even when it points at a regular *.sh file', () => {
    const scripts = join(dir, 'symlink-scripts');
    mkdirSync(scripts, { recursive: true });
    writeFileSync(join(scripts, 'real.sh'), '');
    symlinkSync(join(scripts, 'real.sh'), join(scripts, 'link.sh'));

    expect(readdirSync(scripts).sort()).toEqual(['link.sh', 'real.sh']); // both entries exist
    expect(countHookScripts(scripts)).toBe(1); // only the regular file counts
  });

  test('returns 0 for a missing directory', () => {
    expect(countHookScripts(join(dir, 'does-not-exist'))).toBe(0);
  });

  test('collectImplementationStats().hook_count equals the *.sh files in templates/.claude/hooks/scripts', async () => {
    const stats = await collectImplementationStats();
    const expected = readdirSync(
      join(REPO_ROOT, 'templates', '.claude', 'hooks', 'scripts')
    ).filter((f) => f.endsWith('.sh')).length;

    expect(expected).toBeGreaterThan(1); // the old *.json count was always 1
    expect(stats.hook_count).toBe(expected);
  });
});

describe('extractHookCountClaims', () => {
  test('finds the English prose and tree-comment forms with line numbers', () => {
    const content = [
      '# Title',
      'oh-my-customcode ships 42 lifecycle hook scripts covering security.',
      '',
      '│   ├── hooks/                  # 42 lifecycle hook scripts (hooks.json source)',
    ].join('\n');

    expect(extractHookCountClaims('README.md', content)).toEqual([
      { file: 'README.md', line: 2, documented: 42 },
      { file: 'README.md', line: 4, documented: 42 },
    ]);
  });

  test('finds the Korean prose forms (with and without 의)', () => {
    const content = [
      '보안을 다루는 41개의 라이프사이클 훅 스크립트를 제공합니다.',
      '│   ├── hooks/   # 40개 라이프사이클 훅 스크립트 (hooks.json이 소스)',
    ].join('\n');

    expect(
      extractHookCountClaims('README_ko.md', content).map((c) => [c.line, c.documented])
    ).toEqual([
      [1, 41],
      [2, 40],
    ]);
  });

  test('finds the templates/README.md heading and tree forms', () => {
    const content = [
      '│   │   └── scripts/                 # 훅 셸 스크립트 (39개)',
      '### Hooks (38)',
    ].join('\n');

    expect(
      extractHookCountClaims('templates/README.md', content).map((c) => [c.line, c.documented])
    ).toEqual([
      [1, 39],
      [2, 38],
    ]);
  });

  test('returns [] when the doc has no hook-count sentence', () => {
    const content =
      'We have 12 agents and 5 skills.\nHooks are advisory.\nSee the hook scripts folder.';

    expect(extractHookCountClaims('README.md', content)).toEqual([]);
  });

  test('ignores version-like prefixes such as "v2 hook scripts"', () => {
    expect(extractHookCountClaims('README.md', 'The v2 hook scripts are new.')).toEqual([]);
    expect(extractHookCountClaims('README.md', 'since 2.0 hook scripts changed')).toEqual([]);
    expect(extractHookCountClaims('README_ko.md', '약 2.5개의 훅 스크립트')).toEqual([]);
  });

  test('ignores thousands-separated numbers such as "1,042 hook scripts"', () => {
    expect(extractHookCountClaims('README.md', 'ships 1,042 hook scripts')).toEqual([]);
    expect(extractHookCountClaims('README_ko.md', '1,042개 훅 스크립트')).toEqual([]);
    expect(extractHookCountClaims('README.md', 'agents, 42 hook scripts')).toEqual([
      { file: 'README.md', line: 1, documented: 42 },
    ]);
  });

  test('documented boundary: a claim with no space after a comma is skipped', () => {
    expect(extractHookCountClaims('README.md', 'a,42 hook scripts')).toEqual([]);
    expect(extractHookCountClaims('README_ko.md', 'a,42개 훅 스크립트')).toEqual([]);
  });

  test('documented boundary: a space thousands separator is not rejected and reads as 42', () => {
    expect(extractHookCountClaims('README.md', 'ships 1 042 hook scripts')).toEqual([
      { file: 'README.md', line: 1, documented: 42 },
    ]);
    expect(extractHookCountClaims('README_ko.md', '1 042개 훅 스크립트')).toEqual([
      { file: 'README_ko.md', line: 1, documented: 42 },
    ]);
  });

  test("documented boundary: an apostrophe thousands separator ('1'042' and U+2019) is not rejected and reads as 42", () => {
    expect(extractHookCountClaims('README.md', "ships 1'042 hook scripts")).toEqual([
      { file: 'README.md', line: 1, documented: 42 },
    ]);
    expect(extractHookCountClaims('README.md', 'ships 1’042 hook scripts')).toEqual([
      { file: 'README.md', line: 1, documented: 42 },
    ]);
  });

  test('reports every claim when one line holds two claims of the same phrasing', () => {
    expect(
      extractHookCountClaims('README.md', 'ships 42 hook scripts and 3 hook scripts').map(
        (c) => c.documented
      )
    ).toEqual([42, 3]);
  });

  test('every README that states a hook count is recognised (non-vacuity guard on the real files)', () => {
    // Minimum claims per file, measured 2026-11-05: each README states the count twice
    // (prose + tree/heading). A floor, not an exact count, so adding a claim does not break it
    // while rewording one of the two (which would silently drop it) does.
    const MIN_CLAIMS: Record<string, number> = {
      'README.md': 2,
      'README_ko.md': 2,
      [join('templates', 'README.md')]: 2,
    };
    expect(Object.keys(MIN_CLAIMS).sort()).toEqual([...HOOK_COUNT_DOC_FILES].sort());
    for (const file of HOOK_COUNT_DOC_FILES) {
      const claims = extractHookCountClaims(file, readFileSync(join(REPO_ROOT, file), 'utf8'));
      expect(claims.length).toBeGreaterThanOrEqual(MIN_CLAIMS[file]);
    }
  });
});

describe('validateHookCountClaims', () => {
  const README_OK = 'ships 42 lifecycle hook scripts\n# 42 lifecycle hook scripts\n';

  test('negative fixture: correct count yields no mismatch', () => {
    expect(validateHookCountClaims('README.md', README_OK, 42)).toEqual([]);
  });

  test('positive fixture: wrong count is reported with file, line, documented and actual', () => {
    const readmeWrong = 'ships 41 lifecycle hook scripts\n# 42 lifecycle hook scripts\n';

    expect(validateHookCountClaims('README.md', readmeWrong, 42)).toEqual([
      { file: 'README.md', line: 1, documented: 41, actual: 42 },
    ]);
  });

  test('every wrong claim in a file is reported, not only the first', () => {
    const readmeWrong = 'ships 41 lifecycle hook scripts\n# 41 lifecycle hook scripts\n';

    expect(validateHookCountClaims('README.md', readmeWrong, 42).map((m) => m.line)).toEqual([
      1, 2,
    ]);
  });

  test('a doc with no claim is skipped (no mismatch)', () => {
    expect(validateHookCountClaims('README.md', 'no counts here', 42)).toEqual([]);
  });
});

describe('validateHookCountDocs', () => {
  let base: string;

  const writeDoc = (file: string, content: string): void => {
    mkdirSync(join(base, file, '..'), { recursive: true });
    writeFileSync(join(base, file), content);
  };

  const writeAll = (en: number, ko: number, tpl: number): void => {
    writeDoc('README.md', `ships ${en} lifecycle hook scripts\n# ${en} lifecycle hook scripts\n`);
    writeDoc(
      'README_ko.md',
      `${ko}개의 라이프사이클 훅 스크립트\n# ${ko}개 라이프사이클 훅 스크립트\n`
    );
    writeDoc(join('templates', 'README.md'), `# 훅 셸 스크립트 (${tpl}개)\n### Hooks (${tpl})\n`);
  };

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'validate-docs-readmes-'));
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('negative fixture: all three READMEs state the actual count', async () => {
    writeAll(42, 42, 42);

    expect(await validateHookCountDocs(42, base)).toEqual([]);
  });

  test('positive fixture: a stale count in each of the three READMEs is reported per file', async () => {
    writeAll(41, 41, 41);

    const mismatches = await validateHookCountDocs(42, base);

    expect(mismatches.map((m) => [m.file, m.line, m.documented, m.actual])).toEqual([
      ['README.md', 1, 41, 42],
      ['README.md', 2, 41, 42],
      ['README_ko.md', 1, 41, 42],
      ['README_ko.md', 2, 41, 42],
      [join('templates', 'README.md'), 1, 41, 42],
      [join('templates', 'README.md'), 2, 41, 42],
    ]);
  });

  test('only the stale file is reported when the other two are correct', async () => {
    writeAll(42, 41, 42);

    const mismatches = await validateHookCountDocs(42, base);

    expect([...new Set(mismatches.map((m) => m.file))]).toEqual(['README_ko.md']);
  });

  test('a missing README file is skipped', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'validate-docs-empty-'));
    try {
      expect(await validateHookCountDocs(42, empty)).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('the real READMEs state the real hook-script count', async () => {
    const stats = await collectImplementationStats();

    expect(stats.hook_count).toBeGreaterThan(0);
    expect(await validateHookCountDocs(stats.hook_count, REPO_ROOT)).toEqual([]);
  });
});

describe('validate-docs --programmatic-only CLI: README hook count wiring', () => {
  const SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'validate-docs.ts');
  let root: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'validate-docs-cli-'));
    const scripts = join(root, 'templates', '.claude', 'hooks', 'scripts');
    mkdirSync(scripts, { recursive: true });
    for (const name of ['a.sh', 'b.sh', 'c.sh']) {
      writeFileSync(join(scripts, name), '');
    }
    // Empty documents state no count and list no command.
    for (const file of findMissingDocuments(root)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(
        join(root, file),
        file.endsWith('SKILL.md') ? '---\ndescription: x\n---\n' : ''
      );
    }
    for (const file of CLAUDE_MD_TEMPLATES) {
      writeFileSync(join(root, file), '# Template\n');
    }
    initFixtureRepo(root);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (): { exitCode: number; stdout: string } => {
    const proc = Bun.spawnSync([process.execPath, 'run', SCRIPT, '--programmatic-only'], {
      cwd: root,
    });
    return { exitCode: proc.exitCode, stdout: proc.stdout.toString() };
  };

  test('exits 0 and prints a matched line when README.md states the actual count', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');

    const { exitCode, stdout } = run();

    expect(exitCode).toBe(0);
    expect(stdout).toContain('Hook script count: 3');
    expect(stdout).toContain('VALIDATION_STATUS: PASS');
  });

  test('exits 1 and names file:line when README.md states a wrong count', () => {
    writeFileSync(join(root, 'README.md'), 'intro\nships 4 lifecycle hook scripts\n');

    const { exitCode, stdout } = run();

    expect(exitCode).toBe(1);
    expect(stdout).toContain('README.md:2: hook script count=4, actual=3');
    expect(stdout).not.toContain('Hook script count: 3');
    expect(stdout).toContain('VALIDATION_STATUS: FAIL');
  });

  test('a wrong count only in README_ko.md also fails', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    writeFileSync(join(root, 'README_ko.md'), '4개의 라이프사이클 훅 스크립트\n');

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain('README_ko.md:1: hook script count=4, actual=3');
    } finally {
      writeFileSync(join(root, 'README_ko.md'), '');
    }
  });

  test('a missing document fails the run (B-22)', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    for (const file of ['README_ko.md', 'docs/index.md']) {
      rmSync(join(root, file));
      try {
        const { exitCode, stdout } = run();
        expect(exitCode).toBe(1);
        expect(stdout).toContain(`❌ ${file}: document is missing`);
      } finally {
        writeFileSync(join(root, file), '');
      }
    }
  });

  test('a stale command row fails the run; a known one is only reported', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const template = join(root, 'templates', 'CLAUDE.md.en');

    try {
      writeFileSync(template, '| Command | Description |\n| `/gone` | x |\n');
      const unlisted = run();
      expect(unlisted.stdout).toContain('❌ templates/CLAUDE.md.en:2: /gone is no command');
      expect(unlisted.stdout).toContain('VALIDATION_STATUS: FAIL');
      expect(unlisted.exitCode).toBe(1);

      const log = spyOn(console, 'log').mockImplementation(() => {});
      try {
        const passed = printStaleCommands(validateCommandTables(root), findMissingDocuments(root), [
          { file: 'templates/CLAUDE.md.en', command: 'gone', defect: 'D8', fixedBy: 'A14' },
        ]);
        expect(log).toHaveBeenCalledWith(
          '⚠️ templates/CLAUDE.md.en:2: /gone is no command of a skill that users can call (known, see KNOWN_STALE_COMMANDS)'
        );
        expect(passed).toBe(true);
      } finally {
        log.mockRestore();
      }
    } finally {
      writeFileSync(template, '# Template\n');
    }
  });

  test('a stale diagram count fails the run and is named with file:line', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const diagrams = join(root, 'assets', 'diagrams');
    mkdirSync(diagrams, { recursive: true });
    writeFileSync(join(diagrams, 'x.svg'), '<svg>\n<text>4 hook scripts</text>\n</svg>\n');

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain('assets/diagrams/x.svg:2 (text): hooks count=4, actual=3');
      expect(stdout).toContain('VALIDATION_STATUS: FAIL');
    } finally {
      rmSync(join(root, 'assets'), { recursive: true, force: true });
    }
  });

  test('a comment delivered from a CLAUDE.md template fails the run', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const template = join(root, 'templates', 'CLAUDE.md.ko');
    writeFileSync(template, '# Template<!-- c -->\n');

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain('templates/CLAUDE.md.ko: stray HTML comment marker');
      expect(stdout).toContain('VALIDATION_STATUS: FAIL');
    } finally {
      writeFileSync(template, '# Template\n');
    }
  });

  test('a description over the cap fails the run and names file, length and cap', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const skillDir = join(root, '.claude', 'skills', 'long-one');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), `---\ndescription: ${'a'.repeat(151)}\n---\n`);

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain('.claude/skills/long-one/SKILL.md: 151 chars > 150 cap');
      expect(stdout).toContain('skills 152 chars across 2 files');
      expect(stdout).toContain('VALIDATION_STATUS: FAIL');
    } finally {
      rmSync(skillDir, { recursive: true, force: true });
    }
  });

  test('an agent description over the cap fails the run', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const agents = join(root, '.claude', 'agents');
    mkdirSync(agents, { recursive: true });
    writeFileSync(join(agents, 'long-agent.md'), `---\ndescription: ${'a'.repeat(151)}\n---\n`);

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain('.claude/agents/long-agent.md: 151 chars > 150 cap');
      expect(stdout).toContain('agents 151 chars across 1 files');
      expect(stdout).toContain('VALIDATION_STATUS: FAIL');
    } finally {
      rmSync(agents, { recursive: true, force: true });
    }
  });

  test('a developer-specific path in a deployed tree fails the run', () => {
    writeFileSync(join(root, 'README.md'), 'ships 3 lifecycle hook scripts\n');
    const script = join(root, 'templates', '.claude', 'hooks', 'scripts', 'a.sh');
    writeFileSync(script, 'BASE="$HOME/.claude/projects/-Users-alice-work-repo"\n');

    try {
      const { exitCode, stdout } = run();

      expect(exitCode).toBe(1);
      expect(stdout).toContain(
        'templates/.claude/hooks/scripts/a.sh:1: developer-specific path "-Users-alice-"'
      );
      expect(stdout).toContain('VALIDATION_STATUS: FAIL');
    } finally {
      writeFileSync(script, '');
    }
  });
});

// ---------------------------------------------------------------------------
// Inventory sentences and command tables (#2148)
// ---------------------------------------------------------------------------

describe('validateInventoryClaims', () => {
  const claims: InventoryClaims = {
    file: 'x.md',
    patterns: [
      /ships (?<agents>\d+) agents, (?<skills>\d+) skills/,
      /^## Catalog \((?<skills>\d+)\)/m,
    ],
  };

  test('passes on matching counts and ignores numbers outside the listed sentences', () => {
    const text =
      'It ships 49 agents, 115 skills.\n\n## Catalog (115)\n\nExample: 2 agents, 3 skills\n';
    expect(validateInventoryClaims(claims, text, SVG_STATS)).toEqual([]);
  });

  test('reports every wrong count, including a second sentence of the same field', () => {
    const text = 'It ships 48 agents, 115 skills.\n\n## Catalog (114)\n';
    expect(validateInventoryClaims(claims, text, SVG_STATS)).toEqual([
      { file: 'x.md', field: 'agents', documented: 48, actual: 49 },
      { file: 'x.md', field: 'skills', documented: 114, actual: 115 },
    ]);
  });

  test('every inventory sentence is found in its document of this repository', () => {
    const absent = INVENTORY_CLAIMS.flatMap(({ file, patterns }) => {
      const text = readFileSync(join(REPO_ROOT, file), 'utf-8');
      return patterns.filter((p) => !p.test(text)).map((p) => `${file}: ${p.source}`);
    });
    expect(absent).toEqual([]);
  });

  test('validateAdditionalDocFiles reads the listed documents (repository state)', async () => {
    const stats = await collectImplementationStats();
    expect(await validateAdditionalDocFiles(stats)).toEqual([]);

    const oneMore = { ...stats, skill_count: stats.skill_count + 1 };
    const files = (await validateAdditionalDocFiles(oneMore)).map((m) => m.file);
    for (const { file, patterns } of INVENTORY_CLAIMS) {
      if (patterns.some((p) => p.source.includes('<skills>'))) expect(files).toContain(file);
    }
  });
});

describe('command tables', () => {
  let skillsDir: string;

  beforeAll(() => {
    skillsDir = mkdtempSync(join(tmpdir(), 'validate-docs-commands-'));
    for (const [folder, meta] of [
      ['pipeline', ''],
      ['omcustom-web', 'name: omcustom:web\n'],
      ['wiki', 'name: omcustom:wiki\nuser-invocable: true\n'],
      ['playwright-compress', 'name: playwright-compress\nuser-invocable: false\n'],
    ]) {
      mkdirSync(join(skillsDir, folder), { recursive: true });
      writeFileSync(join(skillsDir, folder, 'SKILL.md'), `---\n${meta}---\ntext\n`);
    }
    mkdirSync(join(skillsDir, 'no-skill-file'));
  });

  afterAll(() => {
    rmSync(skillsDir, { recursive: true, force: true });
  });

  test('lists folder and name of each skill, without the ones closed to users', () => {
    expect([...listUserCommands(skillsDir)].sort()).toEqual(
      ['omcustom-web', 'omcustom:web', 'omcustom:wiki', 'pipeline', 'wiki'].sort()
    );
    expect(listUserCommands(join(skillsDir, 'gone')).size).toBe(0);
  });

  test('accepts plain, indented, prefixed and argument rows of existing skills', () => {
    const table = [
      '  | `/pipeline` | x |',
      '| `/pipeline resume [name]` | x |',
      '| `/omcustom:web` | x |',
      '| `/omcustom:wiki` | x |',
      'prose `/gone` is no table row',
    ].join('\n');
    expect(findStaleCommands('d.md', table, listUserCommands(skillsDir))).toEqual([]);
  });

  test('reports rows that users cannot call, with file and line (B-22)', () => {
    const rows = [
      '| `/gone` | x |',
      '| `/omcustom:old <arg>` | x |',
      '  | `/indented` | x |',
      '| `/playwright-compress` | closed to users |',
      '| `/web` | the folder is omcustom-web |',
      '| `/omcustom:pipeline` | the name has no prefix |',
    ];
    const stale = findStaleCommands('d.md', rows.join('\n'), listUserCommands(skillsDir));
    expect(stale.map((hit) => `${hit.file}:${hit.line} ${hit.command}`)).toEqual([
      'd.md:1 gone',
      'd.md:2 omcustom:old',
      'd.md:3 indented',
      'd.md:4 playwright-compress',
      'd.md:5 web',
      'd.md:6 omcustom:pipeline',
    ]);
  });

  test('every document that is checked exists, and a missing one is reported (B-22)', () => {
    expect(findMissingDocuments(REPO_ROOT)).toEqual([]);
    const missing = findMissingDocuments(skillsDir);
    for (const file of [...COMMAND_TABLE_FILES, 'templates/README.md', 'wiki/index.yaml']) {
      expect(missing).toContain(file);
    }
  });

  test('the known stale commands still exist, and there are no others', () => {
    const key = (c: { file: string; command: string }): string => `${c.file} /${c.command}`;
    expect(validateCommandTables(REPO_ROOT).map(key).sort()).toEqual(
      KNOWN_STALE_COMMANDS.map(key).sort()
    );
  });
});

// ---------------------------------------------------------------------------
// Diagram count claims (#2072)
// ---------------------------------------------------------------------------

const SVG_STATS: ImplementationStats = {
  agent_count: 49,
  agent_names: [],
  skill_count: 115,
  skill_names: [],
  rule_count: 23,
  rule_must_count: 14,
  rule_should_count: 8,
  rule_may_count: 1,
  guide_count: 56,
  hook_count: 46,
  context_count: 7,
};

const found = (svg: string): [string, string, number][] =>
  extractSvgCountClaims('x.svg', svg).map((c) => [c.source, c.field, c.found]);

describe('extractSvgTexts', () => {
  test('reads text, title and aria-label, strips tspans and decodes entities', () => {
    const svg = [
      '<svg aria-label="A &amp; B">',
      '<title>&lt;x&gt; &#52;&#x39; agents</title>',
      '<text x="1">',
      '  <tspan x="1">115</tspan>',
      '  <tspan x="1">skills</tspan>',
      '</text>',
      "<g aria-label='single &quot;quoted&quot;'/>",
      '</svg>',
    ].join('\n');

    expect(extractSvgTexts(svg)).toEqual([
      { source: 'title', line: 2, text: '<x> 49 agents' },
      { source: 'text', line: 3, text: '115 skills' },
      { source: 'aria-label', line: 1, text: 'A & B' },
      { source: 'aria-label', line: 7, text: 'single "quoted"' },
    ]);
  });

  test('ignores comments, styles, self-closing text and other elements and attributes', () => {
    const svg = [
      '<!-- <text>50 agents</text> -->',
      '<style>.a::after { content: "<text>50 agents</text>"; }</style>',
      '<text x="1"/>',
      '<desc>50 agents</desc>',
      '<g data-node-label="50 agents"></g>',
      '<text>ok</text>',
    ].join('\n');

    expect(extractSvgTexts(svg)).toEqual([{ source: 'text', line: 6, text: 'ok' }]);
  });
});

describe('extractSvgCountClaims', () => {
  test('reads every field, and every match rather than the first', () => {
    const svg =
      '<text>49 agents, 50 agents, Subagents (49 definitions), 115 skills, 23 governance rules</text>' +
      '<text>MUST 14 · SHOULD 8 · MAY 1 · 56 guides · 46 hook scripts</text>';

    expect(found(svg)).toEqual([
      ['text', 'agents', 49],
      ['text', 'agents', 50],
      ['text', 'agents', 49],
      ['text', 'skills', 115],
      ['text', 'rules', 23],
      ['text', 'rules-must', 14],
      ['text', 'rules-should', 8],
      ['text', 'rules-may', 1],
      ['text', 'guides', 56],
      ['text', 'hooks', 46],
    ]);
  });

  test.each([
    'v2.0.39',
    'v2.0.39 agents',
    'R017',
    'R017 rules',
    '#2072 agents',
    '1,049 agents',
    '3-7 rules',
    '4 routing skills',
    'Routing skills (4)',
    'Dev specialists (20)',
    '10 declare context: fork',
    'mgr-sauron (R017) verify',
    '56 guideline',
  ])('does not read a total count from %p', (text) => {
    expect(found(`<text>${text}</text>`)).toEqual([]);
  });
});

describe('validateSvgCountClaims', () => {
  test.each([
    ['text', '<text>50 agents</text>'],
    ['title', '<title>Build artifacts · 50 agents</title>'],
    ['aria-label', '<g aria-label="Focus Build artifacts, 50 agents"/>'],
  ])('a planted "50 agents" in %s fails', (source, svg) => {
    expect(validateSvgCountClaims('x.svg', svg, SVG_STATS)).toEqual([
      { file: 'x.svg', line: 1, source, field: 'agents', found: 50, actual: 49 } as never,
    ]);
  });

  test('matching counts pass', () => {
    const svg =
      '<title>49 agents · 115 skills · 23 rules · 56 guides · 46 hook scripts</title>' +
      '<text>MUST 14 · SHOULD 8 · MAY 1</text>';

    expect(validateSvgCountClaims('x.svg', svg, SVG_STATS)).toEqual([]);
  });

  test('a stale priority breakdown and hook count are reported', () => {
    const svg = '<text>MUST 13 · SHOULD 9 · MAY 2 · 44 hook scripts</text>';

    expect(
      validateSvgCountClaims('x.svg', svg, SVG_STATS).map((m) => [m.field, m.found, m.actual])
    ).toEqual([
      ['rules-must', 13, 14],
      ['rules-should', 9, 8],
      ['rules-may', 2, 1],
      ['hooks', 44, 46],
    ]);
  });
});

// The 20 independent inputs of the v2.0.43 cross-model verification (#2072), with the
// number of mismatches each must produce. Inputs described there only by category are
// written out here.
describe('validateSvgCountClaims: cross-model inputs', () => {
  const stats: ImplementationStats = {
    ...SVG_STATS,
    agent_count: 49,
    skill_count: 3,
    rule_count: 4,
    rule_must_count: 2,
    rule_should_count: 1,
    rule_may_count: 1,
    guide_count: 2,
    hook_count: 6,
  };
  const text = (body: string): string => `<text>${body}</text>`;

  test.each<[number, string, number]>([
    [1, '<svg aria-label="50 agents"><title>50 agents</title><text>50 agents</text></svg>', 3],
    [2, text('49 agents · 3 skills · 4 rules · MUST 2 · SHOULD 1 · MAY 1 · 2 guides'), 0],
    [3, text('v2.0.39 agents · #2072 skills · 3-7 rules · 4 routing skills'), 0],
    [
      4,
      '<text><tspan>50</tspan> <tspan>agents</tspan></text><text>4&#32;skills</text>' +
        '<text><tspan>5</tspan><tspan> rules</tspan></text>',
      3,
    ],
    [5, text('2 hook scripts / 49 agents / 50 agents'), 2],
    [6, text('Subagents (48 definitions) MUST 8 · SHOULD 1 · MAY 1'), 2],
    [7, '<!-- <text>50 agents</text> --><style>a::after { content: "50 agents" }</style>', 0],
    [8, text('#2072 hook scripts'), 0],
    [9, text('3-7 hook scripts'), 0],
    [10, text('9 hooks'), 1],
    [11, text('<![CDATA[50 agents]]>'), 1],
    [12, '<text aria-label="50 agents"></text>', 1],
    [13, '<title>50 agents</title>', 1],
    [14, text('50 agents'), 1],
    [15, '<svg aria-label="50 agents"></svg>', 1],
    [16, text('4 rules · 3 skills · 2 guides'), 0],
    [17, text('49 agents · 6 hook scripts'), 0],
    [18, text('8&#x20;guides'), 1],
    [19, text('2 hooks · 2 hook scripts'), 2],
    [20, text('Hooks (42)'), 1],
  ])('input %i: %s', (_n, svg, expected) => {
    expect(validateSvgCountClaims('repro.svg', svg, stats)).toHaveLength(expected);
  });
});

describe('extractSvgCountClaims: boundaries and hook wording', () => {
  const nouns = ['agents', 'skills', 'rules', 'guides', 'hooks', 'hook scripts', '개 훅 스크립트'];

  test.each([
    '#2072',
    '3-7',
    '3–7',
    '3~7',
    '3 - 7',
    '3—7',
    '3 to 7',
    '3 TO 7',
    'v2',
    '2.0',
    '1,042',
  ])('rejects %p before every noun', (number) => {
    for (const noun of nouns) {
      expect(found(`<text>${number} ${noun}</text>`)).toEqual([]);
    }
  });

  test.each([
    'MUST 3-5',
    'SHOULD #8',
    'MAY 1.5',
    'Subagents (3-7 definitions)',
    'Hooks (3-7)',
    'Hooks (#42)',
    '8 hook events',
    '1 hook per event',
    '2 hooks.json files',
    '3 hard-block hooks',
    'Stop hooks (3)',
    'add 2 to 6 agents',
  ])('does not read a count from %p', (value) => {
    expect(found(`<text>${value}</text>`)).toEqual([]);
  });

  test.each([
    '46 hooks',
    'Hooks (46)',
    'Focus Hooks (46), Enforcement',
    'Enforcement · Hooks (46)',
    '46개의 라이프사이클 훅 스크립트',
    '훅 셸 스크립트 (46개)',
  ])('reads a hook-script count from %p', (value) => {
    expect(found(`<text>${value}</text>`)).toEqual([['text', 'hooks', 46]]);
  });

  test.each([
    ['49agents', 'agents', 49],
    ['MUST 14.', 'rules-must', 14],
    ['Enforcement—46 hook scripts', 'hooks', 46],
    ['v2.0.43 — 46 hooks', 'hooks', 46],
  ])('still reads %p', (value, field, count) => {
    expect(found(`<text>${value}</text>`)).toEqual([['text', field, count]]);
  });
});

describe('extractSvgTexts: CDATA', () => {
  test('reads CDATA content literally, next to ordinary content', () => {
    const svg = [
      '<text><![CDATA[50 <agents> & "x" &amp;]]> · 3&#32;skills</text>',
      '<title><![CDATA[<!-- 2',
      'guides -->]]></title>',
      '<!-- <![CDATA[ --><text>after</text>',
      '<text><![CDATA[ aria-label="9 agents" ]]></text>',
    ].join('\n');

    expect(extractSvgTexts(svg)).toEqual([
      { source: 'text', line: 1, text: '50 <agents> & "x" &amp; · 3 skills' },
      { source: 'title', line: 2, text: '<!-- 2 guides -->' },
      { source: 'text', line: 4, text: 'after' },
      { source: 'text', line: 5, text: 'aria-label="9 agents"' },
    ]);
  });
});

describe('validateSvgDiagrams', () => {
  test('a missing directory yields no mismatch', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'validate-docs-svg-'));
    try {
      expect(await validateSvgDiagrams(SVG_STATS, empty)).toEqual([]);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });

  test('the real diagrams state the real counts and the check is not vacuous', async () => {
    const stats = await collectImplementationStats();
    const dir = join(REPO_ROOT, 'assets', 'diagrams');
    const claims = readdirSync(dir)
      .filter((name) => name.endsWith('.svg'))
      .flatMap((name) => extractSvgCountClaims(name, readFileSync(join(dir, name), 'utf8')));

    expect(claims.length).toBeGreaterThanOrEqual(30);
    expect([...new Set(claims.map((c) => c.field))].sort()).toEqual([
      'agents',
      'guides',
      'hooks',
      'rules',
      'rules-may',
      'rules-must',
      'rules-should',
      'skills',
    ]);
    expect([...new Set(claims.map((c) => c.source))].sort()).toEqual([
      'aria-label',
      'text',
      'title',
    ]);
    expect(await validateSvgDiagrams(stats, REPO_ROOT)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Developer-specific paths in deployed trees (#2085)
// ---------------------------------------------------------------------------

describe('findDeveloperPaths', () => {
  const matches = (content: string, file = 'templates/x.md'): string[] =>
    findDeveloperPaths(file, content).map((h) => h.match);

  test.each([
    [`\${HOME}/.claude/projects/-Users-alice-workspace-repo/s.jsonl`, '-Users-alice-'],
    ['BASE=-home-bob-src-repo', '-home-bob-'],
    ['cwd: /Users/alice/workspace', '/Users/alice'],
    ['"cwd":"/home/bob"', '/home/bob'],
    ['file:///Users/carol.d/x', '/Users/carol.d'],
  ])('reports %p', (content, expected) => {
    expect(matches(content)).toEqual([expected]);
  });

  test.each([
    '/Users/you/workspace/projects/repo',
    '/home/runner/work',
    '-Users-user-workspace-repo',
    '-Users-<name>-workspace',
    `/Users/$USER/x and /home/\${USER}/x`,
    'tmp/fake-home-dir-probe',
    'https://example.com/home/docs and ./home/page and src/home/index.ts',
    '~/.claude/projects',
  ])('does not report %p', (content) => {
    expect(matches(content)).toEqual([]);
  });

  test('reports every hit with its line number', () => {
    expect(findDeveloperPaths('templates/x.md', 'a\n/Users/alice /home/bob')).toEqual([
      { file: 'templates/x.md', line: 2, match: '/Users/alice' },
      { file: 'templates/x.md', line: 2, match: '/home/bob' },
    ]);
  });

  test('an allowlist entry covers only its own file and name', () => {
    const [{ file, name }] = DEVELOPER_PATH_ALLOWLIST;

    expect(matches(`/Users/${name}/project`, file)).toEqual([]);
    expect(matches(`/Users/${name}/project`, 'templates/other.md')).toEqual([`/Users/${name}`]);
    expect(matches('/Users/alice/project', file)).toEqual(['/Users/alice']);
  });

  test('every allowlist entry still matches its file (no stale entry)', () => {
    for (const { file, name } of DEVELOPER_PATH_ALLOWLIST) {
      expect(readFileSync(join(REPO_ROOT, file), 'utf8')).toContain(`/Users/${name}`);
    }
  });
});

describe('validateDeployedDeveloperPaths', () => {
  let base: string;

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'validate-docs-deployed-'));
    for (const dir of ['.claude', 'templates', 'packages']) {
      mkdirSync(join(base, dir), { recursive: true });
    }
    initFixtureRepo(base);
    writeFileSync(join(base, '.gitignore'), 'local.json\n');
    writeFileSync(join(base, '.claude', 'hook.sh'), 'x=-Users-alice-repo\n');
    writeFileSync(join(base, '.claude', 'local.json'), '/Users/alice\n');
    writeFileSync(join(base, 'templates', 'ok.md'), '/Users/you/x\n');
    writeFileSync(join(base, 'templates', 'blob.bin'), '\0/Users/alice\n');
    symlinkSync('/home/bob/target', join(base, 'templates', 'link'));
    writeFileSync(join(base, 'packages', 'fixture.ts'), '/Users/alice\n');
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  test('reports deployed text files and link targets; skips ignored, binary and other trees', () => {
    expect(validateDeployedDeveloperPaths(base).map((h) => [h.file, h.match])).toEqual([
      ['.claude/hook.sh', '-Users-alice-'],
      ['templates/link', '/home/bob'],
    ]);
  });

  test('throws outside a git repository instead of passing', () => {
    const plain = mkdtempSync(join(tmpdir(), 'validate-docs-nogit-'));
    try {
      expect(() => validateDeployedDeveloperPaths(plain)).toThrow();
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  test('the real deployed trees are scanned and hold no developer-specific path', () => {
    expect(listDeployedFiles(REPO_ROOT).length).toBeGreaterThan(500);
    expect(validateDeployedDeveloperPaths(REPO_ROOT)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Description cap (#2078)
// ---------------------------------------------------------------------------

describe('measureDescriptionBudget', () => {
  const measure = (frontmatter: string) =>
    measureDescriptionBudget([
      { kind: 'skill', file: 's/SKILL.md', content: `---\n${frontmatter}\n---\nbody\n` },
    ]);
  const atCap = 'a'.repeat(DESCRIPTION_MAX_LENGTH);

  test('the cap is 150 and a value exactly at it passes', () => {
    expect(DESCRIPTION_MAX_LENGTH).toBe(150);

    const result = measure(`description: ${atCap}`);

    expect(result.errors).toEqual([]);
    expect(result.totals.skill).toEqual({ count: 1, length: 150 });
  });

  test('one character over the cap fails and names file, length and cap', () => {
    const result = measure(`description: ${atCap}a`);

    expect(result.errors).toEqual(['Description too long: s/SKILL.md: 151 chars > 150 cap']);
  });

  test('a quoted value is measured without its quotes and escapes', () => {
    expect(measure(`description: "${atCap}"`).errors).toEqual([]);
    expect(measure(`description: '${'a'.repeat(149)}'''`).totals.skill.length).toBe(150);
    expect(measure(`description: "${atCap}a"`).errors).toHaveLength(1);
  });

  test('folded and block values count by their parsed value', () => {
    const half = 'a'.repeat(75);
    // 75 + 1 (the fold becomes a space) + 75 = 151
    const folded = measure(`description: >\n  ${half}\n  ${half}`);
    const block = measure(`description: |-\n  ${half}\n  ${'a'.repeat(74)}`);

    expect(folded.errors).toEqual(['Description too long: s/SKILL.md: 151 chars > 150 cap']);
    expect(block.errors).toEqual([]);
    expect(block.totals.skill.length).toBe(150);
  });

  test('length is counted in code points', () => {
    expect(measure(`description: ${'\u{1F600}'.repeat(150)}`).errors).toEqual([]);
  });

  test('unreadable frontmatter and a non-string description are errors', () => {
    expect(measure('description: a: b').errors[0]).toContain('invalid YAML frontmatter');
    expect(measure('description: [a, b]').errors).toEqual([
      'Description unreadable: s/SKILL.md: description is not a string',
    ]);
  });

  test('BOM and blanks after a delimiter do not hide an over-long description', () => {
    const long = `description: ${atCap}a`;
    const variants = [
      `--- \n${long}\n---\nbody\n`,
      `---\t\n${long}\n--- \t\nbody\n`,
      `\uFEFF---\n${long}\n---\nbody\n`,
      `\uFEFF--- \r\n${long}\r\n---`,
    ];

    for (const content of variants) {
      const result = measureDescriptionBudget([{ kind: 'agent', file: 'a.md', content }]);
      expect(result.errors).toEqual(['Description too long: a.md: 151 chars > 150 cap']);
    }
  });

  test('every file yields a measured description or an error', () => {
    const unmeasurable = [
      '',
      'no frontmatter\n',
      '\n---\ndescription: abc\n---\n',
      ' ---\ndescription: abc\n---\n',
      '----\ndescription: abc\n---\n',
      '---\rdescription: abc\r---\r',
      '---\ndescription: abc\n',
      '---\n---\n',
      '---\nname: b\n---\n',
      '---\njust text\n---\n',
      '---\ndescription:\n---\n',
      '---\ndescription: "  "\n---\n',
    ];

    for (const content of unmeasurable) {
      const result = measureDescriptionBudget([{ kind: 'skill', file: 'f', content }]);
      expect(result.totals.skill.count).toBe(0);
      expect(result.errors).toHaveLength(1);
      expect(result.errors[0]).toStartWith('Description unreadable: f: ');
    }
  });

  test('totals are kept per kind', () => {
    const result = measureDescriptionBudget([
      { kind: 'agent', file: 'a.md', content: '---\ndescription: abc\n---\n' },
      { kind: 'skill', file: 'b/SKILL.md', content: '---\ndescription: ab\n---\n' },
    ]);

    expect(result.totals).toEqual({
      agent: { count: 1, length: 3 },
      skill: { count: 1, length: 2 },
    });
    expect(result.errors).toEqual([]);
  });

  test('measures every agent and skill file of this repository (non-vacuity)', () => {
    const agents = readdirSync(join(REPO_ROOT, '.claude', 'agents')).filter((name) =>
      name.endsWith('.md')
    );
    const skills = readdirSync(join(REPO_ROOT, '.claude', 'skills')).filter((name) =>
      existsSync(join(REPO_ROOT, '.claude', 'skills', name, 'SKILL.md'))
    );

    const result = measureDescriptionBudget(collectDescriptionFiles(REPO_ROOT));

    expect(agents.length).toBeGreaterThan(0);
    expect(skills.length).toBeGreaterThan(0);
    expect(result.errors).toEqual([]);
    expect(result.totals.agent.count).toBe(agents.length);
    expect(result.totals.skill.count).toBe(skills.length);
  });
});
