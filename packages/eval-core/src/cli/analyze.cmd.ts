import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Command } from 'commander';
import { createDb, type EvalDb } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import {
  getImprovementSuggestions,
  getRoutingMissPatterns,
  type ImprovementSuggestion,
  type RoutingMissPattern,
  saveImprovementActions,
} from '../query/feedback.js';
import { getDefaultConfig } from '../types/config.js';
import { countSessions } from './count-sessions.js';
import { DEFAULT_MIN_SESSIONS, formatOption, isoDate, positiveInteger } from './options.js';
import { openReadOnlyDb } from './read-only-db.js';
import { suggestionKey } from './suggestion-key.js';

interface AnalyzeCliOptions {
  since?: string;
  minSessions: number;
  format: 'table' | 'json' | 'markdown';
  dbPath?: string;
  save?: boolean;
}

interface ImprovementRule {
  name: string;
  pattern: string;
  min_sessions: number;
  actions: Array<{ type: string; description: string }>;
  confidence: 'low' | 'medium' | 'high';
}

interface ImprovementRulesFile {
  rules: ImprovementRule[];
}

function loadImprovementRules(): ImprovementRulesFile | null {
  // Look for improvement-rules.yml relative to the package root
  const candidates = [
    join(import.meta.dir, '../../improvement-rules.yml'),
    join(process.cwd(), 'improvement-rules.yml'),
  ];

  for (const candidate of candidates) {
    try {
      const content = readFileSync(candidate, 'utf-8');
      return parseYaml(content);
    } catch {
      // Try next candidate
    }
  }
  return null;
}

