/**
 * #2078: claude-md-reinject.sh re-injects CLAUDE.md without its BLOCK comments only.
 *
 * Definition:
 * - a comment opens only on a line outside a fenced code block that has 0-3 leading spaces and then
 *   `<!--` as its first characters (never mid-line, after a list marker, `>`, a backslash, 4+
 *   spaces or a tab);
 * - it ends at the first `-->` after the opener; text after that `-->` on the same line stays;
 * - the opener is text when there is no `-->`, when written `<!-->` or `<!--->`, and when another
 *   line-start `<!--` comes first;
 * - an inline code span does not protect a line-start `<!--`: in CommonMark such a line starts an
 *   HTML block and interrupts the paragraph;
 * - in doubt about a fence, the line counts as inside it and stays;
 * - when stripping itself fails, the raw file is injected (fail-open).
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const SCRIPT = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/claude-md-reinject.sh'
);
const HEADER = '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n';
const F = '```';

let workDir: string;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'omcc-reinject-2078-'));
  await mkdir(join(workDir, 'state'), { mode: 0o700 });
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
});

/** Runs the hook on a CLAUDE.md with `content`; returns the injected body ('' when silent). */
async function inject(content: string, extra: Record<string, string> = {}): Promise<string> {
  await writeFile(join(workDir, 'CLAUDE.md'), content);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith('OMCUSTOM_') || key.startsWith('HC_') || key.startsWith('GIT_')) continue;
    env[key] = value;
  }
  const stdout = await new Promise<string>((done, fail) => {
    const child = spawn('bash', [SCRIPT], {
      cwd: workDir,
      env: {
        ...env,
        CLAUDE_PROJECT_DIR: workDir,
        OMCUSTOM_STATE_DIR: join(workDir, 'state'),
        OMCUSTOM_CLAUDEMD_REINJECT: '1', // the body is opt-in (#2133)
        ...extra,
      },
    });
    let out = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      out += c;
    });
    child.on('close', (code) => (code === 0 ? done(out) : fail(new Error(`exit ${code}`))));
    child.stdin.write(JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact' }));
    child.stdin.end();
  });
  if (stdout.trim() === '') return '';
  const context = (JSON.parse(stdout) as { hookSpecificOutput: { additionalContext: string } })
    .hookSpecificOutput.additionalContext;
  expect(context.startsWith(HEADER)).toBe(true);
  return context.slice(HEADER.length);
}

/** `[label, document, expected body]`; `null` means the document is kept as it is. */
type Case = readonly [string, string, string | null];

const BLOCK_COMMENTS: readonly Case[] = [
  [
    'whole-line and multi-line comments',
    '<!-- omcustom:start -->\n# Title\nkeep this\n<!-- HIDDEN:\n| a | b |\n-->\ntail\n<!-- omcustom:end -->',
    '# Title\nkeep this\n\ntail',
  ],
  ['a comment after a heading', '# Title\n<!-- HIDE -->\nbody', '# Title\n\nbody'],
  ['up to three leading spaces', 'a\n   <!-- HIDE -->\nb', 'a\n   \nb'],
  ['a list item followed by a comment indented 2', '- item\n  <!-- HIDE -->', '- item'],
  [
    'a comment holding a fenced block',
    `before\n<!-- M:\n${F}bash\ncmd\n${F}\n-->\nafter`,
    'before\n\nafter',
  ],
  ['text after the closer stays', '<!--a-->v<!--b-->w', 'v<!--b-->w'],
  ['Korean multi-line comment', '가\n<!-- 첫\n둘 -->\n나', '가\n\n나'],
  [
    'a closed list fence does not protect what follows',
    `- ${F}\n  a\n  ${F}\n<!-- HIDE -->\nz`,
    `- ${F}\n  a\n  ${F}\n\nz`,
  ],
  ['only comments', '<!-- a -->\n\n<!-- b\nc -->', ''],
];

