import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { AUTO_DEV_TREES, readAutoDev } from '../../helpers/auto-dev.js';

interface Step {
  name: string;
  skill?: string;
  args?: string;
  depends_on?: string;
  prompt_file?: string;
  read?: { file: string; when?: string }[];
}

const SKILL = 'skills/pipeline/SKILL.md';
const workflows = (tree: string) =>
  join(import.meta.dir, '../../..', tree, 'skills/pipeline/workflows');
const index = (tree: string) => readFileSync(join(workflows(tree), 'auto-dev.yaml'), 'utf8');
const parts = (tree: string) => readdirSync(join(workflows(tree), 'auto-dev')).sort();
const steps = (text: string): Step[] => parse(text).steps;
/**
 * Parts with rules for every run of a step. A condition in front of such a part is read before the
 * rule is known, so the step would break the rule first. Derived from the text of the parts: the
 * seven of EVERY_STEP hold rules for every delegation, and the save of the state in front of a step
 * is one.
 */
const EVERY_STEP = ['00', '01', '05', '06', '07', '08', '10'];
const ALWAYS: Record<string, string[]> = {
  'pre-triage': [],
  'scope-selection': ['02', '17'],
  'compression-mode-eval': ['03'],
  triage: ['03', '04'],
  plan: ['03', '04'],
  'deep-plan': ['03', '04', '11'],
  implement: ['02', '03', '04', '09', '11', '13', '14', '16'],
  'verify-build': ['11', '14', '15'],
  'deep-verify': ['03', '09', '11', '13', '14', '15', '16'],
  release: ['15', '17', '18'],
  'ci-check': ['17', '18'],
  'post-release-followup': ['16', '19'],
};
/** The gates that a resume runs again: part, owner step, and the last step that relies on them. */
const GATES = [
  { gate: 'author trust filter', part: '01', from: 'pre-triage', to: 'post-release-followup' },
  { gate: 'path pre-check', part: '02', from: 'scope-selection', to: 'post-release-followup' },
  { gate: 'security audit', part: '14', from: 'implement', to: 'ci-check' },
  { gate: 'tests, coverage', part: '15', from: 'verify-build', to: 'ci-check' },
  { gate: 'reviews, mgr-sauron:watch', part: '16', from: 'deep-verify', to: 'ci-check' },
  { gate: 'push gate', part: '17', from: 'release', to: 'ci-check' },
  { gate: 'required checks before the merge', part: '18', from: 'release', to: 'ci-check' },
];
const number = (file: string) => file.replace(/^auto-dev\/(\d\d)-.*$/, '$1');
const fields = ({ name, skill, args, depends_on }: Step) => ({ name, skill, args, depends_on });

