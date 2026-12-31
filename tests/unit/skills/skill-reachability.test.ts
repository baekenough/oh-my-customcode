/**
 * Skills must be reachable, and what they point to must be able to do the work (#2148).
 *
 * Claude Code does not preload a skill with `disable-model-invocation: true` into an agent that
 * lists it in `skills:`, and it reports nothing. The other checks cover the same kind of silent
 * gap: a trigger for a skill that is not installed, a state file that resume never finds, an owner
 * without write tools, and sections that context compaction cuts off.
 *
 * Only the `.claude/` tree is read. verify-template-sync.sh compares the copies in `templates/`.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

const REPO = resolve(import.meta.dir, '../../..');
const TRIGGERS = '.claude/skills/intent-detection/patterns/agent-triggers.yaml';

type Check =
  | 'unreachable-preload'
  | 'closed-skill'
  | 'late-section'
  | 'trigger-not-installed'
  | 'state-file-name'
  | 'owner-cannot-write';

interface Finding {
  check: Check;
  file: string;
  detail: string;
}

/** Compaction keeps the first 20,000 characters of a skill in a 200K context window (X3). */
const KEPT_AFTER_COMPACTION = 20_000;
const SECTIONS_NEEDED_AFTER_COMPACTION: Readonly<Record<string, readonly string[]>> = {
  'herdr-delegate': ['Exit codes', 'Safety'],
};

interface Doc {
  name: string;
  file: string;
  meta: Record<string, unknown>;
  body: string;
}

function loadDoc(root: string, name: string, file: string): Doc {
  const text = readFileSync(join(root, file), 'utf8');
  const match = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  if (!match) throw new Error(`${file} has no frontmatter`);
  return { name, file, meta: parse(match[1]) ?? {}, body: match[2] };
}

function loadSkills(root: string): Doc[] {
  return readdirSync(join(root, '.claude/skills'), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => ({ name: e.name, file: `.claude/skills/${e.name}/SKILL.md` }))
    .filter(({ file }) => existsSync(join(root, file)))
    .map(({ name, file }) => loadDoc(root, name, file))
    .sort((a, b) => a.name.localeCompare(b.name));
}

function loadAgents(root: string): Doc[] {
  return readdirSync(join(root, '.claude/agents'))
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => loadDoc(root, name.replace(/\.md$/, ''), `.claude/agents/${name}`));
}

const list = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);
const isSet = (value: unknown, expected: boolean): boolean => String(value) === String(expected);
const modelClosed = (skill: Doc): boolean => isSet(skill.meta['disable-model-invocation'], true);
const canWrite = (agent: Doc): boolean =>
  list(agent.meta.tools).some((tool) => tool === 'Write' || tool === 'Edit');

/** The text up to the second section heading, without HTML comments and code blocks. */
function firstStep(body: string): string {
  const text = body.replace(/<!--[\s\S]*?-->/g, '').replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '');
  return text.split(/^## /m).slice(0, 2).join('## ');
}

