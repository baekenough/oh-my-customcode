/**
 * Entry document merger - merges template and custom sections
 */

const MANAGED_START = '<!-- omcustom:start -->';
const MANAGED_END = '<!-- omcustom:end -->';

/**
 * What an entry document consists of, by its markers outside of code: one region from a start to an
 * end marker, no marker at all, or anything else, in which nobody can tell our text from the user's.
 */
export type EntryDoc =
  | { kind: 'unmarked' }
  | {
      kind: 'region';
      /** Everything up to the text of the region, with the line of the start marker */
      before: string;
      managed: string;
      /** The rest, from the line of the end marker on */
      after: string;
    }
  /** The lines of the markers, from 1 */
  | { kind: 'unclear'; lines: number[] };

/**
 * Result of merging entry documents
 */
export interface MergeResult {
  /** Merged content; the existing one when its markers are unclear */
  content: string;
  /** Warnings encountered during merge */
  warnings: string[];
  /** The lines of markers that are not one clear region: nothing was merged */
  unclearLines?: number[];
}

interface ScannedLine {
  /** With its line ending */
  raw: string;
  /** Without a leading BOM, up to 3 leading spaces and trailing white space */
  text: string;
  /** `fenced` is also said of the fences themselves; null for what is no code */
  code: 'indented' | 'fenced' | null;
}

interface Fence {
  char: string;
  length: number;
  /** The index of its line */
  line: number;
}

const FENCE = /^(`{3,}|~{3,})(.*)$/;

/** The fence that is open after a line; null when none is. */
function fenceAfter(open: Fence | null, text: string, line: number): Fence | null {
  const [, run = '', rest = ''] = FENCE.exec(text) ?? [];
  if (run === '') return open;
  if (open === null) return { char: run.charAt(0), length: run.length, line };
  // Only the same character, at least as often and with nothing behind it closes a block
  const isClosing = run.startsWith(open.char) && run.length >= open.length && rest === '';
  return isClosing ? null : open;
}

/** The lines of a Markdown text, and the index of the one that opens a block without an end. */
function scanLines(content: string): { lines: ScannedLine[]; openFence: number | null } {
  const lines: ScannedLine[] = [];
  let open: Fence | null = null;
  for (const [index, raw] of content.split(/(?<=\n)/).entries()) {
    const line = raw.replace(/^\uFEFF/, '');
    const text = line.replace(/^ {0,3}/, '').trimEnd();
    // Four spaces or a tab: code, in which a fence or a marker means nothing
    const isIndented = /^( {4}| {0,3}\t)/.test(line);
    const next: Fence | null = isIndented ? open : fenceAfter(open, text, index);
    const isFenced = open !== null || next !== null;
    lines.push({ raw, text, code: isIndented ? 'indented' : isFenced ? 'fenced' : null });
    open = next;
  }
  return { lines, openFence: open?.line ?? null };
}

/** Find the region of omcustom in an entry document. */
export function parseEntryDoc(content: string): EntryDoc {
  const { lines, openFence } = scanLines(content);
  const markers = lines.flatMap(({ text, code }, index) => {
    if (text !== MANAGED_START && text !== MANAGED_END) return [];
    // Behind a block that never ends, nobody can tell whether a marker is meant as one
    const isDoubtful = code === 'fenced' && openFence !== null && index > openFence;
    return code === null || isDoubtful ? [{ index, text, isDoubtful }] : [];
  });
  if (markers.length === 0) return { kind: 'unmarked' };
  const [start, end] = markers;
  const isClear =
    markers.length === 2 &&
    start?.text === MANAGED_START &&
    end?.text === MANAGED_END &&
    !markers.some(({ isDoubtful }) => isDoubtful);
  if (!isClear) return { kind: 'unclear', lines: markers.map(({ index }) => index + 1) };
  const textOf = (from: number, to?: number): string =>
    lines
      .slice(from, to)
      .map(({ raw }) => raw)
      .join('');
  return {
    kind: 'region',
    before: textOf(0, start.index + 1),
    managed: textOf(start.index + 1, end.index),
    after: textOf(end.index),
  };
}

/** The texts of the lines outside of code. */
const linesOutsideCodeBlocks = (content: string): string[] =>
  scanLines(content).lines.flatMap(({ text, code }) => (code === null ? [text] : []));

/** The first `# ` heading of the content outside fenced code blocks, or null */
function firstH1Line(content: string): string | null {
  return linesOutsideCodeBlocks(content).find((line) => /^# \S/.test(line)) ?? null;
}

/**
 * When preserved content contains the template's first H1 it most likely is a copy of an earlier
 * template (#1991). Nothing records whether it is unmodified (the lockfile does not cover the
 * entry doc), so it is never removed; this note says so and how to clean up. Null otherwise.
 */
function duplicationNote(preserved: string, templateContent: string): string | null {
  const h1 = firstH1Line(templateContent);
  if (h1 === null || !linesOutsideCodeBlocks(preserved).includes(h1)) return null;
  return `The preserved content contains the template heading "${h1}", so the template appears to be duplicated. To clean up, keep the ${MANAGED_START} ... ${MANAGED_END} block and keep only project-specific sections outside it.`;
}

/** Warning for a marker-less existing entry doc, which is kept whole below the new managed block */
function markerlessMergeWarning(existingContent: string, templateContent: string): string {
  const base =
    'No managed sections found in existing content. Template inserted as managed section, existing content preserved below.';
  const note = duplicationNote(existingContent, templateContent);
  return note === null ? base : `${base} ${note}`;
}

/**
 * Merge template content into existing entry doc
 * - Replace the text between the markers; everything else stays as it is
 * - Without markers, put the template on top and keep the existing text below, byte for byte: white
 *   space at its start can be what makes code of it
 * - With markers that are not one clear region, change nothing
 */
export function mergeEntryDoc(existingContent: string, templateContent: string): MergeResult {
  const doc = parseEntryDoc(existingContent);
  if (doc.kind === 'unclear') {
    return { content: existingContent, warnings: [], unclearLines: doc.lines };
  }
  if (doc.kind === 'region') {
    const { before, after } = doc;
    // A file duplicated by an earlier update keeps the old template copy outside the markers
    const note = [before, after]
      .map((text) => duplicationNote(text, templateContent))
      .find((found) => found !== null);
    return { content: `${before}${templateContent}\n${after}`, warnings: note ? [note] : [] };
  }
  const wrapped = wrapInManagedMarkers(templateContent);
  if (existingContent === '') {
    const warning = 'No managed sections found in existing content, wrapping template entirely';
    return { content: wrapped, warnings: [warning] };
  }
  return {
    content: `${wrapped}\n\n${existingContent}`,
    warnings: [markerlessMergeWarning(existingContent, templateContent)],
  };
}

/**
 * Wrap template content in section markers for first-time setup
 */
export function wrapInManagedMarkers(content: string): string {
  return `${MANAGED_START}\n${content}\n${MANAGED_END}`;
}
