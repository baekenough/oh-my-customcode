import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// #1856 / #1775: behavior of the inline hooks in .claude/hooks/hooks.json, plus the
// StrategicCompact group, whose inline counter became strategic-compact-advisor.sh (#2040).
// Payload shapes follow a CC 2.1.310 `claude -p` probe (PreToolUse Bash tool_input keys:
// command, description; PostToolUse Bash tool_response keys: interrupted, isImage,
// noOutputExpected, stderr, stdout). `run_in_background` in tool_input is [hypothesis].

const REPO_ROOT = join(import.meta.dir, '..', '..', '..');
const HOOKS_JSON = join(REPO_ROOT, '.claude', 'hooks', 'hooks.json');

const DEV =
  'Advise (additionalContext, never blocks) when a foreground dev server starts outside tmux/run_in_background - keeps logs accessible';
const MD =
  'Non-blocking notice on new .md/.txt files (exit 0, additionalContext) - keeps docs consolidated';
const COMPACT = 'Suggest manual compaction at logical intervals';
const PR = 'Log PR URL and provide review command after PR creation';

function inlineCommand(description: string): string {
  const cfg = JSON.parse(readFileSync(HOOKS_JSON, 'utf-8')) as {
    hooks: Record<string, Array<{ description?: string; hooks: Array<{ command?: string }> }>>;
  };
  for (const groups of Object.values(cfg.hooks)) {
    for (const g of groups) {
      if (g.description === description && g.hooks[0]?.command) return g.hooks[0].command;
    }
  }
  throw new Error(`no hook group with description: ${description}`);
}

/** Shells an inline command may run under; /bin/sh and /bin/dash only where present. */
const HOOK_SHELLS = ['bash', ...['/bin/sh', '/bin/dash'].filter((s) => existsSync(s))];

function run(command: string, payload: unknown, shell = 'bash') {
  const p = Bun.spawnSync([shell, '-c', command], {
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
}

const bash = (command: string, extra: Record<string, unknown> = {}) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command, description: 'start dev server', ...extra },
});

describe('dev-server PreToolUse advisory (#1856)', () => {
  const cmd = inlineCommand(DEV);

  const advisory = (command: string, extra: Record<string, unknown> = {}) => {
    const r = run(cmd, bash(command, extra));
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(out.hookSpecificOutput.additionalContext).toContain('run_in_background');
    expect(out.hookSpecificOutput.additionalContext).toContain('tmux');
  };

  const silent = (command: string, extra: Record<string, unknown> = {}) => {
    const r = run(cmd, bash(command, extra));
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
  };

  it.each([
    'npm run dev',
    'FOO=1 npm run dev',
    'cd web && npm run dev',
    'pnpm dev',
    'bun run dev',
    'npm run dev -- --port 3000',
    '(cd web; npm run dev)',
    '(cd web && npm run dev)',
  ])('advises (exit 0, additionalContext) for foreground: %s', (c) => {
    advisory(c);
  });

  it('advises when run_in_background is explicitly false', () => {
    advisory('npm run dev', { run_in_background: false });
  });

  it.each([
    'git commit -m "mention npm run dev"',
    'echo "npm run dev"',
    'git grep -n "npm run dev" -- README.md',
    'nohup npm run dev > /tmp/x.log 2>&1 &',
    'npm run dev > /tmp/x.log 2>&1 &',
    'npm run dev:test',
    'npm run develop',
    'yarn devtools',
    "tmux new-session -d -s dev 'npm run dev'",
  ])('stays silent (exit 0, no output) for: %s', (c) => {
    silent(c);
  });

  it('stays silent when run_in_background is true', () => {
    silent('npm run dev', { run_in_background: true });
  });

  it('documents a known limitation: a leading tmux command masks a later foreground dev server', () => {
    // `tmux ls; npm run dev` starts with tmux, so the advisory stays silent (false negative; never blocks).
    silent('tmux ls; npm run dev');
  });

  const shells = ['/bin/sh', '/bin/dash'].filter((s) => existsSync(s));
  const inlineDescs = [DEV, MD, PR];
  for (const sh of shells) {
    it(`every inline hook parses and exits 0 for a plain ls -la payload under ${sh}`, () => {
      for (const d of inlineDescs) {
        const p = Bun.spawnSync([sh, '-c', inlineCommand(d)], {
          stdin: new TextEncoder().encode(JSON.stringify(bash('ls -la'))),
          stdout: 'pipe',
          stderr: 'pipe',
        });
        expect({ d, code: p.exitCode, err: p.stderr.toString() }).toEqual({
          d,
          code: 0,
          err: '',
        });
      }
    });
  }

  it('advisory also works under /bin/sh', () => {
    const p = Bun.spawnSync(['/bin/sh', '-c', cmd], {
      stdin: new TextEncoder().encode(JSON.stringify(bash('pnpm dev'))),
      stdout: 'pipe',
      stderr: 'pipe',
    });
    expect(p.exitCode).toBe(0);
    expect(p.stdout.toString()).toContain('additionalContext');
  });
});

