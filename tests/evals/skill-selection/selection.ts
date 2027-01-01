/** Pure parts of the skill selection evaluation: requests, stream events, result lines. */

export interface EvalRequest {
  id: string;
  /** Skills that count as right (folder names). Empty: no skill should be called. */
  expected: string[];
  /** 'new', or the id in the research for #2148 that the request was taken from. */
  origin: string;
  prompt: string;
}

export type Outcome = 'skill' | 'none' | 'error' | 'limit';

export interface RunRow {
  type: 'run';
  id: string;
  rep: number;
  outcome: Outcome;
  /** Folder name of the first skill that was called, or null. */
  skill: string | null;
  /** Tools called before the skill, or in the whole run when no skill was called. */
  toolsBefore: string[];
  model: string | null;
  claudeVersion: string | null;
  inputTokens: number;
  /** Known only for runs that were not ended early. */
  costUsd: number | null;
  seconds: number;
  detail: string | null;
}

export interface EvalHeader {
  type: 'header';
  schema: 1;
  label: string;
  startedAt: string;
  requestedModel: string;
  claudeVersion: string;
  requestsHash: string;
  projectHash: string;
  skillsHash: string;
  descriptions: Record<string, string>;
}

export interface ResultFile {
  header: EvalHeader;
  runs: RunRow[];
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];
}

function parseObject(line: string): JsonObject | null {
  try {
    const value: unknown = JSON.parse(line);
    return isObject(value) ? value : null;
  } catch {
    return null; // Not JSON: a warning line of the CLI, or a line that was cut off.
  }
}

export function parseRequests(json: string): EvalRequest[] {
  const list: unknown = JSON.parse(json);
  if (!Array.isArray(list)) {
    throw new Error('the request file must hold a list');
  }
  const seen = new Set<string>();
  return list.map((entry: unknown, index) => {
    const id = isObject(entry) ? text(entry.id) : null;
    const prompt = isObject(entry) ? text(entry.prompt) : null;
    const origin = isObject(entry) ? text(entry.origin) : null;
    if (!isObject(entry) || !id || !prompt || !origin || !Array.isArray(entry.expected)) {
      throw new Error(`request ${index + 1} needs id, expected, origin and prompt`);
    }
    if (seen.has(id)) {
      throw new Error(`request id used twice: ${id}`);
    }
    seen.add(id);
    return { id, expected: strings(entry.expected), origin, prompt };
  });
}

/** What the stream of one `claude -p --output-format stream-json` run has shown so far. */
export interface StreamState {
  model: string | null;
  claudeVersion: string | null;
  /** Tools and skills that the first event says are available; null before that event. */
  tools: string[] | null;
  skills: string[] | null;
  apiKeySource: string | null;
  /** The name in the first Skill call, as the model wrote it. */
  firstSkill: string | null;
  toolsBefore: string[];
  inputTokens: number;
  costUsd: number | null;
  /** Set when the run must stop because of a usage limit. */
  limit: string | null;
  limitWarning: string | null;
  finished: boolean;
  error: string | null;
}

export function newStreamState(): StreamState {
  return {
    model: null,
    claudeVersion: null,
    tools: null,
    skills: null,
    apiKeySource: null,
    firstSkill: null,
    toolsBefore: [],
    inputTokens: 0,
    costUsd: null,
    limit: null,
    limitWarning: null,
    finished: false,
    error: null,
  };
}

const LIMIT_TEXT =
  /(usage|session|weekly|rate|hourly|spending) limit|hit your limit|out of (extra )?usage/i;

function readInit(state: StreamState, event: JsonObject): void {
  state.model = text(event.model);
  state.claudeVersion = text(event.claude_code_version);
  state.apiKeySource = text(event.apiKeySource);
  state.tools = strings(event.tools);
  state.skills = strings(event.skills);
}

function countInput(usage: unknown): number {
  if (!isObject(usage)) {
    return 0;
  }
  const parts = [
    usage.input_tokens,
    usage.cache_creation_input_tokens,
    usage.cache_read_input_tokens,
  ];
  return parts.reduce<number>((sum, part) => sum + (typeof part === 'number' ? part : 0), 0);
}

function readToolCalls(state: StreamState, content: unknown): void {
  for (const block of Array.isArray(content) ? content : []) {
    if (!isObject(block) || block.type !== 'tool_use' || state.firstSkill !== null) {
      continue;
    }
    if (block.name === 'Skill') {
      const input = isObject(block.input) ? block.input : {};
      state.firstSkill = text(input.skill) ?? '(unnamed)';
    } else {
      state.toolsBefore.push(text(block.name) ?? '(unnamed)');
    }
  }
}

