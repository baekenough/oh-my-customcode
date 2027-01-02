// Raise bun's per-test default timeout (5 s) to 30 s for the whole suite.
// Why: subprocess-heavy tests under `bun test --parallel` measured 3.7-5.2 s vs the 5 s default.
// Which setting reaches which test files (measured 2026-12-25 with three files and a 1 s limit; bun
// 1.4.2 on macOS and bun 1.4.5 on Linux gave the same result):
//   bunfig `[test] timeout`  none, serial or --parallel; so a preload is how repo config sets it
//   this preload             serial: only the first file; --parallel: every file
//   CLI `--timeout`          every file, serial or --parallel, except where this preload applies
// An explicit per-test timeout (e.g. SLOW_TEST_MS) overrides all of them.
import { afterAll, beforeAll, setDefaultTimeout } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

setDefaultTimeout(30_000);

// Work around a bun defect: a `node:child_process` child spawned by the first async test of a file
// can lose its 'exit' and 'close' events when the machine is busy (exitCode is set, the promise that
// waits for 'close' never settles), so the test hangs until its timeout. Seen with --isolate and
// --parallel on macOS, bun 1.4.2 and 1.4.5: 1-15 of 40 minimal files under CPU load; 0 of 40 with this
// hook, and 0 of 40 on bun 1.5.0 without it (2026-12-24). One turn of the event loop before the
// first test avoids it; process.nextTick or a top-level await here does not. The preload runs once
// per file in those modes, so this covers every file. Remove it once CI and local bun are >= 1.5.0.
beforeAll(async () => {
  await Bun.sleep(1);
});

// Give the tests a HOME of their own, so that none writes into the HOME of the user.
// A bare `bun test` leaves a gap: os.homedir() and Bun.spawn without `env` keep the HOME that the
// process started with (bun 1.4.5). Only .husky/pre-commit and CI close it: they start bun with
// another HOME and name that folder in OMCUSTOM_TEST_HOME.
const home = mkdtempSync(join(process.env.OMCUSTOM_TEST_HOME || tmpdir(), 'omcustom-test-home-'));
process.env.HOME = home;
afterAll(() => rmSync(home, { recursive: true, force: true }));
