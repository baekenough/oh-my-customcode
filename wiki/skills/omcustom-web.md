---
title: Omcustom Web
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/omcustom-web/SKILL.md
related:
  - [[status]]
  - [[monitoring-setup]]
---

# Omcustom Web

Control and inspect the built-in oh-my-customcode Web UI server (`packages/serve`).

## Overview

`/omcustom:web` runs `omcustom web status` (default), `start`, `stop` and `open`. The server exists only in the oh-my-customcode source repository, after `( cd packages/serve && bun run build )`; the npm package does not contain it, so `start` there exits 1 with "server files not found". It listens on `127.0.0.1` only and has no login, so another account of a shared computer can reach the port.

The CLI alone decides what runs: it asks the server on the recorded port whether it is the one that was started. The skill never tests, deletes or prints the one state file `~/.omcustom-serve.pid`, which holds the secret that stops the server. Answers are running, starting, "does not confirm" (with a PID), record damaged, or not running; no process is ever ended or signalled. A `--foreground` server is not recorded, so `status`, `stop` and `open` do not know it (Ctrl+C ends it).

`start` waits up to 20 seconds for its own server; exit 0 covers started, already running and another start in progress. `stop` asks the server to end and waits up to 15 seconds; exit 1 means a server may still run. The log is `~/.omcustom-serve.log`. The server is configured through its own `OMCUSTOM_WEB_` variables, and inherited ones with that prefix are dropped (`src/cli/serve.ts`).

## Key Details

- **Scope**: package
- **User-invocable**: yes
- **Command**: `/omcustom:web`
- **Effort**: not specified

## Relationships

- **Used by agents**: orchestrator
- **Related skills**: [[status]], [[monitoring-setup]]
- **See also**: `packages/serve`

## Sources

- `.claude/skills/omcustom-web/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52): rewritten for `omcustom web` subcommands, the source-repository limit and the CLI-owned state check.
- Content-drift resync 2026-12-31 (v2.0.52, after review): stop by a secret over 127.0.0.1 with no signal, one state file, "starting" and foreground servers.
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): scope is `package`.
