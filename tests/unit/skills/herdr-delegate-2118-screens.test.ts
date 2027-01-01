import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// herdr-delegate #2118: which screens `agy-dialog.py --trust` accepts as the folder-trust
// dialog. Screens are rendered as recorded on 2026-12-24 (agy 1.6.2/1.6.4 at 200, 60, 40 and
// 20 columns; codex 0.180.0 at 200) and on 2027-01-01 (agy 1.6.7 at the same four widths); the
// first two tests pin the renderer to the recorded rows. They are rendered
// for folders of several shapes, and then changed by one random edit. The original must be
// accepted; a screen that shows another folder, cursor or text must not.
// Only the check of the running program is replaced; the rest is the real entry point.
// HD_2118_SCRIPTS points the suite at another copy; HD_2118_SEED at another sequence.
// ---------------------------------------------------------------------------

const SCRIPTS =
  process.env.HD_2118_SCRIPTS ||
  join(resolve(import.meta.dir, '../../..'), '.claude/skills/herdr-delegate/scripts');
const SEED = Number(process.env.HD_2118_SEED || 20261224);
const EDITS_PER_SCREEN = 120;

const DRIVER = `
import contextlib, importlib.util, io, json, sys
spec = importlib.util.spec_from_file_location("agy_dialog", sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
m.trust_program_reason = lambda *_: None
answers = []
for case in json.load(sys.stdin):
    said = io.StringIO()
    sys.argv = ["agy-dialog.py", "--trust", case["program"], "--cwd", case["cwd"], "--trust-root", case["root"]]
    sys.stdin = io.StringIO(case["screen"])
    with contextlib.redirect_stdout(said), contextlib.suppress(SystemExit):
        m.main()
    answers.append(said.getvalue().rstrip("\\n"))
json.dump(answers, sys.__stdout__)
`;

interface Screen {
  program: 'agy' | 'codex';
  cwd: string;
  root: string;
  rows: string[];
  /** Indexes of the rows that hold the folder. */
  path: number[];
}

/** Fills rows as both programs do: breaks at blanks (dropped) and after hyphens, else anywhere. */
function wrap(text: string, width: number, indent = ''): string[] {
  const room = width - indent.length;
  const rows: string[] = [];
  let row = '';
  for (const token of text.match(/[^ -]*-|[^ -]+| /g) ?? []) {
    let rest = token;
    if (row.length + rest.length > room) {
      if (row) rows.push(row.trimEnd());
      row = '';
      if (rest === ' ') continue; // dropped at the break
    }
    while (rest.length > room) {
      rows.push(rest.slice(0, room));
      rest = rest.slice(room);
    }
    row += rest;
  }
  if (row) rows.push(row.trimEnd());
  return rows.map((r) => indent + r);
}

/** The key hints of agy's dialog: up to 1.6.6, and of 1.6.7. */
const HINTS_166 = ['↑/↓ Navigate', 'enter Confirm'] as const;
const HINTS_167 = ['↑/↓ navigate', 'enter confirm'] as const;

function agyScreen(
  cwd: string,
  width: number,
  hints: typeof HINTS_166 | typeof HINTS_167 = HINTS_166
): Screen {
  const path = wrap(cwd, width);
  const status = 'auto · Gemini Neon · high';
  const rows = [
    ...wrap('Accessing workspace:', width),
    '',
    ...path,
    '',
    ...wrap('Do you trust the contents of this project?', width),
    '',
    ...wrap('Antigravity CLI requires permission to read, edit, and execute files here.', width),
    '',
    ...wrap('> Yes, I trust this folder', width),
    '  No, exit',
    '',
    ...(width === 20
      ? hints.map((hint) => `  ${hint}`)
      : [`  ${hints.join(' · ')}`, status.padStart(width)]),
    '',
  ];
  return { program: 'agy', cwd, root: cwd, rows, path: path.map((_, i) => 2 + i) };
}

