/**
 * v2.0.51 to the current templates (#2148). CI has no history. Plant the old files relevant
 * to this change on a real install, with their shipped hashes, before making any user edits.
 * The fixture is gzip of { installPath: text } from git show 4fd83c12:templates/<installPath>,
 * checked against that release's .omcustom.lock.json. No checkout or download at test time.
 */
import { beforeAll, expect, it } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { cp, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkOrphans } from '../../src/cli/doctor.js';
import { loadConfig, saveConfig } from '../../src/core/config.js';
import { readLockfile } from '../../src/core/lockfile.js';
import { findBrokenSkillReferences } from '../../src/core/skill-references.js';
import { resolveTemplatePath } from '../../src/utils/fs.js';
import { fingerprint, run, text } from '../helpers/dry-run-plan.js';
import { putLockfile } from '../helpers/lockfile-file.js';
import { contentsBelow, lab, put, sha256, useLossLab } from '../helpers/loss-lab.js';

useLossLab();

const RETIRED = [
  'action-validator',
  'dag-orchestration',
  'harness-synthesizer',
  'kotlin-best-practices',
  'model-escalation',
  'multi-model-verification',
  'omcustom-loop',
  'pipeline-architecture-patterns',
  'pipeline-guards',
  'playwright-compress',
  'postgres-best-practices',
  'pr-auto-improve',
  'pre-generation-arch-check',
  'react-best-practices',
  'reasoning-sandwich',
  'redis-best-practices',
  'task-decomposition',
  'vercel-deploy',
  'worker-reviewer-pipeline',
];
const MOVED = [
  'harness-eval',
  'help',
  'instinct-extractor',
  'optimize-report',
  'sec-agentshield-wrapper',
];
const PACKAGE = [
  'claude-native',
  'hada-scout',
  'omcustom-auto-improve',
  'omcustom-improve-report',
  'omcustom-web',
  'profile',
  'scout',
];
const SKILLS = '.claude/skills';
const skill = (name: string) => `${SKILLS}/${name}/SKILL.md`;
const WORKFLOW = `${SKILLS}/pipeline/workflows/auto-dev.yaml`;
const TRACKER = '.claude/agents/tracker-checkpoint.md';
const old: Record<string, string> = JSON.parse(
  gunzipSync(
    readFileSync(join(import.meta.dir, '../fixtures/retired/skills-v2.0.51.json.gz'))
  ).toString()
);
const shipped = (path: string) => readFile(resolveTemplatePath(path), 'utf8');

/** An installation of v2.0.51, copied for each test */
let previous: string;

beforeAll(async () => {
  previous = join(lab.root, 'previous');
  await cp(lab.installed, previous, { recursive: true });
  await makePrevious(previous);
}, 60_000);

async function makePrevious(project: string): Promise<void> {
  const config = await loadConfig(project);
  config.version = '2.0.51';
  config.componentVersions = Object.fromEntries(
    config.installedComponents.map((name) => [name, config.version])
  );
  await saveConfig(project, config);

  const lock = await readLockfile(project);
  if (!lock) throw new Error('init did not write a lockfile');
  lock.generatorVersion = config.version;
  lock.templateVersion = config.version;
  lock.version = config.version;
  for (const path of [...[...RETIRED, ...MOVED, ...PACKAGE].map(skill), TRACKER, WORKFLOW]) {
    const content = old[path];
    await put(project, path, content);
    lock.files[path] = {
      component: path === TRACKER ? 'agents' : 'skills',
      templateHash: sha256(content),
      size: Buffer.byteLength(content),
    };
  }
  await putLockfile(project, lock);
}

async function expectNotice(project: string, name: string): Promise<void> {
  const notice = await text(project, skill(name));
  expect(notice).toContain('This skill moved in v2.0.52. Its successor is');
  expect(notice).toBe(await shipped(skill(name)));
}

it('removes all 19 unchanged folders without a copy and writes nothing on the next update', async () => {
  const project = await lab.copyOf(previous);
  const questions: string[][] = [];
  const first = await run(project, {
    confirmOrphanRemoval: async (paths) => {
      questions.push([...paths]);
      return true;
    },
  });
  expect(first.success).toBe(true);
  expect(questions).toEqual([RETIRED.map(skill)]);
  expect(first.orphanRetirement?.removed.slice().sort()).toEqual(RETIRED.map(skill));
  for (const name of RETIRED) expect(existsSync(join(project, SKILLS, name))).toBe(false);
  // A release shipped every one of them as it was: the sweep at the end took them out of the backup
  const copies = [...(await contentsBelow(project)).keys()].filter((path) =>
    /^\.omcustom-backup-.*\/skills\//.test(path)
  );
  expect(copies).toEqual([]);
  for (const name of MOVED) await expectNotice(project, name);
  for (const name of PACKAGE) {
    expect(await text(project, skill(name))).toBe(await shipped(skill(name)));
  }
  expect(await text(project, WORKFLOW)).toBe(await shipped(WORKFLOW));
  expect(await findBrokenSkillReferences(project, { coversSkills: true })).toEqual([]);
  const folders = (await readdir(join(project, SKILLS))).filter((name) =>
    existsSync(join(project, skill(name)))
  );
  expect(await text(project, 'CLAUDE.md')).toContain(`Skills (${folders.length} directories)`);

  // Taking the project lock changes only the root directory's mtime.
  const tree = async () => (await fingerprint(project)).filter((line) => !line.startsWith('. '));
  const before = await contentsBelow(project);
  const metadata = await tree();
  expect(await run(project, {})).toMatchObject({ success: true, unchanged: true });
  expect(await tree()).toEqual(metadata);
  expect(await contentsBelow(project)).toEqual(before);
});

