// Raise bun's per-test default timeout (5 s) to 30 s for the whole suite.
// Why: subprocess-heavy tests under `bun test --parallel` measured 3.7-5.2 s vs the 5 s default.
// bun 1.4.2 ignores a bunfig `[test] timeout` key and does not forward CLI `--timeout` to
// --parallel workers, so a preload is the only repo-wide mechanism.
// Measured limit: in serial `bun test` this default applies only to the first test file;
// explicit per-test timeouts (e.g. SLOW_TEST_MS) still override it in both modes.
import { setDefaultTimeout } from 'bun:test';

setDefaultTimeout(30_000);
