import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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

/**
 * playwright-compress.sh: PostToolUse on the browser tools (v2.0.52).
 *
 * Measured with Claude Code 2.1.358, `claude -p`, haiku, a local MCP server with an invented page:
 * `tool_response` of an MCP tool is the LIST of content blocks, and a replacement counts only inside
 * `hookSpecificOutput`. With `updatedMCPToolOutput` at the top level the model got the whole page.
 * `claude` is a stub here: no page leaves the machine.
 */
const SCRIPT = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/playwright-compress.sh'
);

let lab: string;
let bin: string;
beforeEach(() => {
  lab = realpathSync(mkdtempSync(join(tmpdir(), 'omcc playwright (')));
  bin = join(lab, 'bin');
  mkdirSync(bin);
  for (const name of 'bash cat jq grep sort comm tr head sed awk'.split(' ')) {
    const real = Bun.which(name);
    if (real) symlinkSync(real, join(bin, name));
  }
  summary('A SHORT SUMMARY');
});
afterEach(() => rmSync(lab, { recursive: true, force: true }));

/** The stub keeps what it was sent and prints `text`. */
function summary(text: string, exit = 0): void {
  writeFileSync(join(lab, 'summary'), text);
  const body = `cat > '${lab}/sent'\nprintf '%s\\n' "$*" > '${lab}/arguments'\ncat '${lab}/summary'\nexit ${exit}`;
  writeFileSync(join(bin, 'claude'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}
const sent = () => existsSync(join(lab, 'sent'));

const FILLER = 'an invented line of a page\n'.repeat(150);
const page = (text: string) => `${text}\n${FILLER}`;
const ON = { OMCUSTOM_PLAYWRIGHT_COMPRESS: 'on' };
const blocks = (text: string) => [{ type: 'text', text }];

function run(response: unknown, more: object = {}, env: Record<string, string> = ON) {
  const input = JSON.stringify({
    hook_event_name: 'PostToolUse',
    tool_name: 'mcp__playwright__browser_snapshot',
    tool_input: { element: 'PRIVATE-INPUT' },
    tool_response: response,
    mcp_server: { name: 'playwright' },
    ...more,
  });
  const child = Bun.spawnSync(['/bin/bash', SCRIPT], {
    stdin: new TextEncoder().encode(input),
    env: { PATH: bin, HOME: lab, LANG: 'en_US.UTF-8', ...env },
  });
  expect(child.exitCode).toBe(0);
  return child.stdout.toString();
}
/** The replacement; the object must hold it and nothing else. */
function replaced(out: string): string {
  const parsed = JSON.parse(out);
  expect(parsed).toEqual({
    hookSpecificOutput: { hookEventName: 'PostToolUse', updatedToolOutput: expect.any(String) },
  });
  return parsed.hookSpecificOutput.updatedToolOutput;
}

describe('playwright-compress.sh: the form that Claude Code applies', () => {
  it('replaces the measured list of text blocks, and prints nothing of the input', () => {
    const out = run([...blocks(page('- heading "One"')), ...blocks('- heading "Two"')]);
    expect(replaced(out)).toBe('A SHORT SUMMARY');
    expect(out).not.toContain('PRIVATE-INPUT');
    const text = readFileSync(join(lab, 'sent'), 'utf-8');
    expect(text).toContain('heading "One"');
    expect(text).toContain('heading "Two"');
  });

  it.each([
    ['a text', page('x')],
    ['an object with a list', { content: blocks(page('x')) }],
  ])('still takes %s', (_label, response) => {
    expect(replaced(run(response))).toBe('A SHORT SUMMARY');
  });

  it('a page with an image stays as it is: a text in its place would lose the image', () => {
    const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    expect(run([...blocks(page('x')), image])).toBe('');
    expect(sent()).toBe(false);
  });

  it('a short page stays, and is sent nowhere', () => {
    expect(run(blocks('tiny'))).toBe('');
    expect(sent()).toBe(false);
  });

  it('the result of a tool that is no MCP tool stays', () => {
    for (const tool_name of ['Bash', 'Read', undefined]) {
      expect(run(page('x'), { tool_name })).toBe('');
    }
    expect(sent()).toBe(false);
  });
});

describe('playwright-compress.sh: references of elements', () => {
  it.each([
    ['Playwright', '- button "Go" [ref=e12]', '[ref=e12]'],
    ['Playwright, in a frame', '- button "Go" [ref=f1e3] [cursor=pointer]', '[ref=f1e3]'],
    ['quoted', '<button ref="e42">', 'ref="e42"'],
    ['Claude in Chrome', 'button "Go" [ref_7]', 'ref_7'],
  ])('%s: one that the summary lost is added', (_label, line, ref) => {
    expect(replaced(run(blocks(page(line))))).toBe(`A SHORT SUMMARY\n\n[Preserved refs]: ${ref}`);
  });

  it('one that the summary kept is not added, and a longer one does not count as kept', () => {
    summary('Go is [ref=e1], next [ref=e22] and ref_12');
    const text = replaced(run(blocks(page('[ref=e1] [ref=e2] [ref=e22] ref_1 ref_12'))));
    expect(text.split('[Preserved refs]:')[1]?.trim().split(' ')).toEqual(['[ref=e2]', 'ref_1']);
  });

  it('the end of an href is no reference', () => {
    expect(replaced(run(blocks(page('<a href="https://example.invalid/x">x</a>'))))).toBe(
      'A SHORT SUMMARY'
    );
  });

  it('the model that reads the page gets no tools, no servers and no hooks', () => {
    run(blocks(page('x')));
    const used = readFileSync(join(lab, 'arguments'), 'utf-8');
    for (const option of ['--tools  ', '--safe-mode ']) {
      expect(used).toContain(option);
    }
  });

  it('a page of a thousand references is done in time', () => {
    const many = Array.from(
      { length: 1000 },
      (_, i) => `- link "a long invented name ${i}" [ref=e${i}]`
    );
    const start = performance.now();
    expect(replaced(run(blocks(many.join('\n'))))).toContain(' [ref=e999]');
    expect(performance.now() - start).toBeLessThan(3000);
  });
});

describe('playwright-compress.sh: when there is no usable summary, the page stays', () => {
  it.each([
    ['is empty', '', 0],
    ['is white space', ' \n\t\n', 0],
    ['fails', 'half a summ', 1],
    ['is as long as the page', 'y'.repeat(5000), 0],
  ])('the summary %s', (_label, text, exit) => {
    summary(text, exit);
    expect(run(blocks(page('[ref=e1]')))).toBe('');
    expect(sent()).toBe(true);
  });

  it('claude is not installed', () => {
    rmSync(join(bin, 'claude'));
    expect(run(blocks(page('x')))).toBe('');
  });
});

describe('playwright-compress.sh: off unless OMCUSTOM_PLAYWRIGHT_COMPRESS turns it on', () => {
  const value = (text: string) => ({ OMCUSTOM_PLAYWRIGHT_COMPRESS: text });

  it.each([
    ['unset', {}],
    ['empty', value('')],
    ...['off', '0', 'true', 'ON', ' on'].map((text) => [text, value(text)] as const),
  ] as Array<[string, Record<string, string>]>)('%s: nothing is sent or printed', (_label, env) => {
    expect(run(blocks(page('x')), {}, env)).toBe('');
    expect(sent()).toBe(false);
  });

  it('off: stdin is read to its end', () => {
    const child = Bun.spawnSync(
      [
        '/bin/bash',
        '-c',
        'set -o pipefail; head -c 300000 /dev/zero | /bin/bash "$1"',
        '-',
        SCRIPT,
      ],
      { env: { PATH: bin, HOME: lab } }
    );
    expect([child.exitCode, child.stdout.toString()]).toEqual([0, '']);
  });

  it.each(['1', 'on'])('%s: the page is summarized', (text) => {
    expect(replaced(run(blocks(page('x')), {}, value(text)))).toBe('A SHORT SUMMARY');
  });
});
