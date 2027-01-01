/** Starts `claude -p` runs, ends each one at the first Skill call, and appends the results. */

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  type EvalHeader,
  type EvalRequest,
  isDecided,
  isMeasured,
  newStreamState,
  outcomeOf,
  parseResultFile,
  type RunRow,
  readStreamLine,
  type StreamState,
  setupProblem,
  toFolderName,
} from './selection';

export const MAX_PARALLEL = 4;
/** After this many failed runs in a row the evaluation stops instead of using up the budget. */
const MAX_ERRORS_IN_A_ROW = 3;

export interface RunnerOptions {
  /** The command to start; tests put a script here. */
  claude: string[];
  model: string;
  cwd: string;
  outFile: string;
  folderByName: Record<string, string>;
  /** Skills that the start event must name, see setupProblem. */
  listedSkills: string[];
  parallel: number;
  timeoutMs: number;
  /** Time between the request to end and the forced end of a run. */
  killAfterMs?: number;
  /** Folder for the raw stream of every run, to check the detection by other means. */
  streamsDir?: string;
  log: (line: string) => void;
  signal?: AbortSignal;
}

export interface Job {
  request: EvalRequest;
  rep: number;
}

export interface CampaignResult {
  started: number;
  /** Why the evaluation ended before all jobs were done, or null. */
  stopped: string | null;
}

/** No tool that writes or runs commands, no user or local settings, no MCP servers, no transcript. */
export function claudeArguments(prompt: string, model: string): string[] {
  return [
    '-p',
    prompt,
    '--model',
    model,
    '--tools',
    'Skill,Read,Grep,Glob',
    '--setting-sources',
    'project',
    '--strict-mcp-config',
    '--no-chrome',
    '--no-session-persistence',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--output-format',
    'stream-json',
    '--verbose',
  ];
}

const KEPT_VARIABLES = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN']);

/**
 * Drops what the calling session would pass on (session ids, effort, feature switches) and every
 * API key, so that a run uses the subscription and never a paid key.
 */
export function childEnvironment(env: Record<string, string | undefined>): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    const dropped = /^(CLAUDE|ANTHROPIC)/.test(name) && !KEPT_VARIABLES.has(name);
    if (value !== undefined && !dropped) {
      kept[name] = value;
    }
  }
  kept.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  kept.DISABLE_AUTOUPDATER = '1';
  return kept;
}

/** All jobs in a fixed mixed order, so that an interruption or a slow hour hits all skills alike. */
export function planJobs(requests: EvalRequest[], reps: number): Job[] {
  const jobs: Job[] = [];
  for (let rep = 1; rep <= reps; rep += 1) {
    for (const request of requests) {
      jobs.push({ request, rep });
    }
  }
  let seed = 1;
  for (let i = jobs.length - 1; i > 0; i -= 1) {
    seed = (seed * 48271) % 2147483647;
    const j = seed % (i + 1);
    [jobs[i], jobs[j]] = [jobs[j] as Job, jobs[i] as Job];
  }
  return jobs;
}

/** Creates the result file, or checks that an existing one belongs to the same evaluation. */
export function openResultFile(path: string, header: EvalHeader): RunRow[] {
  if (!existsSync(path)) {
    writeFileSync(path, `${JSON.stringify(header)}\n`, { flag: 'wx' });
    return [];
  }
  const content = readFileSync(path, 'utf8');
  const file = parseResultFile(content);
  const keys = [
    'label',
    'requestedModel',
    'claudeVersion',
    'requestsHash',
    'projectHash',
    'skillsHash',
  ] as const;
  const different = keys.filter((key) => file.header[key] !== header[key]);
  if (different.length > 0) {
    throw new Error(`${path} belongs to another evaluation, different: ${different.join(', ')}`);
  }
  if (!content.endsWith('\n')) {
    appendFileSync(path, '\n'); // Close a line that was cut off; it is skipped when reading.
  }
  return file.runs;
}

export function remainingJobs(jobs: Job[], done: RunRow[]): Job[] {
  const measured = new Set(done.filter(isMeasured).map((run) => `${run.id}#${run.rep}`));
  return jobs.filter((job) => !measured.has(`${job.request.id}#${job.rep}`));
}

async function readLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => boolean
): Promise<void> {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of stream) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (!onLine(line)) {
        return;
      }
    }
  }
  onLine(rest);
}

interface FinishedRun {
  state: StreamState;
  problem: string | null;
  aborted: boolean;
}

