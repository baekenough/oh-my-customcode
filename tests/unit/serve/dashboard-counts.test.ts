/** serve: the dashboard shows the same numbers as the lists of agents, skills, guides and rules. */
import { afterAll, beforeAll, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const ROUTES = join(import.meta.dir, '../../../packages/serve/src/routes');

// The last file of each kind belongs to no list.
const FILES = [
  '.claude/agents/a.md',
  '.claude/agents/souls/a.soul.md',
  '.claude/skills/b/SKILL.md',
  '.claude/skills/c/SKILL.md',
  '.claude/skills/no-skill/notes.md',
  'guides/d/README.md',
  'guides/e/first.md',
  'guides/f/page.html',
  'guides/index.yaml',
  '.claude/rules/MUST-g.md',
  '.claude/rules/MAY-h.md',
  '.claude/rules/index.yaml',
];

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'dashboard-counts-'));
  for (const file of FILES) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), 'text');
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

it('counts what the lists show', () => {
  // In a child process whose HOME is the test folder: the dashboard also reads the ledger.
  const script = `
    const load = async (route) =>
      (await import(process.argv[1] + route + '/+page.server.ts')).load({
        parent: async () => ({ root: process.cwd(), selectedProject: null })
      });
    const { projectDetail: d } = await load('');
    const shown = [d.agentCount, d.skillCount, d.guideCount, d.ruleCount];
    const listed = [];
    for (const kind of ['agents', 'skills', 'guides', 'rules']) {
      listed.push((await load('/' + kind))[kind].length);
    }
    console.log(JSON.stringify({ shown, listed }));
  `;
  const result = spawnSync(process.execPath, ['-e', script, ROUTES], {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, USERPROFILE: root, OMCUSTOM_STATE_DIR: root },
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(result.stderr).toBe('');
  expect(JSON.parse(result.stdout)).toEqual({ shown: [1, 2, 3, 2], listed: [1, 2, 3, 2] });
});
