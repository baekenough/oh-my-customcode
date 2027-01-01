// Uses a shell script in place of `claude`: no model, no network, no cost.
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  childEnvironment,
  claudeArguments,
  type Job,
  openResultFile,
  planJobs,
  type RunnerOptions,
  remainingJobs,
  runCampaign,
} from './runner';
import { type EvalHeader, type EvalRequest, parseResultFile, type RunRow } from './selection';
import {
  createWorkingCopy,
  hashWorkingCopy,
  readFrontmatter,
  readSkillSet,
  removeWorkingCopy,
  requestsHash,
} from './working-copy';

const FAKE_CLAUDE = `
printf 'start\\n' >> "$PWD/log"
echo '{"type":"system","subtype":"init","model":"m","claude_code_version":"9","tools":["Skill","Read"],"skills":["wiki"]}'
case "$2" in
  skill*) echo '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Skill","input":{"skill":"omcustom:wiki"}}]}}'
          exec sleep 60 ;;
  limit*) echo '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour"}}'
          exec sleep 60 ;;
  hang*)  exec sleep 60 ;;
  stubborn*) trap '' TERM
          exec sleep 60 ;;
  crash*) exit 1 ;;
  *)      sleep 0.2
          printf 'end\\n' >> "$PWD/log"
          printf '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.01}' ;;
esac
`;

const header: EvalHeader = {
  type: 'header',
  schema: 1,
  label: 'before',
  startedAt: 'now',
  requestedModel: 'm',
  claudeVersion: '9',
  requestsHash: 'r',
  projectHash: 'p',
  skillsHash: 's',
  descriptions: {},
};

let root: string;
let options: RunnerOptions;
let logged: string[];

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'skill-eval-test-'));
  const script = join(root, 'claude.sh');
  writeFileSync(script, FAKE_CLAUDE);
  logged = [];
  options = {
    claude: ['sh', script],
    model: 'm',
    cwd: root,
    outFile: join(root, 'out.jsonl'),
    folderByName: { 'omcustom:wiki': 'wiki' },
    listedSkills: ['wiki'],
    parallel: 2,
    timeoutMs: 20_000,
    log: (line) => logged.push(line),
  };
  openResultFile(options.outFile, header);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const jobsFor = (...prompts: string[]): Job[] =>
  prompts.map((prompt) => ({
    request: { id: prompt, expected: [], origin: 'new', prompt },
    rep: 1,
  }));
const rows = (): RunRow[] => parseResultFile(readFileSync(options.outFile, 'utf8')).runs;

describe('runCampaign', () => {
  test('ends a run at the Skill call and records both kinds of result', async () => {
    const begin = performance.now();
    const streamsDir = join(root, 'streams');
    const result = await runCampaign(jobsFor('skill', 'nothing'), { ...options, streamsDir });
    expect(result).toEqual({ started: 2, stopped: null });
    const found = Object.fromEntries(rows().map((row) => [row.id, [row.outcome, row.skill]]));
    expect(found).toEqual({ skill: ['skill', 'wiki'], nothing: ['none', null] });
    expect(performance.now() - begin).toBeLessThan(15_000); // The script itself would sleep 60 s.
    expect(readdirSync(streamsDir).sort()).toEqual(['nothing-1.jsonl', 'skill-1.jsonl']);
  });

  test('keeps to the number of parallel runs', async () => {
    await runCampaign(jobsFor('a', 'b', 'c', 'd', 'e', 'f'), options);
    let open = 0;
    let most = 0;
    for (const line of readFileSync(join(root, 'log'), 'utf8').trim().split('\n')) {
      open += line === 'start' ? 1 : -1;
      most = Math.max(most, open);
    }
    expect(rows()).toHaveLength(6);
    expect(most).toBe(2);
    await expect(runCampaign([], { ...options, parallel: 5 })).rejects.toThrow('1 to 4');
  });

  test('a usage limit stops everything: no new run, and the open one is ended', async () => {
    const jobs = jobsFor('hang', 'limit', 'a', 'b', 'c');
    const result = await runCampaign(jobs, options);
    expect(result.started).toBe(2);
    expect(result.stopped).toContain('usage limit: five_hour');
    expect(rows().map((row) => row.outcome)).toEqual(['limit']);
    expect(remainingJobs(jobs, rows())).toHaveLength(5);
  });

  test('stops after three failed runs in a row', async () => {
    const jobs = jobsFor('crash1', 'crash2', 'crash3', 'crash4', 'crash5');
    const result = await runCampaign(jobs, { ...options, parallel: 1 });
    expect(result.started).toBe(3);
    expect(result.stopped).toContain('3 failed runs in a row');
  });

  test('a run without a decision or with a wrong setup is an error, not "none"', async () => {
    await runCampaign(jobsFor('hang'), { ...options, timeoutMs: 300 });
    await runCampaign(jobsFor('nothing'), { ...options, listedSkills: ['wiki', 'fsd'] });
    expect(rows().map((row) => row.outcome)).toEqual(['error', 'error']);
    expect(rows().map((row) => row.detail)).toEqual([
      'no decision after 0.3 s',
      'skills that were not loaded: fsd',
    ]);
  });

  test('a run that ignores the request to end is killed', async () => {
    const begin = performance.now();
    await runCampaign(jobsFor('stubborn'), { ...options, timeoutMs: 500, killAfterMs: 200 });
    expect(rows().map((row) => row.outcome)).toEqual(['error']);
    expect(performance.now() - begin).toBeLessThan(15_000);
  });

  test('an interruption ends the open runs without a result', async () => {
    const interrupt = new AbortController();
    const running = runCampaign(jobsFor('hang', 'hang2', 'a'), {
      ...options,
      signal: interrupt.signal,
    });
    while (!existsSync(join(root, 'log'))) {
      await Bun.sleep(5);
    }
    interrupt.abort();
    expect((await running).stopped).toBe('interrupted');
    expect(rows()).toEqual([]);
  });
});

