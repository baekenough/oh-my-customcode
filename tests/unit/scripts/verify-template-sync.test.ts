/**
 * Tests for .github/scripts/verify-template-sync.sh, and (#2148) for verify-wiki-sync.sh,
 * verify-version-sync.sh and lib/source-hash.sh, which share its rule that a check without a jq
 * result fails in CI.
 *
 * templates/CLAUDE.md must stay byte-identical to the root CLAUDE.md. The script runs in
 * release.yml and in the ci.yml "Template Sync" job; the repository-tree assertion below also
 * catches a stale copy in a local test run.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  cpSync,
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
import { dirname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'verify-template-sync.sh');
const WIKI_SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'verify-wiki-sync.sh');
const VERSION_SCRIPT = join(REPO_ROOT, '.github', 'scripts', 'verify-version-sync.sh');
const HASH_LIB = join(REPO_ROOT, '.github', 'scripts', 'lib', 'source-hash.sh');
const FIX_COMMAND = 'cp CLAUDE.md templates/CLAUDE.md';
const ENTRY_DOC = '.claude/agents/ # (1 파일)\n.claude/skills/ # (1 디렉토리)\n';
/** Folders and files that verify-template-sync.sh compares completely, with one file for each. */
const COPIED = {
  agents: '.claude/agents/a.md',
  rules: '.claude/rules/MUST-x.md',
  skills: '.claude/skills/one/SKILL.md',
  schemas: '.claude/schemas/tool.json',
  'output-styles': '.claude/output-styles/style.md',
  guides: 'guides/topic/README.md',
  'hooks/scripts': '.claude/hooks/scripts/run.sh',
};
const SINGLE_FILES = ['CLAUDE.md', '.claude/hooks/hooks.json', '.claude/statusline.sh'];

interface RunResult {
  status: number | null;
  output: string;
}

let fixture: string;

function put(path: string, content: string): void {
  const target = join(fixture, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, content);
}

