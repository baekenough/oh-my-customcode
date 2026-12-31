/**
 * Defects of the pipeline skills (#2148, package A2). The shell blocks are taken from the skill files
 * between their BEGIN and END lines and run as written, with a fake `gh` first on PATH (no network).
 * The rows that only change wording (F11, F15, F16, K36) are checked as text.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parse } from 'yaml';
import { readAutoDev } from '../../helpers/auto-dev.js';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

const REPO = resolve(import.meta.dir, '../../..');
const AUTO_DEV = '.claude/skills/pipeline/workflows/auto-dev.yaml';
const STATE_HELPER = '.claude/hooks/scripts/omcustom-state-dir.sh';

const read = (rel: string): string => readFileSync(join(REPO, rel), 'utf8');
const skill = (name: string): string => read(`.claude/skills/${name}/SKILL.md`);

const autoDev = readAutoDev('.claude');
const pipeline = skill('pipeline');
const releasePlan = skill('release-plan');
const followup = skill('post-release-followup');
const guards = read('.claude/skills/pipeline/reference/pipeline-guards.md');
const fsd = skill('fsd');
const agent = read('.claude/agents/tracker-checkpoint.md');

/** The lines between `# BEGIN <name>` and `# END <name>`. */
function block(text: string, name: string): string {
  const lines = text.split('\n');
  const begin = lines.findIndex((l) => new RegExp(`^\\s*# BEGIN ${name}( |$)`).test(l));
  const end = lines.findIndex((l) => l.trim() === `# END ${name}`);
  expect([name, begin >= 0 && end > begin]).toEqual([name, true]);
  return lines.slice(begin + 1, end).join('\n');
}

// /bin/bash is version 3.2 on macOS.
const SHELLS = ['bash', 'zsh', '/bin/bash'].filter((sh) => Bun.which(sh) !== null);

/** Answers from the files in $FAKE; list commands cut at --limit, 30 without it, like gh. */
const FAKE_GH = `#!/bin/bash
printf '%s\\n' "$*" >> "$FAKE/calls"
limit=30; query=.
all=("$@")
for ((i = 0; i < \${#all[@]}; i++)); do
  [ "\${all[i]}" = --limit ] && limit=\${all[i+1]}
  [ "\${all[i]}" = --jq ] && query=\${all[i+1]}
done
case "$1 $2" in
  'issue view') [ -f "$FAKE/issue-$3.json" ] || { echo 'not found' >&2; exit 1; }; cat "$FAKE/issue-$3.json" ;;
  'repo view') echo own/repo ;;
  'label list') [ -f "$FAKE/labels" ] || exit 1; cat "$FAKE/labels" ;;
  'label create') [ "$3" != "$FAIL_LABEL" ] || { echo 'HTTP 422' >&2; exit 1; } ;;
  'issue create' | 'issue comment') for a in "$@"; do printf '<%s>' "$a"; done ;;
  'issue list' | 'pr list') [ -f "$FAKE/$1s.json" ] || exit 1; jq --argjson n "$limit" '.[:$n]' "$FAKE/$1s.json" ;;
  'pr view') jq -r "$query" "$FAKE/pr-$3.json" ;;
  *) exit 3 ;;
esac
`;

let base = '';
let count = 0;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'pipeline-defects-2148-')));
  mkdirSync(join(base, 'bin'));
  writeFileSync(join(base, 'bin/gh'), FAKE_GH);
  chmodSync(join(base, 'bin/gh'), 0o755);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A new folder with the given files; objects are written as JSON. */
function folder(files: Record<string, unknown> = {}): string {
  count += 1;
  const dir = join(base, `d${count}`);
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return dir;
}

function run(shell: string, script: string, cwd: string, env: Record<string, string> = {}) {
  const proc = Bun.spawnSync([shell, '-c', script], {
    cwd,
    env: {
      ...defined(envWithoutGit()),
      PATH: `${join(base, 'bin')}:${process.env.PATH ?? ''}`,
      FAKE: cwd,
      ...env,
    },
  });
  return { code: proc.exitCode, out: proc.stdout.toString(), err: proc.stderr.toString() };
}

const issue = (number: number, label: string, state = 'OPEN') => ({
  number,
  title: `issue ${number}`,
  labels: [{ name: label }],
  body: '',
  state,
});