const KEPT_AS_WRITTEN: readonly Case[] = [
  ['mid-line comment', 'keep <!-- A --> this', null],
  ['several mid-line comments', 'x <!-- H1 --> y --> z <!-- H2 --> w', null],
  ['mid-line multi-line comment', '문장 <!--두\n줄--> 뒤', null],
  ['comment inside a word', 'A<!--hide-->B', null],
  ['escaped opener inside a word', 'A\\<!--KEEP-->B', null],
  ['escaped opener at line start', '\\<!-- KEEP -->\nX', null],
  ['escaped opener mid-line', 'Use \\<!-- KEEP -->', null],
  ['review 2 (1b) escaped backtick then inline code', 'Escaped \\` and `<!-- KEEP -->` tail', null],
  ['review 2 (3) indented code on a list marker line', '-     <!-- KEEP -->', null],
  ['after a list marker', '- <!-- KEEP -->', null],
  ['after a quote marker', '> <!-- KEEP -->', null],
  ['after a tab', '\t<!-- KEEP -->', null],
  ['list item with a comment indented 6', '- item\n\n      <!-- KEEP -->', null],
  ['indented code keeps its first-line indentation', '    echo first\n    echo second', null],
  ['review 1 (c1) opener in a quoted fence', `> ${F}\n> <!-- in quote\n> ${F}\nVISIBLE\n-->`, null],
  ['review 1 (c2) opener in a 4-space indented block', 'text\n\n    <!--\nVISIBLE\n-->', null],
  ['review 1 (c4) <!--> is text', '<!-->\nVISIBLE\n-->', null],
  ['<!---> is text', '<!--->\nVISIBLE\n-->', null],
  ['review 1 mid-line marker before a later closer', 'the <!-- marker\nVISIBLE\nA --> B', null],
  ['opener in a list-item fence', `- ${F}\n  <!-- in list\n  ${F}\nVISIBLE\n-->`, null],
  ['unclosed line-start opener', 'one\n<!-- never closed\ntwo\nthree', null],
  [
    'unclosed mid-line opener before a fence',
    `a <!-- oops\n${F}mermaid\nA --> B\n${F}\ntail`,
    null,
  ],
  ['inline code markers', 'Hide with `<!--` in prose.\nArrow `a --> b` and ``<!-- x`` stay.', null],
  ['unclosed list fence, then a real fence', `- ${F}\n  a\n\nx\n${F}\n<!-- KEEP -->\n${F}`, null],
  [
    'fence look-alike in indented code, then a real fence',
    `    ${F}\n${F}\n<!-- KEEP -->\n${F}`,
    null,
  ],
  ['unclosed quoted fence, then a real fence', `> ${F}\n\n${F}\n> ${F}\n<!-- KEEP -->\n${F}`, null],
  ['unclosed fence', `${F}\n<!-- KEEP -->`, null],
  [
    'tildes inside a <pre> of a list item, then a fence with a comment',
    '- item\n  <pre>\n   ~~~\n  x\n  </pre>\n  ~~~\n  <!--\n  VISIBLE RULE\n  -->\n  ~~~',
    null,
  ],
];

const OTHER_REVIEW_INPUTS: readonly Case[] = [
  [
    'review 1 (a) unbalanced fence inside a comment, then a comment holding a fenced block',
    `<!--\n${F}\nunbalanced\n-->\nVISIBLE_A\n<!-- METADATA\n${F}bash\ncmd\n${F}\n-->\ntail`,
    'VISIBLE_A\n\ntail',
  ],
  [
    'review 1 (b) a backtick inside a comment',
    '<!-- `a --> visible `b`\nVISIBLE_B\n-->\ntail',
    ' visible `b`\nVISIBLE_B\n-->\ntail',
  ],
  // The next three follow CommonMark: the line-start `<!--` interrupts the paragraph.
  [
    'review 1 (c3) line-start opener inside an open code span',
    'x `code\n<!-- y` z\nVISIBLE\n-->',
    'x `code',
  ],
  [
    'review 2 (1a) line-start opener after an escaped backtick',
    'Escaped \\` and `code\n<!-- inside`\nVISIBLE\nA --> B',
    'Escaped \\` and `code\n B',
  ],
  [
    'review 2 (2) line-start opener after a heading with a lone backtick',
    '# Title `\nUse `code\n<!-- inside`\nVISIBLE\nA --> B',
    '# Title `\nUse `code\n B',
  ],
  [
    'a second line-start opener leaves the first one literal',
    'one\n<!-- oops\nVISIBLE\n<!-- HIDDEN -->\nlast',
    'one\n<!-- oops\nVISIBLE\n\nlast',
  ],
];

