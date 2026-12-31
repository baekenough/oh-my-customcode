import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reportProjectUpdateResult } from '../../../src/cli/update.js';
import { getDefaultConfig, saveConfig } from '../../../src/core/config.js';
import { getProviderLayout } from '../../../src/core/layout.js';
import { update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { fileExists, resolveTemplatePath } from '../../../src/utils/fs.js';
import { backupFolders, contentsBelow, lab, useLossLab } from '../../helpers/loss-lab.js';

describe('updateEntryDoc via update()', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-entry-doc-test-'));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  async function createConfig(overrides?: Record<string, unknown>): Promise<void> {
    const config = getDefaultConfig();
    config.version = '0.1.0';
    config.installedAt = '2025-01-01T00:00:00Z';
    if (overrides) {
      Object.assign(config, overrides);
    }
    await saveConfig(tempDir, config);
  }

  // Test 1: merge mode - existing file with markers
  it('should merge entry doc preserving custom sections', async () => {
    await createConfig();
    const layout = getProviderLayout();

    // Set up directory structure
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    // Check if entry template exists
    const templateName = `${layout.entryFile.replace('.md', '')}.md.en`;
    const templatePath = resolveTemplatePath(templateName);
    const templateExists = await fileExists(templatePath);

    if (!templateExists) {
      // Skip test if no template available (CI environment)
      return;
    }

    // Create existing entry file with custom content + managed section
    const entryPath = join(tempDir, layout.entryFile);
    await writeFile(
      entryPath,
      'My custom intro\n<!-- omcustom:start -->\nOld template content\n<!-- omcustom:end -->\nMy custom outro'
    );

    // Run update without specifying components (triggers updateEntryDoc)
    const result = await update({
      targetDir: tempDir,
      force: false,
    });

    expect(result.success).toBe(true);

    // Verify entry doc was updated
    const content = await readFile(entryPath, 'utf-8');
    // Custom sections should be preserved
    expect(content).toContain('My custom intro');
    expect(content).toContain('My custom outro');
    // Managed section should be replaced with new template
    expect(content).toContain('<!-- omcustom:start -->');
    expect(content).toContain('<!-- omcustom:end -->');
    // Old content should be gone
    expect(content).not.toContain('Old template content');
  });

  // Test 2: force mode - overwrite with backup
  it('should force overwrite entry doc with backup', async () => {
    await createConfig();
    const layout = getProviderLayout();
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    const templateName = `${layout.entryFile.replace('.md', '')}.md.en`;
    const templatePath = resolveTemplatePath(templateName);
    if (!(await fileExists(templatePath))) {
      return;
    }

    const entryPath = join(tempDir, layout.entryFile);
    await writeFile(entryPath, 'Original content before force update');

    const result = await update({
      targetDir: tempDir,
      force: true,
    });

    expect(result.success).toBe(true);

    // Verify content was overwritten (not merged)
    const content = await readFile(entryPath, 'utf-8');
    expect(content).not.toContain('Original content before force update');
  });

  // Test 3: new file creation - wrap in markers
  it('should create entry doc with markers when it does not exist', async () => {
    await createConfig();
    const layout = getProviderLayout();
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    const templateName = `${layout.entryFile.replace('.md', '')}.md.en`;
    const templatePath = resolveTemplatePath(templateName);
    if (!(await fileExists(templatePath))) {
      return;
    }

    const entryPath = join(tempDir, layout.entryFile);
    // Don't create entry file - it should be created

    const result = await update({
      targetDir: tempDir,
      force: false,
    });

    expect(result.success).toBe(true);

    // Verify file was created with markers
    expect(await fileExists(entryPath)).toBe(true);
    const content = await readFile(entryPath, 'utf-8');
    expect(content).toContain('<!-- omcustom:start -->');
    expect(content).toContain('<!-- omcustom:end -->');
  });

  // Test 4: dry-run must not modify entry doc
  it('should NOT modify entry doc during dry-run', async () => {
    await createConfig();
    const layout = getProviderLayout();
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    const templateName = `${layout.entryFile.replace('.md', '')}.md.en`;
    const templatePath = resolveTemplatePath(templateName);
    if (!(await fileExists(templatePath))) {
      return;
    }

    const entryPath = join(tempDir, layout.entryFile);
    const originalContent = 'This content must NOT be modified during dry-run';
    await writeFile(entryPath, originalContent);

    const result = await update({
      targetDir: tempDir,
      force: true,
      dryRun: true,
    });

    expect(result.success).toBe(true);

    // Entry doc must remain unchanged during dry-run
    const content = await readFile(entryPath, 'utf-8');
    expect(content).toBe(originalContent);
  });

  // Test 5: dry-run must not update config version
  it('should NOT update config during dry-run', async () => {
    await createConfig({ version: '0.1.0' });
    const layout = getProviderLayout();
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    // Capture config content before dry-run
    const configPath = join(tempDir, '.omcustomrc.json');
    const contentBefore = await readFile(configPath, 'utf-8');
    const configBefore = JSON.parse(contentBefore);

    const result = await update({
      targetDir: tempDir,
      force: true,
      dryRun: true,
    });

    expect(result.success).toBe(true);

    // Config version must remain unchanged during dry-run
    const contentAfter = await readFile(configPath, 'utf-8');
    const configAfter = JSON.parse(contentAfter);
    expect(configAfter.version).toBe(configBefore.version);
    expect(configAfter.version).toBe('0.1.0');
  });

  // Test 6: updateEntryDoc not called when specific components requested
  it('should not update entry doc when specific components are requested', async () => {
    await createConfig();
    const layout = getProviderLayout();
    await mkdir(join(tempDir, layout.rootDir), { recursive: true });

    const entryPath = join(tempDir, layout.entryFile);
    const originalContent = 'This should not change';
    await writeFile(entryPath, originalContent);

    const result = await update({
      targetDir: tempDir,
      components: ['rules'],
    });

    expect(result.success).toBe(true);

    // Entry doc should not be modified when specific components are listed
    const content = await readFile(entryPath, 'utf-8');
    expect(content).toBe(originalContent);
  });
});

