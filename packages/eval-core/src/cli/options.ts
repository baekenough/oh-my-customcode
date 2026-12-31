import { InvalidArgumentError, Option } from 'commander';
import { timeOf } from '../collect/ledger-record.js';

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
  if (timeOf(value) === null) {
    throw new InvalidArgumentError(
      'It must be an ISO 8601 date or time, for example 2026-12-31 or 2026-12-31T09:00:00+09:00.'
    );
  }
  return value;
}

/** `--format` with a closed list. The first format is the default. */
export function formatOption(...formats: string[]): Option {
  return new Option('--format <format>', 'Output format').choices(formats).default(formats[0]);
}
