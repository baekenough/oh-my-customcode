/**
 * Planning and routing skills (#2148, package A4 and decision 7): how a request becomes a
 * confidence and an action (R015), the removal of the stage marker, the ways that work without
 * Agent Teams and herdr, and the routing skills as part of the main conversation.
 *
 * Path, link, code block and model name defects of the same skills are checked by
 * skill-shell-blocks.test.ts, triggers for skills that are not installed by
 * skill-reachability.test.ts.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';

const REPO = resolve(import.meta.dir, '../../..');
const read = (path: string): string => readFileSync(join(REPO, path), 'utf8');
const skill = (name: string): string => read(`.claude/skills/${name}/SKILL.md`);
const ROUTING = ['secretary', 'dev-lead', 'de-lead', 'qa-lead'].map((name) => `${name}-routing`);

/**
 * The text from a heading to the next heading of the same or a higher level. A `# comment` inside
 * a code block is no heading.
 */
function section(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.indexOf(heading);
  if (start === -1) throw new Error(`no heading "${heading}"`);
  const level = heading.indexOf(' ');
  let code = false;
  const length = lines.slice(start + 1).findIndex((line) => {
    if (line.trimStart().startsWith('```')) code = !code;
    return !code && new RegExp(`^#{1,${level}} `).test(line);
  });
  return lines.slice(start, length === -1 ? undefined : start + 1 + length).join('\n');
}

type Action = 'run' | 'confirm' | 'list' | 'none';

