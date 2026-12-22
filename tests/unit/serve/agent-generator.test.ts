import { describe, expect, it } from 'bun:test';
import {
  buildAgentMarkdown,
  parseNaturalLanguage,
  sanitizeName,
} from '../../../packages/serve/src/lib/server/agent-generator.js';

const FAMILIES = ['opus', 'sonnet'] as const;

/** Every spelling of a dotted version the generator recognises, e.g. for ('opus', 5, 6). */
function spellings(family: string, major: number, minor: number): string[] {
  return [
    `claude-${family}-${major}-${minor}`,
    `${family} ${major}.${minor}`,
    `${family}-${major}-${minor}`,
    `${family}${major}.${minor}`,
    `${family}-${major}.${minor}`,
  ];
}

describe('parseNaturalLanguage model inference', () => {
  for (const family of FAMILIES) {
    for (const minor of [6, 5]) {
      const expected = `claude-${family}-5-${minor}`;

      for (const spelling of spellings(family, 5, minor)) {
        it(`maps "${spelling}" to ${expected}`, () => {
          expect(parseNaturalLanguage(`Rust helper on ${spelling}`).model).toBe(expected);
        });
      }
    }

    for (const spelling of [`claude-${family}-5`, `${family} 5`, `${family}-5`, `${family}5`]) {
      it(`keeps "${spelling}" on claude-${family}-5`, () => {
        expect(parseNaturalLanguage(`Rust helper on ${spelling}`).model).toBe(`claude-${family}-5`);
      });
    }
  }

  it('matches model names case-insensitively', () => {
    expect(parseNaturalLanguage('Rust helper on Opus 5.6').model).toBe('claude-opus-5-6');
    expect(parseNaturalLanguage('Rust helper on Sonnet 5.5').model).toBe('claude-sonnet-5-5');
  });

  it('prefers an explicit Sonnet version over keywords that imply opus or haiku', () => {
    expect(parseNaturalLanguage('complex reasoning on sonnet 5.6').model).toBe('claude-sonnet-5-6');
    expect(parseNaturalLanguage('quick search on sonnet 5.5').model).toBe('claude-sonnet-5-5');
  });

  it('emits a bare alias when no version is named', () => {
    expect(parseNaturalLanguage('Rust helper on opus').model).toBe('opus');
    expect(parseNaturalLanguage('Rust helper on haiku').model).toBe('haiku');
    expect(parseNaturalLanguage('Rust helper').model).toBe('sonnet');
  });
});

describe('agent markdown', () => {
  it('writes the inferred model ID to the frontmatter', () => {
    const markdown = buildAgentMarkdown(parseNaturalLanguage('Redis cache helper on opus 5.6'));

    expect(markdown).toContain('\nmodel: claude-opus-5-6\n');
    expect(markdown).toContain('\nname: db-redis-expert\n');
  });

  it('lists bullet capabilities and skills when present', () => {
    const agent = parseNaturalLanguage('Redis cache helper\n- Tune eviction');
    const markdown = buildAgentMarkdown({ ...agent, skills: ['redis-best-practices'] });

    expect(markdown).toContain('## Capabilities\n\n- Tune eviction\n');
    expect(markdown).toContain('\nskills:\n  - redis-best-practices\n');
  });

  it('sanitizes names to kebab-case', () => {
    expect(sanitizeName('My Agent!!')).toBe('my-agent');
  });
});
