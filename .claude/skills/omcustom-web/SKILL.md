---
name: omcustom:web
description: Control and inspect the built-in Web UI (packages/serve) — start, stop, status, open
scope: harness
argument-hint: "[start|stop|status|open]"
user-invocable: true
---

# Web UI Control

Interactive control for the built-in Web UI server (packages/serve).

## Arguments

| Argument | Action |
|----------|--------|
| `status` (default) | Show server status (state, URL) |
| `start` | Start the Web UI server in background |
| `stop` | Stop the running Web UI server |
| `open` | Open the Web UI in the default browser |

## Where this works

The npm package of oh-my-customcode does not contain the server (`packages/serve`). In a project that uses the installed package, `omcustom web start` ends with exit code 1 and says that the server files were not found. Trying again does not help.

The Web UI starts only in the oh-my-customcode source repository, after `( cd packages/serve && bun run build )`.

The server listens on `127.0.0.1` only and answers only requests for its own address. It has no login: another account of the same computer can reach the port. Say so when the user works on a shared computer.

## Workflow

### Step 1: Check Server Status

```bash
omcustom web status
```

The CLI asks the server on the recorded port whether it is the one that was started. Do not test or delete `~/.omcustom-serve.pid` yourself, and do not print it: it holds the secret that stops the server.

| Answer | Meaning |
|--------|---------|
| Running, with an address | The server answers there |
| Starting | A start is in progress; there is no address yet. Ask again in a moment |
| Does not confirm, with a PID | The server hangs, the PID is another program by now, or an older version wrote the record. Show the user the message and its command. Never end that process yourself |
| Record damaged or unreadable | The CLI cannot tell whether a server runs. Show the user the message |
| Not running | Nothing is recorded, or the recorded process is gone |

`status`, `stop` and `open` know only a server in the background. One that was started with `--foreground` is not recorded: it ends with Ctrl+C in its own terminal.

### Step 2: Display Status

```
Web UI Control
─────────────
Status: ● Running
URL:    http://127.0.0.1:{PORT}
```

or

```
Web UI Control
─────────────
Status: ○ Stopped
```

For any other answer, show the text of the CLI instead.

### Step 3: Execute Subcommand

| Subcommand | Action |
|------------|--------|
| `status` | Display status from Step 2, then exit |
| `start` | If stopped → run `omcustom web start` via Bash. If running → show URL |
| `stop` | If running → run `omcustom web stop` via Bash. If stopped → inform user |
| `open` | If running → run `omcustom web open` via Bash. If stopped → ask to start first |

`omcustom web stop` asks the server to end and waits until it is gone, up to 15 seconds. It never ends a process itself. Exit code 1 means that a server may still run. The message names the process if one is known. While a start is in progress there is none yet: run `omcustom web stop` again when Step 1 shows an address.

### Step 4: Read the Result of a Start

`omcustom web start` waits until its own server answers, up to 20 seconds.

| Result | Exit code | What to do |
|--------|-----------|------------|
| Started, with an address | 0 | Show the address |
| Already running, with an address | 0 | Show that address; it can have another port than the requested one |
| Another start is in progress | 0 | Run Step 1 again in a moment |
| Server files not found | 1 | See "Where this works" |
| Port in use | 1 | Find the program with the command below, then suggest the `--port` option |
| Server ended, or no answer in time | 1 | Show the message. It contains the last lines of the server's output, and the log file if there is one. After a change in `packages/serve`, build again |
| A new server could not be ended | 1 | The start failed and left a process behind. Show the user the message and its command |
| A recorded server does not confirm | 1 | As in Step 1 |

This command shows which program listens on the port. Clients that are connected to the port do not count:

```bash
PORT="{port}"   # the port that the message names
if ! command -v lsof >/dev/null; then
  echo "lsof is not installed: cannot tell who uses port $PORT"
else
  found=$(lsof -nP -iTCP:"$PORT" -sTCP:LISTEN 2>&1); rc=$?
  if [ -n "$found" ]; then
    echo "$found"
  elif [ "$rc" -eq 1 ]; then
    echo "lsof shows no listener on port $PORT (programs of other users can be hidden)"
  else
    echo "lsof failed with exit code $rc"
  fi
fi
```

## No Argument Behavior

When called without arguments (`/omcustom:web`):
1. Show status
2. If stopped, suggest: "Run `/omcustom:web start` to start the server"
3. If running, suggest: "Run `/omcustom:web open` to open in browser"
