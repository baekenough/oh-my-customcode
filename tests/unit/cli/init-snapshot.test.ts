import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InitOptions } from '../../../src/cli/init.js';
import { installFromSnapshot } from '../../../src/core/snapshot.js';
import { initI18n } from '../../../src/i18n/index.js';

describe('installFromSnapshot', () => {
  let targetDir: string;
  let snapshotDir: string;

  beforeEach(async () => {
    targetDir = await mkdtemp(join(tmpdir(), 'omcustom-snapshot-target-'));
    snapshotDir = await mkdtemp(join(tmpdir(), 'omcustom-snapshot-src-'));
  });

  afterEach(async () => {
    await rm(targetDir, { recursive: true, force: true });
    await rm(snapshotDir, { recursive: true, force: true });
  });

  async function createMinimalSnapshot(dir: string): Promise<void> {
    const claudeDir = join(dir, '.claude');
    await mkdir(join(claudeDir, 'agents'), { recursive: true });
    await mkdir(join(claudeDir, 'rules'), { recursive: true });
    await writeFile(join(claudeDir, 'agents', 'sample-agent.md'), '# sample-agent\n');
    await writeFile(join(claudeDir, 'rules', 'MUST-sample.md'), '# Sample Rule\n');
  }

  it.skipIf(process.getuid?.() === 0)(
    'stops before the first write on a config that cannot be written, like init and update',
    async () => {
      await initI18n('en');
      await createMinimalSnapshot(snapshotDir);
      const config = join(targetDir, '.omcustomrc.json');
      await writeFile(config, '{"version": "1.0.0"}');
      await chmod(config, 0o444);

      const result = await installFromSnapshot(targetDir, snapshotDir, {});

      expect(result.failed).toBe(true);
      expect(result.errors?.[0]).toContain(`Cannot write ${config}`);
      expect(await readdir(targetDir)).toEqual(['.omcustomrc.json']);

      await chmod(config, 0o644);
      expect((await installFromSnapshot(targetDir, snapshotDir, {})).success).toBe(true);
    }
  );

  describe('success cases', () => {
    it('succeeds with a valid snapshot', async () => {
      await createMinimalSnapshot(snapshotDir);

      const options: InitOptions = {};
      const result = await installFromSnapshot(targetDir, snapshotDir, options);

      expect(result.success).toBe(true);
      expect(result.message).toContain(snapshotDir);
    });

    it('copies .claude/ directory from snapshot', async () => {
      await createMinimalSnapshot(snapshotDir);

      await installFromSnapshot(targetDir, snapshotDir, {});

      const agentPath = join(targetDir, '.claude', 'agents', 'sample-agent.md');
      const agentStat = await stat(agentPath);
      expect(agentStat.isFile()).toBe(true);

      const content = await readFile(agentPath, 'utf-8');
      expect(content).toContain('sample-agent');
    });

    it('copies guides/ if present in snapshot', async () => {
      await createMinimalSnapshot(snapshotDir);
      const guidesDir = join(snapshotDir, 'guides');
      await mkdir(join(guidesDir, 'typescript'), { recursive: true });
      await writeFile(join(guidesDir, 'typescript', 'README.md'), '# TypeScript Guide\n');

      await installFromSnapshot(targetDir, snapshotDir, {});

      const guideFile = join(targetDir, 'guides', 'typescript', 'README.md');
      const guideStat = await stat(guideFile);
      expect(guideStat.isFile()).toBe(true);
    });

    it('does not create guides/ in target when snapshot has none', async () => {
      await createMinimalSnapshot(snapshotDir);

      await installFromSnapshot(targetDir, snapshotDir, {});

      const guidesDir = join(targetDir, 'guides');
      let guidesExist = false;
      try {
        await stat(guidesDir);
        guidesExist = true;
      } catch {
        guidesExist = false;
      }
      expect(guidesExist).toBe(false);
    });

    it('copies CLAUDE.md if present in snapshot', async () => {
      await createMinimalSnapshot(snapshotDir);
      await writeFile(join(snapshotDir, 'CLAUDE.md'), '# Team CLAUDE.md\n');

      await installFromSnapshot(targetDir, snapshotDir, {});

      const entryFile = join(targetDir, 'CLAUDE.md');
      const content = await readFile(entryFile, 'utf-8');
      expect(content).toContain('Team CLAUDE.md');
    });

    it('does not create CLAUDE.md in target when snapshot has none', async () => {
      await createMinimalSnapshot(snapshotDir);
      // No CLAUDE.md in snapshot

      await installFromSnapshot(targetDir, snapshotDir, {});

      let entryExists = false;
      try {
        await stat(join(targetDir, 'CLAUDE.md'));
        entryExists = true;
      } catch {
        entryExists = false;
      }
      expect(entryExists).toBe(false);
    });
  });

  describe('failure cases', () => {
    it('fails with non-existent snapshot path', async () => {
      const nonExistentPath = join(tmpdir(), `does-not-exist-omcustom-${Date.now()}`);
      const options: InitOptions = {};
      const result = await installFromSnapshot(targetDir, nonExistentPath, options);

      expect(result.success).toBe(false);
      expect(result.errors).toBeDefined();
      expect(result.errors?.[0]).toContain('Snapshot path not found');
      expect(result.errors?.[0]).toContain(nonExistentPath);
    });

    it('fails when snapshot directory is missing .claude/', async () => {
      // snapshotDir exists but has no .claude/ subdirectory
      await writeFile(join(snapshotDir, 'README.md'), '# Some project\n');

      const result = await installFromSnapshot(targetDir, snapshotDir, {});

      expect(result.success).toBe(false);
      expect(result.errors).toBeDefined();
      expect(result.errors?.[0]).toContain('Invalid snapshot');
      expect(result.errors?.[0]).toContain('.claude');
    });
  });

  describe('backup behavior', () => {
    it.each([
      ['an existing installation', true],
      ['guides and an entry doc without .claude/', false],
    ])('backs up what it overwrites outside .claude/: %s', async (_name, installed) => {
      for (const dir of ['.claude', 'guides/own']) {
        await mkdir(join(snapshotDir, dir), { recursive: true });
      }
      await writeFile(join(snapshotDir, 'guides/own/README.md'), 'from the snapshot\n');
      await writeFile(join(snapshotDir, 'CLAUDE.md'), 'from the snapshot\n');
      if (installed) await mkdir(join(targetDir, '.claude'), { recursive: true });
      await mkdir(join(targetDir, 'guides/own'), { recursive: true });
      await writeFile(join(targetDir, 'guides/own/README.md'), 'my guide\n');
      await writeFile(join(targetDir, 'CLAUDE.md'), 'my entry doc\n');

      expect((await installFromSnapshot(targetDir, snapshotDir, {})).success).toBe(true);

      const folder = (await readdir(targetDir)).find((e) => e.startsWith('.claude-backup-')) ?? '';
      expect(await readFile(join(targetDir, folder, 'guides/own/README.md'), 'utf-8')).toBe(
        'my guide\n'
      );
      expect(await readFile(join(targetDir, folder, 'CLAUDE.md.backup'), 'utf-8')).toBe(
        'my entry doc\n'
      );
    });

    it('keeps every original when paths under .claude/ match paths outside it', async () => {
      // Each pair would share one path in a single backup folder
      const originals = [
        '.claude/guides/agent-eval/README.md',
        'guides/agent-eval/README.md',
        '.claude/CLAUDE.md.backup',
        'CLAUDE.md',
        '.claude/CLAUDE.md',
        'guides/agent-eval/CLAUDE.md',
        'guides/agent-eval/CLAUDE.md.backup',
      ];
      for (const [root, who] of [
        [targetDir, 'mine'],
        [snapshotDir, 'theirs'],
      ]) {
        for (const path of originals) {
          await mkdir(join(root, path, '..'), { recursive: true });
          await writeFile(join(root, path), `${who}: ${path}\n`);
        }
      }

      expect((await installFromSnapshot(targetDir, snapshotDir, {})).success).toBe(true);

      const found: string[] = [];
      async function collect(directory: string): Promise<void> {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
          const path = join(directory, entry.name);
          if (entry.isDirectory()) await collect(path);
          else found.push(await readFile(path, 'utf-8'));
        }
      }
      await collect(targetDir);
      for (const path of originals) expect(found).toContain(`mine: ${path}\n`);
    });

    it.each([
      {},
      { force: true },
    ])('saves what it replaces and leaves the rest of .claude/ alone, with options %p', async (options) => {
      await createMinimalSnapshot(snapshotDir);
      const agents = join(targetDir, '.claude', 'agents');
      await mkdir(agents, { recursive: true });
      await writeFile(join(agents, 'old-agent.md'), '# Old Agent\n');
      await writeFile(join(agents, 'sample-agent.md'), '# My version\n');

      expect((await installFromSnapshot(targetDir, snapshotDir, options)).success).toBe(true);

      const folder = (await readdir(targetDir)).find((e) => e.startsWith('.claude-backup-')) ?? '';
      const saved = join(targetDir, folder, 'claude', 'agents');
      expect(await readdir(saved)).toEqual(['sample-agent.md']);
      expect(await readFile(join(saved, 'sample-agent.md'), 'utf-8')).toBe('# My version\n');
      expect(await readFile(join(agents, 'old-agent.md'), 'utf-8')).toBe('# Old Agent\n');
    });
  });

  describe('error catch behavior (lines 134-141)', () => {
    it('returns failure result when cp throws during installation (Error instance)', async () => {
      await createMinimalSnapshot(snapshotDir);

      // Place a regular file at the destination path where cp expects to write a directory.
      // cp(src_dir, dest_file, { recursive: true }) fails with EEXIST/ENOTDIR on all platforms,
      // which triggers the outer catch block (lines 134-141).
      await writeFile(join(targetDir, '.claude'), 'not-a-directory');

      const result = await installFromSnapshot(targetDir, snapshotDir, {});

      expect(result.success).toBe(false);
      // i18next is not initialized in tests — message will be undefined (i18n.t returns undefined)
      // We only verify the error structure, not the i18n message string.
      expect(result.errors).toBeDefined();
      expect(result.errors).toHaveLength(1);
      // The error message should be a non-empty string from the Error instance
      expect(typeof result.errors?.[0]).toBe('string');
      expect((result.errors?.[0] ?? '').length).toBeGreaterThan(0);
    });
  });
});