describe('.md creation PreToolUse hook (#1856)', () => {
  const cmd = inlineCommand(MD);
  const write = (file_path: string) => ({
    hook_event_name: 'PreToolUse',
    tool_name: 'Write',
    tool_input: { file_path, content: 'x' },
  });

  const notice = (file_path: string, shell: string) => {
    const r = run(cmd, write(file_path), shell);
    // #2009: exit 1 was shown as "PreToolUse:Write hook failed"; the notice is now exit 0 JSON.
    expect(r.code).toBe(0);
    const out = JSON.parse(r.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(out.hookSpecificOutput.hookEventName).toBe('PreToolUse');
    expect(out.hookSpecificOutput.additionalContext).toContain('NOTICE (non-blocking)');
    expect(out.hookSpecificOutput.additionalContext).toContain(file_path);
    expect(out.hookSpecificOutput.additionalContext).not.toContain('BLOCKED');
    return r;
  };

  // r1 Low 8: CC runs inline commands through a shell that need not be bash.
  for (const sh of HOOK_SHELLS) {
    it(`notices notes.md with exit 0 and additionalContext JSON under ${sh} (#2009)`, () => {
      notice('/work/notes.md', sh);
    });

    it(`notices a .txt file the same way under ${sh}`, () => {
      notice('/work/notes.txt', sh);
    });

    it(`keeps valid JSON when the path contains quotes and a backslash under ${sh}`, () => {
      notice('/work/it\'s "quoted" \\ name.md', sh);
    });

    for (const path of ['/work/README.md', '/work/skills/x/SKILL.md', '/work/main.ts']) {
      it(`stays silent (exit 0, empty stdout) for ${path} under ${sh}`, () => {
        const r = run(cmd, write(path), sh);
        expect(r.code).toBe(0);
        expect(r.stdout).toBe('');
      });
    }
  }
});

describe('StrategicCompact counter (#2009; strategic-compact-advisor.sh since #2040)', () => {
  const cmd = inlineCommand(COMPACT);

  it('the group runs the anchored script, not an inline counter (#2040)', () => {
    expect(cmd).toBe(
      `bash "\${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/strategic-compact-advisor.sh"`
    );
    expect(cmd).not.toContain('head -c');
    expect(cmd).not.toContain('claude-tool-count');
  });
  const edit = {
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: '/work/a.ts', old_string: 'a', new_string: 'b' },
  };
  let dir: string;
  let counter: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'omcc-compact-counter-'));
    counter = join(dir, 'count');
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const runCounter = (shell: string, extra: Record<string, string> = {}) => {
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.COMPACT_THRESHOLD;
    const p = Bun.spawnSync([shell, '-c', cmd], {
      stdin: new TextEncoder().encode(JSON.stringify(edit)),
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...env,
        CLAUDE_PROJECT_DIR: REPO_ROOT,
        OMCUSTOM_COMPACT_COUNTER_FILE: counter,
        ...extra,
      },
    });
    return { code: p.exitCode, stdout: p.stdout.toString(), stderr: p.stderr.toString() };
  };

  for (const sh of HOOK_SHELLS) {
    it(`never evaluates counter text as arithmetic under ${sh}`, () => {
      const marker = join(dir, 'marker');
      writeFileSync(counter, `a[$(touch ${marker})]\n`);
      const r = runCounter(sh);
      expect(r.code).toBe(0);
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(counter, 'utf-8')).toBe('1\n');
    });

    it(`never evaluates a BASH_VERSINFO subscript counter under ${sh}`, () => {
      const marker = join(dir, 'versinfo');
      writeFileSync(counter, `0+BASH_VERSINFO[$(touch ${marker})]\n`);
      const r = runCounter(sh);
      expect(r.code).toBe(0);
      expect(existsSync(marker)).toBe(false);
      expect(readFileSync(counter, 'utf-8')).toBe('1\n');
    });

    it(`does not read through a symlinked counter under ${sh}`, () => {
      const target = join(dir, 'target');
      writeFileSync(target, '40\n');
      symlinkSync(target, counter);
      expect(runCounter(sh).code).toBe(0);
      expect(lstatSync(counter).isSymbolicLink()).toBe(false);
      expect(readFileSync(counter, 'utf-8')).toBe('1\n');
      expect(readFileSync(target, 'utf-8')).toBe('40\n');
    });

    it(`reads only the first 16 bytes of the counter file under ${sh} (r2 Low 3, r3 Low 5)`, () => {
      // A valid value padded with newlines to exactly 16 bytes, then junk: the bounded read
      // sees "7" and writes 8; an unbounded read would see the junk and reset to 1.
      writeFileSync(counter, `7${'\n'.repeat(15)}${'x'.repeat(64)}`);
      expect(runCounter(sh).code).toBe(0);
      expect(readFileSync(counter, 'utf-8')).toBe('8\n');
    });

    it(`skips the write when a directory sits at the counter path under ${sh}`, () => {
      mkdirSync(counter);
      for (let i = 0; i < 3; i++) expect(runCounter(sh).code).toBe(0);
      expect(readdirSync(counter)).toEqual([]);
      expect(readdirSync(dir)).toEqual(['count']);
    });

    it(`reads 08 as decimal 8 and writes 9 under ${sh}`, () => {
      writeFileSync(counter, '08\n');
      const r = runCounter(sh);
      expect({ code: r.code, stdout: r.stdout, stderr: r.stderr }).toEqual({
        code: 0,
        stdout: '',
        stderr: '',
      });
      expect(readFileSync(counter, 'utf-8')).toBe('9\n');
    });
  }

  it('prints nothing below the threshold (no stdin passthrough, #2053) and counts sequential calls', () => {
    for (let i = 1; i <= 3; i++) {
      const r = runCounter('bash');
      expect(r.code).toBe(0);
      expect({ stdout: r.stdout, stderr: r.stderr }).toEqual({ stdout: '', stderr: '' });
      expect(readFileSync(counter, 'utf-8')).toBe(`${i}\n`);
    }
    expect(readdirSync(dir)).toEqual(['count']);
  });

  it('treats non-digit, 10-digit and 20-digit counters as 0', () => {
    for (const bad of ['abc', '1234567890', '12345678901234567890', '-3', '']) {
      writeFileSync(counter, `${bad}\n`);
      expect(runCounter('bash').code).toBe(0);
      expect(readFileSync(counter, 'utf-8')).toBe('1\n');
    }
  });

  it('announces the threshold once as one PreToolUse additionalContext line on stdout (#2053)', () => {
    writeFileSync(counter, '49\n');
    const r = runCounter('bash');
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(r.stdout.split('\n')).toHaveLength(2);
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext:
          '[StrategicCompact] Reached 50 tool calls. Consider /compact if at a logical breakpoint',
      },
    });
    const next = runCounter('bash');
    expect({ stdout: next.stdout, stderr: next.stderr }).toEqual({ stdout: '', stderr: '' });
  });

  it('repeats the reminder every 25 calls after the threshold (#2053)', () => {
    writeFileSync(counter, '74\n');
    const r = runCounter('bash');
    expect({ code: r.code, stderr: r.stderr }).toEqual({ code: 0, stderr: '' });
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext: '[StrategicCompact] 75 tool calls - /compact reminder',
      },
    });
    expect(runCounter('bash').stdout).toBe('');
  });

  it('falls back to threshold 50 for an invalid COMPACT_THRESHOLD', () => {
    const marker = join(dir, 'threshold-marker');
    writeFileSync(counter, '49\n');
    const r = runCounter('bash', { COMPACT_THRESHOLD: `a[$(touch ${marker})]` });
    expect(r.code).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(r.stderr).toBe('');
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain(
      'Reached 50 tool calls'
    );
  });

  it('exits 0 when the stdout reader closes early (#2053, SIGPIPE ignored)', () => {
    writeFileSync(counter, '49\n');
    const env: Record<string, string | undefined> = { ...process.env };
    delete env.COMPACT_THRESHOLD;
    const p = Bun.spawnSync(['bash', '-c', `${cmd} | true; printf '%s' "\${PIPESTATUS[0]}"`], {
      stdin: new TextEncoder().encode(JSON.stringify(edit)),
      stdout: 'pipe',
      stderr: 'pipe',
      env: { ...env, CLAUDE_PROJECT_DIR: REPO_ROOT, OMCUSTOM_COMPACT_COUNTER_FILE: counter },
      timeout: 10000,
    });
    expect({
      code: p.exitCode,
      hookExit: p.stdout.toString(),
      stderr: p.stderr.toString(),
    }).toEqual({
      code: 0,
      hookExit: '0',
      stderr: '',
    });
    expect(readFileSync(counter, 'utf-8')).toBe('50\n');
  });
});

describe('gh pr create PostToolUse hook (#1775)', () => {
  const cmd = inlineCommand(PR);
  const URL = 'https://github.com/example/repo/pull/42';
  const post = (extra: Record<string, unknown>) => ({
    hook_event_name: 'PostToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'gh pr create --fill', description: 'create PR' },
    ...extra,
  });

  it('reads the URL from tool_response.stdout', () => {
    const r = run(
      cmd,
      post({
        tool_response: {
          interrupted: false,
          isImage: false,
          noOutputExpected: false,
          stderr: '',
          stdout: `${URL}\n`,
        },
      })
    );
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(`PR created: ${URL}`);
  });

  it('falls back to legacy tool_output.output', () => {
    const r = run(cmd, post({ tool_output: { output: URL } }));
    expect(r.stderr).toContain(`PR created: ${URL}`);
  });

  it('prints no PR line without a URL', () => {
    const r = run(cmd, post({ tool_response: { stdout: 'nothing here', stderr: '' } }));
    expect(r.stderr).not.toContain('PR created');
  });
});
