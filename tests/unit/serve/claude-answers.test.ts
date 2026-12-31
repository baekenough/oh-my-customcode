/**
 * serve: agents, skills and guides written by the Claude CLI (#2148). The answers in
 * tests/fixtures/claude-answers were recorded with Claude Code 2.1.358 and the options below.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(import.meta.dir, '../../..');
const answer = (kind: string): string =>
  readFileSync(join(REPO, 'tests/fixtures/claude-answers', `${kind}.md`), 'utf8');

// Knows only options of the real CLI, as `claude --help` lists them, and waits for the end of stdin.
const STUB = `#!/bin/bash
printf '%s\\n' "$@" > "$STUB_DIR/args"
while [ $# -gt 0 ]; do
  case "$1" in
    -p | --print | --strict-mcp-config | --safe-mode | --no-session-persistence) ;;
    --tools) shift ;;
    -*) echo "error: unknown option '$1'" >&2; exit 1 ;;
  esac
  shift
done
cat > "$STUB_DIR/stdin"
cat "$STUB_DIR/answer"
`;

let dir: string;
let savedPath: string | undefined;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-answers-'));
  writeFileSync(join(dir, 'claude'), STUB);
  chmodSync(join(dir, 'claude'), 0o755);
  savedPath = process.env.PATH;
  process.env.PATH = `${dir}:${savedPath}`;
  process.env.STUB_DIR = dir;
  process.env.OMCUSTOM_PROJECT_ROOT = dir;
});

afterAll(() => {
  process.env.PATH = savedPath;
  delete process.env.STUB_DIR;
  delete process.env.OMCUSTOM_PROJECT_ROOT;
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => writeFileSync(join(dir, 'args'), ''));

async function analyze(route: string, text: string, input = "Review 'Go' code; $(touch x)") {
  writeFileSync(join(dir, 'answer'), text);
  const page = await import(
    join(REPO, 'packages/serve/src/routes', route, 'create/+page.server.ts')
  );
  const body = new FormData();
  body.set('input', input);
  return page.actions.analyze({
    request: new Request('http://localhost/', { method: 'POST', body }),
    url: new URL('http://localhost/'),
  });
}

const ROUTES: Array<[string, string]> = [
  ['agents', 'agent'],
  ['skills', 'skill'],
  ['guides', 'guide'],
];

describe('answers of the Claude CLI', () => {
  it('reads the recorded agent', async () => {
    const result = await analyze('agents', answer('agent'));
    expect(result).toMatchObject({
      mode: 'claude',
      name: 'db-redis-eviction-expert',
      model: 'sonnet',
      domain: 'universal',
      tools: ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Bash'],
    });
    expect(result.body).toStartWith('# Redis Eviction Tuning Expert');
  });

  it('reads the recorded skill', async () => {
    const result = await analyze('skills', answer('skill'));
    expect(result).toMatchObject({
      mode: 'claude',
      name: 'go-error-handling-best-practices',
      description: 'Review Go code for correct, idiomatic, and consistent error handling',
      scope: 'core',
      contextFork: false,
    });
    expect(result.body).toStartWith('## When to Use');
  });

  it('reads the recorded guide', async () => {
    const result = await analyze('guides', answer('guide'));
    expect(result.mode).toBe('claude');
    expect(result.body).toBe(answer('guide').trim());
  });

  it('reads an answer in a code block', async () => {
    const result = await analyze('skills', `\`\`\`markdown\n${answer('skill').trim()}\n\`\`\`\n`);
    expect(result).toMatchObject({ mode: 'claude', name: 'go-error-handling-best-practices' });
  });

  for (const [route] of ROUTES.slice(0, 2)) {
    it(`${route}: puts a description of several lines on one line`, async () => {
      const text =
        '---\nname: my-one\ndescription: |\n  First line\n  second\tline\n---\n\n# Body\n';
      expect((await analyze(route, text)).description).toBe('First line second line');
    });
  }

  for (const [route] of ROUTES) {
    for (const [what, text] of [
      ['an empty answer', ''],
      ['a plain sentence', 'I cannot create files here.'],
      ['frontmatter without a name', '---\nscope: core\n---\n\ntext'],
      ['frontmatter without a body', '---\nname: my-one\ndescription: x\n---\n'],
    ]) {
      it(`${route}: uses the keywords after ${what} (RA-06)`, async () => {
        const result = await analyze(route, text);
        expect(result.mode).toBe('keyword-fallback');
        expect(result.name).not.toBe('');
        expect(result.body).not.toBe('');
      });
    }

    it(`${route}: starts a process that can only answer`, async () => {
      await analyze(route, '');
      const args = readFileSync(join(dir, 'args'), 'utf8').split('\n');
      expect(args[args.indexOf('--tools') + 1]).toBe('');
      expect(args).toContain('--strict-mcp-config');
      expect(args).toContain('--safe-mode');
      const prompt = readFileSync(join(dir, 'stdin'), 'utf8');
      expect(prompt).toContain("Review 'Go' code; $(touch x)");
      expect(args.join('\n')).not.toContain('Review');
    });
  }
});
