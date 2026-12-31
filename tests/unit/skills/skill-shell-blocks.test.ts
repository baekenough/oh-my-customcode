/**
 * Shell commands and document structure of the skills (#2148).
 *
 * Every rule stands for a defect that the skill research reproduced: a command that fails on macOS
 * or in zsh, that hides its own error or cuts its result, or a document whose structure misleads
 * the reader. The ids (K…, L…, E…, F…) are those of the issue.
 *
 * Only the `.claude/` tree is read. verify-template-sync.sh compares the copies in `templates/`.
 */
import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const REPO = resolve(import.meta.dir, '../../..');
const SKILLS = '.claude/skills';

/** `fence` and `script` are commands to run; `inline` is a code span in a sentence or a table. */
type Origin = 'fence' | 'script' | 'inline';

interface Command {
  text: string;
  origin: Origin;
}

interface Finding {
  rule: string;
  file: string;
  detail: string;
}

const DETAIL_LENGTH = 70;
const SHELLS = new Set(['bash', 'sh', 'shell', 'zsh']);

const detailOf = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, DETAIL_LENGTH).trim();

const skill = (name: string, file = 'SKILL.md'): string => `${SKILLS}/${name}/${file}`;

interface FenceLine {
  text: string;
  /** Language of the open code block, or undefined outside of code blocks. */
  lang: string | undefined;
  /** True for the line that opens or closes a block. */
  marker: boolean;
}

/** Marks the lines of a Markdown text that are inside a code block, by the CommonMark fence rules. */
function scanFences(text: string): { lines: FenceLine[]; openAtEnd: boolean } {
  let fence: { mark: string; lang: string } | undefined;
  const lines = text.split('\n').map((line): FenceLine => {
    const match = line.match(/^\s*(`{3,}|~{3,})([^`]*)$/);
    if (match && !fence) {
      fence = { mark: match[1], lang: match[2].trim().split(/\s/)[0].toLowerCase() };
      return { text: line, lang: fence.lang, marker: true };
    }
    if (match && fence && match[2].trim() === '' && match[1].startsWith(fence.mark)) {
      const { lang } = fence;
      fence = undefined;
      return { text: line, lang, marker: true };
    }
    return { text: line, lang: fence?.lang, marker: false };
  });
  return { lines, openAtEnd: fence !== undefined };
}

/** Joins lines that end in a backslash and drops comment lines. */
function shellCommands(lines: string[], origin: Origin): Command[] {
  return lines
    .join('\n')
    .replace(/\\\n\s*/g, ' ')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .map((text) => ({ text, origin }));
}

