import { describe, expect, test } from 'bun:test';
import { AUTO_DEV_TREES, readAutoDev } from '../../helpers/auto-dev.js';

// The "Standard delegation-prompt block" of auto-dev carries the resource
// release duty (R009) into every delegation of the pipeline, in both copies.

describe('standard delegation-prompt block: resource release', () => {
  test.each([...AUTO_DEV_TREES])('%s carries the resource item inside the block', (rel) => {
    const text = readAutoDev(rel);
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
