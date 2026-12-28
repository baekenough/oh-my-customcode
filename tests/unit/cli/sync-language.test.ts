/**
 * Every line that `omcustom sync` writes itself comes in the chosen language; the English lines are
 * pinned byte for byte. The core is stubbed with spyOn, restored after each test.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { Command } from 'commander';
import { syncCommand } from '../../../src/cli/sync.js';
import type { SyncCheckResult } from '../../../src/core/sync.js';
import * as syncCore from '../../../src/core/sync.js';
import { i18n, initI18n } from '../../../src/i18n/index.js';
import type { SupportedLanguage } from '../../../src/i18n/types.js';

const spies: Array<{ mockRestore: () => void }> = [];

afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});
// The language is shared with the other test files of the process
afterAll(async () => {
  await initI18n('en');
});

/** What one run prints, one entry per console call, and the codes it exits with. */
async function run(...args: string[]): Promise<{ out: string[]; err: string[]; codes: unknown[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const codes: unknown[] = [];
  spies.push(spyOn(console, 'log').mockImplementation((...p) => void out.push(p.join(' '))));
  spies.push(spyOn(console, 'error').mockImplementation((...p) => void err.push(p.join(' '))));
  spies.push(
    spyOn(process, 'exit').mockImplementation(((code?: number) => {
      codes.push(code);
      throw new Error('exit');
    }) as never)
  );
  const program = new Command().exitOverride();
  syncCommand(program);
  await program.parseAsync(['node', 'omcustom', 'sync', ...args]).catch((error: Error) => {
    if (error.message !== 'exit') throw error;
  });
  return { out, err, codes };
}

const exported = (success: boolean, exportPath = '/snap'): void => {
  spies.push(
    spyOn(syncCore, 'exportSnapshot').mockResolvedValue({
      success,
      exportPath,
      fileCount: success ? 3 : 0,
    })
  );
};

const checked = (result: Partial<SyncCheckResult>): void => {
  spies.push(
    spyOn(syncCore, 'syncCheck').mockResolvedValue({
      inSync: true,
      added: [],
      removed: [],
      modified: [],
      unchanged: 0,
      referenceVersion: '1.2.3',
      currentVersion: '1.2.3',
      totalTracked: 0,
      ...result,
    })
  );
};

// A name that looks like the syntax of the translations and of String.replace stays as it is
const ODD = 'a {{path}} $t(cli.sync.summary) $& $$.md';
const DRIFT = {
  inSync: false,
  unchanged: 1,
  modified: [ODD],
  removed: ['r.md'],
  added: ['n.md'],
};

interface Lines {
  exported: string[];
  noClaude: string;
  drift: string[];
  inSync: string[];
  external: string;
  failed: string;
  noLockfile: string;
  options: string[];
}

const EXPECTED: Record<SupportedLanguage, Lines> = {
  en: {
    exported: [
      '\nSnapshot exported: /snap (3 files)',
      'Team members can install with: omcustom init --from-snapshot /snap',
    ],
    noClaude: '\nExport failed — no .claude/ directory found in current project.',
    drift: [
      '\nSync check — comparing against lockfile (v1.2.3)\n',
      '  ✓ 1 files in sync',
      '  ⚠ 1 files modified since install:',
      `    modified: ${ODD}`,
      '  ✗ 1 files removed:',
      '    removed: r.md',
      '  + 1 files added (not in lockfile):',
      '    added: n.md',
      '\nSummary: 1 unchanged, 1 modified, 1 removed, 1 added',
    ],
    inSync: [
      '\nSync check — comparing against external snapshot at /ref\n',
      '  ✓ 7 files in sync',
      '\nSummary: 7 unchanged, 0 modified, 0 removed, 0 added',
    ],
    external: '/ref',
    failed: '\nSync check failed: why',
    noLockfile: '\nNo lockfile found. Run omcustom init first.',
    options: [
      'Compare current state against lockfile (default behavior)',
      'Compare against an external snapshot instead of the lockfile',
      'Export current .claude/ state as a reusable snapshot',
    ],
  },
  ko: {
    exported: [
      '\n스냅샷을 내보냈습니다: /snap (파일 3개)',
      '팀원은 다음 명령으로 설치할 수 있습니다: omcustom init --from-snapshot /snap',
    ],
    noClaude: '\n내보내기에 실패했습니다. 현재 프로젝트에 .claude/ 디렉토리가 없습니다.',
    drift: [
      '\n동기화 확인 — 비교 대상: lockfile (v1.2.3)\n',
      '  ✓ 1개 파일이 일치합니다',
      '  ⚠ 설치 이후 수정된 파일 1개:',
      `    수정: ${ODD}`,
      '  ✗ 삭제된 파일 1개:',
      '    삭제: r.md',
      '  + 추가된 파일 1개 (lockfile에 없음):',
      '    추가: n.md',
      '\n요약: 일치 1개, 수정 1개, 삭제 1개, 추가 1개',
    ],
    inSync: [
      '\n동기화 확인 — 비교 대상: 외부 스냅샷 /ref\n',
      '  ✓ 7개 파일이 일치합니다',
      '\n요약: 일치 7개, 수정 0개, 삭제 0개, 추가 0개',
    ],
    external: '/ref',
    failed: '\n동기화 확인에 실패했습니다: why',
    noLockfile: '\nlockfile을 찾을 수 없습니다. 먼저 omcustom init을 실행하십시오.',
    options: [
      '현재 상태를 lockfile과 비교합니다 (기본 동작)',
      'lockfile 대신 외부 스냅샷과 비교합니다',
      '현재 .claude/ 상태를 재사용할 수 있는 스냅샷으로 내보냅니다',
    ],
  },
};

describe.each(['en', 'ko'] as const)('omcustom sync in %s', (language) => {
  const lines = EXPECTED[language];
  beforeAll(async () => {
    await initI18n(language);
  });

  it('a finished export', async () => {
    exported(true);
    expect(await run('--export', 'snap')).toEqual({ out: lines.exported, err: [], codes: [] });
  });

  it('keeps a folder named {{count}} distinct from the file count', async () => {
    const path = '/{{count}}';
    exported(true, path);
    expect(await run('--export', path)).toEqual({
      out: lines.exported.map((line) => line.replace('/snap', () => path)),
      err: [],
      codes: [],
    });
  });

  it('nothing to export', async () => {
    exported(false);
    expect(await run('--export', 'snap')).toEqual({ out: [], err: [lines.noClaude], codes: [1] });
  });

  it('a drift of every kind', async () => {
    checked(DRIFT);
    expect(await run()).toEqual({ out: lines.drift, err: [], codes: [1] });
  });

  // The same text in both languages, so only the lookup shows that it is translated
  it('looks up the name of the lockfile', async () => {
    const lookup = spyOn(i18n, 't');
    spies.push(lookup);
    checked({});
    await run();
    expect(lookup).toHaveBeenCalledWith('cli.sync.labelLockfile', { version: '1.2.3' });
  });

  it('in sync with an external snapshot', async () => {
    checked({ unchanged: 7 });
    expect(await run('--reference', lines.external)).toEqual({
      out: lines.inSync,
      err: [],
      codes: [],
    });
  });

  it('a comparison that could not be made', async () => {
    checked({ inSync: false, error: 'why' });
    expect(await run()).toEqual({ out: [], err: [lines.failed], codes: [1] });
  });

  it('no lockfile', async () => {
    checked({ inSync: false, referenceVersion: null });
    expect(await run()).toEqual({ out: [], err: [lines.noLockfile], codes: [1] });
  });

  it('the help of the options', () => {
    const program = new Command();
    syncCommand(program);
    const options = program.commands[0]?.options ?? [];
    expect(options.slice(0, 3).map(({ description }) => description)).toEqual(lines.options);
  });
});