// A UTF-8 BOM at the start is dropped, so the first line is classified like any other.
const BOM = '\uFEFF';
const AFTER_BOM: readonly Case[] = [
  [
    'a tilde fence on the first line keeps its comment',
    `${BOM}~~~html\n<!-- KEEP -->\n~~~`,
    '~~~html\n<!-- KEEP -->\n~~~',
  ],
  [
    'a backtick fence on the first line keeps its comment',
    `${BOM}${F}\n<!-- KEEP -->\n${F}`,
    `${F}\n<!-- KEEP -->\n${F}`,
  ],
  ['a block comment on the first line is removed', `${BOM}<!-- HIDE -->\n# Title`, '# Title'],
  ['text loses only the BOM', `${BOM}# Title\nbody`, '# Title\nbody'],
  ['a BOM further down stays', `a\n${BOM}b`, `a\n${BOM}b`],
];

// A fence that cannot sit in a list item closes by CommonMark (0-3 spaces, at least as many of the
// same character); the indentation of its content does not matter. A comment after it is removed.
const HIDE_AFTER = '\n<!-- HIDE -->\nz';
const removedAfter = (label: string, block: string): Case => [
  label,
  `${block}${HIDE_AFTER}`,
  `${block}\n\nz`,
];
const INDENTED_FENCES: readonly Case[] = [
  removedAfter('content less indented than the fence', `  ${F}\nx\n  ${F}`),
  removedAfter('content and closer at column 0, opener at 3', `   ${F}\nx\n${F}`),
  removedAfter('content more indented than the fence', `  ${F}\n      x\n  ${F}`),
  removedAfter('tilde fence, content less indented', '  ~~~\nx\n  ~~~'),
  removedAfter('longer closer', `  ${F}\nx\n  ${F}\``),
  removedAfter('fence at column 1 right under a list', `- a\n ${F}\nx\n ${F}`),
  removedAfter('indented fence after a list that has ended', `- a\n\ntext\n\n  ${F}\nx\n  ${F}`),
  ['comment inside the fence', `  ${F}\nx\n<!-- KEEP -->\n  ${F}`, null],
  ['unclosed fence', `  ${F}\nx\n<!-- KEEP -->`, null],
  ['unclosed tilde fence', '  ~~~\nx\n<!-- KEEP -->', null],
  ['a shorter run does not close', `  ${F}\`\nx\n  ${F}\n<!-- KEEP -->`, null],
  ['the other character does not close', `  ${F}\nx\n  ~~~\n<!-- KEEP -->`, null],
  ['a closer indented 4 does not close', `  ${F}\nx\n    ${F}\n<!-- KEEP -->`, null],
  [
    'list item ended by a less indented line: the next run opens a fence',
    `- item\n\n  ${F}\n  code\nx\n  ${F}\n<!-- KEEP -->`,
    null,
  ],
  [
    'the same after a blank line inside the item',
    `1. item\n\n   text\n\n   ${F}\nx\n   ${F}\n<!-- KEEP -->`,
    null,
  ],
  [
    'a deeper run in a list-item fence is not taken as its closer',
    `- item\n\n    ${F}html\n    example\n      ${F}\n  <!--\n  VISIBLE CODE\n  -->\n    ${F}`,
    null,
  ],
  [
    'the same in an ordered item',
    `1. item\n\n    ${F}\n       ${F}\n   <!-- KEEP -->\n    ${F}`,
    null,
  ],
  [
    'a deeper run that may close: a later run at the fence column is not taken as a closer',
    `- item\n\n  ${F}\n    ${F}\n  <!-- x -->\n  ${F}\n  <!-- KEEP -->`,
    null,
  ],
  [
    'an indented comment in an item, then less indented code',
    `- item\n\n   <!--\n${F}\nVISIBLE CODE\n-->\n${F}`,
    null,
  ],
  // A tab moves to the next tab stop, which is not computed: the fence stays open for good.
  ...[2, 3].flatMap((spaces) =>
    ['- item', '1. item'].map((item): Case => {
      const open = `${' '.repeat(spaces)}\t`;
      return [
        `opener after ${spaces} spaces and a tab under "${item}"`,
        `${item}\n\n${open}${F}html\n${open}example\n${' '.repeat(spaces + 4)}${F}\n  <!--\n  VISIBLE CODE\n  -->\n${open}${F}`,
        null,
      ];
    })
  ),
  ['a tab-indented run does not close', `${F}\nx\n\t${F}\n${F}\n<!-- KEEP -->`, null],
  [
    'a tab-indented line under a possible list keeps the indented comment',
    `- item\n\n  <!--\n\tx\n  -->`,
    null,
  ],
  removedAfter('top-level fence without tabs', `${F}\n\tx\n${F}`),
  ['a run in indented code, then a real fence', `    ${F}\nx\n${F}\n<!-- KEEP -->`, null],
];

