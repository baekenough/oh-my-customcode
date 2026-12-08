import type { RawOutcomeRecord } from '../types/session.js';
import { readOwnedStateFile, taskOutcomesPath } from './state-file.js';

export function parseOutcomeFile(ppid: string): RawOutcomeRecord[] {
  // OMCUSTOM_TASK_OUTCOMES_FILE, else ${OMCUSTOM_STATE_DIR:-/tmp}/.claude-task-outcomes-<ppid>
  // (the same expression as the hooks that write it). A planted FIFO, symlink, hard link or
  // foreign-owned file reads as missing (#2021).
  const content = readOwnedStateFile(taskOutcomesPath(ppid))?.trim();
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