/**
 * Minimal YAML parser for the improvement-rules.yml format.
 * Handles the specific structure used in improvement-rules.yml without
 * requiring an external YAML dependency.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: complexity 44 measured by biome 2.3.12; line-oriented YAML-subset parser, splitting it is a behaviour-bearing refactor outside this lint-wiring change
function parseYaml(content: string): ImprovementRulesFile {
  const rules: ImprovementRule[] = [];
  let currentRule: Partial<ImprovementRule> | null = null;
  let inActions = false;
  let currentAction: { type?: string; description?: string } | null = null;

  for (const rawLine of content.split('\n')) {
    const line = rawLine.trimEnd();
    const trimmed = line.trim();

    if (trimmed === '' || trimmed.startsWith('#')) continue;

    // Top-level "rules:" key
    if (trimmed === 'rules:') {
      inActions = false;
      continue;
    }

    // New rule entry (starts with "  - name:")
    const ruleNameMatch = line.match(/^ {2}- name:\s*(.+)$/);
    if (ruleNameMatch) {
      if (currentRule) {
        if (currentAction && currentRule.actions) {
          currentRule.actions.push(currentAction as { type: string; description: string });
        }
        rules.push(currentRule as ImprovementRule);
      }
      currentRule = { name: ruleNameMatch[1].trim(), actions: [] };
      inActions = false;
      currentAction = null;
      continue;
    }

    if (!currentRule) continue;

    // Rule-level fields
    const patternMatch = line.match(/^ {4}pattern:\s*"(.+)"$/);
    if (patternMatch) {
      currentRule.pattern = patternMatch[1];
      continue;
    }

    const minSessionsMatch = line.match(/^ {4}min_sessions:\s*(\d+)$/);
    if (minSessionsMatch) {
      currentRule.min_sessions = parseInt(minSessionsMatch[1], 10);
      continue;
    }

    const confidenceMatch = line.match(/^ {4}confidence:\s*(\w+)$/);
    if (confidenceMatch) {
      currentRule.confidence = confidenceMatch[1] as 'low' | 'medium' | 'high';
      continue;
    }

    // "actions:" section start
    if (trimmed === 'actions:') {
      inActions = true;
      continue;
    }

    if (inActions) {
      // New action entry
      const actionTypeMatch = line.match(/^ {6}- type:\s*(.+)$/);
      if (actionTypeMatch) {
        if (currentAction && currentRule.actions) {
          currentRule.actions.push(currentAction as { type: string; description: string });
        }
        currentAction = { type: actionTypeMatch[1].trim() };
        continue;
      }

      const actionDescMatch = line.match(/^ {8}description:\s*"(.+)"$/);
      if (actionDescMatch && currentAction) {
        currentAction.description = actionDescMatch[1];
      }
    }
  }

  // Flush last rule/action
  if (currentRule) {
    if (currentAction && currentRule.actions) {
      currentRule.actions.push(currentAction as { type: string; description: string });
    }
    rules.push(currentRule as ImprovementRule);
  }

  return { rules };
}

function countUserFeedbackSuggestions(suggestions: ImprovementSuggestion[]): number {
  return suggestions.filter((s) => s.evidence.metric === 'user_feedback').length;
}

function formatTable(
  suggestions: ImprovementSuggestion[],
  routingMiss: RoutingMissPattern,
  totalSessions: number
): string {
  const lines: string[] = [
    'Improvement Suggestions',
    '='.repeat(80),
    `Sessions recorded: ${totalSessions}`,
    '',
  ];
  const userFeedbackCount = countUserFeedbackSuggestions(suggestions);
  if (userFeedbackCount > 0) {
    lines.push(`User feedback issues included: ${userFeedbackCount}`, '');
  }

  if (suggestions.length === 0) {
    lines.push(
      'No improvement suggestions found (insufficient data or all metrics within thresholds).'
    );
  } else {
    for (let i = 0; i < suggestions.length; i++) {
      const s = suggestions[i];
      lines.push(
        `[${i + 1}] ${s.target} (${s.targetType}) — ${s.actionType.toUpperCase()}`,
        `    Confidence: ${s.confidence.toUpperCase()}`,
        `    ${s.description}`,
        `    Evidence: ${s.evidence.metric}=${(s.evidence.value * 100).toFixed(1)}% (threshold: ${(s.evidence.threshold * 100).toFixed(0)}%, n=${s.evidence.sessionCount})`,
        ''
      );
    }
    lines.push(`Total: ${suggestions.length} suggestion(s)`);
  }

  lines.push('', 'Routing Miss Analysis', '─'.repeat(40));
  lines.push(`Total invocations: ${routingMiss.totalInvocations}`);
  lines.push(`General-purpose fallbacks: ${routingMiss.generalPurposeCount}`);
  lines.push(`Explore fallbacks: ${routingMiss.exploreCount}`);
  lines.push(`Miss rate: ${(routingMiss.missRate * 100).toFixed(1)}%`);
  if (routingMiss.recentMisses.length > 0) {
    lines.push('Recent misses (latest 5):');
    for (const miss of routingMiss.recentMisses) {
      lines.push(`  [${miss.agentType}] ${miss.description || '(no description)'}`);
    }
  }

  return lines.join('\n');
}

function formatMarkdown(
  suggestions: ImprovementSuggestion[],
  routingMiss: RoutingMissPattern,
  totalSessions: number
): string {
  const userFeedbackCount = countUserFeedbackSuggestions(suggestions);
  const lines: string[] = [
    '# Improvement Suggestions',
    '',
    `Generated: ${new Date().toISOString()}`,
    `Sessions recorded: ${totalSessions}`,
    ...(userFeedbackCount > 0 ? [`User feedback issues included: ${userFeedbackCount}`, ''] : ['']),
  ];

  if (suggestions.length === 0) {
    lines.push('> No improvement suggestions found.', '');
  } else {
    lines.push(
      '| # | Target | Type | Action | Confidence | Evidence |',
      '|---|--------|------|--------|------------|---------|'
    );

    for (let i = 0; i < suggestions.length; i++) {
      const s = suggestions[i];
      const evidenceStr = `${s.evidence.metric}=${(s.evidence.value * 100).toFixed(1)}% (n=${s.evidence.sessionCount})`;
      lines.push(
        `| ${i + 1} | \`${s.target}\` | ${s.targetType} | ${s.actionType} | **${s.confidence}** | ${evidenceStr} |`
      );
    }

    lines.push('', '## Details', '');
    for (let i = 0; i < suggestions.length; i++) {
      const s = suggestions[i];
      lines.push(
        `### ${i + 1}. ${s.target}`,
        '',
        `**Action**: ${s.actionType}  `,
        `**Confidence**: ${s.confidence}  `,
        '',
        s.description,
        ''
      );
    }
  }

  lines.push('## Routing Miss Analysis', '');
  lines.push('| Metric | Value |');
  lines.push('|--------|-------|');
  lines.push(`| Total invocations | ${routingMiss.totalInvocations} |`);
  lines.push(`| General-purpose fallbacks | ${routingMiss.generalPurposeCount} |`);
  lines.push(`| Explore fallbacks | ${routingMiss.exploreCount} |`);
  lines.push(`| Miss rate | ${(routingMiss.missRate * 100).toFixed(1)}% |`);

  if (routingMiss.recentMisses.length > 0) {
    lines.push('', '### Recent Misses', '');
    lines.push('| Agent Type | Description |');
    lines.push('|------------|-------------|');
    for (const miss of routingMiss.recentMisses) {
      lines.push(`| \`${miss.agentType}\` | ${miss.description || '(no description)'} |`);
    }
  }

  return lines.join('\n');
}

/** Only --save may write: it creates and migrates the database. Without it, analyze is a report. */
function openForSaving(dbPath: string): EvalDb {
  runMigrations(dbPath);
  return createDb(dbPath);
}

