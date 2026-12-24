// Raise bun's per-test default timeout (5 s) to 30 s for the whole suite.
// Why: subprocess-heavy tests under `bun test --parallel` measured 3.7-5.2 s vs the 5 s default.
// bun 1.4.2 ignores a bunfig `[test] timeout` key, so a preload is how repo config sets the default.
// Measured limit: in serial `bun test` this default applies only to the first test file;
// explicit per-test timeouts (e.g. SLOW_TEST_MS) still override it in both modes.
// CLI `--timeout` does reach --parallel workers (probed on macOS: 2026-12-22 with bun 1.4.2 and
// 1.4.5, 2026-12-24 with 1.4.2). The preload stays because it also covers a bare
// `bun test --parallel` with no flag. The bunfig key was re-probed on 2026-12-22 and is still
// ignored by 1.4.2 and 1.4.5; serial mode still covered only the first file.
import { beforeAll, setDefaultTimeout } from 'bun:test';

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
