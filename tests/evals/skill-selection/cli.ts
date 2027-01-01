#!/usr/bin/env bun
/** Command line of the skill selection evaluation. See README.md in this folder. */

import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { compareResults, formatComparison, formatReport } from './report';
import {
  type Job,
  MAX_PARALLEL,
  openResultFile,
  planJobs,
  remainingJobs,
  runCampaign,
} from './runner';
import { type EvalHeader, type EvalRequest, parseRequests, parseResultFile } from './selection';
import {
  createWorkingCopy,
  hashWorkingCopy,
  projectHash,
  readSkillSet,
  removeWorkingCopy,
  requestsHash,
} from './working-copy';

const USAGE = `usage:
  bun tests/evals/skill-selection/cli.ts run --label before --out FILE [--model sonnet] [--reps 3]
      [--skills DIR] [--only ID,ID] [--max-runs N] [--parallel 1-${MAX_PARALLEL}] [--streams DIR] [--plan]
  bun tests/evals/skill-selection/cli.ts report FILE
  bun tests/evals/skill-selection/cli.ts compare BEFORE AFTER

run uses the Claude subscription of the signed-in user. --plan shows the runs without starting them.`;

const REQUEST_FILE = resolve(import.meta.dir, 'requests.json');
const DEFAULT_SKILLS = resolve(import.meta.dir, '../../../.claude/skills');

function positive(value: string, name: string): number {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1) {
    throw new Error(`--${name} must be a whole number above 0`);
  }
  return number;
}

function pickRequests(all: EvalRequest[], only: string | undefined): EvalRequest[] {
  if (only === undefined) {
    return all;
  }
  return only.split(',').map((id) => {
    const request = all.find((candidate) => candidate.id === id);
    if (!request) {
      throw new Error(`unknown request: ${id}`);
    }
    return request;
  });
}

function versionOf(claude: string): string {
  const result = Bun.spawnSync([claude, '--version'], { stdin: 'ignore' });
  const version = /^\S+/.exec(result.stdout.toString())?.[0];
  if (!result.success || !version) {
    throw new Error(`${claude} --version failed`);
  }
  return version;
}

/**
 * Claude Code 2.1.358 leaves an empty folder for the working copy in ~/.claude/projects after some
 * runs. `purge` removes the data of this one path; it exits with 1 when there is nothing to remove.
 */
function purgeProjectData(claude: string, root: string): void {
  Bun.spawnSync([claude, 'purge', '--yes', realpathSync(root)], { stdin: 'ignore' });
}

function parseRunOptions(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      label: { type: 'string' },
      out: { type: 'string' },
      model: { type: 'string', default: 'sonnet' },
      reps: { type: 'string', default: '3' },
      skills: { type: 'string', default: DEFAULT_SKILLS },
      only: { type: 'string' },
      'max-runs': { type: 'string' },
      parallel: { type: 'string', default: String(MAX_PARALLEL) },
      timeout: { type: 'string', default: '180' },
      streams: { type: 'string' },
      claude: { type: 'string', default: 'claude' },
      plan: { type: 'boolean', default: false },
    },
  });
  if (!values.label || !values.out) {
    throw new Error('run needs --label and --out');
  }
  return { ...values, label: values.label, out: values.out };
}

async function runJobs(
  jobs: Job[],
  skills: ReturnType<typeof readSkillSet>,
  options: ReturnType<typeof parseRunOptions>
): Promise<number> {
  const root = createWorkingCopy(skills);
  const before = hashWorkingCopy(root);
  const interrupt = new AbortController();
  const onSignal = (): void => interrupt.abort();
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  console.log(`working copy: ${root}`);
  try {
    const result = await runCampaign(jobs, {
      claude: [options.claude],
      model: options.model,
      cwd: root,
      outFile: options.out,
      folderByName: skills.folderByName,
      listedSkills: skills.listed,
      parallel: positive(options.parallel, 'parallel'),
      timeoutMs: positive(options.timeout, 'timeout') * 1000,
      streamsDir: options.streams,
      log: console.log,
      signal: interrupt.signal,
    });
    const unchanged = hashWorkingCopy(root) === before;
    console.log(`runs started: ${result.started}, working copy unchanged: ${unchanged}`);
    if (result.stopped) {
      console.log(`STOPPED: ${result.stopped}. The same command continues where it ended.`);
    }
    return result.stopped || !unchanged ? 3 : 0;
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    purgeProjectData(options.claude, root);
    removeWorkingCopy(root);
  }
}

async function run(args: string[]): Promise<number> {
  const options = parseRunOptions(args);
  if (process.env.CI && !options.plan) {
    throw new Error('this evaluation is never run in CI');
  }
  const requests = parseRequests(readFileSync(REQUEST_FILE, 'utf8'));
  const skills = readSkillSet(resolve(options.skills));
  const header: EvalHeader = {
    type: 'header',
    schema: 1,
    label: options.label,
    startedAt: new Date().toISOString(),
    requestedModel: options.model,
    claudeVersion: versionOf(options.claude),
    requestsHash: requestsHash(requests),
    projectHash: projectHash(),
    skillsHash: skills.hash,
    descriptions: skills.descriptions,
  };
  const jobs = planJobs(pickRequests(requests, options.only), positive(options.reps, 'reps'));
  if (options.plan) {
    console.log(
      `${jobs.length} runs at most, model ${options.model}, Claude Code ${header.claudeVersion}`
    );
    return 0;
  }
  const open = remainingJobs(jobs, openResultFile(options.out, header));
  const limit = options['max-runs'];
  const next = limit === undefined ? open : open.slice(0, positive(limit, 'max-runs'));
  console.log(
    `${jobs.length} runs planned, ${jobs.length - open.length} done, ${next.length} to start`
  );
  return next.length === 0 ? 0 : runJobs(next, skills, options);
}

function main(command: string | undefined, args: string[]): Promise<number> | number {
  const requests = (): EvalRequest[] => parseRequests(readFileSync(REQUEST_FILE, 'utf8'));
  const load = (path: string) => parseResultFile(readFileSync(path, 'utf8'));
  const [first, second] = args;
  if (command === 'run') {
    return run(args);
  }
  if (command === 'report' && first) {
    console.log(formatReport(requests(), load(first)));
    return 0;
  }
  if (command === 'compare' && first && second) {
    const result = compareResults(requests(), load(first), load(second));
    console.log(formatComparison(result));
    return result.accepted ? 0 : 1;
  }
  console.error(USAGE);
  return 2;
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv[2], process.argv.slice(3));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 2;
  }
}
