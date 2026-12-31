import { InvalidArgumentError, Option } from 'commander';

/** `actions approve` repeats the default analysis, so both commands need the same value. */
export const DEFAULT_MIN_SESSIONS = 5;

/** Parsers run before a command starts, so a wrong value never reaches the database. */
export function positiveInteger(value: string): number {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new InvalidArgumentError('It must be a whole number of at least 1.');
  }
  return Number(value);
}

export function isoDate(value: string): string {
  const day = value.slice(0, 10);
  // Date.parse moves 2026-02-31 to 3 March instead of refusing it, so the day must come back.
  if (
    !/^\d{4}-\d{2}-\d{2}(T.+)?$/.test(value) ||
    Number.isNaN(Date.parse(value)) ||
    new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day
  ) {
    throw new InvalidArgumentError('It must be an ISO 8601 date, for example 2026-12-31.');
  }
  return value;
}

/** `--format` with a closed list. The first format is the default. */
export function formatOption(...formats: string[]): Option {
  return new Option('--format <format>', 'Output format').choices(formats).default(formats[0]);
}