describe('F1: the plan covers the selected issues only', () => {
  const world = () =>
    folder({
      'issue-1.json': issue(1, 'verify-ready'),
      'issue-2.json': issue(2, 'triage-complete'),
      'issue-3.json': issue(3, 'verify-ready'),
      'issues.json': [issue(2, 'triage-complete')],
    });
  const selected = (numbers: string): string =>
    block(releasePlan, 'collect-selected').replace('<N1> <N2>', numbers);

  for (const sh of SHELLS) {
    test.each([
      '1 3',
      '#1 #3',
      '1, #3',
    ])(`${sh}: "%s" reads the selected issues only`, (numbers) => {
      const dir = world();
      const r = run(sh, selected(numbers), dir);
      expect(r.code).toBe(0);
      expect(JSON.parse(r.out).map((i: { number: number }) => i.number)).toEqual([1, 3]);
      const calls = readFileSync(join(dir, 'calls'), 'utf8');
      expect(calls).not.toContain('issue list');
      expect(calls).not.toContain('issue view 2');
    });

    test(`${sh}: an unreadable issue stops the plan and prints no list`, () => {
      const r = run(sh, selected('1 99'), world());
      expect(r.code).not.toBe(0);
      expect(r.out).toBe('');
      expect(r.err).toContain('HALT: cannot read issue #99');
    });

    test.each([
      '',
      '1 two',
      '0',
      '1;date',
    ])(`${sh}: "%s" stops the plan (A-12, A-37)`, (numbers) => {
      const r = run(sh, selected(numbers), world());
      expect([r.code, r.out]).toEqual([1, '']);
      expect(r.err).toContain('[release-plan] HALT: ');
    });
  }

  test('control: the label query returns the deferred issue instead', () => {
    const r = run('bash', block(releasePlan, 'collect-labeled'), world());
    expect(JSON.parse(r.out).map((i: { number: number }) => i.number)).toEqual([2]);
  });

  test('A-12: the pipeline hands the manifest numbers over as arguments', () => {
    const args = (name: string) =>
      parse(autoDev).steps.find((s: { name: string }) => s.name === name).args;
    expect(args('triage')).toBe('{outputs.issues}');
    expect(args('plan')).toBe('{outputs.issues} --release {outputs.version}');
    expect(releasePlan).toContain('/release-plan 12 15 --release vX.Y.Z');
    const call = pipeline.split('\n').find((l) => l.includes('**Skill steps**')) ?? '';
    expect(call).toContain('Skill(skill: "{name}", args: "{args}")');
    expect(call).toContain('never call the skill without its arguments');
    expect(autoDev).toContain('`outputs.issues` holds the issue numbers');
  });

  test('RA-03: issues that an open PR closes leave the scope once, before any change, in all modes', () => {
    const strip = (text: string) => text.split('\n').map((l) => l.trim());
    const name = 'issues-closed-by-open-prs';
    expect(strip(block(autoDev, name))).toEqual(strip(block(releasePlan, name)));
    const scope = parse(autoDev).steps.find((s: { name: string }) => s.name === 'scope-selection')
      .prompt as string;
    const check = scope.indexOf(`# BEGIN ${name}`);
    expect(check).toBeGreaterThan(scope.indexOf('## Step 1 '));
    expect(check).toBeLessThan(scope.indexOf('## Step 2 '));
    // The set is final after scope-selection, so the plan does not change it a second time.
    expect(autoDev).not.toContain('take that issue out of the manifest');
    expect(releasePlan).toContain('With `--release` skip this phase');
  });

  test('A-54: release-plan is named only in the known places', () => {
    const named = (text: string) => text.split('\n').filter((l) => l.includes('release-plan'));
    // The generic executor and the loop have no rule of their own for one skill.
    for (const text of [pipeline, fsd, guards, followup]) expect(named(text)).toEqual([]);
    const known = [
      '(#1824; same principle as `release-plan`)',
      '(professor-triage, release-plan, deep-plan, deep-verify, homework, ...)',
      '- plan step: skip release-plan skill; single-response plan instead',
      '- plan step: MAY replace release-plan skill spawn with orchestrator integrated analysis',
      'prior `professor-triage`/`release-plan` output',
      '    skill: release-plan',
      'invoke release-plan WITH the manifest issue numbers',
    ];
    const lines = named(autoDev);
    expect(lines).toHaveLength(known.length);
    for (const [i, phrase] of known.entries()) expect(lines[i]).toContain(phrase);
    for (const text of [pipeline, autoDev]) {
      expect(text.match(/without (?:its |any |the )?arg\w*/gi) ?? []).toEqual(
        text === pipeline ? ['without its arguments'] : []
      );
    }
  });

  test('A-13: the given numbers stay one release', () => {
    expect(releasePlan).toContain('into ONE release and only order them');
    expect(releasePlan).toContain(
      'Every issue collected in Phase 1, except epics and the exclusions reported in Phases 1 and 2,'
    );
  });
});

