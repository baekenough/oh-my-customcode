import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFrontmatter } from '../../../packages/serve/src/lib/server/frontmatter.js';
import {
  buildSkillMarkdown,
  parseSkillNaturalLanguage,
} from '../../../packages/serve/src/lib/server/skill-generator.js';

const generate = (input: string) => {
  const skill = parseSkillNaturalLanguage(input);
  return { skill, ...parseFrontmatter(buildSkillMarkdown(skill)) };
};

describe('generated skills are no forks (R006, R010)', () => {
  const REQUESTS = [
    'Routing of support requests to experts',
    'Orchestration of several experts',
    'Run the nightly pipeline',
    'Release workflow for the team',
    'Coordination of a multi-agent review',
    'Delegate or dispatch the work',
    '요청을 전문가에게 라우팅하고 위임',
    '배포 파이프라인 워크플로우 오케스트레이션',
    'Best practices for React components',
  ];

  for (const request of REQUESTS) {
    it(`"${request}" gets only name, description and scope`, () => {
      const { skill, frontmatter } = generate(request);
      expect(Object.keys(frontmatter)).toEqual(['name', 'description', 'scope']);
      expect(skill.contextFork).toBe(false);
    });
  }

  it('still names and describes a routing skill as one', () => {
    const { frontmatter, body } = generate('Tickets routing');
    expect(frontmatter.name).toBe('tickets-routing');
    expect(body).toContain('- When routing tasks to specialized agents');
  });
});

describe('generated frontmatter follows R006', () => {
  const DESCRIPTIONS = [
    'Review Go code',
    'Review: check types',
    'Check C # interop',
    '[draft] Kafka review',
    '"Quoted" Redis helper',
    '- Tune eviction',
    'true',
    `Review ${'long words '.repeat(12)}`,
  ];

  for (const input of DESCRIPTIONS) {
    it(`keeps the description of "${input.slice(0, 30)}"`, () => {
      const { skill, frontmatter } = generate(input);
      expect(frontmatter.description).toBe(skill.description);
      expect(String(frontmatter.name)).toMatch(/^[a-z][a-z0-9-]*[a-z0-9]$/);
      expect(['core', 'harness', 'package']).toContain(String(frontmatter.scope));
    });
  }
});

describe('the page that creates a skill', () => {
  const page = readFileSync(
    join(import.meta.dir, '../../../packages/serve/src/routes/skills/create/+page.svelte'),
    'utf8'
  );

  it('describes the fork option as R006 does', () => {
    expect(page).toContain('self-contained skills that need no conversation and start no agents');
    expect(page).not.toMatch(/routing \/ orchestration|spawn multiple agents/);
  });
});
