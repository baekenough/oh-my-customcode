/** serve: a Claude CLI that ends before it has read the prompt is an error of the call, no more. */

import { afterEach, beforeEach, expect, it } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateGuideWithClaude } from '../../../packages/serve/src/lib/server/claude-cli.js';

/** Larger than any pipe buffer, so that the write is still going on when the process has ended. */
const LONG_PROMPT = 'x'.repeat(8 * 1024 * 1024);

let root: string;
let saved: { PATH: string | undefined; HOME: string | undefined };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'claude-cli-v2053-'));
  saved = { PATH: process.env.PATH, HOME: process.env.HOME };
  const bin = join(root, 'bin');
  mkdirSync(bin);
  // Leaves a mark that it ran, and reads nothing of its input
  writeFileSync(join(bin, 'claude'), `#!/bin/sh\n: > "${join(root, 'ran')}"\nexit 3\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  // No folder of a real CLI on it
  process.env.PATH = `${bin}:/usr/bin:/bin`;
  process.env.HOME = join(root, 'home');
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

it('reports the exit code of a CLI that ends without reading the prompt', async () => {
  await expect(generateGuideWithClaude(LONG_PROMPT, root)).rejects.toMatchObject({ code: 3 });
  expect(existsSync(join(root, 'ran'))).toBe(true);
});