/** True when a sentence of the first step tells the agent to Read `path`, directly or in a list. */
function tellsToRead(body: string, path: string): boolean {
  const isItem = (line: string): boolean => /^\s*([-*]|\d+\.) /.test(line);
  const lines = firstStep(body)
    .split('\n')
    .filter((line) => line.trim() !== '');
  return lines.some((line, index) => {
    if (!line.includes(path)) return false;
    // A list item continues the sentence that introduces the list.
    const intro = lines.slice(0, index).filter((text) => !isItem(text));
    const lead = isItem(line) ? intro.at(-1) : '';
    const sentence = `${lead ?? ''} ${line.slice(0, line.indexOf(path))}`
      .split(/[.!?]\s+(?=[A-Z`])/)
      .at(-1);
    return (
      /\bRead\b/.test(sentence ?? '') &&
      !/\b(not|never|no need|without|avoid|instead|example|e\.g)\b/i.test(sentence ?? '')
    );
  });
}

/**
 * X1, F3: an agent must be told in its first step to Read a listed skill that Claude Code will not
 * preload, and to report when that fails.
 */
function findUnreachablePreloads(agents: Doc[], skills: Doc[]): Finding[] {
  const closed = new Set(skills.filter(modelClosed).map((s) => s.name));
  return agents.flatMap((agent) =>
    list(agent.meta.skills)
      .filter((skill) => closed.has(skill))
      .flatMap((skill): Finding[] => {
        const finding = { check: 'unreachable-preload' as const, file: agent.file };
        if (!tellsToRead(agent.body, `.claude/skills/${skill}/SKILL.md`)) {
          return [{ ...finding, detail: skill }];
        }
        return /cannot be read, (say so|report|stop)/.test(firstStep(agent.body))
          ? []
          : [{ ...finding, detail: `${skill}: no instruction for a failed Read` }];
      })
  );
}

/** X2, K15: closed to the model (and so to preloading) and to the user at the same time. */
function findClosedSkills(skills: Doc[]): Finding[] {
  return skills
    .filter((skill) => modelClosed(skill) && isSet(skill.meta['user-invocable'], false))
    .map((skill) => ({ check: 'closed-skill', file: skill.file, detail: skill.name }));
}

/** The section below a heading, up to the next heading of the same or a higher level. */
function sectionOf(text: string, title: string): string | undefined {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^#{2,} ${title}\\b`).test(line));
  if (start === -1) return undefined;
  const level = lines[start].indexOf(' ');
  let code = false;
  const length = lines.slice(start + 1).findIndex((line) => {
    if (line.startsWith('```')) code = !code;
    return !code && new RegExp(`^#{1,${level}} `).test(line);
  });
  return lines.slice(start, length === -1 ? undefined : start + 1 + length).join('\n');
}

/** X3: sections that must survive compaction lie completely within the part that is kept. */
function findLateSections(root: string, skills: Doc[]): Finding[] {
  return skills.flatMap((skill) => {
    const text = readFileSync(join(root, skill.file), 'utf8');
    const kept = [...text].slice(0, KEPT_AFTER_COMPACTION).join('');
    return (SECTIONS_NEEDED_AFTER_COMPACTION[skill.name] ?? [])
      .filter((title) => {
        const section = sectionOf(text, title);
        return section === undefined || !kept.includes(section);
      })
      .map((detail) => ({ check: 'late-section', file: skill.file, detail }));
  });
}

/**
 * X5, D9: package skills are not part of a new installation. A trigger may name one only when its
 * routing rule says that it applies "when installed" or "if installed".
 */
function findTriggersNotInstalled(root: string, skills: Doc[]): Finding[] {
  if (!existsSync(join(root, TRIGGERS))) return [];
  const packaged = skills.filter((s) => s.meta.scope === 'package').map((s) => s.name);
  const entries: Record<string, { routing_rule?: string }> = parse(
    readFileSync(join(root, TRIGGERS), 'utf8')
  ).agents;
  const rules = Object.values(entries).map((entry) => entry.routing_rule ?? '');
  return packaged
    .filter((name) =>
      rules.some(
        (rule) =>
          new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(rule) &&
          !/\b(when|if) installed\b/i.test(rule)
      )
    )
    .map((detail) => ({ check: 'trigger-not-installed', file: TRIGGERS, detail }));
}

/** F9: resume looks for `.claude-pipeline-*-{PPID}.json`; a glob in the text is no file name. */
function findStateFileNames(docs: Pick<Doc, 'body' | 'file'>[]): Finding[] {
  return docs.flatMap((doc) =>
    [...doc.body.matchAll(/\.claude-pipeline-[^\s`"'|)]*\.json/g)]
      .map((match) => match[0])
      .filter((name) => !name.includes('*'))
      .filter((name) => !/^\.claude-pipeline-.+-(\{PPID\}|\$\{?PPID\}?)\.json$/.test(name))
      .map((detail) => ({ check: 'state-file-name', file: doc.file, detail }))
  );
}

/**
 * F13: an agent without Write and Edit cannot be the owner of a fix. Two forms are found: the text
 * calls `<agent>:fix`, or an agent lists the skill and a numbered step changes files.
 */
function findOwnersWithoutWriteTools(agents: Doc[], skills: Doc[]): Finding[] {
  const readOnly = agents.filter((agent) => !canWrite(agent));
  return skills.flatMap((skill) => {
    const called = readOnly
      .map((agent) => `${agent.name}:fix`)
      .filter((call) => new RegExp(`(?<![\\w-])${call}\\b`).test(skill.body));
    const steps = skill.body.match(/^\s*\d+\. (Apply|Fix|Write|Update|Remove|Edit)\b.*$/gm) ?? [];
    const owned = readOnly
      .filter((agent) => list(agent.meta.skills).includes(skill.name))
      .flatMap((agent) => steps.map((step) => `${agent.name}: ${step.trim()}`));
    return [...called, ...owned].map((detail) => ({
      check: 'owner-cannot-write',
      file: skill.file,
      detail,
    }));
  });
}

const REFERENCE = '.claude/skills/pipeline/reference';

function pipelineReferences(root: string) {
  return readdirSync(join(root, REFERENCE))
    .filter((name) => name.endsWith('.md'))
    .map((name) => {
      const file = `${REFERENCE}/${name}`;
      return { file, body: readFileSync(join(root, file), 'utf8') };
    });
}

function findAll(root: string): Finding[] {
  const agents = loadAgents(root);
  const skills = loadSkills(root);
  return [
    ...findUnreachablePreloads(agents, skills),
    ...findClosedSkills(skills),
    ...findLateSections(root, skills),
    ...findTriggersNotInstalled(root, skills),
    ...findStateFileNames([...agents, ...skills, ...pipelineReferences(root)]),
    ...findOwnersWithoutWriteTools(agents, skills),
  ];
}

describe('skill reachability of this repository (#2148)', () => {
  test('reads all agents and skills', () => {
    expect(loadAgents(REPO).length).toBeGreaterThan(40);
    expect(loadSkills(REPO).length).toBeGreaterThan(80);
  });

  test('has no defect', () => {
    expect(findAll(REPO)).toEqual([]);
  });

  test('each concrete path under .claude/skills in an agent exists', () => {
    for (const agent of loadAgents(REPO)) {
      const text = readFileSync(join(REPO, agent.file), 'utf8');
      for (const [path] of text.matchAll(/\.claude\/skills\/[\w./-]+/g)) {
        expect(existsSync(join(REPO, path)), `${agent.file}: ${path}`).toBe(true);
      }
    }
  });

  test('tracker-checkpoint must Read both references first and report a failed Read', () => {
    const agent = loadDoc(REPO, 'tracker-checkpoint', '.claude/agents/tracker-checkpoint.md');
    for (const name of ['dag-orchestration.md', 'pipeline-guards.md']) {
      expect(tellsToRead(agent.body, `${REFERENCE}/${name}`), name).toBe(true);
    }
    expect(firstStep(agent.body)).toContain('If a file cannot be read, say so in your report');
  });
});

describe('checks on planted repositories', () => {
  let base: string;
  let count = 0;

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'skill-reachability-'));
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  /** Writes a repository of agents and skills, given as [frontmatter, body], and checks it. */
  function check(
    agents: Record<string, [string, string]>,
    skills: Record<string, [string, string]>,
    triggers?: string
  ): string[] {
    count += 1;
    const root = join(base, String(count));
    const put = (path: string, text: string): void => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), text);
    };
    mkdirSync(join(root, '.claude/agents'), { recursive: true });
    mkdirSync(join(root, REFERENCE), { recursive: true });
    for (const [name, [meta, body]] of Object.entries(agents)) {
      put(`.claude/agents/${name}.md`, `---\nname: ${name}\n${meta}\n---\n${body}\n`);
    }
    for (const [name, [meta, body]] of Object.entries(skills)) {
      put(`.claude/skills/${name}/SKILL.md`, `---\nname: ${name}\n${meta}\n---\n${body}\n`);
    }
    if (triggers !== undefined) put(TRIGGERS, triggers);
    return findAll(root).map((f) => `${f.check} ${f.detail}`);
  }

  const CLOSED = 'disable-model-invocation: true';

  const FAILURE = 'If a file cannot be read, say so in your report.';
  const READ = `Before anything else, Read \`.claude/skills/one/SKILL.md\` and follow it. ${FAILURE}`;

  test('unreachable-preload: the first step must tell the agent to Read the closed skill', () => {
    const skills: Record<string, [string, string]> = {
      one: [CLOSED, 'x'],
      two: ['scope: core', 'x'],
    };
    const agent = 'tools: [Write]\nskills: [one, two]';
    expect(check({ a: [agent, 'See the one skill.'] }, skills)).toEqual([
      'unreachable-preload one',
    ]);
    const listed = `Intro.\n\n## First step\n\nRead the SKILL.md that the task uses:\n\n- x: \`.claude/skills/one/SKILL.md\`\n\n${FAILURE}`;
    for (const body of [READ, `Intro.\n\n## First step\n\n${READ}\n\n## Work\n\nx`, listed]) {
      expect(check({ a: [agent, body] }, skills)).toEqual([]);
    }
  });

  test('unreachable-preload: a mention, a prohibition or a later place is no instruction (B-42)', () => {
    const agent = 'tools: [Write]\nskills: [one]';
    const path = '`.claude/skills/one/SKILL.md`';
    for (const body of [
      READ.replace('Read', 'Do not Read'),
      READ.replace('Read', 'You never need to Read'),
      READ.replace('Read', 'see'),
      `The procedure is in ${path}. Read your task. ${FAILURE}`,
      `For example, Read ${path}. ${FAILURE}`,
      `<!--\n${READ}\n-->\nx`,
      `\`\`\`\n${READ}\n\`\`\`\nx`,
      `## First step\n\nWork.\n\n## Notes\n\n${READ}`,
      `Do not read these files:\n\n- ${path}\n\n${FAILURE}`,
    ]) {
      expect([body, check({ a: [agent, body] }, { one: [CLOSED, 'x'] })]).toEqual([
        body,
        ['unreachable-preload one'],
      ]);
    }
  });

  test('unreachable-preload: the agent must report a file that it cannot read (B-42)', () => {
    const body = READ.replace(FAILURE, '');
    expect(check({ a: ['tools: [Write]\nskills: [one]', body] }, { one: [CLOSED, 'x'] })).toEqual([
      'unreachable-preload one: no instruction for a failed Read',
    ]);
  });

  test('unreachable-preload: a path in the frontmatter does not count', () => {
    const agent = 'tools: [Write]\ndescription: .claude/skills/one/SKILL.md\nskills: [one]';
    expect(check({ a: [agent, 'x'] }, { one: [CLOSED, 'x'] })).toEqual(['unreachable-preload one']);
  });

  test('closed-skill: every skill needs at least one open way', () => {
    const both = `${CLOSED}\nuser-invocable: false`;
    expect(check({}, { one: [both, 'x'] })).toEqual(['closed-skill one']);
    expect(
      check({}, { one: [CLOSED, 'x'], two: ['user-invocable: false', 'x'], three: ['', 'x'] })
    ).toEqual([]);
  });

  test('late-section: both sections must end in the kept part', () => {
    const filler = '한'.repeat(KEPT_AFTER_COMPACTION);
    const late = `## Exit codes\n${filler}\n## Safety`;
    expect(check({}, { 'herdr-delegate': ['', late] })).toHaveLength(2);
    const cut = `## Exit codes\n## Safety\nrules\n${filler}\n## Next`;
    expect(check({}, { 'herdr-delegate': ['', cut] })).toEqual(['late-section Safety']);
    const code = ['```', '## Next is a comment', filler, '```'].join('\n');
    expect(check({}, { 'herdr-delegate': ['', `## Exit codes\n## Safety\n${code}`] })).toEqual([
      'late-section Safety',
    ]);
    const early = `## Exit codes\n## Safety\n### Part\n## Next\n${filler}`;
    expect(check({}, { 'herdr-delegate': ['', early] })).toEqual([]);
    expect(check({}, { 'herdr-delegate': ['', 'x'] })).toHaveLength(2);
  });

  test('trigger-not-installed: a package skill needs "when installed"', () => {
    const skills: Record<string, [string, string]> = {
      'npm-audit': ['scope: package', 'x'],
      wiki: ['scope: core', 'x'],
    };
    const triggers = (rule: string): string =>
      `agents:\n  a:\n    routing_rule: "Invoke wiki skill"\n  b:\n    routing_rule: "${rule}"\n`;
    expect(check({}, skills, triggers('Invoke npm-audit skill'))).toEqual([
      'trigger-not-installed npm-audit',
    ]);
    expect(
      check({}, skills, triggers('Invoke npm-audit skill when installed, else run npm audit'))
    ).toEqual([]);
    expect(check({}, skills, triggers('Invoke npm-audit-two skill'))).toEqual([]);
  });

  test('state-file-name: the name must match the resume pattern', () => {
    const bad = 'state: <dir>/.claude-pipeline-$PPID.json';
    expect(check({}, { one: ['', bad] })).toEqual(['state-file-name .claude-pipeline-$PPID.json']);
    const good = [
      '`.claude-pipeline-{name}-{PPID}.json`',
      '`.claude-pipeline-auto-dev-$PPID.json`',
      'glob `.claude-pipeline-*.json`',
    ];
    expect(check({}, { one: ['', good.join('\n')] })).toEqual([]);
  });

  test('owner-cannot-write: a called or listing agent needs Write or Edit', () => {
    const readOnly: [string, string] = ['tools: [Read, Bash]\nskills: [two]', 'x'];
    const writer: [string, string] = ['tools: [Read, Edit]\nskills: [two]', 'x'];
    const skills: Record<string, [string, string]> = {
      one: ['', 'Run "mgr-x:fix a", after mgr-x:audit.'],
      two: ['', '1. Analyze\n2. Apply recommended changes\n- Remove unused parts'],
    };
    expect(check({ 'mgr-x': readOnly }, skills)).toEqual([
      'owner-cannot-write mgr-x:fix',
      'owner-cannot-write mgr-x: 2. Apply recommended changes',
    ]);
    expect(check({ 'mgr-x': writer }, skills)).toEqual([]);
  });
});
