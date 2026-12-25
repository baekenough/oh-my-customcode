/**
 * Puts every shipped file in place, as an up-to-date install holds them, for tests of `update` runs
 * that have nothing to copy. A recorded version alone does not make a component current (#2127).
 *
 * Whatever the test already wrote stays: existing files are not overwritten and existing lockfile
 * entries win.
 */

import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { wrapInManagedMarkers } from '../../src/core/entry-merger.js';
import { injectGitWorkflowSection } from '../../src/core/git-workflow.js';
import { getComponentPath } from '../../src/core/layout.js';
import { generateLockfileForDir, readLockfile, writeLockfile } from '../../src/core/lockfile.js';
import {
  countSkillDirectories,
  listSkippedPackageSkills,
  withDeployedSkillCount,
} from '../../src/core/scope-filter.js';
import { fileExists, resolveTemplatePath } from '../../src/utils/fs.js';

const COMPONENTS = ['rules', 'agents', 'skills', 'guides', 'hooks', 'contexts'] as const;
const ROOT_FILES = [
  'statusline.sh',
  'install-hooks.sh',
  'uninstall-hooks.sh',
  'schemas/tool-inputs.json',
];

/**
 * Write the entry doc as an update would now. It states the number of skill directories, so call
 * this again after adding one.
 */
export async function writeShippedEntryDoc(project: string): Promise<void> {
  const template = await readFile(resolveTemplatePath('CLAUDE.md.en'), 'utf-8');
  const content = withDeployedSkillCount(
    injectGitWorkflowSection(template, project, 'en'),
    await countSkillDirectories(join(project, '.claude', 'skills'))
  );
  await writeFile(join(project, 'CLAUDE.md'), wrapInManagedMarkers(content));
}

export async function installShippedFiles(project: string): Promise<void> {
  for (const component of COMPONENTS) {
    const componentPath = getComponentPath(component);
    const src = resolveTemplatePath(componentPath);
    const dest = join(project, componentPath);
    const skipped = component === 'skills' ? await listSkippedPackageSkills(src, dest) : [];
    await cp(src, dest, {
      recursive: true,
      force: false,
      filter: (path) => !skipped.includes(relative(src, path).split(sep)[0] ?? ''),
    });
  }

  for (const file of ROOT_FILES) {
    const target = join(project, '.claude', file);
    if (await fileExists(target)) continue;
    await mkdir(dirname(target), { recursive: true });
    await cp(resolveTemplatePath(join('.claude', file)), target);
  }

  if (!(await fileExists(join(project, 'CLAUDE.md')))) await writeShippedEntryDoc(project);

  const shipped = await generateLockfileForDir(project);
  const existing = await readLockfile(project);
  await writeLockfile(
    project,
    existing === null ? shipped : { ...existing, files: { ...shipped.files, ...existing.files } }
  );
}
