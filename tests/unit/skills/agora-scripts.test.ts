import { afterAll, describe, expect, it } from 'bun:test';
import { type ChildProcess, exec, execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execAsync = promisify(exec);

/**
 * Return the trimmed stdout of `pgrep -f <pattern>`, or '' when pgrep finds
 * no match (pgrep exits 1 on no-match, which `exec` surfaces as a rejection —
 * that rejection IS the "no survivors" success case for F1 regression tests).
 */
async function pgrepMatches(pattern: string): Promise<string> {
  try {
    const { stdout } = await execAsync(`pgrep -f '${pattern}'`);
    return stdout.trim();
  } catch {
    return '';
  }
}

/**
 * Poll `pgrepMatches(pattern)` every 25 ms and return '' as soon as three
 * consecutive samples are empty (a single empty sample can race a process that
 * is mid-teardown). If the deadline passes first, return the last non-empty
 * result so the caller's `.toBe('')` fails with the surviving PIDs. Replaces a
 * fixed 500 ms grace sleep: the common case (already reaped) now returns in
 * ~75 ms, while a genuine survivor is still reported after at most `deadlineMs`.
 */
async function pgrepUntilGone(pattern: string, deadlineMs = 500): Promise<string> {
  const deadline = Date.now() + deadlineMs;
  let consecutiveEmpty = 0;
  let last = '';
  while (true) {
    last = await pgrepMatches(pattern);
    if (last === '') {
      consecutiveEmpty += 1;
      if (consecutiveEmpty >= 3) {
        return '';
      }
    } else {
      consecutiveEmpty = 0;
    }
    if (Date.now() >= deadline) {
      return last;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * Collision-proof suffix for temp-path names. `Date.now()` alone collides when
 * two tests in a concurrent describe pick the same prefix within one ms.
 */
function uniqueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const SCRIPTS_DIR = resolve(import.meta.dir, '../../../.claude/skills/agora/scripts');
const FIXTURES_DIR = resolve(import.meta.dir, '../../fixtures/agora');

const AGORA_SCRIPT = join(SCRIPTS_DIR, 'agora.sh');

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Run a skill script by spawning bash with the script path and arguments.
 * Same spawn/stdin/collect body as runHookScript in tests/unit/core/hooks-scripts.test.ts;
 * the only addition is the `args` array, because agora scripts dispatch on subcommands.
 */
function runScript(
  scriptPath: string,
  args: string[],
  stdinInput: string,
  env?: EnvOverrides,
  cwd?: string
): Promise<ScriptResult> {
  return new Promise((resolve_) => {
    const childEnv: NodeJS.ProcessEnv = mergeChildEnv(process.env, env);
    const child = spawn('bash', [scriptPath, ...args], {
      env: childEnv,
      cwd: cwd ?? tmpdir(),
    });

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.on('close', (code: number | null) => {
      resolve_({ stdout, stderr, exitCode: code ?? -1 });
    });

    child.stdin.write(stdinInput);
    child.stdin.end();
  });
}

/** Run bash syntax check on a script file. */
function bashSyntaxCheck(scriptPath: string): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((res) => {
    const child = spawn('bash', ['-n', scriptPath]);
    let stderr = '';
    child.stderr.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('close', (code: number | null) => res({ exitCode: code ?? -1, stderr }));
  });
}

/** Read a state fixture as a raw JSON string for stdin injection. */
async function stateFixture(name: string): Promise<string> {
  return readFile(join(FIXTURES_DIR, `${name}.json`), 'utf-8');
}

// -------------------------------------------------------------------
// agora.sh --decide-stop  (spec §9)
// -------------------------------------------------------------------

describe('agora.sh --decide-stop', () => {
  it('should pass bash syntax check', async () => {
    const { exitCode, stderr } = await bashSyntaxCheck(AGORA_SCRIPT);
    expect(exitCode).toBe(0);
    if (stderr) console.warn('Syntax warnings:', stderr);
  });

  it('returns CONSENSUS when consensus is UNANIMOUS and verdict is BUILD_WITH_CHANGES', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-consensus')
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('CONSENSUS');
  });

  it('returns STALLED when two consecutive rounds add no findings at an unchanged max_severity', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-stalled')
    );
    expect(result.stdout.trim()).toBe('STALLED');
  });

  it('returns MAX_ROUNDS when round equals max_rounds', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-max-rounds')
    );
    expect(result.stdout.trim()).toBe('MAX_ROUNDS');
  });

  it('returns USER when stop is already set to USER by the gate', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-user')
    );
    expect(result.stdout.trim()).toBe('USER');
  });

  it('returns CONTINUE for an ordinary in-progress session', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-continue')
    );
    expect(result.stdout.trim()).toBe('CONTINUE');
  });

  // spec §9: unanimity on REDESIGN is "the draft was discarded", not "we reached a conclusion".
  // The judge's rewritten draft must get another round of scrutiny.
  it('returns CONTINUE for UNANIMOUS + REDESIGN (NOT a consensus stop)', async () => {
    const result = await runScript(
      AGORA_SCRIPT,
      ['--decide-stop'],
      await stateFixture('state-unanimous-redesign')
    );
    expect(result.stdout.trim()).toBe('CONTINUE');
    expect(result.stdout.trim()).not.toBe('CONSENSUS');
  });

  it('returns CONTINUE for UNANIMOUS + ABANDON (NOT a consensus stop)', async () => {
    const state = JSON.parse(await stateFixture('state-unanimous-redesign'));
    state.history[1].verdict = 'ABANDON';
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], JSON.stringify(state));
    expect(result.stdout.trim()).toBe('CONTINUE');
  });

  it('does not report STALLED when max_severity changed between the two quiet rounds', async () => {
    const state = JSON.parse(await stateFixture('state-stalled'));
    state.history[3].max_severity = 'MEDIUM';
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], JSON.stringify(state));
    expect(result.stdout.trim()).toBe('CONTINUE');
  });

  it('does not report STALLED with only one quiet round', async () => {
    const state = JSON.parse(await stateFixture('state-stalled'));
    state.history[2].new_findings = 2;
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], JSON.stringify(state));
    expect(result.stdout.trim()).toBe('CONTINUE');
  });

  it('prefers CONSENSUS over MAX_ROUNDS when both hold', async () => {
    const state = JSON.parse(await stateFixture('state-consensus'));
    state.max_rounds = 3;
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], JSON.stringify(state));
    expect(result.stdout.trim()).toBe('CONSENSUS');
  });

  it('exits 0 and returns CONTINUE on an empty history', async () => {
    const state = { round: 0, max_rounds: 5, mode: 'gated', history: [], stop: null };
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], JSON.stringify(state));
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('CONTINUE');
  });

  it('exits non-zero on malformed JSON stdin', async () => {
    const result = await runScript(AGORA_SCRIPT, ['--decide-stop'], 'not json');
    expect(result.exitCode).not.toBe(0);
  });

  // spec §9: the decision function must be pure — no filesystem, no network.
  it('never touches the filesystem in the decide_stop function body (source guard)', async () => {
    const src = await readFile(AGORA_SCRIPT, 'utf-8');
    const body = src.slice(src.indexOf('decide_stop()'), src.indexOf('# --- end decide_stop ---'));
    expect(body.length).toBeGreaterThan(0);
    expect(body).not.toMatch(/\bcurl\b|\bwget\b/);
    expect(body).not.toMatch(/>\s*"\$/);
    expect(body).not.toContain('mkdir');
  });
});

const ANONYMIZE_SCRIPT = join(SCRIPTS_DIR, 'anonymize.sh');

const VENDOR_IDS = ['claude:claude-opus-4-8', 'omx:default', 'agy:gemini-4-neon-high'];

// -------------------------------------------------------------------
// anonymize.sh --shuffle  (spec §7, §12-(2), §12-(3))
// -------------------------------------------------------------------

describe('anonymize.sh shuffle', () => {
  it('should pass bash syntax check', async () => {
    const { exitCode } = await bashSyntaxCheck(ANONYMIZE_SCRIPT);
    expect(exitCode).toBe(0);
  });

  it('assigns every vendor exactly one label', async () => {
    const result = await runScript(
      ANONYMIZE_SCRIPT,
      ['--shuffle', 'agora-1-r1', ...VENDOR_IDS],
      ''
    );
    expect(result.exitCode).toBe(0);
    const map = JSON.parse(result.stdout.trim());
    expect(Object.keys(map).sort()).toEqual(['A', 'B', 'C']);
    expect(Object.values(map).sort()).toEqual([...VENDOR_IDS].sort());
  });

  // spec §12-(3): the audit-ability claim in §7 only holds if the shuffle is reproducible.
  it('produces an identical map for the same seed (reproducibility)', async () => {
    const a = await runScript(
      ANONYMIZE_SCRIPT,
      ['--shuffle', 'agora-1755230400-r2', ...VENDOR_IDS],
      ''
    );
    const b = await runScript(
      ANONYMIZE_SCRIPT,
      ['--shuffle', 'agora-1755230400-r2', ...VENDOR_IDS],
      ''
    );
    expect(a.stdout.trim()).toBe(b.stdout.trim());
    expect(a.stdout.trim().length).toBeGreaterThan(0);
  });

  it('produces different maps across a range of seeds (not a constant permutation)', async () => {
    const seen = new Set<string>();
    for (let k = 1; k <= 20; k++) {
      const r = await runScript(
        ANONYMIZE_SCRIPT,
        ['--shuffle', `agora-seed-${k}-r1`, ...VENDOR_IDS],
        ''
      );
      seen.add(r.stdout.trim());
    }
    expect(seen.size).toBeGreaterThan(1);
  });

  // spec §12-(2): if a vendor skews toward a label, the judge can infer identity from position.
  // NOTE (deviation from brief, documented in task-2-report.md): the sample size was reduced
  // from the brief's 3000 to 600 per controller ruling (2026-08-15) — 600 keeps 2.6σ of
  // detection power (expected 200/cell, ±15% tolerance = 170~230). `--shuffle-many` originally
  // shelled out to `shasum` per Fisher-Yates swap (2 subprocess pipelines per shuffle, 1200
  // total for 600 shuffles of 3 vendors), which pushed CI runtime past the 40s timeout (#1724).
  // `shuffle_many` (anonymize.sh) now hashes every swap of the whole batch in one perl process
  // instead — same algorithm, same output, ~0.1s instead of tens of seconds — so the timeout
  // below is tightened accordingly. Only the timeout and sample-size parameters changed; the
  // assertions' shape and the shuffle algorithm are unchanged from the brief.
  it('distributes labels uniformly over 600 shuffles', async () => {
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '600', ...VENDOR_IDS], '');
    expect(result.exitCode).toBe(0);

    const lines = result.stdout.trim().split('\n');
    expect(lines.length).toBe(600);

    const counts: Record<string, Record<string, number>> = {};
    for (const vendor of VENDOR_IDS) counts[vendor] = { A: 0, B: 0, C: 0 };

    for (const line of lines) {
      const map = JSON.parse(line) as Record<string, string>;
      for (const [label, vendor] of Object.entries(map)) {
        counts[vendor][label] += 1;
      }
    }

    // Expected 200 per cell; ±15% tolerance keeps this deterministic-stable, not flaky.
    for (const vendor of VENDOR_IDS) {
      for (const label of ['A', 'B', 'C']) {
        expect(counts[vendor][label]).toBeGreaterThan(170);
        expect(counts[vendor][label]).toBeLessThan(230);
      }
    }
  }, 10_000);

  // #1724: `--shuffle-many N` must stay byte-identical to N sequential `--shuffle
  // agora-shuffle-k` calls — the batched hashing path (shuffle_many/hash_hex_stream) is an
  // implementation detail, not a behavior change.
  it('produces the same output as N sequential --shuffle calls, per line', async () => {
    const many3 = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '30', ...VENDOR_IDS], '');
    expect(many3.exitCode).toBe(0);
    const lines3 = many3.stdout.trim().split('\n');
    expect(lines3.length).toBe(30);
    for (let k = 1; k <= 30; k++) {
      const single = await runScript(
        ANONYMIZE_SCRIPT,
        ['--shuffle', `agora-shuffle-${k}`, ...VENDOR_IDS],
        ''
      );
      expect(lines3[k - 1]).toBe(single.stdout.trim());
    }

    const two = [VENDOR_IDS[0], VENDOR_IDS[2]];
    const many2 = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '10', ...two], '');
    expect(many2.exitCode).toBe(0);
    const lines2 = many2.stdout.trim().split('\n');
    expect(lines2.length).toBe(10);
    for (let k = 1; k <= 10; k++) {
      const single = await runScript(
        ANONYMIZE_SCRIPT,
        ['--shuffle', `agora-shuffle-${k}`, ...two],
        ''
      );
      expect(lines2[k - 1]).toBe(single.stdout.trim());
    }
  }, 15_000);

  // #1724: fixed baseline, re-pinned by substitution equivalence (#1985) — measured via
  // `bash anonymize.sh --shuffle-many 600 claude:claude-opus-4-8 omx:default \
  //   agy:gemini-4-neon-high | shasum -a 256 | cut -c1-16`.
  // Pins the batched-hashing rewrite to the exact same permutations as the subprocess-per-swap
  // implementation it replaces (a uniformity-distribution check alone cannot catch a
  // consistently-wrong-but-still-uniform shuffle).
  //
  // Re-pin (#1985, agy identity agy:gemini-3.1-pro-high -> agy:gemini-4-neon-high): the
  // permutation never reads the vendor strings (anonymize.sh hash_int hashes seed:counter only;
  // the strings are only placed afterwards). So (i) the pre-change script with the OLD identity
  // still produced the old pin 654b0eb042bc97b7, (ii) that output with the identity substituted
  // byte-for-byte hashed to dfbf271375209f1c, and (iii) the changed script with the NEW identity
  // produced byte-identical output (cmp) and the same hash. The old pin traced back to the
  // pre-#1724 original, so this one does too, through (ii).
  it('matches the substitution-equivalent fixed-seed output hash (regression pin)', async () => {
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '600', ...VENDOR_IDS], '');
    expect(result.exitCode).toBe(0);
    const hash = createHash('sha256').update(result.stdout).digest('hex');
    expect(hash.slice(0, 16)).toBe('dfbf271375209f1c');
  }, 10_000);

  // Same fixed-baseline pin as above, for the 2-vendor path (per_row=1, the
  // shortest non-trivial swap sequence) — re-pinned the same way (#1985): the
  // pre-change script gave the old pin 7201dfb09e4a4a9f for `claude:claude-opus-4-8
  // agy:gemini-3.1-pro-high`; substituting the identity in that output gave
  // 8b339a7e92d25aed, and the changed script's `--shuffle-many 600
  // claude:claude-opus-4-8 agy:gemini-4-neon-high` output was byte-identical.
  it('matches the substitution-equivalent fixed-seed output hash for the 2-vendor path (regression pin)', async () => {
    const two = [VENDOR_IDS[0], VENDOR_IDS[2]];
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '600', ...two], '');
    expect(result.exitCode).toBe(0);
    const hash = createHash('sha256').update(result.stdout).digest('hex');
    expect(hash.slice(0, 16)).toBe('8b339a7e92d25aed');
  }, 10_000);

  // #1724 review M1: a non-integer count must fail loudly (64/EX_USAGE) with
  // no output at all, instead of the original script's mix of silent rc-0
  // (short-circuited by `[ "$count" -ge 1 ] || return 0` failing internally)
  // and, for some shapes, an uncaught arithmetic error from deep inside the
  // batching loop.
  it('rejects a non-integer --shuffle-many count with exit 64 and no output', async () => {
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', 'abc', ...VENDOR_IDS], '');
    expect(result.exitCode).toBe(64);
    expect(result.stderr).toContain(
      'anonymize.sh: --shuffle-many count must be a non-negative integer'
    );
    expect(result.stdout).toBe('');
  });

  // #1724 review M1: count=0 is a legitimate empty batch, not an error —
  // must stay exit 0 with no output, exactly as the original script.
  it('accepts --shuffle-many count 0 with exit 0 and no output', async () => {
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle-many', '0', ...VENDOR_IDS], '');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  // spec §7: a missing vendor drops out of `map`, leaving fewer than 3 entries.
  it('emits a 2-entry map when only two vendors responded', async () => {
    const two = [VENDOR_IDS[0], VENDOR_IDS[2]];
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle', 'agora-1-r3', ...two], '');
    const map = JSON.parse(result.stdout.trim());
    expect(Object.keys(map).sort()).toEqual(['A', 'B']);
    expect(Object.values(map).sort()).toEqual([...two].sort());
  });

  it('emits a 1-entry map when only one vendor responded', async () => {
    const result = await runScript(
      ANONYMIZE_SCRIPT,
      ['--shuffle', 'agora-1-r4', VENDOR_IDS[1]],
      ''
    );
    const map = JSON.parse(result.stdout.trim());
    expect(map).toEqual({ A: VENDOR_IDS[1] });
  });

  it('exits non-zero when no vendors are supplied', async () => {
    const result = await runScript(ANONYMIZE_SCRIPT, ['--shuffle', 'agora-1-r5'], '');
    expect(result.exitCode).not.toBe(0);
  });
});

// F2: parse AGORA_BANNED_PATTERNS directly out of anonymize.sh instead of
// hand-maintaining a second copy of the same regex here. Two independently
// maintained definitions of "what counts as a fingerprint" WILL drift — that
// is exactly what happened before this fix (this constant still had
// opus/sonnet/flash/mapping/raw\/ long after the shell guard had moved on).
// Safe to parse because the shell value is a single-quoted, single-line
// literal with no shell interpolation/escaping inside it — group 1 IS the
// pattern, verbatim, and works unmodified as a JS RegExp source.
function loadBannedFingerprintPattern(scriptPath: string): RegExp {
  const src = readFileSync(scriptPath, 'utf-8');
  const match = src.match(/^AGORA_BANNED_PATTERNS='([^']*)'$/m);
  if (!match) {
    throw new Error(
      `could not find AGORA_BANNED_PATTERNS in ${scriptPath} — this test's sync with the shell guard broke`
    );
  }
  return new RegExp(match[1], 'i');
}

const BANNED_FINGERPRINT = loadBannedFingerprintPattern(ANONYMIZE_SCRIPT);

/**
 * anonymize.sh's fingerprint-guard SCOPE, extracted the same way
 * loadBannedFingerprintPattern extracts the pattern: read the shell's own jq
 * program out of its source instead of restating it here.
 *
 * A hand-written mirror of this scope is what the note above F2 warned about,
 * and it drifted exactly as predicted: the previous copy still described the
 * scope as `{reviewers, prior: [...| {reviewers}]}` long after the shell had
 * (a) pulled judge-authored `prior_rounds[].draft` / `.verdict` INTO scope and
 * (b) added the Ruling-10 operator-vocabulary scrub in front of the scan. The
 * mirror therefore called a bundle clean that the shell would have aborted on.
 *
 * Extraction is safe for the same reason F2's is: the jq program is a single
 * shell-single-quoted literal with no interpolation and no `'` inside it, so
 * group 1 IS the program, verbatim, and runs unmodified under `jq`.
 */
function loadVendorDerivedFilter(scriptPath: string): string {
  const src = readFileSync(scriptPath, 'utf-8');
  const match = src.match(
    /jq -c --arg t "\$topic" --argjson ag "\$agenda" --argjson att "\$attachments" '([^']*)'/
  );
  if (!match) {
    throw new Error(
      `could not find the vendor-derived jq filter in ${scriptPath} — this test's sync with the shell guard broke`
    );
  }
  return match[1];
}

const VENDOR_DERIVED_FILTER = loadVendorDerivedFilter(ANONYMIZE_SCRIPT);

/** Run `jq` with the given argv, feeding `stdinInput` on stdin. */
function runJq(args: string[], stdinInput: string): Promise<ScriptResult> {
  return new Promise((resolve_) => {
    const child = spawn('jq', args);
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => {
      stdout += c.toString();
    });
    child.stderr.on('data', (c: Buffer) => {
      stderr += c.toString();
    });
    child.on('close', (code: number | null) => resolve_({ stdout, stderr, exitCode: code ?? -1 }));
    child.stdin.write(stdinInput);
    child.stdin.end();
  });
}

/**
 * Reduce a bundle to exactly the text anonymize.sh scans — by RUNNING the
 * shell's own filter, not by re-describing it. The operator vocabulary the
 * filter scrubs out is taken from the bundle's own topic/agenda/attachments,
 * which is precisely what build_bundle passes through --topic/--agenda/
 * --attachments when it writes that bundle.
 */
async function vendorDerivedText(bundle: {
  topic?: unknown;
  agenda?: unknown;
  attachments?: unknown;
  reviewers: unknown;
  prior_rounds?: unknown;
}): Promise<string> {
  const result = await runJq(
    [
      '-c',
      '--arg',
      't',
      String(bundle.topic ?? ''),
      '--argjson',
      'ag',
      JSON.stringify(bundle.agenda ?? []),
      '--argjson',
      'att',
      JSON.stringify(bundle.attachments ?? []),
      VENDOR_DERIVED_FILTER,
    ],
    JSON.stringify(bundle)
  );
  if (result.exitCode !== 0) {
    throw new Error(`vendor-derived filter failed (rc=${result.exitCode}): ${result.stderr}`);
  }
  return result.stdout.trim();
}

/** Create an isolated session dir seeded with a raw fixture tree. */
async function makeSession(rawFixture: string): Promise<string> {
  const dir = join(tmpdir(), `agora-sess-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(join(dir, 'SEALED'), { recursive: true });
  await cp(join(FIXTURES_DIR, rawFixture), join(dir, 'SEALED', 'raw'), { recursive: true });
  return dir;
}

// -------------------------------------------------------------------
// anonymize.sh --build  (spec §5, §6, §12-(1))
// -------------------------------------------------------------------

describe('anonymize.sh --build', () => {
  it('writes both the sealed mapping and the anonymous bundle', async () => {
    const dir = await makeSession('raw');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1755230400-r1',
          '--topic',
          '세션 메모리를 SQLite로 이전할 것인가',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);

      const mapping = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8'));
      expect(mapping.round).toBe(1);
      expect(mapping.seed).toBe('agora-1755230400-r1');
      expect(Object.keys(mapping.map).sort()).toEqual(['A', 'B', 'C']);

      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.round).toBe(1);
      expect(bundle.topic).toBe('세션 메모리를 SQLite로 이전할 것인가');
      expect(bundle.agenda).toEqual([]);
      expect(bundle.prior_rounds).toEqual([]);
      expect(bundle.reviewers.map((r: { label: string }) => r.label)).toEqual(['A', 'B', 'C']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §12-(1): THE core safety test. A leak here is a trust-boundary collapse.
  it('produces a bundle carrying no vendor fingerprint whatsoever', async () => {
    const dir = await makeSession('raw');
    try {
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(await vendorDerivedText(bundle)).not.toMatch(BANNED_FINGERPRINT);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11: fingerprint detection is NOT retried — it aborts.
  it('aborts with a fingerprint error instead of writing a leaky bundle', async () => {
    const dir = await makeSession('raw-leaky');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('AGORA_FINGERPRINT_DETECTED');

      // spec §12-(1): a leak must never touch a trust-boundary path, not even
      // transiently. Both SEALED/mapping (who-said-what metadata) and anon/ (the
      // leaky bundle itself) must be entirely absent after an abort — a
      // write-then-delete implementation would leave a window where the leak is
      // a real file on disk, and could leave an orphaned mapping with no bundle.
      expect(existsSync(join(dir, 'anon/round-1.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/mapping/round-1.json'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // I1: a bare "Claude" self-reference with no model name attached is the most
  // common form of a reviewer's first-person self-identification, and must trip
  // the guard exactly like the "Claude Opus" case above.
  it('detects a bare "Claude" self-reference with no model name attached', async () => {
    const dir = await makeSession('raw-leaky-bare-claude');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('AGORA_FINGERPRINT_DETECTED');
      expect(existsSync(join(dir, 'anon/round-1.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/mapping/round-1.json'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // I3 (Ruling 10): the fingerprint guard is scoped to vendor-derived content
  // only (reviewers + prior_rounds). An operator's own topic naming a
  // vendor/model is the discussion subject, not a leak, and must not abort.
  it('does not trip the fingerprint guard on an operator-authored topic naming a vendor', async () => {
    const dir = await makeSession('raw');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          'Should we adopt Gemini 3 Pro?',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('AGORA_FINGERPRINT_DETECTED');

      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.topic).toBe('Should we adopt Gemini 3 Pro?');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // I2: prior-round data that EXISTS but fails to parse is an integrity problem,
  // not an absent round — the build must fail loudly instead of silently
  // dropping the round from prior_rounds[], and must not leave partial output.
  it('fails the build instead of silently dropping a round when prior-round data is corrupt', async () => {
    const dir = await makeSession('raw');
    try {
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-2'), {
        recursive: true,
      });
      // Corrupt round 1's sealed mapping AFTER it was validly written — files
      // present but unreadable, distinct from "no prior round yet" (missing).
      await writeFile(join(dir, 'SEALED/mapping/round-1.json'), 'not json');

      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '2',
          '--seed',
          'agora-1-r2',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).not.toBe(0);
      expect(existsSync(join(dir, 'anon/round-2.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/mapping/round-2.json'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // F1 (Ruling 10 gap): the judge is the anonymization SUBJECT, not an
  // anonymized party (spec §8) — its draft may legitimately quote the
  // operator's own topic. A round-1 topic naming a vendor, echoed into the
  // judge's round-1 draft, must not re-trip the guard when round 2 carries
  // that draft in prior_rounds[0].draft.
  it('does not trip the fingerprint guard when the judge draft quotes the operator topic in prior_rounds', async () => {
    const dir = await makeSession('raw');
    try {
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          'Should we adopt Gemini 3 Pro?',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-2'), {
        recursive: true,
      });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'verdict/round-1.json'),
        JSON.stringify({
          round: 1,
          verdict: 'BUILD_WITH_CHANGES',
          draft: 'Adopting Gemini 3 Pro would require re-validating the shuffle seed strategy.',
        })
      );

      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '2',
          '--seed',
          'agora-1-r2',
          '--topic',
          'Should we adopt Gemini 3 Pro?',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('AGORA_FINGERPRINT_DETECTED');

      const b2 = JSON.parse(await readFile(join(dir, 'anon/round-2.json'), 'utf-8'));
      expect(b2.prior_rounds[0].draft).toContain('Gemini 3 Pro');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // F1 reverse: proves the narrowed scope ({reviewers, prior: [...|
  // {reviewers}]}) did NOT accidentally drop prior-round REVIEWER content
  // from the guard's view along with judge draft/verdict. A vendor
  // fingerprint carried in prior_rounds[0].reviewers[].rationale must still
  // abort round 2 — paired with the no-abort test above so the F1 narrowing
  // is neither too wide (judge text) nor too narrow (reviewer text).
  it('still detects a vendor fingerprint carried in prior_rounds[].reviewers[]', async () => {
    const dir = await makeSession('raw');
    try {
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-2'), {
        recursive: true,
      });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'verdict/round-1.json'),
        JSON.stringify({ round: 1, verdict: 'BUILD_WITH_CHANGES', draft: '## 통합 초안 1' })
      );

      // Simulate a fingerprint entering the already-sealed round-1 bundle
      // after the fact — it must still be caught once it propagates into
      // round 2's prior_rounds[0].reviewers[] via relabel_prior.
      const b1 = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      b1.reviewers[0].rationale = 'As Claude noted earlier, this is correct.';
      await writeFile(join(dir, 'anon/round-1.json'), JSON.stringify(b1));

      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '2',
          '--seed',
          'agora-1-r2',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toContain('AGORA_FINGERPRINT_DETECTED');
      expect(existsSync(join(dir, 'anon/round-2.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/mapping/round-2.json'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Controller Judgment A narrows AGORA_BANNED_PATTERNS to avoid tripping on ordinary
  // review prose ("mapping", "flash", "opus", "sonnet" as bare English words). This is
  // the proof that the narrowed pattern still lets a genuinely benign response through —
  // paired with the two tests above (real leak / no leak at all) so the guard is neither
  // too narrow nor too wide.
  it('does not trip the fingerprint guard on benign review prose using overlapping English words', async () => {
    const dir = await makeSession('raw-benign');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('AGORA_FINGERPRINT_DETECTED');

      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      // Two reviewers because spec §11's floor rejects a one-reviewer round
      // before the fingerprint guard is ever reached; the SECOND response is
      // deliberately plain prose carrying none of the overlapping words, so
      // this test still isolates the first one's benign-but-overlapping text.
      expect(bundle.reviewers.length).toBe(2);
      // Located by content, never by position: labels are shuffled (spec §6),
      // so indexing would assert on the shuffle rather than on the guard.
      const benign = bundle.reviewers.find((r: { findings: Array<{ claim: string }> }) =>
        r.findings.some((f) => f.claim.includes('field mapping is ambiguous'))
      );
      expect(benign).toBeDefined();
      // The actual point of the narrowed pattern: every one of these ordinary
      // English collocations overlaps a model-family name and must survive
      // into the bundle instead of aborting the build.
      const benignText = JSON.stringify(benign);
      expect(benignText).toContain('flash memory');
      expect(benignText).toContain('magnum opus');
      expect(benignText).toContain('sonnet-length');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('drops fields outside the spec §5 whitelist during normalization', async () => {
    const dir = await makeSession('raw');
    try {
      const extra = JSON.parse(await readFile(join(dir, 'SEALED/raw/round-1/omx.json'), 'utf-8'));
      extra.debug_trace = 'internal reasoning dump';
      await writeFile(join(dir, 'SEALED/raw/round-1/omx.json'), JSON.stringify(extra));

      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      const text = await readFile(join(dir, 'anon/round-1.json'), 'utf-8');
      expect(text).not.toContain('debug_trace');
      expect(text).not.toContain('internal reasoning dump');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('treats a schema-violating response as missing and shrinks the map', async () => {
    const dir = await makeSession('raw');
    try {
      // counter is mandatory and must not be empty (spec §5).
      await writeFile(
        join(dir, 'SEALED/raw/round-1/agy.json'),
        JSON.stringify({
          findings: [
            {
              id: 'F9',
              severity: 'HIGH',
              claim: 'x',
              evidence: 'y',
              impact: 'z',
              counter: '',
              verdict: 'MODIFY',
            },
          ],
          overall: 'BUILD',
          rationale: 'no counter supplied',
        })
      );

      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);

      const mapping = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8'));
      expect(Object.keys(mapping.map).length).toBe(2);

      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.reviewers.length).toBe(2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §6: prior-round labels are re-issued under the CURRENT round's mapping, so the
  // judge sees "the same participant changed position", never "A became someone else".
  it('relabels prior rounds so a vendor keeps one label across the bundle', async () => {
    const dir = await makeSession('raw');
    try {
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-2'), {
        recursive: true,
      });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'verdict/round-1.json'),
        JSON.stringify({ round: 1, verdict: 'BUILD_WITH_CHANGES', draft: '## 통합 초안 1' })
      );

      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '2',
          '--seed',
          'agora-1-r2',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '["F1 근거 제시"]',
        ],
        ''
      );

      const m1 = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8'));
      const m2 = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-2.json'), 'utf-8'));
      const b1 = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      const b2 = JSON.parse(await readFile(join(dir, 'anon/round-2.json'), 'utf-8'));

      expect(b2.prior_rounds.length).toBe(1);
      expect(b2.prior_rounds[0].round).toBe(1);
      expect(b2.prior_rounds[0].verdict).toBe('BUILD_WITH_CHANGES');

      // Guard the guard: if the two seeds happened to land on the same
      // permutation, every assertion below would be vacuously satisfied even
      // by a relabel_prior that performs no remapping at all.
      expect(m1.map).not.toEqual(m2.map);

      const invert = (m: Record<string, string>) =>
        Object.fromEntries(Object.entries(m).map(([k, v]) => [v, k]));
      const r2ByVendor = invert(m2.map);

      // Track each vendor across rounds via its round-1 rationale (unique per
      // vendor in these fixtures) — a tracer independent of anything
      // relabel_prior itself computed, so it cannot be trivially satisfied.
      const round1LabelByRationale: Record<string, string> = Object.fromEntries(
        b1.reviewers.map((r: { label: string; rationale: string }) => [r.rationale, r.label])
      );

      expect(b2.prior_rounds[0].reviewers.length).toBe(3);
      for (const prior of b2.prior_rounds[0].reviewers) {
        const round1Label = round1LabelByRationale[prior.rationale];
        expect(round1Label).toBeDefined();
        const vendor = m1.map[round1Label];
        // The relabelled prior entry must carry the vendor's CURRENT
        // (round-2) label, never its stale round-1 label.
        expect(prior.label).toBe(r2ByVendor[vendor]);
      }

      // At least one vendor's label differs between round 1 and round 2
      // (guaranteed by the map-inequality assertion above) — confirm
      // relabel_prior actually performed that remap rather than passing
      // round-1 labels through unchanged.
      const changed = b2.prior_rounds[0].reviewers.some(
        (prior: { label: string; rationale: string }) =>
          prior.label !== round1LabelByRationale[prior.rationale]
      );
      expect(changed).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('caps prior_rounds at the two most recent rounds', async () => {
    const dir = await makeSession('raw');
    try {
      await mkdir(join(dir, 'verdict'), { recursive: true });
      for (const n of [1, 2, 3]) {
        if (n > 1) {
          await cp(join(dir, 'SEALED/raw/round-1'), join(dir, `SEALED/raw/round-${n}`), {
            recursive: true,
          });
        }
        await writeFile(
          join(dir, `verdict/round-${n}.json`),
          JSON.stringify({ round: n, verdict: 'BUILD_WITH_CHANGES', draft: `## 통합 초안 ${n}` })
        );
        await runScript(
          ANONYMIZE_SCRIPT,
          [
            '--build',
            '--session-dir',
            dir,
            '--round',
            String(n),
            '--seed',
            `agora-1-r${n}`,
            '--topic',
            '상태 저장 방식 재검토',
            '--attachments',
            '[]',
            '--agenda',
            '[]',
          ],
          ''
        );
      }
      await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-4'), {
        recursive: true,
      });
      await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '4',
          '--seed',
          'agora-1-r4',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );

      const b4 = JSON.parse(await readFile(join(dir, 'anon/round-4.json'), 'utf-8'));
      expect(b4.prior_rounds.map((p: { round: number }) => p.round)).toEqual([2, 3]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// -------------------------------------------------------------------
// reviewers.sh --run  (spec §3, §11; Ruling 12 — alias-appended flags)
// -------------------------------------------------------------------

const REVIEWERS_SCRIPT = join(SCRIPTS_DIR, 'reviewers.sh');

const VALID_RESPONSE = JSON.stringify({
  findings: [
    {
      id: 'F1',
      severity: 'MEDIUM',
      claim: '스텁 응답',
      evidence: '테스트 픽스처',
      impact: '없음',
      counter: '테스트 전용이므로 실제 영향이 없다',
      verdict: 'KEEP',
    },
  ],
  overall: 'BUILD',
  rationale: '스텁이 만든 정상 응답이다. 계약을 만족한다.',
});

/**
 * #2011 B1: reviewers.sh and judge.sh run `"$AGORA_CLAUDE_BIN" --version` before every claude
 * call and refuse the slot below 2.1.305. Every stub NAMED `claude` answers that one call first,
 * with a version above the gate, and exits before its own body runs — so bodies that count calls,
 * dump argv/env or fail never see the gate call. The gate tests use stubs under other names.
 */
const CLAUDE_STUB_VERSION = '2.1.333 (Claude Code)';
const CLAUDE_VERSION_PREAMBLE = `if [ "$#" -eq 1 ] && [ "$1" = --version ]; then printf '%s\\n' '${CLAUDE_STUB_VERSION}'; exit 0; fi`;

function stubBody(name: string, body: string): string {
  return name === 'claude' ? `${CLAUDE_VERSION_PREAMBLE}\n${body}` : body;
}

/** Create a stub CLI dir. `behaviour` maps a vendor slug to a bash body. */
async function makeStubBin(behaviour: Record<string, string>): Promise<string> {
  const dir = join(tmpdir(), `agora-bin-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  for (const [name, body] of Object.entries(behaviour)) {
    const path = join(dir, name);
    await writeFile(path, `#!/usr/bin/env bash\n${stubBody(name, body)}\n`);
    await chmod(path, 0o755);
  }
  return dir;
}

const OK_STUB = `printf '%s' '${VALID_RESPONSE}'`;

/**
 * `runScript` env overrides. A `null` value DELETES that name from the child env
 * (after process.env is merged in) — a plain override can only add or replace, so
 * a variable exported by the shell running this suite would otherwise leak through.
 */
type EnvOverrides = Record<string, string | null>;

function mergeChildEnv(base: NodeJS.ProcessEnv, overrides?: EnvOverrides): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base };
  for (const [name, value] of Object.entries(overrides ?? {})) {
    if (value === null) {
      delete merged[name];
    } else {
      merged[name] = value;
    }
  }
  return merged;
}

