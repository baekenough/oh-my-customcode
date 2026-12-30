/**
 * The first UTF-8 locale that bash takes without a word: en_US.UTF-8 where it is installed, else any
 * other from the usual names and `locale -a`. The probe sets it, leaves it for C inside a function
 * (bash warns again on the way back) and starts a child bash. Undefined when none passes.
 */
export function silentUtf8Locale(): string | undefined {
  const installed = Bun.spawnSync(['locale', '-a'], { stdout: 'pipe', stderr: 'ignore' })
    .stdout.toString()
    .split('\n')
    .filter((name) => /utf-?8$/i.test(name));
  const names = ['en_US.UTF-8', 'en_US.utf8', 'C.UTF-8', 'C.utf8', ...installed];
  return names.find((name) => {
    const probe = 'export LC_ALL="$1"; f() { local LC_ALL=C; :; }; f; bash -c :';
    const p = Bun.spawnSync(['bash', '-c', probe, '_', name], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' },
    });
    return p.exitCode === 0 && p.stderr.toString() === '';
  });
}
