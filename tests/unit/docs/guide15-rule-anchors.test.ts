import { describe, expect, it } from 'bun:test';
import { execFile } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const ROOT = join(import.meta.dir, '..', '..', '..');
const GUIDE_REL = join('guides', 'claude-code', '15-version-compatibility.md');
// OMCUSTOM_GUIDE15_PATH / OMCUSTOM_GUIDE15_RULES_DIR exist only for mutation proofs
// (point at scratch copies).
const GUIDE_PATH = process.env.OMCUSTOM_GUIDE15_PATH ?? join(ROOT, GUIDE_REL);
const RULES_DIR = process.env.OMCUSTOM_GUIDE15_RULES_DIR ?? join(ROOT, '.claude', 'rules');
// The mutation-proof child runs set this so they do not recurse.
const IS_NESTED_RUN = process.env.OMCUSTOM_GUIDE15_NESTED === '1';

const HISTORICAL_HEADING = '## 규칙 본문에서 이전한 버전 서사 (v2.0.26)';

const RULE_REF_RE = /\bR0\d\d\b|(?:MUST|SHOULD|MAY)-[\w-]+\.md/;
const RULE_FILE_RE = /(?:MUST|SHOULD|MAY)-[\w-]+\.md/;
const ANY_FILE_RE = /[\w./-]+\.(?:md|ts|sh|json|ya?ml|js|toml|txt)\b/g;
const QUALIFIED_ANCHOR_RE = /(?:MUST|SHOULD|MAY)-[\w-]+\.md:(\d+)/g;
// A bare `:N` that is not glued to a word, path or number (so `x.sh:230` and `12:30` are skipped).
const BARE_ANCHOR_RE = /(?<![\w./:-]):(\d+)(?!\d)/g;
const CITATION_RE = /「([^」]+)」/g;
const SHA_BASIS_RE = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b 기준/;
const SHA_BASIS_CHAIN_RE = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b 기준 (?::\d+[,\s]*)*$/;
const SHA_RE = /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

function readRuleFiles(dir: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const name of readdirSync(dir).sort()) {
    if (name.endsWith('.md')) files.set(name, readFileSync(join(dir, name), 'utf-8'));
  }
  return files;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** 0-based [start, end) line range of the historical section, or null when the heading is gone. */
export function historicalRange(lines: string[]): [number, number] | null {
  const start = lines.findIndex((l) => l.trimEnd() === HISTORICAL_HEADING);
  if (start === -1) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^## /.test(lines[i] ?? '')) {
      end = i;
      break;
    }
  }
  return [start, end];
}

export function inRange(index: number, range: [number, number] | null): boolean {
  return range !== null && index >= range[0] && index < range[1];
}

// ---------------------------------------------------------------------------
// Assertion A: 「X」 resolution
// ---------------------------------------------------------------------------

export interface RuleFileIndex {
  /** Visible heading texts (`#`…`######` outside `<!-- … -->`), `#`s stripped. */
  headings: string[];
  /** Headings that exist only inside HTML comments (archived copies), `#`s stripped. */
  archived: string[];
  /** `<!-- DETAIL: <label>` labels, `#`s stripped. */
  labels: string[];
  /** Normalized file text (bold markers removed). */
  text: string;
}

export interface TargetTable {
  files: Map<string, RuleFileIndex>;
  guideHeadings: string[];
  /** `R010` -> `MUST-orchestrator-coordination.md`, from each rule file's `**ID**:` line. */
  ruleIds: Map<string, string>;
}