/**
 * #1985 D8: agy (reviewer and both judge slots) is OFF unless AGORA_AGY_ENABLE=1.
 * Every test that expects agy to run spreads AGY_ON into its env explicitly; it is
 * deliberately NOT part of any shared default env, so the default-OFF tests see the
 * scripts' real default (and delete the name outright, AGY_OFF, against leakage).
 */
const AGY_SWITCH = 'AGORA_AGY_ENABLE';
const AGY_ON: Readonly<Record<string, string>> = { [AGY_SWITCH]: '1' };
const AGY_OFF: Readonly<EnvOverrides> = { [AGY_SWITCH]: null };

/**
 * The agy 1.5.15 `--output-format json` envelope (keys as measured: conversation_id,
 * status, response, duration_seconds, num_turns, structured_output, json_schema, usage)
 * around `inner`, a JSON object string. The scripts unwrap `.structured_output`; a bare
 * response object is no longer accepted from agy.
 */
function agyEnvelope(inner: string, overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    conversation_id: '00000000-0000-0000-0000-000000000000',
    status: 'SUCCESS',
    response: inner,
    duration_seconds: 1,
    num_turns: 1,
    structured_output: JSON.parse(inner),
    json_schema: {},
    usage: { input_tokens: 0, output_tokens: 0 },
    ...overrides,
  });
}

/** Stub body that prints the agy envelope around `inner`. */
function agyStub(inner: string): string {
  return `printf '%s' '${agyEnvelope(inner)}'`;
}

const AGY_OK_STUB = agyStub(VALID_RESPONSE);

const AGY_ENVELOPE_FIXTURES = join(FIXTURES_DIR, 'agy-envelope');

/**
 * Create a disposable sandbox whose session output root and test observation
 * channel are SIBLINGS, never nested one inside the other.
 *
 * Call-count files, throwaway schemas and stub call logs are how the test
 * WATCHES a run; they are not session artifacts. Writing them into the output
 * root mixes two namespaces and leaves plain files sitting among the dated
 * session directories, which any scan of the output tree then has to walk.
 *
 * Remove `base` to clean up both halves.
 */
async function makeOutputSandbox(
  prefix: string
): Promise<{ base: string; root: string; obs: string }> {
  const base = join(tmpdir(), `agora-${prefix}-${uniqueSuffix()}`);
  const root = join(base, 'out');
  const obs = join(base, 'obs');
  await mkdir(root, { recursive: true });
  await mkdir(obs, { recursive: true });
  return { base, root, obs };
}

