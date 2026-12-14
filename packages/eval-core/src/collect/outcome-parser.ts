import type { RawOutcomeRecord } from '../types/session.js';
import { readOwnedStateFile, type StateDirDeps, taskOutcomesPath } from './state-file.js';

/** `stateDirDeps` is the test-only StateDirDeps seam of resolveStateDir(); production callers omit it. */
export function parseOutcomeFile(ppid: string, stateDirDeps?: StateDirDeps): RawOutcomeRecord[] {
  // OMCUSTOM_TASK_OUTCOMES_FILE, else <state dir>/.claude-task-outcomes-<ppid>, where the state dir
  // is OMCUSTOM_STATE_DIR (verbatim) or the per-user omcustom-state-<uid> directory (#2048). No safe
  // default dir, or a planted FIFO, symlink, hard link or foreign-owned file, reads as missing (#2021).
  const path = taskOutcomesPath(ppid, stateDirDeps);
  if (path === null) return [];
  const content = readOwnedStateFile(path)?.trim();
  if (!content) return [];
  const records: RawOutcomeRecord[] = [];
  for (const line of content.split('\n')) {
    try {
      records.push(JSON.parse(line) as RawOutcomeRecord);
    } catch {
      // skip malformed lines
    }
  }
  return records;
}
