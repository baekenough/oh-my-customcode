/**
 * The audit log became opt-in in v2.0.51. `omcustom update` says so once, to those it takes the log
 * from: the update that crosses that version, with a log on disk and nothing that keeps it on.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { printAuditLogNotice } from '../../../src/cli/hook-report.js';
import { printUpdateResults, reportProjectUpdateResult } from '../../../src/cli/update.js';
import type { UpdateResult } from '../../../src/core/updater.js';
import { initI18n } from '../../../src/i18n/index.js';

const NOTICE = {
  en: 'The audit log (~/.claude/audit.jsonl) is now off by default, so no new entries are added. Set OMCUSTOM_AUDIT_LOG=1 to keep recording. Existing log files are left as they are.',
  ko: '감사 로그(~/.claude/audit.jsonl)는 이제 기본으로 꺼져 있어 새 기록이 추가되지 않습니다. 계속 기록하려면 OMCUSTOM_AUDIT_LOG=1을 설정하십시오. 기존 로그 파일은 그대로 둡니다.',
};

function result(overrides: Partial<UpdateResult> = {}): UpdateResult {
  return {
    success: true,
    updatedComponents: ['rules', 'hooks'],
    skippedComponents: [],
    preservedFiles: [],
    backedUpPaths: [],
    previousVersion: '2.0.50',
    newVersion: '2.0.51',
    warnings: [],
    syncedRootFiles: [],
    removedDeprecatedFiles: [],
    namespaceSynced: [],
    ...overrides,
  };
}

describe('update: the audit log is off now', () => {
  let home: string;
  let logSpy: ReturnType<typeof spyOn>;
  const saved = { HOME: process.env.HOME, OMCUSTOM_AUDIT_LOG: process.env.OMCUSTOM_AUDIT_LOG };

  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), 'omcustom-audit-notice-'));
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'audit.jsonl'), '{"old":1}\n');
    process.env.HOME = home;
    delete process.env.OMCUSTOM_AUDIT_LOG;
    await initI18n('en');
    logSpy = spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    logSpy.mockRestore();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(home, { recursive: true, force: true });
    await initI18n('en');
  });

  const notices = (): string[] =>
    logSpy.mock.calls
      .map((call: unknown[]) => String(call[0]))
      .filter((line: string) => /audit/.test(line));

  it.each(['en', 'ko'] as const)('is said in %s, and the log stays as it is', async (language) => {
    await initI18n(language);
    printUpdateResults(result());
    expect(notices()).toEqual([NOTICE[language]]);
    expect(readdirSync(join(home, '.claude'))).toEqual(['audit.jsonl']);
    expect(readFileSync(join(home, '.claude', 'audit.jsonl'), 'utf-8')).toBe('{"old":1}\n');
  });

  it.each(['0.148.0', 'v2.0.50', '2.0.9'])('is said when %s is updated', (previousVersion) => {
    printAuditLogNotice([result({ previousVersion })]);
    expect(notices()).toHaveLength(1);
  });

  it.each([
    ['the version was already 2.0.51', { previousVersion: '2.0.51' }],
    ['the version was newer', { previousVersion: '2.1.0' }],
    ['the previous version is not known', { previousVersion: '' }],
    ['the hooks were left out', { updatedComponents: ['rules'] }],
    ['the hooks failed', { failedComponents: ['hooks'] }],
    ['the update failed', { success: false }],
    ['it is a dry run', { dryRun: true }],
  ] as Array<[string, Partial<UpdateResult>]>)('is not said when %s', (_label, overrides) => {
    printAuditLogNotice([result(overrides)]);
    expect(notices()).toEqual([]);
  });

  it.each([
    '1',
    'on',
  ])('is not said with OMCUSTOM_AUDIT_LOG=%s, which keeps the log on', (value) => {
    process.env.OMCUSTOM_AUDIT_LOG = value;
    printAuditLogNotice([result()]);
    expect(notices()).toEqual([]);
  });

  it('is said with a value that does not turn the log on', () => {
    process.env.OMCUSTOM_AUDIT_LOG = 'true';
    printAuditLogNotice([result()]);
    expect(notices()).toHaveLength(1);
  });

  it('is not said without a log', () => {
    rmSync(join(home, '.claude', 'audit.jsonl'));
    printAuditLogNotice([result()]);
    expect(notices()).toEqual([]);
  });

  it('is said once for all projects of `--all`, not with each of them', () => {
    const project = { name: 'p', version: '2.0.50', path: '/p' };
    reportProjectUpdateResult(project, result(), '2.0.51');
    expect(notices()).toEqual([]);
    printAuditLogNotice([result({ previousVersion: '2.0.51' }), result(), result()]);
    expect(notices()).toHaveLength(1);
  });
});