describe('reviewers.sh --run', () => {
  it('should pass bash syntax check', async () => {
    const { exitCode } = await bashSyntaxCheck(REVIEWERS_SCRIPT);
    expect(exitCode).toBe(0);
  });

  it('writes one raw file per vendor when all three succeed', async () => {
    const bin = await makeStubBin({ claude: OK_STUB, omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, '주제: 상태 저장 방식 재검토');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(result.exitCode).toBe(0);
      for (const slug of ['claude', 'omx', 'agy']) {
        const raw = await readFile(join(dir, `SEALED/raw/round-1/${slug}.json`), 'utf-8');
        expect(JSON.parse(raw).overall).toBe('BUILD');
      }
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11: one retry, then treat as missing.
  it('retries a failing vendor exactly once and succeeds on the second attempt', async () => {
    const flaky = `
      marker="$TMPDIR/agora-flaky-marker"
      if [ -f "$marker" ]; then printf '%s' '${VALID_RESPONSE}'; exit 0; fi
      touch "$marker"; exit 1
    `;
    const bin = await makeStubBin({ claude: flaky, omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-retry-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          TMPDIR: dir,
        }
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain('retry');
      const raw = await readFile(join(dir, 'SEALED/raw/round-1/claude.json'), 'utf-8');
      expect(JSON.parse(raw).overall).toBe('BUILD');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('records a vendor as missing (no raw file) after the retry also fails', async () => {
    const bin = await makeStubBin({ claude: 'exit 1', omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-miss-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      // one missing out of three is tolerated
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/omx.json'))).toBe(true);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/agy.json'))).toBe(true);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11: a single opinion is not a consensus process.
  it('aborts the round with exit 3 when two or more vendors are missing', async () => {
    const bin = await makeStubBin({ claude: 'exit 1', omx: 'exit 1', agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-abort-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain('2 or more reviewers missing');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // R005: macOS has no GNU timeout; the fallback path must exist in source.
  it('checks for gtimeout before using it and has a wait-based fallback (source guard)', async () => {
    const src = await readFile(REVIEWERS_SCRIPT, 'utf-8');
    expect(src).toContain('command -v gtimeout');
    expect(src).toContain('wait "$pid"');
  });

  it('passes the agy json-schema flag with the shipped schema file', async () => {
    const src = await readFile(REVIEWERS_SCRIPT, 'utf-8');
    expect(src).toContain('--json-schema');
    expect(src).toContain('--output-format json');
    expect(existsSync(join(SCRIPTS_DIR, 'response-schema.json'))).toBe(true);
  });

  // R023 mutation guard: a stub that only checks "a file exists" cannot tell
  // apart a correct call shape from a wrong one (e.g. missing --enable-auto-mode).
  // These stubs record the ACTUAL argv each vendor CLI received and assert
  // against it, so a Ruling 12 regression (alias flag silently dropped) fails
  // this test even though "one raw file per vendor" above would still pass.
  it('invokes each vendor CLI with the correct argument shape (claude without tools or auto mode, agy bypass flag gone)', async () => {
    const dir = join(tmpdir(), `agora-rv-args-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'PROMPT_TEXT');
    const argsCaptureStub = (marker: string, ok: string) =>
      `printf '%s\\n' "$@" > '${join(dir, `args-${marker}.txt`)}'\n${ok}`;
    const bin = await makeStubBin({
      claude: argsCaptureStub('claude', OK_STUB),
      omx: argsCaptureStub('omx', OK_STUB),
      agy: argsCaptureStub('agy', AGY_OK_STUB),
    });
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(result.exitCode).toBe(0);

      const claudeArgs = (await readFile(join(dir, 'args-claude.txt'), 'utf-8')).trim().split('\n');
      // #2011 B1: no tools and no MCP servers; --enable-auto-mode (the shell
      // alias's flag, Ruling 12) is no longer passed. `--tools ""` is one empty
      // value, followed by another option so the prompt stays positional.
      expect(claudeArgs).toEqual([
        '-p',
        '--model',
        'claude-opus-4-8',
        '--tools',
        '',
        '--strict-mcp-config',
        'PROMPT_TEXT',
      ]);
      expect(claudeArgs).not.toContain('--enable-auto-mode');

      const omxArgs = (await readFile(join(dir, 'args-omx.txt'), 'utf-8')).trim().split('\n');
      // omx is a plain binary, not a shell alias (spec §2) — no extra flag.
      expect(omxArgs).toEqual(['exec', 'PROMPT_TEXT']);

      const agyArgs = (await readFile(join(dir, 'args-agy.txt'), 'utf-8')).trim().split('\n');
      // ∃: agy really ran and got a full argv (the ∀-absent checks below would
      // pass on an empty file).
      expect(agyArgs.length).toBeGreaterThan(0);
      expect(agyArgs).toContain('--model');
      // B5: the reviewer model.
      expect(agyArgs[agyArgs.indexOf('--model') + 1]).toBe('gemini-4-neon-high');
      expect(agyArgs[agyArgs.indexOf('--output-format') + 1]).toBe('json');
      expect(agyArgs).toContain('--json-schema');
      // B3: the prompt is the VALUE of -p, and -p appears exactly once (the old
      // `-p --model …` order left -p without a value and agy exited 2).
      expect(agyArgs.filter((a) => a === '-p')).toHaveLength(1);
      expect(agyArgs[agyArgs.indexOf('-p') + 1]).toBe('PROMPT_TEXT');
      // B1 (#1985): the agy alias's permission-bypass flag is NOT passed, and no --mode.
      expect(agyArgs).not.toContain('--dangerously-skip-permissions');
      expect(agyArgs).not.toContain('--mode');
      expect(agyArgs).toEqual([
        '--model',
        'gemini-4-neon-high',
        '--output-format',
        'json',
        '--json-schema',
        agyArgs[5] ?? '',
        '-p',
        'PROMPT_TEXT',
      ]);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11 precision check: "one retry" must mean exactly two attempts
  // total, not "keep retrying". A stub that only inspects the stderr string
  // 'retry' (as the brief's flaky-vendor test does) cannot distinguish one
  // retry from N retries — this counts actual invocations.
  it('calls a persistently-failing vendor at most twice (one retry, not unbounded)', async () => {
    const dir = join(tmpdir(), `agora-rv-retrycount-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    const countFile = join(dir, 'claude-call-count');
    const countingFail = `
      count=$(cat '${countFile}' 2>/dev/null || echo 0)
      count=$((count + 1))
      printf '%s' "$count" > '${countFile}'
      exit 1
    `;
    const bin = await makeStubBin({ claude: countingFail, omx: OK_STUB, agy: AGY_OK_STUB });
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(result.exitCode).toBe(0); // one missing out of three is tolerated
      const count = (await readFile(countFile, 'utf-8')).trim();
      expect(count).toBe('2');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11 precision check: unparsable stdout (exit 0 but not valid JSON)
  // must be treated as a failed attempt and retried, not silently accepted
  // and written to the sealed raw file.
  it('treats unparsable vendor output (exit 0, invalid JSON) as a failed attempt and retries', async () => {
    const dir = join(tmpdir(), `agora-rv-badjson-${Date.now()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    const badThenGood = `
      marker='${join(dir, 'agy-badjson-marker')}'
      if [ -f "$marker" ]; then ${AGY_OK_STUB}; exit 0; fi
      touch "$marker"; printf 'not json'; exit 0
    `;
    const bin = await makeStubBin({ claude: OK_STUB, omx: OK_STUB, agy: badThenGood });
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain('retry');
      const raw = await readFile(join(dir, 'SEALED/raw/round-1/agy.json'), 'utf-8');
      expect(JSON.parse(raw).overall).toBe('BUILD');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // -----------------------------------------------------------------------
  // Timeout cases. Each one waits out at least one AGORA_TIMEOUT_SECS budget
  // (two, when both attempts hang) and does almost no CPU work while it
  // waits, so run one after another they spent ~15 s of wall clock idle. The
  // six of them — the three below plus the F1 describe — are consecutive
  // concurrent tests, which bun runs as ONE concurrent group: the waits
  // overlap and the group costs about as long as its slowest member. The
  // sequential tests on either side bound the group, so no CPU-heavy
  // pipeline test shares the CPU with these 1-second budgets (see the F1
  // note below on why those budgets are CPU-sensitive). Each case keeps its
  // own stub dir, session dir and pgrep marker.
  // -----------------------------------------------------------------------
  it.concurrent('times out a hanging vendor and treats it as missing', async () => {
    const bin = await makeStubBin({ claude: 'sleep 30', omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-timeout-${uniqueSuffix()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_TIMEOUT_SECS: '1',
        }
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(false);
      expect(result.stderr).toContain('timeout');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  // R005/R023: the gtimeout branch runs implicitly whenever gtimeout is on
  // PATH (true on this dev machine — /opt/homebrew/bin/gtimeout). CI
  // (GitHub-hosted macos) may lack coreutils, so the wait-based fallback
  // must also be exercised deterministically, independent of what happens
  // to be installed locally. AGORA_FORCE_TIMEOUT_FALLBACK=1 is a test-only
  // switch (default off, never set in production) that forces the fallback
  // branch even when gtimeout is present.
  it.concurrent('forced fallback path: times out a hanging vendor via wait+watchdog even when gtimeout is present', async () => {
    const bin = await makeStubBin({ claude: 'sleep 30', omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-timeout-fallback-${uniqueSuffix()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_TIMEOUT_SECS: '1',
          AGORA_FORCE_TIMEOUT_FALLBACK: '1',
        }
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(false);
      expect(result.stderr).toContain('timeout');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  // Complement to the forced-fallback test above: proves the switch is truly
  // OFF by default (the normal gtimeout-present path still times out too),
  // so the two tests together demonstrate BOTH branches actually run and
  // neither is a no-op.
  it.concurrent('default (non-forced) path also times out a hanging vendor when gtimeout is on PATH', async () => {
    const bin = await makeStubBin({ claude: 'sleep 30', omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-timeout-default-${uniqueSuffix()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_TIMEOUT_SECS: '1',
        }
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(false);
      expect(result.stderr).toContain('timeout');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  // -----------------------------------------------------------------------
  // F1 (Important, review round 2): the fallback watchdog must kill the
  // WHOLE process group, not just the direct child. `kill -TERM "$pid"`
  // alone orphans grandchildren a wrapped CLI forks (common in Node-wrapped
  // vendor CLIs) — they keep running (and, in production, keep billing API
  // calls) after reviewers.sh has already recorded the vendor as missing.
  //
  // Regression-proofing note: a stub that is a SINGLE command (e.g. plain
  // `sleep 30`) can pass this class of test by accident, because bash may
  // exec-replace the backgrounded shell with that single command, making
  // $pid equal the sleep's own pid with no group to distinguish. This stub
  // deliberately FORKS a background descendant (`sleep <marker> &`) before
  // its own foreground `sleep <marker>`, so a single-pid kill provably
  // leaves the descendant alive while a process-group kill does not.
  // -----------------------------------------------------------------------
  describe.concurrent('F1: fallback timeout kills the whole process group', () => {
    // A duration used as BOTH the sleep argument and the pgrep search
    // pattern. Six-plus digits keeps collisions with other concurrently
    // running `sleep N` processes (in this suite or elsewhere on the
    // machine) astronomically unlikely without needing a real process-title
    // mechanism (macOS bash has no `exec -a`/setproctitle equivalent here).
    function uniqueMarker(): string {
      return String(100000 + Math.floor(Math.random() * 900000));
    }

    function forkingHangStub(marker: string): string {
      return `sleep ${marker} &\nsleep ${marker}`;
    }

    /**
     * Asserts ONLY the process-group property: after the timeout fires, no
     * descendant of the killed vendor is left running.
     *
     * It used to also assert `exitCode === 0` (and the timed-out vendor's raw
     * file being absent), and that pair was the entire source of this case's
     * intermittent failures under load. Measured, 23 runs in pure bash with no
     * test runner attached — idle, CPU-saturated, 8-concurrent, 6-concurrent —
     * survivors was '' in every single run. The property never wavered. What
     * wavered was the round outcome: at AGORA_TIMEOUT_SECS=1 a saturated CPU
     * cannot even get the one-`printf` OK stubs through process startup inside
     * the budget, so two vendors go missing and reviewers.sh correctly returns
     * 3. That is a statement about the test's CPU budget, not about the kill.
     *
     * Raising the timeout here would be treating the wrong end: the round
     * outcome is asserted in its own case below, at a budget generous enough
     * for the stubs, while this case keeps the 1-second budget precisely
     * because it wants the kill to happen fast and has nothing else to say.
     */
    async function runForkingTimeoutCase(forceFallback: boolean): Promise<void> {
      const marker = uniqueMarker();
      const bin = await makeStubBin({
        claude: forkingHangStub(marker),
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const dir = join(
        tmpdir(),
        `agora-rv-f1-${forceFallback ? 'fallback' : 'gtimeout'}-${uniqueSuffix()}`
      );
      await mkdir(dir, { recursive: true });
      const promptFile = join(dir, 'prompt.txt');
      await writeFile(promptFile, 'x');
      try {
        const env: Record<string, string> = {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_TIMEOUT_SECS: '1',
        };
        if (forceFallback) env.AGORA_FORCE_TIMEOUT_FALLBACK = '1';

        await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
          '',
          env
        );

        // Poll until the OS has finished reaping after SIGTERM — the kill is
        // synchronous but process teardown is not guaranteed instantaneous.
        const survivors = await pgrepUntilGone(`sleep ${marker}`);
        expect(survivors).toBe('');
      } finally {
        await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    }

    it('forced fallback path: no descendant survives (process-group kill)', async () => {
      await runForkingTimeoutCase(true);
    }, 30000);

    it('default gtimeout path: no descendant survives either (both paths must agree)', async () => {
      await runForkingTimeoutCase(false);
    }, 30000);

    // The round-outcome half of what the two cases above used to assert,
    // separated out and given a CPU budget the OK stubs can actually meet.
    // spec §11: one timed-out vendor is not a failed round — two are.
    it('still reports a successful round when a single vendor times out', async () => {
      const marker = uniqueMarker();
      // #1802 B3: the stub hangs only on its first call and fails fast on the retry
      // (state file in a private mkdtemp dir), so the 5 s budget is paid once, not twice.
      // The both-attempts-hang scenario stays covered by 'times out a hanging vendor
      // and treats it as missing' and the other `sleep 30` / process-group cases.
      const stateDir = await mkdtemp(join(tmpdir(), 'agora-rv-f1-state-'));
      const bin = await makeStubBin({
        claude: `if [ -e '${stateDir}/hung' ]; then exit 1; fi\n: > '${stateDir}/hung'\nexec sleep ${marker}`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const dir = join(tmpdir(), `agora-rv-f1-outcome-${uniqueSuffix()}`);
      await mkdir(dir, { recursive: true });
      const promptFile = join(dir, 'prompt.txt');
      await writeFile(promptFile, 'x');
      try {
        const result = await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_ON,
            AGORA_OMX_BIN: join(bin, 'omx'),
            // Five seconds, not one: the hanging vendor still blows through
            // any budget, while the two answering stubs get room to start
            // even on a loaded machine. The value is a CPU-headroom knob
            // here, never part of what is being asserted.
            AGORA_TIMEOUT_SECS: '5',
          }
        );
        expect(result.exitCode).toBe(0);
        // The timed-out vendor leaves NO file — callers distinguish
        // "responded" from "missing" by file existence alone.
        expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(false);
        expect(existsSync(join(dir, 'SEALED/raw/round-1/omx.json'))).toBe(true);
        expect(existsSync(join(dir, 'SEALED/raw/round-1/agy.json'))).toBe(true);
      } finally {
        await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
        await rm(stateDir, { recursive: true, force: true });
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    }, 60000);
  });

  // -----------------------------------------------------------------------
  // F2 (Important, review round 2): vendor stderr must not be discarded
  // wholesale. On failure, surface the LAST FEW LINES of the vendor's own
  // stderr in reviewers.sh's diagnostic output (so auth/rate-limit/model
  // errors are debuggable); on success, clean the captured log up so
  // chatty vendors (omx's session/hook logs) don't leave noise behind.
  // -----------------------------------------------------------------------
  describe('F2: vendor stderr is captured, not discarded', () => {
    it('surfaces vendor stderr content in the failure diagnosis instead of discarding it', async () => {
      const dir = join(tmpdir(), `agora-rv-f2-surface-${Date.now()}`);
      await mkdir(dir, { recursive: true });
      const promptFile = join(dir, 'prompt.txt');
      await writeFile(promptFile, 'x');
      const failingWithReason = "printf 'AUTH_FAILED: invalid api key\\n' >&2\nexit 1";
      const bin = await makeStubBin({ claude: OK_STUB, omx: failingWithReason, agy: AGY_OK_STUB });
      try {
        const result = await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
        );
        expect(result.exitCode).toBe(0); // one missing out of three is tolerated
        expect(result.stderr).toContain('AUTH_FAILED: invalid api key');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('captures a persistently-failing vendor stderr log inside SEALED/raw (trust boundary), never under anon/', async () => {
      const dir = join(tmpdir(), `agora-rv-f2-location-${Date.now()}`);
      await mkdir(dir, { recursive: true });
      const promptFile = join(dir, 'prompt.txt');
      await writeFile(promptFile, 'x');
      const bin = await makeStubBin({ claude: 'exit 1', omx: OK_STUB, agy: AGY_OK_STUB });
      try {
        const result = await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
        );
        expect(result.exitCode).toBe(0);
        const files = await readdir(join(dir, 'SEALED/raw/round-1'));
        expect(
          files.some((f) => f.startsWith('claude.attempt-') && f.endsWith('.stderr.log'))
        ).toBe(true);
        // Never under the anonymization output — that's the trust boundary
        // anonymize.sh's own fingerprint guard protects (spec §12-(1)).
        expect(existsSync(join(dir, 'anon'))).toBe(false);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('cleans up the per-attempt stderr log once a vendor succeeds (no noise on success)', async () => {
      const dir = join(tmpdir(), `agora-rv-f2-cleanup-${Date.now()}`);
      await mkdir(dir, { recursive: true });
      const promptFile = join(dir, 'prompt.txt');
      await writeFile(promptFile, 'x');
      const bin = await makeStubBin({ claude: OK_STUB, omx: OK_STUB, agy: AGY_OK_STUB });
      try {
        const result = await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
        );
        expect(result.exitCode).toBe(0);
        const files = await readdir(join(dir, 'SEALED/raw/round-1'));
        expect(files.sort()).toEqual(['agy.json', 'claude.json', 'omx.json']);
        expect(files.some((f) => f.includes('stderr'))).toBe(false);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
});

// -------------------------------------------------------------------
// judge.sh --model-for-round / --run  (spec §3, §8, §11; REQ-3 rotation)
// -------------------------------------------------------------------

const JUDGE_SCRIPT = join(SCRIPTS_DIR, 'judge.sh');

const VALID_VERDICT = JSON.stringify({
  round: 1,
  judge: 'rotation-slot-1',
  consensus: 'MAJORITY',
  verdict: 'BUILD_WITH_CHANGES',
  resolved: [{ id: 'F1', resolution: '세션 디렉토리 격리로 충분' }],
  unresolved: [{ id: 'F2', severity: 'HIGH', positions: 'A REJECT / C KEEP / B 미언급' }],
  agenda: ['F2 의 심각도 판정 근거를 각자 제시할 것'],
  draft: '## 통합 초안\n\n본문',
  new_findings: 2,
  notes: '리뷰어 3인 전원 응답',
});

// F1 (review round): syntactically valid JSON that is missing a required
// field (spec §8 lists 10 required fields; `unresolved` is omitted here).
const MISSING_FIELD_VERDICT = JSON.stringify({
  round: 1,
  judge: 'rotation-slot-1',
  consensus: 'MAJORITY',
  verdict: 'BUILD_WITH_CHANGES',
  resolved: [{ id: 'F1', resolution: '세션 디렉토리 격리로 충분' }],
  // unresolved intentionally omitted — this IS the defect under test.
  agenda: ['F2 의 심각도 판정 근거를 각자 제시할 것'],
  draft: '## 통합 초안\n\n본문',
  new_findings: 2,
  notes: '리뷰어 3인 전원 응답',
});

// F1 (review round): syntactically valid, all required fields present, but
// `verdict` carries a value outside verdict-schema.json's enum.
const BAD_ENUM_VERDICT = JSON.stringify({
  round: 1,
  judge: 'rotation-slot-1',
  consensus: 'MAJORITY',
  verdict: 'MERGE',
  resolved: [{ id: 'F1', resolution: '세션 디렉토리 격리로 충분' }],
  unresolved: [{ id: 'F2', severity: 'HIGH', positions: 'A REJECT / C KEEP / B 미언급' }],
  agenda: ['F2 의 심각도 판정 근거를 각자 제시할 것'],
  draft: '## 통합 초안\n\n본문',
  new_findings: 2,
  notes: '리뷰어 3인 전원 응답',
});

describe('judge.sh rotation', () => {
  it('should pass bash syntax check', async () => {
    const { exitCode } = await bashSyntaxCheck(JUDGE_SCRIPT);
    expect(exitCode).toBe(0);
  });

  // spec REQ-3: R1/R2/R3 fixed, R4 onward cycles.
  const expected: Record<number, string> = {
    1: 'claude:claude-opus-5-5',
    2: 'agy:claude-sonnet-5-5-high',
    3: 'agy:gpt-oss-120b-medium',
    4: 'claude:claude-opus-5-5',
    5: 'agy:claude-sonnet-5-5-high',
    6: 'agy:gpt-oss-120b-medium',
    7: 'claude:claude-opus-5-5',
  };

  for (const [round, model] of Object.entries(expected)) {
    it(`selects ${model} for round ${round}`, async () => {
      const result = await runScript(JUDGE_SCRIPT, ['--model-for-round', round], '');
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe(model);
    });
  }

  it('advances to the next rotation slot when an offset is supplied (judge failover)', async () => {
    const result = await runScript(JUDGE_SCRIPT, ['--model-for-round', '1', '1'], '');
    expect(result.stdout.trim()).toBe('agy:claude-sonnet-5-5-high');
  });

  // spec REQ-3: judges must not overlap the reviewer models at all.
  it('shares no model with the reviewer roster', async () => {
    const reviewerModels = ['claude-opus-4-8', 'gemini-4-neon-high'];
    for (const round of [1, 2, 3]) {
      const r = await runScript(JUDGE_SCRIPT, ['--model-for-round', String(round)], '');
      const model = r.stdout.trim().split(':')[1];
      // F3 (review round): guards against this assertion passing vacuously
      // when the script emits nothing at all (model would be `undefined`).
      expect(model).toBeDefined();
      expect(reviewerModels).not.toContain(model);
    }
  });

  // spec §4: the judge process must have no route to the sealed mapping.
  it('never mentions the sealed directory anywhere in its source (source guard)', async () => {
    const src = await readFile(JUDGE_SCRIPT, 'utf-8');
    expect(src).not.toContain('SEALED');
    expect(src).not.toContain('mapping/');
  });
});

describe('judge.sh --run', () => {
  it('writes the verdict produced by the rotation model', async () => {
    const bin = await makeStubBin({ claude: `printf '%s' '${VALID_VERDICT}'`, agy: 'exit 1' });
    const dir = join(tmpdir(), `agora-judge-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      expect(result.exitCode).toBe(0);
      const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
      expect(v.verdict).toBe('BUILD_WITH_CHANGES');
      expect(v.judge).toBe('claude:claude-opus-5-5');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // spec §11: judge failure falls through to the next rotation model.
  it('falls back to the next rotation model when the primary judge fails', async () => {
    const bin = await makeStubBin({ claude: 'exit 1', agy: agyStub(VALID_VERDICT) });
    const dir = join(tmpdir(), `agora-judge-fb-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      expect(result.exitCode).toBe(0);
      const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
      expect(v.judge).toBe('agy:claude-sonnet-5-5-high');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('exits 4 when every rotation model fails', async () => {
    const bin = await makeStubBin({ claude: 'exit 1', agy: 'exit 1' });
    const dir = join(tmpdir(), `agora-judge-dead-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      expect(result.exitCode).toBe(4);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('passes only the anon file path to the judge process (argv guard)', async () => {
    const bin = await makeStubBin({
      claude: `printf '%s' "$*" > "$STUB_ARGV_DUMP"; printf '%s' '${VALID_VERDICT}'`,
      agy: 'exit 1',
    });
    const dir = join(tmpdir(), `agora-judge-argv-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    const dump = join(dir, 'argv.txt');
    try {
      await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, STUB_ARGV_DUMP: dump }
      );
      const argv = await readFile(dump, 'utf-8');
      expect(argv).not.toContain('SEALED');
      expect(argv).not.toContain('mapping');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // Robustness parity with reviewers.sh's call_vendor (F1, review round 2):
  // a hanging judge process must be killed as a WHOLE PROCESS GROUP, not
  // just its direct PID, and the rotation must still fall through to the
  // next slot afterward. Mirrors reviewers.sh's forkingHangStub regression
  // note: a single-command stub (`sleep 30`) can pass a single-PID kill by
  // accident via bash's exec-replacement, so this stub deliberately forks a
  // background descendant before its own foreground sleep.
  it('kills a hanging judge as a whole process group on timeout and falls through to the next slot', async () => {
    const marker = String(100000 + Math.floor(Math.random() * 900000));
    const bin = await makeStubBin({
      claude: `sleep ${marker} &\nsleep ${marker}`,
      agy: agyStub(VALID_VERDICT),
    });
    const dir = join(tmpdir(), `agora-judge-timeout-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_TIMEOUT_SECS: '1' }
      );
      expect(result.exitCode).toBe(0);
      const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
      expect(v.judge).toBe('agy:claude-sonnet-5-5-high');

      // Poll until the OS has finished reaping after SIGTERM — mirrors
      // reviewers.sh's F1 test.
      const survivors = await pgrepUntilGone(`sleep ${marker}`);
      expect(survivors).toBe('');
    } finally {
      await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 30000);

  // Robustness parity with reviewers.sh's F2 (stderr must not be discarded
  // wholesale): a failed judge's own stderr must be surfaced in judge.sh's
  // own diagnostic output, not silenced with `2>/dev/null`.
  it('surfaces a failed judge stderr content in the diagnosis instead of discarding it', async () => {
    const bin = await makeStubBin({
      claude: "printf 'AUTH_FAILED: invalid api key\\n' >&2\nexit 1",
      agy: agyStub(VALID_VERDICT),
    });
    const dir = join(tmpdir(), `agora-judge-stderr-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain('AUTH_FAILED: invalid api key');
      const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
      expect(v.judge).toBe('agy:claude-sonnet-5-5-high');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // A per-attempt stderr capture file must exist alongside the verdict
  // output on failure (audit trail, spec §11) but must never leak toward
  // any path containing "SEALED"/"mapping" — the sole trust-boundary
  // invariant this script must uphold (spec §4).
  it('captures the failing attempt stderr next to the verdict output, not under any sealed path', async () => {
    const bin = await makeStubBin({
      claude: "printf 'boom\\n' >&2\nexit 1",
      agy: agyStub(VALID_VERDICT),
    });
    const dir = join(tmpdir(), `agora-judge-stderr-loc-${Date.now()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      const verdictFiles = await readdir(join(dir, 'verdict'));
      expect(verdictFiles.some((f) => f.includes('stderr'))).toBe(true);
      for (const f of verdictFiles) {
        expect(f).not.toContain('SEALED');
        expect(f).not.toContain('mapping');
      }
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  });

  // -----------------------------------------------------------------------
  // F1 (Important, review round): `jq -e .` only proves a response IS json,
  // not that it HAS the right shape (spec §8 required fields / enums). This
  // describe block proves BOTH directions: a schema-violating response is
  // rejected (and falls through to the next rotation slot, and the reason
  // appears in the diagnosis), and a schema-complete response is still
  // accepted (the validator must not reject good output).
  // -----------------------------------------------------------------------
  describe('F1: verdict schema validation (required fields + enums)', () => {
    it('rejects a verdict missing a required field, records the reason, and falls through to the next slot', async () => {
      const bin = await makeStubBin({
        claude: `printf '%s' '${MISSING_FIELD_VERDICT}'`,
        agy: agyStub(VALID_VERDICT),
      });
      const dir = join(tmpdir(), `agora-judge-f1-missing-${Date.now()}`);
      await mkdir(join(dir, 'anon'), { recursive: true });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'anon/round-1.json'),
        JSON.stringify({ round: 1, topic: 't', reviewers: [] })
      );
      try {
        const result = await runScript(
          JUDGE_SCRIPT,
          [
            '--run',
            '--anon-file',
            join(dir, 'anon/round-1.json'),
            '--out-file',
            join(dir, 'verdict/round-1.json'),
            '--round',
            '1',
          ],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
        );
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain('missing required field: unresolved');
        const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
        // Fell through to the next rotation slot (agy), not the rejected claude response.
        expect(v.judge).toBe('agy:claude-sonnet-5-5-high');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });

    it('rejects a verdict with an invalid enum value, records the reason, and falls through to the next slot', async () => {
      const bin = await makeStubBin({
        claude: `printf '%s' '${BAD_ENUM_VERDICT}'`,
        agy: agyStub(VALID_VERDICT),
      });
      const dir = join(tmpdir(), `agora-judge-f1-enum-${Date.now()}`);
      await mkdir(join(dir, 'anon'), { recursive: true });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'anon/round-1.json'),
        JSON.stringify({ round: 1, topic: 't', reviewers: [] })
      );
      try {
        const result = await runScript(
          JUDGE_SCRIPT,
          [
            '--run',
            '--anon-file',
            join(dir, 'anon/round-1.json'),
            '--out-file',
            join(dir, 'verdict/round-1.json'),
            '--round',
            '1',
          ],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
        );
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain('invalid verdict: MERGE');
        const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
        expect(v.judge).toBe('agy:claude-sonnet-5-5-high');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });

    // Negative control: proves the two tests above are catching a REAL
    // defect, not a validator that rejects everything. A validator that is
    // too strict (rejects well-formed output) would be just as dangerous as
    // one that validates nothing — this is the "still passes" half of the
    // bidirectional check.
    it('does not reject a schema-complete verdict (negative control for the validator)', async () => {
      const bin = await makeStubBin({
        claude: `printf '%s' '${VALID_VERDICT}'`,
        agy: 'exit 1',
      });
      const dir = join(tmpdir(), `agora-judge-f1-ok-${Date.now()}`);
      await mkdir(join(dir, 'anon'), { recursive: true });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'anon/round-1.json'),
        JSON.stringify({ round: 1, topic: 't', reviewers: [] })
      );
      try {
        const result = await runScript(
          JUDGE_SCRIPT,
          [
            '--run',
            '--anon-file',
            join(dir, 'anon/round-1.json'),
            '--out-file',
            join(dir, 'verdict/round-1.json'),
            '--round',
            '1',
          ],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
        );
        expect(result.exitCode).toBe(0);
        expect(result.stderr).not.toContain('schema violation');
        const v = JSON.parse(await readFile(join(dir, 'verdict/round-1.json'), 'utf-8'));
        expect(v.verdict).toBe('BUILD_WITH_CHANGES');
        // Accepted from the FIRST slot (claude) — proves the validator did
        // not force an unnecessary fallback for well-formed output.
        expect(v.judge).toBe('claude:claude-opus-5-5');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });

    // F1 definition-unification requirement: required/enum values must be
    // READ from verdict-schema.json, not hardcoded — so an unreadable/absent
    // schema must fail LOUDLY, not silently disable validation. Mirrors
    // Task 4's loadBannedFingerprintPattern rationale (a helper that reads
    // its own source of truth must not paper over that source going
    // missing).
    //
    // S-1: this used to `cp` the real tracked schema aside, `rm` it, and
    // restore in `finally`. Two problems, both measured: a timeout/cancel/
    // crash between the rm and the finally leaves a TRACKED FILE DELETED in
    // the working tree, and for the duration of the test every other process
    // reading that path fails — which is exactly how a concurrent run of this
    // suite made seven unrelated judge.sh tests fail with ENOENT. Pointing
    // AGORA_VERDICT_SCHEMA at a path that never existed reproduces the same
    // condition without the shipped tree ever being touched.
    it('fails explicitly (not silently) when verdict-schema.json cannot be read', async () => {
      const bin = await makeStubBin({
        claude: `printf '%s' '${VALID_VERDICT}'`,
        agy: agyStub(VALID_VERDICT),
      });
      const dir = join(tmpdir(), `agora-judge-f1-noschema-${Date.now()}`);
      await mkdir(join(dir, 'anon'), { recursive: true });
      await mkdir(join(dir, 'verdict'), { recursive: true });
      await writeFile(
        join(dir, 'anon/round-1.json'),
        JSON.stringify({ round: 1, topic: 't', reviewers: [] })
      );
      const missingSchema = join(dir, 'no-such-verdict-schema.json');
      expect(existsSync(missingSchema)).toBe(false);
      try {
        const result = await runScript(
          JUDGE_SCRIPT,
          [
            '--run',
            '--anon-file',
            join(dir, 'anon/round-1.json'),
            '--out-file',
            join(dir, 'verdict/round-1.json'),
            '--round',
            '1',
          ],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_VERDICT_SCHEMA: missingSchema }
        );
        // Distinct from exit 4 (every rotation model failed) — this is a
        // config-load failure that must not even attempt the CLIs, let
        // alone consume a rotation slot.
        expect(result.exitCode).not.toBe(0);
        expect(result.exitCode).not.toBe(4);
        expect(result.stderr).toContain('verdict schema');
        expect(existsSync(join(dir, 'verdict/round-1.json'))).toBe(false);
        // The shipped schema was never a participant in this test.
        expect(existsSync(join(SCRIPTS_DIR, 'verdict-schema.json'))).toBe(true);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(dir, { recursive: true, force: true });
      }
    });
  });
});

// -------------------------------------------------------------------
// agora.sh --start / --round / --gate / --report  (Task 6: entry point
// and round loop). Spec §4 (artifact layout), §10 (R1 blank-slate,
// gate rendering), §12 (agora-runner delegation unit — "라운드 1개 =
// 위임 1건").
// -------------------------------------------------------------------

/**
 * Paths owned by a fixture that several tests share. Removed once, after the
 * whole file, by a FILE-level afterAll: an afterAll inside a describe.concurrent
 * block would end bun's concurrent group at that describe (measured on bun
 * 1.3.14 — the next concurrent describe only started after it ran), whereas a
 * file-level one runs after every test without splitting any group.
 */
const sharedFixturePaths: string[] = [];

afterAll(async () => {
  for (const p of sharedFixturePaths) {
    await rm(p, { recursive: true, force: true });
  }
});

describe.concurrent('agora.sh round loop (E2E with stub CLIs)', () => {
  const judgeVerdict = (round: number, consensus: string, verdict: string) =>
    JSON.stringify({
      round,
      judge: 'slot',
      consensus,
      verdict,
      resolved: [{ id: 'F1', resolution: '해소됨' }],
      unresolved: [{ id: 'F2', severity: 'HIGH', positions: 'A REJECT / C KEEP / B 미언급' }],
      agenda: ['F2 의 심각도 판정 근거를 각자 제시할 것'],
      draft: `## 통합 초안 (라운드 ${round})`,
      new_findings: 2,
      notes: '리뷰어 3인 전원 응답',
    });

  /**
   * One completed single-round --auto session, shared by the six cases that
   * each assert a different property of exactly this input: topic
   * '상태 저장 방식 재검토', --max-rounds 1, the generic MAJORITY /
   * BUILD_WITH_CHANGES judge stub, OK reviewer stubs, an absolute
   * AGORA_OUTPUT_ROOT and a fixed AGORA_SESSION_EPOCH. Each of them used to
   * run that identical pipeline itself — six reviewer fan-outs, six
   * anonymizations and six judge calls to produce one result.
   *
   * The first case to ask starts the run; the rest await the same promise.
   * Every case still reads its own artifact (anon bundle, report.md, stderr,
   * exit code) or runs its own --gate, and none of them writes into the
   * session: --gate is read-only (agora.sh --help, "Which entry points
   * WRITE"). Cases that write (--set-stop, --round) or need a different input
   * (default output root, two rounds, failing vendors) keep their own session.
   */
  let sharedOneRoundRun: Promise<{ run: ScriptResult; sessionDir: string }> | undefined;
  function oneRoundAutoSession(): Promise<{ run: ScriptResult; sessionDir: string }> {
    sharedOneRoundRun ??= (async () => {
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      sharedFixturePaths.push(bin);
      const root = await mkdtemp(join(tmpdir(), 'agora-out-shared-1r-'));
      sharedFixturePaths.push(root);
      const run = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      return { run, sessionDir: run.stdout.trim().split('\n').pop() as string };
    })();
    return sharedOneRoundRun;
  }

  it('runs two gated-off rounds and lays out artifacts exactly as spec §4 prescribes', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-artifacts');
    // Records which branch each judge invocation actually took. Without it the
    // round-1 branch can be dead and every assertion below still passes: the
    // extraction bug this guards against (see the [0-9][0-9]* note) made
    // `round` empty, so the else-branch answered BOTH rounds and
    // judgeVerdict(1, 'SPLIT', 'REDESIGN') was never produced anywhere in the
    // suite — REDESIGN/SPLIT had no execution path through the pipeline at all.
    // It lives in the sandbox's `obs` sibling, not under the output root: it is
    // how the test watches the run, not an artifact the run produced.
    const branchLog = join(obs, 'judge-branch.log');
    // The judge stub keys off the round number embedded in the anon bundle it is handed.
    // `[0-9][0-9]*` (one-or-more), NOT `[0-9]*` (zero-or-more): judge_prompt
    // inlines verdict-schema.json BEFORE the bundle, and the schema's own
    // `"round": { "type": "number" }` line matches a zero-digit pattern, so
    // `head -1` picked the SCHEMA and `round` came out empty every time.
    const judgeStub = `
      prompt="\${!#}"
      round=$(printf '%s' "$prompt" | grep -o '"round": *[0-9][0-9]*' | head -1 | grep -o '[0-9][0-9]*')
      if [ "$round" = "1" ]; then
        printf 'round-1-branch\\n' >> '${branchLog}'
        printf '%s' '${judgeVerdict(1, 'SPLIT', 'REDESIGN')}'
      else
        printf 'else-branch:%s\\n' "$round" >> '${branchLog}'
        printf '%s' '${judgeVerdict(2, 'MAJORITY', 'BUILD_WITH_CHANGES')}'
      fi
    `;
    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) ${judgeStub};; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '2', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(result.exitCode).toBe(0);

      const sessionDir = result.stdout.trim().split('\n').pop() as string;
      expect(sessionDir).toContain('agora-');

      for (const rel of [
        'SEALED/raw/round-1/claude.json',
        'SEALED/raw/round-2/claude.json',
        'SEALED/mapping/round-1.json',
        'SEALED/mapping/round-2.json',
        'anon/round-1.json',
        'anon/round-2.json',
        'verdict/round-1.json',
        'verdict/round-2.json',
        'state.json',
        'report.md',
      ]) {
        expect(existsSync(join(sessionDir, rel))).toBe(true);
      }

      // Both stub branches ran, in order — round 1 took the round-1 branch and
      // round 2 fell through to the else with a correctly extracted "2".
      const branches = (await readFile(branchLog, 'utf-8')).trim().split('\n');
      expect(branches).toEqual(['round-1-branch', 'else-branch:2']);

      // ...and the round-1 branch's distinct verdict actually reached disk,
      // proving SPLIT/REDESIGN traverses the whole pipeline rather than just
      // being produced by the stub.
      const v1 = JSON.parse(await readFile(join(sessionDir, 'verdict/round-1.json'), 'utf-8'));
      expect(v1.consensus).toBe('SPLIT');
      expect(v1.verdict).toBe('REDESIGN');
      const v2 = JSON.parse(await readFile(join(sessionDir, 'verdict/round-2.json'), 'utf-8'));
      expect(v2.consensus).toBe('MAJORITY');
      expect(v2.verdict).toBe('BUILD_WITH_CHANGES');

      const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
      expect(state.round).toBe(2);
      expect(state.max_rounds).toBe(2);
      expect(state.mode).toBe('auto');
      expect(state.history.length).toBe(2);
      expect(state.history[0].verdict).toBe('REDESIGN');
      expect(state.history[0].consensus).toBe('SPLIT');
      expect(state.stop).toBe('MAX_ROUNDS');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);

  it('keeps every anon bundle free of vendor fingerprints across the whole session', async () => {
    const { sessionDir } = await oneRoundAutoSession();
    const bundle = await readFile(join(sessionDir, 'anon/round-1.json'), 'utf-8');
    expect(bundle).not.toMatch(BANNED_FINGERPRINT);
  }, 120_000);

  // spec §4: report.md is the ONE place where anonymity is lifted.
  it('reveals vendor identities only in report.md', async () => {
    const { sessionDir } = await oneRoundAutoSession();
    const report = await readFile(join(sessionDir, 'report.md'), 'utf-8');
    expect(report).toContain('claude:claude-opus-4-8');
    expect(report).toContain('omx:default');
    expect(report).toContain('agy:gemini-4-neon-high');
  }, 120_000);

  // spec §10: the gate shows labels, never vendors.
  it('renders a gate block that names labels but no vendors', async () => {
    const { sessionDir } = await oneRoundAutoSession();
    const gate = await runScript(
      AGORA_SCRIPT,
      ['--gate', '--session-dir', sessionDir, '--round', '1'],
      ''
    );
    expect(gate.exitCode).toBe(0);
    expect(gate.stdout).toContain('Agora Round 1/1');
    expect(gate.stdout).toContain('Consensus: MAJORITY');
    expect(gate.stdout).toMatch(/리뷰어:\s+A /);
    expect(gate.stdout).not.toMatch(BANNED_FINGERPRINT);
  }, 120_000);

  it('aborts the session when reviewers.sh reports two or more missing', async () => {
    const bin = await makeStubBin({ claude: 'exit 1', omx: 'exit 1', agy: AGY_OK_STUB });
    const root = join(tmpdir(), `agora-out-abort-${uniqueSuffix()}`);
    await mkdir(root, { recursive: true });
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(result.exitCode).toBe(3);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  // -----------------------------------------------------------------------
  // F1 regression (controller-verified, real stub-CLI run): agora.sh:244's
  // `printf '- 주제: %s\n' ...` had no `--` before its format string, which
  // BSD/bash printf parses as an option ("- : invalid option") because the
  // format string itself starts with a hyphen. The command failed but the
  // script kept going (no `set -e`, exit code stays 0), silently dropping the
  // topic line from report.md. Neither existing E2E test caught this because
  // none asserted the topic line's presence or looked at stderr at all.
  // -----------------------------------------------------------------------

  it('includes the session topic in report.md (F1: printf format-string-as-option regression)', async () => {
    // The shared session's topic is '상태 저장 방식 재검토' (oneRoundAutoSession).
    const { run, sessionDir } = await oneRoundAutoSession();
    expect(run.exitCode).toBe(0);
    const report = await readFile(join(sessionDir, 'report.md'), 'utf-8');
    // The bug dropped the ENTIRE "- 주제: ..." line, not just the value —
    // assert the full line shape, not just the bare topic substring
    // (which alone would also appear in the `## 최종 통합 초안` heading
    // area only incidentally and would not catch a missing label).
    expect(report).toMatch(/^- 주제: 상태 저장 방식 재검토$/m);
  }, 120_000);

  it('keeps stderr free of unexpected shell errors during a full session run (F1 regression guard)', async () => {
    const { run } = await oneRoundAutoSession();
    expect(run.exitCode).toBe(0);
    // Narrow shell-error signatures only — normal diagnostics like
    // "[agora] round 1 reviewers: 3 responded" or "[agora] round 1 judged
    // by rotation slot 1 (...)" must NOT trip this (they are expected on
    // every successful run, not error noise). `jq:\s*error` is included
    // because this script's field reads are all error-handling-free `jq`
    // calls — a `jq` error IS the representative silent-failure signature
    // here, exactly as `printf: - : invalid option` was for F1 (see the
    // "F2: R1 blank-slate" describe below for the mutation that proves it).
    expect(run.stderr).not.toMatch(
      /\bprintf:\s|invalid option|command not found|unbound variable|jq:\s*error/i
    );
  }, 120_000);

  // -----------------------------------------------------------------------
  // F1 (spec ❌, review round 2): the brief's Produces contract requires
  // stdout's last line to be the session dir's ABSOLUTE path. AGORA_OUTPUT_ROOT
  // defaults to a RELATIVE path (.claude/outputs/sessions); every E2E test
  // above injects an absolute AGORA_OUTPUT_ROOT (a tmpdir), so none of them
  // exercised the default-path branch. agora-runner (Task 8) may invoke
  // --round/--gate/--report from a different cwd than the one --start ran
  // in, so a relative path threaded through would resolve against the wrong
  // directory there.
  // -----------------------------------------------------------------------

  it('emits an absolute session-dir path even when AGORA_OUTPUT_ROOT is left at its default (F1 regression)', async () => {
    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    // A dedicated cwd (NOT AGORA_OUTPUT_ROOT) so the script's default
    // relative path (.claude/outputs/sessions) resolves somewhere isolated
    // and fully cleanable, without needing to inject the very env var this
    // test is proving the script works without.
    const cwd = join(tmpdir(), `agora-defaultroot-cwd-${uniqueSuffix()}`);
    await mkdir(cwd, { recursive: true });
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_SESSION_EPOCH: '1755230400',
        },
        cwd
      );
      expect(result.exitCode).toBe(0);
      const sessionDir = result.stdout.trim().split('\n').pop() as string;
      expect(sessionDir.startsWith('/')).toBe(true);
      expect(existsSync(join(sessionDir, 'state.json'))).toBe(true);
      expect(existsSync(join(sessionDir, 'report.md'))).toBe(true);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  }, 120_000);

  // -----------------------------------------------------------------------
  // F2 (Important, review round 2): the R1 blank-slate principle (spec §10 —
  // "R1 is the only genuinely independent review") had zero tests asserting
  // it from the PROMPT side. The reviewer proved this with a mutation: if
  // the `if [ "$round" -gt 1 ]` guard in build_reviewer_prompt is removed,
  // round 1 tries to read the non-existent verdict/round-0.json and `jq`
  // errors to stderr — yet every one of the 95 pre-existing tests stayed
  // green, because none of them read round-1's prompt file, and the old
  // stderr guard's pattern didn't include `jq:\s*error`. This positive/
  // negative pair closes that gap from the prompt-content side; the
  // updated stderr guard above closes it from the error-signature side.
  // -----------------------------------------------------------------------

  it('keeps round 1 a blank slate and injects prior-round context starting round 2 (spec §10 positive/negative pair)', async () => {
    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    const root = join(tmpdir(), `agora-out-r1-blank-${uniqueSuffix()}`);
    await mkdir(root, { recursive: true });
    try {
      const run = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '2', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(run.exitCode).toBe(0);
      const sessionDir = run.stdout.trim().split('\n').pop() as string;

      const round1Prompt = await readFile(
        join(sessionDir, 'SEALED/raw/round-1.prompt.txt'),
        'utf-8'
      );
      const round2Prompt = await readFile(
        join(sessionDir, 'SEALED/raw/round-2.prompt.txt'),
        'utf-8'
      );

      // Negative: round 1 carries NO prior-round frame of any kind.
      expect(round1Prompt).not.toContain('직전 라운드');

      // Positive: round 2 carries all three prior-round sections.
      expect(round2Prompt).toContain('직전 라운드 의제');
      expect(round2Prompt).toContain('직전 라운드 통합 초안');
      expect(round2Prompt).toContain('직전 라운드 익명 의견 요약');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  // ---------------------------------------------------------------------
  // Task 6 supplementary coverage — controller carry-over items from the
  // task brief (round-budget visibility) plus direct coverage of the two
  // entry points (--round, --report) the brief's own Step-1 tests never
  // exercise standalone (they only observe them through --start --auto).
  // ---------------------------------------------------------------------

  // Carry-over #2: judge worst case is ~15min (3 rotation slots x
  // AGORA_TIMEOUT_SECS default 300s each) on top of the reviewer fan-out.
  // The round loop must surface SOME duration signal so the user is not
  // blind to how long a round actually took — this does not implement a
  // full round-level timeout policy (out of this task's scope), only
  // visibility.
  it('surfaces round duration in the gate so the worst-case judge-rotation budget stays visible', async () => {
    const { sessionDir } = await oneRoundAutoSession();
    const gate = await runScript(
      AGORA_SCRIPT,
      ['--gate', '--session-dir', sessionDir, '--round', '1'],
      ''
    );
    expect(gate.exitCode).toBe(0);
    expect(gate.stdout).toMatch(/소요.*\d+\s*초/);
    expect(gate.stdout).not.toMatch(BANNED_FINGERPRINT);
  }, 120_000);

  describe('agora.sh --round <N> --session-dir <dir> (agora-runner delegation unit, spec §12)', () => {
    it('runs exactly one round via the documented CLI syntax and advances state.json', async () => {
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const root = join(tmpdir(), `agora-out-round-entry-${uniqueSuffix()}`);
      await mkdir(root, { recursive: true });
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        ...AGY_ON,
        AGORA_OMX_BIN: join(bin, 'omx'),
        AGORA_OUTPUT_ROOT: root,
        AGORA_SESSION_EPOCH: '1755230400',
      };
      try {
        // gated mode (no --auto): --start runs exactly round 1, then yields —
        // giving us a pristine, on-disk session dir to drive round 2 through
        // the standalone entry point ourselves, exactly as agora-runner would.
        const started = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '5'],
          '',
          env
        );
        expect(started.exitCode).toBe(0);
        const sessionDir = started.stdout.trim().split('\n').pop() as string;
        const s1 = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
        expect(s1.round).toBe(1);

        const roundResult = await runScript(
          AGORA_SCRIPT,
          ['--round', '2', '--session-dir', sessionDir],
          '',
          env
        );
        expect(roundResult.exitCode).toBe(0);
        const s2 = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
        expect(s2.round).toBe(2);
        expect(s2.history.length).toBe(2);
        expect(existsSync(join(sessionDir, 'anon/round-2.json'))).toBe(true);
        expect(existsSync(join(sessionDir, 'verdict/round-2.json'))).toBe(true);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  });

  // -----------------------------------------------------------------------
  // F3 (Important, review round 2): spec §10's gate option `e` requires user
  // agenda to be APPENDED after the judge's own agenda — the judge's REQ-6
  // agenda-setting authority must never be silently overwritten. Before this
  // fix there was no injection point at all for it; --round only ever read
  // agenda from the previous verdict file. This proves append-not-overwrite
  // from BOTH observable surfaces: the reviewer prompt text (what round 2's
  // reviewers actually see) and the anon bundle's .agenda[] (what the judge
  // itself reads next) — the judge's item must appear FIRST in both.
  // -----------------------------------------------------------------------

  describe('agora.sh --round --extra-agenda <json-array> (spec §10 gate "e": append, never overwrite)', () => {
    it('appends the user agenda after the judge agenda without overwriting it', async () => {
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const root = join(tmpdir(), `agora-out-extra-agenda-${uniqueSuffix()}`);
      await mkdir(root, { recursive: true });
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        ...AGY_ON,
        AGORA_OMX_BIN: join(bin, 'omx'),
        AGORA_OUTPUT_ROOT: root,
        AGORA_SESSION_EPOCH: '1755230400',
      };
      try {
        // gated mode: --start runs round 1. judgeVerdict()'s fixed agenda is
        // ['F2 의 심각도 판정 근거를 각자 제시할 것'] — that becomes verdict/round-1.json's
        // .agenda, the judge-authored agenda round 2 must not lose.
        const started = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '5'],
          '',
          env
        );
        expect(started.exitCode).toBe(0);
        const sessionDir = started.stdout.trim().split('\n').pop() as string;

        const roundResult = await runScript(
          AGORA_SCRIPT,
          ['--round', '2', '--session-dir', sessionDir, '--extra-agenda', '["사용자 추가 쟁점"]'],
          '',
          env
        );
        expect(roundResult.exitCode).toBe(0);

        // Surface 1: the reviewer prompt text round 2 actually sends out.
        const round2Prompt = await readFile(
          join(sessionDir, 'SEALED/raw/round-2.prompt.txt'),
          'utf-8'
        );
        const judgeIdxInPrompt = round2Prompt.indexOf('F2 의 심각도 판정 근거를 각자 제시할 것');
        const userIdxInPrompt = round2Prompt.indexOf('사용자 추가 쟁점');
        expect(judgeIdxInPrompt).toBeGreaterThan(-1);
        expect(userIdxInPrompt).toBeGreaterThan(-1);
        expect(judgeIdxInPrompt).toBeLessThan(userIdxInPrompt);

        // Surface 2: the anon bundle's .agenda[] — what the judge itself reads.
        const anon2 = JSON.parse(await readFile(join(sessionDir, 'anon/round-2.json'), 'utf-8'));
        expect(anon2.agenda).toEqual([
          'F2 의 심각도 판정 근거를 각자 제시할 것',
          '사용자 추가 쟁점',
        ]);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  });

  // -----------------------------------------------------------------------
  // I3 (code review): the pre-fix run_round combined --extra-agenda into
  // `agenda` via `jq -c --argjson extra "$extra_agenda" '. + $extra'` with NO
  // validation. The gate's `e` option is free text the orchestrator wraps
  // into a JSON array — one stray quote breaks it. When jq failed, `agenda`
  // silently collapsed to an empty string; build_reviewer_prompt then
  // rendered a blank agenda section, ALL THREE reviewer CLIs were still
  // invoked (and billed), and only anonymize.sh's later `--agenda ''`
  // failure surfaced the problem — after the cost was already paid.
  // run_round must reject a malformed --extra-agenda with exit 64 BEFORE any
  // vendor CLI runs.
  // -----------------------------------------------------------------------

  describe('agora.sh --round --extra-agenda validation (I3: reject before any vendor is invoked)', () => {
    const judgeStubBody = (name: string, callCountFile: string) => `
      echo "${name}" >> '${callCountFile}'
      case "$*" in
        *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';;
        *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';;
      esac
    `;
    const reviewerOnlyStubBody = (name: string, callCountFile: string) =>
      `echo "${name}" >> '${callCountFile}'\n${name === 'agy' ? AGY_OK_STUB : OK_STUB}`;

    it('accepts a valid JSON-array --extra-agenda and still advances the round (positive control)', async () => {
      const { base, root, obs } = await makeOutputSandbox('out-extra-agenda-valid');
      const callCountFile = join(obs, 'call-count');
      const bin = await makeStubBin({
        claude: judgeStubBody('claude', callCountFile),
        omx: reviewerOnlyStubBody('omx', callCountFile),
        agy: reviewerOnlyStubBody('agy', callCountFile),
      });
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        ...AGY_ON,
        AGORA_OMX_BIN: join(bin, 'omx'),
        AGORA_OUTPUT_ROOT: root,
        AGORA_SESSION_EPOCH: '1755230400',
      };
      try {
        const started = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '5'],
          '',
          env
        );
        expect(started.exitCode).toBe(0);
        const sessionDir = started.stdout.trim().split('\n').pop() as string;

        const roundResult = await runScript(
          AGORA_SCRIPT,
          ['--round', '2', '--session-dir', sessionDir, '--extra-agenda', '["추가 쟁점"]'],
          '',
          env
        );
        expect(roundResult.exitCode).toBe(0);
        const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
        expect(state.round).toBe(2);
        const anon2 = JSON.parse(await readFile(join(sessionDir, 'anon/round-2.json'), 'utf-8'));
        expect(anon2.agenda).toContain('추가 쟁점');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(base, { recursive: true, force: true });
      }
    }, 120_000);

    it('rejects a malformed --extra-agenda with exit 64 and never invokes a reviewer/judge CLI (negative)', async () => {
      const { base, root, obs } = await makeOutputSandbox('out-extra-agenda-invalid');
      const callCountFile = join(obs, 'call-count');
      const bin = await makeStubBin({
        claude: judgeStubBody('claude', callCountFile),
        omx: reviewerOnlyStubBody('omx', callCountFile),
        agy: reviewerOnlyStubBody('agy', callCountFile),
      });
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        ...AGY_ON,
        AGORA_OMX_BIN: join(bin, 'omx'),
        AGORA_OUTPUT_ROOT: root,
        AGORA_SESSION_EPOCH: '1755230400',
      };
      try {
        const started = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '5'],
          '',
          env
        );
        expect(started.exitCode).toBe(0);
        const sessionDir = started.stdout.trim().split('\n').pop() as string;

        // Round 1 legitimately invokes claude(reviewer) + claude(judge) +
        // omx(reviewer) + agy(reviewer) = 4 lines in the call-count file.
        const countAfterRound1 = (await readFile(callCountFile, 'utf-8')).trim().split('\n').length;
        expect(countAfterRound1).toBe(4);

        for (const malformed of [
          '롤백 경로 재검토',
          '{"foo":1}',
          'not json at all',
          '"a string"',
        ]) {
          const roundResult = await runScript(
            AGORA_SCRIPT,
            ['--round', '2', '--session-dir', sessionDir, '--extra-agenda', malformed],
            '',
            env
          );
          expect(roundResult.exitCode).toBe(64);
          expect(roundResult.stderr).toContain('--extra-agenda');
        }

        // No reviewer/judge CLI was ever invoked for any of the rejected
        // round-2 attempts — the call count must not have moved past round 1.
        const countAfterRejections = (await readFile(callCountFile, 'utf-8'))
          .trim()
          .split('\n').length;
        expect(countAfterRejections).toBe(countAfterRound1);

        // Round 2 artifacts were never created by the rejected attempts.
        expect(existsSync(join(sessionDir, 'SEALED/raw/round-2.prompt.txt'))).toBe(false);
        expect(existsSync(join(sessionDir, 'anon/round-2.json'))).toBe(false);
        expect(existsSync(join(sessionDir, 'verdict/round-2.json'))).toBe(false);

        // state.json is untouched by the rejected attempts.
        const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
        expect(state.round).toBe(1);
        expect(state.history.length).toBe(1);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(base, { recursive: true, force: true });
      }
    }, 120_000);
  });

  describe('agora.sh --report --session-dir <dir> (standalone report regeneration)', () => {
    it('regenerates report.md from the sealed mapping', async () => {
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${judgeVerdict(1, 'MAJORITY', 'BUILD_WITH_CHANGES')}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const root = join(tmpdir(), `agora-out-report-entry-${uniqueSuffix()}`);
      await mkdir(root, { recursive: true });
      const env = {
        PATH: `${bin}:${process.env.PATH}`,
        ...AGY_ON,
        AGORA_OMX_BIN: join(bin, 'omx'),
        AGORA_OUTPUT_ROOT: root,
        AGORA_SESSION_EPOCH: '1755230400',
      };
      try {
        const started = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
          '',
          env
        );
        const sessionDir = started.stdout.trim().split('\n').pop() as string;
        await rm(join(sessionDir, 'report.md'));
        expect(existsSync(join(sessionDir, 'report.md'))).toBe(false);

        const result = await runScript(AGORA_SCRIPT, ['--report', '--session-dir', sessionDir], '');
        expect(result.exitCode).toBe(0);
        const report = await readFile(join(sessionDir, 'report.md'), 'utf-8');
        expect(report).toContain('claude:claude-opus-4-8');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  });
});

// ---------------------------------------------------------------------
// Carry-over #1: judge.sh's exit 68 is a CONFIGURATION error (verdict
// schema unreadable), not a vendor/CLI failure — the round loop must
// consume it as an immediate hard stop, never as a target for a
// round-level retry (retrying would fail three times for the same
// reason and burn wall-clock for nothing).
// ---------------------------------------------------------------------

async function findSessionDir(root: string): Promise<string> {
  // readdir order is filesystem-defined, NOT creation or lexical order: bun on
  // APFS returns entries in name-hash order, so whether a dated session
  // directory or a sibling plain file comes first flips with the day's name.
  // Walking an entry without checking its type therefore turns a stray file
  // under `root` into an ENOTDIR that aborts the whole scan — on some calendar
  // days only. Filter to directories so the scan cannot be derailed at all.
  // (The observation files that used to sit here now live in the sandbox's
  // `obs` sibling — see makeOutputSandbox; this check is defence in depth.)
  const days = await readdir(root, { withFileTypes: true });
  for (const day of days) {
    if (!day.isDirectory()) continue;
    const dayDir = join(root, day.name);
    const entries = await readdir(dayDir);
    const match = entries.find((e) => e.startsWith('agora-'));
    if (match) return join(dayDir, match);
  }
  throw new Error(`no agora session dir found under ${root}`);
}

describe.concurrent('agora.sh --round consumes judge.sh exit 68 as a hard config-error stop (no retry)', () => {
  // S-1: same rewrite as the judge.sh "schema cannot be read" test above —
  // AGORA_VERDICT_SCHEMA instead of moving the real tracked file aside.
  // agora.sh sets no environment of its own (see the env-hygiene test), so the
  // var simply passes through to the judge.sh child by ordinary inheritance.
  it('propagates exit 68 immediately without retrying the round or advancing state.json', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-e68');
    const claudeCountFile = join(obs, 'claude-call-count');
    // Only the reviewer-shaped call (--model claude-opus-4-8) is ever expected
    // to fire; judge.sh's schema check aborts BEFORE it invokes any CLI, so a
    // second hit here would mean the round loop retried the whole round.
    const countingClaude = `
      case "$*" in
        *claude-opus-4-8*)
          count=$(cat '${claudeCountFile}' 2>/dev/null || echo 0)
          count=$((count + 1))
          printf '%s' "$count" > '${claudeCountFile}'
          printf '%s' '${VALID_RESPONSE}'
          ;;
        *) exit 1 ;;
      esac
    `;
    const bin = await makeStubBin({ claude: countingClaude, omx: OK_STUB, agy: AGY_OK_STUB });
    const missingSchema = join(obs, 'no-such-verdict-schema.json');
    expect(existsSync(missingSchema)).toBe(false);
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
          AGORA_VERDICT_SCHEMA: missingSchema,
        }
      );
      expect(result.exitCode).toBe(68);
      expect(result.stderr).toContain('verdict schema');

      const count = (await readFile(claudeCountFile, 'utf-8')).trim();
      expect(count).toBe('1');

      const sessionDir = await findSessionDir(root);
      const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
      expect(state.round).toBe(0);
      expect(state.history.length).toBe(0);
      expect(existsSync(join(sessionDir, 'verdict/round-1.json'))).toBe(false);
      // The shipped schema was never a participant in this test.
      expect(existsSync(join(SCRIPTS_DIR, 'verdict-schema.json'))).toBe(true);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// Carry-over #3: judge.sh claims "no route back to who said what" — an
// argument-passing guard already exists (see "passes only the anon file
// path to the judge process (argv guard)" above), but that guard is
// worthless if the round loop exports a sealed-path environment variable
// that a child bash process (judge.sh) silently inherits. agora.sh must
// never `export` anything — every path it needs is threaded through
// explicit CLI flags to reviewers.sh / anonymize.sh / judge.sh instead.
// ---------------------------------------------------------------------

describe.concurrent('agora.sh env hygiene (carry-over: judge.sh must never see a sealed-path env var)', () => {
  it('never exports an environment variable anywhere in its source (source guard)', async () => {
    const src = await readFile(AGORA_SCRIPT, 'utf-8');
    expect(src).not.toMatch(/^\s*export\s/m);
  });
});

// -------------------------------------------------------------------
// SKILL.md frontmatter contract (Task 7)
// -------------------------------------------------------------------

const SKILL_MD = resolve(import.meta.dir, '../../../.claude/skills/agora/SKILL.md');

describe.concurrent('agora SKILL.md', () => {
  it('exists with the required frontmatter fields', async () => {
    expect(existsSync(SKILL_MD)).toBe(true);
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src.startsWith('---\n')).toBe(true);
    const fm = src.split('---')[1];
    expect(fm).toContain('name: agora');
    expect(fm).toMatch(/description: .+/);
    expect(fm).toContain('scope: core');
    expect(fm).toContain('version: 1.0.0');
    expect(fm).toContain('user-invocable: true');
    expect(fm).toContain('argument-hint:');
  });

  // spec §12: agora is a CLI pipeline skill, not multi-agent orchestration.
  // The fork cap is 12 with 10 in use; there is no reason to spend one.
  it('does not declare context: fork', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).not.toContain('context: fork');
  });

  it('documents the round pipeline in call order', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    const iReviewers = src.indexOf('reviewers.sh');
    const iAnon = src.indexOf('anonymize.sh');
    const iJudge = src.indexOf('judge.sh');
    expect(iReviewers).toBeGreaterThan(-1);
    expect(iAnon).toBeGreaterThan(iReviewers);
    expect(iJudge).toBeGreaterThan(iAnon);
  });

  it('documents the gate keys and the spec §10 display block', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).toContain('Agora Round');
    expect(src).toContain('[c] 계속');
    expect(src).toContain('[s] 중단하고 보고서');
    expect(src).toContain('[e] 의제 추가 후 계속');
  });

  it('warns about --auto skipping the cost gate', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).toContain('--auto');
    expect(src).toMatch(/경고|주의/);
  });

  it('states that SEALED is off-limits to the orchestrator', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).toContain('SEALED');
    expect(src).toContain('report.md');
  });

  // Controller-added: SKILL.md must document AGORA_FORCE_TIMEOUT_FALLBACK as
  // test-only, so an operator does not set it in a production run (flagged
  // in Task 4 review as "undocumented in the interface doc").
  it('documents AGORA_FORCE_TIMEOUT_FALLBACK as test-only', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).toContain('AGORA_FORCE_TIMEOUT_FALLBACK');
    expect(src).toMatch(/테스트 전용/);
  });

  // Controller-added: exit 68 (schema config error) must be documented as
  // distinct from judge failure (exit 4) and not a retry target.
  //
  // Meaning-based, not layout-based: the exit-code table (§종료 코드) has a
  // dedicated 재시도 (retry) column, so this locates the `68` row directly
  // and reads its own retry cell — it does not depend on "재시도" and
  // "아니오/대상" sitting within N characters of each other in prose, which
  // breaks the moment the doc is reorganized into a table (as it correctly
  // was — the old proximity-based regex was coupled to a since-improved
  // sentence layout, not to the actual content).
  it('documents judge.sh exit 68 as a non-retried configuration error', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    const row68 = src.split('\n').find((line) => /^\s*\|\s*`68`\s*\|/.test(line));
    expect(row68).toBeDefined();
    if (!row68) throw new Error('unreachable — toBeDefined asserted above');
    const cells = row68
      .split('|')
      .map((c) => c.trim())
      .filter((c) => c.length > 0);
    // 코드 | 반환 스크립트 | 의미 | 재시도 — 4 data columns.
    expect(cells.length).toBe(4);
    expect(cells[2]).toMatch(/설정 오류|설정.{0,10}결함/); // configuration-error framing
    expect(cells[3]).toBe('아니오'); // retry column: No
  });
});

const RUNNER_MD = resolve(import.meta.dir, '../../../.claude/agents/agora-runner.md');

describe.concurrent('agora-runner agent', () => {
  it('exists with valid R006 frontmatter', async () => {
    expect(existsSync(RUNNER_MD)).toBe(true);
    const src = await readFile(RUNNER_MD, 'utf-8');
    const fm = src.split('---')[1];
    expect(fm).toContain('name: agora-runner');
    expect(fm).toMatch(/description: .+/);
    expect(fm).toMatch(/model: .+/);
    expect(fm).toContain('Bash');
    expect(fm).toContain('Read');
    expect(fm).toContain('Write');
    expect(fm).toContain('Glob');
  });

  // spec §12: the return payload is the last line of defence for the anon boundary.
  it('restricts its return contract to a verdict summary', async () => {
    const src = await readFile(RUNNER_MD, 'utf-8');
    expect(src).toContain('verdict');
    expect(src).toMatch(/반환.*요약|요약.*반환/);
    expect(src).toContain('SEALED');
    expect(src).toMatch(/반환하지 않|금지/);
  });

  // spec §12 / R020: one round per delegation, because a phase boundary is where
  // subagents stop mid-step.
  it('states that one delegation covers exactly one round', async () => {
    const src = await readFile(RUNNER_MD, 'utf-8');
    expect(src).toMatch(/라운드 1개|한 라운드|1 라운드/);
    expect(src).toContain('--round');
  });

  it('does not instruct the agent to interact with the user', async () => {
    const src = await readFile(RUNNER_MD, 'utf-8');
    expect(src).not.toContain('AskUserQuestion');
    expect(src).toMatch(/게이트.*오케스트레이터|오케스트레이터.*게이트/);
  });
});

// =====================================================================
// Review round 4 — behavioural coverage for invariants that the suite so
// far only asserted STRUCTURALLY (source greps, label-set shape) or not
// at all. Each block below names the wrong-but-passing implementation it
// exists to reject.
// =====================================================================

/**
 * Reverse of anonymize.sh's vendor_id(). Written out here on purpose rather
 * than derived from the script: a test that reads its expectations out of the
 * thing under test cannot disagree with it.
 */
const VENDOR_ID_TO_SLUG: Record<string, string> = {
  'claude:claude-opus-4-8': 'claude',
  'omx:default': 'omx',
  'agy:gemini-4-neon-high': 'agy',
};

interface ReviewerEntry {
  label: string;
  overall: string;
  rationale: string;
  findings: unknown[];
}

// ---------------------------------------------------------------------
// C4-1: label ↔ body ↔ sealed-mapping must agree three ways.
//
// Nothing in the suite tied a label's BODY to the vendor its sealed
// mapping names. The label-set assertions ("map has A/B/C", "bundle has 3
// reviewers") hold under any permutation, and the prior-round relabel test
// reads its expected vendor out of the mapping the same build produced —
// self-consistency, not correspondence.
//
// The implementation this rejects: replace build_bundle's map-driven
// assembly loop with a fixed `for slug in claude omx agy` loop that hands
// out A/B/C in raw-directory order. The sealed mapping still says
// A → whoever the shuffle picked, but the bundle's A now carries claude's
// text — the shuffle is neutralised and report.md attributes every opinion
// to the wrong vendor. Every pre-existing assertion still passes.
// ---------------------------------------------------------------------

describe.concurrent('anonymize.sh --build: label ↔ body ↔ sealed mapping (three-way correspondence)', () => {
  // Chosen by measurement so the shuffle displaces ALL THREE vendors off the
  // (claude, omx, agy) order build_bundle scans the raw dir in. Under an
  // identity permutation a fixed-order assembly loop emits a byte-identical
  // bundle, which would make this whole case vacuous — the guard right after
  // the build fails loudly if that ever becomes true.
  const DISPLACING_SEED = 'seedX';
  const RAW_DIR_ORDER = ['claude', 'omx', 'agy'];

  it('gives each label the body of the vendor the sealed mapping assigns to it', async () => {
    const dir = await makeSession('raw');
    try {
      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          DISPLACING_SEED,
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(0);

      const mapping = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8'));
      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(Object.keys(mapping.map).sort()).toEqual(['A', 'B', 'C']);
      expect(bundle.reviewers.length).toBe(3);

      // Vacuity guard: if the seed's permutation ever collapses to raw-dir
      // order, the correspondence check below stops being able to tell a
      // map-driven build from a map-blind one.
      const mappedOrder = ['A', 'B', 'C'].map((l) => VENDOR_ID_TO_SLUG[mapping.map[l]]);
      expect(mappedOrder).not.toEqual(RAW_DIR_ORDER);

      for (const label of ['A', 'B', 'C']) {
        const slug = VENDOR_ID_TO_SLUG[mapping.map[label]];
        expect(slug).toBeDefined();
        // Ground truth comes from the script's INPUT (the sealed raw file),
        // never from the mapping or the bundle it produced.
        const original = JSON.parse(
          await readFile(join(dir, 'SEALED/raw/round-1', `${slug}.json`), 'utf-8')
        );
        const entry = bundle.reviewers.find((r: ReviewerEntry) => r.label === label) as
          | ReviewerEntry
          | undefined;
        expect(entry).toBeDefined();
        expect((entry as ReviewerEntry).rationale).toBe(original.rationale);
        expect((entry as ReviewerEntry).overall).toBe(original.overall);
        // The raw fixtures already carry exactly the spec §5 whitelist, so
        // normalization is a no-op on them and a deep compare is valid.
        expect((entry as ReviewerEntry).findings).toEqual(original.findings);
      }

      // Without three mutually distinguishable bodies the loop above would
      // hold under an arbitrary permutation.
      expect(new Set(bundle.reviewers.map((r: ReviewerEntry) => r.rationale)).size).toBe(3);
      expect(new Set(bundle.reviewers.map((r: ReviewerEntry) => r.overall)).size).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------
// C4-2: the judge process must not be handed a filesystem route into
// SEALED — asserted by FOLLOWING what it was handed, not by grepping for
// the string "SEALED".
//
// The three pre-existing guards are all source/string checks, and the one
// runtime check ran against a session that had no SEALED/ at all, so the
// thing it measured was a tmpdir name. The implementation this rejects:
// pass the SESSION ROOT (or any path inside the session) to the judge CLI.
// No argv token would contain "SEALED", yet `<dir>/SEALED/mapping/...` is
// one dirname away.
// ---------------------------------------------------------------------

/**
 * Follow `p` — and up to `depth` of its ancestors — asking at each level
 * whether a sealed mapping is sitting there. Returns the sealed path actually
 * REACHED, or null. This answers "where does this handle get you", which is
 * the question a string check cannot.
 */
function reachSealedFrom(p: string, depth = 4): string | null {
  let cur = p;
  for (let i = 0; i <= depth; i++) {
    const probe = join(cur, 'SEALED', 'mapping', 'round-1.json');
    if (existsSync(probe)) return probe;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

/** Every absolute-path-looking substring in a blob of argv/env text. */
function absolutePathTokens(blob: string): string[] {
  return [...new Set(blob.match(/\/[A-Za-z0-9._+\-/]+/g) ?? [])];
}

describe.concurrent('judge.sh sealed isolation (behavioural: follow the handles, not the strings)', () => {
  it('hands the judge CLI no argv or env value from which SEALED is reachable', async () => {
    // A session that genuinely HAS sealed material — the previous runtime
    // guard did not, so there was nothing for it to fail on.
    const dir = await makeSession('raw');
    // Dumps live outside the session tree so they cannot themselves become a
    // route into it.
    const dumpDir = join(tmpdir(), `agora-judge-dump-${uniqueSuffix()}`);
    await mkdir(dumpDir, { recursive: true });
    const argvDump = join(dumpDir, 'argv.txt');
    const envDump = join(dumpDir, 'env.txt');

    const bin = await makeStubBin({
      claude: `printf '%s\\n' "$@" > "$STUB_ARGV_DUMP"; env > "$STUB_ENV_DUMP"; printf '%s' '${VALID_VERDICT}'`,
      agy: 'exit 1',
    });

    try {
      const built = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(built.exitCode).toBe(0);
      // Negative control for the probe itself: the sealed material exists, and
      // the probe DOES find it when handed a path the judge legitimately holds
      // (the anon bundle). If this ever returns null the assertions below are
      // meaningless.
      expect(reachSealedFrom(join(dir, 'anon', 'round-1.json'))).toBe(
        join(dir, 'SEALED', 'mapping', 'round-1.json')
      );
      expect(existsSync(join(dir, 'SEALED/raw/round-1/claude.json'))).toBe(true);

      await mkdir(join(dir, 'verdict'), { recursive: true });
      const run = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          STUB_ARGV_DUMP: argvDump,
          STUB_ENV_DUMP: envDump,
        }
      );
      expect(run.exitCode).toBe(0);

      const argv = await readFile(argvDump, 'utf-8');
      const envText = await readFile(envDump, 'utf-8');
      // The judge really was given the round's material (otherwise a stub that
      // received nothing at all would pass every check below).
      expect(argv).toContain('익명 번들');

      const candidates = [...absolutePathTokens(argv), ...absolutePathTokens(envText)];
      expect(candidates.length).toBeGreaterThan(0);

      const insideSession = candidates.filter((c) => c === dir || c.startsWith(`${dir}/`));
      expect(insideSession).toEqual([]);

      const reachable = candidates
        .map((c) => [c, reachSealedFrom(c)] as const)
        .filter(([, hit]) => hit !== null);
      expect(reachable).toEqual([]);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dumpDir, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// Env inheritance: the third route into the session, which neither the
// source guard ("agora.sh never exports") nor the argv guard covers.
//
// Both of those guards ask what THIS codebase hands to the child. Neither
// asks what was already in the environment when the operator ran agora.sh.
// AGORA_OUTPUT_ROOT is a documented operator knob, and everything the
// anonymity property protects lives underneath the directory it names — so
// a vendor or judge CLI that reads it out of its own environment can walk
// down to the sealed label↔vendor record without this codebase ever having
// passed it a path.
//
// The implementation these reject: launch the CLI with the inherited
// environment untouched. The stub dumps its OWN `env` and the assertions
// follow every absolute path in it, the same way the judge argv test above
// follows handles instead of grepping for the string "SEALED".
//
// The dump path itself is deliberately NOT an AGORA_*-prefixed variable —
// the strip is a prefix rule, so an AGORA_-prefixed dump path would be
// stripped too and the stub would have nowhere to write, which is exactly
// what happened when these were first run.
// ---------------------------------------------------------------------

/**
 * A session tree sitting under an output root, mirroring the production
 * layout `<root>/<day>/agora-<slug>-<hms>/SEALED/mapping/round-1.json`.
 * Returns both, so a test can hand the ROOT to a child and then ask whether
 * the sealed file underneath it was reachable from what the child received.
 */
async function makeRootedSession(tag: string): Promise<{ root: string; session: string }> {
  const root = join(
    tmpdir(),
    `agora-root-${tag}-${uniqueSuffix()}-${Math.random().toString(36).slice(2)}`
  );
  const session = join(root, '2026-08-15', 'agora-state-topic-T-133100');
  await mkdir(join(session, 'SEALED', 'mapping'), { recursive: true });
  await writeFile(
    join(session, 'SEALED', 'mapping', 'round-1.json'),
    JSON.stringify({ A: 'claude:claude-opus-4-8', B: 'omx:default', C: 'agy:gemini-4-neon-high' })
  );
  return { root, session };
}

/**
 * Sealed material reachable by walking DOWN from `p`, bounded by `depth`.
 *
 * reachSealedFrom above only ascends, which is the right question for a path
 * INSIDE a session but the wrong one for AGORA_OUTPUT_ROOT: the root sits
 * ABOVE the session, so the sealed record is one glob DOWN, and an
 * ascend-only probe returns null on the very leak this file is about
 * (measured). Both directions are asked, so "reachable" means what it says.
 */
function reachSealedUnder(p: string, depth = 4): string | null {
  if (depth < 0 || !existsSync(p)) return null;
  const direct = join(p, 'SEALED', 'mapping', 'round-1.json');
  if (existsSync(direct)) return direct;
  let entries: string[];
  try {
    entries = readdirSync(p, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return null;
  }
  for (const name of entries) {
    const hit = reachSealedUnder(join(p, name), depth - 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * Handles that name the output root or anything beneath it.
 *
 * This is the DESCENDING half of the question, asked precisely. Running
 * reachSealedUnder over every path token instead does not work and is worth
 * recording: the child legitimately carries TMPDIR, every test fixture here
 * lives under it, so a generic ancestor "reaches" the sealed file and the
 * assertion fails on paths that leak nothing (measured). Taken to its
 * conclusion that probe flags `/` as a leak. What actually matters is
 * whether an agora-specific coordinate was handed over.
 */
function tokensUnderRoot(tokens: string[], root: string): string[] {
  return tokens.filter((c) => c === root || c.startsWith(`${root}/`));
}

/** Every `NAME=` line of an `env` dump whose name carries the given prefix. */
function envNamesWithPrefix(dump: string, prefix: string): string[] {
  return dump
    .split('\n')
    .map((line) => line.slice(0, line.indexOf('=')))
    .filter((name) => name.startsWith(prefix));
}

describe.concurrent('vendor/judge CLIs inherit no AGORA_* variable (env is the third route in)', () => {
  it('gives a vendor CLI no environment value from which the sealed record is reachable', async () => {
    const { root, session } = await makeRootedSession('rv');
    const dumpDir = join(tmpdir(), `agora-envdump-rv-${uniqueSuffix()}`);
    await mkdir(dumpDir, { recursive: true });
    // Each vendor dumps to its own file, so a strip that only covered one
    // dispatch branch cannot hide behind another branch's clean dump.
    const dumpFor = (slug: string) => join(dumpDir, `${slug}.env`);
    const dumping = (slug: string) =>
      `env > '${dumpFor(slug)}'; ${slug === 'agy' ? AGY_OK_STUB : OK_STUB}`;

    const bin = await makeStubBin({
      claude: dumping('claude'),
      omx: dumping('omx'),
      agy: dumping('agy'),
    });
    const work = join(tmpdir(), `agora-envwork-rv-${uniqueSuffix()}`);
    await mkdir(work, { recursive: true });
    const promptFile = join(work, 'prompt.txt');
    await writeFile(promptFile, '주제: 상태 저장 방식 재검토');

    try {
      // Probe negative control: the sealed record really is reachable from
      // the root, so a leaked AGORA_OUTPUT_ROOT would genuinely get a vendor
      // there. Without this the assertions below could pass on an empty tree.
      const sealed = join(session, 'SEALED', 'mapping', 'round-1.json');
      expect(reachSealedFrom(join(session, 'anon'), 4)).toBe(sealed);
      // And specifically from the ROOT, which is what the leaked variable
      // carries — an ascend-only probe returns null here, so without this
      // the assertions below would be measuring nothing for that shape.
      expect(reachSealedUnder(root)).toBe(sealed);

      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', work, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          // The leak, set exactly the way an operator would set it.
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755300000',
        }
      );
      expect(result.exitCode).toBe(0);

      for (const slug of ['claude', 'omx', 'agy']) {
        // The vendor really ran — otherwise an empty dump would pass
        // every assertion below for the wrong reason. AGORA_OMX_BIN reaching
        // reviewers.sh is also what proves the strip is applied to the child
        // only: the omx dispatch resolved through that injected value.
        expect(existsSync(join(work, `SEALED/raw/round-1/${slug}.json`))).toBe(true);
        const dump = await readFile(dumpFor(slug), 'utf-8');

        // The load-bearing checks, both directions of "can this handle get
        // the vendor there": nothing at or under the output root (the leak's
        // own shape), and nothing from which the sealed file is reachable by
        // walking up (a handle inside the session).
        const tokens = absolutePathTokens(dump);
        expect(tokensUnderRoot(tokens, root)).toEqual([]);
        const reachable = tokens
          .map((c) => [c, reachSealedFrom(c)] as const)
          .filter(([, hit]) => hit !== null);
        expect(reachable).toEqual([]);

        expect(envNamesWithPrefix(dump, 'AGORA_')).toEqual([]);
        // Not `env -i`: a vendor CLI still needs PATH/HOME to authenticate
        // and to be found at all. Stripping everything would "pass" this
        // test while breaking every real run.
        expect(envNamesWithPrefix(dump, 'PATH')).toEqual(['PATH']);
      }
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dumpDir, { recursive: true, force: true });
      await rm(work, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  it('gives the judge CLI no environment value from which the sealed record is reachable', async () => {
    const { root, session } = await makeRootedSession('jd');
    const dumpDir = join(tmpdir(), `agora-envdump-jd-${uniqueSuffix()}`);
    await mkdir(dumpDir, { recursive: true });
    const envDump = join(dumpDir, 'judge.env');

    const bin = await makeStubBin({
      claude: `env > '${envDump}'; printf '%s' '${VALID_VERDICT}'`,
      agy: 'exit 1',
    });

    // The judge is handed only an anonymous bundle, placed inside the same
    // rooted session the leaked variable would point at.
    await mkdir(join(session, 'anon'), { recursive: true });
    await mkdir(join(session, 'verdict'), { recursive: true });
    const anonFile = join(session, 'anon', 'round-1.json');
    await writeFile(anonFile, JSON.stringify({ round: 1, reviewers: [{ label: 'A', body: {} }] }));

    try {
      const sealed = join(session, 'SEALED', 'mapping', 'round-1.json');
      expect(reachSealedFrom(anonFile)).toBe(sealed);
      expect(reachSealedUnder(root)).toBe(sealed);

      const run = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          anonFile,
          '--out-file',
          join(session, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755300000',
        }
      );
      expect(run.exitCode).toBe(0);

      const dump = await readFile(envDump, 'utf-8');
      const tokens = absolutePathTokens(dump);
      expect(tokensUnderRoot(tokens, root)).toEqual([]);
      const reachable = tokens
        .map((c) => [c, reachSealedFrom(c)] as const)
        .filter(([, hit]) => hit !== null);
      expect(reachable).toEqual([]);

      expect(envNamesWithPrefix(dump, 'AGORA_')).toEqual([]);
      expect(envNamesWithPrefix(dump, 'PATH')).toEqual(['PATH']);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dumpDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);

  // The strip must not eat the configuration the scripts themselves read —
  // read time and pass time are different moments. AGORA_VERDICT_SCHEMA is
  // the sharpest case: judge.sh reads it to locate the schema it validates
  // against, and a strip applied too early would send the judge to its
  // default schema (or to none) while the test believed it was substituted.
  it('still honours AGORA_VERDICT_SCHEMA in judge.sh while stripping it from the child', async () => {
    const { root, session } = await makeRootedSession('schema');
    const dumpDir = join(tmpdir(), `agora-envdump-schema-${uniqueSuffix()}`);
    await mkdir(dumpDir, { recursive: true });
    const envDump = join(dumpDir, 'judge.env');
    const bin = await makeStubBin({
      claude: `env > '${envDump}'; printf '%s' '${VALID_VERDICT}'`,
      agy: 'exit 1',
    });
    await mkdir(join(session, 'anon'), { recursive: true });
    const anonFile = join(session, 'anon', 'round-1.json');
    await writeFile(anonFile, JSON.stringify({ round: 1, reviewers: [] }));

    try {
      // Pointed at a path that does not exist: judge.sh exits 68 only if it
      // actually READ the variable. Exit 0 here would mean the strip ran too
      // early and the override never took effect.
      const run = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          anonFile,
          '--out-file',
          join(session, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OUTPUT_ROOT: root,
          AGORA_VERDICT_SCHEMA: join(dumpDir, 'no-such-schema.json'),
        }
      );
      expect(run.exitCode).toBe(68);
      expect(run.stderr).toContain('cannot read or parse verdict schema');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dumpDir, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// C3: the fallback watchdog must not orphan its own `sleep`.
//
// The existing F1 cases cannot see this defect: they run at
// AGORA_TIMEOUT_SECS=1, so the watchdog's sleep dies of old age inside the
// observation window, and they only exercise the TIMEOUT path — where the
// sleep has by definition already elapsed. The leak is on the SUCCESS
// path, at production-sized timeouts. The implementation this rejects is
// the pre-fix `kill -TERM "$watcher"`, which reaps the subshell and
// re-parents its sleep to init for the full timeout.
// ---------------------------------------------------------------------

describe.concurrent('C3: the timeout watchdog leaves no orphaned sleep on the SUCCESS path', () => {
  /**
   * Seven digits, so it can collide neither with the six-digit markers the F1
   * process-group cases use nor with any plausible real `sleep N` on the box.
   * The value doubles as AGORA_TIMEOUT_SECS, i.e. as the watchdog's own sleep
   * argument, which is what makes it findable with pgrep.
   */
  function watchdogMarker(): string {
    return String(1000000 + Math.floor(Math.random() * 9000000));
  }

  it('reviewers.sh: no watchdog sleep survives a round every vendor completed', async () => {
    const marker = watchdogMarker();
    const bin = await makeStubBin({ claude: OK_STUB, omx: OK_STUB, agy: AGY_OK_STUB });
    const dir = join(tmpdir(), `agora-rv-c3-${uniqueSuffix()}`);
    await mkdir(dir, { recursive: true });
    const promptFile = join(dir, 'prompt.txt');
    await writeFile(promptFile, '주제: 상태 저장 방식 재검토');
    try {
      const result = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', dir, '--round', '1', '--prompt-file', promptFile],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          // Production-sized budget: the stubs return instantly, so every
          // watchdog sleep is still alive when run_with_timeout returns.
          AGORA_TIMEOUT_SECS: marker,
          AGORA_FORCE_TIMEOUT_FALLBACK: '1',
        }
      );
      expect(result.exitCode).toBe(0);
      // Every vendor really did succeed — this is the success path, not a
      // round that failed its way past the watchdog.
      for (const slug of ['claude', 'omx', 'agy']) {
        expect(existsSync(join(dir, `SEALED/raw/round-1/${slug}.json`))).toBe(true);
      }

      expect(await pgrepUntilGone(`sleep ${marker}`)).toBe('');
    } finally {
      await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  it('judge.sh: no watchdog sleep survives a verdict the first slot produced', async () => {
    const marker = watchdogMarker();
    const bin = await makeStubBin({
      claude: `printf '%s' '${VALID_VERDICT}'`,
      agy: 'exit 1',
    });
    const dir = join(tmpdir(), `agora-judge-c3-${uniqueSuffix()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          join(dir, 'verdict/round-1.json'),
          '--round',
          '1',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_TIMEOUT_SECS: marker,
          AGORA_FORCE_TIMEOUT_FALLBACK: '1',
        }
      );
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'verdict/round-1.json'))).toBe(true);

      expect(await pgrepUntilGone(`sleep ${marker}`)).toBe('');
    } finally {
      await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// C4-4: contract surfaces introduced by this round of fixes. Each is
// asserted by RUNNING the script and reading its effect, never by reading
// --help text or grepping the source.
// ---------------------------------------------------------------------

/** A schema-complete verdict, with named fields overridable per test. */
function verdictWith(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    round: 1,
    judge: 'slot',
    consensus: 'MAJORITY',
    verdict: 'BUILD_WITH_CHANGES',
    resolved: [{ id: 'F1', resolution: '해소됨' }],
    unresolved: [{ id: 'F2', severity: 'HIGH', positions: 'A KEEP / B REJECT' }],
    agenda: ['F2 심각도 판정 근거'],
    draft: '## 통합 초안',
    new_findings: 2,
    notes: '리뷰어 3인 전원 응답',
    ...overrides,
  });
}

/**
 * Drive a complete single-round --auto session with stub CLIs and hand back
 * the session dir plus everything the caller must clean up.
 */
async function completedAutoSession(tag: string): Promise<{
  dir: string;
  root: string;
  bin: string;
  env: Record<string, string>;
}> {
  const bin = await makeStubBin({
    claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${verdictWith()}';; esac`,
    omx: OK_STUB,
    agy: AGY_OK_STUB,
  });
  const root = join(tmpdir(), `agora-out-${tag}-${uniqueSuffix()}`);
  await mkdir(root, { recursive: true });
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    ...AGY_ON,
    AGORA_OMX_BIN: join(bin, 'omx'),
    AGORA_OUTPUT_ROOT: root,
    AGORA_SESSION_EPOCH: '1755230400',
  };
  const started = await runScript(
    AGORA_SCRIPT,
    ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
    '',
    env
  );
  if (started.exitCode !== 0) {
    throw new Error(`session start failed (rc=${started.exitCode}): ${started.stderr}`);
  }
  return { dir: started.stdout.trim().split('\n').pop() as string, root, bin, env };
}

describe.concurrent('agora.sh --set-stop: the session ending is recorded and reaches report.md', () => {
  it('round-trips every stop code decide_stop can emit into 종료 사유', async () => {
    const s = await completedAutoSession('setstop');
    try {
      for (const code of ['CONSENSUS', 'STALLED', 'MAX_ROUNDS', 'USER']) {
        const set = await runScript(
          AGORA_SCRIPT,
          ['--set-stop', code, '--session-dir', s.dir],
          '',
          s.env
        );
        expect(set.exitCode).toBe(0);
        const state = JSON.parse(await readFile(join(s.dir, 'state.json'), 'utf-8'));
        expect(state.stop).toBe(code);

        const report = await runScript(
          AGORA_SCRIPT,
          ['--report', '--session-dir', s.dir],
          '',
          s.env
        );
        expect(report.exitCode).toBe(0);
        const md = await readFile(join(s.dir, 'report.md'), 'utf-8');
        expect(md).toContain(`- 종료 사유: ${code}`);
        expect(md).not.toContain('종료 사유: UNKNOWN');
      }
    } finally {
      await rm(s.bin, { recursive: true, force: true });
      await rm(s.root, { recursive: true, force: true });
    }
  }, 120_000);

  it('rejects CONTINUE, a typo and a lower-cased code with exit 64 and leaves .stop untouched', async () => {
    const s = await completedAutoSession('setstop-reject');
    try {
      // Establish a distinctive baseline so "untouched" is observable.
      expect(
        (await runScript(AGORA_SCRIPT, ['--set-stop', 'USER', '--session-dir', s.dir], '', s.env))
          .exitCode
      ).toBe(0);

      for (const bad of ['CONTINUE', 'CONSENUS', 'consensus', 'max_rounds', 'STOPPED']) {
        const result = await runScript(
          AGORA_SCRIPT,
          ['--set-stop', bad, '--session-dir', s.dir],
          '',
          s.env
        );
        expect(result.exitCode).toBe(64);
        const state = JSON.parse(await readFile(join(s.dir, 'state.json'), 'utf-8'));
        expect(state.stop).toBe('USER');
      }
    } finally {
      await rm(s.bin, { recursive: true, force: true });
      await rm(s.root, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.concurrent('agora.sh run_round state-write guard (exit 73, state.json left alone)', () => {
  // The guard's stated trigger is a judge whose new_findings is not a number
  // reaching jq --argjson. judge.sh's own type check normally intercepts that
  // first, so to reach the guard the judge is pointed (via the existing
  // AGORA_VERDICT_SCHEMA test hook) at a schema that declares new_findings as a
  // number|string UNION — validate_verdict skips non-plain-string types by
  // design, so the bad value flows through exactly as it would if the schema
  // ever loosened. This is a defence-in-depth layer; it is tested as one.
  it('exits 73 without advancing state.json when new_findings is not numeric', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-nf73');
    const schema = JSON.parse(await readFile(join(SCRIPTS_DIR, 'verdict-schema.json'), 'utf-8'));
    schema.properties.new_findings = { type: ['number', 'string'] };
    const looseSchema = join(obs, 'loose-verdict-schema.json');
    await writeFile(looseSchema, JSON.stringify(schema));

    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${verdictWith({ new_findings: 'three' })}';; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
          AGORA_VERDICT_SCHEMA: looseSchema,
        }
      );
      expect(result.exitCode).toBe(73);
      expect(result.stderr).toContain('three');

      const sessionDir = await findSessionDir(root);
      // The judge DID answer — this is a recording failure, not a judge failure.
      expect(existsSync(join(sessionDir, 'verdict/round-1.json'))).toBe(true);
      const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
      expect(state.round).toBe(0);
      expect(state.history.length).toBe(0);
      // No report may be produced for a round that was never recorded.
      expect(existsSync(join(sessionDir, 'report.md'))).toBe(false);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.concurrent('judge.sh verdict type validation stops a wrong-typed field at the source', () => {
  // A judge answering `"agenda": "1. 단일 의제"` used to be written straight to
  // verdict/round-N.json; the NEXT round then read it back, collapsed the
  // agenda to empty, and invoked (and billed) all three vendors on a blank
  // agenda. The type check must reject it before any of that happens.
  it('rejects a string agenda on every rotation slot and never reaches the next round', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-agenda-type');
    const reviewerCalls = join(obs, 'reviewer-calls');
    const judgeCalls = join(obs, 'judge-calls');
    const badVerdict = verdictWith({ agenda: '1. 단일 의제' });

    const bin = await makeStubBin({
      claude: `case "$*" in
        *claude-opus-4-8*) echo claude >> '${reviewerCalls}'; printf '%s' '${VALID_RESPONSE}';;
        *) echo judge >> '${judgeCalls}'; printf '%s' '${badVerdict}';;
      esac`,
      omx: `echo omx >> '${reviewerCalls}'; ${OK_STUB}`,
      agy: `case "$*" in
        *gemini-4-neon-high*) echo agy >> '${reviewerCalls}'; ${AGY_OK_STUB};;
        *) echo judge >> '${judgeCalls}'; ${agyStub(badVerdict)};;
      esac`,
    });
    try {
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '2', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      // Every rotation slot answered and every answer was rejected.
      expect(result.exitCode).toBe(4);
      expect(result.stderr).toContain('agenda');
      expect(result.stderr).toContain('array');
      expect((await readFile(judgeCalls, 'utf-8')).trim().split('\n').length).toBe(3);

      // The decisive assertion: round 2's vendors were never invoked (and so
      // never billed) on the back of a malformed agenda.
      expect((await readFile(reviewerCalls, 'utf-8')).trim().split('\n').length).toBe(3);

      const sessionDir = await findSessionDir(root);
      expect(existsSync(join(sessionDir, 'verdict/round-1.json'))).toBe(false);
      expect(existsSync(join(sessionDir, 'SEALED/raw/round-2'))).toBe(false);
      const state = JSON.parse(await readFile(join(sessionDir, 'state.json'), 'utf-8'));
      expect(state.round).toBe(0);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);
});

describe.concurrent('anonymize.sh two-valid-reviewer floor (spec §11)', () => {
  // reviewers.sh's own floor counts vendors that failed to RESPOND; it cannot
  // see a response that arrived and then failed validate_response. With only
  // one valid opinion left, a bundle would let the judge rule "consensus" on a
  // single voice.
  it('aborts with exit 3 and writes no bundle when only one response validates', async () => {
    const dir = await makeSession('raw');
    try {
      // counter is mandatory and must be non-empty (spec §5).
      const violating = JSON.stringify({
        findings: [
          {
            id: 'F9',
            severity: 'HIGH',
            claim: 'x',
            evidence: 'y',
            impact: 'z',
            counter: '',
            verdict: 'MODIFY',
          },
        ],
        overall: 'BUILD',
        rationale: 'counter 가 비어 있어 계약 위반이다',
      });
      await writeFile(join(dir, 'SEALED/raw/round-1/agy.json'), violating);
      await writeFile(join(dir, 'SEALED/raw/round-1/omx.json'), violating);

      const result = await runScript(
        ANONYMIZE_SCRIPT,
        [
          '--build',
          '--session-dir',
          dir,
          '--round',
          '1',
          '--seed',
          'agora-1-r1',
          '--topic',
          '상태 저장 방식 재검토',
          '--attachments',
          '[]',
          '--agenda',
          '[]',
        ],
        ''
      );
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toContain('2 or more are required');
      // Nothing was written at either trust-boundary path.
      expect(existsSync(join(dir, 'anon/round-1.json'))).toBe(false);
      expect(existsSync(join(dir, 'SEALED/mapping/round-1.json'))).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe.concurrent('agora.sh --start gated: the stdout channel carries the session dir and nothing else', () => {
  // The documented idiom is `dir=$(agora.sh --start ...)`, which captures
  // stdout wholesale — one stray line on stdout and $dir stops being a path.
  it('prints exactly one stdout line (an existing dir) and puts the gate on stderr', async () => {
    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${verdictWith()}';; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    const root = join(tmpdir(), `agora-out-gate-channel-${uniqueSuffix()}`);
    await mkdir(root, { recursive: true });
    try {
      const started = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '5'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(started.exitCode).toBe(0);

      const stdoutLines = started.stdout.split('\n').filter((l) => l.length > 0);
      expect(stdoutLines.length).toBe(1);
      const dir = stdoutLines[0];
      expect(dir.startsWith('/')).toBe(true);
      expect(existsSync(join(dir, 'state.json'))).toBe(true);

      // The gate block itself is on stderr, in full.
      expect(started.stderr).toContain('Agora Round 1/5');
      expect(started.stderr).toContain('[c] 계속');
      expect(started.stderr).toContain('[s] 중단하고 보고서');
      expect(started.stderr).toContain('[e] 의제 추가 후 계속');
      // ...and no fragment of it leaked onto stdout.
      expect(started.stdout).not.toContain('Agora Round');
      expect(started.stdout).not.toContain('[c] 계속');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(root, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// C4-5: max_severity is DERIVED, and nothing derived it under test.
//
// Every stub in the suite emits a single HIGH unresolved item, so an
// implementation that ignores .unresolved entirely and returns the
// constant "HIGH" passes the whole file. The value is not cosmetic: it is
// one of decide_stop's two STALLED inputs, so a wrong max_severity
// propagates into the session's termination decision.
// ---------------------------------------------------------------------

describe.concurrent('agora.sh max_severity is reduced from the round unresolved list', () => {
  it('records the maximum severity per round, across every rung of the ladder', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-maxsev');
    const judgeCount = join(obs, 'judge-count');

    // Round N's unresolved list, and the max the reduction must yield.
    const ladder: Array<{ severities: string[]; expected: string }> = [
      { severities: [], expected: 'NONE' },
      { severities: ['LOW'], expected: 'LOW' },
      { severities: ['MEDIUM', 'LOW'], expected: 'MEDIUM' },
      { severities: ['LOW', 'HIGH', 'MEDIUM'], expected: 'HIGH' },
      { severities: ['MEDIUM', 'CRITICAL', 'LOW'], expected: 'CRITICAL' },
    ];

    // MAJORITY (never UNANIMOUS) and a non-zero new_findings on every round,
    // so neither the CONSENSUS nor the STALLED stop can fire and all five
    // rounds actually run.
    const verdictFor = (n: number) =>
      verdictWith({
        round: n,
        consensus: 'MAJORITY',
        verdict: 'BUILD_WITH_CHANGES',
        new_findings: 2,
        unresolved: ladder[n - 1].severities.map((severity, i) => ({
          id: `F${n}${i}`,
          severity,
          positions: 'A KEEP / B REJECT',
        })),
      });

    // One shared counter across both judge-capable stubs: the rotation lands on
    // claude for rounds 1/4 and on agy for rounds 2/3/5, and the counter is
    // what makes "which round is this" observable to either of them.
    // agy answers inside its JSON envelope (#1985), claude answers bare.
    const judgeBranch = (wrap: (inner: string) => string) => `
      n=$(cat '${judgeCount}' 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > '${judgeCount}'
      case "$n" in
        1) ${wrap(verdictFor(1))};;
        2) ${wrap(verdictFor(2))};;
        3) ${wrap(verdictFor(3))};;
        4) ${wrap(verdictFor(4))};;
        *) ${wrap(verdictFor(5))};;
      esac`;
    const bare = (inner: string) => `printf '%s' '${inner}'`;

    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) ${judgeBranch(bare)};; esac`,
      omx: OK_STUB,
      agy: `case "$*" in *gemini-4-neon-high*) ${AGY_OK_STUB};; *) ${judgeBranch(agyStub)};; esac`,
    });
    try {
      const started = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '5', '--auto'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(started.exitCode).toBe(0);
      const dir = started.stdout.trim().split('\n').pop() as string;
      const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf-8'));

      // All five rounds ran, so all five rungs were exercised.
      expect(state.history.length).toBe(5);
      expect(state.history.map((h: { max_severity: string }) => h.max_severity)).toEqual(
        ladder.map((l) => l.expected)
      );
      // Five distinct values — a constant-returning implementation cannot
      // satisfy this even by luck.
      expect(new Set(ladder.map((l) => l.expected)).size).toBe(5);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// --attach is part of the skill's PUBLIC interface — SKILL.md's
// argument-hint advertises it and agora.sh's own usage block documents it —
// and nothing in this suite exercised it. Three separate things have to
// hold for the flag to mean anything, and each can break independently:
//
//   1. the paths land in state.json's `attachments` (start_session),
//   2. each attachment's CONTENT is inlined into the reviewer prompt
//      (build_reviewer_prompt) and reaches the reviewer CLI's argv,
//   3. a path that does not resolve behaves the way the implementation
//      actually behaves — see the second test, which pins measured
//      behaviour rather than desired behaviour.
//
// (2) is the one worth stating plainly: start_session already hard-fails
// (exit 73) if the attachments cannot be recorded, precisely because
// "reviewers billed for a review without the documents" is the failure it
// fears. That guard protects the RECORDING step only; nothing protected the
// step that turns the record into prompt text.
// ---------------------------------------------------------------------

/**
 * Stub set for an --attach session: claude answers as both reviewer and
 * judge, agy answers as a reviewer, and omx additionally dumps the argv it
 * was handed so the test can see the prompt the reviewer CLI actually
 * received — not merely the prompt file agora.sh wrote.
 */
async function attachStubBin(argvDump: string): Promise<string> {
  return makeStubBin({
    claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${verdictWith()}';; esac`,
    omx: `printf '%s' "\${!#}" > '${argvDump}'\n${OK_STUB}`,
    agy: AGY_OK_STUB,
  });
}

describe.concurrent('agora.sh --start --attach', () => {
  it('records every attachment in state.json and inlines each one into the reviewer prompt', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-attach-ok');
    // The documents are test INPUT, so they belong in the observation
    // sibling, never under the session output root.
    const docA = join(obs, 'design-a.md');
    const docB = join(obs, 'design-b.md');
    const argvDump = join(obs, 'omx-argv.txt');
    // Distinct improbable markers: an implementation that inlines the PATH
    // but not the CONTENT, or that inlines only the first attachment, fails
    // on the body assertions below rather than sliding through.
    await writeFile(docA, 'ATTACH_BODY_MARKER_ALPHA\n');
    await writeFile(docB, 'ATTACH_BODY_MARKER_BETA\n');
    const bin = await attachStubBin(argvDump);
    try {
      const started = await runScript(
        AGORA_SCRIPT,
        [
          '--start',
          '상태 저장 방식 재검토',
          '--attach',
          docA,
          '--attach',
          docB,
          '--max-rounds',
          '1',
          '--auto',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      expect(started.exitCode).toBe(0);
      const dir = started.stdout.trim().split('\n').pop() as string;

      // (1) Recorded verbatim, in the order the flags were given — repeated
      // --attach accumulates rather than overwriting.
      const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf-8'));
      expect(state.attachments).toEqual([docA, docB]);

      // (2) Content — not just the path — reaches the prompt, both
      // attachments, in flag order.
      const prompt = await readFile(join(dir, 'SEALED/raw/round-1.prompt.txt'), 'utf-8');
      expect(prompt).toContain('첨부 문서:');
      expect(prompt).toContain('ATTACH_BODY_MARKER_ALPHA');
      expect(prompt).toContain('ATTACH_BODY_MARKER_BETA');
      expect(prompt.indexOf('ATTACH_BODY_MARKER_ALPHA')).toBeLessThan(
        prompt.indexOf('ATTACH_BODY_MARKER_BETA')
      );
      // Each body sits directly under its own `--- <path> ---` header, so a
      // future change that emitted headers and bodies as two separate runs
      // (all headers, then all bodies) would be caught.
      const lines = prompt.split('\n');
      expect(lines[lines.indexOf(`--- ${docA} ---`) + 1]).toBe('ATTACH_BODY_MARKER_ALPHA');
      expect(lines[lines.indexOf(`--- ${docB} ---`) + 1]).toBe('ATTACH_BODY_MARKER_BETA');

      // ...and the prompt FILE is not the contract — the reviewer CLI's argv
      // is. Asserting only on the file would miss a break between "prompt
      // written" and "prompt handed to the vendor".
      const argv = await readFile(argvDump, 'utf-8');
      expect(argv).toContain('ATTACH_BODY_MARKER_ALPHA');
      expect(argv).toContain('ATTACH_BODY_MARKER_BETA');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);

  // An unreadable attachment is now MARKED as unreadable in the prompt and
  // reported on stderr, instead of emitting a bare header with nothing under
  // it. The earlier revision of this test pinned that silent behaviour as
  // measured-not-desired; the implementation has since been corrected, so
  // this asserts the correction on both channels.
  //
  // The distinction being defended is "could not be read" vs "is empty":
  // a heading with nothing beneath it reads as the latter to a reviewer, and
  // all three vendors are billed for the round either way. Both channels are
  // asserted because they reach different audiences — the marker reaches the
  // reviewers (and persists in the prompt file), stderr reaches the operator.
  //
  // Not aborting stays part of the contract and is asserted below: the
  // session still completes, the readable attachments on either side are
  // still inlined in full, and the dead path is still recorded in state.json.
  it('marks an unreadable attachment in the prompt and warns on stderr, without aborting', async () => {
    const { base, root, obs } = await makeOutputSandbox('out-attach-missing');
    const present = join(obs, 'present.md');
    const missing = join(obs, 'no-such-attachment.md');
    const trailing = join(obs, 'trailing.md');
    const argvDump = join(obs, 'omx-argv.txt');
    await writeFile(present, 'ATTACH_BODY_MARKER_PRESENT\n');
    await writeFile(trailing, 'ATTACH_BODY_MARKER_TRAILING\n');
    expect(existsSync(missing)).toBe(false);
    const bin = await attachStubBin(argvDump);
    try {
      const started = await runScript(
        AGORA_SCRIPT,
        [
          '--start',
          '상태 저장 방식 재검토',
          // Missing one in the MIDDLE: its section is then bounded by the
          // next header, so "zero body lines" is directly observable
          // instead of being confused with the end of the block.
          '--attach',
          present,
          '--attach',
          missing,
          '--attach',
          trailing,
          '--max-rounds',
          '1',
          '--auto',
        ],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_ON,
          AGORA_OMX_BIN: join(bin, 'omx'),
          AGORA_OUTPUT_ROOT: root,
          AGORA_SESSION_EPOCH: '1755230400',
        }
      );
      // The unreadable attachment does not abort the session.
      expect(started.exitCode).toBe(0);
      const dir = started.stdout.trim().split('\n').pop() as string;

      // It is recorded exactly like the readable ones — start_session does
      // not filter on existence.
      const state = JSON.parse(await readFile(join(dir, 'state.json'), 'utf-8'));
      expect(state.attachments).toEqual([present, missing, trailing]);

      const prompt = await readFile(join(dir, 'SEALED/raw/round-1.prompt.txt'), 'utf-8');
      const lines = prompt.split('\n');

      // The bare `--- <path> ---` form — the one that reads as "this
      // document is empty" — must not appear for the unreadable path at all.
      // This is the assertion the old silent behaviour failed.
      expect(lines).not.toContain(`--- ${missing} ---`);

      // What appears instead: a single header line that names the same path
      // and states, in the prompt the reviewer actually reads, both that it
      // could not be read AND that this is not the same as being empty.
      const marked = lines.filter((l) => l.includes(missing));
      expect(marked.length).toBe(1);
      expect(marked[0]).toContain('읽을 수 없');
      expect(marked[0]).toContain('비어 있다는 뜻이 아');

      const iMissing = lines.indexOf(marked[0]);
      // Still zero body lines — the document genuinely was not read, so the
      // very next line is the FOLLOWING attachment's header. The marker
      // replaces the misleading header; it does not fabricate content.
      expect(lines[iMissing + 1]).toBe(`--- ${trailing} ---`);

      // Control: the readable attachments on either side are unaffected, so
      // the marked section is specific to the unreadable path and not a
      // wholesale attachment failure that would make the assertions above
      // pass for the wrong reason.
      expect(lines[lines.indexOf(`--- ${present} ---`) + 1]).toBe('ATTACH_BODY_MARKER_PRESENT');
      expect(lines[iMissing + 2]).toBe('ATTACH_BODY_MARKER_TRAILING');

      // The operator is told, by path, on stderr.
      expect(started.stderr).toContain('no-such-attachment');
      expect(started.stderr).toContain(
        `attachment could not be read; its body is NOT in the reviewer prompt: ${missing}`
      );
      // …and exactly once: the readable attachments must not also warn.
      expect(started.stderr.split('\n').filter((l) => l.includes('could not be read')).length).toBe(
        1
      );

      // The prompt FILE is not the contract — the reviewer CLI's argv is.
      // The marker has to survive the handoff, or the reviewer is still the
      // one party left uninformed.
      const argv = await readFile(argvDump, 'utf-8');
      expect(argv).toContain('ATTACH_BODY_MARKER_PRESENT');
      expect(argv).toContain('ATTACH_BODY_MARKER_TRAILING');
      expect(argv).toContain('읽을 수 없');
      expect(argv).not.toContain(`--- ${missing} ---`);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(base, { recursive: true, force: true });
    }
  }, 120_000);
});

// ---------------------------------------------------------------------
// Error paths that no test reached.
//
// Each of the three below is a HARD STOP the implementation went out of its
// way to build — a distinct exit code, a distinct diagnostic, and in two
// cases an explicit promise that nothing partial is left behind. None of
// that was under test, so any of it could have rotted without a signal.
//
// Every expectation here was measured against the current implementation
// first and then pinned; none of it was guessed from the comments.
// ---------------------------------------------------------------------

/**
 * A session with round 1 fully built (sealed mapping + anon bundle +
 * verdict) and round-2 raw responses staged, i.e. exactly the state
 * anonymize.sh is in when it must relabel round 1 into round 2's bundle.
 */
async function sessionWithBuiltRound1(): Promise<string> {
  const dir = await makeSession('raw');
  await cp(join(dir, 'SEALED/raw/round-1'), join(dir, 'SEALED/raw/round-2'), { recursive: true });
  const build1 = await runScript(
    ANONYMIZE_SCRIPT,
    // biome-ignore format: one flag pair per line is unreadable here
    ['--build', '--session-dir', dir, '--round', '1', '--seed', 'agora-1-r1',
     '--topic', '상태 저장 방식 재검토', '--attachments', '[]', '--agenda', '[]'],
    ''
  );
  if (build1.exitCode !== 0) {
    throw new Error(`round-1 build failed (rc=${build1.exitCode}): ${build1.stderr}`);
  }
  // anonymize.sh never creates verdict/ (agora.sh does), so stage it here.
  await mkdir(join(dir, 'verdict'), { recursive: true });
  await writeFile(join(dir, 'verdict/round-1.json'), verdictWith());
  return dir;
}

function buildRound2(dir: string): Promise<ScriptResult> {
  return runScript(
    ANONYMIZE_SCRIPT,
    // biome-ignore format: one flag pair per line is unreadable here
    ['--build', '--session-dir', dir, '--round', '2', '--seed', 'agora-1-r2',
     '--topic', '상태 저장 방식 재검토', '--attachments', '[]', '--agenda', '[]'],
    ''
  );
}

describe.concurrent('anonymize.sh aborts round N when round N-1 exists but cannot be parsed', () => {
  // Positive control, and the whole reason the negatives below are not
  // vacuous: with round 1 intact the SAME round-2 build succeeds and writes
  // both trust-boundary artifacts. An implementation that simply never
  // produced a round-2 bundle would pass every negative and fail here.
  it('builds round 2 normally while the round-1 material is intact (positive control)', async () => {
    const dir = await sessionWithBuiltRound1();
    try {
      const result = await buildRound2(dir);
      expect(result.exitCode).toBe(0);
      expect(existsSync(join(dir, 'anon/round-2.json'))).toBe(true);
      expect(existsSync(join(dir, 'SEALED/mapping/round-2.json'))).toBe(true);
      // The prior round really was relabelled in — otherwise "no bundle
      // written" below would be measuring a code path that never ran.
      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-2.json'), 'utf-8'));
      expect(bundle.prior_rounds.length).toBe(1);
      expect(bundle.prior_rounds[0].round).toBe(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  // relabel_prior distinguishes "no prior round yet" (skip, normal) from
  // "prior round is there and unreadable" (abort). All three sealed inputs
  // it reads must trip the second branch, not the first — a corrupt mapping
  // that got treated as an absent round would silently hand the judge a
  // round-2 bundle with no round-1 signal in it at all.
  for (const [label, corrupt] of [
    ['the prior anon bundle', 'anon/round-1.json'],
    ['the prior sealed mapping', 'SEALED/mapping/round-1.json'],
    ['the prior verdict', 'verdict/round-1.json'],
  ] as const) {
    it(`exits 65 and writes no round-2 artifacts when ${label} is corrupt`, async () => {
      const dir = await sessionWithBuiltRound1();
      try {
        // Present but unparseable — the file must EXIST, or relabel_prior
        // takes its "no prior-round data" path (return 1) instead.
        expect(existsSync(join(dir, corrupt))).toBe(true);
        await writeFile(join(dir, corrupt), 'NOT JSON AT ALL');

        const result = await buildRound2(dir);
        // 65 (EX_DATAERR), NOT 1 — 1 is reserved for the fingerprint abort,
        // and the two demand different operator responses.
        expect(result.exitCode).toBe(65);
        expect(result.stderr).toContain('INTEGRITY');
        expect(result.stderr).toContain('round-1');

        // Nothing partial reaches a trust-boundary path. An orphaned sealed
        // mapping with no matching bundle is exactly the state the staging
        // scheme exists to prevent.
        expect(existsSync(join(dir, 'anon/round-2.json'))).toBe(false);
        expect(existsSync(join(dir, 'SEALED/mapping/round-2.json'))).toBe(false);
        // Round 1's own surviving artifacts are untouched by the abort.
        expect(existsSync(join(dir, 'SEALED/raw/round-2'))).toBe(true);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }, 120_000);
  }
});

describe.concurrent('judge.sh leaves no partial verdict when every rotation slot fails', () => {
  // Deliberately NOT `exit 1` stubs (the existing "exits 4 when every
  // rotation model fails" test already covers a dead CLI). Here every slot
  // RETURNS something and is rejected downstream — unparsable, then two
  // different schema violations — because that is the only shape in which a
  // premature write to out_file is observable at all. With `exit 1` stubs
  // there is nothing to write prematurely, so the no-partial-artifact
  // assertion would hold for an implementation that had lost the guarantee.
  //
  // Verified by mutation: adding `[ "$rc" -eq 0 ] && cp "$tmp" "$out_file"`
  // right after invoke_judge (i.e. writing before the checks settle) leaves
  // exit 4 intact — so the exit-code assertion alone passes the mutant — and
  // is caught only by the existsSync assertion below, which then finds a
  // schema-violating verdict sitting on the final path.
  it('exits 4 without creating out_file when all three slots return rejected output', async () => {
    const bin = await makeStubBin({
      // slot 1 (claude:claude-opus-5-5) — syntactically not JSON.
      claude: `printf '%s' 'not json at all'`,
      // slots 2 and 3 are both agy, told apart by model.
      agy: `case "$*" in
              *claude-sonnet-5-5-high*) ${agyStub(BAD_ENUM_VERDICT)};;
              *) ${agyStub(MISSING_FIELD_VERDICT)};;
            esac`,
    });
    const dir = join(tmpdir(), `agora-judge-nopartial-${uniqueSuffix()}`);
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    const outFile = join(dir, 'verdict/round-1.json');
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          outFile,
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON }
      );
      expect(result.exitCode).toBe(4);
      // THE assertion. Nothing rejected is ever allowed onto the final path.
      expect(existsSync(outFile)).toBe(false);

      // All three slots were genuinely tried and each was rejected for its
      // own reason — without this the test would also pass if the rotation
      // gave up after slot 1, which is a different bug with the same exit
      // code and the same absent out_file.
      expect(result.stderr).toContain('judge claude:claude-opus-5-5 returned unparsable output');
      expect(result.stderr).toContain(
        'judge agy:claude-sonnet-5-5-high returned a schema-violating verdict'
      );
      expect(result.stderr).toContain(
        'judge agy:gpt-oss-120b-medium returned a schema-violating verdict'
      );
      expect(result.stderr).toContain('every rotation model failed for round 1');

      // The verdict directory holds only the per-attempt audit logs the
      // script documents keeping — no verdict-shaped file of any name.
      const left = await readdir(join(dir, 'verdict'));
      expect(left.every((f) => f.startsWith('.judge-round-1-attempt-'))).toBe(true);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});

// spec §5. validate_response is the gate that decides whether a vendor
// answered at all, and a response it wrongly ACCEPTS flows into the bundle
// and is judged as if it were a real opinion. Only the `counter: ''` case
// was covered; every other clause of the contract was unguarded.
describe.concurrent('anonymize.sh validate_response rejects each spec §5 contract violation', () => {
  const CONTRACT_OK = {
    findings: [
      {
        id: 'F9',
        severity: 'HIGH',
        claim: '라벨 셔플이 라운드마다 재계산된다',
        evidence: '설계 §6',
        impact: '판정자가 동일 참여자를 추적하지 못한다',
        counter: '라운드별 재계산이 오히려 익명성을 강화한다',
        verdict: 'MODIFY',
      },
    ],
    overall: 'BUILD',
    rationale: '전반적으로 수용 가능하나 한 가지 수정이 필요하다.',
  };

  async function buildWith(agyResponse: unknown): Promise<{ dir: string; result: ScriptResult }> {
    const dir = await makeSession('raw');
    await writeFile(join(dir, 'SEALED/raw/round-1/agy.json'), JSON.stringify(agyResponse));
    const result = await runScript(
      ANONYMIZE_SCRIPT,
      // biome-ignore format: one flag pair per line is unreadable here
      ['--build', '--session-dir', dir, '--round', '1', '--seed', 'agora-1-r1',
       '--topic', '상태 저장 방식 재검토', '--attachments', '[]', '--agenda', '[]'],
      ''
    );
    return { dir, result };
  }

  // Without this control every negative below could be satisfied by a
  // validate_response that rejects EVERYTHING — the reviewer count would sit
  // at 2 for the right and the wrong reason alike.
  it('accepts the unmodified contract and keeps all three reviewers (positive control)', async () => {
    const { dir, result } = await buildWith(CONTRACT_OK);
    try {
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('failed the schema contract');
      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.reviewers.length).toBe(3);
      const mapping = JSON.parse(await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8'));
      expect(Object.keys(mapping.map).length).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  // One clause of the contract broken per case, everything else left valid,
  // so a failure names the clause that regressed.
  const violations: Array<[string, unknown]> = [
    // `.overall | IN("BUILD","BUILD_WITH_CHANGES","REDESIGN","ABANDON")`
    ['overall carries a value outside the enum', { ...CONTRACT_OK, overall: 'SHIP_IT' }],
    // `.findings | type == "array"` — an object is truthy but not a list.
    ['findings is an object rather than an array', { ...CONTRACT_OK, findings: { F9: 'x' } }],
    // `.rationale | filled`
    ['rationale is the empty string', { ...CONTRACT_OK, rationale: '' }],
    // The byte-count form of that clause (`length > 0`) rejected '' but
    // ACCEPTED these: a response that says nothing still counted toward the
    // two-reviewer floor and still reached the judge. A space is not content.
    ['rationale is ASCII spaces only', { ...CONTRACT_OK, rationale: '   ' }],
    ['rationale is tabs and newlines only', { ...CONTRACT_OK, rationale: '\t\n ' }],
    // U+3000 IDEOGRAPHIC SPACE — the blank a Korean-writing reviewer (R000)
    // is most likely to emit, and the one an ASCII-only guard would miss.
    ['rationale is a single ideographic space', { ...CONTRACT_OK, rationale: '　' }],
    // Same clause, applied to the findings — checked separately because the
    // fix had to reach every text field, not just the top-level rationale.
    // `counter` in particular is the field the reviewer prompt singles out
    // as one that cannot be empty.
    [
      'a finding carries a whitespace-only counter',
      { ...CONTRACT_OK, findings: [{ ...CONTRACT_OK.findings[0], counter: '  ' }] },
    ],
    [
      'a finding carries a whitespace-only claim',
      { ...CONTRACT_OK, findings: [{ ...CONTRACT_OK.findings[0], claim: ' ' }] },
    ],
    [
      'a finding carries a whitespace-only evidence',
      { ...CONTRACT_OK, findings: [{ ...CONTRACT_OK.findings[0], evidence: '　' }] },
    ],
    // `.severity | IN("CRITICAL","HIGH","MEDIUM","LOW")`
    [
      'a finding carries a severity outside the enum',
      { ...CONTRACT_OK, findings: [{ ...CONTRACT_OK.findings[0], severity: 'BLOCKER' }] },
    ],
  ];

  // Negative control for the whitespace cases above: the rule is "contains
  // content", not "contains no whitespace". Without this, a fix that
  // rejected every string with a space in it — or trimmed and compared
  // against the untrimmed original — would satisfy every rejection case
  // above while breaking ordinary multi-word review prose.
  it('accepts text that is padded with whitespace but carries content', async () => {
    const { dir, result } = await buildWith({
      ...CONTRACT_OK,
      rationale: '  \n 여백이 앞뒤에 있으나 내용은 있다. \t ',
      findings: [{ ...CONTRACT_OK.findings[0], counter: ' 반론 내용 ' }],
    });
    try {
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('failed the schema contract');
      const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.reviewers.length).toBe(3);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);

  for (const [label, response] of violations) {
    it(`treats a response as missing when ${label}`, async () => {
      const { dir, result } = await buildWith(response);
      try {
        // Rejection is not an abort: spec §11's two-reviewer floor is still
        // met by the other two vendors, so the round proceeds.
        expect(result.exitCode).toBe(0);
        expect(result.stderr).toContain('agy failed the schema contract, treating as missing');

        // The offending vendor is dropped from BOTH the bundle and the
        // sealed mapping — a label left in the mapping with no reviewer
        // behind it would desynchronise the next round's relabelling.
        const bundle = JSON.parse(await readFile(join(dir, 'anon/round-1.json'), 'utf-8'));
        expect(bundle.reviewers.length).toBe(2);
        const mapping = JSON.parse(
          await readFile(join(dir, 'SEALED/mapping/round-1.json'), 'utf-8')
        );
        expect(Object.keys(mapping.map).length).toBe(2);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    }, 120_000);
  }
});

// =====================================================================
// #1985 — agy opt-in (D8), empty per-attempt cwd, argv order, envelope
// unwrap, env strip (D1) and schema copy (D2) for the agy reviewer and the
// agy judge slots. The B-ids in test names refer to the v2.0.28 plan's L1
// table. Every case below runs inside its own lab: the script's TMPDIR is a
// private directory (so a leaked per-attempt path is countable), and the
// script's cwd is a sentinel directory holding a marker file that must
// survive. No lab path matches the scripts' own */agora-agy.* or
// */agora-schema.* templates.
// =====================================================================

const REAL_MKTEMP = Bun.which('mktemp') ?? '/usr/bin/mktemp';
const REAL_CP = Bun.which('cp') ?? '/bin/cp';
const AGY_TEMP_NAME = /^agora-(agy|schema|agyout)\./;
const AGY_ENVELOPE_MESSAGE =
  'agy: output is not exactly one JSON object with status "SUCCESS" and an object structured_output';

interface AgyLab {
  /** Removed in `finally`; everything below lives under it. */
  base: string;
  /** TMPDIR handed to the script under test. */
  tmp: string;
  /** Sentinel cwd for runScript; holds `callerMarker`. */
  caller: string;
  callerMarker: string;
  /** Stub observation records. */
  obs: string;
  /** Session dir (reviewers) / anon+verdict root (judge) / output root (agora.sh). */
  session: string;
  bin: string;
}

async function makeAgyLab(): Promise<AgyLab> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'agora-l1-lab-')));
  const lab: AgyLab = {
    base,
    tmp: join(base, 'tmp'),
    caller: join(base, 'caller'),
    callerMarker: join(base, 'caller', 'caller-marker.txt'),
    obs: join(base, 'obs'),
    session: join(base, 'session'),
    bin: join(base, 'bin'),
  };
  for (const d of [lab.tmp, lab.caller, lab.obs, lab.session, lab.bin]) {
    await mkdir(d, { recursive: true });
  }
  await writeFile(lab.callerMarker, 'sentinel');
  return lab;
}

/**
 * Write stub CLIs (and shims) into the lab's own bin dir. A body that starts
 * with `#!` is written as-is; anything else becomes a bash script.
 */
async function labBin(lab: AgyLab, behaviour: Record<string, string>): Promise<string> {
  for (const [name, body] of Object.entries(behaviour)) {
    const path = join(lab.bin, name);
    await writeFile(
      path,
      body.startsWith('#!') ? `${body}\n` : `#!/usr/bin/env bash\n${stubBody(name, body)}\n`
    );
    await chmod(path, 0o755);
  }
  return lab.bin;
}

/** Per-attempt paths the scripts left behind in the lab's TMPDIR. */
function agyLeftovers(lab: AgyLab): string[] {
  return readdirSync(lab.tmp).filter((name) => AGY_TEMP_NAME.test(name));
}

/** The sentinel cwd and its marker survived, and no per-attempt path leaked. */
function expectLabIntact(lab: AgyLab): void {
  expect(existsSync(lab.callerMarker)).toBe(true);
  expect(agyLeftovers(lab)).toEqual([]);
}

/**
 * agy stub that records, per call n (1-based), its `pwd -P`, the entry count
 * of its cwd at entry, its NUL-separated argv, its env and the content of the
 * file passed as --json-schema; then runs `extra` (still in its cwd) and
 * finally `ok`.
 */
function agyProbe(obs: string, ok: string, extra = ''): string {
  return [
    `n=$(cat '${obs}/agy-n' 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > '${obs}/agy-n'`,
    `pwd -P > '${obs}/agy-pwd-'"$n"`,
    `ls -A | wc -l | tr -d ' ' > '${obs}/agy-entries-'"$n"`,
    `printf '%s\\0' "$@" > '${obs}/agy-argv-'"$n"`,
    `env > '${obs}/agy-env-'"$n"`,
    `prev=''; for a in "$@"; do [ "$prev" = --json-schema ] && cat -- "$a" > '${obs}/agy-schema-'"$n"; prev="$a"; done`,
    extra,
    ok,
  ].join('\n');
}

/** Non-agy stub that records its `pwd -P`, argv and env under `<obs>/<name>-*`. */
function plainProbe(obs: string, name: string, ok: string): string {
  return [
    `pwd -P > '${obs}/${name}-pwd'`,
    `printf '%s\\0' "$@" > '${obs}/${name}-argv'`,
    `env > '${obs}/${name}-env'`,
    ok,
  ].join('\n');
}

function agyCalls(lab: AgyLab): number {
  const f = join(lab.obs, 'agy-n');
  return existsSync(f) ? Number(readFileSync(f, 'utf-8').trim()) : 0;
}

function obsText(lab: AgyLab, name: string): string {
  return readFileSync(join(lab.obs, name), 'utf-8');
}

function obsArgv(lab: AgyLab, name: string): string[] {
  const parts = obsText(lab, name).split('\0');
  parts.pop();
  return parts;
}

/** `NAME=value` lines of an `env` dump, by name (multi-line values ignored). */
function envMap(dump: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of dump.split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) {
      map.set(m[1], m[2]);
    }
  }
  return map;
}

function valueAfter(args: string[], flag: string): string {
  const i = args.indexOf(flag);
  return i >= 0 ? (args[i + 1] ?? '') : '';
}

async function runLabReviewers(lab: AgyLab, env: EnvOverrides = {}): Promise<ScriptResult> {
  const promptFile = join(lab.obs, 'prompt.txt');
  await writeFile(promptFile, 'PROMPT_TEXT');
  return runScript(
    REVIEWERS_SCRIPT,
    ['--run', '--session-dir', lab.session, '--round', '1', '--prompt-file', promptFile],
    '',
    {
      PATH: `${lab.bin}:${process.env.PATH}`,
      AGORA_OMX_BIN: join(lab.bin, 'omx'),
      TMPDIR: lab.tmp,
      ...AGY_ON,
      ...env,
    },
    lab.caller
  );
}

async function runLabJudge(
  lab: AgyLab,
  round: number,
  env: EnvOverrides = {},
  outFile?: string
): Promise<{ result: ScriptResult; out: string }> {
  const anon = join(lab.session, 'anon', `round-${round}.json`);
  await mkdir(dirname(anon), { recursive: true });
  await writeFile(anon, JSON.stringify({ round, topic: 't', reviewers: [] }));
  const out = outFile ?? join(lab.session, 'verdict', `round-${round}.json`);
  const result = await runScript(
    JUDGE_SCRIPT,
    ['--run', '--anon-file', anon, '--out-file', out, '--round', String(round)],
    '',
    { PATH: `${lab.bin}:${process.env.PATH}`, TMPDIR: lab.tmp, ...AGY_ON, ...env },
    lab.caller
  );
  return { result, out };
}

function rawFile(lab: AgyLab, slug: string): string {
  return join(lab.session, 'SEALED/raw/round-1', `${slug}.json`);
}

/** Judge stubs for round 2: agy owns slots 2 and 3, claude (slot 1) is the last resort. */
const CLAUDE_VERDICT_STUB = `printf '%s' '${VALID_VERDICT}'`;

type AgyScript = 'reviewers' | 'judge';
const AGY_SCRIPTS: AgyScript[] = ['reviewers', 'judge'];

/**
 * Run one agy attempt scenario against either script. Reviewers: claude and
 * omx answer OK; judge: round 2 (agy slot first), claude answers a valid
 * verdict as the last slot. Returns whether agy's answer was used.
 */
async function runAgyScenario(
  lab: AgyLab,
  script: AgyScript,
  agyBody: string,
  env: EnvOverrides = {}
): Promise<{ result: ScriptResult; agyUsed: boolean; judge?: string }> {
  if (script === 'reviewers') {
    await labBin(lab, {
      claude: plainProbe(lab.obs, 'claude', OK_STUB),
      omx: plainProbe(lab.obs, 'omx', OK_STUB),
      agy: agyBody,
    });
    const result = await runLabReviewers(lab, env);
    return { result, agyUsed: existsSync(rawFile(lab, 'agy')) };
  }
  await labBin(lab, { claude: plainProbe(lab.obs, 'claude', CLAUDE_VERDICT_STUB), agy: agyBody });
  const { result, out } = await runLabJudge(lab, 2, env);
  const judge = existsSync(out) ? JSON.parse(readFileSync(out, 'utf-8')).judge : undefined;
  return { result, agyUsed: typeof judge === 'string' && judge.startsWith('agy:'), judge };
}

/** The stub body each script's agy answers with on success. */
function agyOkFor(script: AgyScript): string {
  return script === 'reviewers' ? AGY_OK_STUB : agyStub(VALID_VERDICT);
}

describe.concurrent('#1985 agy: empty per-attempt cwd (B8, B8b, B8c, B8d, B8e)', () => {
  for (const script of AGY_SCRIPTS) {
    it(`B8 ${script}: agy starts in a fresh EMPTY temp cwd that is gone afterwards; claude/omx keep the caller cwd`, async () => {
      const lab = await makeAgyLab();
      try {
        const { result, agyUsed } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, agyOkFor(script))
        );
        expect(result.exitCode).toBe(0);
        // ∃: agy really ran once and its answer was used.
        expect(agyCalls(lab)).toBe(1);
        expect(agyUsed).toBe(true);
        const agyPwd = obsText(lab, 'agy-pwd-1').trim();
        expect(agyPwd).not.toBe(realpathSync(lab.caller));
        expect(agyPwd.startsWith(`${realpathSync(lab.tmp)}/agora-agy.`)).toBe(true);
        expect(obsText(lab, 'agy-entries-1').trim()).toBe('0');
        expect(existsSync(agyPwd)).toBe(false);
        if (script === 'reviewers') {
          // Negative control: the other vendors are untouched by the cwd change.
          expect(obsText(lab, 'claude-pwd').trim()).toBe(realpathSync(lab.caller));
          expect(obsText(lab, 'omx-pwd').trim()).toBe(realpathSync(lab.caller));
        } else {
          const claudeLab = await makeAgyLab();
          try {
            await labBin(claudeLab, {
              claude: plainProbe(claudeLab.obs, 'claude', CLAUDE_VERDICT_STUB),
              agy: 'exit 1',
            });
            const { result: r1 } = await runLabJudge(claudeLab, 1);
            expect(r1.exitCode).toBe(0);
            expect(obsText(claudeLab, 'claude-pwd').trim()).toBe(realpathSync(claudeLab.caller));
          } finally {
            await rm(claudeLab.base, { recursive: true, force: true });
          }
        }
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`B8b ${script}: every attempt gets its own new empty cwd`, async () => {
      const lab = await makeAgyLab();
      try {
        // Call 1 dirties its cwd and fails; call 2 (retry / next agy slot) answers.
        const extra = `if [ "$n" -eq 1 ]; then : > first-attempt-marker; exit 1; fi`;
        const { result, agyUsed } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, agyOkFor(script), extra)
        );
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(2);
        expect(agyUsed).toBe(true);
        const p1 = obsText(lab, 'agy-pwd-1').trim();
        const p2 = obsText(lab, 'agy-pwd-2').trim();
        expect(p2).not.toBe(p1);
        expect(obsText(lab, 'agy-entries-2').trim()).toBe('0');
        expect(existsSync(p1)).toBe(false);
        expect(existsSync(p2)).toBe(false);
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`B8c ${script}: cleanup does not follow a symlink agy left inside its cwd`, async () => {
      const lab = await makeAgyLab();
      const outside = join(lab.base, 'outside-file.txt');
      await writeFile(outside, 'keep me');
      try {
        const { result } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, agyOkFor(script), `ln -s '${outside}' ./link-to-outside`)
        );
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(1);
        expect(existsSync(obsText(lab, 'agy-pwd-1').trim())).toBe(false);
        expect(readFileSync(outside, 'utf-8')).toBe('keep me');
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`B8e ${script}: cleanup removes a cwd that agy swapped for a symlink, not the symlink's target`, async () => {
      const lab = await makeAgyLab();
      const bait = join(lab.base, 'bait-dir');
      await mkdir(bait, { recursive: true });
      await writeFile(join(bait, 'bait-marker.txt'), 'bait');
      try {
        const swap = `d=$(pwd -P); cd /; rmdir "$d"; ln -s '${bait}' "$d"`;
        const { result } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, agyOkFor(script), swap)
        );
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(1);
        expect(readFileSync(join(bait, 'bait-marker.txt'), 'utf-8')).toBe('bait');
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);

    // A relative TMPDIR without a leading ./ or ../ is looked up through an
    // exported CDPATH by `cd`, which then also prints the directory (observed,
    // bash 3.2.57: `relm` captured 2 lines, `./relm` and `../w/relm` 1 line).
    for (const [label, cdpath] of [
      ['without CDPATH', null],
      ["with an exported CDPATH='.:/nonexistent'", '.:/nonexistent'],
    ] as const) {
      it(`B8g ${script}: a relative TMPDIR ${label} is absolutized; agy starts and the TMPDIR is left empty`, async () => {
        const lab = await makeAgyLab();
        const rel = join(lab.caller, 'relm');
        await mkdir(rel, { recursive: true });
        try {
          const { result, agyUsed } = await runAgyScenario(
            lab,
            script,
            agyProbe(lab.obs, agyOkFor(script)),
            { TMPDIR: 'relm', CDPATH: cdpath }
          );
          expect(result.exitCode).toBe(0);
          expect(agyCalls(lab)).toBe(1);
          expect(agyUsed).toBe(true);
          expect(obsText(lab, 'agy-pwd-1').startsWith(`${realpathSync(rel)}/agora-agy.`)).toBe(
            true
          );
          expect(readdirSync(rel)).toEqual([]);
          expectLabIntact(lab);
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }
  }

  it('B8d judge: the cwd change stays inside the attempt, so a relative --out-file still lands under the caller cwd', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result } = await runLabJudge(lab, 2, {}, 'rel-verdict/round-2.json');
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(1);
      const written = join(lab.caller, 'rel-verdict/round-2.json');
      expect(existsSync(written)).toBe(true);
      expect(JSON.parse(readFileSync(written, 'utf-8')).judge).toBe('agy:claude-sonnet-5-5-high');
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.concurrent('#1985 agy: per-attempt cwd creation fails closed (B8f)', () => {
  const MODES: Array<[string, (bait: string) => string]> = [
    ['(i) mktemp rc 1', () => 'exit 1'],
    ['(ii) mktemp rc 0 with empty stdout', () => 'exit 0'],
    [
      '(iii) mktemp rc 0 naming an existing dir outside the template',
      (bait) => `printf '%s\\n' '${bait}'; exit 0`,
    ],
  ];
  for (const script of AGY_SCRIPTS) {
    for (const [label, mode] of MODES) {
      it(`B8f ${script} ${label}: agy is never started and nothing is deleted`, async () => {
        const lab = await makeAgyLab();
        const bait = join(lab.base, 'bait-dir');
        await mkdir(bait, { recursive: true });
        await writeFile(join(bait, 'bait-marker.txt'), 'bait');
        try {
          // Fails ONLY the cwd template; every other mktemp (call_vendor's
          // own, the schema copy) goes to the real binary.
          await labBin(lab, {
            mktemp: [
              'case "$*" in',
              `  *agora-agy.*) printf '%s\\n' "$*" >> '${lab.obs}/mktemp-agy.log'; ${mode(bait)} ;;`,
              'esac',
              `exec '${REAL_MKTEMP}' "$@"`,
            ].join('\n'),
          });
          const { result, agyUsed, judge } = await runAgyScenario(
            lab,
            script,
            agyProbe(lab.obs, agyOkFor(script))
          );
          // ∃: the shim really intercepted the cwd template.
          expect(obsText(lab, 'mktemp-agy.log').trim().split('\n').length).toBeGreaterThanOrEqual(
            1
          );
          expect(agyCalls(lab)).toBe(0);
          expect(agyUsed).toBe(false);
          expect(result.exitCode).toBe(0);
          if (script === 'reviewers') {
            // ∃: the other two vendors still answered; agy is the missing one.
            expect(existsSync(rawFile(lab, 'claude'))).toBe(true);
            expect(existsSync(rawFile(lab, 'omx'))).toBe(true);
            expect(result.stderr).toContain('agy missing after retry');
          } else {
            expect(judge).toBe('claude:claude-opus-5-5');
          }
          if (label.startsWith('(iii)')) {
            expect(result.stderr).toContain('working directory failed its containment check');
          }
          expect(readFileSync(join(bait, 'bait-marker.txt'), 'utf-8')).toBe('bait');
          expectLabIntact(lab);
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }
  }
});

describe.concurrent('#1985 agy: argv shape and models (B2, B4, B7)', () => {
  it('B4/B7 judge slot 2: agy argv is --model claude-sonnet-5-5-high … -p <whole judge prompt>, no bypass flag', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result, out } = await runLabJudge(lab, 2);
      expect(result.exitCode).toBe(0);
      const args = obsArgv(lab, 'agy-argv-1');
      // ∃ before ∀: a full argv was captured.
      expect(args.length).toBe(8);
      const prompt = valueAfter(args, '-p');
      expect(args).toEqual([
        '--model',
        'claude-sonnet-5-5-high',
        '--output-format',
        'json',
        '--json-schema',
        valueAfter(args, '--json-schema'),
        '-p',
        prompt,
      ]);
      expect(prompt.split('\n')[0]).toBe('당신은 익명 리뷰 합의 절차의 심판입니다.');
      expect(prompt).toContain('"agy:claude-sonnet-5-5-high"');
      expect(args.filter((a) => a === '-p')).toHaveLength(1);
      for (const flag of ['--dangerously-skip-permissions', '--enable-auto-mode', '--mode']) {
        expect(args).not.toContain(flag);
      }
      expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('agy:claude-sonnet-5-5-high');
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B7 judge slot 3: agy argv carries --model gpt-oss-120b-medium and the verdict names that slot', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result, out } = await runLabJudge(lab, 3);
      expect(result.exitCode).toBe(0);
      const args = obsArgv(lab, 'agy-argv-1');
      expect(args.length).toBeGreaterThan(0);
      expect(valueAfter(args, '--model')).toBe('gpt-oss-120b-medium');
      expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('agy:gpt-oss-120b-medium');
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B2 judge slot 1: claude argv carries no tools, no MCP servers and no permission-bypass flag (#2011 B1)', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, {
        claude: plainProbe(lab.obs, 'claude', CLAUDE_VERDICT_STUB),
        agy: 'exit 1',
      });
      const { result } = await runLabJudge(lab, 1);
      expect(result.exitCode).toBe(0);
      const args = obsArgv(lab, 'claude-argv');
      expect(args.length).toBe(7);
      expect(args.slice(0, 6)).toEqual([
        '-p',
        '--model',
        'claude-opus-5-5',
        '--tools',
        '',
        '--strict-mcp-config',
      ]);
      expect(args[6].split('\n')[0]).toBe('당신은 익명 리뷰 합의 절차의 심판입니다.');
      for (const flag of ['--dangerously-skip-permissions', '--enable-auto-mode']) {
        expect(args).not.toContain(flag);
      }
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.concurrent('#1985 agy: identity mapping (B6)', () => {
  /** Run one function lifted verbatim out of anonymize.sh. */
  async function runAnonymizeFunction(name: string, arg: string): Promise<ScriptResult> {
    const src = await readFile(ANONYMIZE_SCRIPT, 'utf-8');
    const fn = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm').exec(src)?.[0] ?? '';
    expect(fn.length).toBeGreaterThan(0);
    const lab = await makeAgyLab();
    try {
      const probe = join(lab.obs, `${name}.sh`);
      await writeFile(probe, `${fn}\n${name} "$1"\n`);
      return await runScript(probe, [arg], '', undefined, lab.caller);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }

  it('vendor_id/vendor_slug round-trip the new agy identity', async () => {
    const id = await runAnonymizeFunction('vendor_id', 'agy');
    expect(id.exitCode).toBe(0);
    expect(id.stdout).toBe('agy:gemini-4-neon-high');
    const slug = await runAnonymizeFunction('vendor_slug', 'agy:gemini-4-neon-high');
    expect(slug.exitCode).toBe(0);
    expect(slug.stdout).toBe('agy');
  });

  it('vendor_slug rejects the retired agy identity (negative)', async () => {
    const old = await runAnonymizeFunction('vendor_slug', 'agy:gemini-3.1-pro-high');
    expect(old.exitCode).toBe(65);
    expect(old.stderr).toContain('unknown vendor id agy:gemini-3.1-pro-high');
  });
});

describe.concurrent('#1985 agy: envelope unwrap (B10, B11, B12)', () => {
  const fixture = (name: string) => `cat '${join(AGY_ENVELOPE_FIXTURES, name)}'`;
  const envelope = agyEnvelope(VALID_RESPONSE);

  it('B10 positive: agy.json is the envelope structured_output object, nothing else', async () => {
    const lab = await makeAgyLab();
    try {
      const { result, agyUsed } = await runAgyScenario(
        lab,
        'reviewers',
        agyProbe(lab.obs, fixture('success.json'))
      );
      expect(result.exitCode).toBe(0);
      expect(agyUsed).toBe(true);
      const expected = JSON.parse(
        readFileSync(join(AGY_ENVELOPE_FIXTURES, 'success.json'), 'utf-8')
      ).structured_output;
      expect(JSON.parse(readFileSync(rawFile(lab, 'agy'), 'utf-8'))).toEqual(expected);
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  const NEGATIVES: Array<[string, string]> = [
    [
      'no structured_output (only .response carries JSON)',
      fixture('missing-structured-output.json'),
    ],
    [
      'structured_output null',
      `printf '%s' '${agyEnvelope(VALID_RESPONSE, { structured_output: null })}'`,
    ],
    ['structured_output a JSON string', fixture('structured-output-string.json')],
    [
      'structured_output an array',
      `printf '%s' '${agyEnvelope(VALID_RESPONSE, { structured_output: [JSON.parse(VALID_RESPONSE)] })}'`,
    ],
    ['a bare response object with no envelope', OK_STUB],
    ['trailing data after the envelope', `printf '%s' '${envelope} trailing prose'`],
    ['two envelopes', `printf '%s' '${envelope}${envelope}'`],
    ['rc 0 with empty stdout', 'exit 0'],
    ['rc 0 with invalid JSON', `printf 'not json'`],
    ['status "success" instead of exactly "SUCCESS"', fixture('status-not-success.json')],
  ];
  for (const [label, body] of NEGATIVES) {
    it(`B10 negative — ${label}: agy is missing after 2 attempts`, async () => {
      const lab = await makeAgyLab();
      try {
        const { result, agyUsed } = await runAgyScenario(lab, 'reviewers', agyProbe(lab.obs, body));
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(2);
        expect(agyUsed).toBe(false);
        expect(result.stderr).toContain('agy missing after retry');
        expect(result.stderr).toContain(AGY_ENVELOPE_MESSAGE);
        // ∃: the round itself went on with the other two.
        expect(existsSync(rawFile(lab, 'claude'))).toBe(true);
        expect(existsSync(rawFile(lab, 'omx'))).toBe(true);
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);
  }

  it('B10: a non-zero agy rc with a perfectly valid envelope is still a failed attempt', async () => {
    const lab = await makeAgyLab();
    try {
      const { result, agyUsed } = await runAgyScenario(
        lab,
        'reviewers',
        agyProbe(lab.obs, `${AGY_OK_STUB}; exit 3`)
      );
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(2);
      expect(agyUsed).toBe(false);
      expect(result.stderr).toContain('agy exited 3 on attempt 1');
      expect(result.stderr).toContain('agy exited 3 on attempt 2');
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B11 positive: the judge verdict is the unwrapped structured_output plus .judge/.round', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result, out } = await runLabJudge(lab, 2);
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(readFileSync(out, 'utf-8'))).toEqual({
        ...JSON.parse(VALID_VERDICT),
        judge: 'agy:claude-sonnet-5-5-high',
        round: 2,
      });
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B11 negative: a bare (unwrapped) verdict from agy slot 2 is rejected and the rotation advances', async () => {
    const lab = await makeAgyLab();
    try {
      const agy = agyProbe(
        lab.obs,
        `case "$*" in *claude-sonnet-5-5-high*) printf '%s' '${VALID_VERDICT}';; *) ${agyStub(VALID_VERDICT)};; esac`
      );
      await labBin(lab, { claude: 'exit 1', agy });
      const { result, out } = await runLabJudge(lab, 2);
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(2);
      expect(result.stderr).toContain(
        'judge agy:claude-sonnet-5-5-high failed (rc=65) for round 2'
      );
      expect(result.stderr).toContain(AGY_ENVELOPE_MESSAGE);
      expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('agy:gpt-oss-120b-medium');
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B12: claude output is NOT unwrapped — claude.json is byte-identical to the stub output', async () => {
    const lab = await makeAgyLab();
    try {
      const claudeOut = JSON.stringify({
        ...JSON.parse(VALID_RESPONSE),
        structured_output: { overall: 'REDESIGN' },
      });
      await labBin(lab, {
        claude: `printf '%s' '${claudeOut}'`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const result = await runLabReviewers(lab);
      expect(result.exitCode).toBe(0);
      expect(readFileSync(rawFile(lab, 'claude'), 'utf-8')).toBe(claudeOut);
      expect(readFileSync(rawFile(lab, 'omx'), 'utf-8')).toBe(VALID_RESPONSE);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.concurrent('#1985 agy: child env strip (B13, D1)', () => {
  for (const script of AGY_SCRIPTS) {
    it(`B13 ${script}: agy gets no OLDPWD and no CLAUDE* name, PWD is its temp cwd; claude keeps its env`, async () => {
      const lab = await makeAgyLab();
      try {
        // The agy entry point must NOT be bash: bash 3.2.57 drops an inherited
        // OLDPWD at startup (measured: `env OLDPWD=/tmp /bin/bash -c` sees it
        // unset), so a bash stub could never observe the leak this guards
        // against. A perl wrapper records the raw environment first, then execs
        // the usual bash probe.
        const rawEnv = join(lab.obs, 'agy-rawenv');
        const wrapper = [
          '#!/usr/bin/env perl',
          `open(my $fh, '>', '${rawEnv}') or die "rawenv: $!";`,
          'print $fh "$_=$ENV{$_}\\n" for sort keys %ENV;',
          'close $fh;',
          `exec('/bin/bash', '${join(lab.bin, 'agy-inner')}', @ARGV) or die "exec: $!";`,
        ].join('\n');
        await labBin(lab, { 'agy-inner': agyProbe(lab.obs, agyOkFor(script)) });
        const { result } = await runAgyScenario(lab, script, wrapper, {
          CLAUDE_CODE_CHILD_NOTES_DIR: lab.obs,
          CLAUDECODE: '1',
          XCLAUDE_A: 'keep',
          OLDPWD: lab.base,
        });
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(1);
        const env = envMap(readFileSync(rawEnv, 'utf-8'));
        // ∃: a real environment, not an emptied one.
        expect(env.has('PATH')).toBe(true);
        expect(env.has('HOME')).toBe(true);
        expect(env.get('XCLAUDE_A')).toBe('keep');
        expect(env.has('OLDPWD')).toBe(false);
        expect(env.has('CLAUDECODE')).toBe(false);
        expect(env.has('CLAUDE_CODE_CHILD_NOTES_DIR')).toBe(false);
        expect([...env.keys()].filter((k) => k.startsWith('CLAUDE'))).toEqual([]);
        // Both sides are physical paths already (PWD is set from the
        // `pwd -P`-absolutized cwd; the stub recorded `pwd -P`), and the dir is
        // gone by now, so realpath cannot be re-applied here.
        expect(env.get('PWD')).toBe(obsText(lab, 'agy-pwd-1').trim());
        expect((env.get('PWD') ?? '').startsWith(`${realpathSync(lab.tmp)}/agora-agy.`)).toBe(true);
        if (script === 'reviewers') {
          // Negative control: only agy's child is stripped.
          const claudeEnv = envMap(obsText(lab, 'claude-env'));
          expect(claudeEnv.get('CLAUDECODE')).toBe('1');
          expect(claudeEnv.get('CLAUDE_CODE_CHILD_NOTES_DIR')).toBe(lab.obs);
        }
        // Probe control: the wrapper itself does see an OLDPWD it is handed, so
        // the absence asserted above is the script's doing, not the probe's.
        await promisify(execFile)(join(lab.bin, 'agy'), [], {
          cwd: lab.caller,
          env: { ...process.env, OLDPWD: lab.base },
        });
        expect(envMap(readFileSync(rawEnv, 'utf-8')).get('OLDPWD')).toBe(lab.base);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

describe.concurrent('#1985 agy: --json-schema gets a private copy (B14, D2)', () => {
  const RESPONSE_SCHEMA = join(SCRIPTS_DIR, 'response-schema.json');
  const VERDICT_SCHEMA_FILE = join(SCRIPTS_DIR, 'verdict-schema.json');
  const REPO_ROOT = realpathSync(resolve(SCRIPTS_DIR, '../../../..'));

  for (const script of AGY_SCRIPTS) {
    it(`B14 ${script}: the --json-schema value is a copy outside the repo and the cwd, removed afterwards`, async () => {
      const lab = await makeAgyLab();
      try {
        const { result } = await runAgyScenario(lab, script, agyProbe(lab.obs, agyOkFor(script)));
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(1);
        const copy = valueAfter(obsArgv(lab, 'agy-argv-1'), '--json-schema');
        expect(copy.length).toBeGreaterThan(0);
        expect(copy.startsWith(`${REPO_ROOT}/`)).toBe(false);
        expect(copy.startsWith(`${obsText(lab, 'agy-pwd-1').trim()}/`)).toBe(false);
        expect(dirname(copy)).toBe(realpathSync(lab.tmp));
        expect(copy.split('/').pop()?.startsWith('agora-schema.')).toBe(true);
        const original = script === 'reviewers' ? RESPONSE_SCHEMA : VERDICT_SCHEMA_FILE;
        expect(obsText(lab, 'agy-schema-1')).toBe(readFileSync(original, 'utf-8'));
        expect(existsSync(copy)).toBe(false);
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`B14 ${script}: the copy is removed after a failed attempt too`, async () => {
      const lab = await makeAgyLab();
      try {
        const { result, agyUsed } = await runAgyScenario(lab, script, agyProbe(lab.obs, 'exit 1'));
        expect(result.exitCode).toBe(0);
        expect(agyUsed).toBe(false);
        expect(agyCalls(lab)).toBe(2);
        for (const n of [1, 2]) {
          const copy = valueAfter(obsArgv(lab, `agy-argv-${n}`), '--json-schema');
          expect(copy.length).toBeGreaterThan(0);
          expect(existsSync(copy)).toBe(false);
        }
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);
  }

  it('B14 judge: an AGORA_VERDICT_SCHEMA override is copied too, never passed as-is', async () => {
    const lab = await makeAgyLab();
    try {
      const override = join(lab.obs, 'override-verdict-schema.json');
      await writeFile(override, `${readFileSync(VERDICT_SCHEMA_FILE, 'utf-8')}\n`);
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result } = await runLabJudge(lab, 2, { AGORA_VERDICT_SCHEMA: override });
      expect(result.exitCode).toBe(0);
      const copy = valueAfter(obsArgv(lab, 'agy-argv-1'), '--json-schema');
      expect(copy.length).toBeGreaterThan(0);
      expect(copy).not.toBe(override);
      expect(obsText(lab, 'agy-schema-1')).toBe(readFileSync(override, 'utf-8'));
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B14 judge: agy rewriting its schema copy cannot loosen validation (the original is what validate_verdict reads)', async () => {
    const lab = await makeAgyLab();
    try {
      const loosen = `prev=''; for a in "$@"; do [ "$prev" = --json-schema ] && printf '%s' '{"required":[],"properties":{}}' > "$a"; prev="$a"; done`;
      await labBin(lab, {
        claude: CLAUDE_VERDICT_STUB,
        agy: agyProbe(lab.obs, agyStub(MISSING_FIELD_VERDICT), loosen),
      });
      const { result, out } = await runLabJudge(lab, 2);
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(2);
      expect(result.stderr).toContain('missing required field: unresolved');
      expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('claude:claude-opus-5-5');
      expect(readFileSync(VERDICT_SCHEMA_FILE, 'utf-8')).toContain('"unresolved"');
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  const COPY_FAILURES: Array<[string, (lab: AgyLab) => Record<string, string>, string]> = [
    [
      'mktemp fails for the schema template only',
      (lab) => ({
        mktemp: [
          `printf '%s\\n' "$*" >> '${lab.obs}/mktemp.log'`,
          'case "$*" in *agora-schema.*) exit 1 ;; esac',
          `exec '${REAL_MKTEMP}' "$@"`,
        ].join('\n'),
      }),
      'mktemp.log',
    ],
    [
      'cp fails when its destination is the schema copy',
      (lab) => ({
        cp: [
          'last=\'\'; for last in "$@"; do :; done',
          `case "$last" in */agora-schema.*) printf '%s\\n' "$last" >> '${lab.obs}/cp-schema.log'; exit 1 ;; esac`,
          `exec '${REAL_CP}' "$@"`,
        ].join('\n'),
        mktemp: [
          `printf '%s\\n' "$*" >> '${lab.obs}/mktemp.log'`,
          `exec '${REAL_MKTEMP}' "$@"`,
        ].join('\n'),
      }),
      'cp-schema.log',
    ],
  ];
  for (const script of AGY_SCRIPTS) {
    for (const [label, shims, log] of COPY_FAILURES) {
      it(`B14 ${script}: ${label} -> agy not started, distinct reason, cwd removed, no fallback to the original`, async () => {
        const lab = await makeAgyLab();
        try {
          await labBin(lab, shims(lab));
          const { result, agyUsed, judge } = await runAgyScenario(
            lab,
            script,
            agyProbe(lab.obs, agyOkFor(script))
          );
          // ∃: the injected failure fired, and the cwd template itself was
          // created first (it is the copy, not the cwd, that failed).
          expect(obsText(lab, log).trim().length).toBeGreaterThan(0);
          expect(obsText(lab, 'mktemp.log')).toContain('agora-agy.');
          expect(agyCalls(lab)).toBe(0);
          expect(agyUsed).toBe(false);
          expect(result.stderr).toContain('cannot create the per-attempt --json-schema copy');
          expect(result.stderr).not.toContain('cannot create the per-attempt working directory');
          expect(result.exitCode).toBe(0);
          if (script === 'reviewers') {
            expect(existsSync(rawFile(lab, 'claude'))).toBe(true);
            expect(existsSync(rawFile(lab, 'omx'))).toBe(true);
          } else {
            expect(judge).toBe('claude:claude-opus-5-5');
          }
          expectLabIntact(lab);
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }
  }
});

describe.concurrent('#1985 D8: agy is OFF by default (B16) and announced when ON (B17)', () => {
  it('B16 reviewers: without the switch agy is never started, counts as missing once, and the round runs on 2', async () => {
    const lab = await makeAgyLab();
    try {
      const { result, agyUsed } = await runAgyScenario(
        lab,
        'reviewers',
        agyProbe(lab.obs, AGY_OK_STUB),
        AGY_OFF
      );
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(0);
      expect(agyUsed).toBe(false);
      // ∃: the other two did answer.
      expect(existsSync(rawFile(lab, 'claude'))).toBe(true);
      expect(existsSync(rawFile(lab, 'omx'))).toBe(true);
      expect(result.stderr).toContain('[agora] round 1 reviewers: 2 responded');
      expect(result.stderr.split('agy reviewer disabled by default').length - 1).toBe(1);
      expect(result.stderr).not.toContain('agy missing after retry');
      expect(result.stderr).not.toContain('WARNING: agy');
      expect(readdirSync(lab.tmp)).toEqual([]);
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B16 reviewers: one disabled agy plus one failed vendor aborts the round (exit 3)', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', omx: OK_STUB, agy: agyProbe(lab.obs, AGY_OK_STUB) });
      const result = await runLabReviewers(lab, AGY_OFF);
      expect(result.exitCode).toBe(3);
      expect(agyCalls(lab)).toBe(0);
      expect(result.stderr).toContain('2 or more reviewers missing (2)');
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  for (const script of AGY_SCRIPTS) {
    for (const value of ['true', '0', '', ' 1', 'yes']) {
      it(`B16 ${script}: AGORA_AGY_ENABLE=${JSON.stringify(value)} is not the opt-in value, agy stays off`, async () => {
        const lab = await makeAgyLab();
        try {
          const { result, judge } = await runAgyScenario(
            lab,
            script,
            agyProbe(lab.obs, agyOkFor(script)),
            { [AGY_SWITCH]: value }
          );
          expect(result.exitCode).toBe(0);
          expect(agyCalls(lab)).toBe(0);
          if (script === 'reviewers') {
            expect(result.stderr).toContain('agy reviewer disabled by default');
          } else {
            // Round 2 puts an agy slot first; with agy off, claude (slot 3) judges.
            expect(judge).toBe('claude:claude-opus-5-5');
            expect(result.stderr).toContain(
              'judge agy:claude-sonnet-5-5-high skipped for round 2: agy disabled by default'
            );
          }
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }
  }

  it('B16 parity: the _agy_enabled, _agy_remove, _agy_mkfile and _invoke_agy code is byte-identical in reviewers.sh and judge.sh', () => {
    const start = /^(_agy_enabled|_agy_remove|_agy_mkfile|_invoke_agy)\(\) [({]$/;
    const helpers = (path: string): string[] => {
      const out: string[] = [];
      let on = false;
      for (const line of readFileSync(path, 'utf-8').split('\n')) {
        on = on || start.test(line);
        if (on) {
          out.push(line);
        }
        on = on && !/^[})]$/.test(line);
      }
      return out;
    };
    const reviewers = helpers(REVIEWERS_SCRIPT);
    // ∃: all four helpers were extracted, not an empty match on both sides.
    expect(reviewers.filter((l) => start.test(l)).length).toBe(4);
    expect(helpers(JUDGE_SCRIPT)).toEqual(reviewers);
  });

  it('B16 judge: without the switch both agy slots are skipped unstarted and claude judges', async () => {
    const lab = await makeAgyLab();
    try {
      const { result, judge } = await runAgyScenario(
        lab,
        'judge',
        agyProbe(lab.obs, agyStub(VALID_VERDICT)),
        AGY_OFF
      );
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(0);
      expect(judge).toBe('claude:claude-opus-5-5');
      expect(result.stderr).toContain(
        'judge agy:claude-sonnet-5-5-high skipped for round 2: agy disabled by default (opt in with AGORA_AGY_ENABLE=1)'
      );
      expect(result.stderr).toContain('judge agy:gpt-oss-120b-medium skipped for round 2');
      expect(result.stderr).toContain('judged by rotation slot 3 (claude:claude-opus-5-5)');
      expect(result.stderr).not.toContain('WARNING: agy');
      expect(readdirSync(lab.tmp)).toEqual([]);
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B16 judge: without the switch a failing claude slot exhausts the rotation (exit 4), agy never tried', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', agy: agyProbe(lab.obs, agyStub(VALID_VERDICT)) });
      const { result } = await runLabJudge(lab, 2, AGY_OFF);
      expect(result.exitCode).toBe(4);
      expect(agyCalls(lab)).toBe(0);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('B16 agora.sh: a full default-OFF round runs on 2 reviewers and never starts agy', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, {
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${verdictWith()}';; esac`,
        omx: OK_STUB,
        agy: agyProbe(lab.obs, AGY_OK_STUB),
      });
      const result = await runScript(
        AGORA_SCRIPT,
        ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
        '',
        {
          PATH: `${lab.bin}:${process.env.PATH}`,
          AGORA_OMX_BIN: join(lab.bin, 'omx'),
          AGORA_OUTPUT_ROOT: lab.session,
          AGORA_SESSION_EPOCH: '1755230400',
          TMPDIR: lab.tmp,
          ...AGY_OFF,
        },
        lab.caller
      );
      expect(result.exitCode).toBe(0);
      expect(agyCalls(lab)).toBe(0);
      expect(result.stderr).toContain('[agora] round 1 reviewers: 2 responded');
      const sessionDir = await findSessionDir(lab.session);
      const bundle = JSON.parse(readFileSync(join(sessionDir, 'anon/round-1.json'), 'utf-8'));
      expect(bundle.reviewers.length).toBe(2);
      expect(readFileSync(join(sessionDir, 'report.md'), 'utf-8')).not.toContain('agy:');
      expectLabIntact(lab);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 120_000);

  it('B17: with the switch on, both scripts print their warning for the round', async () => {
    const lab = await makeAgyLab();
    try {
      const rv = await runAgyScenario(lab, 'reviewers', agyProbe(lab.obs, AGY_OK_STUB));
      expect(rv.result.stderr).toContain(
        '[agora] WARNING: agy reviewer enabled (AGORA_AGY_ENABLE=1) for round 1'
      );
      expect(rv.agyUsed).toBe(true);
      const jd = await runAgyScenario(lab, 'judge', agyStub(VALID_VERDICT));
      expect(jd.result.stderr).toContain(
        '[agora] WARNING: agy judge slots enabled (AGORA_AGY_ENABLE=1) for round 2'
      );
      expect(jd.agyUsed).toBe(true);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);
});

// Timing-sensitive (1-second budgets): kept out of the concurrent groups
// above, sequential within this describe.
describe('#1985 agy: timeout path cleans up (B15)', () => {
  for (const script of AGY_SCRIPTS) {
    it(`B15 ${script}: a hanging agy times out (rc 124 path), its paths are removed and no descendant survives`, async () => {
      const lab = await makeAgyLab();
      const marker = String(10_000_000 + Math.floor(Math.random() * 89_999_999));
      try {
        const { result } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, `sleep ${marker} &\nsleep ${marker}`),
          { AGORA_TIMEOUT_SECS: '1', AGORA_FORCE_TIMEOUT_FALLBACK: '1' }
        );
        expect(agyCalls(lab)).toBe(2);
        if (script === 'reviewers') {
          expect(result.stderr).toContain('agy timeout on attempt 1');
          expect(result.stderr).toContain('agy timeout on attempt 2');
        } else {
          expect(result.stderr).toContain('judge agy:claude-sonnet-5-5-high timed out for round 2');
          expect(result.stderr).toContain('judge agy:gpt-oss-120b-medium timed out for round 2');
        }
        for (const n of [1, 2]) {
          expect(existsSync(obsText(lab, `agy-pwd-${n}`).trim())).toBe(false);
          expect(existsSync(valueAfter(obsArgv(lab, `agy-argv-${n}`), '--json-schema'))).toBe(
            false
          );
        }
        expect(await pgrepUntilGone(`sleep ${marker}`)).toBe('');
        expectLabIntact(lab);
      } finally {
        await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

// -------------------------------------------------------------------
// #1994 B2: verdict schema closure, nested validation, unknown-key stripping.
// Every rejection case is paired with the accepted counterpart so a validator
// that rejects everything (or nothing) cannot pass.
// -------------------------------------------------------------------
describe('judge.sh B2: nested verdict validation and unknown-key stripping', () => {
  type Verdict = Record<string, unknown>;
  const baseVerdict = (): Verdict => JSON.parse(VALID_VERDICT) as Verdict;
  const SLOT_1 = 'claude:claude-opus-5-5';

  // agy is off by default (_agy_enabled), so claude is the only slot tried:
  // a rejected verdict exhausts the rotation (exit 4), an accepted one exits 0.
  async function judgeWith(
    verdict: unknown,
    opts: { raw?: string; env?: Record<string, string> } = {}
  ): Promise<{ exitCode: number; stderr: string; written: Verdict | null }> {
    const bin = await makeStubBin({
      claude: `printf '%s' '${opts.raw ?? JSON.stringify(verdict)}'`,
      agy: 'exit 1',
    });
    const dir = await mkdtemp(join(tmpdir(), 'agora-judge-b2-'));
    await mkdir(join(dir, 'anon'), { recursive: true });
    await mkdir(join(dir, 'verdict'), { recursive: true });
    await writeFile(
      join(dir, 'anon/round-1.json'),
      JSON.stringify({ round: 1, topic: 't', reviewers: [] })
    );
    const outFile = join(dir, 'verdict/round-1.json');
    try {
      const result = await runScript(
        JUDGE_SCRIPT,
        [
          '--run',
          '--anon-file',
          join(dir, 'anon/round-1.json'),
          '--out-file',
          outFile,
          '--round',
          '1',
        ],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...(opts.env ?? {}) }
      );
      const written = existsSync(outFile)
        ? (JSON.parse(await readFile(outFile, 'utf-8')) as Verdict)
        : null;
      return { exitCode: result.exitCode, stderr: result.stderr, written };
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function expectRejected(verdict: unknown, reason: string): Promise<void> {
    const r = await judgeWith(verdict);
    expect(r.exitCode).toBe(4);
    expect(r.written).toBeNull();
    expect(r.stderr).toContain(`verdict schema violation: ${reason}`);
    expect(r.stderr).toContain(`judge ${SLOT_1} returned a schema-violating verdict`);
    expect(r.stderr).toContain('every rotation model failed');
  }

  async function expectAccepted(verdict: Verdict): Promise<Verdict> {
    const r = await judgeWith(verdict);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('schema violation');
    expect(r.written).not.toBeNull();
    return r.written as Verdict;
  }

  it('closes the schema: additionalProperties false at the top level and in both item schemas', async () => {
    const schema = JSON.parse(await readFile(join(SCRIPTS_DIR, 'verdict-schema.json'), 'utf-8'));
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.resolved.items.additionalProperties).toBe(false);
    expect(schema.properties.unresolved.items.additionalProperties).toBe(false);
  });

  it('pair 0: a valid verdict is written as input plus judge/round, with no strip notice', async () => {
    const written = await expectAccepted(baseVerdict());
    expect(written).toEqual({ ...baseVerdict(), judge: SLOT_1, round: 1 });
  });

  it('pair 1: an extra top-level key is stripped, the file lacks it, stderr names it', async () => {
    const r = await judgeWith({ ...baseVerdict(), confidence: 0.9 });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('verdict: stripped 1 unknown key(s): confidence');
    expect(r.written).not.toBeNull();
    expect(r.written).not.toHaveProperty('confidence');
    expect(r.written).toEqual({ ...baseVerdict(), judge: SLOT_1, round: 1 });
  });

  it('pair 1 (negative control): a valid verdict prints no strip notice', async () => {
    const r = await judgeWith(baseVerdict());
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('stripped');
  });

  it('pair 2: an extra key on an unresolved or resolved item is stripped and named with its path', async () => {
    const v = baseVerdict();
    (v.unresolved as Verdict[])[0] = { ...(v.unresolved as Verdict[])[0], owner: 'alice' };
    (v.resolved as Verdict[])[0] = { ...(v.resolved as Verdict[])[0], note: 'x' };
    const r = await judgeWith(v);
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('verdict: stripped 2 unknown key(s):');
    expect(r.stderr).toContain('unresolved[0].owner');
    expect(r.stderr).toContain('resolved[0].note');
    expect(r.written).toEqual({ ...baseVerdict(), judge: SLOT_1, round: 1 });
  });

  it('strip notice escapes control characters in a judge-supplied key name', async () => {
    const r = await judgeWith({ ...baseVerdict(), 'x\u001b[31m': 1 });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('\u001b');
    expect(r.stderr).toContain('stripped 1 unknown key(s): x\\u001b[31m');
  });

  it('pair 3: unresolved[].positions must be a string (3 fails, "A: x" passes)', async () => {
    const bad = baseVerdict();
    bad.unresolved = [{ id: 'F2', severity: 'HIGH', positions: 3 }];
    await expectRejected(bad, 'unresolved[0].positions: expected string, got number');
    const good = baseVerdict();
    good.unresolved = [{ id: 'F2', severity: 'HIGH', positions: 'A: x' }];
    const written = await expectAccepted(good);
    expect((written.unresolved as Verdict[])[0].positions).toBe('A: x');
  });

  it('pair 4: unresolved[].severity must be in the enum ("SEVERE" fails, "HIGH" passes)', async () => {
    const bad = baseVerdict();
    bad.unresolved = [{ id: 'F2', severity: 'SEVERE', positions: 'A: x' }];
    await expectRejected(bad, 'unresolved[0].severity: invalid value "SEVERE"');
    const good = baseVerdict();
    good.unresolved = [{ id: 'F2', severity: 'HIGH', positions: 'A: x' }];
    await expectAccepted(good);
  });

  it('pair 5: agenda items must be strings ([1] fails, ["x"] passes)', async () => {
    const bad = baseVerdict();
    bad.agenda = [1];
    await expectRejected(bad, 'agenda[0]: expected string, got number');
    const good = baseVerdict();
    good.agenda = ['x'];
    const written = await expectAccepted(good);
    expect(written.agenda).toEqual(['x']);
  });

  it('pair 6: resolved[] items need resolution (missing fails, present passes)', async () => {
    const bad = baseVerdict();
    bad.resolved = [{ id: 'F1' }];
    await expectRejected(bad, 'resolved[0].resolution: missing required field');
    const good = baseVerdict();
    good.resolved = [{ id: 'F1', resolution: 'ok' }];
    await expectAccepted(good);
  });

  it('pair 7: resolved[0].id null fails (a string id passes in pair 6)', async () => {
    const bad = baseVerdict();
    bad.resolved = [{ id: null, resolution: 'ok' }];
    await expectRejected(bad, 'resolved[0].id: missing required field');
  });

  it('pair 8: resolved items must be objects (["x"] fails, [{"id","resolution"}] passes)', async () => {
    const bad = baseVerdict();
    bad.resolved = ['x'];
    await expectRejected(bad, 'resolved[0]: expected object, got string');
    const good = baseVerdict();
    good.resolved = [{ id: 'x', resolution: 'y' }];
    const written = await expectAccepted(good);
    expect(written.resolved).toEqual([{ id: 'x', resolution: 'y' }]);
  });

  it('a non-object item is rejected, never stripped, even when the top level carries an unknown key', async () => {
    const bad = { ...baseVerdict(), confidence: 0.9, resolved: ['x'] };
    const r = await judgeWith(bad);
    expect(r.exitCode).toBe(4);
    expect(r.written).toBeNull();
    expect(r.stderr).toContain(
      'verdict schema violation: resolved[0]: expected object, got string'
    );
    expect(r.stderr).not.toContain('stripped');
  });

  // ---- correction round 1 (F1, F3, F4, F6) ----

  // F1: the top-level enum is an EXACT comparison. The old grep -qxF over a
  // newline-joined value passed when any one line matched, and an empty string
  // was skipped by a non-empty test.
  it('F1: a newline-joined enum value is rejected and printed escaped', async () => {
    const r = await judgeWith({ ...baseVerdict(), verdict: 'BUILD\n\u001b[31mOWNED' });
    expect(r.exitCode).toBe(4);
    expect(r.written).toBeNull();
    expect(r.stderr).toContain(
      'verdict schema violation: invalid verdict: BUILD\\n\\u001b[31mOWNED'
    );
    expect(r.stderr).not.toContain('\u001b');
  });

  it('F1: another newline-joined value on consensus is rejected', async () => {
    const r = await judgeWith({ ...baseVerdict(), consensus: 'SPLIT\nUNANIMOUS' });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('invalid consensus: SPLIT\\nUNANIMOUS');
  });

  it('F1: an empty-string enum value is rejected', async () => {
    const r = await judgeWith({ ...baseVerdict(), verdict: '' });
    expect(r.exitCode).toBe(4);
    expect(r.written).toBeNull();
    expect(r.stderr).toMatch(/verdict schema violation: invalid verdict: \n/);
  });

  it('F1: an ESC/BEL-bearing enum value is rejected with an escaped message', async () => {
    const r = await judgeWith({ ...baseVerdict(), verdict: '\u001b]0;pwn\u0007MERGE' });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('invalid verdict: \\u001b]0;pwn\\u0007MERGE');
    expect(r.stderr).not.toContain('\u001b');
    expect(r.stderr).not.toContain('\u0007');
  });

  it('F1: an ordinary invalid enum value keeps its plain message', async () => {
    const r = await judgeWith({ ...baseVerdict(), verdict: 'MERGE' });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('invalid verdict: MERGE');
  });

  // F3: tojson escapes C0 and DEL but not C1 or bidi controls; esc does.
  it('F3: C1 and bidi controls in a stripped key name are escaped in the notice', async () => {
    const r = await judgeWith({ ...baseVerdict(), 'k\u007f\u009b31m\u202eevil': 1 });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('stripped 1 unknown key(s): k\\u007f\\u009b31m\\u202eevil');
    expect(r.stderr).not.toContain('\u009b');
    expect(r.stderr).not.toContain('\u202e');
    expect(Buffer.from(r.stderr, 'utf-8').includes(Buffer.from([0xc2, 0x9b]))).toBe(false);
    expect(Buffer.from(r.stderr, 'utf-8').includes(Buffer.from([0xe2, 0x80, 0xae]))).toBe(false);
  });

  it('F3: C1 and bidi controls in a rejected nested value are escaped', async () => {
    const bad = baseVerdict();
    bad.unresolved = [{ id: 'F2', severity: 'A\u009b\u202eB', positions: 'x' }];
    const r = await judgeWith(bad);
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('unresolved[0].severity: invalid value "A\\u009b\\u202eB"');
    expect(Buffer.from(r.stderr, 'utf-8').includes(Buffer.from([0xc2, 0x9b]))).toBe(false);
    expect(Buffer.from(r.stderr, 'utf-8').includes(Buffer.from([0xe2, 0x80, 0xae]))).toBe(false);
  });

  // #2011 F2: `tojson` leaves U+061C, U+200B, U+200E, U+200F, U+2028, U+2029
  // and U+FEFF as they are; esc writes them as \uXXXX. U+200C/U+200D stay.
  it('#2011 F2: U+061C, U+200B, U+200E, U+200F, U+2028, U+2029 and U+FEFF in a rejected value are escaped', async () => {
    const r = await judgeWith({
      ...baseVerdict(),
      verdict: 'B\u061c\u200b\u200e\u200f\u2028\u2029\ufeffZ',
    });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain(
      'invalid verdict: B\\u061c\\u200b\\u200e\\u200f\\u2028\\u2029\\ufeffZ\n'
    );
    expect(r.stderr).not.toMatch(/[\u061c\u200b\u200e\u200f\u2028\u2029\ufeff]/);
  });

  it('review r1 Low 3: U+00AD, U+180E, U+2060 and U+FFF9-U+FFFB in a rejected value are escaped', async () => {
    const r = await judgeWith({
      ...baseVerdict(),
      verdict: `B${ch(0xad, 0x180e, 0x2060, 0xfff9, 0xfffa, 0xfffb)}Z`,
    });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('invalid verdict: B\\u00ad\\u180e\\u2060\\ufff9\\ufffa\\ufffbZ\n');
    for (const c of [0xad, 0x180e, 0x2060, 0xfff9, 0xfffa, 0xfffb]) {
      expect(r.stderr).not.toContain(ch(c));
    }
  });

  it('review r1 Low 3 negative control: a variation selector and a tag character print unchanged', async () => {
    const value = `A${ch(0xfe0f)}B${ch(0xe0041)}C`;
    const r = await judgeWith({ ...baseVerdict(), verdict: value });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain(`invalid verdict: ${value}\n`);
  });

  it('#2011 F2 negative control: U+200C and U+200D in a rejected value print unchanged', async () => {
    const r = await judgeWith({ ...baseVerdict(), verdict: 'A\u200cB\u200dC' });
    expect(r.exitCode).toBe(4);
    expect(r.stderr).toContain('invalid verdict: A\u200cB\u200dC\n');
  });

  // L2: a string is cut BEFORE tojson, so the cut can never fall inside an
  // escape. 59 visible characters plus one control character fill the 60
  // character limit exactly; the control character must print whole.
  it('L2: a 59-character value ending in U+009B or ESC prints the escape whole at the cut', async () => {
    const prefix = 'A'.repeat(59);
    const c1 = await judgeWith({ ...baseVerdict(), verdict: `${prefix}\u009b` });
    expect(c1.exitCode).toBe(4);
    expect(c1.stderr).toContain(`invalid verdict: ${prefix}\\u009b\n`);
    const esc = await judgeWith({ ...baseVerdict(), verdict: `${prefix}\u001b[2J` });
    expect(esc.exitCode).toBe(4);
    expect(esc.stderr).toContain(`invalid verdict: ${prefix}\\u001b\n`);
    expect(esc.stderr).not.toContain('[2J');
  });

  // F6: a stream of several JSON documents passes `jq -e .`; it must be
  // rejected with an explicit message, not by an accidental type mismatch.
  it('F6: output that is two JSON documents is rejected with an explicit message', async () => {
    const r = await judgeWith(null, { raw: `${VALID_VERDICT} ${VALID_VERDICT}` });
    expect(r.exitCode).toBe(4);
    expect(r.written).toBeNull();
    expect(r.stderr).toContain(
      'verdict schema violation: output must be exactly one JSON document, found 2'
    );
    expect(r.stderr).not.toContain('expected number, got number');
  });

  it('F6 (negative control): a single document with surrounding whitespace is accepted', async () => {
    const r = await judgeWith(null, { raw: `\n  ${VALID_VERDICT}  \n` });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('exactly one JSON document');
  });

  // F4 / M12: the notice lists at most 20 keys and counts the rest.
  it('F4: 25 unknown keys are stripped, 20 are listed, the remaining 5 are counted', async () => {
    const extra: Verdict = {};
    for (let i = 1; i <= 25; i++) extra[`x${String(i).padStart(2, '0')}`] = i;
    const r = await judgeWith({ ...baseVerdict(), ...extra });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('verdict: stripped 25 unknown key(s): x01, x02');
    expect(r.stderr).toContain('x20');
    expect(r.stderr).not.toContain('x21');
    expect(r.stderr).toContain('(+5 more stripped keys not listed)');
    expect(r.written).toEqual({ ...baseVerdict(), judge: SLOT_1, round: 1 });
  });

  // F4 / M8 and M11: the two jq evaluations that cannot fail on the shipped
  // schema are exercised with an edited schema read through
  // AGORA_VERDICT_SCHEMA. A jq failure must reject, never accept.
  async function withSchema(
    edit: (schema: { properties: Record<string, { items: Record<string, unknown> }> }) => void
  ): Promise<{ path: string; cleanup: () => Promise<void> }> {
    const schema = JSON.parse(await readFile(join(SCRIPTS_DIR, 'verdict-schema.json'), 'utf-8'));
    edit(schema);
    const dir = await mkdtemp(join(tmpdir(), 'agora-judge-b2-schema-'));
    const path = join(dir, 'verdict-schema.json');
    await writeFile(path, JSON.stringify(schema));
    return { path, cleanup: () => rm(dir, { recursive: true, force: true }) };
  }

  it('F4/M8: a nested-check jq failure rejects the verdict (fail closed)', async () => {
    // items.required is a string, so iterating it with [] fails in the nested check.
    const s = await withSchema((sch) => {
      sch.properties.resolved.items.required = 'id';
    });
    try {
      const r = await judgeWith(baseVerdict(), { env: { AGORA_VERDICT_SCHEMA: s.path } });
      expect(r.exitCode).toBe(4);
      expect(r.written).toBeNull();
      expect(r.stderr).toContain('verdict schema violation: could not evaluate nested fields');
    } finally {
      await s.cleanup();
    }
  });

  it('F4/M11: an unknown-key jq failure rejects the verdict (fail closed)', async () => {
    // With "type" removed from the item schema the nested check skips the
    // non-object item, so only the unknown-key evaluation (keys of a string) fails.
    const s = await withSchema((sch) => {
      sch.properties.resolved.items.type = undefined;
    });
    try {
      const bad = baseVerdict();
      bad.resolved = ['x'];
      const r = await judgeWith(bad, { env: { AGORA_VERDICT_SCHEMA: s.path } });
      expect(r.exitCode).toBe(4);
      expect(r.written).toBeNull();
      expect(r.stderr).toContain('verdict schema violation: could not evaluate unknown keys');
      // Same edited schema, a normal verdict: the schema edit alone does not reject.
      const ok = await judgeWith(baseVerdict(), { env: { AGORA_VERDICT_SCHEMA: s.path } });
      expect(ok.exitCode).toBe(0);
    } finally {
      await s.cleanup();
    }
  });
});

// -------------------------------------------------------------------
// #1994 B2 correction: verdict-derived strings are sanitized where agora.sh
// prints them (gate display, report, previous-round prompt). The stored verdict
// file is left as the judge wrote it.
// -------------------------------------------------------------------
describe('agora.sh: control characters are removed where verdict text is printed', () => {
  type Verdict = Record<string, unknown>;
  const GOOD = (): Verdict => JSON.parse(VALID_VERDICT) as Verdict;
  // Every byte the sanitizer must remove from printed text: C0 except \n and \t,
  // DEL, C1 and the bidi controls.
  const FORBIDDEN =
    // biome-ignore lint/suspicious/noControlCharactersInRegex: the test asserts their absence
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‪-‮⁦-⁩]/;

  async function session(): Promise<{
    dir: string;
    env: Record<string, string>;
    cleanup: () => Promise<void>;
  }> {
    const bin = await makeStubBin({
      claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${VALID_VERDICT}';; esac`,
      omx: OK_STUB,
      agy: AGY_OK_STUB,
    });
    const root = join(tmpdir(), `agora-out-clean-${uniqueSuffix()}`);
    await mkdir(root, { recursive: true });
    const env = {
      PATH: `${bin}:${process.env.PATH}`,
      ...AGY_ON,
      AGORA_OMX_BIN: join(bin, 'omx'),
      AGORA_OUTPUT_ROOT: root,
      AGORA_SESSION_EPOCH: '1755230400',
    };
    const started = await runScript(
      AGORA_SCRIPT,
      ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
      '',
      env
    );
    expect(started.exitCode).toBe(0);
    const dir = started.stdout.trim().split('\n').pop() as string;
    return {
      dir,
      env,
      cleanup: async () => {
        await rm(bin, { recursive: true, force: true });
        await rm(root, { recursive: true, force: true });
      },
    };
  }

  async function printed(
    verdict: Verdict
  ): Promise<{ gate: string; report: string; stored: string; cleanup: () => Promise<void> }> {
    const s = await session();
    await writeFile(join(s.dir, 'verdict/round-1.json'), JSON.stringify(verdict));
    const gate = await runScript(
      AGORA_SCRIPT,
      ['--gate', '--session-dir', s.dir, '--round', '1'],
      ''
    );
    expect(gate.exitCode).toBe(0);
    const rep = await runScript(AGORA_SCRIPT, ['--report', '--session-dir', s.dir], '');
    expect(rep.exitCode).toBe(0);
    return {
      gate: gate.stdout,
      report: await readFile(join(s.dir, 'report.md'), 'utf-8'),
      stored: await readFile(join(s.dir, 'verdict/round-1.json'), 'utf-8'),
      cleanup: s.cleanup,
    };
  }

  it('F2 negative control: ordinary text, Korean included, prints unchanged at the gate and in the report', async () => {
    const p = await printed(GOOD());
    try {
      expect(p.gate).toContain('  F1  세션 디렉토리 격리로 충분');
      expect(p.gate).toContain('  F2  [HIGH] A REJECT / C KEEP / B 미언급');
      expect(p.gate).toContain('  - F2 의 심각도 판정 근거를 각자 제시할 것');
      expect(p.report).toContain('## 최종 통합 초안\n\n## 통합 초안\n\n본문');
      expect(p.report).toContain('- F2 [HIGH] A REJECT / C KEEP / B 미언급');
    } finally {
      await p.cleanup();
    }
  });

  it('F2: control characters are removed from the gate lines and the report join; single-line fields gain no line break', async () => {
    const v = GOOD();
    v.resolved = [{ id: 'R\u001b]0;t\u0007\n1', resolution: 'ok‮txt\u009b' }];
    v.unresolved = [{ id: 'U\u007f1', severity: 'HIGH', positions: 'p\u001b[2J\r\nq⁦z' }];
    v.agenda = ['a\u001b[1mb\nc\td'];
    const p = await printed(v);
    try {
      expect(p.gate).not.toMatch(FORBIDDEN);
      expect(p.gate).toContain('  R]0;t 1  oktxt\n');
      expect(p.gate).toContain('  U1  [HIGH] p[2J qz\n');
      expect(p.gate).toContain('  - a[1mb c d\n');
      expect(p.report).not.toMatch(FORBIDDEN);
      expect(p.report).toContain('- U1 [HIGH] p[2J qz\n');
      // the stored verdict still holds exactly what the judge wrote
      expect(JSON.parse(p.stored).unresolved[0].positions).toBe('p\u001b[2J\r\nq⁦z');
    } finally {
      await p.cleanup();
    }
  });

  it('F2: the draft loses control characters but keeps its line feeds and tabs', async () => {
    const v = GOOD();
    v.draft = 'line1\n\ttab\u001b[31mred\u0001\r\nline3‮';
    const p = await printed(v);
    try {
      expect(p.report).toContain('## 최종 통합 초안\n\nline1\n\ttab[31mred\nline3\n');
      expect(p.report).not.toMatch(FORBIDDEN);
    } finally {
      await p.cleanup();
    }
  });

  // #2011 F2: the added set. U+2028/U+2029 become a space in single-line
  // fields and a line feed in the draft; U+200C/U+200D are ordinary text.
  const ADDED_F2 = /[\u061c\u200b\u200e\u200f\u2028\u2029\ufeff]/;

  it('#2011 F2: U+061C, U+200B, U+200E, U+200F and U+FEFF are removed and U+2028/U+2029 become a space in gate and report lines; U+200C/U+200D stay', async () => {
    const v = GOOD();
    v.unresolved = [
      {
        id: 'U\u200b1',
        severity: 'HIGH',
        positions: 'a\u061cb\u200bc\u200ed\u200fe\ufefff\u2028g\u2029h\u200ci\u200dj',
      },
    ];
    v.agenda = ['x\u2028y\ufeff'];
    const p = await printed(v);
    try {
      expect(p.gate).not.toMatch(ADDED_F2);
      expect(p.gate).toContain('  U1  [HIGH] abcdef g h\u200ci\u200dj\n');
      expect(p.gate).toContain('  - x y\n');
      expect(p.report).not.toMatch(ADDED_F2);
      expect(p.report).toContain('- U1 [HIGH] abcdef g h\u200ci\u200dj\n');
    } finally {
      await p.cleanup();
    }
  });

  it('#2011 F2: U+2028/U+2029 in the draft become line feeds and the zero-width set is removed', async () => {
    const v = GOOD();
    v.draft = 'P1\u2028P2\u2029P3\u200b\ufeff\u200e\u200f\u061cX';
    const p = await printed(v);
    try {
      expect(p.report).toContain('## 최종 통합 초안\n\nP1\nP2\nP3X\n');
      expect(p.report).not.toMatch(ADDED_F2);
    } finally {
      await p.cleanup();
    }
  });

  it('review r1 Low 3: U+00AD, U+180E, U+2060 and U+FFF9-U+FFFB are removed; a variation selector and a tag character stay', async () => {
    const v = GOOD();
    const kept = `g${ch(0xfe0f)}h${ch(0xe0041)}i`;
    v.unresolved = [
      {
        id: 'U1',
        severity: 'HIGH',
        positions: `a${ch(0xad)}b${ch(0x180e)}c${ch(0x2060)}d${ch(0xfff9)}e${ch(0xfffa)}f${ch(0xfffb)}${kept}`,
      },
    ];
    v.draft = `D${ch(0xad, 0x180e, 0x2060, 0xfff9, 0xfffa, 0xfffb)}E${kept}`;
    const p = await printed(v);
    try {
      expect(p.gate).toContain(`  U1  [HIGH] abcdef${kept}\n`);
      expect(p.report).toContain(`- U1 [HIGH] abcdef${kept}\n`);
      expect(p.report).toContain(`## 최종 통합 초안\n\nDE${kept}\n`);
      for (const c of [0xad, 0x180e, 0x2060, 0xfff9, 0xfffa, 0xfffb]) {
        expect(p.gate).not.toContain(ch(c));
        expect(p.report).not.toContain(ch(c));
      }
    } finally {
      await p.cleanup();
    }
  });

  it('F2: consensus and verdict are cleaned at the gate header', async () => {
    const v = GOOD();
    v.consensus = 'MAJORITY\u001b[2J';
    v.verdict = 'BUILD‮';
    const p = await printed(v);
    try {
      expect(p.gate).not.toMatch(FORBIDDEN);
      expect(p.gate).toContain('Consensus: MAJORITY[2J');
      expect(p.gate).toContain('Verdict: BUILD\n');
    } finally {
      await p.cleanup();
    }
  });

  // F5: the previous-round agenda join (build_reviewer_prompt) used
  // `"  - " + .`, which aborts on a number. --extra-agenda only checks that the
  // value is an array.
  it('F5/L1: a mixed --extra-agenda and a hostile previous draft are cleaned in the next round prompt', async () => {
    const s = await session();
    try {
      // round 1 ran with --max-rounds 1; allow a second round to be driven by hand
      const state = JSON.parse(await readFile(join(s.dir, 'state.json'), 'utf-8'));
      state.max_rounds = 5;
      await writeFile(join(s.dir, 'state.json'), JSON.stringify(state));
      // L1: the round-1 draft is what the round-2 prompt quotes; give it controls.
      await writeFile(
        join(s.dir, 'verdict/round-1.json'),
        JSON.stringify({ ...GOOD(), draft: 'D1\u001b[31mred\u009b\u202eX\nD2' })
      );
      const round = await runScript(
        AGORA_SCRIPT,
        [
          '--round',
          '2',
          '--session-dir',
          s.dir,
          '--extra-agenda',
          JSON.stringify(['a', 1, 'c\u001b[2Jd', 'b']),
        ],
        '',
        s.env
      );
      expect(round.exitCode).toBe(0);
      const prompt = await readFile(join(s.dir, 'SEALED/raw/round-2.prompt.txt'), 'utf-8');
      expect(prompt).toContain('  - a\n  - 1\n  - c[2Jd\n  - b\n');
      expect(prompt).toContain('직전 라운드 통합 초안:\nD1[31mredX\nD2\n\n');
      expect(prompt).not.toMatch(FORBIDDEN);
    } finally {
      await s.cleanup();
    }
  }, 120_000);
});

// -------------------------------------------------------------------
// #2011 / #1996 (v2.0.32 lane L3): claude version gate (B1), sanitized CLI
// stderr tails (F1), relative AGORA_AGY_BIN (F3 = #1996 #10), CDPATH-proof
// SCRIPT_DIR (#1996 #1) and the SKILL.md wording that documents them.
// -------------------------------------------------------------------

/** runScript, but stderr is kept as raw bytes (invalid UTF-8 must stay visible). */
function runScriptBytes(
  scriptPath: string,
  args: string[],
  env: EnvOverrides,
  cwd?: string
): Promise<{ exitCode: number; stderr: Buffer }> {
  return new Promise((resolve_) => {
    const child = spawn('bash', [scriptPath, ...args], {
      env: mergeChildEnv(process.env, env),
      cwd: cwd ?? tmpdir(),
    });
    const chunks: Buffer[] = [];
    child.stdout.resume();
    child.stderr.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on('close', (code: number | null) => {
      resolve_({ exitCode: code ?? -1, stderr: Buffer.concat(chunks) });
    });
    child.stdin.end();
  });
}

interface GateCase {
  label: string;
  /** Bash lines run for `--version`; they end the stub themselves. */
  version: string;
  accept: boolean;
  message?: string;
  /** AGORA_CLAUDE_BIN names a path that does not exist (the stub is never run). */
  missing?: boolean;
}

const BELOW = (v: string): string =>
  `CLI version ${v} is below 2.1.305; refusing the claude slot (--tools "" needs 2.1.305 or later)`;
const UNREADABLE = (rc: number): string =>
  `cannot read a version from the claude CLI (AGORA_CLAUDE_BIN --version, rc=${rc}); refusing the claude slot (needs 2.1.305 or later)`;
const PRERELEASE = (v: string): string =>
  `CLI version ${v} with a prerelease suffix is below 2.1.305; refusing the claude slot (--tools "" needs 2.1.305 or later)`;
const versionOut = (text: string, rc = 0): string => `printf '%s\\n' '${text}'; exit ${rc}`;

const GATE_CASES: GateCase[] = [
  { label: '2.1.305 (the floor)', version: versionOut('2.1.305 (Claude Code)'), accept: true },
  { label: '2.1.333', version: versionOut('2.1.333 (Claude Code)'), accept: true },
  { label: '2.2.0', version: versionOut('2.2.0'), accept: true },
  { label: '10.0.0', version: versionOut('10.0.0 (Claude Code)'), accept: true },
  {
    label: '2.1.304',
    version: versionOut('2.1.304 (Claude Code)'),
    accept: false,
    message: BELOW('2.1.304'),
  },
  { label: '1.9.999', version: versionOut('1.9.999'), accept: false, message: BELOW('1.9.999') },
  { label: 'no output', version: 'exit 0', accept: false, message: UNREADABLE(0) },
  {
    label: 'text before the version',
    version: versionOut('Claude Code 2.1.333'),
    accept: false,
    message: UNREADABLE(0),
  },
  {
    label: 'a v-prefixed version',
    version: versionOut('v2.1.333'),
    accept: false,
    message: UNREADABLE(0),
  },
  {
    label: 'two components only',
    version: versionOut('2.1'),
    accept: false,
    message: UNREADABLE(0),
  },
  {
    label: 'a valid version with a non-zero exit',
    version: versionOut('2.1.333 (Claude Code)', 1),
    accept: false,
    message: UNREADABLE(1),
  },
  // Review r1 Low 6: an old CLI (2.1.88 was observed on PATH next to 2.1.333),
  // a missing binary, and prerelease versions (Low 2).
  {
    label: '2.1.88 (an old CLI)',
    version: versionOut('2.1.88 (Claude Code)'),
    accept: false,
    message: BELOW('2.1.88'),
  },
  {
    label: 'a missing binary',
    version: 'exit 0',
    accept: false,
    message: UNREADABLE(127),
    missing: true,
  },
  {
    label: '2.1.305-beta (a prerelease of the floor)',
    version: versionOut('2.1.305-beta'),
    accept: false,
    message: PRERELEASE('2.1.305'),
  },
  {
    label: '2.1.306-beta (a prerelease above the floor)',
    version: versionOut('2.1.306-beta'),
    accept: true,
  },
];

/**
 * Claude CLI stub under a name other than `claude` (so makeStubBin adds no
 * version preamble): `--version` runs `version` and is logged; every other call
 * is logged with its NUL-separated argv and then runs `ok`.
 */
function gateStub(obs: string, version: string, ok: string): string {
  return [
    `if [ "$#" -eq 1 ] && [ "$1" = --version ]; then printf 'v\\n' >> '${obs}/cc-version-calls'; ${version}; fi`,
    `printf '%s\\0' "$@" > '${obs}/cc-argv'`,
    `printf 'x\\n' >> '${obs}/cc-calls'`,
    ok,
  ].join('\n');
}

function lineCount(path: string): number {
  return existsSync(path) ? readFileSync(path, 'utf-8').split('\n').filter(Boolean).length : 0;
}

async function makeL3Box(prefix: string): Promise<{ base: string; obs: string; session: string }> {
  const base = realpathSync(mkdtempSync(join(tmpdir(), `agora-l3-${prefix}-`)));
  const obs = join(base, 'obs');
  const session = join(base, 'session');
  await mkdir(obs, { recursive: true });
  await mkdir(session, { recursive: true });
  return { base, obs, session };
}

async function anonFile(session: string): Promise<string> {
  const anon = join(session, 'anon', 'round-1.json');
  await mkdir(dirname(anon), { recursive: true });
  await writeFile(anon, JSON.stringify({ round: 1, topic: 't', reviewers: [] }));
  return anon;
}

describe.concurrent('#2011 B1: claude version gate on the binary actually executed', () => {
  for (const c of GATE_CASES) {
    it(`reviewers.sh: ${c.label} → ${c.accept ? 'claude runs without tools' : 'claude slot refused'}`, async () => {
      const box = await makeL3Box('gate-rv');
      const bin = await makeStubBin({
        cc: gateStub(box.obs, c.version, OK_STUB),
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      const promptFile = join(box.obs, 'prompt.txt');
      await writeFile(promptFile, 'x');
      try {
        const result = await runScript(
          REVIEWERS_SCRIPT,
          ['--run', '--session-dir', box.session, '--round', '1', '--prompt-file', promptFile],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_ON,
            AGORA_OMX_BIN: join(bin, 'omx'),
            AGORA_CLAUDE_BIN: join(bin, c.missing ? 'cc-missing' : 'cc'),
          }
        );
        expect(result.exitCode).toBe(0);
        const raw = join(box.session, 'SEALED/raw/round-1/claude.json');
        if (c.accept) {
          expect(lineCount(join(box.obs, 'cc-version-calls'))).toBe(1);
          expect(lineCount(join(box.obs, 'cc-calls'))).toBe(1);
          expect(existsSync(raw)).toBe(true);
          const argv = readFileSync(join(box.obs, 'cc-argv'), 'utf-8').split('\0');
          argv.pop();
          expect(argv).toEqual([
            '-p',
            '--model',
            'claude-opus-4-8',
            '--tools',
            '',
            '--strict-mcp-config',
            'x',
          ]);
          expect(argv).not.toContain('--enable-auto-mode');
        } else {
          // ∃: the gate really asked the configured binary (once per attempt).
          expect(lineCount(join(box.obs, 'cc-version-calls'))).toBe(c.missing ? 0 : 2);
          expect(lineCount(join(box.obs, 'cc-calls'))).toBe(0);
          expect(existsSync(raw)).toBe(false);
          expect(result.stderr).toContain(`[agora] claude: ${c.message}`);
          expect(result.stderr).toContain('claude exited 69 on attempt 1');
          expect(result.stderr).toContain('claude missing after retry');
        }
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`judge.sh: ${c.label} → ${c.accept ? 'claude slot runs without tools' : 'claude slot fails'}`, async () => {
      const box = await makeL3Box('gate-jd');
      const bin = await makeStubBin({
        cc: gateStub(box.obs, c.version, CLAUDE_VERDICT_STUB),
        agy: 'exit 1',
      });
      const out = join(box.session, 'verdict', 'round-1.json');
      try {
        const result = await runScript(
          JUDGE_SCRIPT,
          ['--run', '--anon-file', await anonFile(box.session), '--out-file', out, '--round', '1'],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_OFF,
            AGORA_CLAUDE_BIN: join(bin, c.missing ? 'cc-missing' : 'cc'),
          }
        );
        expect(lineCount(join(box.obs, 'cc-version-calls'))).toBe(c.missing ? 0 : 1);
        if (c.accept) {
          expect(result.exitCode).toBe(0);
          expect(lineCount(join(box.obs, 'cc-calls'))).toBe(1);
          expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('claude:claude-opus-5-5');
          const argv = readFileSync(join(box.obs, 'cc-argv'), 'utf-8').split('\0');
          argv.pop();
          expect(argv.slice(0, 6)).toEqual([
            '-p',
            '--model',
            'claude-opus-5-5',
            '--tools',
            '',
            '--strict-mcp-config',
          ]);
          expect(argv).toHaveLength(7);
          expect(argv).not.toContain('--enable-auto-mode');
        } else {
          expect(result.exitCode).toBe(4);
          expect(lineCount(join(box.obs, 'cc-calls'))).toBe(0);
          expect(existsSync(out)).toBe(false);
          expect(result.stderr).toContain('judge claude:claude-opus-5-5 failed (rc=69)');
          expect(result.stderr).toContain(`[agora] claude: ${c.message}`);
        }
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 60_000);
  }

  // The gate asks AGORA_CLAUDE_BIN, not whatever `claude` PATH would find: a
  // current `claude` on PATH must not rescue an old configured binary.
  for (const script of AGY_SCRIPTS) {
    it(`${script}: an old AGORA_CLAUDE_BIN is refused even when PATH has a current claude`, async () => {
      const box = await makeL3Box('gate-path');
      const bin = await makeStubBin({
        cc: gateStub(box.obs, versionOut('2.1.304 (Claude Code)'), OK_STUB),
        omx: OK_STUB,
        agy: script === 'reviewers' ? AGY_OK_STUB : 'exit 1',
      });
      // Written without the shared preamble so that even a --version call is logged.
      const pathClaude = join(bin, 'claude');
      await writeFile(
        pathClaude,
        `#!/usr/bin/env bash\nprintf 'p\\n' >> '${box.obs}/path-claude-calls'\n${versionOut('2.1.333 (Claude Code)')}\n`
      );
      await chmod(pathClaude, 0o755);
      try {
        const env: EnvOverrides = {
          PATH: `${bin}:${process.env.PATH}`,
          AGORA_CLAUDE_BIN: join(bin, 'cc'),
        };
        let stderr: string;
        if (script === 'reviewers') {
          const promptFile = join(box.obs, 'prompt.txt');
          await writeFile(promptFile, 'x');
          const result = await runScript(
            REVIEWERS_SCRIPT,
            ['--run', '--session-dir', box.session, '--round', '1', '--prompt-file', promptFile],
            '',
            { ...env, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
          );
          expect(result.exitCode).toBe(0);
          stderr = result.stderr;
        } else {
          const out = join(box.session, 'verdict', 'round-1.json');
          const result = await runScript(
            JUDGE_SCRIPT,
            [
              '--run',
              '--anon-file',
              await anonFile(box.session),
              '--out-file',
              out,
              '--round',
              '1',
            ],
            '',
            { ...env, ...AGY_OFF }
          );
          expect(result.exitCode).toBe(4);
          stderr = result.stderr;
        }
        expect(lineCount(join(box.obs, 'cc-version-calls'))).toBeGreaterThanOrEqual(1);
        expect(lineCount(join(box.obs, 'cc-calls'))).toBe(0);
        expect(lineCount(join(box.obs, 'path-claude-calls'))).toBe(0);
        expect(stderr).toContain(BELOW('2.1.304'));
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

/** Build a string from code points (keeps invisible characters out of the source text). */
const ch = (...codePoints: number[]): string => String.fromCodePoint(...codePoints);

/**
 * A failing CLI whose stderr carries ESC/BEL, U+202E, U+200B, U+FEFF, U+2028,
 * two invalid bytes, a tab and U+200C on line 1; DEL, U+009B, U+061C,
 * U+200E, U+200F, U+2029, U+2066, U+2069, U+2060, U+180E, U+00AD and
 * U+FFF9-U+FFFB, then the kept VS16 (U+FE0F) and tag character U+E0041 on
 * line 2 (review r1 Low 3/4: every member of tail_bad except the C0 range is
 * named); then a 700-character line.
 */
const HOSTILE_STDERR_STUB = [
  "printf 'X\\033]0;t\\007Y\\342\\200\\256Z\\342\\200\\213W\\357\\273\\277V\\342\\200\\250U\\377\\376T\\tTAB \\342\\200\\214J\\n' >&2",
  "printf 'a\\177b\\302\\233c\\330\\234d\\342\\200\\216e\\342\\200\\217f\\342\\200\\251g\\342\\201\\246h\\342\\201\\251i\\342\\201\\240j\\341\\240\\216k\\302\\255l\\357\\277\\271m\\357\\277\\272n\\357\\277\\273o\\357\\270\\217p\\363\\240\\201\\201q\\n' >&2",
  "head -c 700 /dev/zero | tr '\\0' L >&2",
  "printf '\\n' >&2",
  'exit 1',
].join('\n');
const HOSTILE_LINE_SHOWN =
  'X\\u001b]0;t\\u0007Y\\u202eZ\\u200bW\\ufeffV\\u2028U\ufffd\ufffdT\tTAB \u200cJ';

const HOSTILE_LINE2_SHOWN = `a\\u007fb\\u009bc\\u061cd\\u200ee\\u200ff\\u2029g\\u2066h\\u2069i\\u2060j\\u180ek\\u00adl\\ufff9m\\ufffan\\ufffbo${ch(0xfe0f)}p${ch(0xe0041)}q`;

function expectNoRawHostileBytes(stderr: Buffer): void {
  for (const seq of [
    [0x1b],
    [0x07],
    [0xff],
    [0xfe],
    [0xe2, 0x80, 0xae], // U+202E
    [0xe2, 0x80, 0x8b], // U+200B
    [0xef, 0xbb, 0xbf], // U+FEFF
    [0xe2, 0x80, 0xa8], // U+2028
    [0x7f], // DEL
    [0xc2, 0x9b], // U+009B
    [0xd8, 0x9c], // U+061C
    [0xe2, 0x80, 0x8e], // U+200E
    [0xe2, 0x80, 0x8f], // U+200F
    [0xe2, 0x80, 0xa9], // U+2029
    [0xe2, 0x81, 0xa6], // U+2066
    [0xe2, 0x81, 0xa9], // U+2069
    [0xe2, 0x81, 0xa0], // U+2060
    [0xe1, 0xa0, 0x8e], // U+180E
    [0xc2, 0xad], // U+00AD
    [0xef, 0xbf, 0xb9], // U+FFF9
    [0xef, 0xbf, 0xba], // U+FFFA
    [0xef, 0xbf, 0xbb], // U+FFFB
  ]) {
    expect(stderr.includes(Buffer.from(seq))).toBe(false);
  }
}

describe.concurrent('#2011 F1: vendor and judge stderr tails are printed sanitized', () => {
  it('reviewers.sh: a failing vendor stderr tail is escaped, cut at 500 characters and never raw', async () => {
    const box = await makeL3Box('f1-rv');
    const bin = await makeStubBin({ claude: OK_STUB, omx: HOSTILE_STDERR_STUB, agy: AGY_OK_STUB });
    const promptFile = join(box.obs, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const r = await runScriptBytes(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', box.session, '--round', '1', '--prompt-file', promptFile],
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(r.exitCode).toBe(0);
      const text = r.stderr.toString('utf-8');
      expect(text).toContain('[agora] omx stderr (last 20 lines):\n');
      expect(text).toContain(`${HOSTILE_LINE_SHOWN}\n`);
      expect(text).toContain(`${HOSTILE_LINE2_SHOWN}\n`);
      expect(text).toContain(`\n${'L'.repeat(500)} [cut]\n`);
      expect(text).not.toContain('L'.repeat(501));
      expectNoRawHostileBytes(r.stderr);
      // The raw log stays on disk for audit, unchanged.
      const log = readFileSync(join(box.session, 'SEALED/raw/round-1/omx.attempt-1.stderr.log'));
      expect(log.includes(Buffer.from([0x1b]))).toBe(true);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(box.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('judge.sh: a failing judge stderr tail is escaped, cut at 500 characters and never raw', async () => {
    const box = await makeL3Box('f1-jd');
    const bin = await makeStubBin({ claude: HOSTILE_STDERR_STUB, agy: 'exit 1' });
    const out = join(box.session, 'verdict', 'round-1.json');
    try {
      const r = await runScriptBytes(
        JUDGE_SCRIPT,
        ['--run', '--anon-file', await anonFile(box.session), '--out-file', out, '--round', '1'],
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_OFF }
      );
      expect(r.exitCode).toBe(4);
      const text = r.stderr.toString('utf-8');
      expect(text).toContain('[agora] judge claude:claude-opus-5-5 stderr (last 20 lines):\n');
      expect(text).toContain(`${HOSTILE_LINE_SHOWN}\n`);
      expect(text).toContain(`${HOSTILE_LINE2_SHOWN}\n`);
      expect(text).toContain(`\n${'L'.repeat(500)} [cut]\n`);
      expect(text).not.toContain('L'.repeat(501));
      expectNoRawHostileBytes(r.stderr);
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(box.base, { recursive: true, force: true });
    }
  }, 60_000);

  // jq failure → one fixed line, never the raw tail. The shim fails only the
  // `jq -R` call the tail uses and hands every other call to the real jq.
  const REAL_JQ = Bun.which('jq') ?? '/usr/bin/jq';
  const JQ_R_FAILS = `if [ "\${1:-}" = -R ]; then exit 3; fi\nexec '${REAL_JQ}' "$@"`;
  const FIXED_LINE =
    '[agora] (stderr tail not shown: it could not be made printable; the per-attempt log is kept)';
  const RAW_MARKER_STUB = "printf 'RAW_TAIL_MARKER\\033[2J\\n' >&2\nexit 1";

  it('reviewers.sh: when jq cannot render the tail, one fixed line is printed instead', async () => {
    const box = await makeL3Box('f1-jqfail-rv');
    const bin = await makeStubBin({
      claude: OK_STUB,
      omx: RAW_MARKER_STUB,
      agy: AGY_OK_STUB,
      jq: JQ_R_FAILS,
    });
    const promptFile = join(box.obs, 'prompt.txt');
    await writeFile(promptFile, 'x');
    try {
      const r = await runScript(
        REVIEWERS_SCRIPT,
        ['--run', '--session-dir', box.session, '--round', '1', '--prompt-file', promptFile],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_ON, AGORA_OMX_BIN: join(bin, 'omx') }
      );
      expect(r.exitCode).toBe(0);
      // ∃: the other vendors still succeeded through the shim's real-jq path.
      expect(existsSync(join(box.session, 'SEALED/raw/round-1/claude.json'))).toBe(true);
      expect(r.stderr).toContain(`[agora] omx stderr (last 20 lines):\n${FIXED_LINE}\n`);
      expect(r.stderr).not.toContain('RAW_TAIL_MARKER');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(box.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('judge.sh: when jq cannot render the tail, one fixed line is printed instead', async () => {
    const box = await makeL3Box('f1-jqfail-jd');
    const bin = await makeStubBin({ claude: RAW_MARKER_STUB, agy: 'exit 1', jq: JQ_R_FAILS });
    const out = join(box.session, 'verdict', 'round-1.json');
    try {
      const r = await runScript(
        JUDGE_SCRIPT,
        ['--run', '--anon-file', await anonFile(box.session), '--out-file', out, '--round', '1'],
        '',
        { PATH: `${bin}:${process.env.PATH}`, ...AGY_OFF }
      );
      expect(r.exitCode).toBe(4);
      expect(r.stderr).toContain(
        `[agora] judge claude:claude-opus-5-5 stderr (last 20 lines):\n${FIXED_LINE}\n`
      );
      expect(r.stderr).not.toContain('RAW_TAIL_MARKER');
    } finally {
      await rm(bin, { recursive: true, force: true });
      await rm(box.base, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.concurrent('#2011 F3 (= #1996 #10): a relative AGORA_AGY_BIN with a slash resolves against the caller cwd', () => {
  // The PATH `agy` (lab.bin) always fails, so a pass proves the relative path
  // itself was run; both targets sit outside PATH.
  const FORMS: Array<[string, (lab: AgyLab) => string, string]> = [
    ['relbin/agy', (lab) => join(lab.caller, 'relbin'), 'relbin/agy'],
    ['../up/agy', (lab) => join(lab.base, 'up'), '../up/agy'],
  ];
  for (const script of AGY_SCRIPTS) {
    for (const [label, targetDir, value] of FORMS) {
      it(`${script}: AGORA_AGY_BIN=${label} runs that binary from the empty per-attempt cwd`, async () => {
        const lab = await makeAgyLab();
        try {
          const dir = targetDir(lab);
          await mkdir(dir, { recursive: true });
          const target = join(dir, 'agy');
          await writeFile(target, `#!/usr/bin/env bash\n${agyProbe(lab.obs, agyOkFor(script))}\n`);
          await chmod(target, 0o755);
          const { result, agyUsed } = await runAgyScenario(lab, script, 'exit 1', {
            AGORA_AGY_BIN: value,
          });
          expect(result.exitCode).toBe(0);
          expect(agyCalls(lab)).toBe(1);
          expect(agyUsed).toBe(true);
          expect(obsText(lab, 'agy-pwd-1').startsWith(`${lab.tmp}/agora-agy.`)).toBe(true);
          expectLabIntact(lab);
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }

    it(`${script}: negative control — a relative AGORA_AGY_BIN that does not exist is still a failure, not a PATH fallback`, async () => {
      const lab = await makeAgyLab();
      try {
        const { result, agyUsed, judge } = await runAgyScenario(
          lab,
          script,
          agyProbe(lab.obs, agyOkFor(script)),
          { AGORA_AGY_BIN: 'nope/agy' }
        );
        expect(result.exitCode).toBe(0);
        expect(agyCalls(lab)).toBe(0);
        expect(agyUsed).toBe(false);
        if (script === 'reviewers') {
          expect(result.stderr).toContain('agy missing after retry');
        } else {
          expect(judge).toBe('claude:claude-opus-5-5');
        }
        expectLabIntact(lab);
      } finally {
        await rm(lab.base, { recursive: true, force: true });
      }
    }, 60_000);
  }
});

describe.concurrent('#1996 #1: SCRIPT_DIR survives an exported CDPATH and a relative script path', () => {
  // `scripts/<name>.sh` from the skill dir: dirname is `scripts`, which a
  // CDPATH entry `.` matches, and `cd` then prints the directory as well.
  const SKILL_DIR = dirname(SCRIPTS_DIR);
  const CDPATHS: Array<[string, string | null]> = [
    ['without CDPATH', null],
    ["with an exported CDPATH='.:/nonexistent'", '.:/nonexistent'],
  ];
  for (const [label, cdpath] of CDPATHS) {
    it(`judge.sh ${label}: the shipped verdict schema is found (no exit 68)`, async () => {
      const box = await makeL3Box('cdpath-jd');
      const bin = await makeStubBin({ claude: CLAUDE_VERDICT_STUB, agy: 'exit 1' });
      const out = join(box.session, 'verdict', 'round-1.json');
      try {
        const r = await runScript(
          'scripts/judge.sh',
          ['--run', '--anon-file', await anonFile(box.session), '--out-file', out, '--round', '1'],
          '',
          { PATH: `${bin}:${process.env.PATH}`, ...AGY_OFF, CDPATH: cdpath },
          SKILL_DIR
        );
        expect(r.stderr).not.toContain('cannot read or parse verdict schema');
        expect(r.exitCode).toBe(0);
        expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('claude:claude-opus-5-5');
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`reviewers.sh ${label}: agy gets its copy of the shipped response schema`, async () => {
      const box = await makeL3Box('cdpath-rv');
      const bin = await makeStubBin({ claude: OK_STUB, omx: OK_STUB, agy: AGY_OK_STUB });
      const promptFile = join(box.obs, 'prompt.txt');
      await writeFile(promptFile, 'x');
      try {
        const r = await runScript(
          'scripts/reviewers.sh',
          ['--run', '--session-dir', box.session, '--round', '1', '--prompt-file', promptFile],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_ON,
            AGORA_OMX_BIN: join(bin, 'omx'),
            CDPATH: cdpath,
          },
          SKILL_DIR
        );
        expect(r.exitCode).toBe(0);
        expect(r.stderr).not.toContain('cannot create the per-attempt --json-schema copy');
        expect(existsSync(join(box.session, 'SEALED/raw/round-1/agy.json'))).toBe(true);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 60_000);

    it(`agora.sh ${label}: --start --auto reaches reviewers.sh, anonymize.sh and judge.sh`, async () => {
      const box = await makeL3Box('cdpath-ag');
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${VALID_VERDICT}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      try {
        const r = await runScript(
          'scripts/agora.sh',
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_ON,
            AGORA_OMX_BIN: join(bin, 'omx'),
            AGORA_OUTPUT_ROOT: box.session,
            AGORA_SESSION_EPOCH: '1755230400',
            CDPATH: cdpath,
          },
          SKILL_DIR
        );
        expect(r.exitCode).toBe(0);
        const dir = r.stdout.trim().split('\n').pop() as string;
        expect(dir.startsWith(box.session)).toBe(true);
        expect(existsSync(join(dir, 'verdict/round-1.json'))).toBe(true);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 120_000);

    // Review r1 Low 1: resolve_abs_dir runs `cd` on the session dir, which is
    // relative under the DEFAULT AGORA_OUTPUT_ROOT (.claude/outputs/sessions).
    it(`agora.sh ${label}: --start with the default relative AGORA_OUTPUT_ROOT succeeds`, async () => {
      const box = await makeL3Box('cdpath-root');
      const bin = await makeStubBin({
        claude: `case "$*" in *claude-opus-4-8*) printf '%s' '${VALID_RESPONSE}';; *) printf '%s' '${VALID_VERDICT}';; esac`,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
      });
      try {
        const r = await runScript(
          AGORA_SCRIPT,
          ['--start', '상태 저장 방식 재검토', '--max-rounds', '1', '--auto'],
          '',
          {
            PATH: `${bin}:${process.env.PATH}`,
            ...AGY_ON,
            AGORA_OMX_BIN: join(bin, 'omx'),
            AGORA_OUTPUT_ROOT: null,
            AGORA_SESSION_EPOCH: '1755230400',
            CDPATH: cdpath,
          },
          box.base
        );
        expect(r.stderr).not.toContain('session dir not found');
        expect(r.exitCode).toBe(0);
        const lines = r.stdout.trim().split('\n');
        expect(lines).toHaveLength(1);
        expect(lines[0].startsWith(join(box.base, '.claude/outputs/sessions/'))).toBe(true);
        expect(existsSync(join(lines[0], 'verdict/round-1.json'))).toBe(true);
      } finally {
        await rm(bin, { recursive: true, force: true });
        await rm(box.base, { recursive: true, force: true });
      }
    }, 120_000);
  }
});

describe.concurrent('agora SKILL.md documents the v2.0.32 lane L3 behaviour', () => {
  it('#2011 B1: the claude rows name --tools "" and --strict-mcp-config, and no row attaches --enable-auto-mode', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    const rows = src
      .split('\n')
      .filter((l) => /^\|\s*(리뷰어|심판 슬롯 1)\s*\|\s*`claude`\s*\|/.test(l));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toContain('`--tools ""` `--strict-mcp-config`');
      expect(row).not.toContain('--enable-auto-mode');
    }
    expect(src).toContain('2.1.305');
  });

  it('#1996 #5: the internal-code note covers agy itself exiting 70', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    const note = src.split('\n').find((l) => l.startsWith('내부 전용 코드:'));
    expect(note).toBeDefined();
    expect(note).toContain('`agy` 자체가 70으로 끝난 경우');
    expect(note).toContain('`69`');
  });
});

describe.concurrent('review r1 Low 5: an AGORA_AGY_BIN path containing "=" is refused before env sees it', () => {
  const EQ_MESSAGE =
    '[agora] agy: AGORA_AGY_BIN resolves to a path that contains "=" (env would read it as a variable assignment); not starting agy';
  const FORMS: Array<[string, (lab: AgyLab) => Promise<string>]> = [
    [
      'an absolute path with "=" in a directory name',
      async (lab) => {
        const dir = join(lab.base, 'x=y');
        await mkdir(dir, { recursive: true });
        return join(dir, 'agy');
      },
    ],
    [
      'a relative path resolved against a caller cwd named "c=d"',
      async (lab) => {
        lab.caller = join(lab.base, 'c=d');
        await mkdir(join(lab.caller, 'relbin'), { recursive: true });
        return 'relbin/agy';
      },
    ],
  ];
  for (const script of AGY_SCRIPTS) {
    for (const [label, setup] of FORMS) {
      it(`${script}: ${label} → agy not started, rc 69 with one clear line`, async () => {
        const lab = await makeAgyLab();
        try {
          const value = await setup(lab);
          const target = value.startsWith('/') ? value : join(lab.caller, value);
          // The target exists and would answer OK: only the refusal keeps it idle.
          await writeFile(target, `#!/usr/bin/env bash\n${agyProbe(lab.obs, agyOkFor(script))}\n`);
          await chmod(target, 0o755);
          const { result, agyUsed, judge } = await runAgyScenario(lab, script, 'exit 1', {
            AGORA_AGY_BIN: value,
          });
          expect(result.exitCode).toBe(0);
          expect(agyCalls(lab)).toBe(0);
          expect(agyUsed).toBe(false);
          expect(result.stderr).toContain(EQ_MESSAGE);
          if (script === 'reviewers') {
            expect(result.stderr).toContain('agy exited 69 on attempt 1');
            expect(result.stderr).toContain('agy missing after retry');
          } else {
            expect(result.stderr).toContain('failed (rc=69)');
            expect(judge).toBe('claude:claude-opus-5-5');
          }
          expectLabIntact(lab);
        } finally {
          await rm(lab.base, { recursive: true, force: true });
        }
      }, 60_000);
    }
  }
});

describe.concurrent('review r1 Low 8: --version runs under the fixed 10 s gate timeout, not AGORA_TIMEOUT_SECS', () => {
  it('judge.sh: a hanging --version with AGORA_TIMEOUT_SECS=300 is refused with rc=124 after about 10 s', async () => {
    const box = await makeL3Box('gate-hang');
    const marker = String(100000 + Math.floor(Math.random() * 900000));
    const bin = await makeStubBin({
      cc: gateStub(box.obs, `exec sleep ${marker}`, CLAUDE_VERDICT_STUB),
      agy: 'exit 1',
    });
    const out = join(box.session, 'verdict', 'round-1.json');
    try {
      const started = Date.now();
      const result = await runScript(
        JUDGE_SCRIPT,
        ['--run', '--anon-file', await anonFile(box.session), '--out-file', out, '--round', '1'],
        '',
        {
          PATH: `${bin}:${process.env.PATH}`,
          ...AGY_OFF,
          AGORA_CLAUDE_BIN: join(bin, 'cc'),
          AGORA_TIMEOUT_SECS: '300',
        }
      );
      const elapsed = Date.now() - started;
      expect(result.exitCode).toBe(4);
      expect(result.stderr).toContain(`[agora] claude: ${UNREADABLE(124)}`);
      expect(lineCount(join(box.obs, 'cc-calls'))).toBe(0);
      expect(elapsed).toBeGreaterThanOrEqual(9_000);
      expect(elapsed).toBeLessThan(60_000);
      expect(await pgrepUntilGone(`sleep ${marker}`)).toBe('');
    } finally {
      await execAsync(`pkill -f 'sleep ${marker}' 2>/dev/null || true`).catch(() => {});
      await rm(bin, { recursive: true, force: true });
      await rm(box.base, { recursive: true, force: true });
    }
  }, 90_000);
});

describe.concurrent('agora SKILL.md documents the review r1 follow-up', () => {
  it('names the prerelease rule, the 10 s --version timeout, the "=" refusal and the kept emoji characters', async () => {
    const src = await readFile(SKILL_MD, 'utf-8');
    expect(src).toContain('`2.1.305-beta`');
    expect(src).toContain('고정 10초 타임아웃');
    expect(src).toContain('AGORA_AGY_BIN resolves to a path that contains');
    expect(src).toContain('U+FE00–U+FE0F');
    expect(src).toContain('U+E0000–U+E007F');
    expect(src).not.toContain('`claude` 심판의 실제 읽기 범위는 측정하지 않았습니다');
  });
});

// -------------------------------------------------------------------
// #2020 item 6: INT/TERM handling in reviewers.sh and judge.sh
//
// Before: a SIGINT/SIGTERM sent to the script left every vendor CLI, its
// grandchildren and the timeout watchdog running (each sits in its own
// process group under `set -m`). The scripts now trap INT (exit 130) and TERM
// (exit 143), terminate the whole tree, remove the per-attempt temp paths and
// the private registry directory, and exit.
// -------------------------------------------------------------------

/**
 * Mutation-proof hook: point these cases at a scratch copy of the scripts
 * directory (the copy needs response-schema.json and verdict-schema.json next
 * to the scripts). Unset in every normal run.
 */
const SIGNAL_SCRIPTS_DIR = process.env.SIGNAL_TEST_SCRIPTS_DIR ?? SCRIPTS_DIR;
const SIGNAL_REVIEWERS_SCRIPT = join(SIGNAL_SCRIPTS_DIR, 'reviewers.sh');
const SIGNAL_JUDGE_SCRIPT = join(SIGNAL_SCRIPTS_DIR, 'judge.sh');

interface SpawnedScript {
  child: ChildProcess;
  done: Promise<ScriptResult & { signal: NodeJS.Signals | null }>;
}

/** Like runScript, but hands back the child so the test can signal it mid-run. */
function spawnScript(
  scriptPath: string,
  args: string[],
  env?: EnvOverrides,
  cwd?: string
): SpawnedScript {
  const child = spawn('bash', [scriptPath, ...args], {
    env: mergeChildEnv(process.env, env),
    cwd: cwd ?? tmpdir(),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  const done = new Promise<ScriptResult & { signal: NodeJS.Signals | null }>((resolve_) => {
    // 'close' waits for every holder of the stdout/stderr pipes, and a script that fails to
    // clean up leaves holders behind: resolve shortly after 'exit' so the case fails on its
    // assertions instead of hanging until the test timeout.
    let exited: { code: number | null; signal: NodeJS.Signals | null } | null = null;
    const settle = (): void => {
      resolve_({
        stdout,
        stderr,
        exitCode: exited?.code ?? -1,
        signal: exited?.signal ?? null,
      });
    };
    child.on('exit', (code: number | null, signal: NodeJS.Signals | null) => {
      exited = { code, signal };
      setTimeout(settle, 250);
    });
    child.on('close', settle);
  });
  return { child, done };
}

/** Poll until `predicate` holds; the deadline only bounds a hang, it is not a timing assertion. */
async function waitUntil(
  label: string,
  predicate: () => boolean | Promise<boolean>,
  deadlineMs = 30_000
): Promise<void> {
  const deadline = Date.now() + deadlineMs;
  while (!(await predicate())) {
    if (Date.now() >= deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Six-digit number that is both a `sleep` argument and a pgrep pattern. */
function signalMarker(): string {
  return String(100000 + Math.floor(Math.random() * 900000));
}

type SignalName = 'TERM' | 'INT';
const SIGNAL_EXIT: Record<SignalName, number> = { TERM: 143, INT: 130 };
const SIGNAL_NAMES: SignalName[] = ['TERM', 'INT'];
const TIMEOUT_BRANCHES = [
  { name: 'gtimeout path', forceFallback: false },
  { name: 'forced fallback path (watchdog)', forceFallback: true },
];

/**
 * A vendor stub that hangs. It counts its starts in `calls-<name>`, optionally forks a
 * background descendant (a single-pid kill would leave it), says it is up through
 * `ready-<name>` and sleeps for `marker` seconds. `ignoreTerm` makes it (and everything it
 * starts, which inherits the ignored disposition) survive SIGTERM.
 */
function hangStub(
  obs: string,
  name: string,
  marker: string,
  opts: { fork?: boolean; ignoreTerm?: boolean; auxPsDir?: string } = {}
): string {
  const aux = opts.auxPsDir;
  return [
    opts.ignoreTerm ? "trap '' TERM" : '',
    // #2020 review L1: the hanging child is a symlink named `ps` (to sleep), so its command
    // name ends in `ps` while its parent (this stub) is the vendor the script must kill.
    aux ? `mkdir -p '${aux}'; ln -sf "$(command -v sleep)" '${aux}/ps'` : '',
    `echo x >> '${obs}/calls-${name}'`,
    opts.fork ? `sleep ${marker} &` : '',
    `: > '${obs}/ready-${name}'`,
    aux ? `'${aux}/ps' ${marker}\n:` : `sleep ${marker}`,
  ].join('\n');
}

/**
 * Anchored `pgrep -f`/`pkill -f` patterns. They match the WHOLE argv string, so one case's
 * `sleep 131728` cannot match another case's `sleep 1317284` (the unanchored form did).
 */
const sleepArgv = (n: string): string => `^sleep ${n}$`;
const gtimeoutArgv = (n: string): string => `^gtimeout ${n} `;
const limitArgv = (n: string): string => `^(sleep|gtimeout) ${n}( |$)`;

interface SignalCaseOptions {
  forceFallback: boolean;
  ignoreTerm?: boolean;
  /** Hang in a child whose command name ends in `ps` (review L1). */
  auxPs?: boolean;
}

/**
 * BSD `mktemp` with no template ignores $TMPDIR and writes into the user's system temp dir, so
 * a leaked result file (call_vendor's and run_judge's `tmp=$(mktemp)`) would be invisible to a
 * check of the lab TMPDIR. This shim, placed first on PATH, gives the bare call a template under
 * $TMPDIR; every other call goes to the real mktemp unchanged.
 */
const MKTEMP_IN_TMPDIR_SHIM = `#!/usr/bin/env bash
if [ "$#" -eq 0 ]; then exec '${REAL_MKTEMP}' "\${TMPDIR:?}/tmp.XXXXXXXX"; fi
exec '${REAL_MKTEMP}' "$@"`;

/** Env for a signal case: stubs on PATH, private TMPDIR, a unique AGORA_TIMEOUT_SECS. */
function signalEnv(lab: AgyLab, limit: string, opts: SignalCaseOptions): EnvOverrides {
  const env: EnvOverrides = {
    PATH: `${lab.bin}:${process.env.PATH}`,
    AGORA_OMX_BIN: join(lab.bin, 'omx'),
    TMPDIR: lab.tmp,
    AGORA_TIMEOUT_SECS: limit,
    ...AGY_ON,
  };
  if (opts.forceFallback) {
    env.AGORA_FORCE_TIMEOUT_FALLBACK = '1';
  }
  if (opts.ignoreTerm) {
    env.AGORA_KILL_GRACE_SECS = '1';
  }
  return env;
}

const execFileAsync = promisify(execFile);

/**
 * Last-resort cleanup for one case, by its own unique strings only: the lab directory (named
 * in the script's, the stubs' and the vendor's command lines) and the two numbers. KILL, because
 * the ignore-TERM stubs survive TERM. No shell: the pattern must not appear in a `sh -c` line.
 */
async function killOwnProcesses(lab: AgyLab, marker: string, limit: string): Promise<void> {
  for (const pattern of [lab.base, sleepArgv(marker), sleepArgv(limit), gtimeoutArgv(limit)]) {
    await execFileAsync('pkill', ['-KILL', '-f', pattern]).catch(() => {});
  }
}

/** Number of live processes whose command line matches `pattern`. */
async function pgrepCount(pattern: string): Promise<number> {
  const out = await pgrepMatches(pattern);
  return out === '' ? 0 : out.split('\n').length;
}

/** The post-signal state every case shares: signalled, exited with the code, nothing left. */
async function expectCleanAfterSignal(
  lab: AgyLab,
  run: Awaited<SpawnedScript['done']>,
  sig: SignalName,
  marker: string,
  limit: string,
  extraGone: string[] = []
): Promise<void> {
  expect(run.exitCode).toBe(SIGNAL_EXIT[sig]);
  expect(run.signal).toBeNull();
  expect(run.stderr).toContain(`interrupted by SIG${sig}`);
  expect(await pgrepUntilGone(sleepArgv(marker), 10_000)).toBe('');
  expect(await pgrepUntilGone(sleepArgv(limit), 10_000)).toBe('');
  expect(await pgrepUntilGone(gtimeoutArgv(limit), 10_000)).toBe('');
  for (const pattern of extraGone) {
    expect(await pgrepUntilGone(pattern, 10_000)).toBe('');
  }
  // The registry dir (agora-reg.*), every agy per-attempt path and every mktemp file.
  expect(readdirSync(lab.tmp)).toEqual([]);
}

async function reviewersSignalCase(sig: SignalName, opts: SignalCaseOptions): Promise<void> {
  const lab = await makeAgyLab();
  const marker = signalMarker();
  const limit = `${Number(signalMarker()) + 1000000}`;
  const auxPsDir = opts.auxPs ? join(lab.base, 'aux') : undefined;
  const auxArgv = auxPsDir ? `^${auxPsDir}/ps ${marker}$` : undefined;
  try {
    await labBin(lab, {
      claude: hangStub(lab.obs, 'claude', marker, {
        fork: true,
        ignoreTerm: opts.ignoreTerm,
        auxPsDir,
      }),
      omx: hangStub(lab.obs, 'omx', marker, { ignoreTerm: opts.ignoreTerm, auxPsDir }),
      agy: hangStub(lab.obs, 'agy', marker, { ignoreTerm: opts.ignoreTerm, auxPsDir }),
      mktemp: MKTEMP_IN_TMPDIR_SHIM,
    });
    const promptFile = join(lab.obs, 'prompt.txt');
    await writeFile(promptFile, 'PROMPT_TEXT');
    const run = spawnScript(
      SIGNAL_REVIEWERS_SCRIPT,
      ['--run', '--session-dir', lab.session, '--round', '1', '--prompt-file', promptFile],
      signalEnv(lab, limit, opts),
      lab.caller
    );
    await waitUntil('all three reviewers running', () =>
      ['claude', 'omx', 'agy'].every((n) => existsSync(join(lab.obs, `ready-${n}`)))
    );
    await waitUntil(
      'three timeout guards running',
      async () => (await pgrepCount(limitArgv(limit))) >= 3
    );
    // Non-vacuity: the run really is mid-flight, with a registry dir and agy temp paths.
    expect(await pgrepMatches(sleepArgv(marker))).not.toBe('');
    if (auxArgv) {
      expect(await pgrepCount(auxArgv)).toBe(3);
    }
    expect(readdirSync(lab.tmp).some((n) => n.startsWith('agora-reg.'))).toBe(true);
    expect(readdirSync(lab.tmp).some((n) => n.startsWith('tmp.'))).toBe(true);
    expect(agyLeftovers(lab).length).toBeGreaterThan(0);

    run.child.kill(sig === 'TERM' ? 'SIGTERM' : 'SIGINT');
    const result = await run.done;

    await expectCleanAfterSignal(lab, result, sig, marker, limit, auxArgv ? [auxArgv] : []);
    // No retry and no further attempt was started after the signal.
    for (const n of ['claude', 'omx', 'agy']) {
      expect(lineCount(join(lab.obs, `calls-${n}`))).toBe(1);
      expect(existsSync(rawFile(lab, n))).toBe(false);
    }
  } finally {
    await killOwnProcesses(lab, marker, limit);
    await rm(lab.base, { recursive: true, force: true });
  }
}

async function judgeSignalCase(
  sig: SignalName,
  slot: 'claude' | 'agy',
  opts: SignalCaseOptions
): Promise<void> {
  const lab = await makeAgyLab();
  const marker = signalMarker();
  const limit = `${Number(signalMarker()) + 1000000}`;
  // Round 1 starts on the claude slot; round 2 starts on an agy slot.
  const round = slot === 'claude' ? 1 : 2;
  try {
    await labBin(lab, {
      claude: hangStub(lab.obs, 'claude', marker, { fork: true, ignoreTerm: opts.ignoreTerm }),
      agy: hangStub(lab.obs, 'agy', marker, { fork: true, ignoreTerm: opts.ignoreTerm }),
      mktemp: MKTEMP_IN_TMPDIR_SHIM,
    });
    const anon = join(lab.session, 'anon', `round-${round}.json`);
    await mkdir(dirname(anon), { recursive: true });
    await writeFile(anon, JSON.stringify({ round, topic: 't', reviewers: [] }));
    const out = join(lab.session, 'verdict', `round-${round}.json`);
    const run = spawnScript(
      SIGNAL_JUDGE_SCRIPT,
      ['--run', '--anon-file', anon, '--out-file', out, '--round', String(round)],
      signalEnv(lab, limit, opts),
      lab.caller
    );
    await waitUntil(`${slot} judge running`, () => existsSync(join(lab.obs, `ready-${slot}`)));
    await waitUntil('timeout guard running', async () => (await pgrepCount(limitArgv(limit))) >= 1);
    expect(await pgrepMatches(sleepArgv(marker))).not.toBe('');
    expect(readdirSync(lab.tmp).some((n) => n.startsWith('agora-reg.'))).toBe(true);
    expect(readdirSync(lab.tmp).some((n) => n.startsWith('tmp.'))).toBe(true);
    if (slot === 'agy') {
      expect(agyLeftovers(lab).length).toBeGreaterThan(0);
    }

    run.child.kill(sig === 'TERM' ? 'SIGTERM' : 'SIGINT');
    const result = await run.done;

    await expectCleanAfterSignal(lab, result, sig, marker, limit);
    // The rotation did not advance to another slot, and no verdict was written.
    expect(lineCount(join(lab.obs, `calls-${slot}`))).toBe(1);
    expect(existsSync(join(lab.obs, slot === 'claude' ? 'calls-agy' : 'calls-claude'))).toBe(false);
    expect(existsSync(out)).toBe(false);
  } finally {
    await killOwnProcesses(lab, marker, limit);
    await rm(lab.base, { recursive: true, force: true });
  }
}

describe.concurrent('#2020 item 6: reviewers.sh handles INT and TERM', () => {
  for (const branch of TIMEOUT_BRANCHES) {
    for (const sig of SIGNAL_NAMES) {
      it(`${sig} on the ${branch.name}: exit ${SIGNAL_EXIT[sig]}, every vendor, grandchild, watchdog and temp path gone`, async () => {
        await reviewersSignalCase(sig, { forceFallback: branch.forceFallback });
      }, 90_000);
    }

    it(`TERM on the ${branch.name}: a vendor that ignores TERM is killed after AGORA_KILL_GRACE_SECS`, async () => {
      await reviewersSignalCase('TERM', { forceFallback: branch.forceFallback, ignoreTerm: true });
    }, 90_000);
  }
});

describe.concurrent('#2020 review L1: a vendor whose child is named `ps` is still killed', () => {
  for (const branch of TIMEOUT_BRANCHES) {
    it(`TERM on the ${branch.name}: the stub parent of an aux/ps child does not survive`, async () => {
      await reviewersSignalCase('TERM', { forceFallback: branch.forceFallback, auxPs: true });
    }, 90_000);
  }
});

describe.concurrent('#2020 item 6: judge.sh handles INT and TERM', () => {
  for (const branch of TIMEOUT_BRANCHES) {
    for (const slot of ['claude', 'agy'] as const) {
      for (const sig of SIGNAL_NAMES) {
        it(`${sig} while the ${slot} slot hangs on the ${branch.name}: exit ${SIGNAL_EXIT[sig]}, nothing left`, async () => {
          await judgeSignalCase(sig, slot, { forceFallback: branch.forceFallback });
        }, 90_000);
      }
    }
  }

  it('TERM while the agy slot ignores TERM: killed after AGORA_KILL_GRACE_SECS, temp paths gone', async () => {
    await judgeSignalCase('TERM', 'agy', { forceFallback: true, ignoreTerm: true });
  }, 90_000);
});

describe.concurrent('#2020 review L4: the signal sweep deletes a tmp entry only when it has the mktemp shape', () => {
  /**
   * Hang a script, plant two `tmp` registry entries (one with a non-mktemp basename, one with
   * the `tmp.*` shape), signal it: the first file must survive, the second must be removed,
   * and the exit code must still be the signal's (a refused entry is not an error).
   */
  async function sweepCase(script: 'reviewers' | 'judge'): Promise<void> {
    const lab = await makeAgyLab();
    const marker = signalMarker();
    const limit = `${Number(signalMarker()) + 1000000}`;
    const keep = join(lab.base, 'keep-me.txt');
    const planted = join(lab.tmp, 'tmp.planted');
    try {
      await labBin(lab, {
        claude: hangStub(lab.obs, 'claude', marker),
        omx: hangStub(lab.obs, 'omx', marker),
        mktemp: MKTEMP_IN_TMPDIR_SHIM,
      });
      await writeFile(keep, 'precious');
      const opts: SignalCaseOptions = { forceFallback: false };
      let run: SpawnedScript;
      if (script === 'reviewers') {
        const promptFile = join(lab.obs, 'prompt.txt');
        await writeFile(promptFile, 'PROMPT_TEXT');
        run = spawnScript(
          SIGNAL_REVIEWERS_SCRIPT,
          ['--run', '--session-dir', lab.session, '--round', '1', '--prompt-file', promptFile],
          { ...signalEnv(lab, limit, opts), ...AGY_OFF },
          lab.caller
        );
        await waitUntil('reviewers running', () =>
          ['claude', 'omx'].every((n) => existsSync(join(lab.obs, `ready-${n}`)))
        );
      } else {
        const anon = join(lab.session, 'anon', 'round-1.json');
        await mkdir(dirname(anon), { recursive: true });
        await writeFile(anon, JSON.stringify({ round: 1, topic: 't', reviewers: [] }));
        run = spawnScript(
          SIGNAL_JUDGE_SCRIPT,
          [
            '--run',
            '--anon-file',
            anon,
            '--out-file',
            join(lab.session, 'verdict', 'round-1.json'),
            '--round',
            '1',
          ],
          { ...signalEnv(lab, limit, opts), ...AGY_OFF },
          lab.caller
        );
        await waitUntil('judge running', () => existsSync(join(lab.obs, 'ready-claude')));
      }
      const reg = readdirSync(lab.tmp).find((n) => n.startsWith('agora-reg.'));
      expect(reg).toBeDefined();
      await writeFile(planted, 'x');
      await writeFile(join(lab.tmp, reg ?? '', 'a.keep'), `tmp ${keep}\n`);
      await writeFile(join(lab.tmp, reg ?? '', 'a.shape'), `tmp ${planted}\n`);

      run.child.kill('SIGTERM');
      const result = await run.done;

      expect(result.exitCode).toBe(143);
      expect(existsSync(keep)).toBe(true);
      expect(readFileSync(keep, 'utf-8')).toBe('precious');
      expect(existsSync(planted)).toBe(false);
      expect(await pgrepUntilGone(sleepArgv(marker), 10_000)).toBe('');
    } finally {
      await killOwnProcesses(lab, marker, limit);
      await rm(lab.base, { recursive: true, force: true });
    }
  }

  for (const script of ['reviewers', 'judge'] as const) {
    it(`${script}.sh: a non-mktemp tmp entry is refused, a tmp.* entry is removed, exit stays 143`, async () => {
      await sweepCase(script);
    }, 90_000);
  }
});

describe.concurrent('#2020 item 6: normal runs are unchanged and leave no registry behind', () => {
  it('reviewers.sh: a completed round exits 0, writes the raw files and leaves TMPDIR empty', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, {
        claude: OK_STUB,
        omx: OK_STUB,
        agy: AGY_OK_STUB,
        mktemp: MKTEMP_IN_TMPDIR_SHIM,
      });
      const result = await runScript(
        SIGNAL_REVIEWERS_SCRIPT,
        [
          '--run',
          '--session-dir',
          lab.session,
          '--round',
          '1',
          '--prompt-file',
          await promptIn(lab),
        ],
        '',
        {
          PATH: `${lab.bin}:${process.env.PATH}`,
          AGORA_OMX_BIN: join(lab.bin, 'omx'),
          TMPDIR: lab.tmp,
          ...AGY_ON,
        },
        lab.caller
      );
      expect(result.exitCode).toBe(0);
      for (const n of ['claude', 'omx', 'agy']) {
        expect(existsSync(rawFile(lab, n))).toBe(true);
      }
      expect(readdirSync(lab.tmp)).toEqual([]);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('reviewers.sh: a failed round keeps exit 3 through the EXIT trap and leaves TMPDIR empty', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', omx: 'exit 1', mktemp: MKTEMP_IN_TMPDIR_SHIM });
      const result = await runScript(
        SIGNAL_REVIEWERS_SCRIPT,
        [
          '--run',
          '--session-dir',
          lab.session,
          '--round',
          '1',
          '--prompt-file',
          await promptIn(lab),
        ],
        '',
        {
          PATH: `${lab.bin}:${process.env.PATH}`,
          AGORA_OMX_BIN: join(lab.bin, 'omx'),
          TMPDIR: lab.tmp,
        },
        lab.caller
      );
      expect(result.exitCode).toBe(3);
      expect(readdirSync(lab.tmp)).toEqual([]);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('judge.sh: a completed run exits 0 with the verdict and leaves TMPDIR empty', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: CLAUDE_VERDICT_STUB, mktemp: MKTEMP_IN_TMPDIR_SHIM });
      const { result, out } = await runLabJudge(lab, 1, {});
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(readFileSync(out, 'utf-8')).judge).toBe('claude:claude-opus-5-5');
      expect(readdirSync(lab.tmp)).toEqual([]);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('judge.sh: every slot failing keeps exit 4 through the EXIT trap and leaves TMPDIR empty', async () => {
    const lab = await makeAgyLab();
    try {
      await labBin(lab, { claude: 'exit 1', mktemp: MKTEMP_IN_TMPDIR_SHIM });
      const { result } = await runLabJudge(lab, 1, { ...AGY_OFF });
      expect(result.exitCode).toBe(4);
      expect(readdirSync(lab.tmp)).toEqual([]);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);

  it('--help and --model-for-round install no trap and create no registry', async () => {
    const lab = await makeAgyLab();
    try {
      const help = await runScript(SIGNAL_REVIEWERS_SCRIPT, ['--help'], '', { TMPDIR: lab.tmp });
      const helpJudge = await runScript(SIGNAL_JUDGE_SCRIPT, ['--help'], '', { TMPDIR: lab.tmp });
      const rotation = await runScript(SIGNAL_JUDGE_SCRIPT, ['--model-for-round', '1'], '', {
        TMPDIR: lab.tmp,
      });
      expect([help.exitCode, helpJudge.exitCode, rotation.exitCode]).toEqual([0, 0, 0]);
      expect(readdirSync(lab.tmp)).toEqual([]);
    } finally {
      await rm(lab.base, { recursive: true, force: true });
    }
  }, 60_000);
});

/** Write the reviewers prompt file into the lab and return its path. */
async function promptIn(lab: AgyLab): Promise<string> {
  const promptFile = join(lab.obs, 'prompt.txt');
  await writeFile(promptFile, 'PROMPT_TEXT');
  return promptFile;
}