describe('K17, K18: long lists and closing keywords', () => {
  const ref = (number: number, name = 'repo') => ({
    number,
    repository: { name, owner: { login: 'own' } },
  });
  const excluded = (prs: unknown[], shell = 'bash') => {
    const dir = folder({ 'prs.json': prs });
    const r = run(shell, block(releasePlan, 'issues-closed-by-open-prs'), dir);
    expect(r.code).toBe(0);
    return r.out.split('\n').filter(Boolean).map(Number);
  };

  test('A-27: only issues of this repository that GitHub links as closing are excluded', () => {
    const prs = [
      { number: 1, closingIssuesReferences: [ref(12), ref(56, 'other')] },
      { number: 2, closingIssuesReferences: [] },
      { number: 3, closingIssuesReferences: [ref(30), ref(12)] },
    ];
    for (const sh of SHELLS) expect(excluded(prs, sh)).toEqual([12, 30]);
  });

  test('entry 101 of a list is read', () => {
    const prs = Array.from({ length: 150 }, (_, i) => ({ closingIssuesReferences: [ref(i + 1)] }));
    expect(excluded(prs)).toHaveLength(150);
    const issues = Array.from({ length: 150 }, (_, i) => issue(i + 1, 'triage-complete'));
    const r = run('bash', block(releasePlan, 'collect-labeled'), folder({ 'issues.json': issues }));
    expect(JSON.parse(r.out)).toHaveLength(150);
  });

  test('A-33: every issue, PR and label list of the pipeline reads up to 1,000 entries', () => {
    let lists = 0;
    for (const text of [autoDev, releasePlan, followup]) {
      for (const [call] of text.matchAll(
        /gh (?:issue|pr|label) list [^\n`]*--(?:json|limit) [^\n`]*/g
      )) {
        lists += 1;
        expect([call, /--limit 1000\b/.test(call)]).toEqual([call, true]);
      }
    }
    expect(lists).toBeGreaterThan(5);
  });

  test('a failed query is not an empty exclusion list', () => {
    const r = run('bash', block(releasePlan, 'issues-closed-by-open-prs'), folder());
    expect(r.code).not.toBe(0);
  });
});