describe.each([...AUTO_DEV_TREES])('auto-dev index in %s', (tree) => {
  test('all 20 parts are indexed, exist and parse together in step order', () => {
    const joined = readAutoDev(tree);
    expect(parts(tree)).toHaveLength(20);
    expect(steps(joined).map(fields)).toEqual(steps(index(tree)).map(fields));
  });

  test('each delegating step reads the standard delegation block', () => {
    const workflow = steps(index(tree));
    for (const name of [
      'pre-triage',
      'scope-selection',
      'compression-mode-eval',
      'triage',
      'plan',
      'deep-plan',
      'implement',
      'verify-build',
      'deep-verify',
      'release',
      'ci-check',
      'post-release-followup',
    ]) {
      const step = workflow.find((entry) => entry.name === name);
      const files = step?.read?.map(({ file }) => file);
      expect(files, name).toContain('auto-dev/08-delegation-block.yaml');
    }
  });

  test('a part with rules for every run of a step is read there without a condition', () => {
    const workflow = steps(index(tree));
    expect(workflow.map(({ name }) => name)).toEqual(Object.keys(ALWAYS));
    for (const { name, prompt_file, read = [] } of workflow) {
      const unconditional = read.filter(({ when }) => when === 'always').map(({ file }) => file);
      if (prompt_file !== undefined) unconditional.push(prompt_file);
      const missing = [...EVERY_STEP, ...(ALWAYS[name] ?? [])].filter(
        (part) => !unconditional.map(number).includes(part)
      );
      expect(missing, name).toEqual([]);
    }
  });

  test('each file of a step is listed once, with a condition that one event fulfils', () => {
    for (const { name, prompt_file, read = [] } of steps(index(tree))) {
      const files = read.map(({ file }) => file);
      if (prompt_file !== undefined) files.push(prompt_file);
      expect(files.length, name).toBeGreaterThan(0);
      expect(new Set(files).size, name).toBe(files.length);
      for (const { file, when } of read) {
        expect(when?.trim(), `${name}: ${file}`).toBeTruthy();
        expect(when, `${name}: ${file}`).not.toMatch(/\band\b/i);
        // One general rule covers a resume. A condition that names it makes the others look exempt.
        expect(when, `${name}: ${file}`).not.toMatch(/resum|compact/i);
      }
    }
  });

  test('after a resume each gate is run with its part, which the comment at the top names', () => {
    const comment = index(tree).slice(0, index(tree).indexOf('\nsteps:'));
    const list = comment.slice(comment.indexOf('# Gates that a resume runs again'));
    expect(comment).toContain('After a compaction or a resume every `when:` counts as true.');
    const workflow = steps(index(tree));
    const names = workflow.map(({ name }) => name);
    for (const { gate, part, from, to } of GATES) {
      expect(list.slice(0, list.indexOf('\n#\n'))).toMatch(
        new RegExp(`\\b${part} (?:(?! {2}).)*${gate}`)
      );
      expect(names.indexOf(from), gate).toBeGreaterThanOrEqual(0);
      expect(names.indexOf(to), gate).toBeGreaterThan(names.indexOf(from));
      for (const step of workflow.slice(names.indexOf(from), names.indexOf(to) + 1)) {
        const files = [step.prompt_file ?? '', ...(step.read ?? []).map(({ file }) => file)];
        expect(files.map(number), `${step.name}: ${gate}`).toContain(part);
      }
    }
  });
});

describe.each([...AUTO_DEV_TREES])('reading the files of a step, %s', (tree) => {
  const skill = readFileSync(join(import.meta.dir, '../../..', tree, SKILL), 'utf8');
  const between = (from: string, to: string) => {
    expect(skill.split(from), from).toHaveLength(2);
    return skill.slice(skill.indexOf(from), skill.indexOf(to, skill.indexOf(from)));
  };
  const files = between('   - **Files of a step**', '\n');
  const resume = between('7. On resume, in this order:', '\nNever offer retry');
  const items = resume.split(/\n {3}(?=\d\. )/).slice(1);

  test('a resume reads before it delegates, runs a gate or fetches data', () => {
    expect(items.map((item) => item.slice(0, 2))).toEqual(['1.', '2.', '3.', '4.', '5.']);
    const [read, takeOver, gates, data, execute] = items;
    expect(read).toStartWith('1. Read first, before any delegation, gate or query: ');
    expect(read).toContain('load and check `{name}.yaml`');
    expect(read).toContain('read all files of the step that goes on, whatever their `when:` says');
    expect(takeOver).toContain('`tracker-checkpoint` renames it');
    expect(takeOver).toContain('change nothing, report it and stop');
    expect(gates).toContain('Run each of them again on the current tree');
    expect(data).toContain('Determine again what the state file does not hold');
    expect(execute).toContain('Execute from that step');
  });

  test('a gate is run again with the text of its file, and before issue text is read', () => {
    expect(items[2]).toContain('with the text of the file that holds it, never from memory');
    expect(items[2]).toContain('The comment at the top of `{name}.yaml` names that file.');
    expect(items[2]).toContain('read all files of the step that the gate belongs to');
    expect(items[3]).toContain('Issue text comes after its trust check');
  });

  test('every condition counts as true after a compaction or a resume', () => {
    expect(files).toContain('After a compaction or a resume every condition counts as true: ');
    expect(files).toContain('all files in `read:` of the step that goes on');
  });

  test('only a full text in the conversation saves a second reading', () => {
    expect(files).toContain('only while its full text still stands in the conversation');
    expect(files).toContain('the memory of having read it is not enough. When in doubt, read it.');
    expect(files).toEndWith('If a file cannot be read, stop');
  });
});

test('the index and individual parts are identical in both trees', () => {
  const [source, template] = AUTO_DEV_TREES;
  expect(index(template)).toBe(index(source));
  expect(parts(template)).toEqual(parts(source));
  for (const part of parts(source)) {
    const content = (tree: string) => readFileSync(join(workflows(tree), 'auto-dev', part));
    expect(content(template), part).toEqual(content(source));
  }
});