function readAssistant(state: StreamState, event: JsonObject): void {
  const message = isObject(event.message) ? event.message : {};
  if (event.error === 'rate_limit' || event.error === 'billing_error') {
    state.limit = `assistant error: ${event.error}`;
  }
  // One message arrives as several events with the same usage, so the largest value is kept.
  state.inputTokens = Math.max(state.inputTokens, countInput(message.usage));
  readToolCalls(state, message.content);
}

function readRateLimit(state: StreamState, event: JsonObject): void {
  const info = isObject(event.rate_limit_info) ? event.rate_limit_info : {};
  const about = `${text(info.rateLimitType) ?? 'unknown'} limit, status ${text(info.status)}`;
  if (info.status === 'rejected') {
    state.limit = about;
  } else if (info.isUsingOverage === true) {
    state.limit = `${about}, paid extra usage is in use`;
  } else if (info.status !== 'allowed') {
    state.limitWarning = about;
  }
}

function readResult(state: StreamState, event: JsonObject): void {
  state.finished = true;
  state.costUsd = typeof event.total_cost_usd === 'number' ? event.total_cost_usd : null;
  if (event.is_error !== true && event.subtype === 'success') {
    return;
  }
  const said = text(event.result) ?? strings(event.errors).join('; ');
  state.error = `${text(event.subtype)}: ${said}`.slice(0, 300);
  if (event.api_error_status === 429 || LIMIT_TEXT.test(said)) {
    state.limit = state.error;
  }
}

/** Reads one line of the stream into the state. Lines that are not JSON objects are ignored. */
export function readStreamLine(state: StreamState, line: string): void {
  const event = parseObject(line);
  if (event === null) {
    return;
  }
  if (event.type === 'system' && event.subtype === 'init') {
    readInit(state, event);
  } else if (event.type === 'assistant') {
    readAssistant(state, event);
  } else if (event.type === 'rate_limit_event') {
    readRateLimit(state, event);
  } else if (event.type === 'result') {
    readResult(state, event);
  }
}

/** A run is over as soon as a skill was called, a limit showed up, or the result arrived. */
export function isDecided(state: StreamState): boolean {
  return state.firstSkill !== null || state.limit !== null || state.finished;
}

export function outcomeOf(state: StreamState): Outcome {
  if (state.firstSkill !== null) {
    return 'skill';
  }
  if (state.limit !== null) {
    return 'limit';
  }
  return state.finished && state.error === null ? 'none' : 'error';
}

/** `omcustom:wiki` and `/wiki` both become the folder name `wiki`. */
export function toFolderName(called: string, folderByName: Record<string, string>): string {
  const name = called.trim().replace(/^\//, '');
  return folderByName[name] ?? name;
}

const ALLOWED_TOOLS = new Set(['Skill', 'Read', 'Grep', 'Glob']);

/**
 * Why the start event shows a setup that must not be measured, or null when it is fine.
 * `listed` are the skills that the event must name. Claude Code 2.1.358 leaves out skills with
 * `user-invocable: false` there although the model sees them, so those cannot be checked here.
 */
export function setupProblem(state: StreamState, listed: string[]): string | null {
  if (state.tools === null || state.skills === null) {
    return null;
  }
  const extra = state.tools.filter((tool) => !ALLOWED_TOOLS.has(tool));
  if (extra.length > 0) {
    return `tools that must not be there: ${extra.join(', ')}`;
  }
  if (!state.tools.includes('Skill')) {
    return 'the Skill tool is missing';
  }
  const offered = new Set(state.skills);
  const missing = listed.filter((skill) => !offered.has(skill));
  return missing.length > 0 ? `skills that were not loaded: ${missing.join(', ')}` : null;
}

/** Reads a result file. A last line that was cut off by an interruption is dropped. */
export function parseResultFile(content: string): ResultFile {
  const lines = content.split('\n');
  const complete = lines.slice(0, -1).filter((line) => line.trim() !== '');
  const objects = complete.map((line, index) => {
    const value = parseObject(line);
    // A resumed run starts a new line after a cut-off one, so a broken line can be in the middle.
    if (value === null && index === 0) {
      throw new Error('the first line of the result file is not a header');
    }
    return value;
  });
  const header = objects[0];
  if (!header || header.type !== 'header' || header.schema !== 1) {
    throw new Error('the first line of the result file is not a header');
  }
  const runs = objects.filter((value) => value?.type === 'run');
  return { header: header as unknown as EvalHeader, runs: runs as unknown as RunRow[] };
}

export function isMeasured(run: RunRow): boolean {
  return run.outcome === 'skill' || run.outcome === 'none';
}
