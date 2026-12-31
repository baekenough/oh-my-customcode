/**
 * #2115: two defects that only showed on the Ubuntu 26.04 runner.
 *
 * 1. uutils `mkdir` checks the path, calls mkdir(2), and then accepts "exists" when the path is a
 *    directory, so concurrent callers all get exit 0. Hooks that claim a one-shot marker therefore
 *    use `claim_dir` (mkdir(2) through perl) instead of the exit status of `mkdir`.
 * 2. gawk prints a warning on stderr for `\"` inside a regexp literal.
 *
 * macOS and GNU `mkdir` are atomic, so the race tests also run with a `mkdir` on PATH that always
 * accepts an existing directory: a claim that goes back to `mkdir` fails there too.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..', '..', '..');
const TREES = ['.claude', 'templates/.claude'];
const CLAIM_HOOKS = [
  'agent-teams-advisor.sh',
  'context-budget-advisor.sh',
  'context-pack-injector.sh',
  'destructive-git-guard.sh',
  'git-delegation-guard.sh',
  'omcustom-auto-update.sh',
  'plugin-cache-check.sh',
  'repeated-failure-advisor.sh',
  'session-env-check.sh',
];
const BLOCK = /^# BEGIN omcustom-claim-dir\n[\s\S]*?^# END omcustom-claim-dir$/m;
const BASH = Bun.which('bash') ?? '/bin/bash';

function hookPath(tree: string, name: string): string {
  return join(ROOT, tree, 'hooks', 'scripts', name);
}

function claimBlock(tree: string, name: string): string {
  return BLOCK.exec(readFileSync(hookPath(tree, name), 'utf-8'))?.[0] ?? '';
}

// `if mkdir`, `&& mkdir`, `mkdir ... || exit|return` are claims; `mkdir -p` and `|| true` are not.
const MKDIR_CLAIM =
  /(?:\bif\s+(?:!\s+)?|&&\s*)\{?\s*(?:command\s+)?mkdir\s+(?!-p)|\bmkdir\s+(?!-p)[^\n|]*\|\|\s*(?:exit|return)\b/;

function mkdirClaims(tree: string, name: string): string[] {
  return readFileSync(hookPath(tree, name), 'utf-8')
    .replace(BLOCK, '')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#') && MKDIR_CLAIM.test(line))
    .map((line) => `${tree}/${name}: ${line.trim()}`);
}

let box = '';
beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), 'omc-claims-'));
});
afterEach(() => {
  rmSync(box, { recursive: true, force: true });
});

/** PATH directory whose `mkdir` reports success whenever the target directory exists afterwards. */
function lenientMkdirBin(): string {
  const bin = join(box, 'lenient-bin');
  mkdirSync(bin);
  const real = Bun.which('mkdir') ?? '/bin/mkdir';
  const shim = join(bin, 'mkdir');
  writeFileSync(
    shim,
    `#!/bin/sh\n'${real}' "$@" 2>/dev/null && exit 0\nfor last; do :; done\n[ -d "$last" ]\n`
  );
  chmodSync(shim, 0o755);
  return bin;
}

