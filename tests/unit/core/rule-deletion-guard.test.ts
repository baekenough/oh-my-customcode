/**
 * Behavioral tests for `.claude/hooks/scripts/rule-deletion-guard.sh` (#1782).
 *
 * Every case builds a throwaway project (`.claude/rules/MUST-x.md` plus the
 * `templates/.claude/rules/MUST-x.md` mirror), spawns the real script with a JSON payload on
 * stdin and `CLAUDE_PROJECT_DIR` pointing at that project, and asserts the exit code
 * (2 = block, 0 = allow) plus a stderr reason substring for blocks. The script is only ever
 * pointed at the temp project, so no repository file is touched.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { silentUtf8Locale } from '../../helpers/silent-locale.js';

const ROOT = resolve(import.meta.dir, '../../..');
const GUARD = resolve(ROOT, '.claude/hooks/scripts/rule-deletion-guard.sh');

const BLOCKED = 'RULE DELETION BLOCKED';
const PARENT = 'Parent directory deletion detected';
const MULTIPLE = 'Multiple rules detected';

// Build verbs from parts so this source never contains a literal destructive command line.
const RM = ['r', 'm'].join('');
const MV = ['m', 'v'].join('');
const RULE = '.claude/rules/MUST-x.md';

interface GuardResult {
  code: number;
  stdout: string;
  stderr: string;
}

interface RunOptions {
  /** Directory the script process runs in (default: the project). */
  cwd?: string;
  /** Extra/overriding env entries; `undefined` removes the key. */
  env?: Record<string, string | undefined>;
  /** Script under test (default: the live guard). */
  script?: string;
  /** Bash binary to use (default: `bash` from PATH). */
  bash?: string;
}

const created: string[] = [];

function makeTemp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

function makeProject(): string {
  const project = makeTemp('rdg-project-');
  for (const base of ['.claude/rules', 'templates/.claude/rules']) {
    mkdirSync(join(project, base), { recursive: true });
    writeFileSync(join(project, base, 'MUST-x.md'), '# rule\n');
  }
  return project;
}

function runRaw(stdin: string, project: string, opts: RunOptions = {}): GuardResult {
  const env: Record<string, string | undefined> = {
    ...process.env,
    CLAUDE_PROJECT_DIR: project,
    ...opts.env,
  };
  for (const key of Object.keys(env)) {
    if (env[key] === undefined) {
      delete env[key];
    }
  }
  const r = Bun.spawnSync([opts.bash ?? 'bash', opts.script ?? GUARD], {
    cwd: opts.cwd ?? project,
    env: env as Record<string, string>,
    stdin: new TextEncoder().encode(stdin),
    timeout: 20000,
  });
  const text = new TextDecoder();
  return { code: r.exitCode ?? -1, stdout: text.decode(r.stdout), stderr: text.decode(r.stderr) };
}

function runBash(
  command: string,
  project: string,
  extra: Record<string, unknown> = {},
  opts: RunOptions = {}
): GuardResult {
  return runRaw(
    JSON.stringify({ tool_name: 'Bash', tool_input: { command }, ...extra }),
    project,
    opts
  );
}

let project: string;

beforeAll(() => {
  project = makeProject();
});