/** What an instruction makes the reader do first. A negated or unknown instruction does nothing. */
function actionOf(instruction: string): Action {
  if (/\b(not|never|no|without|skip)\b|n't\b/i.test(instruction)) return 'none';
  const first = instruction.match(/\b(confirm|list|invoke|use|auto-execute)\b/i)?.[1];
  if (first === undefined) return 'none';
  return first === 'confirm' || first === 'list' ? first : 'run';
}

/** Reads ">= 90%: …", "70-89%: …" and "< 70%: …" and returns the actions for a confidence. */
function actionAt(text: string, confidence: number): Action[] {
  const statement = /(?:(>=|<) (\d+)%|(\d+)-(\d+)%): ([^;\n]+)/g;
  return [...text.matchAll(statement)]
    .filter(([, sign, limit, low, high]) => {
      if (sign === '>=') return confidence >= Number(limit);
      if (sign === '<') return confidence < Number(limit);
      return confidence >= Number(low) && confidence <= Number(high);
    })
    .map((match) => actionOf(match[5]));
}

const detection = skill('intent-detection');

interface Trigger {
  keywords: { korean?: string[]; english?: string[] };
  file_patterns: string[];
  supported_actions: string[];
  routing_rule?: string;
}
const {
  weights,
  agents: triggers,
  action_verbs,
} = parse(read('.claude/skills/intent-detection/patterns/agent-triggers.yaml')) as {
  weights: Record<string, number>;
  agents: Record<string, Trigger>;
  action_verbs: Record<string, Trigger['keywords']>;
};

describe('confidence limits (F6, R015)', () => {
  const BOUNDARIES: Array<[number, Action]> = [
    [69, 'list'],
    [70, 'confirm'],
    [89, 'confirm'],
    [90, 'run'],
  ];
  const actions = (text: string): Action[][] => BOUNDARIES.map(([at]) => actionAt(text, at));
  const expected = BOUNDARIES.map(([, action]) => [action]);
  const statements: Record<string, string> = {
    'the R015 rule': section(
      read('.claude/rules/MUST-intent-transparency.md'),
      '## Confidence Thresholds'
    ),
    'skill triggers': section(detection, '### With Skill Triggers'),
    'research routing': section(detection, '### Routing Logic'),
  };

  for (const [name, text] of Object.entries(statements)) {
    test(`${name}: 69 lists, 70 and 89 confirm, 90 runs`, () => {
      expect(actions(text)).toEqual(expected);
    });
  }

  test('an instruction that does not confirm is not taken for a confirmation', () => {
    const text = statements['skill triggers'];
    const planted = (instruction: string): string =>
      text.replace(/70-89%: [^\n]+/, `70-89%: ${instruction}`);
    expect(actions(planted('confirm, then invoke'))).toEqual(expected);
    for (const wrong of ['do not confirm, invoke', 'invoke, then confirm', 'end the turn']) {
      expect(actions(planted(wrong))).not.toEqual(expected);
    }
  });

  test('the decision step and the configuration use the same limits', () => {
    expect(section(detection, '### 4. Decision')).toMatch(
      /if confidence >= 90:\s+auto_execute\(\)\s+elif confidence >= 70:\s+request_confirmation\(\)\s+else:\s+list_options\(\)/
    );
    expect(detection).toContain('auto_execute_threshold: 90');
    expect(detection).toContain('confirm_threshold: 70');
    expect(detection).not.toMatch(/confidence >= 70%/);
  });

  test('a missing skill is replaced before anything is shown or invoked (B-18)', () => {
    const steps = statements['skill triggers'].split(/^(?=\d\. )/m).slice(1);
    expect(steps.map((step) => step[0])).toEqual(['1', '2', '3']);
    expect(steps[0]).toContain('"when installed"');
    expect(steps[0]).toContain('is the candidate from here on');
    expect(steps[0]).toContain('Never show, offer or invoke the missing skill');
    expect(steps[1]).toMatch(/^2\. Display/);
    expect(steps[2]).toContain('>= 90%: invoke the candidate');
  });
});

describe('from a request to a confidence (B-28, R015)', () => {
  const algorithm = section(detection, '### 2. Pattern Matching').match(
    /```yaml\n([\s\S]*?)```/
  )?.[1];

  /** The calculation of the skill: each category once, with the weights of the trigger file. */
  function confidence(name: string, words: string[], files: string[], actions: string[]): number {
    const { keywords, file_patterns, supported_actions } = triggers[name];
    const known = Object.values(keywords)
      .flat()
      .map((keyword) => String(keyword).toLowerCase());
    const hit = {
      keyword: words.some((word) => known.includes(word.toLowerCase())),
      file_pattern: files.some((f) => file_patterns.some((p) => new Bun.Glob(p).match(f))),
      action: actions.some((action) => supported_actions.includes(action)),
    };
    return Object.entries(hit).reduce((sum, [key, on]) => sum + (on ? weights[key] : 0), 0);
  }

  test('the weights are those of R015 and no entry has another value', () => {
    expect(weights).toEqual({ keyword: 40, file_pattern: 30, action: 20, context: 10 });
    expect(Object.keys(triggers).length).toBeGreaterThan(40);
    const known = [
      'keywords',
      'go_context_keywords',
      'file_patterns',
      'supported_actions',
      'routing_rule',
    ];
    const other = Object.entries(triggers).flatMap(([name, entry]) =>
      Object.keys(entry)
        .filter((key) => !known.includes(key))
        .map((key) => `${name}: ${key}`)
    );
    expect(other).toEqual([]);
  });

  test('the calculation reads fields that every entry has', () => {
    const fields = [...new Set([...(algorithm ?? '').matchAll(/entry\.(\w+)/g)].map((m) => m[1]))];
    expect(fields.sort()).toEqual(['file_patterns', 'keywords', 'supported_actions']);
    const missing = Object.entries(triggers).filter(([, entry]) =>
      fields.some((field) => !(field in entry))
    );
    expect(missing.map(([name]) => name)).toEqual([]);
  });

  test('the calculation joins the keyword lists of every language in the file', () => {
    const lists = [...(algorithm ?? '').matchAll(/entry\.keywords\.(\w+)/g)].map((m) => m[1]);
    const used = Object.values(triggers).flatMap(({ keywords }) => Object.keys(keywords));
    expect(lists.sort()).toEqual([...new Set(used)].sort());
    // `keywords` itself is no list: "go" is not one of its keys.
    expect(algorithm).not.toMatch(/ in entry\.keywords\b/);
    const go = triggers['lang-golang-expert'].keywords as Record<string, unknown[]>;
    expect('go' in go).toBe(false);
    expect(lists.flatMap((list) => go[list])).toContain('go');
  });

  test('the calculation adds each weight once', () => {
    expect([...(algorithm ?? '').matchAll(/match_score \+= (\d+)/g)].map((m) => m[1])).toEqual([
      '40',
      '30',
      '20',
      '10',
    ]);
    expect(algorithm).not.toMatch(/^\s*for /m);
    const table = section(detection, '### Confidence Scoring');
    expect([...table.matchAll(/\| \+(\d+) \|/g)].map((m) => m[1])).toEqual([
      '40',
      '20',
      '30',
      '10',
    ]);
  });

  test('the examples show the result of the calculation', () => {
    const go = confidence('lang-golang-expert', ['Go'], ['main.go'], ['review']);
    expect(section(detection, '### High Confidence')).toContain(`Confidence: ${go}%`);
    expect(confidence('lang-golang-expert', ['go', 'golang'], ['a.go', 'b.go'], ['review'])).toBe(
      go
    );

    const medium = section(detection, '### Medium Confidence');
    for (const name of ['be-fastapi-expert', 'lang-python-expert', 'de-spark-expert']) {
      expect(medium).toContain(`${name} (${confidence(name, ['fastapi'], ['app.py'], [])}%)`);
    }

    const ambiguous = section(detection, '### Ambiguous Match');
    const request: [string[], string[], string[]] = [['코드 리뷰', '리뷰'], [], ['review']];
    expect(confidence('skill-code-review', ...request)).toBe(60);
    expect(confidence('dev-lead', ...request)).toBe(60);
    expect(confidence('lang-golang-expert', ...request)).toBe(20);
    expect(ambiguous).toContain('skill-code-review, dev-lead: 60% each');
    expect(ambiguous).toContain('Language experts: 20% each');
  });

  test.each(['deploy to vercel', '버셀 배포'])('%s reaches fe-vercel-agent', (request) => {
    const words = request.split(' ');
    const actions = Object.entries(action_verbs)
      .filter(([, verbs]) =>
        Object.values(verbs)
          .flat()
          .some((word) => words.includes(word))
      )
      .map(([action]) => action);
    expect(actions).toContain('deploy');
    expect(
      Object.keys(triggers).filter((name) => confidence(name, words, [], actions) === 60)
    ).toEqual(['fe-vercel-agent']);
    expect(triggers).not.toHaveProperty('skill-vercel-deploy');
  });

  test('the trigger words of wiki-rag are keywords and list options on their own', () => {
    for (const word of ['아키텍처', '워크플로우', '무슨 에이전트', '규칙']) {
      expect(confidence('skill-wiki-rag', [word], [], [])).toBe(40);
    }
  });

  test('the example without an agent has none, and terraform has one', () => {
    const noMatch = section(detection, '### No Match (< 30% confidence)');
    const [, domain] = noMatch.match(/domain: (\w+)/) ?? [];
    const [, pattern] = noMatch.match(/file_patterns: \["\*(\.\w+)"\]/) ?? [];
    const scores = Object.keys(triggers).map((name) =>
      confidence(name, [domain], [`a${pattern}`], [])
    );
    expect(Math.max(...scores)).toBe(0);
    expect(confidence('infra-aws-expert', ['terraform'], ['main.tf'], ['review'])).toBe(90);
  });
});

describe('stage marker of structured-dev-cycle (K20)', () => {
  const PATTERN = /^d=\$\(bash .*$/gm;
  const commands = (skill('structured-dev-cycle').match(PATTERN) ?? []).map((c) => c.trim());
  const clears = commands.filter((command) => /\brm\b/.test(command));
  let base: string;
  let project: string;
  // A git variable of the caller (a commit hook) would point the command at another tree.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
  );

  beforeAll(() => {
    base = mkdtempSync(join(tmpdir(), 'dev-stage-'));
    // A project of its own, so that the test does not need the checkout to be a git repository.
    project = join(base, 'project');
    const helper = '.claude/hooks/scripts/omcustom-state-dir.sh';
    mkdirSync(join(project, '.claude/hooks/scripts'), { recursive: true });
    copyFileSync(join(REPO, helper), join(project, helper));
    expect(spawnSync('git', ['init', '-q'], { cwd: project, env }).status).toBe(0);
    mkdirSync(join(base, 'bin'));
    mkdirSync(join(base, 'state'), { mode: 0o700 });
    // Like macOS /usr/bin/trash: an option it does not know is an error and nothing is removed.
    const rm = join(base, 'bin/rm');
    writeFileSync(rm, '#!/bin/sh\ncase "$1" in -*) exit 1 ;; esac\nexec /bin/rm "$@"\n');
    chmodSync(rm, 0o755);
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  const run = (command: string): number | null =>
    spawnSync('bash', ['-c', command], {
      cwd: project,
      env: {
        ...env,
        PATH: `${join(base, 'bin')}:${process.env.PATH}`,
        OMCUSTOM_STATE_DIR: join(base, 'state'),
      },
    }).status;

  test('both clear commands remove the marker when rm rejects options', () => {
    expect(clears).toHaveLength(2);
    for (const clear of clears) {
      expect(run(commands[0])).toBe(0);
      expect(readdirSync(join(base, 'state'))).toHaveLength(1);
      expect(run(clear)).toBe(0);
      expect(readdirSync(join(base, 'state'))).toEqual([]);
      expect(run(clear)).toBe(0);
    }
    expect(existsSync(join(base, 'state'))).toBe(true);
  });

  test('the table does not claim that the hook blocks Bash', () => {
    const rows = section(skill('structured-dev-cycle'), '## Stages').match(/^\| \d .*$/gm) ?? [];
    expect(rows).toHaveLength(6);
    expect(rows.filter((row) => row.split('|')[4].includes('Bash'))).toEqual([]);
  });
});

describe('routing skills in the main conversation (decision 7)', () => {
  test.each(ROUTING)('%s is no fork and is written for the main conversation', (name) => {
    const text = skill(name);
    const meta = parse(text.split('---')[1]);
    expect(Object.keys(meta).sort()).toEqual(['description', 'name', 'scope', 'user-invocable']);
    expect(text).not.toMatch(/When this skill spawns/);
    expect(text).toContain('When you delegate through the Agent tool');
    expect(text).toContain('nothing triggers it automatically');
    expect(text).not.toMatch(/[Aa]uto-triggered|automatically triggered/);
  });

  test.each(ROUTING)('%s numbers its steps without a gap', (name) => {
    const steps = [...skill(name).matchAll(/^### Step (\d+): /gm)].map((m) => Number(m[1]));
    expect(steps).toEqual([1, 2, 3, 4]);
  });

  test.each(ROUTING)('%s gives examples for new agents that it cannot route', (name) => {
    const [routes, fallback] = skill(name).split('## No Match Fallback');
    const examples = [...fallback.matchAll(/"([\p{L}\d]+)[^"]*"/gu)].map((m) => m[1].toLowerCase());
    expect(examples.length).toBeGreaterThan(0);
    expect(examples.filter((example) => routes.toLowerCase().includes(example))).toEqual([]);
  });

  test('no skill that starts agents is a fork', () => {
    const forks = readdirSync(join(REPO, '.claude/skills')).filter(
      (name) =>
        existsSync(join(REPO, '.claude/skills', name, 'SKILL.md')) &&
        parse(skill(name).split('---')[1]).context === 'fork'
    );
    const delegating = forks.filter((name) =>
      /Agent tool|Agent\(|Task tool|spawn|bypassPermissions/i.test(skill(name))
    );
    expect(delegating).toEqual([]);
  });

  test('the skill generator does not ask for a fork in routing skills', () => {
    const prompt = read('packages/serve/src/lib/server/claude-cli.ts');
    expect(prompt).toContain('Do not add "context: fork" to a skill that routes, delegates');
    expect(prompt).not.toContain('only for routing/orchestration skills');
  });

  test('R006 states the number of fork skills', () => {
    const { status, stdout } = spawnSync('bash', ['.github/scripts/verify-fork-list.sh'], {
      cwd: REPO,
      encoding: 'utf8',
    });
    expect(stdout).not.toMatch(/^ {2}- .*-routing$/m);
    expect(status).toBe(0);
  });
});

describe('orchestration without optional features', () => {
  /** The one line that says what happens without Agent Teams, if it starts the agents. */
  function wayWithoutTeams(text: string): boolean {
    const line = text
      .split('\n')
      .find((l) =>
        /^When Detection resolves to \*\*No\*\*|^\*\*Agent Teams가 비활성일 때\*\*/.test(l)
      );
    if (line === undefined || /종료합니다|실행하지 않|\b(do not|never) route\b/.test(line))
      return false;
    return (
      /route via the Agent tool under R009\/R010/.test(line) ||
      (/페르소나 4개를 한 메시지에서 Agent 도구로 병렬 실행합니다/.test(line) &&
        /페르소나마다 Agent를 다시 실행하고/.test(line))
    );
  }

  test.each([
    ...ROUTING,
    'roundtable-debate',
  ])('%s names both conditions of Agent Teams and starts agents without it (K27, K28)', (name) => {
    const text = skill(name);
    expect(text).toContain('CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1');
    expect(text).toContain('TeamCreate');
    expect(wayWithoutTeams(text)).toBe(true);
  });

  test('the debate has four personas, and a way that starts none is not accepted', () => {
    const text = skill('roundtable-debate');
    const phase = section(text, '### Phase 0: Independent Parallel Analysis');
    expect(phase.match(/→ Agent\([\w-]+\)/g)).toHaveLength(4);
    const planted = text.replace(/^(\*\*Agent Teams가 비활성일 때\*\*).*$/m, '$1: 종료합니다.');
    expect(planted).not.toBe(text);
    expect(wayWithoutTeams(planted)).toBe(false);
  });

  test.each(ROUTING)('%s tells a failed herdr detection from an inactive herdr (B-49)', (name) => {
    const rows = section(skill(name), '## herdr Delegation (herdr-delegate)').match(/^\| \d .*$/gm);
    expect(rows?.map((row) => row.split('|')[1].match(/\d/g)?.join())).toEqual(['0', '1,8', '2']);
    expect(rows?.[2]).toContain('any other value');
    expect(rows?.[2]).toMatch(/Report the command and its error, delegate nothing to herdr/);
  });

  test('herdr detection ends with 2 on a usage error', () => {
    const script = '.claude/skills/herdr-delegate/scripts/hc-detect.sh';
    expect(spawnSync('bash', [script, '--unknown'], { cwd: REPO }).status).toBe(2);
  });

  test('grill-with-docs delegates its files (K30)', () => {
    const text = skill('grill-with-docs');
    for (const heading of ['### Update CONTEXT.md inline', '### Offer ADRs sparingly']) {
      expect(section(text, heading)).toMatch(/(?<!not |never )\bdelegate .*`arch-documenter`/);
    }
  });

  test('research is stopped only for a question with one answer (F20)', () => {
    const guard = section(skill('research'), '### Guard 1: Query Complexity Assessment');
    const simple = guard.match(/indicators_simple:\n((?: {2}- .*\n)+)/)?.[1];
    expect(simple).toBe('  - Query has a single definitive answer\n');
    expect(section(skill('research'), '## Pre-flight Guards')).not.toMatch(/USD|\d+ words/);
  });
});