function stripHashes(text: string): string {
  return text.replace(/^#+\s+/, '');
}

const HEADING_RE = /^#{1,6}\s+(.+?)\s*$/;
const DETAIL_LABEL_RE = /<!--\s*DETAIL:\s*(.+?)\s*(?:-->)?\s*$/;

export type LineKind = 'heading' | 'archived' | 'label';

export interface ClassifiedLine {
  line: string;
  kind: LineKind | null;
  /** Normalized heading/label text, `#`s stripped (empty when `kind` is null). */
  entry: string;
}

/** Classifies each rule-file line as a visible heading, an in-comment heading, or a DETAIL label. */
export function classifyRuleLines(text: string): ClassifiedLine[] {
  let inComment = false;
  return text.split('\n').map((line) => {
    const heading = HEADING_RE.exec(line)?.[1];
    const label = DETAIL_LABEL_RE.exec(line)?.[1];
    let kind: LineKind | null = null;
    let entry = '';
    if (label) {
      kind = 'label';
      entry = label;
    } else if (heading) {
      kind = inComment ? 'archived' : 'heading';
      entry = heading;
    }
    for (const marker of line.matchAll(/<!--|-->/g)) inComment = marker[0] === '<!--';
    return { line, kind, entry: kind ? stripHashes(normalize(entry)) : '' };
  });
}

function indexRuleFile(text: string): RuleFileIndex {
  const index: RuleFileIndex = {
    headings: [],
    archived: [],
    labels: [],
    text: normalize(text.replace(/\*/g, '')),
  };
  for (const { kind, entry } of classifyRuleLines(text)) {
    if (kind === 'heading') index.headings.push(entry);
    else if (kind === 'archived') index.archived.push(entry);
    else if (kind === 'label') index.labels.push(entry);
  }
  return index;
}

export function buildTargetTable(
  ruleFiles: Map<string, string>,
  guideLines: string[]
): TargetTable {
  const files = new Map<string, RuleFileIndex>();
  const ruleIds = new Map<string, string>();
  for (const [name, text] of ruleFiles) {
    files.set(name, indexRuleFile(text));
    const id = /\*\*ID\*\*:\s*(R\d{3})/.exec(text)?.[1];
    if (id) ruleIds.set(id, name);
  }
  const guideHeadings = guideLines.flatMap((line) => {
    const heading = HEADING_RE.exec(line)?.[1];
    return heading ? [stripHashes(normalize(heading))] : [];
  });
  return { files, guideHeadings, ruleIds };
}

/** `a…b` keeps `a` as a prefix and requires `b` later in the target (the guide elides the middle). */
function matchesElided(cited: string, target: string): boolean {
  if (!cited.includes('…')) return false;
  const pieces = cited
    .split('…')
    .map((p) => p.replace(/^[\s()]+|[\s()]+$/g, ''))
    .filter((p) => p !== '');
  let from = 0;
  for (const [i, piece] of pieces.entries()) {
    const at = target.indexOf(piece, from);
    if (at === -1 || (i === 0 && at !== 0)) return false;
    from = at + piece.length;
  }
  return pieces.length > 0;
}

export type Route =
  | 'heading'
  | 'heading-prefix'
  | 'heading-qualified'
  | 'label'
  | 'label-prefix'
  | 'elided'
  | 'detail-pair'
  | 'guide-heading'
  | 'archived-heading'
  | 'body-quote';

/** A cited short form of a heading: `X — …`, `X → …`, `X (…)`, `X: …`. */
const HEADING_SEPARATORS = [' — ', ' → ', ' (', ': '];

/**
 * How `cited` matches one heading or label entry. Labels match only citations written as a DETAIL
 * label reference (`asLabel`), so a label can never stand in for a renamed visible heading.
 */
function entryRoute(
  x: string,
  entry: string,
  kind: 'heading' | 'label',
  asLabel: boolean
): Route | null {
  if (kind === 'label') {
    if (!asLabel) return null;
    if (entry === x) return 'label';
    return matchesElided(x, entry) ? 'elided' : entry.startsWith(`${x} (`) ? 'label-prefix' : null;
  }
  if (entry === x) return 'heading';
  if (matchesElided(x, entry)) return 'elided';
  if (HEADING_SEPARATORS.some((sep) => entry.startsWith(`${x}${sep}`))) return 'heading-prefix';
  return x.startsWith(`${entry} (`) ? 'heading-qualified' : null;
}

/**
 * Quoted body phrases that legitimately are not headings or labels, each pinned to its rule file.
 * `context` (optional) is a longer verbatim stretch that must also occur, for short quotes.
 */
export const BODY_QUOTES: { cited: string; file: string; context?: string }[] = [
  { cited: '도구 이름 ≠ 그 프로그램', file: 'MAY-optimization.md' },
  { cited: '도구 이름 ≠ 그 프로그램(#1590)', file: 'MAY-optimization.md' },
  { cited: '파이프 뒤 `$?`', file: 'MAY-optimization.md' },
  { cited: '사전 실측 리터럴', file: 'MUST-orchestrator-coordination.md' },
  { cited: 'actual outcome ≠ attempt', file: 'MUST-completion-verification.md' },
  { cited: '‡ 네이티브 빌드', file: 'MUST-permissions.md' },
  {
    cited: '미등록',
    file: 'MUST-permissions.md',
    context: '| 미등록 | `TodoWrite`, `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate`',
  },
  { cited: '스킬 추가·수정 후 `claude plugin validate`를', file: 'MUST-sync-verification.md' },
  { cited: 'Advisory 한계', file: 'MUST-intent-transparency.md' },
  { cited: '문서 시차 노트', file: 'MUST-agent-design.md' },
];

/**
 * Citations that deliberately name a heading which exists only inside an HTML comment (an
 * archived copy). Each must still occur ONLY inside a comment in its rule file.
 */
export const ARCHIVED_HEADINGS: { cited: string; file: string }[] = [
  { cited: 'Agent Tool Format', file: 'MUST-tool-identification.md' },
  { cited: 'Cost Awareness', file: 'MUST-agent-teams.md' },
  { cited: 'Failure Handling', file: 'SHOULD-ontology-rag-routing.md' },
  { cited: 'Isolation Modes', file: 'MUST-agent-design.md' },
  { cited: 'Override', file: 'MUST-intent-transparency.md' },
];

export interface Citation {
  /** 1-based guide line number. */
  line: number;
  cited: string;
  /** Rule references (`R010` or rule file names) earlier in the same sentence. */
  refs: string[];
  /** The 「heading」 directly before a `DETAIL 「…」` tail, if any. */
  detailOf?: string;
  /** The citation is written as a DETAIL label (`DETAIL 주석 「X」`, `「X」 DETAIL 주석`, "original wording"). */
  asLabel?: boolean;
}

/** Rule files named by the citation's sentence (R-numbers mapped through each file's `**ID**:`). */
export function ruleFilesOf(c: Citation, table: TargetTable): string[] {
  const files = c.refs.flatMap((r) => (r.startsWith('R') ? [table.ruleIds.get(r)] : [r]));
  return [...new Set(files.filter((f): f is string => f !== undefined))];
}

export interface Match {
  route: Route;
  /** The rule file that matched (absent for guide headings). */
  file?: string;
  /** What kind of entry matched; absent for body quotes. */
  kind?: LineKind | 'guide';
  /** The heading/label entry that matched (absent for body quotes). */
  entry?: string;
}

function matchesInFile(c: Citation, x: string, file: string, idx: RuleFileIndex): Match[] {
  const asLabel = c.asLabel === true;
  const out: Match[] = [];
  for (const h of idx.headings) {
    const route = entryRoute(x, h, 'heading', asLabel);
    if (route) out.push({ route, file, kind: 'heading', entry: h });
  }
  for (const l of idx.labels) {
    const route = entryRoute(x, l, 'label', asLabel);
    if (route) out.push({ route, file, kind: 'label', entry: l });
  }
  out.push(...detailPairMatches(c, file, idx));
  if (ARCHIVED_HEADINGS.some((a) => a.file === file && a.cited === c.cited)) {
    for (const entry of idx.archived) {
      if (entryRoute(x, entry, 'heading', false)) {
        out.push({ route: 'archived-heading', file, kind: 'archived', entry });
      }
    }
  }
  const quote = BODY_QUOTES.find((q) => q.file === file && q.cited === c.cited);
  const present = quote && idx.text.includes(normalize(quote.context ?? quote.cited));
  if (present) out.push({ route: 'body-quote', file });
  return out;
}

/** Every route by which `c` resolves, searched only in the rule files its sentence names and in the guide's headings. */
export function matches(c: Citation, table: TargetTable): Match[] {
  const x = stripHashes(normalize(c.cited));
  const out: Match[] = [];
  for (const file of ruleFilesOf(c, table)) {
    const idx = table.files.get(file);
    if (idx) out.push(...matchesInFile(c, x, file, idx));
  }
  for (const g of table.guideHeadings) {
    if (g === x || g.startsWith(`${x} (`)) {
      out.push({ route: 'guide-heading', kind: 'guide', entry: g });
    }
  }
  return out;
}

/** 「Heading」 DETAIL 「tail」: 「Heading」 is a real heading and some label starts with it and ends with the tail. */
function detailPairMatches(c: Citation, file: string, idx: RuleFileIndex): Match[] {
  if (!c.detailOf) return [];
  const h = stripHashes(normalize(c.detailOf));
  const tail = normalize(c.cited);
  if (!idx.headings.some((e) => entryRoute(h, e, 'heading', false) !== null)) return [];
  return idx.labels
    .filter((l) => l.startsWith(h) && l.endsWith(tail))
    .map((entry) => ({ route: 'detail-pair' as const, file, kind: 'label' as const, entry }));
}

/** First (strongest) route, or null when unresolved. */
export function resolve(c: Citation, table: TargetTable): Route | null {
  return matches(c, table)[0]?.route ?? null;
}

/** Citations on one guide line that follow a rule reference in the same sentence. */
function citationsOnLine(text: string, line: number): Citation[] {
  const out: Citation[] = [];
  for (const m of text.matchAll(CITATION_RE)) {
    const before = text.slice(0, m.index);
    // Sentence boundary: a period followed by whitespace.
    const lastBoundary = [...before.matchAll(/\.(?:\s|$)/g)].pop();
    const window = lastBoundary ? before.slice((lastBoundary.index ?? 0) + 1) : before;
    const refs = [...window.matchAll(new RegExp(RULE_REF_RE.source, 'g'))].map((r) => r[0]);
    if (refs.length === 0) continue;
    const after = text.slice((m.index ?? 0) + m[0].length);
    const pair = /「([^」]+)」\s*DETAIL(?: 주석)?\s*$/.exec(before);
    const asLabel =
      /DETAIL(?: 주석)?\s*\(?\s*$/.test(before) ||
      /^\s*(?:의\s*)?DETAIL(?: 주석)?(?!\s*「)/.test(after) ||
      /original wording/.test(m[1] ?? '');
    out.push({
      line,
      cited: m[1] ?? '',
      refs,
      ...(pair ? { detailOf: pair[1] } : {}),
      ...(asLabel ? { asLabel } : {}),
    });
  }
  return out;
}

/** Every 「X」 that follows a rule reference (R0NN or a rule file name) in the same sentence. */
export function collectCitations(guideLines: string[], skip: [number, number] | null): Citation[] {
  return guideLines.flatMap((text, i) =>
    inRange(i, skip) || !text.includes('「') ? [] : citationsOnLine(text, i + 1)
  );
}

export function findUnresolved(
  guideText: string,
  ruleFiles: Map<string, string>
): {
  citations: Citation[];
  unresolved: Citation[];
  table: TargetTable;
  counts: Record<string, number>;
} {
  const lines = guideText.split('\n');
  const table = buildTargetTable(ruleFiles, lines);
  const citations = collectCitations(lines, historicalRange(lines));
  const counts: Record<string, number> = {};
  const unresolved: Citation[] = [];
  for (const c of citations) {
    const how = resolve(c, table);
    counts[how ?? 'unresolved'] = (counts[how ?? 'unresolved'] ?? 0) + 1;
    if (how === null) unresolved.push(c);
  }
  return { citations, unresolved, table, counts };
}

// ---------------------------------------------------------------------------
// Assertion B: no unqualified rule line anchors
// ---------------------------------------------------------------------------

export type Carve = 'sha-clause' | 'sha-span' | 'sha-output' | 'git-grep-count' | 'head-ref';

export interface AnchorHit {
  /** 1-based guide line number. */
  line: number;
  token: string;
  carve: Carve | null;
}

export interface Span {
  start: number;
  end: number;
  text: string;
}

function backtickSpans(line: string): Span[] {
  return [...line.matchAll(/`[^`\n]*`/g)].map((m) => ({
    start: m.index ?? 0,
    end: (m.index ?? 0) + m[0].length,
    text: m[0].slice(1, -1),
  }));
}

/** Open-paren index of the innermost parenthesis around each position (-1 when none); code spans are masked. */
function innermostParens(line: string, spans: Span[]): number[] {
  const masked = line.split('');
  for (const s of spans) {
    for (let i = s.start; i < s.end; i++) masked[i] = ' ';
  }
  const result: number[] = new Array(line.length).fill(-1);
  const stack: number[] = [];
  for (let i = 0; i < masked.length; i++) {
    const ch = masked[i];
    if (ch === '(') stack.push(i);
    result[i] = stack.length > 0 ? (stack[stack.length - 1] ?? -1) : -1;
    if (ch === ')') stack.pop();
  }
  return result;
}

/** Start/end of the period-delimited sentence around `index`. */
function sentenceBounds(line: string, index: number): [number, number] {
  const before = [...line.slice(0, index).matchAll(/\.\s/g)].pop();
  const after = /\.\s/.exec(line.slice(index));
  return [before ? (before.index ?? 0) + 1 : 0, after ? index + (after.index ?? 0) : line.length];
}

/** (b2) a `:N`-list span (quoted output of a measurement command) in a sentence with a SHA-pinned span. */
function isPinnedOutput(
  line: string,
  index: number,
  span: Span | undefined,
  spans: Span[]
): boolean {
  if (!span || !/^(?::\d+\s*)+$/.test(span.text)) return false;
  const [start, end] = sentenceBounds(line, index);
  return spans.some((s) => s.start >= start && s.end <= end && SHA_RE.test(s.text));
}

function classify(line: string, index: number, spans: Span[], parens: number[]): Carve | null {
  const open = parens[index] ?? -1;
  const scope = line.slice(open === -1 ? 0 : open, index);
  const span = spans.find((s) => index >= s.start && index < s.end);
  // (a) `<sha> 기준 :N` — directly, or chained inside the same parenthesis.
  if (SHA_BASIS_CHAIN_RE.test(line.slice(0, index))) return 'sha-clause';
  if (open !== -1 && SHA_BASIS_RE.test(scope)) return 'sha-clause';
  // (b) a backtick span that pins a SHA (`git grep … <sha> --`, `git show <sha>:path`, loops).
  if (span && SHA_RE.test(span.text)) return 'sha-span';
  if (isPinnedOutput(line, index, span, spans)) return 'sha-output';
  // (c) `git grep -c` count output: the span is just `<file>.md:<count>`.
  if (span && /^\S+\.md:\d+$/.test(span.text) && /`git grep -c\b/.test(scope)) {
    return 'git-grep-count';
  }
  // (e) `HEAD L…` references.
  if (/HEAD L\d+[^)]*$/.test(scope) || /HEAD L\d+\S*\s*$/.test(line.slice(0, index))) {
    return 'head-ref';
  }
  return null;
}

interface AnchorToken {
  index: number;
  token: string;
}

/** Qualified `<rule>.md:N` and bare `:N` tokens attributed to the nearest preceding rule file. */
function anchorTokens(line: string): AnchorToken[] {
  const tokens: AnchorToken[] = [];
  for (const m of line.matchAll(QUALIFIED_ANCHOR_RE)) {
    tokens.push({ index: (m.index ?? 0) + m[0].lastIndexOf(':'), token: m[0] });
  }
  for (const m of line.matchAll(BARE_ANCHOR_RE)) {
    const index = m.index ?? 0;
    // Attributed to the nearest preceding file name, and only when that is a rule file.
    const nearest = [...line.slice(0, index).matchAll(ANY_FILE_RE)].pop();
    const base = nearest ? (nearest[0].split('/').pop() ?? '') : '';
    const rule = new RegExp(`^${RULE_FILE_RE.source}$`).exec(base);
    if (rule) tokens.push({ index, token: `${rule[0]} ${m[0]}` });
  }
  return tokens;
}

/** Every rule line anchor in the guide (outside the historical section), with its carve-out. */
export function scanAnchors(guideText: string): { hits: AnchorHit[]; skipped: number } {
  const lines = guideText.split('\n');
  const skip = historicalRange(lines);
  const hits: AnchorHit[] = [];
  let skipped = 0;
  for (const [i, line] of lines.entries()) {
    const tokens = anchorTokens(line);
    if (inRange(i, skip)) {
      skipped += tokens.length;
      continue;
    }
    const spans = backtickSpans(line);
    const parens = innermostParens(line, spans);
    for (const t of tokens) {
      hits.push({ line: i + 1, token: t.token, carve: classify(line, t.index, spans, parens) });
    }
  }
  return { hits, skipped };
}

export function findUnqualified(guideText: string): AnchorHit[] {
  return scanAnchors(guideText).hits.filter((h) => h.carve === null);
}

function format(
  items: { line: number; cited?: string; refs?: string[]; token?: string; span?: string }[]
): string[] {
  return items.map(
    (c) => `L${c.line} ${c.refs ? `${c.refs.join(',')} ` : ''}${c.cited ?? c.token ?? c.span ?? ''}`
  );
}

// ---------------------------------------------------------------------------
// Assertion C: no HEAD-based measurement span
// ---------------------------------------------------------------------------

/**
 * CommonMark inline code spans on one line. A backtick run opens a span that closes only at the
 * next run of the SAME length; a run with no partner is literal text and does not swallow later
 * spans. `start`/`end` include the backticks; `text` has one padding space stripped from each
 * side when both are present (and the content is not all spaces).
 */
export function codeSpans(line: string): Span[] {
  const runs = [...line.matchAll(/`+/g)].map((m) => ({ start: m.index ?? 0, size: m[0].length }));
  const spans: Span[] = [];
  for (let i = 0; i < runs.length; i++) {
    const open = runs[i];
    if (!open) continue;
    const closeAt = runs.findIndex((r, j) => j > i && r.size === open.size);
    const close = runs[closeAt];
    if (!close) continue; // no partner: this run is literal text
    const inner = line.slice(open.start + open.size, close.start);
    const padded = inner.startsWith(' ') && inner.endsWith(' ') && /[^ ]/.test(inner);
    spans.push({
      start: open.start,
      end: close.start + close.size,
      text: padded ? inner.slice(1, -1) : inner,
    });
    i = closeAt;
  }
  return spans;
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;

export interface GuideSpan {
  /** 1-based guide line number. */
  line: number;
  text: string;
}

/**
 * Every code span of the guide: inline spans, plus each line inside a fenced block as one span
 * (a fence left open only widens what is scanned, never narrows it).
 */
export function guideCodeSpans(guideText: string): GuideSpan[] {
  const out: GuideSpan[] = [];
  let fence: { char: string; size: number } | null = null;
  for (const [i, line] of guideText.split('\n').entries()) {
    const marker = FENCE_RE.exec(line);
    const ticks = marker?.[1] ?? '';
    const rest = marker?.[2] ?? '';
    if (fence) {
      if (ticks.startsWith(fence.char) && ticks.length >= fence.size && rest.trim() === '') {
        fence = null;
      } else {
        out.push({ line: i + 1, text: line });
      }
      continue;
    }
    // A backtick fence's info string cannot contain a backtick, so such a line is prose.
    if (marker && !(ticks.startsWith('`') && rest.includes('`'))) {
      fence = { char: ticks.charAt(0), size: ticks.length };
      continue;
    }
    for (const s of codeSpans(line)) out.push({ line: i + 1, text: s.text });
  }
  return out;
}

/**
 * `HEAD` as a revision: not part of a word (`ORIG_HEAD`, `HEADER`), not a path or ref segment
 * (`.git/HEAD`, `origin/HEAD`). `main..HEAD`, `HEAD:path`, `HEAD~1` and `"HEAD:$f"` all match.
 */
const HEAD_REVISION_RE = /(?<![\w/-])HEAD(?![\w-])/g;
/** `HEAD <sha>` — a mention of the commit a prose note was measured at, not a revision. */
const HEAD_SHA_MENTION_RE = /^\s+(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/;
/**
 * `@` alone is `HEAD` in git: `@`, `@~1`, `@^`, `@{u}`, `@:path`. Only read inside a span that
 * runs git, and only at a token start (so `foo@latest`, `@scope/pkg` and `git@host:` are not
 * revisions). `name@{1}` / `name@{u}` are kept unflagged: they read another named ref's reflog or
 * upstream, not the checked-out HEAD (trade-off: a form that is HEAD-relative only through the
 * current branch name goes unflagged). `.` is allowed before `@` so an open range that ends at
 * HEAD (`<rev>..@`, `<rev>...@`, `<rev>..@{u}`) is flagged: a ref name cannot end with `.`
 * (`git check-ref-format --help`, rule 7: "They cannot end with a dot ."), so `name.@{…}` is not a
 * ref form and the `name@{…}` carve-out above is not widened by it. Trade-off: a valid ref name
 * may end in `.@` (e.g. `foo.@`), so a span such as `git show foo.@:x` is flagged too; the guide
 * has none, and the error direction is a false flag, never a miss. A quoted search pattern such
 * as `'@{u}'` would match; the guide has none.
 * Lowercase `head` is deliberately not flagged: the guide uses it as a pipe command
 * (`| head -c3`) and inside regex patterns.
 */
const HEAD_ALIAS_RE = /(?<![^\s"'=(.])@(?=[:~^{]|[\s"')]|$)/;

/**
 * Spans that may name `HEAD` without recording a HEAD-dependent measurement. Each entry is a
 * substring of a code span; it is blanked out before the span is tested.
 */
export const HEAD_ALLOWLIST: { text: string; reason: string }[] = [
  {
    text: 'git rev-parse --abbrev-ref HEAD',
    reason: 'branch re-measure procedure; it records no measured result',
  },
];

/** True when the span text uses `HEAD` as a revision outside the allowlist. */
export function hasHeadRevision(spanText: string): boolean {
  const text = HEAD_ALLOWLIST.reduce((acc, a) => acc.split(a.text).join(' '), spanText);
  const isGit = /\bgit\b/.test(text);
  if (isGit && HEAD_ALIAS_RE.test(text)) return true;
  for (const m of text.matchAll(HEAD_REVISION_RE)) {
    const after = text.slice((m.index ?? 0) + m[0].length);
    // `HEAD <sha>` is a mention only outside a git command; `git diff HEAD <sha>` still reads HEAD.
    if (!isGit && HEAD_SHA_MENTION_RE.test(after)) continue;
    return true;
  }
  return false;
}

/** Every code span (whole guide, historical section included) that uses `HEAD` as a revision. */
export function scanHeadSpans(guideText: string): { hits: GuideSpan[]; spans: number } {
  const spans = guideCodeSpans(guideText);
  return { hits: spans.filter((s) => hasHeadRevision(s.text)), spans: spans.length };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const GUIDE = readFileSync(GUIDE_PATH, 'utf-8');
const RULE_FILES = readRuleFiles(RULES_DIR);
const REPORT = process.env.OMCUSTOM_GUIDE15_REPORT === '1';

const REPLACEMENT = 'Renamed By Mutation Proof';

type Renames = Partial<Record<LineKind, Set<string>>>;

/** Rule-file text with each classified heading/label line whose entry is in `renames[kind]` replaced. */
function replaceEntries(text: string, renames: Renames): string {
  return classifyRuleLines(text)
    .map(({ line, kind, entry }) => {
      if (!kind || !renames[kind]?.has(entry)) return line;
      const close = /-->\s*$/.test(line) ? ' -->' : '';
      if (kind === 'label') return `<!-- DETAIL: ${REPLACEMENT}${close}`;
      return `${/^#+\s+/.exec(line)?.[0] ?? '## '}${REPLACEMENT}${close}`;
    })
    .join('\n');
}

/** Per-file rename sets (visible heading, archived heading, label) for the rule-file matches. */
function renamesByFile(found: Match[]): Map<string, Renames> {
  const byFile = new Map<string, Renames>();
  for (const m of found) {
    if (!m.file || !m.entry || !m.kind || m.kind === 'guide') continue;
    const renames = byFile.get(m.file) ?? {};
    const names = renames[m.kind] ?? new Set<string>();
    names.add(m.entry);
    renames[m.kind] = names;
    byFile.set(m.file, renames);
  }
  return byFile;
}

/**
 * For each distinct citation that resolves through a heading, label or guide heading, replace only
 * the matched entries (a visible heading rename leaves archived copies and labels in place) and
 * report citations that still resolve.
 */
function sweepRenames(
  citations: Citation[],
  table: TargetTable
): { checked: number; survivors: string[] } {
  const seen = new Set<string>();
  const survivors: string[] = [];
  for (const c of citations) {
    const key = `${c.refs.join(',')}|${c.cited}|${c.detailOf ?? ''}`;
    const found = matches(c, table);
    const byFile = renamesByFile(found);
    const guideHits = new Set(found.filter((m) => m.kind === 'guide').map((m) => m.entry));
    if (seen.has(key) || (byFile.size === 0 && guideHits.size === 0)) continue;
    seen.add(key);
    const files = new Map(table.files);
    for (const [file, renames] of byFile) {
      files.set(file, indexRuleFile(replaceEntries(RULE_FILES.get(file) ?? '', renames)));
    }
    const guideHeadings = table.guideHeadings.map((g) => (guideHits.has(g) ? REPLACEMENT : g));
    if (resolve(c, { ...table, files, guideHeadings }) !== null) {
      survivors.push(`L${c.line} ${key}`);
    }
  }
  return { checked: seen.size, survivors };
}

describe('guide 15 rule anchors', () => {
  it('historical section heading exists (carve-out boundary)', () => {
    const range = historicalRange(GUIDE.split('\n'));
    expect(range).not.toBeNull();
    const [start, end] = range ?? [0, 0];
    expect(end - start).toBeGreaterThan(100);
  });

  it('assertion A: every 「X」 after a rule reference resolves in that rule file or a guide heading', () => {
    expect(RULE_FILES.size).toBeGreaterThan(15);
    const { citations, unresolved, counts } = findUnresolved(GUIDE, RULE_FILES);
    if (REPORT) console.log(`[guide15] A citations=${citations.length} ${JSON.stringify(counts)}`);
    expect(citations.length).toBeGreaterThan(100);
    expect(format(unresolved)).toEqual([]);
  });

  it('assertion A: every body quote is still cited and still occurs in its rule file', () => {
    const { citations, table } = findUnresolved(GUIDE, RULE_FILES);
    for (const q of BODY_QUOTES) {
      expect(table.files.get(q.file)?.text.includes(normalize(q.context ?? q.cited))).toBe(true);
      expect(
        citations.some((c) => c.cited === q.cited && ruleFilesOf(c, table).includes(q.file))
      ).toBe(true);
    }
  });

  it('assertion A: every archived-heading citation still names a heading that exists only inside a comment', () => {
    const { citations, table } = findUnresolved(GUIDE, RULE_FILES);
    for (const a of ARCHIVED_HEADINGS) {
      const idx = table.files.get(a.file);
      expect(idx?.archived.some((e) => entryRoute(a.cited, e, 'heading', false) !== null)).toBe(
        true
      );
      expect(idx?.headings.some((e) => entryRoute(a.cited, e, 'heading', false) !== null)).toBe(
        false
      );
      expect(
        citations.some((c) => c.cited === a.cited && ruleFilesOf(c, table).includes(a.file))
      ).toBe(true);
    }
  });

  it('assertion A: replacing the matched heading/label text in the cited rule files unresolves every citation', () => {
    const { citations, table } = findUnresolved(GUIDE, RULE_FILES);
    const { checked, survivors } = sweepRenames(citations, table);
    if (REPORT) console.log(`[guide15] A sweep distinct=${checked}`);
    expect(checked).toBeGreaterThan(80);
    expect(survivors).toEqual([]);
  });

  it('assertion B: no unqualified rule line anchor outside the carve-outs', () => {
    const { hits, skipped } = scanAnchors(GUIDE);
    if (REPORT) {
      const byCarve: Record<string, number> = {};
      for (const h of hits) {
        byCarve[h.carve ?? 'UNQUALIFIED'] = (byCarve[h.carve ?? 'UNQUALIFIED'] ?? 0) + 1;
      }
      console.log(
        `[guide15] B tokens=${hits.length} historical-skipped=${skipped} ${JSON.stringify(byCarve)}`
      );
    }
    expect(hits.length).toBeGreaterThan(10);
    expect(format(hits.filter((h) => h.carve === null))).toEqual([]);
  });

  it('assertion C: no code span uses HEAD as a revision (measurements are pinned to a SHA)', () => {
    const { hits, spans } = scanHeadSpans(GUIDE);
    if (REPORT) {
      const lines = new Set(hits.map((h) => h.line)).size;
      console.log(`[guide15] C spans=${spans} head-spans=${hits.length} head-lines=${lines}`);
    }
    expect(spans).toBeGreaterThan(1000);
    expect(format(hits.map((h) => ({ line: h.line, span: h.text })))).toEqual([]);
  });

  it('assertion C: every HEAD allowlist entry still occurs in a guide code span', () => {
    const texts = guideCodeSpans(GUIDE).map((s) => s.text);
    for (const entry of HEAD_ALLOWLIST) {
      expect(entry.reason).not.toBe('');
      expect(texts.some((t) => t.includes(entry.text))).toBe(true);
    }
  });

  it('matchers: code span tokenizer controls', () => {
    const texts = (line: string) => codeSpans(line).map((s) => s.text);
    expect(texts('a `b` c `d`')).toEqual(['b', 'd']);
    // A double-backtick span may contain single backticks; one padding space per side is stripped.
    expect(texts('`` a`b ``')).toEqual(['a`b']);
    expect(texts('`` `x` ``')).toEqual(['`x`']);
    expect(texts('`  x  `')).toEqual([' x ']);
    expect(texts('` `')).toEqual([' ']);
    // A run closes only at the next run of the same length.
    expect(texts('`a`` b ``c`')).toEqual(['a`` b ``c']);
    expect(texts('``a`b`c``')).toEqual(['a`b`c']);
    // An unmatched run is literal text and does not swallow later spans.
    expect(texts('``` 펜스 안의 줄 `x` 와 `y`')).toEqual(['x', 'y']);
    expect(texts('`` 짝 없음 `x`')).toEqual(['x']);
    expect(texts('`x` 뒤의 ``` 짝 없음')).toEqual(['x']);
    expect(texts('짝 없는 ` 하나')).toEqual([]);
    const line = '(a) `x` ``` 펜스 `git grep y HEAD -- .` 끝';
    const [first, second] = codeSpans(line);
    expect([first?.text, second?.text]).toEqual(['x', 'git grep y HEAD -- .']);
    expect(line.slice(second?.start, second?.end)).toBe('`git grep y HEAD -- .`');
    // Fenced blocks: each inner line is one span; an info string with a backtick is prose.
    const fenced = ['```bash', 'git grep x HEAD -- .', '```', '`a`', '``` p `b`'].join('\n');
    expect(guideCodeSpans(fenced)).toEqual([
      { line: 2, text: 'git grep x HEAD -- .' },
      { line: 4, text: 'a' },
      { line: 5, text: 'b' },
    ]);
  });

  it('matchers: assertion C positive and negative controls', () => {
    const flagged = (guideText: string) => scanHeadSpans(guideText).hits.map((h) => h.text);
    // Positive: each form is flagged exactly once.
    const positives = [
      'git grep x HEAD -- .',
      'git show HEAD:a',
      '"HEAD:$f"',
      'git cat-file -s HEAD:x',
      'git ls-tree -r HEAD x',
      'git diff --quiet HEAD -- x',
      'HEAD:x',
      'git log main..HEAD',
      'git show HEAD~1:a',
      'git diff HEAD 1810805d -- x',
      'git rev-parse --abbrev-ref HEAD && git show HEAD:x',
      // `@` is an alias of HEAD inside a git command.
      'git show @:a',
      'git log @~1',
      'git rev-parse @{u}',
      'git diff @ -- x',
      'git grep x @ -- .',
      'git show "@:$f"',
      'git rev-parse --abbrev-ref HEAD && git show @:x',
      // An open range that ends at `@` reads HEAD (pins `.` in the token-start lookbehind).
      'git log main..@',
      'git diff 1810805d..@ -- x',
      'git log develop...@',
      'git log a..@{u}',
    ];
    for (const span of positives) {
      expect(flagged(`앞 \`${span}\` 뒤`)).toEqual([span]);
    }
    // A double-backtick span with inner backticks that contains `git grep … HEAD`.
    expect(flagged("`` git grep -n '`x`' HEAD -- . ``")).toEqual(["git grep -n '`x`' HEAD -- ."]);
    // The same shape after a literal unmatched run still finds the span.
    expect(flagged('``` 문장 `git grep x HEAD -- .` 끝')).toEqual(['git grep x HEAD -- .']);
    expect(flagged('  (1) 머리말은 ``` 펜스 밖이고 `git grep x HEAD -- .` 입니다')).toEqual([
      'git grep x HEAD -- .',
    ]);
    // Two spans on one line are reported separately; reported as `L<line> <span>`.
    const two = scanHeadSpans('첫 줄\n`git show HEAD:a` 와 `HEAD:b`').hits;
    expect(format(two.map((h) => ({ line: h.line, span: h.text })))).toEqual([
      'L2 git show HEAD:a',
      'L2 HEAD:b',
    ]);
    // A fenced block line is scanned as one span.
    expect(flagged('```bash\ngit grep x HEAD -- .\n```')).toEqual(['git grep x HEAD -- .']);

    // Negative: not flagged.
    const negatives = [
      '`git grep x 1810805d -- .`',
      '`git show 1810805d:a`',
      '`git rev-parse --abbrev-ref HEAD`',
      '`.git/HEAD`',
      '`ORIG_HEAD`',
      '`FETCH_HEAD`',
      '`git diff ORIG_HEAD -- x`',
      '`origin/HEAD`',
      '`HEADER`',
      '`MY_HEAD_VAR`',
      // A hyphen on either side makes it part of a longer name (kills dropping `-` from the
      // lookahead or the lookbehind of the HEAD pattern), also inside a git command.
      '`git branch X-HEAD-Y`',
      '`git branch -HEAD`',
      '`git branch HEAD-`',
      '`git grep -e HEAD-x -- .`',
      '`git grep -e x-HEAD -- .`',
      '`git log --HEAD`',
      '`git branch HEAD-backup`',
      '`X-HEAD-Y`',
      '`-HEAD`',
      '`HEAD-`',
      // `@` that is not a revision, and lowercase `head` (pipe command, regex fragment).
      '`npm view foo@latest`',
      '`git grep -n @anthropic-ai/claude-code -- package.json`',
      '`git log -1 --format=%ae user@example.com`',
      '`git show 1810805d:a | head -c3`',
      "`git grep -l -i -P 'head[_ -]?limit' 1810805d -- .`",
      '`npm view @scope/pkg version`',
      '`jq -r ".[] | @tsv"`',
      // `@` outside a git command is never a revision (pins the `isGit` gate): `@{…}` at a token
      // start and a bare `@`, as the guide writes the agent-override syntax.
      '`@{agent-name} {command}`',
      '`@`',
      '`@~1`',
      '`@:path`',
      // A range ending at `@` outside a git command is not a revision either (isGit gate).
      '`main..@`',
      // `name@{…}` is a reflog or upstream form of another ref, not HEAD (pins the token-start
      // lookbehind of the `@` rule), and `git@host:` is an SSH remote.
      '`git rev-parse develop@{1}`',
      '`git rev-parse develop@{u}`',
      '`git log main@{yesterday}`',
      '`git clone git@github.com:owner/repo.git`',
      '`HEAD 7960acbd`',
      '`git grep x 1810805d -- .` 와 `.git/HEAD`',
      '(HEAD 7960acbd 작업 트리)',
      '(HEAD 7960acbd 작업 트리) 와 `git grep x 1810805d -- .`',
      'HEAD:x 는 코드 스팬 밖의 서술',
      '``` 짝 없는 펜스 뒤 서술 (HEAD 7960acbd 작업 트리) 와 `git grep x 1810805d -- .`',
      '  (1) 머리말은 ``` 펜스 안의 줄을 열지 않고 `git grep x 1810805d -- .` 입니다. HEAD 는 스팬 밖',
      "펜스 형식 `` git grep -c -P '^\\s*```!' 286cf590 -- x `` rc=1",
    ];
    for (const line of negatives) expect(flagged(line)).toEqual([]);
  });

  it('matchers: negative and positive controls', () => {
    const rules = new Map([
      [
        'MUST-x.md',
        '**ID**: R090\n## Real Heading — more words\n### Paren Head (suffix)\n### Plain\n<!-- DETAIL: Some label original wording\n<!-- DETAIL: Label With Paren (more)\n<!-- DETAIL: Plain tail words\n<!-- DETAIL: Archive Holder\n## Archived Only\n### Plain\n-->\n## Visible After\n',
      ],
      ['MUST-y.md', '**ID**: R091\n## Other File Heading\n'],
    ]);
    const table = buildTargetTable(rules, ['### Guide Heading']);
    const cite = (cited: string, refs = ['R090'], extra: Partial<Citation> = {}): Citation => ({
      line: 1,
      cited,
      refs,
      ...extra,
    });
    expect(resolve(cite('Plain'), table)).toBe('heading');
    expect(resolve(cite('Real Heading'), table)).toBe('heading-prefix');
    expect(resolve(cite('Paren Head'), table)).toBe('heading-prefix');
    expect(resolve(cite('Plain (qualifier)'), table)).toBe('heading-qualified');
    const asLabel = { asLabel: true };
    expect(resolve(cite('Some label original wording', ['R090'], asLabel), table)).toBe('label');
    expect(resolve(cite('Some…wording', ['R090'], asLabel), table)).toBe('elided');
    expect(resolve(cite('Visible After'), table)).toBe('heading');
    expect(table.files.get('MUST-x.md')?.archived).toEqual(['Archived Only', 'Plain']);
    expect(table.files.get('MUST-x.md')?.headings).toContain('Plain');
    expect(resolve(cite('Label With Paren', ['R090'], { asLabel: true }), table)).toBe(
      'label-prefix'
    );
    expect(resolve(cite('Guide Heading'), table)).toBe('guide-heading');
    expect(resolve(cite('tail words', ['MUST-x.md'], { detailOf: 'Plain' }), table)).toBe(
      'detail-pair'
    );
    expect(resolve(cite('Other File Heading', ['MUST-x.md', 'R091']), table)).toBe('heading');
    // Negative controls: other file, label prefix without DETAIL, wrong order, non-heading pair head, unknown ref.
    expect(resolve(cite('Other File Heading'), table)).toBeNull();
    expect(resolve(cite('Label With Paren'), table)).toBeNull();
    expect(resolve(cite('Some label original wording'), table)).toBeNull();
    expect(resolve(cite('Archived Only'), table)).toBeNull();
    expect(resolve(cite('Some label'), table)).toBeNull();
    expect(resolve(cite('wording…Some'), table)).toBeNull();
    expect(resolve(cite('tail words', ['R090'], { detailOf: 'Some label' }), table)).toBeNull();
    expect(resolve(cite('Plain', ['R099']), table)).toBeNull();
    expect(resolve(cite('Missing Heading'), table)).toBeNull();

    const cited = collectCitations(
      ['R090 「A」 제목. 다른 문장 「B」 인용', 'R090 와 R091 「C」'],
      null
    );
    expect(cited.map((c) => `${c.cited}:${c.refs.join('+')}`)).toEqual(['A:R090', 'C:R090+R091']);
    const labelForm = collectCitations(
      ['R090 「X」 DETAIL 주석, R090 DETAIL 주석 「Y」, R090 「H」 DETAIL 「Z」'],
      null
    );
    expect(labelForm.map((c) => [c.cited, c.asLabel === true, c.detailOf ?? ''])).toEqual([
      ['X', true, ''],
      ['Y', true, ''],
      ['H', false, ''],
      ['Z', true, 'H'],
    ]);

    const carve = (line: string) => scanAnchors(line).hits.map((h) => h.carve);
    expect(carve('see MUST-safety.md:12 here')).toEqual([null]);
    expect(carve('(MUST-safety.md의 표 행; 68cf466b 기준 :67 :464)')).toEqual([
      'sha-clause',
      'sha-clause',
    ]);
    expect(carve('`git grep -n x 1810805d -- MUST-safety.md:3`')).toEqual(['sha-span']);
    expect(carve('(`git grep -c -F x -- MUST-safety.md` = `MUST-safety.md:1`)')).toEqual([
      'git-grep-count',
    ]);
    expect(carve('MUST-safety.md의 줄 :12 입니다')).toEqual([null]);
    expect(carve('MUST-safety.md의 `git grep x 1810805d -- .`의 히트 `:12 :14`')).toEqual([
      'sha-output',
      'sha-output',
    ]);
    expect(carve('MUST-safety.md의 히트 `:12 :14`')).toEqual([null, null]);
    expect(carve('`git grep x 1810805d -- .` 다음. MUST-safety.md의 `:12`')).toEqual([null]);
    expect(carve('MUST-safety.md 와 `src/a.ts:5`, `:30`')).toEqual([]);
    expect(carve('r007.sh:230 와 12:30')).toEqual([]);
  });

  it('templates mirror is byte-identical to the source guide', () => {
    if (process.env.OMCUSTOM_GUIDE15_PATH) return; // overridden copies have no mirror
    const source = readFileSync(join(ROOT, GUIDE_REL));
    const mirror = readFileSync(join(ROOT, 'templates', GUIDE_REL));
    expect(mirror.equals(source)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Mutation proofs: run this very file in a child process against scratch copies.
// ---------------------------------------------------------------------------

interface ChildResult {
  exitCode: number;
  output: string;
}

async function runChild(scratch: string, guide: string, rulesDir: string): Promise<ChildResult> {
  try {
    const { stdout, stderr } = await execFileAsync('bun', ['test', import.meta.path], {
      // Scratch cwd: no bunfig.toml, so no coverage directory is written into the repo.
      cwd: scratch,
      env: {
        ...process.env,
        OMCUSTOM_GUIDE15_PATH: guide,
        OMCUSTOM_GUIDE15_RULES_DIR: rulesDir,
        OMCUSTOM_GUIDE15_NESTED: '1',
        NO_COLOR: '1',
      },
      timeout: 120_000,
    });
    return { exitCode: 0, output: `${stdout}\n${stderr}` };
  } catch (error: unknown) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof e.code === 'number' ? e.code : -1,
      output: `${e.stdout ?? ''}\n${e.stderr ?? ''}`,
    };
  }
}

/** Fresh scratch copies of the guide and rules; always removed afterwards. */
async function withScratch(
  body: (ctx: { scratch: string; guide: string; rulesDir: string }) => Promise<void>
): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'guide15-anchors-'));
  try {
    const guide = join(scratch, 'guide.md');
    const rulesDir = join(scratch, 'rules');
    cpSync(GUIDE_PATH, guide);
    cpSync(RULES_DIR, rulesDir, { recursive: true });
    await body({ scratch, guide, rulesDir });
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/** Replace the first VISIBLE heading line in `file` matching `pattern`; returns the replaced heading text. */
function renameHeadingIn(rulesDir: string, file: string, pattern: RegExp): string {
  const path = join(rulesDir, file);
  const classified = classifyRuleLines(readFileSync(path, 'utf-8'));
  const at = classified.findIndex((l) => l.kind === 'heading' && pattern.test(l.line));
  expect(at).toBeGreaterThanOrEqual(0);
  const hashes = /^#{1,6}\s+/.exec(classified[at]?.line ?? '')?.[0] ?? '## ';
  const original = classified[at]?.entry ?? '';
  const lines = classified.map((l) => l.line);
  lines[at] = `${hashes}${REPLACEMENT}`;
  writeFileSync(path, lines.join('\n'));
  return original;
}

async function expectChildFailsOnlyA(file: string, pattern: RegExp, citedText: string) {
  await withScratch(async ({ scratch, guide, rulesDir }) => {
    const before = renameHeadingIn(rulesDir, file, pattern);
    expect(before).toContain(citedText);
    const mutated = await runChild(scratch, guide, rulesDir);
    expect(mutated.exitCode).not.toBe(0);
    expect(mutated.output).toMatch(/\(fail\).*assertion A: every/);
    expect(mutated.output).toContain(citedText);
    expect(mutated.output).not.toMatch(/\(fail\).*assertion B/);
    expect(mutated.output).not.toMatch(/\(fail\).*assertion C/);
  });
}

describe.skipIf(IS_NESTED_RUN)(
  'guide 15 rule anchors: mutation proofs (env-override child runs)',
  () => {
    it('untouched copies pass', async () => {
      await withScratch(async ({ scratch, guide, rulesDir }) => {
        const clean = await runChild(scratch, guide, rulesDir);
        expect(clean.output).toContain(' 0 fail');
        expect(clean.exitCode).toBe(0);
      });
    }, 180_000);

    it('renaming R010 `## Universal bypassPermissions` fails assertion A only', async () => {
      await expectChildFailsOnlyA(
        'MUST-orchestrator-coordination.md',
        /^#{1,6}\s+Universal bypassPermissions\s*$/,
        'Universal bypassPermissions'
      );
    }, 180_000);

    it('renaming R006 `#### Tier 2 — …` fails assertion A only', async () => {
      await expectChildFailsOnlyA('MUST-agent-design.md', /^#{1,6}\s+Tier 2 — /, 'Tier 2');
    }, 180_000);

    it('renaming R002 `## Tool Permission Tiers` (archived duplicate in a comment) fails assertion A only', async () => {
      await expectChildFailsOnlyA(
        'MUST-permissions.md',
        /^#{1,6}\s+Tool Permission Tiers\s*$/,
        'Tool Permission Tiers'
      );
    }, 180_000);

    it('renaming a heading that has an exact DETAIL label twin (`## Stability Testing Protocol`) fails assertion A only', async () => {
      await expectChildFailsOnlyA(
        'MUST-parallel-execution.md',
        /^#{1,6}\s+Stability Testing Protocol\s*$/,
        'Stability Testing Protocol'
      );
    }, 180_000);

    it('an unqualified rule line anchor fails assertion B only', async () => {
      await withScratch(async ({ scratch, guide, rulesDir }) => {
        const lines = GUIDE.split('\n');
        const insertAt = lines.findIndex((l) => l.startsWith('## ')); // first section, never historical
        const mutated = [...lines];
        mutated.splice(insertAt + 1, 0, '', '변이: MUST-safety.md:12 는 SHA 없는 줄 번호입니다.');
        writeFileSync(guide, mutated.join('\n'));
        const result = await runChild(scratch, guide, rulesDir);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toMatch(/\(fail\).*assertion B/);
        expect(result.output).toContain('MUST-safety.md:12');
        expect(result.output).not.toMatch(/\(fail\).*assertion A/);
        expect(result.output).not.toMatch(/\(fail\).*assertion C/);
      });
    }, 180_000);

    it('reverting one SHA-pinned span to HEAD fails assertion C only', async () => {
      await withScratch(async ({ scratch, guide, rulesDir }) => {
        const lines = GUIDE.split('\n');
        // The first git-command span that pins a SHA; its SHA becomes `HEAD`.
        const revert = (text: string) => text.replace(SHA_RE, 'HEAD');
        let at = -1;
        let reverted = '';
        for (const [i, line] of lines.entries()) {
          const span = codeSpans(line).find(
            (s) => /^git /.test(s.text) && SHA_RE.test(s.text) && hasHeadRevision(revert(s.text))
          );
          if (!span) continue;
          at = i;
          reverted =
            line.slice(0, span.start) +
            revert(line.slice(span.start, span.end)) +
            line.slice(span.end);
          break;
        }
        expect(at).toBeGreaterThanOrEqual(0);
        const mutated = [...lines];
        mutated[at] = reverted;
        // Reverting exactly one span adds exactly one flagged span.
        const before = scanHeadSpans(GUIDE).hits.length;
        expect(scanHeadSpans(mutated.join('\n')).hits.length).toBe(before + 1);
        writeFileSync(guide, mutated.join('\n'));
        const result = await runChild(scratch, guide, rulesDir);
        expect(result.exitCode).not.toBe(0);
        expect(result.output).toMatch(/\(fail\).*assertion C: no code span uses HEAD/);
        expect(result.output).toContain(`"L${at + 1} `);
        expect(result.output).not.toMatch(/\(fail\).*assertion A/);
        expect(result.output).not.toMatch(/\(fail\).*assertion B/);
      });
    }, 180_000);
  }
);