describe('claude-md-reinject.sh — block comments only (#2078)', () => {
  for (const [group, cases] of [
    ['indented fence', INDENTED_FENCES],
    ['removes', BLOCK_COMMENTS],
    ['keeps', KEPT_AS_WRITTEN],
    ['review input', OTHER_REVIEW_INPUTS],
    ['after a BOM', AFTER_BOM],
  ] as const) {
    for (const [label, doc, expected] of cases) {
      it(`${group}: ${label}`, async () => {
        expect(await inject(`${doc}\n`)).toBe(expected ?? doc);
      });
    }
  }

  it('keeps the size guard on the raw file size', async () => {
    const content = `ok\n<!-- ${'x'.repeat(300)} -->\n`;
    expect(await inject(content, { OMCUSTOM_CLAUDEMD_REINJECT_MAX_BYTES: '100' })).toBe('');
  });

  // `inject` itself: a pipe may be cut anywhere, also inside a character.
  it('reads output that arrives cut inside a character', async () => {
    const body = '가나다';
    const before = JSON.stringify({
      hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: HEADER },
    }).slice(0, -'"}}'.length);
    const bin = join(workDir, 'bin');
    await mkdir(bin);
    const stub = `#!/bin/sh
[ "$1" = -cn ] || exec '${Bun.which('jq')}' "$@"
'${Bun.which('jq')}' "$@" > '${workDir}/whole'
head -c ${Buffer.byteLength(before) + 1} '${workDir}/whole'
sleep 0.3
tail -c +${Buffer.byteLength(before) + 2} '${workDir}/whole'
`;
    await writeFile(join(bin, 'jq'), stub, { mode: 0o755 });
    const extra = { PATH: `${bin}:${process.env.PATH ?? ''}` };
    expect(await inject(`${body}\n`, extra)).toBe(body);
    expect((await readFile(join(workDir, 'whole'))).subarray(Buffer.byteLength(before))[0]).toBe(
      Buffer.from(body)[0] as number
    );
  });

  it('injects the raw file when the stripper fails (fail-open)', async () => {
    const bin = join(workDir, 'bin');
    await mkdir(bin);
    await writeFile(join(bin, 'awk'), '#!/bin/sh\nexit 2\n');
    await chmod(join(bin, 'awk'), 0o755);
    const body = await inject('<!-- b -->\nc\n', { PATH: `${bin}:${process.env.PATH ?? ''}` });
    expect(body).toBe('<!-- b -->\nc');
  });
});

/** Runs the hook's own strip_comments over many documents in one bash process. */
async function stripAll(docs: readonly string[]): Promise<string[]> {
  const source = await readFile(SCRIPT, 'utf-8');
  const fn = /^strip_comments\(\) \{\n[\s\S]*?^\}\n/m.exec(source)?.[0];
  expect(fn).toBeDefined();
  await Promise.all(docs.map((doc, i) => writeFile(join(workDir, `doc-${i}`), doc)));
  const program = `${fn}for ((i = 0; i < ${docs.length}; i++)); do strip_comments "$1/doc-$i" || exit 1; printf '\\001'; done`;
  const stdout = await new Promise<string>((done, fail) => {
    const child = spawn('bash', ['-c', program, 'strip', workDir]);
    let out = '';
    child.stdout.setEncoding('utf-8');
    child.stdout.on('data', (c: string) => {
      out += c;
    });
    child.on('close', (code) => (code === 0 ? done(out) : fail(new Error(`exit ${code}`))));
  });
  return stdout.split('\u0001').slice(0, docs.length);
}

