/** Who calls the package as a library loads no translations: the errors are in English then. */

import { expect, it } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

it('says in English what stops it, with the kind of the error', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-library-')));
  try {
    const [locked, interrupted] = [join(root, 'locked'), join(root, 'interrupted')];
    for (const dir of [locked, interrupted]) await mkdir(dir);
    const record = {
      schemaVersion: 1,
      runId: '11111111-1111-4111-8111-111111111111',
      pid: 1,
      host: `not-${hostname()}`,
      space: '',
      processStart: '',
      startedAt: '2026-01-01T00:00:00.000Z',
      command: 'init',
    };
    await writeFile(join(locked, '.omcustom-lock'), JSON.stringify(record));
    await writeFile(join(interrupted, '.omcustom-init-unfinished.json'), '{}');

    const child = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, '../../fixtures/library-call.ts'),
        locked,
        interrupted,
      ],
      { env: { ...process.env, LANG: 'ko_KR.UTF-8', HOME: root }, stdout: 'pipe', stderr: 'pipe' }
    );
    const [out, err] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    expect(await child.exited, err).toBe(0);
    const [updated, applied, stopped] = JSON.parse(out.trim().split('\n').at(-1) ?? '');

    const stuck = `The lock of ${locked} cannot be released automatically (`;
    expect(updated).toStartWith(stuck);
    expect(applied).toStartWith(`ProjectBusyError: ${stuck}`);
    expect(stopped).toStartWith(`InterruptedInitError: An init was interrupted in ${interrupted}.`);
    expect(stopped).toContain(`'cd ${interrupted} && omcustom init'`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