describe('a CLAUDE.md that update cannot or need not merge', () => {
  useLossLab();

  const START = '<!-- omcustom:start -->';
  const END = '<!-- omcustom:end -->';
  const DOC = 'CLAUDE.md';
  const read = (project: string): Promise<string> => readFile(join(project, DOC), 'utf-8');
  const said = (lines: string): string => i18n.t('entryDocUnclear', { lines });

  it.each([
    ['two regions', (doc: string) => `${START}\nMY TEXT\n${END}\n${doc}`],
    ['a lone start marker', (doc: string) => doc.replace(END, 'MY TEXT')],
    ['a lone end marker', (doc: string) => doc.replace(START, 'MY TEXT')],
    ['a block without an end', (doc: string) => doc.replace(START, `${START}\n~~~\nMY TEXT`)],
  ])('with %s stays as it is, and every run says so', async (_name, change) => {
    const project = await lab.project('installed');
    await lab.update()(project);
    const broken = change((await read(project)).replaceAll('\n', '\r\n'));
    await writeFile(join(project, DOC), broken);
    const before = await contentsBelow(project);

    // `force` replaces a document as well, but not one in which nobody can tell whose text is whose
    const forced = { force: true };
    for (const options of [{}, forced, { dryRun: true }, { ...forced, dryRun: true }]) {
      const { failure, output } = await lab.update(options)(project);
      expect(failure).toBeNull();
      expect(output.filter((line) => line.startsWith('CLAUDE.md was not updated'))).toHaveLength(1);
      expect(await contentsBelow(project)).toEqual(before);
    }
  });

  it.each([
    {},
    { force: true },
  ])('that gets unclear during the run is left alone and named (%j)', async (options) => {
    const project = await lab.project('older');
    const unclear = `${START}\nMINE\n`;
    const original = fsp.readFile;
    let isDone = false;
    const spy = spyOn(fsp, 'readFile').mockImplementation((async (
      path: string,
      ...rest: never[]
    ) => {
      const content = await original(path, ...rest);
      // After the first look at it, long before it is written
      if (path === join(project, DOC) && !isDone) {
        isDone = true;
        await writeFile(path, unclear);
      }
      return content;
    }) as typeof fsp.readFile);
    const { output } = await lab
      .update(options)(project)
      .finally(() => spy.mockRestore());
    expect(await read(project)).toBe(unclear);
    expect(output).toContain(said('1'));
  });

  it('names the lines, and for --all the folder to run the command in', async () => {
    const project = await lab.project('installed');
    await writeFile(join(project, DOC), `mine\n${END}\n\nmine\n${START}\n`);

    const { output } = await lab.run(project, async () => {
      const result = await update({ targetDir: project, batch: true });
      expect(result.unclearEntryDoc).toEqual([2, 5]);
      reportProjectUpdateResult({ name: 'p', version: null, path: project }, result, '9.9.9');
    });

    const command = "'omcustom update'";
    expect(said('2, 5')).toContain(command);
    expect(output).toContain(said('2, 5').replace(command, `'cd ${project} && omcustom update'`));
  });

  it('once it has one region again, a plain update merges it and keeps the text around it', async () => {
    const project = await lab.project('installed');
    const shipped = await read(project);
    await writeFile(join(project, DOC), `# Mine\n${START}\nold\n${END}\n${START}\nMine too\n`);
    await lab.update()(project);
    await writeFile(join(project, DOC), `# Mine\n${START}\nold\n${END}\nMine too\n`);

    const { failure, output } = await lab.update()(project);

    expect(failure).toBeNull();
    expect(await read(project)).toBe(`# Mine\n${shipped}\nMine too\n`);
    expect(output.join('\n')).not.toContain('was not updated');
  });

  it.each([{}, { force: true }])('every replaced one is in the backup (%j)', async (options) => {
    const project = await lab.project('installed');
    const mine = Buffer.concat([
      Buffer.from(`# Mine\n${START}\nold\n${END}\n`),
      // Not UTF-8: a merge cannot carry it over
      Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    ]);
    await writeFile(join(project, DOC), mine);

    const { failure, output } = await lab.update(options)(project);

    expect(failure).toBeNull();
    const [folder = ''] = await backupFolders(project);
    const kept = await readFile(join(project, folder, 'retired/CLAUDE.md.backup'));
    expect(kept.equals(mine)).toBe(true);
    expect(output).toContain(`  - ${DOC} -> CLAUDE.md.backup`);
  });
});
