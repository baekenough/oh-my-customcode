import { execFileSync } from 'node:child_process';

export interface UserFeedbackEntry {
  issueNumber: number;
  title: string;
  body: string;
  createdAt: string;
  /** Extracted target: agent name, skill name, or rule ID */
  target: string;
  targetType: 'agent' | 'skill' | 'rule' | 'general';
  sentiment: 'positive' | 'negative' | 'suggestion';
  feedbackSource: 'user_explicit';
}

/**
 * Parses a GitHub issue into a UserFeedbackEntry.
 * Extracts target, targetType, and sentiment from title/body text.
 * Precedence for targetType: rule > skill > agent > general.
 * Issue content is treated as plain text — never evaluated as code.
 */
export function parseIssueToFeedback(issue: {
  number: number;
  title: string;
  body: string;
  createdAt: string;
}): UserFeedbackEntry {
  const title = issue.title.toLowerCase();
  const body = (issue.body ?? '').toLowerCase();
  const combined = `${title} ${body}`;

  let target = 'general';
  let targetType: UserFeedbackEntry['targetType'] = 'general';

  // Agent patterns: "agent: xxx", "에이전트: xxx"
  const agentMatch = combined.match(/(?:agent|에이전트)[:\s]+([a-z][\w-]+)/);
  if (agentMatch) {
    target = agentMatch[1];
    targetType = 'agent';
  }

  // Skill patterns (overrides agent): "skill: xxx", "스킬: xxx"
  const skillMatch = combined.match(/(?:skill|스킬)[:\s]+([a-z][\w-]+)/);
  if (skillMatch) {
    target = skillMatch[1];
    targetType = 'skill';
  }

  // Rule patterns (highest precedence): "R0xx"
  const ruleMatch = combined.match(/\b(R\d{3})\b/i);
  if (ruleMatch) {
    target = ruleMatch[1].toUpperCase();
    targetType = 'rule';
  }

  // Sentiment detection from title keywords
  let sentiment: UserFeedbackEntry['sentiment'] = 'suggestion';
  if (
    title.includes('bug') ||
    title.includes('fail') ||
    title.includes('broken') ||
    title.includes('실패')
  ) {
    sentiment = 'negative';
  } else if (
    title.includes('great') ||
    title.includes('good') ||
    title.includes('좋') ||
    title.includes('잘')
  ) {
    sentiment = 'positive';
  }

  return {
    issueNumber: issue.number,
    title: issue.title,
    body: issue.body ?? '',
    createdAt: issue.createdAt,
    target,
    targetType,
    sentiment,
    feedbackSource: 'user_explicit',
  };
}

/** The GitHub search behind `gh issue list --label` returns no more than this. */
const MAX_ISSUES = 1000;
const GH_ARGS = [
  ...['issue', 'list', '--label', 'feedback', '--state', 'all'],
  ...['--json', 'number,title,body,createdAt', '--limit', String(MAX_ISSUES)],
];
/** One request per 100 issues. */
const GH_TIMEOUT_MS = 60_000;
/** An issue body can have 65,536 characters; the default of 1 MiB fails after a few long ones. */
const GH_MAX_BUFFER = 256 * 1024 * 1024;

/**
 * Fetches the GitHub issues labeled 'feedback' using the gh CLI, newest first.
 * A failed call gives an empty array and a notice, so that it does not look like "no feedback";
 * so does a list that may have been cut. Notices go to stderr: stdout can hold a JSON report.
 */
export function fetchUserFeedbackIssues(): UserFeedbackEntry[] {
  try {
    const raw = execFileSync('gh', GH_ARGS, {
      encoding: 'utf-8',
      env: process.env,
      maxBuffer: GH_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: GH_TIMEOUT_MS,
    });
    const issues = JSON.parse(raw) as Array<Parameters<typeof parseIssueToFeedback>[0]>;
    const entries = issues.map(parseIssueToFeedback);
    if (entries.length >= MAX_ISSUES) {
      console.error(
        `Only the newest ${MAX_ISSUES} feedback issues were read. Older ones are not in this report.`
      );
    }
    return entries;
  } catch (err: unknown) {
    console.error(`User feedback from GitHub is missing in this report: ${describeGhFailure(err)}`);
    return [];
  }
}

function describeGhFailure(err: unknown): string {
  const { code, stderr } = err as { code?: unknown; stderr?: unknown };
  if (code === 'ENOENT') return 'the gh command was not found.';
  if (code === 'ETIMEDOUT') return `gh did not answer within ${GH_TIMEOUT_MS / 1000} seconds.`;
  if (err instanceof SyntaxError || err instanceof TypeError)
    return 'gh gave an unexpected answer.';
  const reason = typeof stderr === 'string' ? stderr.trim().split('\n')[0] : '';
  return reason ? `gh said "${reason}"` : 'gh failed.';
}
