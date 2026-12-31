/**
 * The management skills must do what their text promises (#2148, package A8).
 *
 * The shell blocks are taken from the SKILL.md files and run as they are, with stub programs on
 * PATH and a HOME in a temp directory. Nothing here reads or writes the real home directory.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';

const REPO = resolve(import.meta.dir, '../../..');

const skillText = (name: string): string =>
  readFileSync(join(REPO, '.claude/skills', name, 'SKILL.md'), 'utf8');

/** The first bash block that contains `marker`. */
function block(name: string, marker: string): string {
  const blocks = [...skillText(name).matchAll(/^```bash\n([\s\S]*?)^```$/gm)].map((m) => m[1]);
  const found = blocks.find((b) => b.includes(marker));
  if (found === undefined) throw new Error(`${name} has no bash block with ${marker}`);
  return found;
}

let base: string;
/** The name of `base`, different in every run. The projects of the wiki tests have a file with it. */
let runName: string;
let count = 0;

/**
 * What this run left in the system's temp folder: its own folder, or a folder that a block of the
 * wiki skill made with a snapshot of one of its projects. Another run at the same time has its own.
 */
function leftovers(): string[] {
  return readdirSync(tmpdir()).filter((name) => {
    if (name === runName) return true;
    if (!/^(tmp|omcustom-wiki)\./.test(name)) return false;
    try {
      return readFileSync(join(tmpdir(), name, 'snapshot.json'), 'utf8').includes(runName);
    } catch {
      return false; // no snapshot, or gone by now
    }
  });
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'management-skills-'));
  runName = basename(base);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
  expect(leftovers()).toEqual([]);
});