async function runOnce(job: Job, options: RunnerOptions): Promise<FinishedRun> {
  const state = newStreamState();
  const lines: string[] = [];
  let problem: string | null = null;
  const child = Bun.spawn(
    [...options.claude, ...claudeArguments(job.request.prompt, options.model)],
    {
      cwd: options.cwd,
      env: childEnvironment(process.env),
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    }
  );
  let forced: ReturnType<typeof setTimeout> | undefined;
  const end = (): void => {
    child.kill('SIGTERM');
    forced ??= setTimeout(() => child.kill('SIGKILL'), options.killAfterMs ?? 5_000);
  };
  const timer = setTimeout(() => {
    problem ??= `no decision after ${options.timeoutMs / 1000} s`;
    end();
  }, options.timeoutMs);
  options.signal?.addEventListener('abort', end, { once: true });
  if (options.signal?.aborted) {
    end();
  }
  await readLines(child.stdout, (line) => {
    lines.push(line);
    readStreamLine(state, line);
    problem ??= setupProblem(state, options.listedSkills);
    return problem === null && !isDecided(state);
  });
  if (!state.finished) {
    end();
  }
  await child.exited;
  clearTimeout(timer);
  clearTimeout(forced);
  options.signal?.removeEventListener('abort', end);
  if (options.streamsDir) {
    mkdirSync(options.streamsDir, { recursive: true });
    writeFileSync(join(options.streamsDir, `${job.request.id}-${job.rep}.jsonl`), lines.join('\n'));
  }
  return { state, problem, aborted: options.signal?.aborted === true && !isDecided(state) };
}

function toRow(job: Job, run: FinishedRun, seconds: number, options: RunnerOptions): RunRow {
  const { state } = run;
  const failed = run.problem !== null && state.firstSkill === null;
  const outcome = failed ? 'error' : outcomeOf(state);
  return {
    type: 'run',
    id: job.request.id,
    rep: job.rep,
    outcome,
    skill: state.firstSkill === null ? null : toFolderName(state.firstSkill, options.folderByName),
    toolsBefore: state.toolsBefore,
    model: state.model,
    claudeVersion: state.claudeVersion,
    inputTokens: state.inputTokens,
    costUsd: state.costUsd,
    seconds: Math.round(seconds * 10) / 10,
    detail: run.problem ?? state.limit ?? state.error,
  };
}

/** Runs the jobs, at most `parallel` at a time. Every result is on disk before the next one starts. */
export async function runCampaign(jobs: Job[], options: RunnerOptions): Promise<CampaignResult> {
  if (options.parallel < 1 || options.parallel > MAX_PARALLEL) {
    throw new Error(`parallel must be 1 to ${MAX_PARALLEL}`);
  }
  const abort = new AbortController();
  const inner: RunnerOptions = {
    ...options,
    signal: options.signal ? AbortSignal.any([options.signal, abort.signal]) : abort.signal,
  };
  const queue = [...jobs];
  let started = 0;
  let errorsInARow = 0;
  let stopped: string | null = null;
  let warned = false;

  const stop = (reason: string): void => {
    stopped ??= reason;
    abort.abort();
  };

  const record = (row: RunRow, state: StreamState): void => {
    appendFileSync(options.outFile, `${JSON.stringify(row)}\n`);
    options.log(
      `${row.id}#${row.rep}: ${row.skill ?? row.outcome}${row.detail ? ` (${row.detail})` : ''}`
    );
    if (state.limitWarning && !warned) {
      warned = true;
      options.log(`warning: close to a usage limit: ${state.limitWarning}`);
    }
    errorsInARow = row.outcome === 'error' ? errorsInARow + 1 : 0;
    if (state.limit !== null) {
      stop(`usage limit: ${state.limit}`);
    } else if (errorsInARow >= MAX_ERRORS_IN_A_ROW) {
      stop(`${errorsInARow} failed runs in a row, last: ${row.detail ?? 'no result event'}`);
    }
  };

  const worker = async (): Promise<void> => {
    for (let job = queue.shift(); job && !inner.signal?.aborted; job = queue.shift()) {
      started += 1;
      const begin = performance.now();
      const run = await runOnce(job, inner);
      if (!run.aborted) {
        record(toRow(job, run, (performance.now() - begin) / 1000, inner), run.state);
      }
    }
  };

  await Promise.all(Array.from({ length: options.parallel }, worker));
  if (options.signal?.aborted) {
    stopped ??= 'interrupted';
  }
  return { started, stopped };
}