describe('F9: state files and resume', () => {
  const section = pipeline.slice(
    pipeline.indexOf('## State Tracking'),
    pipeline.indexOf('## Parallel Execution')
  );
  const template = section.match(/State file: `<state dir>\/([^`]+)`/)?.[1] ?? '';
  const fileFor = (name: string, pid: number, start = '20261231T100000Z'): string =>
    template.replace('{name}', name).replace('{run}', start).replace('{PPID}', String(pid));
  const sample = JSON.parse(section.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}');

  /** A project with the real helper, and a state folder with the given files. */
  function scan(shell: string, files: (project: string) => Record<string, unknown>) {
    const project = folder({ [STATE_HELPER]: read(STATE_HELPER) });
    const states = folder(files(project));
    const r = run(shell, block(pipeline, 'pipeline-state-scan'), project, {
      OMCUSTOM_STATE_DIR: states,
    });
    expect(r.code).toBe(0);
    return r.out
      .split('\n')
      .filter(Boolean)
      .map((line) => line.split('\t').slice(0, 5).join(' '));
  }

  const deadPid = Bun.spawnSync(['true']).pid;

  test('the state is saved at the start, before each step and on failure, and deleted at the end', () => {
    for (const moment of [
      '| Before the first step | `running` |',
      '| Before each further step | `running` |',
      '| A step fails or a guard stops the run | `halted` |',
      '| After the last step | — | delete the file',
    ]) {
      expect(section).toContain(moment);
    }
    const runMode = pipeline.slice(
      pipeline.indexOf('### Run Mode'),
      pipeline.indexOf('### Resume Mode')
    );
    expect(runMode).toContain('save the state file (「State Tracking」) before the first step');
    expect(runMode).toContain('saving the state again before each step');
    expect(section).toContain('delegates each save to `tracker-checkpoint`');
  });

  test('the schema of tracker-checkpoint has every field that the pipeline skill saves', () => {
    const schema = JSON.parse(agent.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}');
    expect(Object.keys(sample)).toContain('project');
    expect(Object.keys(sample).filter((key) => !(key in schema))).toEqual([]);
    expect(Object.keys(sample.steps[0]).filter((key) => !(key in schema.steps[0]))).toEqual([]);
  });

  for (const sh of SHELLS) {
    test(`${sh}: a run killed at any step is found by the resume scan`, () => {
      const names = parse(autoDev).steps.map((s: { name: string }) => s.name);
      expect(names.length).toBeGreaterThan(5);
      for (const step of [0, 1, names.length - 1]) {
        const state = { ...sample, status: 'running', started: 'T', current_step: step };
        const found = scan(sh, (project) => ({
          [fileFor('auto-dev', deadPid)]: { ...state, project, pipeline: 'auto-dev' },
          [fileFor('auto-dev', process.pid)]: { ...state, project, pipeline: 'auto-dev' },
        }));
        // One file of a dead process and one of this session, in either order of the process ids.
        expect(found.sort()).toEqual([
          `ended-session running auto-dev ${step} T`,
          `this-session running auto-dev ${step} T`,
        ]);
      }
    });
  }

  for (const sh of SHELLS) {
    test(`${sh}: live sessions are marked, other projects are left out (A-14)`, () => {
      const state = (project?: string) => ({ status: 'running', pipeline: 'p', project });
      const found = scan(sh, (project) => ({
        [fileFor('a', 1)]: state(project),
        [fileFor('b', deadPid)]: state('/another/project'),
        [fileFor('c', process.pid)]: state('/another/project'),
        [fileFor('d', deadPid)]: state(),
        [fileFor('e', deadPid)]: '{broken',
        '.claude-pipeline-12.json': state(project),
      }));
      expect(found.map((l) => l.split(' ')[0])).toEqual([
        'other-session',
        'no-project',
        'unreadable',
      ]);
    });

    test(`${sh}: a take-over never overwrites or loses a file (A-04, B-01)`, () => {
      const old = fileFor('auto-dev', deadPid);
      const mine = fileFor('auto-dev', process.pid);
      const state = JSON.stringify({ ...sample, project: '/p' });
      const script = block(agent, 'take-over')
        .replace('<file of the ended session>', old)
        .replace('<same name with the PPID of this session>', mine);
      const dir = folder({ [old]: state });
      expect(run(sh, script, dir).code).toBe(0);
      expect(existsSync(join(dir, old))).toBe(false);
      expect(readFileSync(join(dir, mine), 'utf8')).toBe(state);
      // A second session is too late, and an existing file of this session stays as it is.
      expect(run(sh, script, dir).code).not.toBe(0);
      const both = folder({ [old]: state, [mine]: 'other run' });
      expect(run(sh, script, both).code).not.toBe(0);
      expect(readFileSync(join(both, old), 'utf8')).toBe(state);
      expect(readFileSync(join(both, mine), 'utf8')).toBe('other run');
    });
  }

  test('A-04: each run has its own file, and a new run asks about an unfinished one', () => {
    expect(fileFor('auto-dev', 7, '20261231T100000Z')).not.toBe(
      fileFor('auto-dev', 7, '20261231T110000Z')
    );
    expect(pipeline).toContain('A new run never changes the file of another run');
    expect(agent).toContain(template);
  });

  test('B-29: the helper runs from the project, and the examples show the running step', () => {
    expect(agent).toContain(`bash "<project>/${STATE_HELPER}"`);
    for (const text of [section, agent]) {
      const example = JSON.parse(text.match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}');
      expect(example.steps[example.current_step].status).toBe('running');
    }
  });

  test('A-26: a resume repeats the gates, and skip is limited', () => {
    const resume = pipeline.slice(
      pipeline.indexOf('### Resume Mode'),
      pipeline.indexOf('### Status Mode')
    );
    expect(resume).toContain('A gate that passed before the interruption does not count any more');
    expect(resume).toContain('Offer it only for a step that contains no gate');
    for (const gate of ['tests', 'security audit', 'mgr-sauron:watch', 'user confirmations']) {
      expect(resume).toContain(gate);
    }
  });

  test('the DAG uses the pipeline run identifier and saves before each layer', () => {
    const dag = read('.claude/skills/pipeline/reference/dag-orchestration.md');
    const definition = '`{run}` is the start time from `date -u +%Y%m%dT%H%M%SZ`';
    expect(section).toContain(definition);
    expect(dag).toContain(definition);
    expect(dag).toContain('Before the first layer: `running`');
    expect(dag).toContain(
      'Before each further layer: the previous layer `completed` or `skipped`, this one `running`'
    );
    expect(dag).not.toContain('각 step 후');
  });

  test('the guards reference uses the same file name and a status that resume accepts', () => {
    expect(guards).toContain(`Preserved state: <state dir>/${template}`);
    const saved = JSON.parse(
      guards
        .slice(guards.indexOf('## State Preservation'))
        .match(/```json\n([\s\S]*?)\n```/)?.[1] ?? '{}'
    );
    // A-15: the example itself, saved by a session that has ended, is offered for resume.
    expect(Object.keys(sample).filter((key) => !(key in saved))).toEqual([]);
    expect(
      scan('bash', (project) => ({ [fileFor('feature-review', deadPid)]: { ...saved, project } }))
    ).toEqual([`ended-session halted feature-review 1 ${saved.started}`]);
  });
});

describe('F10, F11: one source for pipelines', () => {
  for (const sh of SHELLS) {
    test(`${sh}: an installed project lists the skill folder only`, () => {
      const dir = folder({
        'workflows/override.yaml': 'name: override\ndescription: ignored\n',
        '.claude/skills/pipeline/workflows/broken.yaml': 'steps: []\n',
      });
      cpSync(join(REPO, AUTO_DEV), join(dir, AUTO_DEV));
      const r = run(sh, block(pipeline, 'list-pipelines'), dir);
      expect([r.code, r.err]).toEqual([0, '']);
      expect(r.out.trimEnd().split('\n')).toEqual([
        '== auto-dev.yaml',
        ...autoDev.split('\n').slice(0, 3),
        '== broken.yaml',
      ]);
    });
  }

  test('A-40: a missing folder is an error, an empty one is not', () => {
    for (const sh of SHELLS) {
      const missing = run(sh, block(pipeline, 'list-pipelines'), folder());
      expect([missing.code, missing.out]).toEqual([1, '']);
      expect(missing.err).toContain('HALT');
      const empty = folder({ '.claude/skills/pipeline/workflows/note.md': 'x' });
      expect(run(sh, block(pipeline, 'list-pipelines'), empty)).toEqual({
        code: 0,
        out: '',
        err: '',
      });
    }
  });

  test('A-40: fields after the steps, long descriptions and a failing sort', () => {
    const lines = ['name: late', 'description: |', '  first line', '  second line'];
    const dir = folder({
      '.claude/skills/pipeline/workflows/late.yaml': [
        '# comment',
        'steps:',
        '- name: a',
        '  prompt: x',
        ...lines,
      ].join('\n'),
    });
    for (const sh of SHELLS) {
      const script = block(pipeline, 'list-pipelines');
      expect(run(sh, script, dir).out).toBe(`== late.yaml\n${lines.join('\n')}\n`);
      const failed = run(sh, `sort() { return 15; }\n${script}`, dir);
      expect([failed.code === 0, failed.out]).toEqual([false, '']);
    }
  });

  test('A-60: the parallel example and auto-dev obey the step rule', () => {
    const example = pipeline.match(/```yaml\n(steps:[\s\S]*?)\n```/)?.[1] ?? '';
    const kinds = (step: object) =>
      ['skill', 'prompt', 'prompt_file', 'parallel'].filter((k) => k in step);
    for (const step of [
      ...parse(example).steps,
      ...parse(read(AUTO_DEV)).steps,
      ...parse(autoDev).steps,
    ]) {
      expect(kinds(step)).toHaveLength(1);
      for (const child of step.parallel ?? []) expect(kinds(child)).toHaveLength(1);
    }
    expect(pipeline).toContain(
      'Each step has exactly one of `skill:`, `prompt:`, `prompt_file:` and `parallel:`'
    );
  });

  test('no copy outside the skill folder, and both files say so', () => {
    expect(existsSync(join(REPO, 'workflows/auto-dev.yaml'))).toBe(false);
    expect(existsSync(join(REPO, 'templates/workflows/auto-dev.yaml'))).toBe(false);
    expect(autoDev.split('\nsteps:')[0]).toContain('overrides are not supported');
    expect(pipeline).toContain('Project-specific overrides are not supported');
  });
});

describe('gates of auto-dev', () => {
  test('K13: the exit code of the version check is kept', () => {
    const line = autoDev
      .split('\n')
      .find((l) => l.includes('bash .github/scripts/verify-version-sync.sh'));
    const code = (files: Record<string, string>) => run('bash', line ?? 'exit 9', folder(files));
    expect(code({ '.github/scripts/verify-version-sync.sh': 'echo MISMATCH; exit 1\n' })).toEqual({
      code: 1,
      out: 'MISMATCH\n',
      err: '',
    });
    expect(code({ '.github/scripts/verify-version-sync.sh': 'exit 0\n' }).out).toBe('');
    expect(code({})).toMatchObject({ code: 0, out: expect.stringContaining('::warning::') });
  });

  test('sync checks that serve as a gate run as in CI, where a skipped check fails', () => {
    const calls =
      autoDev.match(/(?:CI=true )?bash (?:\.github\/)?scripts\/verify-\w+-sync\.sh/g) ?? [];
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(call).toStartWith('CI=true bash .github/scripts/');
  });

  test('the wiki manifest gets the snapshot of the wiki skill, never new hashes', () => {
    expect(autoDev).not.toContain('source-hash.sh');
    expect(autoDev.match(/`wiki` 스킬 Step 6/g)).toHaveLength(2);
    expect(skill('wiki')).toContain('**Step 6 — Reseed the manifest (last write)**');
    expect(skill('wiki')).toContain('Record this snapshot, never newly made hashes');
  });

  test('L4: the milestone gate fails for an empty issue list', () => {
    const lines = autoDev.split('\n').map((l) => l.trim());
    const start = lines.findIndex((l) => l.startsWith("ms=$(gh api 'repos/"));
    const end = lines.findIndex((l) => l.startsWith('echo "PASS: milestone'));
    const gate = ['gh() { echo 7; }', ...lines.slice(start, end + 1)].join('\n');
    for (const sh of SHELLS) {
      const empty = run(sh, gate.replace('<N1> <N2>', ''), base);
      expect(empty.code).toBe(1);
      expect(empty.out).toContain('FAIL: the issue list of this release is empty');
      expect(empty.out).not.toContain('PASS');
      expect(run(sh, gate.replace('<N1> <N2>', '1 2'), base).code).toBe(0);
    }
  });

  describe('L5: commit hook diagnostics', () => {
    function diagnose(log: string[]) {
      const dir = folder({ 'commit.log': `${log.join('\n')}\n` });
      const script = block(autoDev, 'commit-hook-diagnostics')
        .replace('<owned-raw-log-file>', join(dir, 'commit.log'))
        .replace('<observed-exit-code>', '1');
      const r = run('bash', script, REPO);
      expect(r.code).toBe(0);
      const lines = r.out.trimEnd().split('\n').slice(2);
      return { shown: lines.slice(0, -1), summary: lines.at(-1), bytes: r.out.length };
    }
    const filler = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

    test('1,000 failures in a row stay below the cap, and the rest is named', () => {
      const r = diagnose(filler(1000).map((l) => `(fail) ${l}`));
      expect(r.shown).toHaveLength(400);
      expect(r.bytes).toBeLessThan(30_000);
      expect(r.summary).toBe(
        'failures=1000 shown_lines=400 omitted_lines=600 first_omitted_line=401'
      );
    });

    test('each failure keeps its 40 lines before it, and overlapping parts are printed once', () => {
      const log = filler(300);
      for (const at of [100, 120, 250]) log[at - 1] = `(fail) ${at}`;
      const r = diagnose(log);
      const numbers = r.shown.map((l) => (l === '--' ? l : Number(l.split(':')[0])));
      const range = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => from + i);
      expect(numbers).toEqual([...range(60, 120), '--', ...range(210, 250)]);
      expect(r.summary).toBe('failures=3 shown_lines=103 omitted_lines=0 first_omitted_line=0');
    });

    test('A-36: separators count towards the cap', () => {
      const group = [...filler(46), '(fail) x'];
      const r = diagnose(Array.from({ length: 20 }, () => group).flat());
      expect(r.shown).toHaveLength(400);
      expect(r.summary).toStartWith('failures=20 shown_lines=400 ');
    });
  });

  describe('changes on GitHub', () => {
    const labels = (dir: string, sh = 'bash', env = {}) => {
      const r = run(sh, block(autoDev, 'ensure-labels'), dir, { FAIL_LABEL: '', ...env });
      const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n');
      const created = calls.filter((c) => c.startsWith('label create'));
      expect(created.filter((c) => c.includes('--force'))).toEqual([]);
      return { ...r, created: created.map((c) => c.split(' ')[2]) };
    };

    test('A-34: only missing labels are created', () => {
      for (const sh of SHELLS) {
        const r = labels(folder({ labels: 'bug\nIn-Progress\nneeds-review\n' }), sh);
        expect([r.code, r.created]).toEqual([0, ['verify-ready']]);
      }
    });

    test('K36, A-34: a failed query creates nothing, a failed creation is visible', () => {
      const unread = labels(folder());
      expect([unread.code, unread.created]).toEqual([1, []]);
      const failed = labels(folder({ labels: '' }), 'bash', { FAIL_LABEL: 'verify-ready' });
      expect([failed.code, failed.err]).toEqual([1, 'HTTP 422\n']);
      expect(failed.created).toHaveLength(3);
      expect(autoDev).not.toMatch(/gh label create[^\n`]*2>/);
    });

    test('A-34: a failed milestone query is not "absent"', () => {
      const script = block(autoDev, 'milestone-state');
      for (const sh of SHELLS) {
        expect(run(sh, `gh() { echo '7|open'; }\n${script}`, base).out).toBe('7|open\n');
        expect(run(sh, `gh() { :; }\n${script}`, base).out).toBe('absent\n');
        const r = run(sh, `gh() { return 1; }\n${script}`, base);
        expect([r.code, r.out]).toEqual([1, '']);
        expect(r.err).toContain('HALT');
      }
    });

    test('A-16: trust, label and path checks come before every change on GitHub', () => {
      const prompt = (name: string): string =>
        parse(autoDev).steps.find((s: { name: string }) => s.name === name).prompt;
      const change = /gh label create |--method POST|--add-label|gh issue comment/;
      expect(prompt('pre-triage')).not.toMatch(change);
      const scope = prompt('scope-selection');
      const changes = scope.indexOf('## Step 4 — Changes on GitHub');
      expect(changes).toBeGreaterThan(scope.indexOf('# END path-precheck'));
      expect(scope.slice(0, changes)).not.toMatch(change);
      expect(scope.slice(changes)).toMatch(change);
      const admission = scope.slice(scope.indexOf('7. Plan-stage admission')).replace(/\s+/g, ' ');
      expect(admission).toContain('check first and change last');
      expect(admission.indexOf('author trust filter block')).toBeLessThan(
        admission.indexOf('gets the milestone (Step 4)')
      );
    });

    test('A-33: a failed selection query ends with an error', () => {
      const script = block(autoDev, 'trust-filter').replace('<unattended_mode>', 'true');
      const r = run('bash', `gh() { return 1; }\n${script}`, REPO);
      expect([r.code, r.out]).toEqual([1, '']);
      expect(fsd).toContain('이슈·PR 조회가 실패했으면 0건으로 보지 않고');
    });
  });

  test('A-17: the close lines must name exactly the resolved issues', () => {
    const check = (body: string, numbers: string, sh: string) => {
      const script = block(autoDev, 'closes-check')
        .replace('<pr-body-file>', 'body.md')
        .replace('<N1> <N2>', numbers);
      return run(sh, script, folder({ 'body.md': body }));
    };
    for (const sh of SHELLS) {
      expect(check('Closes #12\ncloses #30, #31\n', '12 30 31', sh).code).toBe(0);
      expect(check('Closes #123\n', '12', sh)).toMatchObject({
        code: 1,
        out: 'FAIL: expected: 12; in the PR body: 123\n',
      });
      expect(check('Closes #12\nCloses #13\n', '12', sh).code).toBe(1);
      expect(check('Refs #12\n', '12', sh).code).toBe(1);
      expect(check('Refs #12\n', '', sh).code).toBe(1);
    }
  });

  test('A-52: no checksum command that only one platform has', () => {
    expect(autoDev).not.toMatch(/`(\| )?md5( -q)?`/);
  });

  test('label lists have a limit', () => {
    for (const text of [autoDev, read('.claude/skills/pipeline/labels.md')]) {
      expect(text).toContain('`gh label list --limit 1000`');
      expect(text).not.toContain('`gh label list`');
    }
  });
});