it.each([
  ['the hooks of v2.0.51', false],
  ['a hook of the user beside them', true],
])('%s and a README.md with a pattern: update, its dry run and doctor agree', async (_name, hasOwn) => {
  const project = await lab.copyOf(previous);
  const fixture = join(import.meta.dir, '../fixtures/retired/settings-hooks-v2.0.51.json');
  const { hooks } = JSON.parse(await readFile(fixture, 'utf-8'));
  if (hasOwn) hooks.Stop.push({ hooks: [{ type: 'command', command: 'cat README.md' }] });
  const local = '.claude/settings.local.json';
  await put(project, local, JSON.stringify({ ...JSON.parse(await text(project, local)), hooks }));
  await put(project, 'README.md', '- .claude/*\n');
  const isKept = (lines: string[], name: string): boolean =>
    lines.some(
      (line) =>
        line.includes(`Kept ${SKILLS}/${name}: still named in README.md`) && line.includes(local)
    );

  const details = (await checkOrphans(project))?.details ?? [];
  const dry = await lab.update({ dryRun: true })(project);
  const real = await lab.update()(project);

  expect([dry.failure, real.failure]).toEqual([null, null]);
  for (const name of RETIRED) {
    expect([details, dry.output, real.output].map((lines) => isKept(lines, name))).toEqual([
      hasOwn,
      hasOwn,
      hasOwn,
    ]);
    expect(
      details.some((line) => line.includes(`${SKILLS}/${name} `) && line.includes('removes it'))
    ).toBe(!hasOwn);
    expect(existsSync(join(project, skill(name)))).toBe(hasOwn);
  }
});

it('keeps an edited retired skill and backs up the edited predecessor of a notice byte for byte', async () => {
  const project = await lab.copyOf(previous);
  const retired = skill('dag-orchestration');
  const moved = skill('help');
  const edit = (path: string) => `${old[path]}\r\nMy own text\r\n`;
  for (const path of [retired, moved]) await put(project, path, edit(path));
  const result = await run(project, {});
  expect(result.success).toBe(true);
  expect(await readFile(join(project, retired))).toEqual(Buffer.from(edit(retired)));
  await expectNotice(project, 'help');
  if (!result.retiredBackupDir) throw new Error('No backup for the edited skill');
  expect(await readFile(join(result.retiredBackupDir, 'claude/skills/help/SKILL.md'))).toEqual(
    Buffer.from(edit(moved))
  );
});

it('honors preserveFiles for a retired skill, a notice name and the old workflow', async () => {
  const paths = [skill('omcustom-loop'), skill('help'), WORKFLOW];
  const project = await lab.copyOf(previous);
  const config = await loadConfig(project);
  config.preserveFiles = paths;
  await saveConfig(project, config);
  expect((await run(project, {})).success).toBe(true);
  for (const path of paths) expect(await text(project, path)).toBe(old[path]);
});

it('names a missing skill in a user agent without editing the agent', async () => {
  const project = await lab.copyOf(previous);
  const path = '.claude/agents/mine.md';
  const agent = '---\nname: mine\nskills: [dag-orchestration]\n---\nMy own agent\n';
  await put(project, path, agent);
  const { failure, output } = await lab.update()(project);
  expect(failure).toBeNull();
  expect(output.join('\n')).toContain(`${path}: dag-orchestration`);
  expect(await text(project, path)).toBe(agent);
});

it('names old agent references after --skills and resolves them on a full update', async () => {
  const project = await lab.copyOf(previous);
  const partial = await lab.update({ components: ['skills'] })(project);
  expect(partial.failure).toBeNull();
  expect(await text(project, TRACKER)).toBe(old[TRACKER]);
  for (const name of ['dag-orchestration', 'pipeline-guards']) {
    expect(partial.output.join('\n')).toContain(`${TRACKER}: ${name}`);
  }
  expect((await run(project, {})).success).toBe(true);
  expect(await text(project, TRACKER)).toBe(await shipped(TRACKER));
  expect(await findBrokenSkillReferences(project, { coversSkills: true })).toEqual([]);
});

it('installs the successors without the 24 old names or the seven package skills on a fresh init', async () => {
  const project = await lab.project('empty');
  expect((await lab.init(project)).failure).toBeNull();
  const folders = await readdir(join(project, SKILLS));
  for (const name of [...RETIRED, ...MOVED, ...PACKAGE]) expect(folders).not.toContain(name);
  for (const name of [
    'adversarial-review',
    'agent-eval-framework',
    'dev-review',
    'evaluator-optimizer',
    'lists',
    'optimize-analyze',
    'pipeline',
    'skill-extractor',
    'structured-dev-cycle',
    'stuck-recovery',
  ]) {
    expect(await text(project, skill(name))).toBe(await shipped(skill(name)));
  }
});