export const analyzeCommand = new Command('analyze')
  .description('Analyze session feedback and generate improvement suggestions')
  .option('--since <date>', 'Analyze data since this date (ISO 8601)', isoDate)
  .option(
    '--min-sessions <n>',
    'Minimum sessions required to generate suggestions',
    positiveInteger,
    DEFAULT_MIN_SESSIONS
  )
  .addOption(formatOption('table', 'json', 'markdown'))
  .option('--db-path <path>', 'Database file path')
  .option('--save', 'Save suggestions to improvement_actions table')
  .action(async (options: AnalyzeCliOptions) => {
    const config = getDefaultConfig();
    const dbPath = options.dbPath ?? config.sqlitePath;
    const { format, minSessions } = options;

    const db = options.save ? openForSaving(dbPath) : openReadOnlyDb(dbPath);
    const totalSessions = countSessions(db);

    // Load and display rules if available
    const rulesFile = loadImprovementRules();
    if (rulesFile && format !== 'json') {
      console.log(
        `Loaded ${rulesFile.rules.length} improvement rule(s) from improvement-rules.yml`
      );
    }

    const [suggestions, routingMiss] = await Promise.all([
      getImprovementSuggestions(db, { since: options.since, minSessions }),
      getRoutingMissPatterns(db, { since: options.since }),
    ]);

    if (format === 'json') {
      const userFeedbackCount = countUserFeedbackSuggestions(suggestions);
      console.log(
        JSON.stringify(
          {
            suggestions: suggestions.map((s) => ({ key: suggestionKey(s), ...s })),
            routingMiss,
            rules: rulesFile?.rules ?? [],
            userFeedbackCount,
            totalSessions,
          },
          null,
          2
        )
      );
    } else if (format === 'markdown') {
      console.log(formatMarkdown(suggestions, routingMiss, totalSessions));
    } else {
      console.log(formatTable(suggestions, routingMiss, totalSessions));
    }

    if (options.save && suggestions.length > 0) {
      await saveImprovementActions(db, suggestions);
      // stderr: with --format json, stdout must hold the JSON document and nothing else.
      console.error(`Saved ${suggestions.length} suggestion(s) to improvement_actions table.`);
    }
  });