interface Fence {
  run: string;
  /** The content column of the list item holding the fence; 0 at top level. */
  base: number;
}

const ITEM = /^ *(?:[-*+]|\d+[.)]) +/;

/** The fence a line opens, given the content column of the open list item (0: none). */
function openedFence(line: string, item: number): Fence | null {
  const open = /^( *)((?:[-*+]|\d+[.)]) +)?(`{3,}(?=[^`]*$)|~{3,})/.exec(line);
  if (!open) return null;
  const [, spaces = '', marker, run = ''] = open;
  if (marker !== undefined) return { run, base: spaces.length + marker.length };
  const base = spaces.length >= item ? item : 0;
  return spaces.length - base <= 3 ? { run, base } : null;
}

/** The fence state after `line`, and whether the line belongs to a fenced block. */
function fenceAfter(fence: Fence | null, line: string, item: number): [Fence | null, boolean] {
  const indent = line.length - line.replace(/^ +/, '').length;
  const itemEnded = fence !== null && line.trim() !== '' && indent < fence.base;
  const open = itemEnded ? null : fence;
  if (!open) {
    const next = openedFence(line, item);
    return [next, next !== null];
  }
  const close = /^ *(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  const closes = indent >= open.base && indent <= open.base + 3;
  return [close?.startsWith(open.run) && closes ? null : open, true];
}

/** Where the block comment opened on line `start` ends, or null when that line is text. */
function closerOf(lines: readonly string[], start: number): { line: number; tail: string } | null {
  const first = lines[start] as string;
  if (!/^ {0,3}<!--(?!-?>)/.test(first)) return null;
  let from = first.indexOf('<!--') + 4;
  for (let j = start; j < lines.length; j++, from = 0) {
    const line = lines[j] as string;
    if (j > start && /^ {0,3}<!--/.test(line)) return null;
    const at = line.indexOf('-->', from);
    if (at !== -1) return { line: j, tail: line.slice(at + 3) };
  }
  return null;
}

/**
 * Reference, written from the definition above and not from the awk code: the lines that lie
 * outside every block comment. Fences are read the plain CommonMark way (top level and list
 * items); quoted lines can never open a comment, so their fences do not matter here.
 */
function linesOutsideBlockComments(doc: string): string[] {
  const lines = doc.split('\n');
  const kept: string[] = [];
  let fence: Fence | null = null;
  let item = 0;
  let afterBlank = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    const [next, fenced] = fenceAfter(fence, line, item);
    fence = next;
    const marker = ITEM.exec(line)?.[0];
    if (!fenced && marker) item = marker.length;
    else if (afterBlank && line.trim() !== '' && line.search(/[^ ]/) < item) item = 0;
    afterBlank = line.trim() === '';
    const comment = fenced ? null : closerOf(lines, i);
    kept.push(comment ? comment.tail : line);
    if (comment) i = comment.line;
  }
  return kept;
}

/** Small seeded generator, so a failing document can be reproduced. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
}

/**
 * The lines of `expected` that are missing from `output`, in order. An output line may hold more
 * than the expected one (a comment tail kept as the whole line), never less.
 */
function lost(expected: readonly string[], output: string): string[] {
  const lines = output.split('\n').map((l) => l.trim());
  let from = 0;
  const missing: string[] = [];
  for (const line of expected.map((l) => l.trim()).filter((l) => l !== '')) {
    const at = lines.findIndex((l, i) => i >= from && l.endsWith(line));
    if (at === -1) missing.push(line);
    else from = at + 1;
  }
  return missing;
}

