/** Scoring and comparison of result files. No model and no file access. */

import {
  type EvalHeader,
  type EvalRequest,
  isMeasured,
  type ResultFile,
  type RunRow,
} from './selection';

export const MAX_WRONG_RATE = 0.02;

export type Verdict = 'right' | 'wrong' | 'missed' | 'unwanted';

export function judge(expected: string[], run: RunRow): Verdict {
  if (expected.length === 0) {
    return run.skill === null ? 'right' : 'unwanted';
  }
  if (run.skill === null) {
    return 'missed';
  }
  return expected.includes(run.skill) ? 'right' : 'wrong';
}

export interface Score {
  runs: number;
  right: number;
  /** A skill was needed and another one was called. */
  wrong: number;
  /** A skill was needed and none was called. */
  missed: number;
  /** No skill was needed and one was called. */
  unwanted: number;
  /** Skills called instead of the right one, with counts. */
  others: Record<string, number>;
}

function emptyScore(): Score {
  return { runs: 0, right: 0, wrong: 0, missed: 0, unwanted: 0, others: {} };
}

function addRun(score: Score, expected: string[], run: RunRow): void {
  const verdict = judge(expected, run);
  score.runs += 1;
  score[verdict] += 1;
  if (run.skill !== null && verdict !== 'right') {
    score.others[run.skill] = (score.others[run.skill] ?? 0) + 1;
  }
}

/** The first measured run of every request and repetition; repeated lines are not counted twice. */
export function measuredRuns(runs: RunRow[]): RunRow[] {
  const byKey = new Map<string, RunRow>();
  for (const run of runs) {
    const key = `${run.id}#${run.rep}`;
    if (isMeasured(run) && !byKey.has(key)) {
      byKey.set(key, run);
    }
  }
  return [...byKey.values()];
}

export function scoreRequests(requests: EvalRequest[], runs: RunRow[]): Map<string, Score> {
  const scores = new Map(requests.map((request) => [request.id, emptyScore()]));
  const expected = new Map(requests.map((request) => [request.id, request.expected]));
  for (const run of measuredRuns(runs)) {
    const score = scores.get(run.id);
    if (score) {
      addRun(score, expected.get(run.id) ?? [], run);
    }
  }
  return scores;
}

function mergeScores(scores: Score[]): Score {
  const total = emptyScore();
  for (const score of scores) {
    for (const key of ['runs', 'right', 'wrong', 'missed', 'unwanted'] as const) {
      total[key] += score[key];
    }
    for (const [skill, count] of Object.entries(score.others)) {
      total.others[skill] = (total.others[skill] ?? 0) + count;
    }
  }
  return total;
}

export interface Totals {
  perSkill: Map<string, Score>;
  /** All requests that need a skill. */
  needed: Score;
  /** All requests that need none. */
  notNeeded: Score;
}

export function scoreTotals(requests: EvalRequest[], runs: RunRow[]): Totals {
  const scores = scoreRequests(requests, runs);
  const pick = (matches: (request: EvalRequest) => boolean): Score =>
    mergeScores(requests.filter(matches).map((request) => scores.get(request.id) ?? emptyScore()));
  const skills = [...new Set(requests.flatMap((request) => request.expected.slice(0, 1)))];
  return {
    perSkill: new Map(skills.map((skill) => [skill, pick((r) => r.expected[0] === skill)])),
    needed: pick((request) => request.expected.length > 0),
    notNeeded: pick((request) => request.expected.length === 0),
  };
}

function rate(part: number, whole: number): number {
  return whole === 0 ? 0 : part / whole;
}

function percent(part: number, whole: number): string {
  return `${(rate(part, whole) * 100).toFixed(1)} %`;
}

function listOthers(score: Score): string {
  return Object.entries(score.others)
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .map(([skill, count]) => `${skill} ${count}`)
    .join(', ');
}

