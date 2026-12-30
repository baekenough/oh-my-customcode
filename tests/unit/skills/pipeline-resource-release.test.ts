import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// The "Standard delegation-prompt block" of auto-dev.yaml carries the resource
// release duty (R009) into every delegation of the pipeline, in all four copies.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const COPIES = [
  '.claude/skills/pipeline/workflows/auto-dev.yaml',
  'templates/.claude/skills/pipeline/workflows/auto-dev.yaml',
  'workflows/auto-dev.yaml',
  'templates/workflows/auto-dev.yaml',
];

describe('standard delegation-prompt block: resource release', () => {
  test.each(COPIES)('%s carries the resource item inside the block', (rel) => {
    const text = readFileSync(resolve(REPO_ROOT, rel), 'utf8');
    const start = text.indexOf('- Standard delegation-prompt block');
    const item = text.indexOf('자원 항목(R009):');
    const next = text.indexOf('## Local CI-mimic verification');
    expect(start).toBeGreaterThan(-1);
    expect(item).toBeGreaterThan(start);
    expect(next).toBeGreaterThan(item);
    const body = text.slice(item, text.indexOf('추가 표준 항목', item)).replace(/\s+/g, ' ');
    for (const part of [
      '`nice`는 안 되면 빼고 계속',
      '한 번에 한 프로세스',
      '관련 시험만',
      'CPU 부하',
      '반납한 것을 보고',
    ]) {
      expect(body).toContain(part);
    }
  });
});
