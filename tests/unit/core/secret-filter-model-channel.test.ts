import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * secret-filter.sh tells the model (additionalContext) the kind and the place of what looks like a
 * secret, and never the value (v2.0.51). Every value below is made up and put together here, so that
 * no text in this file has the form of a key.
 */

const HOOK = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts/secret-filter.sh');

const letters = (n: number) => 'a1B2c3D4e5F6g7H8'.repeat(Math.ceil(n / 16)).slice(0, n);
const PEM = (label: string) => `${'-'.repeat(5)}BEGIN ${label}PRIVATE KEY${'-'.repeat(5)}`;
const fake = (prefix: string, rest: string) => prefix + rest;

const KINDS: Array<[string, string]> = [
  ['AWS Access Key', fake('AKIA', 'Q7'.repeat(8))],
  ['API key (sk-*)', fake('sk-', letters(40))],
  ['GitHub PAT', fake('ghp_', letters(36))],
  ['private key', PEM('RSA ')],
  ['Bearer token', fake('Bearer ', letters(30))],
  ['GitHub OAuth token', fake('gho_', letters(36))],
  ['GitHub Fine-Grained PAT', fake('github_pat_', `${letters(22)}_${letters(59)}`)],
  ['GitHub Actions token', fake('ghs_', letters(36))],
  ['npm token', fake('npm_', letters(36))],
  ['Slack token', fake('xoxb-', letters(24))],
  ['Docker Hub PAT', fake('dckr_pat_', letters(27))],
];
const PAT = KINDS[2]?.[1] ?? '';

let scratch: string;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'omcc-secret-filter-'));
});
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

function run(payload: unknown) {
  const input = JSON.stringify(payload);
  const child = spawnSync('bash', [HOOK], {
    input,
    cwd: scratch,
    env: { PATH: process.env.PATH, HOME: scratch, TMPDIR: scratch, OMCUSTOM_STATE_DIR: scratch },
    encoding: 'utf-8',
    maxBuffer: 1 << 26,
  });
  expect(child.status).toBe(0);
  // Nothing is kept on disk, found or not.
  expect(readdirSync(scratch)).toEqual([]);
  return { input, stdout: child.stdout, stderr: child.stderr };
}

const bash = (stdout: string, stderr = '') => ({
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  tool_input: { command: 'x' },
  tool_response: { stdout, stderr, interrupted: false },
});

