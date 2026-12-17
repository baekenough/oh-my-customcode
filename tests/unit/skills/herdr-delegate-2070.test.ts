import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildFakeAgy, installFakeAgy, startFakeAgy } from '../../helpers/fake-agy.js';

// ---------------------------------------------------------------------------
// herdr-delegate agy-dialog.py regressions for issue #2070 (residual items of
// the v2.0.38 security review). Every case pipes a screen fixture into
// `python3 -I agy-dialog.py` with PATH limited to python3's directory and
// /usr/bin:/bin, HOME set to a missing directory inside a mktemp root and the
// process cwd set to that root. hc, agy and the real ~/.gemini are never used.
// Every answer needs the pinned agy running in the terminal (#2087 identity):
// a compiled fake agy (tests/helpers/fake-agy.ts) in its own temp directory.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const DIALOG = join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts/agy-dialog.py');
const PYTHON3 = Bun.which('python3');
const PY = PYTHON3 ?? 'python3';
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;

let root = '';
let cwdDir = '';
let agyRoot = '';
let pinnedAgy = '';

beforeAll(() => {
  agyRoot = realpathSync(mkdtempSync(join(tmpdir(), 'hd-2070-agy-')));
  pinnedAgy = installFakeAgy(
    buildFakeAgy(agyRoot),
    join(agyRoot, 'bin'),
    join(agyRoot, 'calls.log')
  );
  root = realpathSync(mkdtempSync(join(tmpdir(), 'hd-2070-')));
  cwdDir = join(root, 'work');
  mkdirSync(join(cwdDir, 'src'), { recursive: true });
  writeFileSync(join(root, 'plain-file'), 'x');
  symlinkSync(cwdDir, join(root, 'work-link'));
});

afterAll(() => {
  for (const d of [root, agyRoot]) {
    if (d) {
      rmSync(d, { recursive: true, force: true });
    }
  }
});

/** Run agy-dialog.py on a screen; `cwd` null passes no --cwd at all. */
function dialog(screen: string, opts: { persist?: boolean; cwd?: string | null } = {}): string {
  const cwd = opts.cwd === undefined ? cwdDir : opts.cwd;
  const agy = startFakeAgy(pinnedAgy);
  const identity = ['--agy-bin', pinnedAgy, '--agy-pid', String(agy.pid), '--agy-argv0', 'agy'];
  const args = [
    ...(opts.persist ? ['--persist'] : []),
    ...(cwd === null ? [] : ['--cwd', cwd]),
    ...identity,
  ];
  try {
    const p = Bun.spawnSync([PY, '-I', DIALOG, ...args], {
      cwd: root,
      stdin: Buffer.from(screen),
      env: { PATH: BASE_PATH, PYTHONDONTWRITEBYTECODE: '1', HOME: join(root, 'no-home') },
    });
    return p.stdout.toString().trim();
  } finally {
    agy.stop();
  }
}

const PERSIST3 = (tool: string) =>
  `Yes, and always allow 'tool:${tool}' (Persist to settings.json)`;

/** The tool dialog layout of herdr-delegate.test.ts, as a list of lines. */
function toolLines(tool = 'update_steps', third = PERSIST3(tool)): string[] {
  return [
    '╭────────────────────────────╮',
    '│ Grant requested permission?',
    `│ tool:${tool}`,
    '│ › 1. Yes',
    "│   2. Yes, and don't ask again for this conversation",
    `│   3. ${third}`,
    '│   4. No',
    '╰────────────────────────────╯',
  ];
}

const screen = (ls: string[]) => ls.join('\n');
const ANSWER_1 = 'answer 1 tool update_steps';