afterAll(() => {
  for (const dir of created) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('rule-deletion-guard: blocks', () => {
  const cases: Array<{ name: string; command: (p: string) => string; reason: string }> = [
    {
      name: 'deleting a protected rule by absolute path',
      command: (p) => `${RM} ${p}/.claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'deleting a protected rule by relative path',
      command: () => `${RM} .claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'deleting a rule in the templates mirror',
      command: () => `${RM} -rf templates/.claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'recursive delete of the rules directory',
      command: () => `${RM} -rf .claude/rules`,
      reason: BLOCKED,
    },
    {
      name: 'glob delete of several rules',
      command: () => `${RM} .claude/rules/*.md`,
      reason: MULTIPLE,
    },
    {
      name: 'recursive delete of an ancestor (.claude)',
      command: () => `${RM} -rf .claude`,
      reason: PARENT,
    },
    {
      name: 'mv with a rule as the source',
      command: () => 'mv .claude/rules/MUST-x.md /tmp',
      reason: BLOCKED,
    },
    {
      name: 'mv with the rules directory as the destination',
      command: () => 'mv /tmp/x.md .claude/rules/MUST-x.md',
      reason: BLOCKED,
    },
    {
      name: 'find -delete under the rules directory',
      command: () => 'find .claude/rules -delete',
      reason: BLOCKED,
    },
    {
      name: 'xargs delete fed a rules path',
      command: () => `echo .claude/rules/MUST-x.md | xargs ${RM}`,
      reason: BLOCKED,
    },
    {
      name: 'xargs delete fed a rules glob',
      command: () => `ls .claude/rules/*.md | xargs ${RM}`,
      reason: MULTIPLE,
    },
    {
      name: 'absolute /bin verb path',
      command: () => `/bin/${RM} .claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'sudo wrapper',
      command: () => `sudo ${RM} .claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'truncate',
      command: () => 'truncate -s0 .claude/rules/MUST-x.md',
      reason: BLOCKED,
    },
    {
      name: 'git rm',
      command: () => `git ${RM} .claude/rules/MUST-x.md`,
      reason: BLOCKED,
    },
    {
      name: 'git clean -fd at the project root',
      command: () => 'git clean -fd',
      reason: PARENT,
    },
    {
      name: 'truncating redirect onto a rule file',
      command: () => 'echo hi > .claude/rules/MUST-x.md',
      reason: BLOCKED,
    },
    {
      name: 'bash -c (opaque, legacy fallback)',
      command: () => `bash -c '${RM} .claude/rules/MUST-x.md'`,
      reason: BLOCKED,
    },
    {
      name: 'cd into .claude then delete rules',
      command: () => `cd .claude && ${RM} -rf rules`,
      reason: BLOCKED,
    },
  ];

  for (const c of cases) {
    it(`blocks ${c.name}`, () => {
      const r = runBash(c.command(project), project);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(c.reason);
    });
  }
});

describe('rule-deletion-guard: allows', () => {
  it('allows deleting an unrelated file when .claude/rules is only read elsewhere in the command', () => {
    const r = runBash(`${RM} foo.txt; cat .claude/rules/MUST-x.md`, project);
    expect(r.code).toBe(0);
  });

  it('allows deleting under a .claude/rules path OUTSIDE the project', () => {
    const outside = makeTemp('rdg-outside-');
    mkdirSync(join(outside, '.claude/rules'), { recursive: true });
    writeFileSync(join(outside, '.claude/rules/x.md'), '# other\n');
    expect(runBash(`${RM} ${outside}/.claude/rules/x.md`, project).code).toBe(0);
    expect(runBash(`${RM} -rf ${outside}/.claude`, project).code).toBe(0);
  });

  it('allows an echo string that merely contains the text', () => {
    expect(runBash(`echo 'do not ${RM} .claude/rules/MUST-x.md ever'`, project).code).toBe(0);
  });

  it('allows a git commit message mentioning the text', () => {
    expect(runBash(`git commit -m "${RM} .claude/rules/MUST-x.md"`, project).code).toBe(0);
  });

  it('allows git clean in dry-run mode', () => {
    expect(runBash('git clean -nd', project).code).toBe(0);
  });

  it('allows read-only listing of the rules directory', () => {
    expect(runBash('ls .claude/rules', project).code).toBe(0);
  });

  it('allows deleting a non-rule file under .claude', () => {
    expect(runBash(`${RM} .claude/settings.json`, project).code).toBe(0);
  });

  it('allows a heredoc body that contains a destructive-looking line', () => {
    expect(runBash(`cat <<EOF\n${RM} .claude/rules/MUST-x.md\nEOF`, project).code).toBe(0);
  });

  for (const tool of ['Write', 'Edit']) {
    it(`passes ${tool} tool events through (current behavior: not inspected)`, () => {
      const r = runRaw(
        JSON.stringify({
          tool_name: tool,
          tool_input: { file_path: join(project, '.claude/rules/MUST-x.md'), content: '' },
        }),
        project
      );
      expect(r.code).toBe(0);
    });
  }

  it('leaves the protected files untouched (guard never deletes anything itself)', () => {
    runBash(`${RM} .claude/rules/MUST-x.md`, project);
    expect(existsSync(join(project, '.claude/rules/MUST-x.md'))).toBe(true);
    expect(existsSync(join(project, 'templates/.claude/rules/MUST-x.md'))).toBe(true);
  });
});

describe('rule-deletion-guard: payload shapes', () => {
  it('still blocks with the legacy `tool` field', () => {
    const r = runRaw(
      JSON.stringify({ tool: 'Bash', tool_input: { command: `${RM} .claude/rules/MUST-x.md` } }),
      project
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(BLOCKED);
  });

  it('fails open on malformed JSON', () => {
    expect(runRaw('{not json', project).code).toBe(0);
  });

  it('fails open on empty stdin', () => {
    expect(runRaw('', project).code).toBe(0);
  });

  it('echoes an allowed payload back on stdout', () => {
    const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } });
    const r = Bun.spawnSync(['bash', GUARD], {
      cwd: project,
      env: { ...process.env, CLAUDE_PROJECT_DIR: project } as Record<string, string>,
      stdin: new TextEncoder().encode(payload),
    });
    expect(r.exitCode).toBe(0);
    expect(new TextDecoder().decode(r.stdout).trim()).toBe(payload);
  });

  it('resolves relative paths against the payload cwd when present', () => {
    // Process cwd is elsewhere; the payload cwd points into the project.
    const elsewhere = makeTemp('rdg-elsewhere-');
    const r = runBash(
      `${RM} .claude/rules/MUST-x.md`,
      project,
      { cwd: project },
      { cwd: elsewhere }
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(BLOCKED);
  });

  it('does not treat a payload cwd outside the project as the project rules', () => {
    const outside = makeTemp('rdg-cwd-outside-');
    mkdirSync(join(outside, '.claude/rules'), { recursive: true });
    const r = runBash(`${RM} .claude/rules/MUST-x.md`, project, { cwd: outside });
    expect(r.code).toBe(0);
  });

  it('falls back to the process cwd when the payload has no cwd', () => {
    const r = runBash(`${RM} .claude/rules/MUST-x.md`, project, {}, { cwd: project });
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(BLOCKED);
  });
});

describe('rule-deletion-guard: hermetic no-python3 fallback (legacy regex)', () => {
  const bashPath = Bun.which('bash');
  const haveJq = Bun.which('jq') !== null;

  /** PATH dir with symlinks to just the tools the guard needs; python3 is deliberately absent. */
  function hermeticBin(): string {
    const bin = makeTemp('rdg-bin-');
    const names = ['bash', 'cat', 'grep', 'tr', 'sed', 'wc', 'basename', 'echo', 'printf', 'jq'];
    for (const name of names) {
      const src = Bun.which(name);
      if (src) {
        symlinkSync(src, join(bin, name));
      }
    }
    return bin;
  }

  const it_ = bashPath && haveJq ? it : it.skip;

  it_('uses the legacy regex check: blocks a plain rule deletion', () => {
    const bin = hermeticBin();
    const r = runBash(
      `${RM} .claude/rules/MUST-x.md`,
      project,
      {},
      { env: { PATH: bin }, bash: join(bin, 'bash') }
    );
    expect(r.code).toBe(2);
    expect(r.stderr).toContain(BLOCKED);
  });

  it_('legacy regex is coarser: blocks an unrelated delete that mentions the rules path', () => {
    const bin = hermeticBin();
    const r = runBash(
      `${RM} foo.txt; cat .claude/rules/MUST-x.md`,
      project,
      {},
      { env: { PATH: bin }, bash: join(bin, 'bash') }
    );
    expect(r.code).toBe(2);
  });
});

interface ShapeCase {
  name: string;
  command: string;
  /** Expected stderr substring for blocks (defaults to the generic block banner). */
  reason?: string;
}

function expectBlocks(cases: ShapeCase[]): void {
  for (const c of cases) {
    it(`blocks ${c.name}`, () => {
      const r = runBash(c.command, project);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(c.reason ?? BLOCKED);
    });
  }
}

function expectAllows(cases: ShapeCase[]): void {
  for (const c of cases) {
    it(`allows ${c.name}`, () => {
      expect(runBash(c.command, project).code).toBe(0);
    });
  }
}

describe('rule-deletion-guard: H1 reserved-word command heads', () => {
  expectBlocks([
    { name: 'then-branch', command: `if true; then ${RM} ${RULE}; fi` },
    { name: 'else-branch', command: `if false; then :; else ${RM} ${RULE}; fi` },
    { name: 'elif condition', command: `if false; then :; elif ${RM} ${RULE}; then :; fi` },
    { name: 'for-loop do', command: `for i in 1; do ${RM} ${RULE}; done` },
    { name: 'while condition', command: `while ${RM} ${RULE}; do break; done` },
    { name: 'until condition', command: `until ${RM} ${RULE}; do break; done` },
    { name: 'brace group', command: `{ ${RM} ${RULE}; }` },
    { name: 'negated command', command: `! ${RM} ${RULE}` },
    { name: 'function body forwarding "$@"', command: `f(){ ${RM} "$@"; }; f ${RULE}` },
  ]);
});

describe('rule-deletion-guard: H2 line continuation', () => {
  expectBlocks([
    { name: 'backslash-newline before the path', command: `${RM} -f \\\n${RULE}` },
    { name: 'backslash-newline inside the path', command: `${RM} -f .claude/\\\nrules/MUST-x.md` },
  ]);
});

describe('rule-deletion-guard: H3 wrappers and option values', () => {
  expectBlocks([
    { name: 'timeout wrapper', command: `timeout 5 ${RM} ${RULE}` },
    { name: 'gtimeout wrapper', command: `gtimeout 5 ${RM} ${RULE}` },
    { name: 'stdbuf wrapper', command: `stdbuf -o0 ${RM} ${RULE}` },
    { name: 'caffeinate wrapper', command: `caffeinate ${RM} ${RULE}` },
    { name: 'busybox wrapper', command: `busybox ${RM} ${RULE}` },
    { name: 'env -u X wrapper', command: `env -u X ${RM} ${RULE}` },
    { name: 'env -C dir wrapper', command: `env -C .claude ${RM} rules/MUST-x.md` },
    { name: 'git --work-tree <dir> rm', command: `git --work-tree . ${RM} ${RULE}` },
    { name: 'git --git-dir <dir> rm', command: `git --git-dir .git ${RM} ${RULE}` },
    { name: 'git --namespace <ns> rm', command: `git --namespace q ${RM} ${RULE}` },
    { name: 'find -exec mv', command: `find .claude/rules -exec ${MV} {} /tmp \\;` },
    { name: 'find -exec git rm', command: `find .claude/rules -exec git ${RM} {} +` },
    { name: 'find -exec sudo rm', command: `find .claude/rules -exec sudo ${RM} {} \\;` },
  ]);
});

describe('rule-deletion-guard: H4 heredoc markers inside quotes or comments', () => {
  expectBlocks([
    {
      name: 'quoted <<Z then a real deletion line',
      command: `echo "<<Z"\n${RM} -rf .claude/rules`,
    },
    {
      name: 'commented <<Z then a real deletion line',
      command: `ls # <<Z\n${RM} -rf .claude/rules`,
    },
  ]);
});

describe('rule-deletion-guard: H5 quoted operator characters as arguments', () => {
  expectBlocks(
    [';', '|', '(', '<'].map((op) => ({
      name: `quoted "${op}" argument before the path`,
      command: `${RM} "${op}" ${RULE}`,
    }))
  );
});

describe('rule-deletion-guard: H6 root-level globs and find without protected matches', () => {
  expectAllows([
    { name: 'delete of *.log at the project root', command: `${RM} -f *.log` },
    { name: 'delete of ./*.tmp at the project root', command: `${RM} -f ./*.tmp` },
    { name: 'mv of *.md into docs/ when no rule matches', command: `${MV} *.md docs/` },
    { name: 'find . -name "*.log" -delete', command: 'find . -name "*.log" -delete' },
    {
      name: 'find . -name "*.log" piped to xargs delete',
      command: `find . -name "*.log" | xargs ${RM}`,
    },
  ]);
  expectBlocks([
    {
      name: 'unfiltered recursive delete of * at the root',
      command: `${RM} -rf *`,
      reason: PARENT,
    },
    { name: 'unfiltered find . -delete', command: 'find . -delete' },
    { name: 'unfiltered find . -type f -delete', command: 'find . -type f -delete' },
  ]);
});

describe('rule-deletion-guard: find filter simulation', () => {
  expectBlocks([
    { name: 'find .claude -name "*.md" -delete', command: 'find .claude -name "*.md" -delete' },
    { name: 'find . -name "MUST-*.md" -delete', command: 'find . -name "MUST-*.md" -delete' },
    {
      name: 'find templates -path "*rules*" -delete',
      command: 'find templates -path "*rules*" -delete',
    },
    { name: 'find .claude -newer x -delete', command: 'find .claude -newer x -delete' },
  ]);
  expectAllows([
    { name: 'find .claude -name "*.tmp" -delete', command: 'find .claude -name "*.tmp" -delete' },
    {
      name: 'find .claude/rules -name "*.tmp" -delete',
      command: 'find .claude/rules -name "*.tmp" -delete',
    },
  ]);
});

describe('rule-deletion-guard: appends, descriptor redirects, variables, escapes', () => {
  expectBlocks([
    { name: '>> append onto a rule file (changed by design)', command: `echo x >> ${RULE}` },
    { name: '&>> append onto a rule file', command: `echo x &>> ${RULE}` },
    { name: '>& redirect onto a rule file', command: `echo x >& ${RULE}` },
    { name: '&> redirect onto a rule file', command: `echo x &> ${RULE}` },
    { name: 'env-var directory prefix', command: `D=.claude/rules; ${RM} $D/MUST-x.md` },
    { name: 'braced env-var ancestor', command: `D=.claude; ${RM} -rf \${D}/rules` },
    { name: 'xargs -n1', command: `echo ${RULE} | xargs -n1 ${RM}` },
    { name: 'xargs -r', command: `echo ${RULE} | xargs -r ${RM}` },
    { name: 'xargs --max-args 1', command: `echo ${RULE} | xargs --max-args 1 ${RM}` },
    { name: "$'...' ANSI-C quoted path", command: `${RM} $'.cla\\x75de/rules/MUST-x.md'` },
  ]);
});

describe('rule-deletion-guard: never weaker than the legacy regex guard', () => {
  // Representative payloads the legacy regex guard blocked; the quote-aware analyzer must still
  // block every one of them (G5 differential corpus, kept 2 -> 2).
  const legacyBlocked: string[] = [
    `${RM} ${RULE}`,
    `${RM} -rf .claude/rules`,
    `${RM} -rf .claude/rules/`,
    `${RM} -r -f .claude/rules`,
    `${RM} -f ./${RULE}`,
    `${RM} -rf templates/.claude/rules`,
    `${RM} -rf .claude`,
    `${RM} -rf templates/.claude`,
    `${MV} ${RULE} /tmp`,
    `${MV} /tmp/x.md ${RULE}`,
    'find .claude/rules -delete',
    'find templates/.claude/rules -delete',
    `echo ${RULE} | xargs ${RM}`,
    `sudo ${RM} ${RULE}`,
    `/bin/${RM} ${RULE}`,
    `git ${RM} ${RULE}`,
    `git ${RM} -r .claude/rules`,
    'git clean -fd',
    `truncate -s0 ${RULE}`,
    `echo hi > ${RULE}`,
    `bash -c '${RM} ${RULE}'`,
    `cd .claude && ${RM} -rf rules`,
    `${RM} ${RULE}; ls`,
    `ls && ${RM} ${RULE}`,
    `true || ${RM} ${RULE}`,
    `if true; then ${RM} ${RULE}; fi`,
    `(${RM} ${RULE})`,
  ];

  for (const command of legacyBlocked) {
    it(`still blocks: ${command}`, () => {
      expect(runBash(command, project).code).toBe(2);
    });
  }
});

describe('rule-deletion-guard: opaque markers inside quoted text (#1859)', () => {
  const RULE_Y = '.claude/rules/MUST-y.md';
  // A read-only search over two rule files, in the same command line as an echo whose quoted string
  // names a delete verb and shell `-c` notation (this used to fall back to the strict regex: exit 2).
  const search = `git grep -n foo -- ${RULE} ${RULE_Y}`;

  expectAllows([
    {
      name: 'double-quoted echo with a delete verb and sh -c notation next to a two-path search',
      command: `echo "diag: ${RM} then sh x -c" ; ${search}`,
    },
    {
      name: 'single-quoted echo with a delete verb and sh -c notation next to a two-path search',
      command: `echo 'diag: ${RM} then sh x -c' ; ${search}`,
    },
    {
      name: 'single-quoted command substitution text next to a two-path search',
      command: `echo '${RM} $(x y)' ; ${search}`,
    },
    {
      name: 'quoted heredoc and eval/source words next to a two-path search',
      command: `echo "${RM} sh x <<  eval source" ; ${search}`,
    },
  ]);

  expectBlocks([
    { name: 'bash -c with a single-quoted payload', command: `bash -c '${RM} ${RULE}'` },
    { name: 'bash -c with a double-quoted payload', command: `bash -c "${RM} ${RULE}"` },
    { name: 'command substitution inside double quotes', command: `echo "$(${RM} ${RULE})"` },
    { name: 'backticks inside double quotes', command: `echo "\`${RM} ${RULE}\`"` },
    { name: 'plain delete of a rule file', command: `${RM} ${RULE}` },
    { name: 'quoted shell name as the command', command: `"bash" -c '${RM} ${RULE}'` },
    { name: 'quoted eval as the command', command: `"eval" '${RM} ${RULE}'` },
    {
      name: 'wrapped bash -c after a quoted string',
      command: `echo 'a b' && env A=1 bash -c '${RM} ${RULE}'`,
    },
    {
      name: 'quoted marker text followed by a real delete',
      command: `echo "sh x -c" ; ${RM} ${RULE}`,
    },
    {
      name: 'apostrophe in a comment before bash -c',
      command: `echo hi # don't\nbash -c '${RM} ${RULE}'`,
    },
    {
      name: 'ANSI-C string with an escaped quote before bash -c',
      command: `echo $'a\\'b c'; bash -c '${RM} ${RULE}'`,
    },
    {
      name: 'backslash-escaped single quote outside quotes before bash -c',
      command: `echo \\' x; bash -c '${RM} ${RULE}'`,
    },
    {
      name: 'escaped double quote inside double quotes before bash -c',
      command: `echo "a \\" b"; bash -c '${RM} ${RULE}'`,
    },
    {
      name: 'unterminated quote with bash -c',
      command: `echo 'a b ; bash -c '${RM} ${RULE}'`,
    },
    { name: 'unquoted source', command: `source ./x.sh; ${RM} ${RULE}` },
    { name: 'xargs bash -c', command: `echo x | xargs bash -c '${RM} ${RULE}'` },
    { name: 'ssh host sh -c', command: `ssh h sh -c '${RM} ${RULE}'` },
    { name: 'bash heredoc', command: `bash <<EOF\n${RM} ${RULE}\nEOF` },
    {
      // F1: masking `;` inside the quotes must not turn this into a legacy-fallback line that
      // misses the write redirect (raw scan: no sh ... -c match, so the analyzer must run).
      name: 'shell word, quoted "x; y", -c, then a write redirect onto a rule',
      command: `bash "x; y" -c ; echo hi > ${RULE}`,
    },
    {
      name: 'the same shape split over lines',
      command: `bash "x; y" -c\necho hi > ${RULE}`,
    },
    {
      // F2: a quoted path with a space still names the shell binary, so -c stays opaque.
      name: 'quoted spaced path to a shell binary with -c and a deletion payload',
      command: `"/tmp/my dir/bash" -c '${RM} ${RULE}'`,
    },
    {
      name: 'single-quoted spaced path to a shell binary with -c and a deletion payload',
      command: `'/tmp/my dir/sh' -c "${RM} ${RULE}"`,
    },
    {
      name: 'heredoc body apostrophe before bash -c',
      command: `cat <<EOF\nit's\nEOF\necho 'a b' ; bash -c '${RM} ${RULE}' ; echo 'c`,
    },
  ]);
});

describe('rule-deletion-guard: interpreter must prove that the analyzer ran', () => {
  const DELETE_RULE = `${RM} ${RULE}`;
  // Contains `>`, so it passes the pre-filter and reaches the interpreter.
  const HARMLESS = 'echo hi > out.txt';
  // The analyzer allows it, the legacy regex check blocks it: tells which of the two decided.
  const ANALYZER_ONLY = `${RM} foo.txt; cat ${RULE}`;

  /** Env whose PATH finds the `python3` of `bin` first. */
  function withPython(bin: string): RunOptions {
    return { env: { PATH: `${bin}:${process.env.PATH}` } };
  }

  function linkedPython(target: string): RunOptions {
    const bin = makeTemp('rdg-py-');
    symlinkSync(target, join(bin, 'python3'));
    return withPython(bin);
  }

  function stubPython(body: string): RunOptions {
    const bin = makeTemp('rdg-stub-');
    writeFileSync(join(bin, 'python3'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    return withPython(bin);
  }

  const interpreters = new Set(
    ['/usr/bin/python3', '/opt/homebrew/bin/python3', '/usr/local/bin/python3'].concat(
      Bun.which('python3') ?? []
    )
  );
  for (const python of interpreters) {
    // `/usr/bin/python3` without the Xcode command line tools exists but cannot run.
    const usable =
      existsSync(python) && Bun.spawnSync([python, '-c', 'raise SystemExit(7)']).exitCode === 7;
    const reason = usable ? '' : ' (skipped: absent or not runnable on this machine)';
    it.skipIf(!usable)(`analyzes with ${python}${reason}`, () => {
      const opts = linkedPython(python);
      const blocked = runBash(DELETE_RULE, project, {}, opts);
      expect(blocked.code).toBe(2);
      expect(blocked.stderr).toContain(BLOCKED);
      expect(runBash(HARMLESS, project, {}, opts).code).toBe(0);
      expect(runBash(ANALYZER_ONLY, project, {}, opts).code).toBe(0);
    });
  }

  const drain = 'cat >/dev/null';
  const stubs: Array<{ name: string; body: string }> = [
    { name: 'prints nothing and exits 0', body: `${drain}; exit 0` },
    { name: 'exits 0 without reading stdin', body: 'exit 0' },
    { name: 'prints something else and exits 0', body: `${drain}; echo ok; exit 0` },
    { name: 'prints nothing and exits 3 (the fallback code)', body: `${drain}; exit 3` },
    { name: 'exits 1', body: `${drain}; exit 1` },
    { name: 'is killed', body: 'kill -9 $$' },
  ];
  for (const { name, body } of stubs) {
    it.skipIf(Bun.which('jq') === null)(
      `falls back to the legacy check when python3 ${name}`,
      () => {
        const opts = stubPython(body);
        const blocked = runBash(DELETE_RULE, project, {}, opts);
        expect(blocked.code).toBe(2);
        expect(blocked.stderr).toContain(BLOCKED);
        expect(runBash(HARMLESS, project, {}, opts).code).toBe(0);
      }
    );
  }

  it('is not switched off by modules in the working directory or on PYTHONPATH', () => {
    const shadowed = makeProject();
    writeFileSync(join(shadowed, 'json.py'), 'raise SystemExit(0)\n');
    const opts = { env: { PYTHONPATH: shadowed } };
    expect(runBash(DELETE_RULE, shadowed, {}, opts).code).toBe(2);
    expect(runBash(ANALYZER_ONLY, shadowed, {}, opts).code).toBe(0);
  });

  it('falls back to the legacy check when the analyzer source is missing from the script', () => {
    const script = join(makeTemp('rdg-script-'), 'guard.sh');
    const marker = '# >>> analyzer source\n';
    const source = readFileSync(GUARD, 'utf8');
    expect(source.split(marker)).toHaveLength(2);
    writeFileSync(script, source.replace(marker, ''));
    expect(runBash(DELETE_RULE, project, {}, { script }).code).toBe(2);
    expect(runBash(HARMLESS, project, {}, { script }).code).toBe(0);
  });
});

describe('rule-deletion-guard: large commands (a match must never read as "no match")', () => {
  const PIPE_BUFFER = 64 * 1024;
  const sizes = [
    { label: '1 KB below 64 KB', bytes: PIPE_BUFFER - 1024 },
    { label: '1 KB above 64 KB', bytes: PIPE_BUFFER + 1024 },
    { label: '340 KB', bytes: 340 * 1024 },
  ];

  /** `first` as the first line, then harmless lines up to `bytes`. */
  function padded(first: string, bytes: number): string {
    const line = 'echo filler line\n';
    return `${first}\n${line.repeat(Math.ceil((bytes - first.length) / line.length))}`.slice(
      0,
      bytes
    );
  }

  /** PATH whose python3 fails, so that the legacy check decides. */
  function brokenPython(): RunOptions {
    const bin = makeTemp('rdg-broken-');
    writeFileSync(join(bin, 'python3'), '#!/bin/bash\ncat >/dev/null\nexit 1\n', { mode: 0o755 });
    return { env: { PATH: `${bin}:${process.env.PATH}` } };
  }

  const haveJq = Bun.which('jq') !== null;
  for (const { label, bytes } of sizes) {
    // `$(x)` is opaque to the analyzer, so the legacy check decides although python3 works.
    it(`opaque command of ${label}`, () => {
      expect(runBash(padded(`echo $(x); ${RM} ${RULE}`, bytes), project).code).toBe(2);
      expect(runBash(padded('echo $(x); echo hi > out.txt', bytes), project).code).toBe(0);
    });

    it.skipIf(!haveJq)(`command of ${label} with a broken python3`, () => {
      const opts = brokenPython();
      expect(runBash(padded(`${RM} ${RULE}`, bytes), project, {}, opts).code).toBe(2);
      expect(runBash(padded('echo hi > out.txt', bytes), project, {}, opts).code).toBe(0);
    });
  }

  it('multi-line JSON with 900 KB after the command', () => {
    const payload = (command: string) =>
      JSON.stringify(
        { tool_name: 'Bash', tool_input: { command }, padding: Array(75_000).fill('padding') },
        null,
        1
      );
    expect(payload('').length).toBeGreaterThan(900_000);
    expect(runRaw(payload(`${RM} ${RULE}`), project).code).toBe(2);
    expect(runRaw(payload('echo hi > out.txt'), project).code).toBe(0);
  });

  it('stops a slow analyzer and lets the legacy check decide', () => {
    const script = join(makeTemp('rdg-script-'), 'guard.sh');
    const limit = 'signal.alarm(10)';
    const source = readFileSync(GUARD, 'utf8');
    expect(source.split(limit)).toHaveLength(2);
    writeFileSync(script, source.replace(limit, 'signal.alarm(1)'));
    // Quadratic for the analyzer's `sh ... -c` pattern: minutes without the limit.
    const slow = 'sh '.repeat(100_000);
    expect(runBash(`${RM} ${RULE}\necho ${slow}`, project, {}, { script }).code).toBe(2);
    expect(runBash(`echo hi > out.txt\necho ${slow}`, project, {}, { script }).code).toBe(0);
  });
});

describe('rule-deletion-guard: says so when nothing could check the command', () => {
  const NOTICE = 'rule files are NOT protected in this session';
  const FAILS = 'cat >/dev/null; exit 1';
  const SILENT = 'cat >/dev/null; exit 0';

  /** PATH dir with the basic tools; python3, jq and grep as given (stub body, or absent). */
  function machine(stubs: Record<string, string>): RunOptions {
    const bin = makeTemp('rdg-machine-');
    for (const name of ['bash', 'cat', 'grep', 'tr', 'sed', 'wc', 'basename']) {
      const src = Bun.which(name);
      if (src && !(name in stubs)) {
        symlinkSync(src, join(bin, name));
      }
    }
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    }
    return { env: { PATH: bin }, bash: join(bin, 'bash') };
  }

  const machines: Array<{ name: string; stubs: Record<string, string> }> = [
    { name: 'neither python3 nor jq', stubs: {} },
    { name: 'python3 broken, jq missing', stubs: { python3: SILENT } },
    { name: 'python3 broken, jq failing', stubs: { python3: FAILS, jq: FAILS } },
    { name: 'python3 broken, jq printing nothing', stubs: { python3: FAILS, jq: SILENT } },
    { name: 'python3 missing, jq failing', stubs: { jq: FAILS } },
  ];
  for (const { name, stubs } of machines) {
    it(`${name}: passes a destructive command with a notice, a harmless one silently`, () => {
      const opts = machine(stubs);
      for (const command of [`${RM} ${RULE}`, `echo hi > ${RULE}`]) {
        const r = runBash(command, project, {}, opts);
        expect(r.code).toBe(0);
        expect(r.stderr.trim().split('\n')).toHaveLength(1);
        expect(r.stderr).toContain(NOTICE);
        const { hookSpecificOutput } = JSON.parse(r.stdout);
        expect(hookSpecificOutput.hookEventName).toBe('PreToolUse');
        expect(hookSpecificOutput.additionalContext).toContain(NOTICE);
      }
      for (const command of ['ls', 'echo hi > out.txt']) {
        const r = runBash(command, project, {}, opts);
        expect(r.code).toBe(0);
        expect(r.stderr).toBe('');
        expect(r.stdout).not.toContain(NOTICE);
      }
    });
  }

  it('a crashing grep is no answer: the analyzer still blocks, the legacy check gives the notice', () => {
    const python = Bun.which('python3');
    const CRASHES = 'cat >/dev/null; kill -SEGV $$';
    if (python) {
      const opts = machine({ grep: CRASHES });
      symlinkSync(python, join(opts.env?.PATH ?? '', 'python3'));
      expect(runBash(`${RM} ${RULE}`, project, {}, opts).code).toBe(2);
    }
    const r = runBash(`${RM} ${RULE}`, project, {}, machine({ grep: CRASHES, python3: FAILS }));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(NOTICE);
  });
});

describe('rule-deletion-guard: search commands take their words as data', () => {
  expectAllows([
    { name: 'grep -nw <verb>', command: `grep -nw ${RM} ${RULE}` },
    { name: 'grep -n unlink', command: `grep -n unlink ${RULE}` },
    { name: 'git grep -e <verb>', command: `git grep -n -e ${RM} -- ${RULE}` },
    { name: 'git -C . grep <verb>', command: `git -C . grep ${RM} -- ${RULE}` },
    { name: 'egrep, fgrep', command: `egrep ${RM} ${RULE}; fgrep ${MV} ${RULE}` },
    { name: 'rg <verb>', command: `rg -n ${RM} .claude/rules` },
    { name: 'a search piped to a filter', command: `grep -n ${RM} ${RULE} | head -5` },
    { name: 'a search piped to a search for sh', command: `grep -n ${RM} ${RULE} | grep sh` },
    { name: 'find -exec grep <verb>', command: `find .claude/rules -exec grep -n ${RM} {} +` },
    { name: 'xargs grep <verb>', command: `ls .claude/rules/*.md | xargs grep -l ${RM}` },
  ]);
  expectBlocks([
    { name: 'files found by grep and deleted', command: `grep -l x .claude/rules/* | xargs ${RM}` },
    { name: 'a <verb> search and a deletion', command: `grep ${RM} ${RULE} && ${RM} ${RULE}` },
    { name: 'rg --pre <verb>', command: `rg --pre ${RM} x ${RULE}` },
    { name: 'rg --pre=<verb>', command: `rg --pre=${RM} ${RM} ${RULE}` },
    { name: 'git grep -O<verb>', command: `git grep -O${RM} ${RM} -- ${RULE}` },
    { name: 'git grep --open-files-in-pager', command: `git grep --open-files ${RM} -- ${RULE}` },
    { name: 'an unknown option value', command: `rg $OPT ${RM} ${RULE}` },
    { name: 'find -exec <verb>', command: `find .claude/rules -name '*.md' -exec ${RM} {} +` },
    { name: 'a redirect of a search onto a rule', command: `grep ${RM} notes.txt > ${RULE}` },
    { name: 'a search with $(...)', command: `grep x $(${RM} ${RULE})` },
    { name: 'a search result fed to a shell', command: `grep -h ${RM} ${RULE} | bash` },
    { name: 'a search result fed to sudo sh', command: `grep -h ${RM} ${RULE} | sudo sh` },
  ]);
});

describe('rule-deletion-guard: stderr is the reason or the notice, nothing else', () => {
  const NOTICE = 'rule files are NOT protected in this session';
  const HARMLESS = 'echo hi > out.txt';

  /** PATH with the given python3 stub first; jq fails unless `jq` is true. */
  function stubbed(python: string, jq: boolean): RunOptions {
    const bin = makeTemp('rdg-noise-');
    const stubs = { python3: python, ...(jq ? {} : { jq: 'cat >/dev/null; exit 5' }) };
    for (const [name, body] of Object.entries(stubs)) {
      writeFileSync(join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    }
    return { env: { PATH: `${bin}:${process.env.PATH}` } };
  }

  // Arguments of the interpreter: -I -c <loader> <script> ...
  const failures: Array<{ name: string; python: string }> = [
    { name: 'exits 2 without a proof', python: 'cat >/dev/null; exit 2' },
    { name: 'is terminated', python: 'cat >/dev/null; kill -TERM $$' },
    { name: 'hits the alarm', python: 'cat >/dev/null; kill -ALRM $$' },
    {
      name: 'cannot open the script',
      python: `mv "$4" "$4.gone"; exec ${Bun.which('python3') ?? 'false'} "$@"`,
    },
  ];
  for (const { name, python } of failures) {
    const run = (command: string, jq: boolean) => {
      const script = join(makeTemp('rdg-script-'), 'guard.sh');
      writeFileSync(script, readFileSync(GUARD, 'utf8'));
      return runBash(command, project, {}, { ...stubbed(python, jq), script });
    };

    it.skipIf(Bun.which('jq') === null)(`python3 ${name}: the legacy check decides`, () => {
      const blocked = run(`${RM} ${RULE}`, true);
      expect(blocked.code).toBe(2);
      expect(blocked.stderr).toStartWith('[Hook]');
      for (const command of [HARMLESS, `cat ${RULE} > trace.txt`]) {
        const r = run(command, true);
        expect(r.code).toBe(0);
        expect(r.stderr).toBe('');
      }
    });

    it(`python3 ${name}, jq fails: one line, and only where it is due`, () => {
      const due = run(`${RM} ${RULE}`, false);
      expect(due.code).toBe(0);
      expect(due.stderr.trim().split('\n')).toHaveLength(1);
      expect(due.stderr).toContain(NOTICE);
      const r = run(HARMLESS, false);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe('');
    });
  }

  /**
   * The first name that `locale -a` lists and bash takes without a word: where a locale is missing,
   * bash itself writes a setlocale warning to stderr (not every version does).
   */
  function installedLocale(names: string[]): string | undefined {
    const installed = Bun.spawnSync(['locale', '-a']).stdout.toString().split('\n');
    return names.find((name) => {
      const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: name };
      return (
        installed.includes(name) &&
        Bun.spawnSync(['bash', '-c', 'bash -c :'], { env }).stderr.length === 0
      );
    });
  }

  const LATIN1 = ['en_US.ISO8859-1', 'en_US.ISO-8859-1', 'en_US.iso88591'];
  const latin1 = installedLocale(LATIN1);
  // No UTF-8 locale is a failure, not a skip; ISO8859-1 is not installed everywhere (CI images).
  const locales = [
    { label: 'C', locale: 'C', skip: false },
    { label: 'UTF-8', locale: silentUtf8Locale(), skip: false },
    { label: 'ISO8859-1', locale: latin1, skip: latin1 === undefined },
  ];
  for (const { label, locale, skip } of locales) {
    const name = `gives the whole reason under a ${label} locale`;
    it.skipIf(skip)(skip ? `${name} (skipped: not installed)` : name, () => {
      expect(locale).toBeDefined();
      const command = `${RM} '.claude/rules/한글.md'`;
      const r = runBash(command, project, {}, { env: { LC_ALL: locale } });
      expect(r.code).toBe(2);
      expect(r.stderr).toStartWith('[Hook] ⛔');
      expect(r.stderr).toContain('정말 한글.md을(를) 삭제하시겠습니까?');
    });
  }

  it('does not pick a locale that is not installed', () => {
    expect(installedLocale(['xx_XX.ISO8859-1'])).toBeUndefined();
    expect(installedLocale(['xx_XX.ISO8859-1', 'C'])).toBe('C');
  });

  it('checks a command with a lone surrogate instead of losing it', () => {
    const command = `${RM} \\ud800 \`x\` ${RULE}`;
    const payload = `{"tool_name":"Bash","tool_input":{"command":"${command}"}}`;
    expect(runRaw(payload, project).code).toBe(2);
  });
});

describe('rule-deletion-guard: the message claims no more than is known', () => {
  const UNCERTAIN = 'named in this command (the real target is not certain): ';
  const CLAIM = /^\[Hook\] Targets?: |정말 MUST-x/m;

  // The closing characters around the path must not become part of the file name.
  const wrapped = [
    `grep -n -e "$(unlink ${RULE})" docs/wip.md`,
    `rg -F "$(${RM} -f -- templates/${RULE})" docs/history.md`,
    `echo \`${RM} ${RULE}\``,
    `bash -c '${RM} ${RULE}'`,
    `(echo $(x); ${RM} ${RULE});`,
  ];
  for (const command of wrapped) {
    it(`names the file without closing characters: ${command}`, () => {
      const r = runBash(command, project);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(`${UNCERTAIN}MUST-x.md\n`);
      expect(r.stderr).toContain('"룰 파일 MUST-x.md이(가) 언급된 이 명령을 실행하시겠습니까?"\n');
      expect(r.stderr).not.toMatch(CLAIM);
    });
  }

  const piped = [
    `grep -h -F ${RM} ${RULE} | sh`,
    `grep -h -F ${RM} ${RULE} | cat | sh`,
    `cat ${RULE} | xargs ${RM}`,
  ];
  for (const command of piped) {
    it(`does not call the file that is read the target: ${command}`, () => {
      const r = runBash(command, project);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(UNCERTAIN);
      expect(r.stderr).toContain('MUST-x.md');
      expect(r.stderr).not.toMatch(CLAIM);
    });
  }

  it('several names: lists them without claiming targets', () => {
    for (const command of [
      `echo "$(${RM} ${RULE} .claude/rules/b.md)"`,
      `cat ${RULE} .claude/rules/b.md | xargs ${RM}`,
    ]) {
      const r = runBash(command, project);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain(MULTIPLE);
      expect(r.stderr).toContain(UNCERTAIN);
      expect(r.stderr).toContain('.claude/rules/b.md\n');
      expect(r.stderr).not.toMatch(CLAIM);
    }
  });

  it('still names the target where the analyzer knows it', () => {
    const r = runBash(`${RM} ${RULE}`, project);
    expect(r.stderr).toContain(`[Hook] Target: ${project}/${RULE}\n`);
    expect(r.stderr).toContain('"정말 MUST-x.md을(를) 삭제하시겠습니까?"\n');
  });
});

describe('rule-deletion-guard: scope limits', () => {
  // The blocked set is the deletion/move verb list from v1.1.95 (#1782). Excluding content-overwrite
  // and interpreter forms is recorded as an intended limitation in #1784 (issuecomment-6405528206):
  // edit-class forms whose blocking would raise false positives like #1859; recovery is git history.
  it('documents content-overwrite and interpreter forms as an intended limitation (#1784)', () => {
    const commands = [
      `cp /dev/null ${RULE}`,
      `echo x | tee ${RULE}`,
      `python3 -c "import os; os.remove('${RULE}')"`,
    ];
    for (const command of commands) {
      expect(runBash(command, project).code).toBe(0);
    }
  });
});
