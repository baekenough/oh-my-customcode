import { afterAll } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Call once at file scope. Only the script is shared: each invocation gets its
 * state from STUB_LAB. Keep real files for path checks and mutable executables
 * (in particular, chmod would follow a symlink even on a read-only target).
 */
export function useSharedStubs() {
  const targets = new Map<string, string>();
  let dir = '';

  // bun test can skip process exit handlers. Register teardown in the calling suite.
  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    targets.clear();
    dir = '';
  });

  return (path: string, script: string): string => {
    let target = targets.get(script);
    if (!target) {
      dir ||= mkdtempSync(join(tmpdir(), 'herdr-stubs-'));
      target = join(dir, String(targets.size));
      writeFileSync(target, script, { flag: 'wx', mode: 0o555 });
      chmodSync(target, 0o555); // Preserve read and execute bits even under a restrictive umask.
      targets.set(script, target);
    }
    symlinkSync(target, path);
    return path;
  };
}