describe('result file', () => {
  const requests: EvalRequest[] = jobsFor('x', 'y').map((job) => job.request);

  test('a second start skips measured runs and repeats failed ones', async () => {
    const jobs = planJobs(requests, 2);
    expect(jobs).toHaveLength(4);
    expect(planJobs(requests, 2)).toEqual(jobs);
    await runCampaign(jobs.slice(0, 1), options);
    const failed = { ...(rows()[0] as RunRow), id: 'y', rep: 9, outcome: 'error' };
    appendFileSync(options.outFile, `${JSON.stringify(failed)}\n{"type":"run","id":"cut`);
    const done = openResultFile(options.outFile, { ...header, startedAt: 'later' });
    expect(done).toHaveLength(2);
    expect(remainingJobs(jobs, done)).toEqual(jobs.slice(1));
    await runCampaign(jobs.slice(1, 2), options);
    expect(rows()).toHaveLength(3);
  });

  test('the hash of the requests follows prompts, not expectations', () => {
    const relabelled = requests.map((request) => ({ ...request, expected: ['wiki'] }));
    const reworded = requests.map((request) => ({ ...request, prompt: 'z' }));
    expect(requestsHash(relabelled)).toBe(requestsHash(requests));
    expect(requestsHash(reworded)).not.toBe(requestsHash(requests));
  });

  test('refuses to mix two evaluations in one file', () => {
    const other = { ...header, skillsHash: 'new', claudeVersion: '10' };
    expect(() => openResultFile(options.outFile, other)).toThrow(
      'different: claudeVersion, skillsHash'
    );
  });
});

describe('what a run is given', () => {
  test('has no tool that writes or runs commands', () => {
    const args = claudeArguments('p', 'm');
    expect(args[args.indexOf('--tools') + 1]).toBe('Skill,Read,Grep,Glob');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('project');
    expect(args).toContain('--no-session-persistence');
    expect(args).toContain('--strict-mcp-config');
  });

  test('gets no session data and no API key', () => {
    const env = childEnvironment({
      PATH: '/bin',
      CLAUDECODE: '1',
      CLAUDE_EFFORT: 'high',
      ANTHROPIC_API_KEY: 'x',
      CLAUDE_CONFIG_DIR: '/c',
      EMPTY: undefined,
    });
    expect(env).toEqual({
      PATH: '/bin',
      CLAUDE_CONFIG_DIR: '/c',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      DISABLE_AUTOUPDATER: '1',
    });
  });
});

describe('working copy', () => {
  function addSkill(folder: string, content: string): void {
    mkdirSync(join(root, 'skills', folder), { recursive: true });
    writeFileSync(join(root, 'skills', folder, 'SKILL.md'), content);
  }

  test('copies the frontmatter without the body, hooks and allowed tools', () => {
    addSkill(
      'wiki',
      '---\nname: omcustom:wiki\ndescription: Keep a wiki\nhooks: {Stop: []}\nallowed-tools: Bash\n---\nSecret body\n'
    );
    addSkill('go', '---\nname: go\ndescription: "Go: idioms"\nuser-invocable: false\n---\n');
    const skills = readSkillSet(join(root, 'skills'));
    expect(skills.descriptions).toEqual({ go: 'Go: idioms', wiki: 'Keep a wiki' });
    expect(skills.folderByName).toEqual({ go: 'go', 'omcustom:wiki': 'wiki' });
    expect(skills.listed).toEqual(['wiki']);
    const copy = createWorkingCopy(skills, root);
    const written = readFileSync(join(copy, '.claude/skills/wiki/SKILL.md'), 'utf8');
    expect(readFrontmatter(written)).toEqual({ name: 'omcustom:wiki', description: 'Keep a wiki' });
    expect(written).not.toContain('Secret');
    const hash = hashWorkingCopy(copy);
    expect(hashWorkingCopy(copy)).toBe(hash);
    writeFileSync(join(copy, 'new.txt'), '');
    expect(hashWorkingCopy(copy)).not.toBe(hash);
    removeWorkingCopy(copy);
    expect(existsSync(copy)).toBe(false);
  });

  test('refuses an empty folder and names a file without frontmatter', () => {
    mkdirSync(join(root, 'skills'));
    expect(() => readSkillSet(join(root, 'skills'))).toThrow('no skills in');
    addSkill('bad', 'no frontmatter');
    expect(() => readSkillSet(join(root, 'skills'))).toThrow('bad/SKILL.md: no frontmatter');
  });
});