function codexScreen(cwd: string, root: string, width: number): Screen {
  const body = (text: string) => wrap(text, width - 2, '  ');
  const path = body(cwd);
  const note = root === cwd ? [] : [...body(CODEX_NOTE), ...body(root), ''];
  const rows = [
    '',
    '  Folder access',
    ...path,
    '',
    ...note,
    ...body(CODEX_QUESTION),
    '',
    '› 1. Trust and continue',
    '  2. Back to Agent Command Center',
    '',
    '  enter continue · esc back · ⌃c quit',
    '',
  ];
  return { program: 'codex', cwd, root, rows, path: path.map((_, i) => 2 + i) };
}
const CODEX_NOTE =
  'Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:';
const CODEX_QUESTION =
  'Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you trust these files. Your trust decision will be saved.';

/** mulberry32: a small seeded generator. */
function random(seed: number): (n: number) => number {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

/** What a person reads: the path rows as they are, the others without extra blanks. */
function shown(s: Screen, rows: string[]): string {
  const path = new Set(s.path.map((i) => s.rows[i]));
  const text = rows.map((r) => (path.has(r) ? r : r.trim().replace(/ +/g, ' ')));
  return text.join('\n').replace(/\n\n+/g, '\n\n').trim();
}

/** The specified reading of wrapped rows: each break is nothing or one space of the folder. */
function readsAsFolder(s: Screen, rows: string[]): boolean {
  const parts = s.path.map((i) => (rows[i] ?? '').slice(s.program === 'codex' ? 2 : 0));
  const readings = parts.reduce<string[]>(
    (all, part) => (all.length ? all.flatMap((t) => [t + part, `${t} ${part}`]) : [part]),
    []
  );
  return readings.includes(s.cwd);
}

type Edit = (rows: string[], s: Screen, pick: (n: number) => number) => string[] | null;
const cursorRow = (rows: string[]) => rows.findIndex((r) => /^[>›] /.test(r));
const put = (text: string, at: number, what: string, drop = 0) =>
  text.slice(0, at) + what + text.slice(at + drop);
/** A copy of the rows with `gone` rows from `i` on replaced by `added`. */
const splice = (rows: string[], i: number, gone: number, ...added: string[]) => [
  ...rows.slice(0, i),
  ...added,
  ...rows.slice(i + gone),
];
const withRow = (rows: string[], i: number, text: string) => splice(rows, i, 1, text);

const EDITS: Record<string, Edit> = {
  'the cursor is dropped': (rows) => {
    const i = cursorRow(rows);
    return withRow(rows, i, ` ${rows[i]?.slice(1)}`);
  },
  'the cursor stands elsewhere': (rows, _s, pick) => {
    const i = cursorRow(rows);
    const mark = rows[i]?.[0] ?? '';
    const bare = withRow(rows, i, ` ${rows[i]?.slice(1)}`);
    const to = pick(rows.length);
    const text = bare[to] ?? '';
    // At the end of a row, alone at its start, or on a row of its own above the option.
    const how = pick(3);
    if (how === 0) return withRow(bare, to, `${text} ${mark}`);
    if (how === 1 && to !== i) return withRow(bare, to, `${mark} ${text.trimStart()}`);
    return splice(bare, i, 0, mark);
  },
  'a second cursor': (rows, _s, pick) => {
    const i = cursorRow(rows);
    const to = (i + 1 + pick(rows.length - 1)) % rows.length;
    return withRow(rows, to, `${rows[i]?.[0]} ${rows[to]?.trimStart()}`);
  },
  'one character of the folder': (rows, s, pick) => {
    const i = s.path[pick(s.path.length)] ?? 0;
    const row = rows[i] ?? '';
    const from = s.program === 'codex' ? 2 : 0;
    const at = from + pick(row.length - from);
    return withRow(rows, i, put(row, at, row[at] === 'x' ? 'y' : 'x', 1));
  },
  'a blank more in the folder': (rows, s, pick) => {
    const i = s.path[pick(s.path.length)] ?? 0;
    const row = rows[i] ?? '';
    const edited = withRow(rows, i, put(row, pick(row.length + 1), ' '));
    // The blank that the row break had dropped: still this folder.
    return readsAsFolder(s, edited) ? null : edited;
  },
  'a blank less in the folder': (rows, s, pick) => {
    const from = s.program === 'codex' ? 2 : 0;
    const holes = s.path.flatMap((i) =>
      [...(rows[i] ?? '').matchAll(/ /g)].filter((m) => m.index >= from).map((m) => [i, m.index])
    );
    const [i, at] = holes[pick(holes.length || 1)] ?? [];
    return i === undefined || at === undefined
      ? null
      : withRow(rows, i, put(rows[i] ?? '', at, '', 1));
  },
  'one character of a sentence': (rows, s, pick) => {
    const fixed = rows.flatMap((r, i) => (r.trim() && !s.path.includes(i) ? [i] : []));
    // The status line may say anything.
    if (rows.at(-2)?.includes('Gemini')) fixed.pop();
    const i = fixed[pick(fixed.length)] ?? 0;
    const row = rows[i] ?? '';
    const at = pick(row.length);
    return withRow(rows, i, put(row, at, row[at] === 'x' ? 'y' : 'x', 1));
  },
  'two rows change places': (rows, _s, pick) => {
    const [a, b] = [pick(rows.length), pick(rows.length)];
    return withRow(withRow(rows, a, rows[b] ?? ''), b, rows[a] ?? '');
  },
  'a row less': (rows, _s, pick) => splice(rows, pick(rows.length), 1),
  'something else in the place of the status line': (rows, s, pick) => {
    const lines = [
      'Run this command?',
      'Grant requested permission?',
      'Run this command? · yes',
      'auto',
      ...['>', '›', '❯', '▶', '→', '➜', '●', '-'].map((mark) => `${mark} No, exit · high`),
      'auto · → No, exit',
      'auto ·  · high',
    ];
    const line = `${' '.repeat(pick(30))}${lines[pick(lines.length)]}`;
    const last = rows.length - 2;
    return s.program === 'agy' && rows[last]?.includes('Gemini')
      ? withRow(rows, last, line)
      : splice(rows, last + 1, 0, line);
  },
  'the folder only in the status line': (rows, s, pick) => {
    const row = s.path[0] ?? 0;
    const other = [`${s.cwd}x`, s.cwd.replaceAll(' ', ''), s.cwd.slice(0, -1), ''][pick(4)] ?? '';
    if (other === s.cwd) return null;
    const body = splice(rows, row, s.path.length, s.program === 'codex' ? `  ${other}` : other);
    const last = body.reduce((at, r, i) => (r.trim() ? i : at), 0);
    const status = `          auto · in ${s.cwd}`;
    return body[last]?.includes('Gemini')
      ? withRow(body, last, status)
      : splice(body, last + 1, 0, status);
  },
};

let root = '';
let home = '';
let main = '';
let folders: string[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2118s-')));
  home = join(root, 'home');
  main = join(root, 'main');
  mkdirSync(join(home, 'below'), { recursive: true });
  mkdirSync(main);
  folders = [
    'ab',
    'a b',
    'my folder/two  blanks/end',
    'this-is-a-deliberately-long-directory-name-for-path-wrapping/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/a3',
    'a folder with words that wrap at blanks/and one more of them/x y z',
    '한글 폴더/작업 공간',
    '한글 폴더'.normalize('NFD'),
    'a > b/› 1. c',
  ].map((name) => join(root, name));
  for (const f of folders) mkdirSync(f, { recursive: true });
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

interface Case {
  s: Screen;
  rows: string[];
}
const accepts = (screens: Case[]): boolean[] =>
  judge(screens).map((said, i) => said === `answer trust ${screens[i]?.s.root}`);

/** What agy-dialog.py prints for each screen, all judged by one process. */
function judge(screens: Case[]): string[] {
  const cases = screens.map(({ s, rows }) => ({
    program: s.program,
    cwd: s.cwd,
    root: s.root,
    screen: rows.join('\n'),
  }));
  const p = Bun.spawnSync(['python3', '-I', '-B', '-c', DRIVER, join(SCRIPTS, 'agy-dialog.py')], {
    stdin: Buffer.from(JSON.stringify(cases)),
    env: { ...process.env, HOME: home },
  });
  if (p.exitCode !== 0) throw new Error(p.stderr.toString());
  return JSON.parse(p.stdout.toString());
}

/** Two blanks at a row break cannot be told from one: left to a person, so not listed here. */
const allScreens = (): Screen[] =>
  folders
    .flatMap((f) => [
      ...[200, 60, 40, 20].map((w) => agyScreen(f, w)),
      ...[200, 60, 40, 20].map((w) => agyScreen(f, w, HINTS_167)),
      ...[200, 60, 40].map((w) => codexScreen(f, f, w)),
      codexScreen(f, main, 200),
      codexScreen(f, main, 40),
    ])
    .filter((s) => s.path.length === 1 || !s.cwd.includes('  '));

test('the renderer gives the recorded rows', () => {
  const S = '/private/tmp/claude-501/s/010062052859/scratchpad';
  // agy-narrow60-long-a3, agy-narrow40-n1 and agy-narrow20-n2 (.dialog.read.txt).
  const long = `${S}/trust.umi678/repos/long/this-is-a-deliberately-long-directory-name-for-path-wrapping-check-aaaaaaaa/${'b'.repeat(41)}/a3`;
  expect(agyScreen(long, 60).rows).toEqual([
    'Accessing workspace:',
    '',
    '/private/tmp/claude-',
    '501/s/010062052859/scratchpad/trust.umi678/repos/long/this-',
    'is-a-deliberately-long-directory-name-for-path-wrapping-',
    `check-aaaaaaaa/${'b'.repeat(41)}/a3`,
    '',
    'Do you trust the contents of this project?',
    '',
    'Antigravity CLI requires permission to read, edit, and',
    'execute files here.',
    '',
    '> Yes, I trust this folder',
    '  No, exit',
    '',
    '  ↑/↓ Navigate · enter Confirm',
    '                                   auto · Gemini Neon · high',
    '',
  ]);
  expect(agyScreen(`${S}/trust.umi678/repos/n1`, 40).rows).toEqual([
    'Accessing workspace:',
    '',
    '/private/tmp/claude-',
    '501/s/010062052859/scratchpad/trust.umi6',
    '78/repos/n1',
    '',
    'Do you trust the contents of this',
    'project?',
    '',
    'Antigravity CLI requires permission to',
    'read, edit, and execute files here.',
    '',
    '> Yes, I trust this folder',
    '  No, exit',
    '',
    '  ↑/↓ Navigate · enter Confirm',
    '               auto · Gemini Neon · high',
    '',
  ]);
  expect(agyScreen(`${S}/trust.umi678/repos/n2`, 20).rows).toEqual([
    'Accessing workspace:',
    '',
    '/private/tmp/claude-',
    '501/s/010062052859/s',
    'cratchpad/trust.umi6',
    '78/repos/n2',
    '',
    'Do you trust the',
    'contents of this',
    'project?',
    '',
    'Antigravity CLI',
    'requires permission',
    'to read, edit, and',
    'execute files here.',
    '',
    '> Yes, I trust this',
    'folder',
    '  No, exit',
    '',
    '  ↑/↓ Navigate',
    '  enter Confirm',
    '',
  ]);
  // cx/raw/wt.read.txt: codex 0.180.0 in a linked worktree, 200 columns.
  expect(codexScreen(`${S}/h/cx/c1-wt`, `${S}/h/cx/c1`, 200).rows).toEqual([
    '',
    '  Folder access',
    `  ${S}/h/cx/c1-wt`,
    '',
    '  Note: You’re in a subdirectory of a Git project. Trusting will apply to the repository root:',
    `  ${S}/h/cx/c1`,
    '',
    '  Trust this folder? Codex can read, edit, and run files here, subject to your permission settings. Folder settings can run code automatically, even without a model request. Continue only if you',
    '  trust these files. Your trust decision will be saved.',
    '',
    '› 1. Trust and continue',
    '  2. Back to Agent Command Center',
    '',
    '  enter continue · esc back · ⌃c quit',
    '',
  ]);
});

test('the renderer gives the recorded rows of agy 1.6.7', () => {
  const file = '../../fixtures/herdr/agy-1.6.7-trust-dialog.json';
  const recorded = JSON.parse(readFileSync(join(import.meta.dir, file), 'utf8'));
  const wide = { cols: 200, cwd: '@CWD@', screen: recorded.screen };
  for (const { cols, cwd, screen } of [wide, ...recorded.narrow]) {
    expect(agyScreen(cwd, cols, HINTS_167).rows).toEqual([...screen, '']);
  }
});

describe('screens a person would tell apart', () => {
  const edit = (s: Screen, from: string, to: string): Case => {
    const text = s.rows.join('\n');
    if (!text.includes(from)) throw new Error(`the screen does not hold ${from}`);
    return { s, rows: text.replace(from, to).split('\n') };
  };
  const status = (s: Screen, line: string): Case => ({
    s,
    rows: withRow(s.rows, s.rows.length - 2, line),
  });
  /** The screen for `cwd`, with the dialog of another folder on it. */
  const naming = (s: Screen, other: string): Case => edit(s, s.cwd, other);

  const NOT_AGY = /^reject the screen is not exactly agy's folder-trust dialog for/;
  const NOT_CODEX = /^reject the screen is not exactly codex's folder-trust dialog for/;
  const HINTS = /^reject the screen does not end with the key hints/;
  const YES = /^answer trust /;
  const hint = 'enter continue · esc back · ⌃c quit';
  const [ab, aSpaceB, long] = [0, 1, 4].map((i) => () => folders[i] ?? '') as [Path, Path, Path];
  type Path = () => string;
  const agy = (cwd = ab()) => agyScreen(cwd, 200);
  const agy167 = (cwd = ab()) => agyScreen(cwd, 200, HINTS_167);
  const codex = (cwd = ab(), trusts = cwd) => codexScreen(cwd, trusts, 200);
  const plain = (s: Screen): Case => ({ s, rows: s.rows });

  const cases: Array<[string, () => Case, RegExp]> = [
    ['agy: 60 columns', () => plain(agyScreen(long(), 60)), YES],
    ['agy: 40 columns', () => plain(agyScreen(long(), 40)), YES],
    ['agy: 20 columns', () => plain(agyScreen(ab(), 20)), YES],
    ['agy: a wrapped folder with blanks (N-5)', () => plain(agyScreen(long(), 35)), YES],
    ['agy: another status line', () => status(agy(), '   plan · Gemini 5 (Low)'), YES],
    ['agy: no status line yet', () => ({ s: agy(), rows: agy().rows.slice(0, -2) }), YES],
    ['agy 1.6.7: 200 columns', () => plain(agy167()), YES],
    ['agy 1.6.7: 20 columns', () => plain(agyScreen(long(), 20, HINTS_167)), YES],
    ['agy 1.6.7: no mode yet', () => status(agy167(), '        Gemini Neon · high'), YES],
    ['agy 1.6.7: another folder', () => naming(agy167(), main), NOT_AGY],
    [
      'agy 1.6.7: the cursor on No',
      () => edit(agy167(), '> Yes, I trust this folder\n  No', '  Yes, I trust this folder\n> No'),
      NOT_AGY,
    ],
    [
      'agy 1.6.7: two lines below',
      () => ({ s: agy167(), rows: [...agy167().rows.slice(0, -1), 'another line', ''] }),
      HINTS,
    ],
    ['agy 1.6.7: one more key hint', () => edit(agy167(), 'confirm', 'confirm · esc back'), HINTS],
    ['agy: hints of two versions', () => edit(agy167(), 'confirm', 'Confirm'), HINTS],
    ['agy: hints in capitals', () => edit(agy167(), 'enter confirm', 'ENTER CONFIRM'), HINTS],
    ['agy: ~ for $HOME', () => naming(agy(join(home, 'below')), '~/below'), YES],
    ['codex: narrow', () => plain(codexScreen(ab(), ab(), 40)), YES],
    [
      'codex: a wrapped folder with blanks (N-5)',
      () => plain(codexScreen(long(), long(), 40)),
      YES,
    ],
    ['codex: Linux', () => edit(codex(), hint, 'enter continue · esc back · ^c quit'), YES],
    [
      'codex: Quit',
      () => {
        const back = `2. Back to Agent Command Center\n\n  ${hint}`;
        return edit(codex(), back, '2. Quit\n\n  enter continue · esc quit');
      },
      YES,
    ],
    ['agy: another question', () => edit(agy(), 'contents of this project', 'whole disk'), NOT_AGY],
    ['agy: text above', () => ({ s: agy(), rows: ['Run this command?', ...agy().rows] }), NOT_AGY],
    [
      'agy: two lines below',
      () => ({ s: agy(), rows: [...agy().rows.slice(0, -1), 'another line', ''] }),
      HINTS,
    ],
    ['agy: not printable', () => status(agy(), ' auto · \u00a0x'), /^reject .*not printable/],
    [
      'agy: the cursor at the end of the row above (N-1)',
      () => edit(agy(), 'here.\n\n> Yes', 'here. >\n\n  Yes'),
      NOT_AGY,
    ],
    ['agy: a fraction in the status line', () => status(agy(), ' auto · ½ X'), HINTS],
    ['agy: a Roman numeral in the status line', () => status(agy(), ' Ⅳ · X'), HINTS],
    ['agy: a superscript in the status line', () => status(agy(), ' auto · ²'), HINTS],
    ['agy: a cursor in the status line', () => status(agy(), '> 3. Run it'), HINTS],
    ['agy: another folder', () => naming(agy(), main), NOT_AGY],
    ['agy: a symlinked spelling', () => naming(agy(), join(root, 'alias')), NOT_AGY],
    ['agy: a blank more in the folder (N-1)', () => naming(agy(), aSpaceB()), NOT_AGY],
    ['agy: a blank less in the folder (N-1)', () => naming(agy(aSpaceB()), ab()), NOT_AGY],
    [
      'agy: a blank less, the right folder in the status line (N-1)',
      () => {
        const s = agy(aSpaceB());
        return status({ ...s, rows: naming(s, ab()).rows }, `  auto · in ${aSpaceB()}`);
      },
      NOT_AGY,
    ],
    ['codex: another folder', () => naming(codex(), main), NOT_CODEX],
    ['codex: a blank more in the folder (N-1)', () => naming(codex(), aSpaceB()), NOT_CODEX],
    [
      'codex: another repository root',
      () => edit(codex(aSpaceB(), ab()), `root:\n  ${ab()}`, `root:\n  ${main}`),
      NOT_CODEX,
    ],
    [
      'codex: no note about the main checkout',
      () => ({ s: codex(aSpaceB(), ab()), rows: codex(aSpaceB()).rows }),
      NOT_CODEX,
    ],
    [
      'codex: a folder saved as untrusted',
      () => edit(codex(), 'Trust and continue', 'Open restricted'),
      NOT_CODEX,
    ],
  ];
  let said: string[] | undefined;
  for (const [i, [name, , why]] of cases.entries()) {
    test(name, () => {
      said ??= judge(cases.map(([, make]) => make()));
      expect(said[i]).toMatch(why);
    });
  }
});

describe('marks of one letter on both sides of a row break', () => {
  // NFD puts the dot below (U+0323) before the acute (U+0301), whatever a terminal shows.
  const DOT = '\u0323';
  const ACUTE = '\u0301';
  const DIAERESIS = '\u0308';
  const splits = (name: string, ...rows: string[]): Case[] => {
    const cwd = join(root, name);
    mkdirSync(cwd, { recursive: true });
    return [agyScreen(cwd, 200), codexScreen(cwd, cwd, 200)].map((s) => {
      const [first = '', ...rest] = rows;
      const shownRows = [join(root, first), ...rest];
      const indent = s.program === 'codex' ? '  ' : '';
      return { s, rows: splice(s.rows, 2, 1, ...shownRows.map((r) => indent + r)) };
    });
  };
  const name = `a${DOT}${ACUTE}z`;

  test('accepted: the joined rows are this folder after normalising', () => {
    const same = [
      splits(name, `a${ACUTE}`, `${DOT}z`),
      splits(name, 'a', `${ACUTE}${DOT}z`),
      splits(name, 'a', ACUTE, DOT, 'z'),
      splits(name, `\u00e1`, `${DOT}z`), // the acute composed with its letter
      splits(`b ${name}`, 'b', `a${ACUTE}`, `${DOT}z`), // a dropped blank before it
    ].flat();
    expect(accepts(same)).toEqual(Array(same.length).fill(true));
  });

  test('refused: a mark more, less, other or in another order that counts', () => {
    const other = [
      splits(name, `a${ACUTE}`, 'z'),
      splits(name, `a${ACUTE}`, `${ACUTE}z`),
      splits(name, `a${ACUTE}`, `${DOT}${DOT}z`),
      splits(name, `a${ACUTE}`, DOT, `z${DOT}`),
      splits(name, `a${ACUTE}`, `${DOT}`),
      splits(name, `a${ACUTE} `, `${DOT}z`),
      // Two marks above: their order is part of the letter.
      splits(`a${DIAERESIS}${ACUTE}z`, `a${ACUTE}`, `${DIAERESIS}z`),
      // The blank of the folder is not a row break inside a letter.
      splits(`a ${DOT}z`, `a${DOT}`, 'z'),
    ].flat();
    expect(accepts(other)).toEqual(Array(other.length).fill(false));
  });
});

describe('one edit of a recorded dialog', () => {
  test('every unedited screen is accepted: widths, blanks, wrapped blanks, Korean names', () => {
    const screens = allScreens();
    const got = accepts(screens.map((s) => ({ s, rows: s.rows })));
    const refused = screens.filter((_, i) => !got[i]).map((s) => s.rows.join('\n'));
    expect(refused).toEqual([]);
  }, 60_000);

  test('accepted: any status line of that form, and a row break inside a decomposed syllable', () => {
    const s = agyScreen(folders[0] ?? '', 200);
    const lines = ['plan · Gemini 5 (Low)', 'auto · x', '      1 · 2 · 3 · 4', '자동 · 모델'];
    const rows = lines.map((line) => ({ s, rows: withRow(s.rows, s.rows.length - 2, line) }));
    const nfd = folders.find((f) => f !== f.normalize('NFC')) ?? '';
    const at = nfd.length - 1; // before the last jamo
    const split = [agyScreen(nfd, 200), codexScreen(nfd, nfd, 200)].map((d) => {
      const indent = d.program === 'codex' ? '  ' : '';
      const parts = [nfd.slice(0, at), nfd.slice(at)].map((part) => indent + part);
      return { s: d, rows: splice(d.rows, 2, 1, ...parts) };
    });
    expect(accepts([...rows, ...split])).toEqual(Array(rows.length + 2).fill(true));
  });

  for (const [name, edit] of Object.entries(EDITS)) {
    test(`refused: ${name} (seed ${SEED})`, () => {
      const pick = random(SEED);
      const edited = allScreens().flatMap((s) =>
        Array.from({ length: EDITS_PER_SCREEN }, () => ({ s, rows: edit(s.rows, s, pick) }))
      );
      // An edit that leaves the same dialog (two equal rows swapped, a blank row or the
      // status line gone) proves nothing.
      const status = /\n[^\n]*Gemini[^\n]*$/;
      const other = edited.flatMap(({ s, rows }) =>
        rows && shown(s, rows).replace(status, '') !== shown(s, s.rows).replace(status, '')
          ? [{ s, rows }]
          : []
      );
      expect(other.length).toBeGreaterThan(300);
      const got = accepts(other);
      const wrong = other.filter((_, i) => got[i]).map(({ rows }) => rows.join('\n'));
      expect(wrong.slice(0, 3)).toEqual([]);
    }, 60_000);
  }
});