/** Code spans of one line. `\|` is how a table cell writes a pipe. */
function codeSpans(line: string): Command[] {
  return [...line.matchAll(/(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)].map((match) => ({
    text: match[2].replaceAll('\\|', '|'),
    origin: 'inline',
  }));
}

/** All shell commands of a skill file: Markdown, a workflow file or a shell script. */
function commandsOf(file: string, text: string): Command[] {
  if (file.endsWith('.sh')) return shellCommands(text.split('\n'), 'script');
  if (/\.ya?ml$/.test(file)) {
    const lines = text.split('\n');
    const withoutSpans = lines.map((line) => line.replace(/`[^`]*`/g, ''));
    return [...shellCommands(withoutSpans, 'script'), ...lines.flatMap(codeSpans)];
  }
  if (!file.endsWith('.md')) return [];
  const { lines } = scanFences(text);
  const shell = lines.map((l) => (!l.marker && SHELLS.has(l.lang ?? '') ? l.text : ''));
  const prose = lines.filter((l) => l.lang === undefined);
  return [...shellCommands(shell, 'fence'), ...prose.flatMap((l) => codeSpans(l.text))];
}

const GH_LIST = /\bgh (issue|pr|label|run|release) list\b(.*)/;
const GH_WRITE =
  /\bgh (issue|pr|label|release|repo|workflow|run|secret|variable) (create|edit|close|reopen|comment|delete|merge|review|upload|transfer|rerun|set)\b/;

interface GrepCall {
  git: boolean;
  options: string;
  patterns: string[];
}

/** The grep calls of a command, each up to the next pipe or separator outside of quotes. */
function grepCalls(text: string): GrepCall[] {
  const quoted = /'[^']*'|"(?:\\.|[^"\\])*"/g;
  const call = /\b(git (?:-C \S+ )?)?grep\b((?:[^'"|;&]|'[^']*'|"(?:\\.|[^"\\])*")*)/g;
  return [...text.matchAll(call)].map((match) => ({
    git: match[1] !== undefined,
    options: match[2].replace(quoted, ''),
    patterns: match[2].match(quoted) ?? [],
  }));
}

const hasFlag = (options: string, flag: string): boolean =>
  new RegExp(`(^|\\s)-[a-zA-Z]*${flag}`).test(options);

interface CommandRule {
  id: string;
  test: (command: Command) => boolean;
}

const COMMAND_RULES: readonly CommandRule[] = [
  {
    // K2, K17, K18: gh returns 30 entries without --limit. A code span counts as a command when an
    // option has a value; `gh issue list` in a sentence is only the name of the command.
    id: 'gh-list-without-limit',
    test: ({ text, origin }) => {
      const args = text.match(GH_LIST)?.[2];
      if (args === undefined || /(--limit|\s-L)\b/.test(args)) return false;
      return origin !== 'inline' || /\s--[a-z-]+[ =](?!-)\S/.test(args);
    },
  },
  {
    // K36, R005 (#2104): the error of a write command must stay visible.
    id: 'gh-write-hides-error',
    test: ({ text }) => GH_WRITE.test(text) && /2>\s*\/dev\/null|\|\|\s*(true|:)(\s|$)/.test(text),
  },
  {
    // K4: macOS ships bash 3.2 as /bin/bash.
    id: 'needs-bash-4',
    test: ({ text }) =>
      /(^|[\s;&|(])(mapfile|readarray|coproc)\s/.test(text) ||
      /\b(declare|local|typeset) -[a-zA-Z]*A/.test(text) ||
      /\$\{\w+(\[[^\]]*\])?(\^{1,2}|,{1,2})/.test(text) ||
      /&>>|\bshopt -s globstar\b/.test(text),
  },
  {
    // K21: GNU grep has no \d in extended expressions. git grep -E knows no \b, \s or \w either.
    id: 'grep-e-class',
    test: ({ text }) =>
      grepCalls(text).some(
        ({ git, options, patterns }) =>
          hasFlag(options, 'E') && patterns.some((p) => (git ? /\\[bdsw]/ : /\\d/).test(p))
      ),
  },
  {
    // K23: in a bracket expression \n is a backslash and the letter n, so `n` never matches.
    id: 'grep-bracket-newline',
    test: ({ text }) =>
      grepCalls(text).some(
        ({ options, patterns }) =>
          !hasFlag(options, 'P') && patterns.some((p) => /\[\^?[^\]]*\\n[^\]]*\]/.test(p))
      ),
  },
  {
    // K21: zsh cancels the whole command when one glob matches nothing.
    id: 'ls-glob-hides-error',
    test: ({ text }) => /\bls\b[^|;&]*\*[^|;&]*2>\s*\/dev\/null/.test(text),
  },
  {
    // K20: an interactive shell may have rm as an alias of trash, which rejects -r and -f. Scripts
    // do not see aliases, and a code span may quote rm as an example.
    id: 'rm-with-options',
    test: ({ text, origin }) => origin === 'fence' && /(^|[\s;&|(])rm -/.test(text),
  },
  {
    // K13: `test && check || echo` also takes the last branch when the check itself fails.
    id: 'check-result-masked',
    test: ({ text }) =>
      /&&\s*(bash|sh|bun|bunx|node|npm|npx|python3?)\s[^|]*\|\|\s*(echo|printf|true|:)(\s|$)/.test(
        text
      ),
  },
];

interface TextFile {
  path: string;
  text: string;
  /** Package skills are not installed in other projects. */
  packaged: boolean;
}

interface LineRule {
  id: string;
  test: (line: string, file: TextFile) => boolean;
}

const LINE_RULES: readonly LineRule[] = [
  {
    // K16, E34, F10: an installed project has guides/ and .claude/, but no templates/. A table row
    // that starts with the path describes the copy and does not read it. A grep that searches the
    // copies as well stays correct without them.
    id: 'templates-path',
    test: (line, { path, packaged }) =>
      path.endsWith('.md') &&
      !packaged &&
      /(?<![\w/.-])templates\/(guides|workflows|\.claude)\//.test(line) &&
      !/^\| `templates\/|\bgrep\b/.test(line),
  },
  {
    // L8: nothing serves /skills/<name>; the target must be a relative path.
    id: 'root-absolute-link',
    test: (line, { path }) => path.endsWith('.md') && /\]\(\/(?!\/)/.test(line),
  },
  // F22: R006 names opus48 as a value that is never valid.
  { id: 'invalid-model-name', test: (line) => /\bopus48\b/.test(line) },
];

const ECOMODE_PERCENT = 80;

/**
 * E29, F22, B-43: R013 activates ecomode at 80% of the context window, and the skills give the same
 * value as the moment to use a token tool. The subject (context, ecomode, R013) stands on the line
 * itself or in the heading above it. The budgets that R013 sets per kind of task are other numbers.
 */
function wrongContextThresholds(text: string): string[] {
  const subject = /\b(context|ecomode|R013)|컨텍스트/i;
  let heading = '';
  return text.split('\n').filter((line) => {
    if (/^#+ /.test(line)) heading = line;
    if (/budget|예산/i.test(`${heading} ${line}`) || !subject.test(`${heading} ${line}`))
      return false;
    const percents = [
      ...line.matchAll(/(?:≥|≧|>=?|exceeds|above|over)\s*(\d+)\s?%/gi),
      ...line.matchAll(/(\d+)\s?%\s*(?:이상|초과|or more|or above)/gi),
    ];
    return percents.some((match) => Number(match[1]) !== ECOMODE_PERCENT);
  });
}

/**
 * K22: a section heading inside a code block. Blocks marked as Markdown, and blocks that begin with
 * a heading, are templates. In a block with another language `##` can be a comment.
 */
function headingsInCode(lines: FenceLine[]): string[] {
  const hits: string[] = [];
  let template = false;
  let first = false;
  for (const { text, lang, marker } of lines) {
    if (marker) {
      first = true;
      template = lang === 'markdown' || lang === 'md';
      continue;
    }
    if (lang === undefined || text.trim() === '') continue;
    const heading = (lang === '' ? /^#{2,6} \S/ : /^#{3,6} \S/).test(text);
    if (first && heading) template = true;
    first = false;
    if (heading && !template) hits.push(text);
  }
  return hits;
}

function structureFindings({ path, text }: TextFile): Finding[] {
  if (!path.endsWith('.md')) return [];
  const { lines, openAtEnd } = scanFences(text);
  const findings = headingsInCode(lines).map((line) => ({
    rule: 'heading-in-code-block',
    file: path,
    detail: detailOf(line),
  }));
  // E36: an odd number of fences turns the rest of the document into code.
  if (openAtEnd) findings.push({ rule: 'open-code-block', file: path, detail: 'end of file' });
  return findings;
}

function checkFile(file: TextFile): Finding[] {
  const commands = commandsOf(file.path, file.text);
  return [
    ...COMMAND_RULES.flatMap((rule) =>
      commands
        .filter(rule.test)
        .map(({ text }) => ({ rule: rule.id, file: file.path, detail: detailOf(text) }))
    ),
    ...LINE_RULES.flatMap((rule) =>
      file.text
        .split('\n')
        .filter((line) => rule.test(line, file))
        .map((line) => ({ rule: rule.id, file: file.path, detail: detailOf(line) }))
    ),
    ...wrongContextThresholds(file.text).map((line) => ({
      rule: 'context-threshold',
      file: file.path,
      detail: detailOf(line),
    })),
    ...structureFindings(file),
  ];
}

/** Text files of all skills, and the guides that repeat the wording of the token tool skills. */
function loadFiles(): TextFile[] {
  const files: TextFile[] = [];
  for (const base of [SKILLS, 'guides/token-efficiency']) {
    for (const entry of readdirSync(join(REPO, base), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(md|ya?ml|sh)$/.test(entry.name)) continue;
      const path = relative(REPO, join(entry.parentPath, entry.name));
      files.push({ path, text: readFileSync(join(REPO, path), 'utf8'), packaged: false });
    }
  }
  const packaged = files
    .filter((f) => f.path.endsWith('/SKILL.md') && /^scope: *package\s*$/m.test(f.text))
    .map((f) => f.path.replace(/SKILL\.md$/, ''));
  return files
    .map((f) => ({ ...f, packaged: packaged.some((dir) => f.path.startsWith(dir)) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

describe('shell blocks and structure of the skills (#2148)', () => {
  const files = loadFiles();

  test('reads all skill files', () => {
    expect(files.filter((f) => f.path.endsWith('/SKILL.md')).length).toBeGreaterThan(80);
    expect(files.some((f) => f.path.endsWith('.sh'))).toBe(true);
    expect(files.some((f) => f.path.endsWith('.yaml'))).toBe(true);
    expect(files.some((f) => f.packaged)).toBe(true);
  });

  test('have no defect', () => {
    expect(files.flatMap(checkFile)).toEqual([]);
  });
});

describe('rules on planted skill files', () => {
  /** Rule ids found in one file. The default is a Markdown file of an installed skill. */
  function rules(text: string, path = skill('planted'), packaged = false): string[] {
    return checkFile({ path, text, packaged }).map((f) => f.rule);
  }
  const bash = (...lines: string[]): string => ['```bash', ...lines, '```'].join('\n');
  const workflow = skill('planted', 'workflows/w.yaml');
  const script = skill('planted', 'run.sh');

  /** [rule, commands with the defect, commands without it], each checked in a bash block. */
  const COMMANDS: Array<[string, string[], string[]]> = [
    [
      'gh-list-without-limit',
      [
        'gh issue list --state open',
        'gh pr list',
        'gh label list | grep x',
        'gh issue list \\\n  --json number \\\n  | jq .',
      ],
      [
        'gh issue list --state open --limit 1000',
        'gh pr list -L 50',
        'gh issue list \\\n  --json number \\\n  --limit 1000 \\\n  | jq .',
        'gh issue view 5 --json title',
        '# gh issue list',
      ],
    ],
    [
      'gh-write-hides-error',
      [
        'gh label create a 2>/dev/null || true',
        'gh label create a --force 2>/dev/null',
        'gh issue close 5 || true',
        'gh issue comment 5 \\\n  --body x 2> /dev/null',
      ],
      [
        'gh label create a --force',
        'gh issue view 5 2>/dev/null',
        'gh issue create --title a || echo "FAILED"',
      ],
    ],
    [
      'needs-bash-4',
      [
        'mapfile -t files < <(ls)',
        'x | readarray -t a',
        'declare -A map',
        ['echo "$', '{name,,}"'].join(''),
        ['echo "$', '{name^^}"'].join(''),
        'run &>> log',
        'shopt -s globstar',
      ],
      [
        'while IFS= read -r f; do a+=("$f"); done < <(ls)',
        'declare -a list',
        ['echo "$', '{name%,}"'].join(''),
        'run >> log 2>&1',
        '# mapfile -t is not available',
      ],
    ],
    [
      'grep-e-class',
      [
        "git diff --stat | grep -E '^ \\d+ files'",
        'grep -rnE "a|\\d+" .',
        "git grep -nE '\\bword\\b'",
        "git -C dir grep -E '\\s'",
      ],
      [
        "grep -E '[0-9]+' f",
        "grep -P '\\d+' f",
        "grep -E 'x' f | python3 -c 're.compile(r\"\\d\")'",
        "git grep -nP '\\bword\\b'",
        "grep -E '\\bword' f",
      ],
    ],
    [
      'grep-bracket-newline',
      ["grep -E 'MUST[^\\n]{0,80}tmp' f", "grep -e 'a' -e '[^\\n]*b' f"],
      ["grep -E 'MUST.{0,80}tmp' f", "grep -P 'MUST[^\\n]*tmp' f", "sed 's/[^\\n]*//' f"],
    ],
    [
      'ls-glob-hides-error',
      ['ls .eslintrc* biome.json 2>/dev/null'],
      ['ls biome.json 2>/dev/null', "find . -maxdepth 1 -name '.eslintrc*' 2>/dev/null", 'ls *.md'],
    ],
    [
      'rm-with-options',
      ['rm -f "$d/marker"', 'd=$(dir) && rm -rf "$d"'],
      ['[ -e "$d/marker" ] && rm "$d/marker"', 'docker run --rm -it x', 'npm -v'],
    ],
    [
      'check-result-masked',
      ['[ -f a.sh ] && bash a.sh || echo "not found"', 'cd x && npm test || true'],
      [
        'if [ -f a.sh ]; then bash a.sh; else echo "not found"; fi',
        'test -f a && echo present || echo missing',
        'cd x && npm test || exit 1',
      ],
    ],
  ];

  for (const [rule, bad, good] of COMMANDS) {
    test(`${rule}: every planted form is found, clean forms are not`, () => {
      for (const command of bad) expect([command, rules(bash(command))]).toEqual([command, [rule]]);
      for (const command of good) expect([command, rules(bash(command))]).toEqual([command, []]);
    });
  }

  test('COMMANDS covers every command rule', () => {
    expect(COMMANDS.map(([rule]) => rule)).toEqual(COMMAND_RULES.map((rule) => rule.id));
  });

  test('reads commands in code spans, workflow files and scripts', () => {
    expect(rules('- Run: `gh issue list --label a`')).toEqual(['gh-list-without-limit']);
    expect(rules("| a | `grep -E '(a\\|b)[^\\n]' f` |")).toEqual(['grep-bracket-newline']);
    expect(rules('  run: gh label create a 2>/dev/null\n', workflow)).toEqual([
      'gh-write-hides-error',
    ]);
    expect(rules('#!/bin/bash\nmapfile -t a < b\n', script)).toEqual(['needs-bash-4']);
  });

  test('leaves command names in prose, quoted examples and other languages alone', () => {
    expect(rules('Field names come from `gh pr list --json`; see `gh issue list`.')).toEqual([]);
    expect(rules('Never run `rm -rf /`.')).toEqual([]);
    expect(rules('#!/bin/bash\nrm -rf "$WORK_DIR"\n', script)).toEqual([]);
    expect(rules('```dockerfile\nRUN rm -rf /var/lib\n```')).toEqual([]);
  });

  test('templates-path', () => {
    for (const line of [
      'see templates/guides/x/',
      'copy templates/.claude/skills/a',
      'Glob("templates/workflows/*.yaml")',
    ]) {
      expect(rules(line)).toEqual(['templates-path']);
      expect(rules(line, skill('planted'), true)).toEqual([]);
    }
    for (const line of [
      'see guides/x/',
      '`templates/manifest.json`',
      'templates/decision-record.md',
      '| `templates/workflows/auto-dev.yaml` | mirror |',
      "`grep -rn 'x' .claude/skills/ templates/.claude/skills/`",
    ]) {
      expect([line, rules(line)]).toEqual([line, []]);
    }
  });

  test('root-absolute-link and invalid-model-name', () => {
    expect(rules('[a](/skills/a)')).toEqual(['root-absolute-link']);
    expect(rules('[a](../a/SKILL.md) [b](https://x.y/skills/a) [c](#c)')).toEqual([]);
    expect(rules('| model | opus48 |')).toEqual(['invalid-model-name']);
    expect(rules('| model | opus | claude-opus-4-8 |')).toEqual([]);
  });

  test('context-threshold (B-43)', () => {
    for (const text of [
      'ecomode starts at context ≥ 60%',
      'context >= 60% 시 CRG 호출 권장.',
      '컨텍스트 사용량 60% 이상이면 호출한다',
      'when context usage exceeds 70%',
      '## R013 ecomode\n\n- starts at ≥ 60%',
      '## When the context is full\n\n| Limit | > 90% |',
    ]) {
      expect([text, rules(text)]).toEqual([text, ['context-threshold']]);
    }
    for (const text of [
      'ecomode starts at context ≥ 80%',
      '컨텍스트 사용량 80% 이상이면 호출한다',
      '## R013 ecomode\n\n- starts at ≥ 80%\n\n## Coverage\n\n- at least ≥ 98%',
      'context budget: review > 60%',
      '## Context Budget Management\n\nreview ≥ 60%',
      '| Context < 60% | Continue |',
      'Confidence ≥ 70% is enough',
    ]) {
      expect([text, rules(text)]).toEqual([text, []]);
    }
  });

  test('heading-in-code-block', () => {
    const section = '### Tool: Writing\n\ntext\n';
    expect(rules(`\`\`\`\nout/path.md\n\n${section}\`\`\`\n`)).toEqual(['heading-in-code-block']);
    expect(rules(`\`\`\`\nout/path.md\n\`\`\`\n\n${section}`)).toEqual([]);
    expect(rules('```markdown\ntext\n## Summary\n```')).toEqual([]);
    expect(rules('```\n## Report\n### Summary\n```')).toEqual([]);
    expect(rules(bash('## step one', 'true'))).toEqual([]);
  });

  test('open-code-block', () => {
    expect(rules('```\na\n```\n\n```\n')).toEqual(['open-code-block']);
    expect(rules('````md\n```bash\ntrue\n```\n````\n')).toEqual([]);
    expect(rules('~~~\n```\n~~~\n')).toEqual([]);
    expect(rules('text ```inline``` text\n')).toEqual([]);
  });
});
