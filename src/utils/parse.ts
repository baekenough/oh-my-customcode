/**
 * The only place that parses JSON; `parse-yaml.ts` is the one for YAML. The errors of the parsers
 * quote the text around the problem, and a settings file can hold secrets, so nobody may print them.
 * The errors from here say which file, what kind of problem and where it is, and never a word of the
 * text.
 *
 * No import: the lockfile check of the pre-commit hook runs without any installed package.
 */

/** `file` in a message whose text around it names the file already. */
export const IT = 'it';

/** A text that is not valid JSON or YAML; the message is safe to print. */
export class ParseError extends SyntaxError {
  constructor(file: string, format: 'JSON' | 'YAML', detail: string) {
    super(`${file} is not valid ${format} (${detail})`);
    this.name = 'ParseError';
  }
}

const JSON_SPACE = /[ \t\r\n]*/y;

/** One token of JSON: punctuation, a string, or another value. */
const JSON_TOKEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: JSON allows none of them in a string
  /([{}[\]:,])|("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*")|(?:-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/y;

/** What may follow, by the state: `s` is a string, `v` another value. */
const VALUE: Record<string, string> = {
  '{': 'firstKey',
  '[': 'firstValue',
  s: 'after',
  v: 'after',
};
const NEXT: Record<string, Record<string, string>> = {
  value: VALUE,
  firstValue: { ...VALUE, ']': 'after' },
  firstKey: { s: 'colon', '}': 'after' },
  key: { s: 'colon' },
  colon: { ':': 'value' },
  'after{': { ',': 'key', '}': 'after' },
  'after[': { ',': 'value', ']': 'after' },
};

interface JsonToken {
  start: number;
  /** The character, `s` for a string, `v` for another value, or null for none of them */
  symbol: string | null;
}

function* jsonTokens(text: string): Generator<JsonToken> {
  let end = 0;
  let symbol: string | null = '';
  while (symbol !== null) {
    JSON_SPACE.lastIndex = end;
    const start = end + (JSON_SPACE.exec(text)?.[0].length ?? 0);
    JSON_TOKEN.lastIndex = start;
    const found = JSON_TOKEN.exec(text);
    symbol = found && (found[1] ?? (found[2] === undefined ? 'v' : 's'));
    end = start + (found?.[0].length ?? 0);
    yield { start, symbol };
  }
}

/** Where the first token is that JSON does not allow there, or null when none is found. */
function jsonProblemAt(text: string): number | null {
  const open: string[] = [];
  let state = 'value';
  for (const { start, symbol } of jsonTokens(text)) {
    const isDone = state === 'after' && open.length === 0;
    if (isDone && start === text.length) return null;
    const next = NEXT[state === 'after' ? `after${open.at(-1)}` : state]?.[symbol ?? ''];
    if (next === undefined || symbol === null) return start;
    if ('{['.includes(symbol)) open.push(symbol);
    if ('}]'.includes(symbol)) open.pop();
    state = next;
  }
  return null;
}

function jsonDetail(text: string): string {
  if (text.trim() === '') return 'it is empty';
  let at: number | null;
  try {
    at = jsonProblemAt(text);
  } catch {
    // A text too large for the expression above
    at = null;
  }
  if (at === null) return 'the place is not known';
  if (text.slice(at).trim() === '') return 'it ends too early';
  const before = text.slice(0, at).split('\n');
  return `unexpected text at line ${before.length}, column ${(before.at(-1)?.length ?? 0) + 1}`;
}

/** `JSON.parse` with a {@link ParseError}. `file` is the name to show. */
export function parseJson(text: string, file: string = IT): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new ParseError(file, 'JSON', jsonDetail(text));
  }
}