function describeHeader(header: EvalHeader, runs: RunRow[]): string[] {
  const models = [...new Set(runs.map((run) => run.model).filter(Boolean))].join(', ');
  return [
    `label: ${header.label}, started ${header.startedAt}`,
    `model: ${models || header.requestedModel}, Claude Code ${header.claudeVersion}, skills ${header.skillsHash}`,
  ];
}

export function formatReport(requests: EvalRequest[], file: ResultFile): string {
  const measured = measuredRuns(file.runs);
  const totals = scoreTotals(requests, file.runs);
  const lines = [
    ...describeHeader(file.header, measured),
    `runs: ${file.runs.length} recorded, ${measured.length} measured`,
    '',
    '| Expected skill | Runs | Right | Wrong | Not called | Called instead |',
    '|---|---:|---:|---:|---:|---|',
  ];
  for (const [skill, score] of totals.perSkill) {
    lines.push(
      `| ${skill} | ${score.runs} | ${score.right} | ${score.wrong} | ${score.missed} | ${listOthers(score)} |`
    );
  }
  const { needed, notNeeded } = totals;
  lines.push(
    '',
    `right: ${needed.right}/${needed.runs} (${percent(needed.right, needed.runs)})`,
    `wrong skill: ${needed.wrong}/${needed.runs} (${percent(needed.wrong, needed.runs)})`,
    `unwanted calls: ${notNeeded.unwanted}/${notNeeded.runs}`,
    '',
    '| Request | Expected | Right | Called instead |',
    '|---|---|---:|---|'
  );
  const scores = scoreRequests(requests, file.runs);
  for (const request of requests) {
    const score = scores.get(request.id) ?? emptyScore();
    const expected = request.expected.join(' or ') || 'none';
    lines.push(
      `| ${request.id} | ${expected} | ${score.right}/${score.runs} | ${listOthers(score)} |`
    );
  }
  return lines.join('\n');
}

export type Change = 'improved' | 'worse' | 'same';

export interface ComparedRequest {
  id: string;
  expected: string[];
  before: Score;
  after: Score;
  change: Change;
}

export interface Comparison {
  /** Reasons why the two files cannot be compared. Not empty means not accepted. */
  problems: string[];
  requests: ComparedRequest[];
  improved: number;
  worse: number;
  before: Totals;
  after: Totals;
  changedDescriptions: string[];
  /** Acceptance conditions that do not hold. */
  failures: string[];
  accepted: boolean;
}

/** One request is one vote, however often it was repeated: repetitions are not independent. */
function changeOf(before: Score, after: Score): Change {
  const difference = rate(after.right, after.runs) - rate(before.right, before.runs);
  if (difference === 0) {
    return 'same';
  }
  return difference > 0 ? 'improved' : 'worse';
}

function modelsOf(file: ResultFile): string {
  return [...new Set(measuredRuns(file.runs).map((run) => run.model ?? 'unknown'))]
    .sort()
    .join(', ');
}

function versionsOf(file: ResultFile): string {
  const versions = measuredRuns(file.runs).map((run) => run.claudeVersion ?? 'unknown');
  return [...new Set(versions)].sort().join(', ');
}

function comparabilityProblems(before: ResultFile, after: ResultFile): string[] {
  const pairs: [string, string, string][] = [
    ['model', modelsOf(before), modelsOf(after)],
    ['Claude Code version', versionsOf(before), versionsOf(after)],
    ['request file', before.header.requestsHash, after.header.requestsHash],
    ['project files', before.header.projectHash, after.header.projectHash],
  ];
  return pairs
    .filter(([, a, b]) => a !== b)
    .map(([what, a, b]) => `${what} differs: ${a} before, ${b} after`);
}

function changedDescriptions(before: EvalHeader, after: EvalHeader): string[] {
  const names = new Set([...Object.keys(before.descriptions), ...Object.keys(after.descriptions)]);
  return [...names].filter((name) => before.descriptions[name] !== after.descriptions[name]).sort();
}

