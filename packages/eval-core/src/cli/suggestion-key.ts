import { createHash } from 'node:crypto';
import type { improvementActions } from '../db/schema.js';
import type { ImprovementSuggestion } from '../query/feedback.js';

/**
 * Names a suggestion in a later analysis. The measured values are not part of it: they change with
 * every recorded session. The description of a user feedback is, because it names the issue.
 */
export function suggestionKey(s: ImprovementSuggestion): string {
  return key([s.targetType, s.target, s.actionType], s.evidence.metric, s.description);
}

/** The key of the suggestion that a saved action came from. */
export function actionKey(a: typeof improvementActions.$inferSelect): string {
  return key([a.targetType, a.targetName, a.actionType], metricOf(a.evidence), a.description);
}

function key(identity: string[], metric: string, description: string): string {
  const source = metric === 'user_feedback' ? [metric, description] : [metric];
  return createHash('sha256')
    .update(JSON.stringify([...identity, ...source]))
    .digest('hex')
    .slice(0, 12);
}

function metricOf(evidence: string | null): string {
  try {
    return String(JSON.parse(evidence ?? '{}').metric ?? '');
  } catch {
    return '';
  }
}
