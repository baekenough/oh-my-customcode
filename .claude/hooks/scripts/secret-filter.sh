#!/bin/bash
# Secret Output Filter Hook — tell the model when tool output looks like it holds a secret
# Trigger: PostToolUse on Bash, Read, Grep
# Protocol: stdin JSON -> scan -> stdout is ONE JSON object (hookSpecificOutput.additionalContext)
#   when something was found, else nothing. stderr repeats the kinds, but at exit 0 nobody sees it.
# Always exits 0. It only tells: the tool has already run, so nothing here hides or blocks output.
#
# The report names the kind, the field and the line of the first hit, never the value or the text
# around it. The search runs inside one jq program, so a found value never becomes an argument or a
# file.

set -euo pipefail

# Dependency check: without jq read stdin to its end (else its writer gets a broken pipe) and stop
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

input=$(cat)

# Non-object stdin guard (#1650 B). PostToolUse stdin is always an object; a
# bare-string stdin is rejected by design, not because it is known to be empty.
printf '%s' "$input" | jq -e 'type=="object"' >/dev/null 2>&1 || exit 0

# PostToolUse carries the result under `tool_response`, NOT `tool_output` (measured at v1.1.62: every
# record had the former, none the latter). Text-bearing fields, by tool; the matcher is
# Bash|Read|Grep, the other rows keep a wider matcher from bringing back a blind spot:
#   Bash         .tool_response.stdout / .stderr
#   Read         .tool_response.file.content
#   Grep, Write  .tool_response.content
#   Agent        .tool_response.prompt / .output
#   MCP          .tool_response (string) or .tool_response.content[].text
# `.tool_output` (string, or its .output) stays as a fallback for events with the older shape.
#
# Every kind has a literal part that is looked for first. Most output has none of them, and then no
# regular expression runs. jq reads the text to its end; `grep -q` in a pipe left early, and with
# pipefail a hit at the start of long output counted as a miss.
#
# Output: line 1 the JSON object, then one line per kind for stderr. Nothing when nothing was found.
report=$(printf '%s\n' "$input" | jq -r '
  def fields:
    (.tool_response? | strings | {at: "result", text: .}),
    (.tool_response?.stdout? | strings | {at: "stdout", text: .}),
    (.tool_response?.stderr? | strings | {at: "stderr", text: .}),
    (.tool_response?.content? | strings | {at: "content", text: .}),
    (.tool_response?.content? | arrays | map(.text? | strings) | join("\n")
      | {at: "content", text: .}),
    (.tool_response?.file? | objects
      | {at: "file", text: (.content | strings), from: ((.startLine | numbers) // 1)}),
    (.tool_response?.prompt? | strings | {at: "prompt", text: .}),
    (.tool_response?.output? | strings | {at: "output", text: .}),
    (.tool_output? | strings | {at: "output", text: .}),
    (.tool_output?.output? | strings | {at: "output", text: .});
  def kinds:
    ["AWS Access Key", "AKIA", "AKIA[0-9A-Z]{16}"],
    # Not after a vowel: "task-", "disk-", "risk-" or "desk-" before a long id is no key. A key with
    # hyphens must have a known prefix and what no slug, class or branch name has: 80 mixed characters
    # (Anthropic), 64 hexadecimal digits (OpenRouter) or the fixed text in the middle (OpenAI).
    ["API key (sk-*)", "sk-", "(?<![aeiou])sk-(?:[a-zA-Z0-9]{32,}"
      + "|ant-[a-z]{3,8}[0-9]{2}-(?=[a-zA-Z0-9_-]*[0-9])(?=[a-zA-Z0-9_-]*[A-Z])[a-zA-Z0-9_-]{80,}"
      + "|or-v1-[0-9a-f]{64}"
      + "|(?:proj|svcacct|service|admin)-[a-zA-Z0-9_-]{20,}T3BlbkFJ[a-zA-Z0-9_-]{20,})"],
    ["GitHub PAT", "ghp_", "ghp_[a-zA-Z0-9]{36}"],
    # A label of words only: the pattern BEGIN.*PRIVATE KEY in source text is no key.
    ["private key", "PRIVATE KEY-----", "-----BEGIN ([A-Z0-9]+ )*PRIVATE KEY-----"],
    ["Bearer token", "Bearer ", "Bearer [a-zA-Z0-9._-]{20,}"],
    ["GitHub OAuth token", "gho_", "gho_[a-zA-Z0-9]{36}"],
    ["GitHub Fine-Grained PAT", "github_pat_", "github_pat_[a-zA-Z0-9]{22}_[a-zA-Z0-9]{59}"],
    ["GitHub Actions token", "ghs_", "ghs_[a-zA-Z0-9]{36}"],
    ["npm token", "npm_", "npm_[a-zA-Z0-9]{36}"],
    ["Slack token", "xox", "xox[bsarp]-[a-zA-Z0-9-]{10,}"],
    ["Docker Hub PAT", "dckr_pat_", "dckr_pat_[a-zA-Z0-9_-]{20,}"];

  ((.tool_name? | strings | select(. != "")) // "unknown") as $tool
  | [fields] as $fields
  | [ kinds as [$kind, $literal, $re]
      | $fields[]
      | select(.text | index($literal))
      | . as $f
      | first(.text | match($re))
      # The dot keeps an empty text before the hit from counting as no line at all.
      | ("." + $f.text[0:.offset] | split("\n") | length) as $line
      | {kind: $kind, place: "\($f.at), line \(($f.from // 1) + $line - 1)"} ]
  | select(length > 0)
  | ({hookSpecificOutput: {
        hookEventName: "PostToolUse",
        additionalContext: ("[Secret-Filter] The \($tool) output may contain secrets: "
          + (map("\(.kind) (\(.place))") | join("; "))
          + ". The values are left out here on purpose. Do not repeat, commit or send them; tell the user the kind and the place. Text that only looks like a key (an example, a test) needs nothing.")
      }} | tojson),
    (map(.kind) | unique[] | "[Security] Potential \(.) detected in \($tool) output")
' 2>/dev/null) || report=""

if [ -z "$report" ]; then
  exit 0
fi

printf '%s\n' "${report#*$'\n'}" >&2
echo "[Security] Review output carefully — do NOT commit or expose secrets" >&2
printf '%s\n' "${report%%$'\n'*}"
exit 0
