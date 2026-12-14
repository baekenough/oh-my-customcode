/**
 * One line of the hook outcome ledger written by task-outcome-recorder.sh.
 * `session_id` and `cwd` come from the SubagentStop payload and are appended at the end of each
 * record; they are absent in older records and may be empty strings.
 */
export interface RawOutcomeRecord {
  timestamp: string;
  agent_type: string;
  model: string;
  outcome: 'success' | 'failure';
  pattern_used?: string;
  skill?: string;
  description?: string;
  error_summary?: string;
  duration_seconds?: number;
  session_id?: string;
  cwd?: string;
}