describe('#2115 marker claims do not trust the exit status of mkdir', () => {
  it('keeps one identical claim_dir block in every claiming hook and its template', () => {
    const first = claimBlock('.claude', CLAIM_HOOKS[0] ?? '');
    expect(first).toContain('claim_dir() {');
    for (const tree of TREES) {
      for (const name of CLAIM_HOOKS) {
        expect(`${tree}/${name}\n${claimBlock(tree, name)}`).toBe(`${tree}/${name}\n${first}`);
        const rest = readFileSync(hookPath(tree, name), 'utf-8').replace(BLOCK, '');
        expect(rest).toContain('claim_dir "');
      }
    }
  });

  it('no hook script decides anything by the exit status of mkdir', () => {
    const offenders = TREES.flatMap((tree) =>
      readdirSync(join(ROOT, tree, 'hooks', 'scripts'))
        .filter((name) => name.endsWith('.sh'))
        .flatMap((name) => mkdirClaims(tree, name))
    );
    expect(offenders).toEqual([]);
  });

  const ROUNDS = 40;
  const CONTENDERS = 8;
  for (const kind of ['system', 'lenient']) {
    it(`claim_dir has exactly one winner per marker (${kind} mkdir on PATH)`, () => {
      const work = join(box, 'race');
      mkdirSync(work);
      const harness = join(box, 'race.sh');
      writeFileSync(
        harness,
        [
          'set -u',
          claimBlock('.claude', 'context-pack-injector.sh'),
          'd=$1; rounds=$2; n=$3; r=0',
          'mkfifo "$d/go" && exec 9<>"$d/go" || exit 1',
          'while [ "$r" -lt "$rounds" ]; do',
          '  r=$((r + 1)); j=0',
          '  while [ "$j" -lt "$n" ]; do',
          '    j=$((j + 1))',
          '    ( read -r -n1 -u9; claim_dir "$d/m$r" && echo "$r" >>"$d/wins" ) &',
          '  done',
          '  printf "%0*d" "$n" 0 >&9',
          '  wait',
          'done',
        ].join('\n')
      );
      const PATH =
        kind === 'lenient' ? `${lenientMkdirBin()}:${process.env.PATH}` : (process.env.PATH ?? '');
      const r = Bun.spawnSync([BASH, harness, work, String(ROUNDS), String(CONTENDERS)], {
        env: { ...process.env, PATH },
        timeout: 60_000,
      });
      expect(r.stderr.toString()).toBe('');
      expect(r.exitCode).toBe(0);
      const wins = readFileSync(join(work, 'wins'), 'utf-8').trim().split('\n').map(Number);
      expect(wins.sort((a, b) => a - b)).toEqual(Array.from({ length: ROUNDS }, (_, i) => i + 1));
    }, 60_000);
  }

  it('claim_dir falls back to mkdir where perl is absent and still refuses a second claim', () => {
    const bin = join(box, 'no-perl');
    mkdirSync(bin);
    symlinkSync(Bun.which('mkdir') ?? '/bin/mkdir', join(bin, 'mkdir'));
    const script = `${claimBlock('.claude', 'context-pack-injector.sh')}
claim_dir "$1"; echo "first=$?"; claim_dir "$1"; echo "second=$?"`;
    const r = Bun.spawnSync([BASH, '-c', script, 'claim', join(box, 'marker')], {
      env: { PATH: bin },
    });
    expect(r.stdout.toString()).toBe('first=0\nsecond=1\n');
    expect(r.stderr.toString()).toBe('');
  });

  it('context-pack-injector injects once per session under repeated concurrent calls', async () => {
    const project = join(box, 'project');
    mkdirSync(join(project, '.claude', 'contexts'), { recursive: true });
    writeFileSync(join(project, '.claude', 'contexts', 'delegation.md'), 'body\n');
    const env: Record<string, string | undefined> = {
      ...process.env,
      PATH: `${lenientMkdirBin()}:${process.env.PATH}`,
      TMPDIR: box,
      CLAUDE_PROJECT_DIR: project,
    };
    delete env.OMCUSTOM_CONTEXT_PACKS;
    const injected: number[] = [];
    for (let round = 0; round < 12; round++) {
      const stdin = new TextEncoder().encode(
        JSON.stringify({ session_id: `race-${round}`, tool_name: 'Agent', tool_input: {} })
      );
      const procs = Array.from({ length: 6 }, () =>
        Bun.spawn([BASH, hookPath('.claude', 'context-pack-injector.sh'), 'delegation'], {
          stdin,
          stdout: 'pipe',
          stderr: 'pipe',
          env,
        })
      );
      const outs = await Promise.all(procs.map((p) => new Response(p.stdout).text()));
      await Promise.all(procs.map((p) => p.exited));
      injected.push(outs.filter((o) => o.trim() !== '').length);
    }
    expect(injected).toEqual(Array.from({ length: 12 }, () => 1));
  }, 60_000);
});

const GAWK = Bun.which('gawk');

describe.skipIf(GAWK === null)(
  '#2115 git-delegation-guard.sh under gawk (skipped where gawk is not installed)',
  () => {
    for (const tree of TREES) {
      it(`writes nothing to stderr and still strips quoted git options (${tree})`, () => {
        const bin = join(box, 'gawk-bin');
        mkdirSync(bin);
        symlinkSync(GAWK ?? '', join(bin, 'awk'));
        for (const prompt of [
          'please run git -C "/tmp/a b" commit now',
          "please run git -c 'user.name=a b' commit now",
        ]) {
          const r = Bun.spawnSync([BASH, hookPath(tree, 'git-delegation-guard.sh')], {
            stdin: new TextEncoder().encode(
              JSON.stringify({
                tool_name: 'Agent',
                tool_input: { subagent_type: 'general-purpose', prompt },
              })
            ),
            env: {
              ...process.env,
              PATH: `${bin}:${process.env.PATH}`,
              OMCUSTOM_STATE_DIR: box,
              CLAUDE_PROJECT_DIR: ROOT,
            },
          });
          expect(r.stderr.toString()).toBe('');
          expect(r.exitCode).toBe(0);
          expect(r.stdout.toString()).toContain('git commit');
        }
      });
    }
  }
);
