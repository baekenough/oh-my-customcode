/**
 * An error about a JSON or YAML text never quotes the text: it can hold secrets. The parsers do
 * quote it, so one file for each format calls them, and a new call anywhere else fails here.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ParseError, parseJson } from '../../../src/utils/parse.js';
import { parseYaml, parseYamlDocument } from '../../../src/utils/parse-yaml.js';
import { filesBelow } from '../../helpers/loss-lab.js';

/** The message of the error, or null when the text is valid. */
function messageOf(parse: (text: string, file?: string) => unknown, text: string): string | null {
  try {
    parse(text);
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(ParseError);
    // Printed whole, for example by a debugger or an unhandled rejection
    expect((err as Error).cause).toBeUndefined();
    return (err as Error).message;
  }
}

describe('what an error of a text says', () => {
  it.each([
    ['', 'it is empty'],
    [' \n', 'it is empty'],
    ['{', 'it ends too early'],
    ['{"a": [1, {"b": 2}]', 'it ends too early'],
    ['{"a": 1,}', 'unexpected text at line 1, column 9'],
    ['{\n  "TOKEN": FAKE_SECRET\n}', 'unexpected text at line 2, column 12'],
    ['{"a": 1} FAKE_SECRET', 'unexpected text at line 1, column 10'],
    ['{"a" "FAKE_SECRET"}', 'unexpected text at line 1, column 6'],
    ['{"a": "FAKE_SECRET', 'unexpected text at line 1, column 7'],
    ['FAKE_SECRET', 'unexpected text at line 1, column 1'],
    ['[1 2]', 'unexpected text at line 1, column 4'],
    ['01', 'unexpected text at line 1, column 2'],
    ['"FAKE\u0001SECRET"', 'unexpected text at line 1, column 1'],
    ['{"k": "FAKE_SECRET\u0000"}', 'unexpected text at line 1, column 7'],
    ['["\u007f\u0085", FAKE_SECRET]', 'unexpected text at line 1, column 8'],
  ])('JSON %j: %s', (text, detail) => {
    expect(messageOf(parseJson, text)).toBe(`it is not valid JSON (${detail})`);
  });

  it.each([
    ['a: [FAKE_SECRET', /^it is not valid YAML \(bad indent at line 1, column \d+\)$/],
    ['a: 1\na: FAKE_SECRET', /^it is not valid YAML \(duplicate key at line 2, column 1\)$/],
    ['a: "FAKE_SECRET', /^it is not valid YAML \(missing char at line 1, column \d+\)$/],
    ['a: *FAKE_SECRET', /^it is not valid YAML \(an alias that cannot be resolved\)$/],
  ])('YAML %j', (text, message) => {
    expect(messageOf(parseYaml, text)).toMatch(message);
  });

  it('names the file when it is given', () => {
    expect(() => parseJson('{', 'package.json')).toThrow(
      'package.json is not valid JSON (it ends too early)'
    );
    expect(() => parseYamlDocument('a: [', 'index.yaml')).toThrow('index.yaml is not valid YAML');
  });

  it('valid texts give the same value as the parsers', () => {
    const text = '{"a": [1, -2.5e3, true, null, "\\u00e9\\n"], "b": {}}';
    expect(parseJson(text)).toEqual(JSON.parse(text));
    expect(parseYaml('a: &x [1]\nb: *x')).toEqual({ a: [1], b: [1] });
  });

  it('a warning of the YAML library, which quotes the text, is not printed', () => {
    const emitted = spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    const warned = spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      parseYaml('a: !FAKE_SECRET x\n? {FAKE_SECRET: 1}\n: 2');
      expect(emitted.mock.calls).toEqual([]);
      expect(warned.mock.calls).toEqual([]);
    } finally {
      emitted.mockRestore();
      warned.mockRestore();
    }
  });

  it('damaged at any place: an error without a word of the text, with its place', () => {
    const text = JSON.stringify({ TOKEN: 'FAKE_SECRET', list: [1, { FAKE_KEY: true }], n: -1.5 });
    let failed = 0;
    for (let at = 0; at < text.length; at++) {
      for (const damaged of [
        text.slice(0, at),
        text.slice(0, at) + text.slice(at + 1),
        `${text.slice(0, at)}FAKE_SECRET${text.slice(at)}`,
        `${text.slice(0, at)}}${text.slice(at)}`,
        `${text.slice(0, at)}"${text.slice(at)}`,
      ]) {
        const message = messageOf(parseJson, damaged);
        if (message === null) continue;
        failed++;
        expect(message).toMatch(
          /^it is not valid JSON \((it is empty|it ends too early|unexpected text at line 1, column \d+)\)$/
        );
      }
    }
    expect(failed).toBeGreaterThan(text.length * 3);
  });
});

describe('the parsers are called in one place each', () => {
  /** A call of a parser whose errors quote the text, by file. A new one uses these files. */
  const DIRECT: Record<string, Record<string, number>> = {
    'utils/parse.ts': { 'JSON.parse': 1 },
    'utils/parse-yaml.ts': { parseDocument: 1 },
    // Copied into packages/serve, so it imports nothing of src; it never shows an error of the parser
    'core/project-lock.ts': { 'JSON.parse': 1 },
  };
  const PARSERS =
    /\b(JSON\.parse|(?:parse|parseDocument|parseAllDocuments|Composer|Parser|Lexer)(?=\())\b|\.(json)\(\)/g;

  const directCalls = (source: string): Record<string, number> => {
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    const usesYaml = /from 'yaml'/.test(code);
    const calls: Record<string, number> = {};
    for (const [, name, method] of code.matchAll(PARSERS)) {
      const call = name ?? method ?? '';
      // `parse` is a common name; it is a parser where the library is imported
      if (call !== 'JSON.parse' && call !== 'json' && !usesYaml) continue;
      calls[call] = (calls[call] ?? 0) + 1;
    }
    return calls;
  };

  it('finds the calls it is about', () => {
    expect(
      directCalls('const a = JSON.parse(text);\n// JSON.parse(x)\n/* JSON.parse(y) */')
    ).toEqual({
      'JSON.parse': 1,
    });
    expect(directCalls("import { parse } from 'yaml';\nparse(text);")).toEqual({ parse: 1 });
    expect(directCalls('const data = await response.json();')).toEqual({ json: 1 });
    expect(directCalls('const place = parse(path).root;')).toEqual({});
  });

  it('names every one of them', async () => {
    const root = join(import.meta.dir, '../../../src');
    const found: Record<string, Record<string, number>> = {};
    const renamed: string[] = [];
    for (const path of await filesBelow(root)) {
      if (!path.endsWith('.ts')) continue;
      const source = await readFile(join(root, path), 'utf-8');
      const calls = directCalls(source);
      if (Object.keys(calls).length > 0) found[path] = calls;
      // Under another name the search above would not see it
      if (/import (\* as|\{[^}]*\bparse\w* as\b)[^;]*from 'yaml'/.test(source)) renamed.push(path);
      if (/\bJSON\b(?!\.(parse|stringify)\()[^\n]*\bparse\b\s*[;,}]/.test(source))
        renamed.push(path);
    }
    expect(found).toEqual(DIRECT);
    expect(renamed).toEqual([]);
  });
});