/** The text for the model; stdout must be ONE JSON object and nothing else. */
function told(stdout: string): string {
  expect(stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(Object.keys(parsed)).toEqual(['hookSpecificOutput']);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
  return parsed.hookSpecificOutput.additionalContext;
}

const silent = (payload: unknown) => {
  const { input, stdout, stderr } = run(payload);
  expect(stdout).toBe(`${input}\n`);
  expect(stderr).toBe('');
};

describe('secret-filter.sh: what the model hears', () => {
  it.each(KINDS)('%s: kind and line, never the value', (kind, value) => {
    const { stdout, stderr } = run(bash(`first\nkey=${value} tail-of-line\nlast`));
    const text = told(stdout);
    expect(text).toContain(`${kind} (stdout, line 2)`);
    expect(stderr).toContain(`[Security] Potential ${kind} detected in Bash output`);
    for (const output of [stdout, stderr]) {
      expect(output).not.toContain(value);
      expect(output).not.toContain(value.slice(-12));
      expect(output).not.toContain('tail-of-line');
    }
  });

  it('all kinds at once: one object, each kind once', () => {
    const { stdout, stderr } = run(bash(KINDS.map(([, value]) => value).join('\n')));
    const text = told(stdout);
    for (const [i, [kind, value]] of KINDS.entries()) {
      expect(text).toContain(`${kind} (stdout, line ${i + 1})`);
      expect(stdout + stderr).not.toContain(value);
    }
    expect(stderr.match(/Potential/g)).toHaveLength(KINDS.length);
  });

  it.each(['', undefined, 7])('a tool without a name (%p) is called unknown (F-12)', (name) => {
    const { stdout, stderr } = run({ ...bash(PAT), tool_name: name });
    expect(told(stdout)).toContain('The unknown output may contain');
    expect(stderr).toContain('detected in unknown output');
  });

  it('names every field that holds one', () => {
    const { stdout, stderr } = run(bash(`${PAT}\n${PAT}`, `x\n${PAT}`));
    expect(told(stdout)).toContain('GitHub PAT (stdout, line 1); GitHub PAT (stderr, line 2)');
    expect(stderr.match(/Potential/g)).toHaveLength(1);
  });

  it('Read: the line of the file, not of the part that was read', () => {
    const file = { filePath: '/x/y', content: `a\n${PAT}`, startLine: 40 };
    const { stdout } = run({ tool_name: 'Read', tool_response: { type: 'text', file } });
    expect(told(stdout)).toContain(
      'The Read output may contain secrets: GitHub PAT (file, line 41)'
    );
  });

  it.each([
    ['a string', PAT, 'result, line 1'],
    [
      'MCP text blocks',
      { content: [{ text: 'a' }, { type: 'image' }, { text: PAT }] },
      'content, line 2',
    ],
    ['an agent prompt', { prompt: PAT }, 'prompt, line 1'],
    ['an agent output', { output: PAT }, 'output, line 1'],
  ])('%s as the result', (_label, toolResponse, place) => {
    const { stdout } = run({ tool_name: 'X', tool_response: toolResponse });
    expect(told(stdout)).toContain(`GitHub PAT (${place})`);
  });

  it.each([
    ['colour codes', `\u001b[32m${KINDS[1]?.[1]}\u001b[0m`],
    ['an escaped line break', `"a\\n${KINDS[1]?.[1]}"`],
    ['an assignment', `OPENAI_API_KEY=${KINDS[1]?.[1]}`],
  ])('finds an sk- key after %s', (_label, text) => {
    expect(told(run(bash(text)).stdout)).toContain('API key (sk-*)');
  });
});

describe('secret-filter.sh: sk- keys with hyphens', () => {
  /** Mixed characters with hyphens and underscores, as in the random part of a real key. */
  const mixed = (n: number) => 'a1B2-c3D4_e5F6g7'.repeat(Math.ceil(n / 16)).slice(0, n);
  const hex = (n: number) => '0123456789abcdef'.repeat(Math.ceil(n / 16)).slice(0, n);
  const MARK = ['T3Blb', 'kFJ'].join('');
  const openAi = (kind: string, n: number) => fake(`sk-${kind}-`, mixed(n) + MARK + mixed(n));
  const anthropic = (kind: string, rest: string) => fake(`sk-ant-${kind}-`, rest);

  const KEYS: Array<[string, string]> = [
    ['an Anthropic API key', anthropic('api03', `${mixed(93)}AA`)],
    ['an Anthropic admin key', anthropic('admin01', `${mixed(93)}AA`)],
    ['an Anthropic OAuth token', anthropic('oat01', `${mixed(93)}AA`)],
    ['an OpenAI project key', openAi('proj', 74)],
    ['a short OpenAI project key', openAi('proj', 20)],
    ['an OpenAI service account key', openAi('svcacct', 58)],
    ['an OpenAI admin key', openAi('admin', 58)],
    ['a former OpenAI key', fake('sk-', letters(20) + MARK + letters(20))],
    ['an OpenRouter key', fake('sk-or-v1-', hex(64))],
  ];

  it.each(KEYS)('%s: kind and line, never the value', (_label, value) => {
    for (const text of [`x\nKEY="${value}"`, `x\n\u001b[32m${value}\u001b[0m`, `x\n${value}`]) {
      const { stdout, stderr } = run(bash(text));
      expect(told(stdout)).toContain('API key (sk-*) (stdout, line 2)');
      for (const part of [value, value.slice(0, 16), value.slice(-12)]) {
        expect(stdout + stderr).not.toContain(part);
      }
    }
  });

  it.each([
    ['a package', 'sk-learn-contrib-hdbscan-0.8.33-cp311-manylinux2014_x86_64'],
    [
      'a CSS class',
      '.sk-folding-cube .sk-cube-grid__item--variant-Large-2x-with-shadow-and-border',
    ],
    ['a list of classes', 'sk-spinner sk-spinner-pulse sk-circle-fade-dot sk-chase-dot'],
    ['a branch', 'feat/sk-admin-2146-Move-the-release-check-in-front-of-the-build-step'],
    ['a service name', 'sk-service-Account-2-in-the-eu-central-1-region-of-the-production-cluster'],
    [
      'a project slug',
      'sk-proj-2026-Quarter-4-planning-notes-for-the-whole-platform-team-final-v2',
    ],
    ['a sentence in a slug', `sk-proj-${'long-slug-'.repeat(20)}`],
    ['a locale', 'sk-SK sk-sk-u-co-standard'],
    ['the bare prefixes', 'sk-ant- sk-ant-api03- sk-proj- sk-svcacct- sk-admin- sk-or-v1-'],
    ['a shortened Anthropic key', `${anthropic('api03', mixed(12))}...`],
    ['a shortened OpenAI key', `${fake('sk-proj-', mixed(24))}...`],
    ['a key in stars', anthropic('api03', '*'.repeat(95))],
    ['a key in x', anthropic('api03', 'x'.repeat(95))],
    ['a placeholder', anthropic('api03', 'your-key-goes-here-'.repeat(5))],
    ['a placeholder with digits', anthropic('api03', 'key-1-goes-here-'.repeat(6))],
    ['a placeholder with capitals', anthropic('api03', 'YOUR-key-goes-here-'.repeat(5))],
    ['a placeholder for OpenAI', fake('sk-proj-', 'your-project-key-goes-here-'.repeat(5))],
    [
      'the rule of a scanner',
      '\\b(sk-ant-api03-[a-zA-Z0-9_\\-]{93}AA) sk-(?:proj|admin)-[A-Za-z0-9_-]{74}',
    ],
    ['the fixed text alone', `keywords = ["${MARK.toLowerCase()}", "${MARK}"]`],
    ['the end of a word', `task-ant-api03-${mixed(95)} disk-proj-${mixed(40)}`],
    ['a prefix of no vendor', `sk-app-${mixed(95)}`],
    ['a prefix without a number', `sk-ant-farm-${'colony-'.repeat(14)}`],
    ['a short hexadecimal id', `sk-or-v1-${hex(40)}`],
    ['a template', `sk-ant-api03-\${ANTHROPIC_KEY} sk-proj-$OPENAI_KEY`],
  ])('no alarm for %s', (_label, text) => {
    silent(bash(`before ${text} after`));
  });
});

describe('secret-filter.sh: 530 KB of output', () => {
  // More than a pipe holds: `grep -q` left early here, and pipefail turned the hit into a miss.
  const filler = 'line of everyday 출력 with some words in it\n'.repeat(12_500);

  it.each([
    ['start', `${PAT}\n${filler}`, 1],
    ['middle', `${filler}${PAT}\n${filler}`, 12_501],
    ['end', `${filler}${PAT}`, 12_501],
  ])('finds one at the %s, five times out of five', (_where, text, line) => {
    expect(Buffer.byteLength(text)).toBeGreaterThan(530_000);
    for (let i = 0; i < 5; i++) {
      expect(told(run(bash(text)).stdout)).toContain(`GitHub PAT (stdout, line ${line})`);
    }
  });

  it('passes clean output through unchanged', () => {
    silent(bash(filler));
  });
});

describe('secret-filter.sh: no false alarm', () => {
  const hex = '0123456789abcdef'.repeat(4);
  it.each([
    ['a git hash', `commit ${hex.slice(0, 40)}`],
    ['a lock file entry', `"x@1.0.0", {}, "sha512-${letters(86)}=="]`],
    ['a task id', `task-${hex} disk-${hex} desk-${hex} risk-${hex}`],
    [
      'the pattern of a key',
      `/${'-'.repeat(5)}BEGIN.*PRIVATE KEY${'-'.repeat(5)}/ ghp_[a-zA-Z0-9]{36}`,
    ],
    ['a certificate', `${'-'.repeat(5)}BEGIN CERTIFICATE${'-'.repeat(5)}`],
    ['a public key', `${'-'.repeat(5)}BEGIN PUBLIC KEY${'-'.repeat(5)}`],
    ['a variable', 'curl -H "Authorization: Bearer $TOKEN"'],
    ['a word after Bearer', 'the Bearer authentication scheme'],
    ['a test log', '(pass) secret-filter.sh > finds a ghp_ token [12.00ms]'],
    ['a short prefix', 'AKIA sk- ghp_ npm_config_registry xoxb- dckr_pat_'],
  ])('%s', (_label, text) => {
    silent(bash(text));
  });

  it.each([
    ['an empty result', { stdout: '', stderr: '' }],
    ['a list', [1, 2]],
    ['nothing', null],
    ['a number', 7],
  ])('%s passes through', (_label, toolResponse) => {
    silent({ tool_name: 'Bash', tool_response: toolResponse });
  });
});
