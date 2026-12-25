/**
 * The only place that parses YAML, see `parse.ts`. A file of its own, because it needs a package.
 */

import { type Document, parseDocument, type YAMLError } from 'yaml';
import { IT, ParseError } from './parse.js';

/** The kind of a YAML error and its place. The codes of the library hold nothing of the text. */
function yamlDetail({ code, linePos }: YAMLError): string {
  const kind = code.toLowerCase().replaceAll('_', ' ');
  const place = linePos?.[0];
  return place === undefined ? kind : `${kind} at line ${place.line}, column ${place.col}`;
}

/** A YAML document; throws a {@link ParseError} for the first error in it. */
export function parseYamlDocument(text: string, file: string = IT): Document.Parsed {
  // The library prints its warnings itself, and they quote the text as well
  const doc = parseDocument(text, { logLevel: 'error' });
  const [error] = doc.errors;
  if (error !== undefined) throw new ParseError(file, 'YAML', yamlDetail(error));
  return doc;
}

/** The value of a YAML text, with a {@link ParseError}. */
export function parseYaml(text: string, file: string = IT): unknown {
  const doc = parseYamlDocument(text, file);
  try {
    return doc.toJS();
  } catch {
    throw new ParseError(file, 'YAML', 'an alias that cannot be resolved');
  }
}
