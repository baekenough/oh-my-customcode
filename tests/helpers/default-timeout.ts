// Raise bun's per-test default timeout (5 s) to 30 s for the whole suite.
// Why: subprocess-heavy tests under `bun test --parallel` measured 3.7-5.2 s vs the 5 s default.
// bun 1.4.2 ignores a bunfig `[test] timeout` key and does not forward CLI `--timeout` to
// --parallel workers, so a preload is the only repo-wide mechanism.
// Measured limit: in serial `bun test` this default applies only to the first test file;
// explicit per-test timeouts (e.g. SLOW_TEST_MS) still override it in both modes.
// Re-probed 2026-12-22 (macOS, bun 1.4.2 and 1.4.5): the bunfig key is still ignored and serial mode
// still covers only the first file, but CLI `--timeout` did reach --parallel workers on both. The
// preload stays because it also covers a bare `bun test --parallel` with no flag.
import { setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30_000);
