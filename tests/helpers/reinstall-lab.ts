/** Projects with everything that `init` has to bring back or leave alone, and how to compare them. */

import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { put, sha256 } from './loss-lab.js';

export const LOCAL = '.claude/settings.local.json';
export const SHARED = '.claude/settings.json';
export const AGORA = '.claude/skills/agora';
export const MARKER = '.omcustom-init-unfinished.json';

export const hook = (...commands: string[]) => ({
  hooks: { Stop: [{ hooks: commands.map((command) => ({ type: 'command', command })) }] },
});

/** What differs between two runs of the same command */
export const withoutTimes = (path: string, content: string): string =>
  /^\.omcustom(rc|\.lock)\.json$/.test(path)
    ? content.replace(/"(installedAt|lastUpdated|generatedAt|updatedAt)": "[^"]*"/g, '"$1": ""')
    : content;

/** Every file, folder and link of the project with its mode and content, without the backups. */
export async function stateOf(project: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const name of await readdir(join(project, dir))) {
      const path = dir === '' ? name : `${dir}/${name}`;
      if (/^\.(claude|omcustom)-backup-/.test(path)) continue;
      const full = join(project, path);
      const { mode, ...stats } = await lstat(full).then((at) => ({
        mode: (at.mode & 0o777).toString(8),
        isLink: at.isSymbolicLink(),
        isFolder: at.isDirectory(),
      }));
      if (stats.isLink) found.push(`${path} -> ${await readlink(full)}`);
      else if (stats.isFolder) {
        found.push(`${path}/ ${mode}`);
        await walk(path);
      } else {
        const content = withoutTimes(path, await readFile(full, 'latin1'));
        found.push(`${path} ${mode} ${sha256(content)}`);
      }
    }
  };
  await walk('');
  return found.sort();
}

/** Own files that a hook calls, agent memory, a private config and settings outside `.claude`. */
export async function addOwnFiles(project: string): Promise<void> {
  await put(project, `${AGORA}/SKILL.md`, 'MY AGORA\n');
  await put(project, `${AGORA}/run.sh`, 'bash "$(dirname "$0")/lib/more.sh"\n');
  await put(project, `${AGORA}/lib/more.sh`, 'echo MORE\n');
  await put(project, `${AGORA}/CLAUDE.md`, 'MY NESTED NOTES\n');
  await chmod(join(project, AGORA, 'run.sh'), 0o755);
  await symlink('lib/more.sh', join(project, AGORA, 'alias.sh'));
  await put(project, '.claude/agent-memory/x/MEMORY.md', 'MY MEMORY\n');
  await chmod(join(project, '.claude/agent-memory/x/MEMORY.md'), 0o600);
  await put(project, 'guides/mine/README.md', 'MY GUIDE\n');
  await put(project, LOCAL, JSON.stringify({ ...hook(`bash ${AGORA}/run.sh`), mine: 12 }));
  await put(project, 'config/s.json', JSON.stringify({ env: { MINE: '1' } }));
  await unlink(join(project, SHARED)).catch(() => undefined);
  await symlink('../config/s.json', join(project, SHARED));
  await chmod(join(project, '.omcustomrc.json'), 0o600);
  const doc = join(project, 'CLAUDE.md');
  await writeFile(doc, `# MINE\n${await readFile(doc, 'utf-8')}`);
}

/** The same installation behind links: `.claude`, `guides` with a `CLAUDE.md`, and `CLAUDE.md`. */
export async function linkFolders(project: string): Promise<void> {
  await mkdir(join(project, 'real'));
  await rename(join(project, '.claude'), join(project, 'real/claude'));
  await symlink('real/claude', join(project, '.claude'));
  // Leads to the same file as before
  await unlink(join(project, SHARED));
  await symlink('../../config/s.json', join(project, SHARED));
  const outside = join(dirname(project), 'guides-outside');
  await rename(join(project, 'guides'), outside);
  await writeFile(join(outside, 'CLAUDE.md'), 'OUTSIDE NOTES\n');
  await symlink(outside, join(project, 'guides'));
  await rename(join(project, 'CLAUDE.md'), join(project, 'real/doc.md'));
  await symlink('real/doc.md', join(project, 'CLAUDE.md'));
}