function acceptanceFailures(improved: number, worse: number, after: Totals): string[] {
  const failures: string[] = [];
  if (worse > improved) {
    failures.push(`more requests got worse (${worse}) than better (${improved})`);
  }
  if (rate(after.needed.wrong, after.needed.runs) > MAX_WRONG_RATE) {
    const { wrong, runs } = after.needed;
    failures.push(`wrong skill in ${wrong}/${runs} runs (${percent(wrong, runs)}), allowed 2 %`);
  }
  if (after.notNeeded.unwanted > 0) {
    failures.push(`${after.notNeeded.unwanted} unwanted calls, allowed 0`);
  }
  return failures;
}

export function compareResults(
  requests: EvalRequest[],
  before: ResultFile,
  after: ResultFile
): Comparison {
  const problems = comparabilityProblems(before, after);
  const scoresBefore = scoreRequests(requests, before.runs);
  const scoresAfter = scoreRequests(requests, after.runs);
  const compared = requests.map((request): ComparedRequest => {
    const a = scoresBefore.get(request.id) ?? emptyScore();
    const b = scoresAfter.get(request.id) ?? emptyScore();
    return { ...request, before: a, after: b, change: changeOf(a, b) };
  });
  if (before.header.skillsHash === after.header.skillsHash) {
    problems.push('both files measured the same skills');
  }
  const uneven = compared.filter((r) => r.before.runs === 0 || r.before.runs !== r.after.runs);
  if (uneven.length > 0) {
    problems.push(`missing or uneven runs: ${uneven.map((r) => r.id).join(', ')}`);
  }
  const improved = compared.filter((r) => r.change === 'improved').length;
  const worse = compared.filter((r) => r.change === 'worse').length;
  const totalsAfter = scoreTotals(requests, after.runs);
  const failures = acceptanceFailures(improved, worse, totalsAfter);
  return {
    problems,
    requests: compared,
    improved,
    worse,
    before: scoreTotals(requests, before.runs),
    after: totalsAfter,
    changedDescriptions: changedDescriptions(before.header, after.header),
    failures,
    accepted: problems.length === 0 && failures.length === 0,
  };
}

export function formatComparison(result: Comparison): string {
  const cell = (score: Score): string => {
    const others = listOthers(score);
    return `${score.right}/${score.runs}${others ? ` (${others})` : ''}`;
  };
  const lines = [
    `changed descriptions: ${result.changedDescriptions.join(', ') || 'none'}`,
    '',
    '| Request | Expected | Before | After | Change |',
    '|---|---|---:|---:|---|',
  ];
  for (const r of result.requests) {
    const expected = r.expected.join(' or ') || 'none';
    lines.push(`| ${r.id} | ${expected} | ${cell(r.before)} | ${cell(r.after)} | ${r.change} |`);
  }
  lines.push('', '| Skill | Right before | Right after |', '|---|---:|---:|');
  for (const [skill, score] of result.before.perSkill) {
    const after = result.after.perSkill.get(skill) ?? emptyScore();
    lines.push(`| ${skill} | ${score.right}/${score.runs} | ${after.right}/${after.runs} |`);
  }
  const wrong = (score: Score): string =>
    `${score.wrong}/${score.runs} (${percent(score.wrong, score.runs)})`;
  lines.push(
    '',
    `improved: ${result.improved}, worse: ${result.worse}`,
    `wrong skill: ${wrong(result.before.needed)} before, ${wrong(result.after.needed)} after`,
    `unwanted calls: ${result.before.notNeeded.unwanted} before, ${result.after.notNeeded.unwanted} after`,
    ...result.problems.map((problem) => `NOT COMPARABLE: ${problem}`),
    ...result.failures.map((failure) => `FAILED: ${failure}`),
    result.accepted ? 'ACCEPTED' : 'NOT ACCEPTED'
  );
  return lines.join('\n');
}