function sandbox(files: Record<string, string> = {}): string {
  const root = join(base, String(count++));
  mkdirSync(join(root, 'home'), { recursive: true });
  mkdirSync(join(root, 'tmp'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** Runs `script` in the sandbox `cwd`, with its home and temp folder. */
function run(script: string, cwd: string, env: Record<string, string> = {}, shell = 'bash') {
  const result = Bun.spawnSync([shell, '-c', script], {
    cwd,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: join(cwd, 'home'),
      TMPDIR: join(cwd, 'tmp'),
      ...env,
    },
  });
  return { code: result.exitCode, out: result.stdout.toString() };
}

describe('update-external (F4, A-29, A-30)', () => {
  const FILES = {
    '.claude/agents/a.md':
      '---\nname: a\nsource:\n  type: external\n  url: https://x/a\n---\nurl: no\n',
    '.claude/skills/b/SKILL.md':
      '---\nname: b\nsource-type: skills-sh\nsource-origin: me/test\n---\nsource:\n  url: no\n',
    '.claude/skills/d/SKILL.md':
      '---\nname: d\nsource:\n  origin: skills-sh\n  installed_via: "npx skills add me/d"\n---\n',
    'guides/c/index.yaml': 'source:\n  urls:\n    - https://x/c\nused_by:\n  - z\n',
  };

  interface Npm {
    /** What the user starts; the default is npm's global installation. */
    runner?: string;
    installed?: string;
    latest?: string;
    /** The omcustom command on PATH is not the one of the global installation. */
    otherCommand?: boolean;
    /** `npm <this>` prints its answer, and then fails. */
    failing?: 'root' | 'view';
  }

  /** Puts stub programs into `bin`; each call of one is added to `calls`. */
  function installStubs(bin: string, calls: string, npm: Npm): void {
    mkdirSync(bin);
    const global = sandbox(
      npm.installed
        ? { 'oh-my-customcode/package.json': JSON.stringify({ version: npm.installed }) }
        : {}
    );
    const npmStub = `case "$1" in
  root) echo "${global}" ;;
  view) ${npm.latest ? `echo "${npm.latest}"` : 'exit 1'} ;;
esac
[ "$1" != "${npm.failing}" ] || exit 1
`;
    const stub = (path: string, name: string, answer = ''): void => {
      writeFileSync(path, `#!/bin/sh\necho "${name} $*" >> "${calls}"\n${answer}exit 0\n`);
      chmodSync(path, 0o755);
    };
    stub(join(bin, 'npm'), 'npm', npmStub);
    for (const name of ['npx', 'git', 'gh', 'curl']) stub(join(bin, name), name);
    for (const name of ['jq', 'node']) symlinkSync(Bun.which(name) as string, join(bin, name));
    const isGlobal = npm.installed && !npm.otherCommand;
    const command = join(global, isGlobal ? 'oh-my-customcode/cli.js' : 'other.js');
    stub(command, 'omcustom');
    symlinkSync(command, join(bin, 'omcustom'));
  }

  /** Runs the blocks of steps 0 to 2 with stub programs and returns the calls that reached one. */
  function runSteps(mode: string, npm: Npm = {}): { calls: string[]; out: string } {
    const root = sandbox(FILES);
    const bin = join(root, 'bin');
    installStubs(bin, join(root, 'calls'), npm);
    const script = [
      block('update-external', 'MODE=')
        .replace('{mode}', mode)
        .replace('{runner}', npm.runner ?? 'global'),
      block('update-external', 'find .claude'),
      block('update-external', 'ls-remote'),
    ].join('\n');
    const { code, out } = run(script, root, { PATH: `${bin}:/usr/bin:/bin` });
    expect(code).toBe(0);
    const calls = existsSync(join(root, 'calls'))
      ? readFileSync(join(root, 'calls'), 'utf8').trim().split('\n')
      : [];
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile() && e.parentPath !== bin && e.name !== 'calls')
      .map((e) => join(e.parentPath, e.name).slice(root.length + 1))
      .sort();
    expect(files).toEqual(Object.keys(FILES).sort());
    for (const [path, text] of Object.entries(FILES)) {
      expect(readFileSync(join(root, path), 'utf8')).toBe(text);
    }
    return { calls, out };
  }

  test('--check only asks the remote repository and changes no file', () => {
    const { calls, out } = runSteps('check', { installed: '1.0.0', latest: '2.0.0' });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.startsWith('git ls-remote '))).toBe(true);
    expect(out).toContain('--check installs nothing');
  });

  test.each([
    ['older', '2.0.9', '2.0.10', true],
    ['a pre-release of the latest', '2.1.0-beta.1', '2.1.0', true],
    ['an older pre-release (RB-07)', '2.0.0-rc.1', '2.0.0-rc.2', true],
    ['older by number, not by text', '2.0.0-rc.9', '2.0.0-rc.10', true],
    ['a pre-release with a number before one with a name', '2.0.0-1', '2.0.0-beta', true],
    ['a shorter pre-release', '2.0.0-beta', '2.0.0-beta.1', true],
    ['a newer pre-release', '2.0.0-beta.11', '2.0.0-beta.2', false],
    ['the release of the pre-release that is the latest', '2.0.0', '2.0.0-rc.2', false],
    ['the same except for the build', '2.0.0+a', '2.0.0+b', false],
    ['no version', 'main', '2.0.51', false],
    ['the same', '2.0.10', '2.0.10', false],
    ['newer', '2.1.0-beta.1', '2.0.51', false],
    ['not a global installation of npm', undefined, '2.0.51', false],
    ['of any version, while the latest is unknown', '2.0.0', undefined, false],
  ])('an installation that is %s is updated only when that helps', (_, installed, latest, updates) => {
    const { calls } = runSteps('apply', { installed, latest });
    const installs = calls.filter((call) => call.startsWith('npm install'));
    expect(installs).toEqual(updates ? [`npm install -g oh-my-customcode@${latest}`] : []);
  });

  const OLD = { installed: '1.0.0', latest: '2.0.0' };
  test.each<[string, Npm]>([
    ['the user starts it with npx, beside an old global copy', { ...OLD, runner: 'npx' }],
    ['another package manager installed it', { ...OLD, runner: 'other' }],
    ['nobody said how it is started', { ...OLD, runner: 'unknown' }],
    ['the value was not filled in', { ...OLD, runner: '{runner}' }],
    ['the command on PATH is another one', { ...OLD, otherCommand: true }],
    ['npm fails after it printed its folder', { ...OLD, failing: 'root' }],
    ['npm fails after it printed the latest version', { ...OLD, failing: 'view' }],
  ])('nothing is installed when %s (A-30)', (_, npm) => {
    const { calls, out } = runSteps('apply', npm);
    expect(calls.filter((call) => call.startsWith('npm install'))).toEqual([]);
    expect(out).toContain('self-update skipped');
  });

  test('a mode that was not filled in changes nothing and says so', () => {
    const { calls, out } = runSteps('{mode}', { installed: '1.0.0', latest: '2.0.0' });
    expect(calls.filter((call) => call.startsWith('npm'))).toEqual([]);
    expect(out).toContain('MODE must be apply or check');
  });

  test('the sources come from the frontmatter and the guide index, with their repository', () => {
    const { out } = runSteps('check');
    expect(out).toContain('.claude/agents/a.md:   url: https://x/a');
    expect(out).toContain('.claude/skills/b/SKILL.md: source-type: skills-sh');
    expect(out).toContain('.claude/skills/b/SKILL.md: source-origin: me/test');
    expect(out).toContain('.claude/skills/d/SKILL.md:   installed_via: "npx skills add me/d"');
    expect(out).toContain('guides/c/index.yaml:     - https://x/c');
    expect(out).not.toContain('url: no');
    expect(out).not.toContain('- z');
  });

  test('one failed query is visible, also when the other one works', () => {
    const root = sandbox({ 'bin/git': '#!/bin/sh\n[ "$2" = --tags ] && exit 1\necho abc HEAD\n' });
    chmodSync(join(root, 'bin/git'), 0o755);
    const { code, out } = run(block('update-external', 'ls-remote'), root, {
      PATH: `${join(root, 'bin')}:/usr/bin:/bin`,
    });
    expect(code).toBe(1);
    expect(out).toContain('CHECK FAILED: tags');
    expect(out).toContain('abc HEAD');
  });
});