describe.skipIf(!PYTHON3)('herdr-delegate agy-dialog.py (#2070)', () => {
  test('baseline: the boxed tool dialog is answered (option 3 only with --persist)', () => {
    expect(dialog(screen(toolLines()))).toBe(ANSWER_1);
    expect(dialog(screen(toolLines()), { persist: true })).toBe('answer 3 tool update_steps');
    expect(dialog(`${screen(toolLines())}\n\n`)).toBe(ANSWER_1);
    expect(dialog(`some agent output\n\n${screen(toolLines())}\n`)).toBe(ANSWER_1);
    expect(dialog(screen(toolLines()).replaceAll('\n', '\r\n'))).toBe(ANSWER_1);
  });

  describe('item 1: the header opens the box and the box closes after the options', () => {
    const notTop = /^reject the line above 'Grant requested permission\?' is not the top border/;
    const notClosed = /^reject the box does not close right after the option block/;

    test('text inside the box above the header is refused (issue repro)', () => {
      const ls = toolLines();
      ls.splice(1, 0, '│ Allow edit to /etc/hosts?');
      expect(dialog(screen(ls))).toMatch(notTop);
    });

    test.each([
      ['a blank line', ''],
      ['a side-border-only line', '│'],
      ['a dash rule', '──────────'],
      ['an ASCII border', '+----------+'],
      ['a titled top border', '╭─ Allow edit to /etc/hosts? ─╮'],
      ['a top border with a missing corner', '╭─────────'],
      ['a bottom border', '╰────────────────────────────╯'],
    ])('the line above the header is %s, not a top border: refused', (_label, above) => {
      const ls = toolLines();
      ls[0] = above;
      expect(dialog(screen(ls))).toMatch(notTop);
    });

    test('a header on the first screen line (no line above it) is refused', () => {
      expect(dialog(screen(toolLines().slice(1)))).toMatch(notTop);
    });

    test.each([
      ['the screen ends after the options', (ls: string[]) => ls.slice(0, -1)],
      ['a blank line before the bottom border', (ls: string[]) => [...ls.slice(0, -1), '', ls[7]]],
      [
        'a side-border line before the bottom border',
        (ls: string[]) => [...ls.slice(0, -1), '│', ls[7]],
      ],
      [
        'a dash rule instead of the bottom border',
        (ls: string[]) => [...ls.slice(0, -1), '──────────'],
      ],
      ['a top border instead of the bottom border', (ls: string[]) => [...ls.slice(0, -1), ls[0]]],
    ])('%s: refused', (_label, edit) => {
      expect(dialog(screen(edit(toolLines())))).toMatch(notClosed);
    });

    test('indented borders and trailing blank or border lines are still accepted', () => {
      const ls = toolLines().map((l) => `  ${l}`);
      expect(dialog(screen([...ls, '', '──────', '']))).toBe(ANSWER_1);
    });
  });

  describe('item 2: an unusable --cwd refuses every answer', () => {
    const bad = /^reject the delegation cwd is not an existing absolute directory/;

    test.each([
      ['empty', ''],
      ['relative "."', '.'],
      ['relative "work"', 'work'],
      ['a missing absolute path', '/nonexistent-hd-2070/dir'],
      ['an absolute path to a file', 'FILE'],
    ])('--cwd %s: refused', (_label, value) => {
      const cwd = value === 'FILE' ? join(root, 'plain-file') : value;
      expect(dialog(screen(toolLines()), { cwd })).toMatch(bad);
      expect(dialog(screen(toolLines()), { cwd, persist: true })).toMatch(bad);
    });

    test('an existing absolute --cwd (also through a symlink) still answers', () => {
      expect(dialog(screen(toolLines()), { cwd: cwdDir })).toBe(ANSWER_1);
      expect(dialog(screen(toolLines()), { cwd: join(root, 'work-link') })).toBe(ANSWER_1);
    });

    test('no --cwd at all: refused (fail closed since #2073e)', () => {
      expect(dialog(screen(toolLines()), { cwd: null })).toMatch(/^reject no --cwd/);
      expect(dialog(screen(toolLines()), { cwd: null, persist: true })).toMatch(/^reject no --cwd/);
    });
  });

  describe('item 3: option 3 must be exactly the persist option for that tool', () => {
    test.each([
      [
        "Yes, and always allow 'tool:update_steps' and 'tool:run_command' (Persist to settings.json)",
      ],
      ["Yes, and always allow 'tool:*' or 'tool:update_steps' (Persist to settings.json)"],
      ["Yes, and always allow 'tool:update_steps' (Persist to settings.json) for every tool"],
      ["Yes, always allow 'tool:update_steps' (Persist to settings.json)"],
    ])('option 3 %p is not answered with option 3 (option 1 instead)', (third) => {
      expect(dialog(screen(toolLines('update_steps', third)), { persist: true })).toBe(ANSWER_1);
    });
  });

  describe('review L2: the box is checked by structure, not only by its two borders', () => {
    const notInside =
      /^reject a dialog line does not start with the side border │ at the box's left column/;
    const misaligned = /^reject the top and bottom borders differ in column or width/;
    const nested = /^reject a dialog line holds more than the box's side borders and its text/;
    const badRight = /^reject a dialog line ends with │ that is not at the box's right column/;
    const someRight = /^reject only some dialog lines end with the box's right border/;

    /** A box of `width` columns at `indent`, with right side borders when `right`. */
    function framed(body: string[], width: number, indent = '', right = true): string[] {
      return [
        `${indent}╭${'─'.repeat(width - 2)}╮`,
        ...body.map((b) => `${indent}│ ${right ? `${b.padEnd(width - 4)} │` : b}`),
        `${indent}╰${'─'.repeat(width - 2)}╯`,
      ];
    }
    const BODY = ['Grant requested permission?', 'tool:read_file', '› 1. Yes', '  2. No'];

    test('a fake side-border-less box inside a side-border-less dialog is refused (review repro)', () => {
      const ls = [
        'Allow edit to /etc/hosts?',
        '<model text>',
        '╭──────╮',
        'Grant requested permission?',
        'tool:read_file',
        '› 1. Yes',
        '  2. No',
        '╰──────╯',
      ];
      expect(dialog(screen(ls))).toMatch(notInside);
    });

    test('variant: only the header lacks the side border: refused', () => {
      const ls = toolLines();
      ls[1] = 'Grant requested permission?';
      expect(dialog(screen(ls))).toMatch(notInside);
    });

    test('variant: inner lines indented past the box border column: refused', () => {
      const ls = toolLines().map((l, i) => (i === 0 || i === 7 ? l : `  ${l}`));
      expect(dialog(screen(ls))).toMatch(notInside);
    });

    test('variant: a box nested inside an outer side border: refused', () => {
      const ls = toolLines().map((l, i) => (i === 0 || i === 7 ? l : `│ ${l}`));
      expect(dialog(screen(ls))).toMatch(nested);
    });

    test.each([
      [
        'a bottom border two columns to the right',
        (ls: string[]) => [...ls.slice(0, -1), `  ${ls[7]}`],
      ],
      ['a narrower bottom border', (ls: string[]) => [...ls.slice(0, -1), `╰${'─'.repeat(10)}╯`]],
      ['a wider bottom border', (ls: string[]) => [...ls.slice(0, -1), `╰${'─'.repeat(40)}╯`]],
      [
        'a tab instead of spaces before the bottom border',
        (ls: string[]) => [...ls.slice(0, -1), `\t${ls[7]}`],
      ],
    ])('%s: refused', (_label, edit) => {
      expect(dialog(screen(edit(toolLines())))).toMatch(misaligned);
    });

    test('a box with right side borders at its right column is accepted', () => {
      expect(dialog(screen(framed(BODY, 34)))).toBe('answer 1 tool read_file');
      expect(dialog(screen(framed(BODY, 34, '   ')))).toBe('answer 1 tool read_file');
    });

    test('a right border off the right column, or on only some lines, is refused', () => {
      const off = framed(BODY, 34);
      off[2] = `${off[2]} │`;
      expect(dialog(screen(off))).toMatch(badRight);
      const some = framed(BODY, 34);
      some[2] = '│ tool:read_file';
      expect(dialog(screen(some))).toMatch(someRight);
    });
  });

  describe('review L3: option 1 must be exactly "Yes"', () => {
    const notYes = /^reject option 1 is not exactly 'Yes'/;

    test.each([
      ['Yes, allow all tools'],
      ['Yes, allow tool:update_steps and every other tool'],
      ['Yes!'],
      ['Yes (once)'],
      ['Yesterday'],
      ['No'],
    ])('option 1 %p is refused', (first) => {
      const ls = toolLines();
      ls[3] = `│ › 1. ${first}`;
      expect(dialog(screen(ls))).toMatch(notYes);
      expect(dialog(screen(ls), { persist: true })).toMatch(notYes);
    });
  });

  describe('item 4: only \\n (or \\r\\n) separates lines; other line breaks refuse the screen', () => {
    const reason = /^reject the screen contains a line break other than \\n or \\r\\n/;

    test.each([
      ['U+2028', ' '],
      ['U+2029', ' '],
      ['NEL U+0085', '\u0085'],
      ['VT', '\u000b'],
      ['FF', '\u000c'],
      ['FS', '\u001c'],
      ['GS', '\u001d'],
      ['RS', '\u001e'],
      ['a lone CR', '\r'],
    ])('%s used as a line break: refused', (_label, sep) => {
      const ls = toolLines();
      const text = `${ls.slice(0, 2).join('\n')}${sep}${ls.slice(2).join('\n')}`;
      expect(dialog(text)).toMatch(reason);
    });

    test('U+2028 elsewhere on the screen (agent output above the dialog) is refused too', () => {
      expect(dialog(`note more\n\n${screen(toolLines())}`)).toMatch(reason);
    });
  });
});