describe('claude-md-reinject.sh — generated documents (property)', () => {
  const TOKENS = [
    '<!--',
    '-->',
    '<!-- h -->',
    '<!-->',
    '`',
    '```',
    '~~~',
    '````',
    '```sh',
    '> ',
    '    ',
    '- ',
    '1. ',
    '  ',
    '\\',
    '\t',
    'word',
    'A --> B',
    ' ',
    '\n',
    '\n',
    '\n\n',
    '\n```\n',
    '\n<!--\n',
    '\n-->\n',
    '\n<!-- ',
    '\n> ```\n',
    '\n- ```\n',
    '\n  ```\n',
  ];

  it('never loses a line that the definition keeps (token soup)', async () => {
    const next = random(20261222);
    const docs = Array.from({ length: 800 }, (_, d) => {
      const size = 5 + Math.floor(next() * 40);
      let doc = '';
      for (let i = 0; i < size; i++) {
        doc += TOKENS[Math.floor(next() * TOKENS.length)];
        if (next() < 0.3) doc += `L${d}_${i}\n`;
      }
      return `${doc}\n`;
    });
    const outputs = await stripAll(docs);
    const failures = docs
      .map((doc, i) => ({ doc, missing: lost(linesOutsideBlockComments(doc), outputs[i] ?? '') }))
      .filter((f) => f.missing.length > 0);
    expect(failures.slice(0, 3)).toEqual([]);
  });

  /** Blocks of a document; `keep` blocks hold no block comment, so every line must survive. */
  const KEEP: ReadonlyArray<(n: string) => string> = [
    (n) => `visible ${n}`,
    (n) => `${F}md\n<!-- code ${n}\n${F}`,
    (n) => `${F}\nA --> B ${n}\n<!-- c ${n} -->\n${F}`,
    (n) => `> ${F}\n> <!-- quoted ${n}\n> ${F}`,
    (n) => `- ${F}\n  <!-- listed ${n}\n  ${F}`,
    (n) => `- item ${n}\n\n    ${F}\n      ${F}\n  <!-- nested ${n}\n    ${F}`,
    (n) => `1. item ${n}\n\n   ${F}\n      ${F}\n   <!-- ordered ${n} -->\n   ${F}`,
    (n) => `    <!-- indented ${n}\n    more ${n}`,
    (n) => `use \`<!--\` here ${n}`,
    (n) => `text <!-- mid ${n} -->`,
    (n) => `\\<!-- escaped ${n} -->`,
    (n) => `- <!-- item ${n} -->`,
    (n) => `> <!-- quote ${n} -->`,
    (n) => `arrow --> ${n}`,
  ];
  const HIDE: ReadonlyArray<(n: string) => string> = [
    (n) => `<!-- HIDDEN ${n} -->`,
    (n) => `   <!--\nHIDDEN ${n}\n-->`,
    (n) => `<!--\n${F}\nHIDDEN unbalanced ${n}\n-->`,
    (n) => `<!-- \`HIDDEN ${n}\n-->`,
    (n) => `<!-- HIDDEN\n${F}bash\ncmd ${n}\n${F}\n-->`,
  ];

  function blocks(seed: number, pool: ReadonlyArray<(n: string) => string>): string[][] {
    const next = random(seed);
    return Array.from({ length: 300 }, (_, d) =>
      Array.from({ length: 2 + Math.floor(next() * 10) }, (_, i) =>
        (pool[Math.floor(next() * pool.length)] as (n: string) => string)(`${d}_${i}`)
      )
    );
  }

  it('keeps every line of every block that holds no block comment', async () => {
    const all = blocks(7, [...KEEP, ...HIDE]);
    const docs = all.map((b) => `${b.join('\n\n')}\n`);
    const outputs = await stripAll(docs);
    const failures = all
      .map((b, i) => {
        const expected = b.filter((x) => !x.includes('HIDDEN')).flatMap((x) => x.split('\n'));
        return { doc: docs[i], missing: lost(expected, outputs[i] ?? '') };
      })
      .filter((f) => f.missing.length > 0);
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it('does strip: documents of plain text and block comments keep no comment text', async () => {
    const docs = blocks(11, [KEEP[0] as (n: string) => string, ...HIDE]).map(
      (b) => `${b.join('\n\n')}\n`
    );
    const outputs = await stripAll(docs);
    expect(outputs.filter((o) => o.includes('HIDDEN') || o.includes('<!--')).slice(0, 3)).toEqual(
      []
    );
  });
});

describe('claude-md-reinject.sh — this repository', () => {
  it('re-injects the repository CLAUDE.md exactly as a plain comment removal would', async () => {
    const raw = await readFile(resolve(import.meta.dir, '../../../CLAUDE.md'), 'utf-8');
    const plain = raw
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/^([ \t\r]*\n)+/, '')
      .replace(/[ \t\r\n]+$/, '');
    expect(await inject(raw)).toBe(plain);
  });
});