describe('create-agent (F12)', () => {
  test('the template has the frontmatter that R006 requires', () => {
    const template = skillText('create-agent').match(/```markdown\n---\n([\s\S]*?)\n---\n/)?.[1];
    // Placeholders in braces would be YAML maps.
    const meta = parse((template ?? '').replace(/\{([^}]*)\}/g, (_, s) => s.replace(/\W/g, '-')));
    for (const field of ['name', 'description', 'model', 'tools'])
      expect(meta).toHaveProperty(field);
  });

  test('an agent with a skill that is not preloaded reads it first (B-48)', () => {
    expect(skillText('create-agent')).toMatch(
      /`disable-model-invocation: true` is not preloaded.*first step.*Read `\.claude\/skills\/\{skill-name\}\/SKILL\.md`/
    );
  });

  test('the workflow steps are numbered without a gap', () => {
    const steps = [...skillText('create-agent').matchAll(/^(\d)\. /gm)].map((m) => Number(m[1]));
    expect(steps.slice(0, 3)).toEqual([1, 2, 3]);
  });
});

describe('profile (F5, K33)', () => {
  const text = skillText('profile');

  test('does not open Bash and Write without a permission prompt', () => {
    expect(text.split('\n---\n')[0]).not.toContain('allowed-tools');
  });

  test('asks before it writes the user-wide settings', () => {
    const load = text.slice(text.indexOf('## Workflow: `/profile load'));
    const ask = load.indexOf('Ask for approval');
    expect(ask).toBeGreaterThan(load.indexOf('Show diff to user'));
    expect(ask).toBeLessThan(
      load.indexOf('Apply the approved changes to `~/.claude/settings.json`')
    );
    expect(load).toContain('write nothing, neither the settings file nor the marker');
  });

  test('checks the values again before and after the write, and the marker after its removal', () => {
    const load = text.slice(
      text.indexOf('## Workflow: `/profile load'),
      text.indexOf('## Workflow: `/profile reset')
    );
    const write = load.indexOf('then Write the updated JSON back');
    expect(load.indexOf('another value than when the diff was shown')).toBeLessThan(write);
    expect(load.indexOf('Read the file once more')).toBeGreaterThan(write);
    expect(load.indexOf('[Failed]')).toBeLessThan(load.indexOf('Write active marker'));
    const reset = text.slice(text.indexOf('## Workflow: `/profile reset'));
    expect(reset.indexOf('Check that `.claude/profiles/.active` is gone')).toBeLessThan(
      reset.indexOf('[Done] Profile marker removed')
    );
  });
});

describe('adaptive-harness (F14, K7)', () => {
  const text = skillText('adaptive-harness');

  test('protects all manager and system agents', () => {
    const section = text.slice(text.indexOf('### Protected Agents'));
    const list = section.match(/```\n([\s\S]*?)```/)?.[1] ?? '';
    const agents = readdirSync(join(REPO, '.claude/agents')).filter((n) =>
      /^(mgr|sys)-.*\.md$/.test(n)
    );
    const expected = [
      ...agents.map((n) => n.replace('.md', '')),
      'tracker-checkpoint',
      'wiki-curator',
    ];
    expect(expected.filter((name) => !list.includes(name))).toEqual([]);
  });

  test('has no step that moves agents or switches them off', () => {
    expect(text).not.toMatch(/--restore|Move inactive|would deactivate|Deactivated/);
  });

  test('scan and optimize contain no step that writes', () => {
    const start = text.indexOf('## Workflow: --scan');
    // Without the sentences that say that nothing is written, and names in backticks.
    const steps = text
      .slice(start, text.indexOf('## Save Profile'))
      .replace(
        /it writes no file, not even the profile|Writes nothing|Nothing written|Nothing was changed/g,
        ''
      )
      .replace('Saving is a separate step: [Save Profile](#save-profile).', '')
      .replace('To save the profile, run /omcustom:adaptive-harness', '')
      .replace(/^### Step 4: Look for Leftovers[\s\S]*?(?=^Output format)/m, '') // what the user can do
      .replace(/`[^`\n]*`|\bmgr-\w+/g, '');
    const writing =
      /\b(writ\w*|sav\w*|stor\w*|append\w*|updat\w*|creat\w*|record\w* in|mov\w*|delet\w*|persist\w*)\b/gi;
    expect(steps.match(writing) ?? []).toEqual([]);
  });

  test('adds to the audit record of the day, and never replaces it (B-04)', () => {
    const save = text.slice(text.indexOf('## Save Profile'), text.indexOf('## Workflow: --learn'));
    expect(save).toContain('adds the new entry at the end and keeps everything above');
    expect(save).not.toContain('$(date');
    expect(save).toContain('Neither file is written');
  });

  test('maps Alembic to its own agent, and imports the list that the export writes (B-38)', () => {
    expect(text).toMatch(/\| `alembic\.ini`, `alembic\/` \|.*\| db-alembic-expert \|/);
    expect(text.match(/^.*db-postgres-expert \|$/gm)?.join()).not.toMatch(/alembic|\.sql/);
    const imported = text.slice(text.indexOf('### Import'), text.indexOf('## Execution Rules'));
    expect(text).toContain('"active_agent_names": [ ... ]');
    expect(imported).toContain('`active_agent_names`');
  });
});

describe('analysis (K31)', () => {
  const rows = skillText('analysis')
    .split('\n')
    .filter((line) => line.startsWith('| '))
    .map((line) => line.split('|').map((cell) => cell.trim()));

  test('the detection table names every best-practices skill', () => {
    const skills = readdirSync(join(REPO, '.claude/skills')).filter((n) =>
      n.endsWith('-best-practices')
    );
    expect(skills.length).toBeGreaterThan(15);
    expect(skills.filter((name) => !rows.some((cells) => cells[4] === name))).toEqual([]);
  });

  test('the detection table names only agents that exist', () => {
    const agents = rows
      .map((cells) => cells[3])
      .filter((c) => /^(lang|be|fe|db|de|infra)-/.test(c ?? ''));
    expect(agents.length).toBeGreaterThan(20);
    expect(agents.filter((a) => !existsSync(join(REPO, `.claude/agents/${a}.md`)))).toEqual([]);
  });
});

describe('monitoring-setup (K12)', () => {
  test('names no variable that Claude Code 2.1.358 does not contain', () => {
    expect(skillText('monitoring-setup')).not.toMatch(
      /CLAUDE_TRAJECTORY_OTEL|OTEL_METRICS_INCLUDE_TOOL_NAME|OTEL_METRICS_INCLUDE_MODEL|trajectory-otel/
    );
  });
});

describe('sauron-watch (K8)', () => {
  test('without the script, the fork count is the one that the script gives', () => {
    const command = skillText('sauron-watch').match(/^\s+(awk '.*)$/m)?.[1];
    const script = '.github/scripts/verify-fork-list.sh';
    const skills = {
      a: '---\nname: a\ncontext: fork\n---\n',
      b: '---\nname: b\n---\nUse `context: fork` for this.\n',
      c: '---\nname: c\n---\n```yaml\n---\ncontext: fork\n---\n```\n', // B-20
      d: '---\nname: d\ncontext: "fork" # works\n---\n', // RB-13
      e: "---\r\nname: e\r\ncontext: 'fork'\r\n---\r\n", // RB-13
      f: '---\nname: f\n# context: fork\n---\ncontext: fork\n',
      g: '---\nname: g\ncontext: forked\n---\n',
    };
    const root = sandbox({
      [script]: '',
      '.claude/rules/MUST-agent-design.md': 'Current: 3/12\n',
      ...Object.fromEntries(
        Object.entries(skills).map(([name, text]) => [`.claude/skills/${name}/SKILL.md`, text])
      ),
    });
    copyFileSync(join(REPO, script), join(root, script));
    expect(run(`bash ${script}`, root).out).toContain('Actual fork skill count: 3\n');
    expect(run(command ?? 'exit 9', root).out.trim()).toBe('3');
  });

  test('references in agents are reported for mgr-creator, not repaired (B-16)', () => {
    const fixes = skillText('sauron-watch').match(/^□ Auto-fix:.*$/m)?.[0];
    expect(fixes).toBeDefined();
    expect(fixes).not.toMatch(/ref/);
    expect(skillText('sauron-watch')).toMatch(/Report for mgr-creator.*wrong references in agent/);
    const docs = skillText('update-docs');
    expect(docs).toMatch(/Report wrong references in agent and skill files for mgr-creator/);
    expect(docs).not.toMatch(/Update inter-agent|Removed reference/);
  });
});

describe('wiki (K29)', () => {
  const helper = '.github/scripts/lib/source-hash.sh';
  const manifest = 'wiki/.source-hashes.json';
  const SHELLS = ['bash', 'zsh'].filter((name) => Bun.which(name));

  /** Step 2: the printed sources, and the path of the snapshot. */
  function compare(root: string, shell = 'bash') {
    const { code, out } = run(block('wiki', 'mktemp -d'), root, {}, shell);
    const lines = out.trimEnd().split('\n');
    const snapshot = lines.at(-1)?.match(/^snapshot (.*)$/)?.[1];
    // macOS ignores TMPDIR for `mktemp -d` without a template
    if (snapshot) expect(snapshot).toStartWith(join(root, 'tmp'));
    return { code, sources: snapshot ? lines.slice(0, -1) : lines, snapshot };
  }

  /** Step 6 with that snapshot. */
  const record = (root: string, snapshot = 'missing', shell = 'bash') =>
    run(block('wiki', 'mv -f').replace('{snapshot}', snapshot), root, {}, shell).code;

  /** A project that has never had a manifest. */
  function project(): string {
    const root = sandbox({
      'CLAUDE.md': 'one\n',
      '.claude/rules/r.md': 'one\n',
      'guides/g/README.md': 'one\n',
      '.claude/agents/changed.md': 'one\n',
      '.claude/agents/gone.md': 'one\n',
      '.claude/agents/same.md': 'one\n',
      [`.claude/agents/${runName}.md`]: 'one\n',
      '.claude/skills/s/SKILL.md': 'one\n',
      '.claude/skills/s/reference/part.md': 'one\n',
      'wiki/index.yaml': '',
      [helper]: '',
    });
    copyFileSync(join(REPO, helper), join(root, helper));
    return root;
  }

  test.each(SHELLS)('a first run writes the first manifest, in %s (RB-09)', (shell) => {
    const root = project();
    const first = compare(root, shell);
    expect(first.code).toBe(0);
    expect(first.sources).toContain('new .claude/agents/same.md');
    expect(first.sources.every((line) => line.startsWith('new '))).toBe(true);
    expect(existsSync(join(root, manifest))).toBe(false); // only the last step writes it
    expect(record(root, first.snapshot, shell)).toBe(0);
    expect(compare(root, shell).sources).toEqual(['no source changed']);
    expect(readdirSync(join(root, 'tmp'))).toEqual([]);
    expect(readdirSync(join(root, 'wiki')).sort()).toEqual(['.source-hashes.json', 'index.yaml']);
  });

  test('a source that changes again during the run is found by the next one (RB-10)', () => {
    const root = project();
    record(root, compare(root).snapshot);
    writeFileSync(join(root, '.claude/agents/changed.md'), 'two\n');
    const { sources, snapshot } = compare(root);
    expect(sources).toEqual(['changed .claude/agents/changed.md']);
    writeFileSync(join(root, '.claude/agents/changed.md'), 'three\n'); // the page has "two"
    expect(record(root, snapshot)).toBe(0);
    expect(compare(root).sources).toEqual(['changed .claude/agents/changed.md']);
  });

  test('without a valid snapshot the manifest stays as it is', () => {
    const root = project();
    record(root, compare(root).snapshot);
    const before = readFileSync(join(root, manifest), 'utf8');
    for (const text of ['', '{', '{}', '[]', '{"a":"1"}{"b":"2"}']) {
      writeFileSync(join(root, 'snapshot.json'), text);
      expect(record(root, join(root, 'snapshot.json'))).not.toBe(0);
    }
    expect(record(root)).not.toBe(0);
    expect(readFileSync(join(root, manifest), 'utf8')).toBe(before);
  });

  test('the form of index.yaml has every number that the sync check needs (RB-11)', () => {
    const check = '.github/scripts/verify-wiki-sync.sh';
    const example = skillText('wiki').match(/```yaml\n(# wiki\/index\.yaml[\s\S]*?)```/)?.[1] ?? '';
    const page = '---\ntitle: P\n---\n';
    const root = sandbox({
      'CLAUDE.md': 'one\n',
      '.claude/agents/a.md': 'one\n',
      '.claude/skills/s/SKILL.md': 'one\n',
      '.claude/rules/r.md': '> **Priority**: MUST | **ID**: R001\n',
      'guides/g/README.md': 'one\n',
      'wiki/agents/a.md': page,
      'wiki/skills/s.md': page,
      'wiki/rules/r001.md': page,
      'wiki/guides/g.md': page,
      'wiki/index.yaml': example
        .replace(/^( {2}total_pages:) \d+/m, '$1 4')
        .replace(/^( {4}(?:skills|agents|rules|guides):) \d+/gm, '$1 1'),
      [helper]: '',
      [check]: '',
    });
    for (const path of [helper, check]) copyFileSync(join(REPO, path), join(root, path));
    const { out } = run(`bash ${check}`, root, { CI: 'true' });
    for (const line of ['total_pages: 4', 'skills: 1', 'agents: 1', 'rules: 1', 'guides: 1']) {
      expect(out).toContain(`[OK] ${line}\n`);
    }
  });

  test('finds new, changed and deleted sources by content and leaves the manifest alone', () => {
    const root = project();
    expect(record(root, compare(root).snapshot)).toBe(0);
    const seeded = readFileSync(join(root, manifest), 'utf8');

    writeFileSync(join(root, '.claude/agents/changed.md'), 'two\n');
    writeFileSync(join(root, '.claude/agents/new.md'), 'one\n');
    rmSync(join(root, '.claude/agents/gone.md'));
    rmSync(join(root, '.claude/skills/s/reference/part.md'));
    expect(compare(root).sources).toEqual([
      'changed .claude/agents/changed.md',
      'deleted .claude/agents/gone.md',
      'new .claude/agents/new.md',
      'deleted .claude/skills/s/reference/part.md',
    ]);
    expect(readFileSync(join(root, manifest), 'utf8')).toBe(seeded);
  });

  test.each([
    ['the manifest is damaged', 'exit 0', '{'],
    ['the manifest is no object', 'exit 0', '[]'],
    ['the sources cannot be listed', 'echo "incomplete" >&2; exit 1', '{}'],
  ])('fails, instead of reporting no change, when %s (B-11)', (_, generate, content) => {
    const root = sandbox({
      [helper]: `echo '{"${runName}":"1"}' > "$2"\n${generate}\n`,
      [manifest]: content,
    });
    for (const shell of SHELLS) {
      const { code, out } = run(block('wiki', 'mktemp -d'), root, {}, shell);
      expect(code).not.toBe(0);
      expect(out).toBe('');
      expect(readdirSync(join(root, 'tmp'))).toEqual([]); // removed also after a failure
    }
  });

  test('wiki-curator records the same snapshot, and nothing newer (RB-10)', () => {
    const agent = readFileSync(join(REPO, '.claude/agents/wiki-curator.md'), 'utf8');
    for (const text of [agent, skillText('wiki')]) {
      expect(text).toContain('never newly made hashes');
      expect(text).not.toContain('source-hash.sh generate wiki/');
    }
  });
});

describe('omcustom-web (K25, L7)', () => {
  // The CLI checks whose process the recorded PID is: see tests/unit/cli/serve.test.ts.
  test('the status comes from the CLI, and no block reads or deletes the PID file', () => {
    const blocks = [...skillText('omcustom-web').matchAll(/^```bash\n([\s\S]*?)^```$/gm)];
    expect(blocks[0][1]).toBe('omcustom web status\n');
    expect(blocks.filter(([text]) => /serve\.pid|\brm\b|\bkill\b/.test(text))).toEqual([]);
  });

  const portCheck = (port: number | string): string =>
    block('omcustom-web', 'lsof').replace('{port}', String(port));

  test.skipIf(!Bun.which('lsof'))('the port check sees a listener in a new shell', () => {
    const root = sandbox();
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('') });
    const port = server.port as number;
    try {
      expect(run(portCheck(port), root).out).toContain(String(process.pid));
    } finally {
      server.stop(true);
    }
    expect(run(portCheck(port), root).out).toContain('no listener');
  });

  test.each([
    ['fails', '#!/bin/sh\nexit 2\n', 'failed with exit code 2'],
    ['complains', '#!/bin/sh\necho "permission denied" >&2\nexit 1\n', 'permission denied'],
    ['is missing', undefined, 'not installed'],
  ])('the port check does not call a port free when lsof %s (A-42)', (_, stub, expected) => {
    const root = sandbox(stub ? { 'bin/lsof': stub } : { 'bin/x': '' });
    if (stub) chmodSync(join(root, 'bin/lsof'), 0o755);
    const { out } = run(portCheck(4321), root, { PATH: join(root, 'bin') }, '/bin/bash');
    expect(out).toContain(expected);
    expect(out).not.toMatch(/free|no listener/);
  });
});

describe('wiki-rag (F6, B-28)', () => {
  test('confirms from 70 to 89 percent, as in R015, and claims no confidence of its own', () => {
    const text = skillText('wiki-rag');
    const section = text.slice(
      text.indexOf('## Integration with Intent Detection'),
      text.indexOf('## Fallback Strategy')
    );
    expect(section.match(/^- .*$/gm)).toEqual([
      '- >= 90%: invoke wiki-rag and display the routing',
      '- 70-89%: confirm with the user and show alternatives, then invoke wiki-rag',
      '- < 70%: list options for user selection',
    ]);
    expect(section.match(/^\|.*\d+ ?%.*$/gm)).toBeNull();
    expect(section).toContain('a keyword alone is 40 and lists options');
  });
});

describe('npm-version (K32, A-19, A-31)', () => {
  const text = skillText('npm-version');
  const order = (part: string, ...marks: string[]): void => {
    const places = marks.map((mark) => part.indexOf(mark));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
  };

  test('names the version files and checks before the push', () => {
    for (const file of ['package.json', 'templates/manifest.json', '.omcustom.lock.json']) {
      expect(text).toContain(`| \`${file}\` |`);
    }
    const flow = text.slice(text.indexOf('### Release Workflow'));
    order(flow, 'verify-version-sync.sh`, commit', 'mgr-sauron:watch', 'Push that same HEAD');
  });

  test('the check before the commit fails when it could not check everything (RB-08)', () => {
    const script = '.github/scripts/verify-version-sync.sh';
    const commands = [...text.matchAll(/`([^`\n]*verify-version-sync\.sh)`/g)].map((m) => m[1]);
    expect(commands).toHaveLength(2);
    const root = sandbox({
      'package.json': '{"version":"1.0.0"}',
      'templates/manifest.json': '{"version":"1.0.0"}',
      [script]: '',
    });
    copyFileSync(join(REPO, script), join(root, script));
    // the script asks git for the root of the repository
    writeFileSync(join(root, 'git'), `#!/bin/sh\necho "${root}"\n`);
    chmodSync(join(root, 'git'), 0o755);
    const PATH = `${root}:${process.env.PATH}`;
    for (const command of commands) expect(run(command, root, { PATH }).code).toBe(1);
    const lock = '{"generatorVersion":"1.0.0","templateVersion":"1.0.0"}';
    writeFileSync(join(root, '.omcustom.lock.json'), lock);
    for (const command of commands) expect(run(command, root, { PATH }).code).toBe(0);
  });

  test('makes no commit after a failed check, and no tag without the commit', () => {
    const steps = text.slice(text.indexOf('## Workflow'), text.indexOf('### Version Files'));
    order(
      steps,
      '5. Run the version check (see "Version Files"). If it fails: stop and report. No commit, no tag',
      '6. With --no-commit: stop here',
      '7. Create version commit',
      '8. Create git tag, only if step 7 succeeded'
    );
    expect(text).toContain('with any other exit code there is no commit');
    expect(text).not.toMatch(/continue on failure/i);
  });

  test('never deletes a remote tag', () => {
    expect(text).not.toMatch(/git push\b.*(:refs|--delete|-d\b)/);
    expect(text).toContain('Do not delete or move it');
  });
});

describe('examples that are calls of a skill (A-31, B-25)', () => {
  const NAMES = ['npm-version', 'optimize-bundle', 'optimize-analyze'];

  function exampleCalls(name: string): string[] {
    const text = skillText(name);
    const examples =
      text.slice(text.indexOf('## Examples')).match(/```text\n([\s\S]*?)```/)?.[1] ?? '';
    return examples.split('\n').filter((line) => line !== '' && !line.startsWith('#'));
  }

  test('optimize-analyze shows report calls alongside ordinary analysis', () => {
    const calls = exampleCalls('optimize-analyze');
    const reports = calls.filter((call) =>
      /^\/(omcustom:)?optimize-analyze --report( |$)/.test(call)
    );
    expect(reports.length).toBeGreaterThan(2);
    expect(calls.length - reports.length).toBeGreaterThan(2);
  });

  test.each(NAMES)('%s does not show itself as a shell command', (name) => {
    const calls = exampleCalls(name);
    expect(calls.length).toBeGreaterThan(2);
    for (const call of calls) expect(call).toMatch(new RegExp(`^/(omcustom:)?${name}( |$)`));
  });
});
