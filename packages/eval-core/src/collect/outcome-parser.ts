import type { RawOutcomeRecord } from '../types/session.js';
import { readOwnedStateTail, type StateDirDeps, taskOutcomesPath } from './state-file.js';

/** `stateDirDeps` is the test-only StateDirDeps seam of resolveStateDir(); production callers omit it. */
export function parseOutcomeFile(
  ppid: string,
  stateDirDeps?: StateDirDeps
): { records: RawOutcomeRecord[]; partial: boolean } {
  // OMCUSTOM_TASK_OUTCOMES_FILE, else <state dir>/.claude-task-outcomes-<ppid>, where the state dir
  // is OMCUSTOM_STATE_DIR (verbatim) or the per-user omcustom-state-<uid> directory (#2048). No safe
  // default dir, or a planted FIFO, symlink, hard link or foreign-owned file, reads as missing (#2021).
  const path = taskOutcomesPath(ppid, stateDirDeps);
  const tail = path === null ? null : readOwnedStateTail(path);
  const records: RawOutcomeRecord[] = [];
  if (!tail) return { records, partial: false };
  for (const line of tail.text.trim().split('\n')) {
    if (!line) continue;
    try {
      records.push(JSON.parse(line) as RawOutcomeRecord);
    } catch {
      // skip malformed lines
    }
  }
  return { records, partial: tail.partial };
}