test('K24: the manifest check wants four fields and an array', () => {
  const script = block(guards, 'manifest-check');
  const good = JSON.parse(read('templates/manifest.json'));
  /** Stages `manifest`, then puts a good file into the working tree (A-18). */
  const check = (manifest: unknown): boolean => {
    const dir = folder({ 'templates/manifest.json': manifest });
    expect(run('bash', 'git init -q && git add templates/manifest.json', dir).code).toBe(0);
    writeFileSync(join(dir, 'templates/manifest.json'), JSON.stringify(good));
    const passed = SHELLS.map((sh) => run(sh, script, dir).code === 0);
    expect(new Set(passed).size).toBe(1);
    return passed[0] === true;
  };
  expect(check(good)).toBe(true);
  expect(check({ version: '1.0.0', components: 'agents' })).toBe(false);
  for (const field of ['version', 'lastUpdated', 'omcustomMinClaudeCode', 'components']) {
    expect([field, check({ ...good, [field]: undefined })]).toEqual([field, false]);
  }
  expect(check({ ...good, components: 'agents' })).toBe(false);
  expect(check({ '.claude/agents/a.md': 'hash' })).toBe(false);
  expect(check(`{}\n${JSON.stringify(good)}`)).toBe(false);
});

describe('F15, F16, L9: wording', () => {
  test('F15: fsd counts releases and leaves deferred PRs out', () => {
    expect(fsd).toContain('/omcustom:fsd 3    # At most 3 releases this FSD run');
    expect(fsd).not.toMatch(/at most \d+ issues/i);
    expect(fsd).not.toContain('open PRs = 0');
    expect(fsd).not.toContain('AND 열린 PR 0)');
  });

  test('A-39, A-62: one retrospective path per iteration, and a cap that is never exceeded', () => {
    expect(fsd).not.toMatch(/ls [^\n`]*homework-\*\.md/);
    expect(fsd).toContain('`[FSD Iteration N] homework: <경로>`');
    expect(fsd).toContain('크기가 0보다 큰지');
    expect(skill('homework')).toContain('├── 기록: {artifact path}');
    expect(fsd).toContain('it never starts another release after the cap is reached');
    expect(fsd).not.toContain('The cap is advisory');
  });

  test('A-38, A-64: follow-ups come from this run and get their priority label', () => {
    expect(followup).not.toContain('{today}');
    const comments = followup.match(/gh api [^`]*comments`/g) ?? [];
    expect(comments).toHaveLength(2);
    for (const call of comments) expect(call).toContain('--paginate');
    const created = [...followup.matchAll(/^ {2}--label (.*)$/gm)].map((m) => m[1]);
    expect(created).toEqual([
      '"professor" --label "P2"',
      '"professor" --label "P2"',
      '"professor" --label "<P1, P2 or P3>"',
    ]);
  });

  test('RA-13, RA-14: first release and saved outputs', () => {
    expect(autoDev).toContain('`FIRST_RELEASE=1`');
    expect(agent).toContain('(numbers, versions and mode names only)');
    expect(autoDev).not.toContain(
      'approval_required_paths (list, empty if none) as pipeline state'
    );
    expect(autoDev).toContain('for this conversation only, not for the state file');
  });

  test('A-61: labels.md names the deep-plan exception', () => {
    const title = 'Additional restriction — security/availability scope';
    expect(read('.claude/skills/pipeline/labels.md')).toContain(title);
    expect(autoDev).toContain(title);
  });

  test('A-66: temporary files follow TMPDIR', () => {
    for (const text of [autoDev, followup]) expect(text).not.toContain('mktemp /tmp/');
  });

  test('F16: only Medium or higher is registered, and /fsd follows auto-dev', () => {
    expect(followup).not.toContain('lean toward registering');
    expect(followup).toContain('- Anything below Medium severity.');
    expect(followup).toContain('This limit holds for `/fsd` and for a standalone `/pipeline` run.');
    expect(followup).toContain(
      '**Under `/fsd`** follow the deep-verify step of `auto-dev.yaml`: candidates are fixed in the same release by default.'
    );
    expect(autoDev).toContain('Medium 미만은 이슈로 등록하지 않고 회고에만 남기되');
  });

  test('F22: release-plan and auto-dev use one version policy', () => {
    for (const text of [releasePlan, autoDev]) {
      expect(text).toContain('PATCH-PREFERRED');
      expect(text).toMatch(/new user-facing capability that changes how the harness is used/i);
      expect(text).toContain('existing CLI flag');
    }
    expect(releasePlan).not.toContain('New user-facing feature (any size)');
  });

  test('L9: rule texts go to arch-documenter', () => {
    expect(releasePlan).toContain('| 규칙 (R00x) | arch-documenter |');
  });
});

test('follow-up scan finds new TODO lines after the merge, where develop...HEAD is empty', () => {
  const dir = folder();
  const git = (args: string): string => {
    const r = run(
      'bash',
      `git -c user.name=t -c user.email=t@t -c commit.gpgsign=false ${args}`,
      dir
    );
    expect([args, r.code]).toEqual([args, 0]);
    return r.out.trim();
  };
  git('init -q -b develop');
  writeFileSync(join(dir, 'a.txt'), 'TODO old\n');
  git('add a.txt');
  git('commit -qm base');
  const baseRefOid = git('rev-parse HEAD');
  git('switch -qc release/v1');
  writeFileSync(join(dir, 'a.txt'), 'TODO old\nTODO new\n++ b/TODO sign\n');
  git('commit -qam release');
  const headRefOid = git('rev-parse HEAD');
  git('switch -q develop');
  git('merge -q --no-ff -m merge release/v1');
  writeFileSync(join(dir, 'pr-5.json'), JSON.stringify({ baseRefOid, headRefOid }));

  const script = block(followup, 'release-todo-scan').replace('<N>', '5');
  for (const branch of ['develop', 'release/v1']) {
    git(`switch -q ${branch}`);
    expect(git('diff develop...HEAD --name-only')).toBe('');
    expect(git('diff "$(git merge-base develop HEAD)" --name-only')).toBe('');
    for (const sh of SHELLS) {
      const out = 'a.txt: TODO new\na.txt: ++ b/TODO sign\n';
      expect(run(sh, script, dir)).toEqual({ code: 0, out, err: '' });
      // A-28: a failed diff is not "no follow-up".
      const broken = `git() { case "$*" in *-U0*) return 128 ;; esac; command git "$@"; }\n${script}`;
      const failed = run(sh, broken, dir);
      expect([failed.code, failed.out]).toEqual([1, '']);
      expect(failed.err).toContain('HALT: git diff failed');
    }
  }
});

describe('A-48: submission blocks take any path', () => {
  const special = "it's a $(touch pwned) `touch pwned`";
  const blocks = (text: string, name: string): string[] =>
    [
      ...text.matchAll(
        new RegExp(`^( *)# BEGIN ${name}[^\\n]*\\n([\\s\\S]*?\\n *# END ${name})$`, 'gm')
      ),
    ].map((m) => m[2] ?? '');
  /** Runs `script` in a folder that has the special name and holds both files. */
  function submit(sh: string, script: string) {
    const dir = folder({ [`${special}/title.md`]: 'A title\n', [`${special}/body.md`]: 'Text\n' });
    const path = (file: string) => join(dir, special, file);
    const text = script
      .replace('<absolute-title-file>', () => path('title.md'))
      .replace('<absolute-body-file>', () => path('body.md'))
      .replace('<issue-number>', '12');
    const r = run(sh, text, dir);
    expect(existsSync(join(dir, 'pwned'))).toBe(false);
    return { ...r, body: `<--body-file><${path('body.md')}>` };
  }

  test('the three blocks of post-release-followup', () => {
    const found = blocks(followup, 'gh-file-submit');
    expect(found).toHaveLength(3);
    for (const script of found) {
      for (const sh of SHELLS) {
        const r = submit(sh, script);
        expect([r.code, r.err]).toEqual([0, '']);
        expect(r.out).toContain(`<issue><create><--title><A title>${r.body}<--label><professor>`);
      }
    }
    expect(followup.match(/`END_OF_PATHS` 사이의 두 줄에는/g)).toHaveLength(3);
  });

  test('the check part is the same in every skill that submits', () => {
    const check = (text: string) =>
      blocks(text, 'gh-file-submit').map((b) =>
        b.slice(b.indexOf('for dependency in'), b.indexOf('title=$(command cat'))
      );
    const all = ['post-release-followup', 'omcustom-feedback', 'scout', 'claude-native'].flatMap(
      (name) => check(skill(name))
    );
    expect(all).toHaveLength(6);
    expect(new Set(all).size).toBe(1);
  });

  test('the comment block of auto-dev, as it stands in the file and as YAML gives it', () => {
    const name = 'failure-comment-file-submit';
    const implement = parse(autoDev).steps.find((s: { name: string }) => s.name === 'implement');
    const indented = blocks(autoDev, name);
    const parsed = blocks(implement.prompt, name);
    expect([indented.length, parsed.length]).toEqual([1, 1]);
    expect(indented[0]).toMatch(/^ {6}/);
    expect(parsed[0]).toMatch(/^\S/);
    for (const script of [...indented, ...parsed]) {
      for (const sh of SHELLS) {
        const r = submit(sh, script);
        expect(r.code).toBe(0);
        expect(r.out).toBe(`<issue><comment><12>${r.body}`);
        const missing = submit(sh, script.replace('<absolute-body-file>', '/no/such/file'));
        expect([missing.code, missing.out]).toEqual([1, '']);
        expect(missing.err).toContain('HALT: body is not a regular file');
      }
    }
  });
});