/** Runs a script as on a developer machine: CI is empty unless `env` sets it. */
function run(args: string[], env: Record<string, string> = {}): RunResult {
  const r = spawnSync('bash', args, {
    cwd: fixture,
    encoding: 'utf8',
    timeout: 20000,
    env: { ...process.env, CI: '', ...env },
  });
  return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

function runScript(env: Record<string, string> = {}): RunResult {
  return run([SCRIPT], env);
}

/** Creates a directory of executable stubs, given as shell bodies, to put in front of PATH. */
function stubDir(stubs: Record<string, string>): string {
  const dir = mkdtempSync(join(fixture, 'stubs-'));
  for (const [name, body] of Object.entries(stubs)) {
    writeFileSync(join(dir, name), `#!/bin/bash\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

/** A PATH on which `tool` runs `body` when its arguments match the shell pattern. */
function pathWith(tool: string, pattern: string, body: string): string {
  const real = Bun.which(tool);
  const stub = `real="${real}"\ncase "$*" in ${pattern}) ${body} ;; esac\nexec "$real" "$@"`;
  return `${stubDir({ [tool]: stub })}:${process.env.PATH}`;
}

/**
 * `tool` prints only the first complete entry of its NUL-separated list and exits with 7. The rest
 * looks like a valid shorter list, so only the exit code shows the failure (RB-17).
 */
function pathWithPartial(tool: string, pattern: string): string {
  const first = `{ IFS= read -r -d '' entry; printf '%s\\0' "$entry"; cat > /dev/null; }`;
  return pathWith(tool, pattern, `"$real" "$@" | ${first}; exit 7`);
}

/** `tool` does all of its work and then exits with 7. */
function pathWithExitCode(tool: string, pattern: string): string {
  return pathWith(tool, pattern, '"$real" "$@"; exit 7');
}

/** A PATH that holds the tools the scripts use, but not jq. macOS ships jq in /usr/bin. */
function pathWithoutJq(): string {
  const dir = mkdtempSync(join(fixture, 'no-jq-'));
  const tools =
    'awk basename bash bun cat cmp dirname find grep mktemp mv rm sed shasum sha256sum sort wc xargs';
  for (const tool of tools.split(' ')) {
    const path = Bun.which(tool);
    if (path) symlinkSync(path, join(dir, tool));
  }
  return dir;
}

/** The same missing result must be a warning with exit 0 locally and an error with exit 1 in CI. */
function expectUnavailable(
  runWith: (env: Record<string, string>) => RunResult,
  ...messages: string[]
): void {
  const local = runWith({ CI: '' });
  expect(local.status, local.output).toBe(0);
  expect(local.output).toContain('::warning::');
  for (const message of messages) expect(local.output).toContain(message);

  const ci = runWith({ CI: 'true' });
  expect(ci.status, ci.output).toBe(1);
  expect(ci.output).toContain('::error::');
  for (const message of messages) expect(ci.output).toContain(message);
}

/** Smallest tree the scripts accept. */
beforeEach(() => {
  fixture = mkdtempSync(join(tmpdir(), 'verify-template-sync-'));
  for (const prefix of ['', 'templates/']) {
    for (const path of Object.values(COPIED)) put(`${prefix}${path}`, '> **ID**: R001\n');
    for (const path of SINGLE_FILES) put(`${prefix}${path}`, ENTRY_DOC);
    put(`${prefix}.github/workflows/ci.yml`, 'name: ci\n');
    put(`${prefix}.github/scripts/check.sh`, 'true\n');
  }
  put('templates/manifest.json', '{"components":[{"name":"guides","files":1}]}\n');
});

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true });
});

describe('verify-template-sync.sh entry doc copy', () => {
  it('passes when templates/CLAUDE.md is byte-identical', () => {
    const r = runScript();
    expect(r.status, r.output).toBe(0);
  });

  it('fails on a stale copy, names both files and the fix, and the fix clears it', () => {
    // One byte short: only the trailing newline differs.
    put('templates/CLAUDE.md', ENTRY_DOC.trimEnd());

    const stale = runScript();
    expect(stale.status, stale.output).toBe(1);
    expect(stale.output).toContain('templates/CLAUDE.md differs from CLAUDE.md');
    expect(stale.output).toContain(FIX_COMMAND);

    copyFileSync(join(fixture, 'CLAUDE.md'), join(fixture, 'templates', 'CLAUDE.md'));
    const fixed = runScript();
    expect(fixed.status, fixed.output).toBe(0);
  });

  it('fails when a single file is missing on either side or on both', () => {
    for (const sides of [[''], ['templates/'], ['', 'templates/']]) {
      const files = sides.flatMap((side) => SINGLE_FILES.map((path) => `${side}${path}`));
      for (const file of files) rmSync(join(fixture, file));
      const r = runScript({ CI: 'true' });
      expect(r.status, r.output).toBe(1);
      for (const path of SINGLE_FILES) {
        expect(r.output).toContain(`${path} or templates/${path} is missing`);
      }
      for (const file of files) put(file, ENTRY_DOC);
    }
  });

  it('checks the documented numbers and reports when CLAUDE.md states none', () => {
    const write = (text: string): void =>
      SINGLE_FILES.slice(0, 1).forEach((path) => {
        put(path, text);
        put(`templates/${path}`, text);
      });
    write(ENTRY_DOC.replace('1 디렉토리', '2 디렉토리'));
    const wrong = runScript();
    expect(wrong.status, wrong.output).toBe(1);
    expect(wrong.output).toContain('CLAUDE.md states 2 skills, the repository has 1');

    write(ENTRY_DOC);
    const PATH = pathWithExitCode('sed', '*');
    expectUnavailable((env) => runScript({ ...env, PATH }), 'CLAUDE.md could not be read');

    write('# Entry doc\n');
    expectUnavailable(runScript, 'CLAUDE.md states no number of agents');
  });
});

describe('verify-template-sync.sh folders (#2148)', () => {
  // The script reports everything it finds, so one run can show the same defect in every folder.
  const folders = Object.entries(COPIED).map(([label, path]) => ({
    label,
    path,
    root: label === 'guides' ? 'guides' : `.claude/${label}`,
  }));

  /** Runs the script once: it must fail and report `message` for every folder. */
  function expectForAll(message: (folder: (typeof folders)[number]) => string): void {
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    for (const folder of folders) expect(r.output).toContain(message(folder));
  }

  it('reports a changed file in every folder', () => {
    for (const { path } of folders) put(`templates/${path}`, 'other\n');
    expectForAll(
      ({ label, root, path }) => `Content drift in ${label}: ${path.slice(root.length + 1)} (`
    );
  });

  it('reports a file that only the copy has, and an incomplete list of the copies (B-07)', () => {
    for (const { root } of folders) put(`templates/${root}/only copy.txt`, 'x\n');
    expectForAll(({ label }) => `Orphan template file in ${label}: only copy.txt`);
    // The orphans are still there, but the lists end early.
    const PATH = pathWithPartial('find', '"templates/.claude/"*|"templates/guides "*');
    expectUnavailable(
      (env) => runScript({ ...env, PATH }),
      ...folders.map((f) => `${f.label}: the files of templates/${f.root} could not be listed`)
    );
  });

  it('reports a file without a copy, and an incomplete list of the sources (B-07)', () => {
    for (const { root } of folders) put(`${root}/two\nlines.txt`, 'x\n');
    expectForAll(({ label }) => `Template missing for ${label}: two\nlines.txt`);
    const PATH = pathWithPartial('find', '".claude/"*-prune*|"guides "*-prune*');
    expectUnavailable(
      (env) => runScript({ ...env, PATH }),
      ...folders.map((f) => `${f.label}: the files of ${f.root} could not be listed`)
    );
  });

  it('fails when a folder is empty or missing on one side or on both', () => {
    for (const roots of [['.claude/rules'], ['templates/.claude/rules', '.claude/rules']]) {
      for (const root of roots) rmSync(join(fixture, root), { recursive: true, force: true });
      const missing = runScript();
      expect(missing.status, missing.output).toBe(1);
      expect(missing.output).toContain(
        'rules: .claude/rules or templates/.claude/rules does not exist'
      );
      for (const root of roots) mkdirSync(join(fixture, root), { recursive: true });
      const empty = runScript();
      expect(empty.status, empty.output).toBe(1);
      expect(empty.output).toContain('rules: no files in .claude/rules');
    }
  });

  it('partial copies: a file without a copy is fine, a changed or left-over copy is not', () => {
    put('.github/workflows/internal.yml', 'x\n');
    put('.github/scripts/lib/internal.sh', 'x\n');
    expect(runScript({ CI: 'true' }).status).toBe(0);
    const labels = ['.github/workflows', '.github/scripts'];
    for (const label of labels) put(`templates/${label}/old.yml`, 'x\n');
    const orphan = runScript();
    expect(orphan.status, orphan.output).toBe(1);
    for (const label of labels) {
      expect(orphan.output).toContain(`Orphan template file in ${label}: old.yml`);
    }
    const PATH = pathWithPartial('find', '"templates/.github/"*');
    expectUnavailable(
      (env) => runScript({ ...env, PATH }),
      ...labels.map((label) => `${label}: the files of templates/${label} could not be listed`)
    );
    for (const label of labels) put(`${label}/old.yml`, 'y\n');
    const changed = runScript();
    expect(changed.status, changed.output).toBe(1);
    for (const label of labels) {
      expect(changed.output).toContain(`Content drift in ${label}: old.yml`);
    }
  });
});

describe('verify-template-sync.sh skill files (#2148)', () => {
  const HELPER = '.claude/skills/pipeline/labels.md';

  beforeEach(() => {
    for (const prefix of ['', 'templates/']) {
      rmSync(join(fixture, `${prefix}.claude/skills/one`), { recursive: true });
      put(`${prefix}.claude/skills/pipeline/SKILL.md`, 'skill\n');
      put(`${prefix}${HELPER}`, 'labels\n');
      put(`${prefix}.claude/skills/pipeline/a/b/deep.txt`, 'deep\n');
    }
  });

  it('passes when every file below a skill folder has an identical copy', () => {
    const r = runScript();
    expect(r.status, r.output).toBe(0);
  });

  it('fails when a helper file differs', () => {
    put(`templates/${HELPER}`, 'other\n');
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('Content drift in skills: pipeline/labels.md');
  });

  it('fails when a deeply nested file is missing in the template', () => {
    rmSync(join(fixture, 'templates/.claude/skills/pipeline/a/b/deep.txt'));
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('Template missing for skills: pipeline/a/b/deep.txt');
  });

  it('fails when only the template has a file', () => {
    put('templates/.claude/skills/pipeline/left-over.md', 'old\n');
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('Orphan template file in skills: pipeline/left-over.md');
  });

  it('fails when a skill folder is renamed on one side only, which keeps the count equal', () => {
    rmSync(join(fixture, 'templates/.claude/skills/pipeline'), { recursive: true });
    put('templates/.claude/skills/pipeline-new/SKILL.md', 'skill\n');
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('Template missing for skills: pipeline/SKILL.md');
    expect(r.output).toContain('Orphan template file in skills: pipeline-new/SKILL.md');
  });

  it('ignores files that git ignores', () => {
    put('.claude/skills/pipeline/.DS_Store', 'x');
    put('.claude/skills/pipeline/scripts/__pycache__/a.pyc', 'x');
    put('templates/.claude/skills/pipeline/node_modules/x/index.js', 'x');
    const r = runScript();
    expect(r.status, r.output).toBe(0);
  });
});

describe('verify-template-sync.sh skillOverrides (#2148)', () => {
  it('passes for existing skills, plugin keys and settings without overrides', () => {
    for (const settings of [
      { skillOverrides: { one: 'off', 'templates:one': 'off', 'plugin:thing': 'off' } },
      {},
    ]) {
      put('.claude/settings.json', JSON.stringify(settings));
      const r = runScript({ CI: 'true' });
      expect(r.status, r.output).toBe(0);
    }
  });

  it('fails for a key whose skill folder is gone', () => {
    put('.claude/settings.json', '{"skillOverrides":{"templates:gone":"off"}}');
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('names a skill that does not exist: gone');
  });

  it('fails when the settings file is not JSON', () => {
    put('.claude/settings.json', '{');
    const r = runScript();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('.claude/settings.json is not readable by jq');
  });
});

describe('verify-template-sync.sh without a jq result (#2148)', () => {
  const NO_GUIDES_ENTRY = '{"components":[]}\n';

  it('fails when the manifest is not JSON, locally and in CI', () => {
    put('templates/manifest.json', '{');
    for (const CI of ['', 'true']) {
      const r = runScript({ CI });
      expect(r.status, r.output).toBe(1);
      expect(r.output).toContain('templates/manifest.json is missing or not readable by jq');
    }
  });

  it('warns locally and fails in CI when the guides count is empty', () => {
    put('templates/manifest.json', NO_GUIDES_ENTRY);
    expectUnavailable((env) => runScript(env), 'jq found no components[name=guides].files entry');
  });

  it('warns locally and fails in CI when jq is missing', () => {
    put('.claude/settings.json', '{}');
    const PATH = pathWithoutJq();
    expectUnavailable(
      (env) => runScript({ ...env, PATH }),
      'guides count not verified',
      'skillOverrides in .claude/settings.json'
    );
  });
});

const INDEX = { total_pages: 4, skills: 1, agents: 1, rules: 1, guides: 1 };

/** Writes wiki/index.yaml. A key whose value is undefined is left out. */
function putIndex(changes: Partial<Record<keyof typeof INDEX, number | string>>): void {
  const line = (key: keyof typeof INDEX, indent: string): string => {
    const value = key in changes ? changes[key] : INDEX[key];
    return value === undefined ? '' : `${indent}${key}: ${value}\n`;
  };
  const counts = (['skills', 'agents', 'rules', 'guides'] as const).map((k) => line(k, '    '));
  const pages = 'pages:\n  counts:\n    title: "x"\n';
  put(
    'wiki/index.yaml',
    `meta:\n${line('total_pages', '  ')}  counts:\n${counts.join('')}    # guides: note\n${pages}`
  );
}

/** Writes the smallest repository verify-wiki-sync.sh accepts, with its own copy of the scripts. */
function putWikiRepo(): void {
  for (const page of ['agents/a', 'skills/one', 'rules/r001', 'guides/topic']) {
    put(`wiki/${page}.md`, 'page\n');
  }
  putIndex({});
  // The link check is a separate script with its own tests.
  put('scripts/verify-wiki-links.ts', 'console.log("links checked");\n');
  mkdirSync(join(fixture, '.github/scripts/lib'), { recursive: true });
  copyFileSync(WIKI_SCRIPT, join(fixture, '.github/scripts/verify-wiki-sync.sh'));
  copyFileSync(HASH_LIB, join(fixture, '.github/scripts/lib/source-hash.sh'));
}

function runWiki(env: Record<string, string> = {}): RunResult {
  return run([join(fixture, '.github/scripts/verify-wiki-sync.sh')], env);
}

function generate(out: string, env: Record<string, string> = {}): RunResult {
  return run([join(fixture, '.github/scripts/lib/source-hash.sh'), 'generate', out], env);
}

describe('verify-wiki-sync.sh (#2148)', () => {
  const MANIFEST = 'wiki/.source-hashes.json';

  let seeded: string | undefined;

  beforeEach(() => {
    putWikiRepo();
    if (seeded === undefined) {
      const r = generate(MANIFEST);
      expect(r.status, r.output).toBe(0);
      seeded = readFileSync(join(fixture, MANIFEST), 'utf8');
    }
    // The fixture is the same for every test, so its manifest is generated only once.
    put(MANIFEST, seeded);
  });

  it('passes on a synchronized repository, locally and in CI', () => {
    for (const CI of ['', 'true']) {
      const r = runWiki({ CI });
      expect(r.status, r.output).toBe(0);
      expect(r.output).toContain('[OK] no content drift detected');
      expect(r.output).toContain('links checked');
    }
  });

  it('still fails on real drift: changed, new and deleted sources', () => {
    put('.claude/skills/one/SKILL.md', 'changed\n');
    put('guides/topic/extra.md', 'more\n');
    put(
      MANIFEST,
      readFileSync(join(fixture, MANIFEST), 'utf8').replace('{', '{\n  ".claude/agents/z.md": "0",')
    );
    const r = runWiki();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('STALE wiki page for changed source: .claude/skills/one/SKILL.md');
    expect(r.output).toContain('ORPHAN in manifest (source deleted?): .claude/agents/z.md');
    expect(r.output).toContain('3 content-drift item(s)');
  });

  it('reports a changed, new and deleted .md file of a skill, but no script', () => {
    const plain = '.claude/skills/one/notes.md';
    const spaced = '.claude/skills/one/reference/two words.md';
    const drift = (): string[] =>
      runWiki()
        .output.split('\n')
        .filter((line) => line.startsWith('::warning::content-drift'))
        .map((line) => line.replace(/^::warning::content-drift: | — remedy.*$/g, ''));

    put(plain, 'text\n');
    put(spaced, 'text\n');
    put('.claude/skills/one/scripts/run.sh', 'true\n');
    expect(drift()).toEqual([
      `NEW source not in manifest: ${plain}`,
      `NEW source not in manifest: ${spaced}`,
    ]);

    expect(generate(MANIFEST).status).toBe(0);
    put('.claude/skills/one/scripts/run.sh', 'false\n');
    put('.claude/skills/one/scripts/new.py', 'pass\n');
    const clean = runWiki();
    expect(clean.status, clean.output).toBe(0);

    put(spaced, 'changed\n');
    expect(drift()).toEqual([`STALE wiki page for changed source: ${spaced}`]);
    expect(runWiki().status).toBe(1);

    rmSync(join(fixture, spaced));
    expect(drift()).toEqual([`ORPHAN in manifest (source deleted?): ${spaced}`]);
    expect(runWiki().status).toBe(1);
  });

  it('fails on a page whose agent, skill or rule is gone (RB-15)', () => {
    for (const [category, page] of [
      ['agents', 'gone.md'],
      ['skills', 'gone.md'],
      ['rules', 'r002.md'],
    ]) {
      put(`wiki/${category}/${page}`, 'page\n');
      putIndex({ total_pages: 5, [category]: 2 });
      const r = runWiki({ CI: 'true' });
      expect(r.status, r.output).toBe(1);
      expect(r.output).toContain(`ORPHAN: wiki/${category}/${page}`);
      expect(r.output.match(/ORPHAN/g)).toHaveLength(1);
      rmSync(join(fixture, 'wiki', category, page));
    }
    // A guide topic can have several pages, so an additional one is no orphan.
    put('wiki/guides/topic-details.md', 'page\n');
    putIndex({ total_pages: 5, guides: 2 });
    const guides = runWiki({ CI: 'true' });
    expect(guides.status, guides.output).toBe(0);
  });

  it('warns locally and fails in CI when jq is missing', () => {
    const PATH = pathWithoutJq();
    expectUnavailable((env) => runWiki({ ...env, PATH }), 'jq not available');
  });

  it('warns locally and fails in CI when jq prints nothing', () => {
    const PATH = `${stubDir({ jq: 'exit 0' })}:${process.env.PATH}`;
    expectUnavailable((env) => runWiki({ ...env, PATH }), 'no current source hashes');
  });

  it('warns locally and fails in CI when only the comparison prints nothing', () => {
    const real = Bun.which('jq');
    const stub = `case "$*" in *COMPARED*) exit 0 ;; esac\nexec "${real}" "$@"`;
    const PATH = `${stubDir({ jq: stub })}:${process.env.PATH}`;
    expectUnavailable((env) => runWiki({ ...env, PATH }), 'jq returned no comparison');
  });

  it('warns locally and fails in CI when the manifest is absent or not one JSON object', () => {
    const manifest = readFileSync(join(fixture, MANIFEST), 'utf8');
    for (const text of ['{', `${manifest}${manifest}`, '']) {
      put(MANIFEST, text);
      expectUnavailable(runWiki, 'not one JSON object');
    }
    rmSync(join(fixture, MANIFEST));
    expectUnavailable(runWiki, `${MANIFEST} absent`);
  });

  it('fails on an empty manifest: every source is new', () => {
    put(MANIFEST, '{}');
    const r = runWiki();
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('NEW source not in manifest: .claude/skills/one/SKILL.md');
  });

  it('fails when the library is absent', () => {
    rmSync(join(fixture, '.github/scripts/lib/source-hash.sh'));
    for (const CI of ['', 'true']) expect(runWiki({ CI }).status).not.toBe(0);
  });

  it('works in TMPDIR, also on macOS, and leaves nothing there', () => {
    // macOS ignores TMPDIR for `mktemp -d` without a template.
    const tmp = join(fixture, 'tmp');
    const log = join(fixture, 'mktemp.log');
    mkdirSync(tmp);
    const stub = `made=$("${Bun.which('mktemp')}" "$@") || exit; echo "$made" | tee -a "${log}"`;
    const env = { TMPDIR: tmp, PATH: `${stubDir({ mktemp: stub })}:${process.env.PATH}` };
    for (const run of [runScript, runWiki]) {
      const r = run(env);
      expect(r.status, r.output).toBe(0);
    }
    const names = readFileSync(log, 'utf8').trimEnd().split('\n');
    expect(names.map((path) => path.replace(/\.\w+$/, ''))).toEqual(
      ['template-sync', 'wiki-sync', 'source-hash'].map((name) => join(tmp, `omcustom-${name}`))
    );
    expect(readdirSync(tmp)).toEqual([]);
  });

  it('does not take a result that it cannot write for "no drift" (B-26)', () => {
    // The script once reported drift through a file only: when that failed, it passed.
    put('.claude/skills/one/SKILL.md', 'changed\n');
    const real = Bun.which('mktemp');
    const stub = `made=$("${real}" "$@") || exit
case "$made" in *omcustom-wiki-sync.*) mkdir "$made/drift" ;; esac # nothing can be written there
echo "$made"`;
    const PATH = `${stubDir({ mktemp: stub })}:${process.env.PATH}`;
    expectUnavailable((env) => {
      const r = runWiki({ ...env, PATH });
      expect(r.output).not.toContain('no content drift detected');
      return r;
    }, 'content drift');
  });

  it('warns locally and fails in CI when a list ends early (B-03)', () => {
    const lists = {
      '".claude/agents "*': 'the agents could not be listed',
      '".claude/skills "*SKILL.md*': 'the skills could not be listed',
      '".claude/rules "*': 'the rules could not be listed',
      '"guides "*"-type d"*': 'the guides could not be listed',
      '"wiki "*': 'the wiki pages could not be listed',
      '"wiki/guides "*': 'the wiki pages in guides could not be listed',
    };
    // Pages are compared with the sources, so their lists need complete lists of the sources.
    const folders = ['wiki/agents', 'wiki/skills', 'wiki/rules'];
    const pages = pathWithPartial('find', folders.map((f) => `"${f} "*-maxdepth*`).join('|'));
    expectUnavailable(
      (env) => runWiki({ ...env, PATH: pages }),
      ...folders.map((f) => `the pages in ${f} could not be listed`)
    );
    const all = pathWithPartial('find', Object.keys(lists).join('|'));
    expectUnavailable((env) => runWiki({ ...env, PATH: all }), ...Object.values(lists));
    for (const pattern of ['".claude/skills "*-prune*', '"guides "*-prune*']) {
      const PATH = pathWithPartial('find', pattern);
      expectUnavailable((env) => runWiki({ ...env, PATH }), 'no current source hashes');
    }
  });

  const KEYS = Object.keys(INDEX) as Array<keyof typeof INDEX>;
  const allKeys = (value: string): Record<string, string> =>
    Object.fromEntries(KEYS.map((key) => [key, value]));

  it('warns locally and fails in CI when index.yaml lacks a number (B-10)', () => {
    for (const write of [
      () => put('wiki/index.yaml', 'meta: {}\n'),
      () => putIndex(allKeys('many')),
    ]) {
      write();
      expectUnavailable(
        runWiki,
        ...KEYS.map((key) => `wiki/index.yaml states no number for ${key}`)
      );
      expect(runWiki().output).not.toContain('[OK] total_pages');
    }
  });

  it('reads only whole numbers at the exact place in index.yaml (B-10)', () => {
    const block = (indent: string): string =>
      `${indent}total_pages: 4\n${indent}counts:\n` +
      ['skills', 'agents', 'rules', 'guides'].map((key) => `${indent}  ${key}: 1\n`).join('');
    for (const text of [
      `pages:\n${block('  ')}`,
      `meta:\n  updated: x\npages:\n${block('  ')}`,
      `meta:\n  other:\n${block('    ')}`,
      `meta:\n${block('  ').replace(/(\d)$/gm, '$1 apples')}`,
      `meta:\n${block('  ').replace(/(\d)$/gm, '"$1"')}`,
      `meta:\n${block('  ').replace(/(\d)$/gm, '$1#x')}`,
      `meta:\n${block('  ')}${block('  ')}`,
    ]) {
      put('wiki/index.yaml', text);
      const r = runWiki({ CI: 'true' });
      expect([text, r.status]).toEqual([text, 1]);
      for (const key of KEYS) {
        expect(r.output).toContain(`wiki/index.yaml states no number for ${key}`);
      }
    }
    const comments = block('  ').replace(/(\d)$/gm, '$1   # note');
    put('wiki/index.yaml', `# x\nmeta: # y\n  # z\n${comments}pages:\n${block('  ')}`);
    const good = runWiki({ CI: 'true' });
    expect(good.status, good.output).toBe(0);
  });

  it('does not trust the output of a tool that fails while reading (RB-12)', () => {
    const PATH = pathWithExitCode('awk', '*');
    expectUnavailable((env) => runWiki({ ...env, PATH }), 'wiki/index.yaml could not be read');
    const rules = pathWithExitCode('sed', '*');
    expectUnavailable((env) => runWiki({ ...env, PATH: rules }), 'MUST-x.md could not be read');
  });

  it('fails when index.yaml states a wrong number', () => {
    putIndex(allKeys('9'));
    const r = runWiki();
    expect(r.status, r.output).toBe(1);
    for (const key of KEYS) {
      expect(r.output).toContain(`wiki/index.yaml ${key} drift: index.yaml 9, actual`);
    }
  });
});

describe('source-hash.sh generate (#2148)', () => {
  const OUT = 'out.json';

  beforeEach(putWikiRepo);

  function entries(): Record<string, string> {
    const r = generate(OUT);
    expect(r.status, r.output).toBe(0);
    return JSON.parse(readFileSync(join(fixture, OUT), 'utf8'));
  }

  /** Keys whose value differs between two results, new and deleted ones included. */
  function changed(before: Record<string, string>, after: Record<string, string>): string[] {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...keys].filter((key) => before[key] !== after[key]).sort();
  }

  it('records the SHA-256 of a file', () => {
    const digest = new Bun.CryptoHasher('sha256').update('> **ID**: R001\n').digest('hex');
    const { 'guides/topic': guide, 'CLAUDE.md': entry, ...files } = entries();
    expect(files).toEqual({
      '.claude/agents/a.md': digest,
      '.claude/rules/MUST-x.md': digest,
      '.claude/skills/one/SKILL.md': digest,
    });
    expect(guide).toMatch(/^[0-9a-f]{64}$/);
    expect(entry).toBe(new Bun.CryptoHasher('sha256').update(ENTRY_DOC).digest('hex'));
  });

  it('notices a renamed guide file and text that moves between two files (B-33)', () => {
    put('guides/topic/a.md', 'ab');
    put('guides/topic/b.md', 'c');
    put('guides/topic-two/a.md', 'x');
    const first = entries();
    put('guides/topic/a.md', 'a');
    put('guides/topic/b.md', 'bc');
    const moved = entries();
    expect(changed(first, moved)).toEqual(['guides/topic']);
    rmSync(join(fixture, 'guides/topic/b.md'));
    put('guides/topic/c.md', 'bc');
    expect(changed(moved, entries())).toEqual(['guides/topic']);
  });

  it('tracks CLAUDE.md and workflow files at any depth (B-31)', () => {
    const part = '.claude/skills/pipeline/workflows/auto-dev/group/part.yaml';
    put('.claude/skills/pipeline/workflows/top.yaml', 'a\n');
    put(part, 'a\n');
    const first = entries();
    put(part, 'b\n');
    put('CLAUDE.md', 'b\n');
    expect(changed(first, entries())).toEqual([part, 'CLAUDE.md']);
  });

  it('fails and keeps the existing file when a list or a hash fails (B-03, B-08)', () => {
    put(OUT, 'old\n');
    const hashStub = (body: string): string =>
      `${stubDir({ shasum: body, sha256sum: body })}:${process.env.PATH}`;
    for (const [name, PATH] of Object.entries({
      'skill list': pathWithPartial('find', '".claude/skills "*'),
      'guide list': pathWithPartial('find', '"guides "*'),
      'sort of the list': pathWithExitCode('sort', '"-z "*'),
      'sort of the entries': pathWithExitCode('sort', '"/"*'),
      'hash command fails': hashStub('exit 8'),
      'hash command fails after its output': hashStub(
        `for f; do [ -f "$f" ] && printf '%064d  %s\\n' 0 "$f"; done; exit 8`
      ),
      'no digest': hashStub('for f; do [ -f "$f" ] && echo hello; done; exit 0'),
      'too few digests': hashStub(`printf '%064d  x\\n' 0`),
    })) {
      const r = generate(OUT, { PATH });
      expect([name, r.status], r.output).toEqual([name, 1]);
      expect(r.output).toContain(`${OUT} not written`);
      expect(readFileSync(join(fixture, OUT), 'utf8')).toBe('old\n');
    }
  });

  it('fails when the list lacks its last entry (RB-17)', () => {
    put('.claude/skills/one/reference/last.md', 'x\n');
    put('guides/zoo/README.md', 'x\n');
    put(OUT, 'old\n');
    for (const folder of ['.claude/skills', 'guides']) {
      const r = generate(OUT, { PATH: pathWithPartial('find', `"${folder} "*`) });
      expect([folder, r.status], r.output).toEqual([folder, 1]);
      expect(readFileSync(join(fixture, OUT), 'utf8')).toBe('old\n');
    }
  });

  it('fails when the target is a folder, and writes nothing into it (RB-14)', () => {
    mkdirSync(join(fixture, OUT));
    const r = generate(OUT);
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain(`${OUT} not written`);
    expect(readdirSync(join(fixture, OUT))).toEqual([]);
    expect(readdirSync(fixture).filter((name) => name.includes('.tmp.'))).toEqual([]);
  });

  it('fails when the target was not replaced although mv reports success (RB-14)', () => {
    put(OUT, 'old\n');
    const r = generate(OUT, { PATH: `${stubDir({ mv: 'exit 0' })}:${process.env.PATH}` });
    expect(r.status, r.output).toBe(1);
  });

  it('fails when a source cannot be read or recorded', () => {
    symlinkSync('nowhere.md', join(fixture, '.claude/agents/broken.md'));
    expect(generate(OUT).status).toBe(1);
    rmSync(join(fixture, '.claude/agents/broken.md'));
    put('.claude/agents/two\nlines.md', 'x\n');
    const r = generate(OUT);
    expect(r.status).toBe(1);
    expect(r.output).toContain('a tab or line break in a file name');
  });

  it('fails when one source folder is missing or empty', () => {
    for (const root of ['.claude/agents', '.claude/rules', '.claude/skills', 'guides']) {
      cpSync(join(fixture, root), join(fixture, 'saved'), { recursive: true });
      rmSync(join(fixture, root), { recursive: true });
      expect([root, generate(OUT).status]).toEqual([root, 1]);
      mkdirSync(join(fixture, root));
      const empty = generate(OUT);
      expect([root, empty.status]).toEqual([root, 1]);
      expect(empty.output).toContain(`no source files found in ${root}`);
      rmSync(join(fixture, root), { recursive: true });
      cpSync(join(fixture, 'saved'), join(fixture, root), { recursive: true });
      rmSync(join(fixture, 'saved'), { recursive: true });
    }
    expect(existsSync(join(fixture, OUT))).toBe(false);
  });

  it('hashes files in workflows/auto-dev/ next to the workflow file', () => {
    const workflows = '.claude/skills/pipeline/workflows';
    put(`${workflows}/auto-dev.yaml`, 'name: auto-dev\n');
    expect(generate(OUT).status).toBe(0);
    const before = Object.keys(JSON.parse(readFileSync(join(fixture, OUT), 'utf8')));
    expect(before).toContain(`${workflows}/auto-dev.yaml`);

    put(`${workflows}/auto-dev/release.md`, 'step\n');
    expect(generate(OUT).status).toBe(0);
    const after = Object.keys(JSON.parse(readFileSync(join(fixture, OUT), 'utf8')));
    expect(after.filter((key) => !before.includes(key))).toEqual([
      `${workflows}/auto-dev/release.md`,
    ]);
  });

  it('writes the same file whatever the creation order, and each path once', () => {
    const files = ['b.md', 'a b.md', 'a/c.md', 'a.md', 'B.md2', 'node_modules/x/README.md'];
    const make = (names: string[]): string => {
      rmSync(join(fixture, '.claude/skills/one'), { recursive: true });
      put('.claude/skills/one/SKILL.md', 'skill\n');
      for (const name of names) put(`.claude/skills/one/${name}`, `${name}\n`);
      expect(generate(OUT).status).toBe(0);
      return readFileSync(join(fixture, OUT), 'utf8');
    };
    const text = make(files);
    expect(make([...files].reverse())).toBe(text);
    const keys = Object.keys(JSON.parse(text)).filter((key) => key.startsWith('.claude/skills/'));
    expect(keys.map((key) => key.replace('.claude/skills/one/', '')).sort()).toEqual(
      ['SKILL.md', 'a b.md', 'a.md', 'a/c.md', 'b.md'].sort()
    );
  });

  it('fails and keeps the existing file when jq is missing or prints nothing', () => {
    put(OUT, 'old\n');
    for (const PATH of [
      pathWithoutJq(),
      `${stubDir({ jq: 'exit 0' })}:${process.env.PATH}`,
      `${stubDir({ jq: 'exit 5' })}:${process.env.PATH}`,
    ]) {
      const r = generate(OUT, { PATH });
      expect(r.status, r.output).not.toBe(0);
      expect(r.output).toContain(`${OUT} not written`);
      expect(readFileSync(join(fixture, OUT), 'utf8')).toBe('old\n');
    }
  });
});

describe('verify-version-sync.sh (#2148)', () => {
  const BOTH = ['', 'true'];

  function putVersions(pkg: string, manifest: string): void {
    put('package.json', pkg);
    put('templates/manifest.json', manifest);
    put('.omcustom.lock.json', '{"generatorVersion":"1.2.3","templateVersion":"1.2.3"}');
  }

  /** The script asks git only for the repository root, which is the fixture here. */
  function runVersion(CI: string, PATH = process.env.PATH ?? ''): RunResult {
    return run([VERSION_SCRIPT], { CI, PATH: `${stubDir({ git: 'pwd' })}:${PATH}` });
  }

  it('passes on equal versions, locally and in CI', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.3"}');
    for (const CI of BOTH) {
      const r = runVersion(CI);
      expect(r.status, r.output).toBe(0);
      expect(r.output).toContain('[OK] Version sync verified: 1.2.3');
    }
  });

  it('fails on different versions', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.2"}');
    const r = runVersion('');
    expect(r.status, r.output).toBe(1);
    expect(r.output).toContain('Version mismatch');
  });

  it('fails on an empty version, locally and in CI, also without a lockfile', () => {
    for (const [pkg, manifest] of [
      ['{"version":""}', '{"version":""}'],
      ['{}', '{}'],
      ['{"version":"1.2.3"}', '{}'],
      ['{', '{'],
      ['{"version":3}', '{"version":3}'],
      // jq prints the first object before it reports the broken text (B-09).
      ['{"version":"1.2.3"}\n{', '{"version":"1.2.3"}\n{'],
      ['{"version":"1.2.3"}', '{"version":"1.2.3"}\n{'],
      ['{"version":"1.2.3"}{"version":"1.2.3"}', '{"version":"1.2.3"}'],
      // Command substitution drops line breaks at the end (RB-16).
      ['{"version":"1.2.3\\n"}', '{"version":"1.2.3"}'],
      ['{"version":"1.2.3"}', '{"version":"1.2.3\\n"}'],
      ['{"version":"1.2.3\\u0000"}', '{"version":"1.2.3"}'],
      ['{"version":" 1.2.3"}', '{"version":" 1.2.3"}'],
    ]) {
      putVersions(pkg, manifest);
      rmSync(join(fixture, '.omcustom.lock.json'));
      for (const CI of BOTH) {
        const r = runVersion(CI);
        expect(r.status, r.output).toBe(1);
        expect(r.output).toContain('No version found');
      }
    }
  });

  it('fails on a lockfile that is broken or lacks a version', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.3"}');
    const good = readFileSync(join(fixture, '.omcustom.lock.json'), 'utf8');
    for (const text of [
      '{}',
      `${good}\n{`,
      good.replace('"templateVersion"', '"other"'),
      good.replaceAll('1.2.3', '1.2.3\\n'),
    ]) {
      put('.omcustom.lock.json', text);
      const r = runVersion('');
      expect(r.status, r.output).toBe(1);
      expect(r.output).toContain('No version found: .omcustom.lock.json');
    }
  });

  it('fails when jq prints nothing, locally and in CI', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.3"}');
    for (const CI of BOTH) {
      const r = runVersion(CI, `${stubDir({ jq: 'exit 0' })}:${process.env.PATH}`);
      expect(r.status, r.output).toBe(1);
    }
  });

  it('warns locally and fails in CI when jq is missing', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.3"}');
    const PATH = pathWithoutJq();
    expectUnavailable((env) => runVersion(env.CI, PATH), 'jq not installed');
  });

  it('warns locally and fails in CI when the lockfile is missing', () => {
    putVersions('{"version":"1.2.3"}', '{"version":"1.2.3"}');
    rmSync(join(fixture, '.omcustom.lock.json'));
    expectUnavailable((env) => runVersion(env.CI), '.omcustom.lock.json not found');
  });

  it('keeps the copy in scripts/ byte-identical', () => {
    const copy = readFileSync(join(REPO_ROOT, 'scripts', 'verify-version-sync.sh'));
    expect(copy.equals(readFileSync(VERSION_SCRIPT))).toBe(true);
  });
});

describe('repository entry doc copy', () => {
  it('keeps templates/CLAUDE.md byte-identical to CLAUDE.md', () => {
    const source = readFileSync(join(REPO_ROOT, 'CLAUDE.md'));
    const copy = readFileSync(join(REPO_ROOT, 'templates', 'CLAUDE.md'));
    expect(
      copy.equals(source),
      `templates/CLAUDE.md differs from CLAUDE.md. Run: ${FIX_COMMAND}`
    ).toBe(true);
  });
});
