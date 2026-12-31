---
name: homework
description: On explicit /homework, analyze current/linked sessions, extract mistakes (찐빠), report via omcustom-feedback (confirm gate). Auto-activation OPT-IN.
scope: harness
user-invocable: true
argument-hint: "[--dry-run] [--days <n>] [--severity <critical|high|medium|low>]"
version: 0.2.0
effort: medium
---

# Homework — Session Mistake Extractor

On session cleanup ("세션 정리") or `/homework` invocation, analyze the current and linked previous sessions to extract 찐빠 (mistakes: rule violations, scope-creep, hallucinations, premature hypotheses, missed conventions, etc.), then report findings via `omcustom-feedback` with a mandatory user confirmation gate.

This skill is the dedicated entry point for R011's model-drafted retrospective (「Session-End Self-Check (MANDATORY)」 item 2). It formalizes the retrospective workflow that produced issue #1266.

## Usage

```
/homework                          # Analyze current session, report findings
/homework --dry-run                # Analyze only, no omcustom-feedback invocation
/homework --days 3                 # Include linked sessions from last N days
/homework --severity high          # Filter to critical/high findings only
```

## Trigger Detection

**Default: OFF for auto-activation.** This skill does NOT auto-run on session cleanup or session-end signals unless explicitly enabled. The default is `false` — silence is a non-trigger.

Activate ONLY when:
- **Explicit `/homework` invocation** (always runs)
- **Explicit opt-in**: the user/project has explicitly directed homework to run on session cleanup — e.g., a CLAUDE.md directive such as "run homework on every session cleanup", or a settings flag. A one-off explicit request ("회고 돌려줘", "homework 실행") also counts.

If no explicit opt-in exists, treat session-cleanup / session-end phrases ("세션 정리", "숙제", "회고", "끝", "종료", "마무리", "done", "wrap up", "session cleanup", "end session") as **NON-triggers** — do NOT auto-run. You MAY briefly remind the user that `/homework` is available, then proceed with normal session-end handling.

When auto-activation IS explicitly enabled and fires as a session-end signal, this skill runs BEFORE sys-memory-keeper's MEMORY.md update (R011 session-end self-check order: homework → memory save).

## Workflow

### Phase 1: Trigger Parsing

Parse arguments:
- `--dry-run`: analyze only, skip Phase 5 (omcustom-feedback invocation)
- `--days <n>`: extend linked-session search to last N days (default: 0 = current session only)
- `--severity <level>`: filter output to this severity and above (default: all)

### Phase 2: Session Gathering

#### 2a. Current Session Transcript

Find the transcript of this conversation first. Its file name is the session ID; the newest file of the project can belong to another conversation:
```bash
[ -n "${CLAUDE_CODE_SESSION_ID:-}" ] || { echo 'no session ID in this shell' >&2; exit 1; }
find ~/.claude/projects -mindepth 2 -maxdepth 2 -name "$CLAUDE_CODE_SESSION_ID.jsonl"
```
If this prints no path, do not take another file: use sources 2 and 4, and say in the retrospective that the transcript was not found.

Attempt deterministic transcript extraction. Preferred sources (in order):

1. **advisor 판정 재사용 계수 스크립트 (1순위, #1683 #2)** — 트랜스크립트 경로를 알 수 있으면 먼저 실행합니다:
   ```bash
   SESSION='<session ID>'
   bash .claude/skills/homework/scripts/count-r007-r008.sh \
     "$(find ~/.claude/projects -mindepth 2 -maxdepth 2 -name "$SESSION.jsonl")" --json
   ```
   이 스크립트는 `.claude/hooks/scripts/r007-r008-drift-advisor.sh`를 턴 단위로 호출해 R007 헤더 누락·R008 접두사 누락 건수를 **훅과 동일한 판정식**으로 셉니다. 자체 정규식으로 재구현하지 않습니다 — v1.1.64 세션에서 자가 계수가 3회 연속 방법 오류(레코드 분리 미인지, 병합 키 불일치, 중첩 중복 계상)로 실패한 것이 기원이며, R020 「자가 계수는 advisor 판정식을 재현한다」가 규범입니다. 스크립트가 없거나 실패하면 아래 소스로 내려가되, 회고에 "advisor 재사용 계수 미수행"을 명시합니다.

   `--json` 출력에는 `tool_use_after_tool_result_no_text` 키도 있습니다(`.claude/skills/homework/scripts/count-r007-r008.sh`의 별도 인접 계수: tool_result 블록을 포함한 user 레코드가 연 assistant 구간에서 첫 text/tool_use 블록이 tool_use인 구간의 수. 이 판정에서 text 블록은 `.text`가 공백이 아닌 문자를 하나 이상 포함한 문자열일 때만 text로 셉니다 — 스크립트 조건은 `(.text? // "") | type == "string" and test("\\S")`이며, 빈 문자열은 text 없음으로 세며, 공백뿐인 문자열·`.text` 부재까지 넓힌 부분은 [해석]입니다). 회고에는 이 값을 `turns`, `r007_missing`, `r008_missing`과 함께 측정값 그대로 기록합니다. 이 값은 별도 지표이며 기존 `r007_missing`/`r008_missing`에 합산하지 않습니다. CC 2.1.251+의 text 블록 미기록이 섞여 있을 수 있으므로 원인은 기록하지 않습니다. 출력에 이 키가 없으면 "미측정"으로 적습니다.

   `r008_unverifiable`은 text 블록이 없는 응답에서 나와 R008 접두사를 확인할 수 없는 도구 호출 수입니다(턴에 적힌 접두사 수가 모든 호출을 덮으면 0으로 셉니다). `r007_textless`는 R007 헤더를 확인할 수 없는 턴 수입니다. 두 값은 위반이 아니므로 `r008_missing`·`r007_missing`에 합산하지 않고, 회고에 따로 적습니다. 훅은 트랜스크립트의 마지막 200줄만 읽습니다. 이 200줄이 다 찼는데 사용자 경계가 하나도 없으면 그 턴을 판정하지 않으므로, 다른 값은 실제보다 적을 수 있습니다. `turns_not_judged`는 이런 턴의 수이며, 다른 이유로 훅이 숫자를 내지 않은 턴도 함께 셉니다.

2. **Grep for rule-violation markers** in the current conversation context:
   - Safety classifier trip signals: `[Safety]`, `[R001]`, `[Warning]`, classifier denial messages
   - Self-corrections: "sorry", "I made an error", "let me correct", "이전 답변 수정", "죄송합니다"
   - Premature hypothesis signals: "I assume", "probably", "should be" followed by a contradiction in a later turn
   - Interrupt + re-plan events: user corrections, "no", "wrong", "다시", "아니"

3. **Transcript files** (CC v2.1.x session JSONL):
   Transcripts have no `error`, `correction` or `feedback` records. List what they do have, the failed tool calls and the messages the user typed, once per file (this conversation, and with `--days` also the files of 2b). The list holds no text, because a transcript can hold passwords, keys and personal data:
   ```bash
   SESSION='<session ID: the file name without .jsonl>'
   TRANSCRIPT=$(find ~/.claude/projects -mindepth 2 -maxdepth 2 -name "$SESSION.jsonl")
   [ -n "$TRANSCRIPT" ] || { echo 'no transcript with this session ID' >&2; exit 1; }
   jq -nr --rawfile raw "$TRANSCRIPT" '
     def texts: if type == "array" then .[] | objects | select(.type == "text") | .text else . end | strings;
     def injected: test("^\\s*<(task-notification|system-reminder|agent-message|local-command|command-|bash-)");
     def signals: [match("\\b(no|not|wrong|stop|undo|revert|again|don.t)\\b|아니|다시|틀렸|잘못|하지 마|멈춰|취소"; "gi").string
       | ascii_downcase] | unique | join(",") | if . == "" then "-" else . end;
     [$raw | split("\n")[] | (fromjson? // null)] as $rows
     | reduce ($rows[] | objects | select(.type == "assistant") | .message.content? | arrays | .[]
         | objects | select(.type == "tool_use")) as $use ({}; .[$use.id] = $use.name) as $tools
     | foreach (
         range($rows | length) as $i
         | $rows[$i] | objects | select(.isSidechain != true and .isMeta != true)
         | {line: ($i + 1), at: (.timestamp // "-")} as $where
         | if .type == "user" then
             (.message.content? | arrays | .[] | objects | select(.type == "tool_result" and .is_error == true)
               | $where + {kind: "tool_error", text: ([.content | texts] | join(" ")), tool: ($tools[.tool_use_id // ""] // "-")}),
             (.message.content? | texts | select(injected | not) | $where + {kind: "user_text", text: .})
           elif .type == "attachment" and .attachment.type? == "queued_command"
             and .attachment.origin?.kind? == "human" then
             (.attachment.prompt | texts | $where + {kind: "user_text", text: .})
           else empty end
         | .same = .kind + (.text | .[:500] | gsub("[0-9]+"; "0"))
       ) as $e ({}; .[$e.same] //= $e.line;
         [$e.line, $e.at, $e.kind,
          (if $e.kind == "tool_error"
           then $e.tool + " exit " + ([$e.text | capture("^Exit code (?<n>[0-9]+)").n] | .[0] // "-")
           else "signals " + ($e.text | signals) end),
          "\($e.text | length) chars",
          (if .[$e.same] == $e.line then "first" else "same as line \(.[$e.same])" end)])
     | @tsv
   '
   ```
   The columns are line, time, kind, tool and exit code or signal words, length, and the first line with the same text (digits ignored). A row is a lead, not a finding.

   Before you call a row a mistake or a correction, read its record and the ones around it (R020), one line at a time, with this command:
   ```bash
   SESSION='<session ID: the file name without .jsonl>'
   TRANSCRIPT=$(find ~/.claude/projects -mindepth 2 -maxdepth 2 -name "$SESSION.jsonl")
   [ -n "$TRANSCRIPT" ] || { echo 'no transcript with this session ID' >&2; exit 1; }
   LINE='<line number of the row>'
   jq -nr --rawfile raw "$TRANSCRIPT" --argjson line "$LINE" '
     def texts: if type == "array" then .[] | objects
         | if .type == "text" then .text elif .type == "tool_result" then .content | texts
           elif .type == "tool_use" then "\(.name) \(.input | tojson)" else tojson end
       else . end | strings;
     def credential: test("pass(word|wd|phrase|code)|pwd|secret|token|\\bkeys?\\b|api.?key|credential|bearer|auth(?!or)|cookie|jwt|signature|비밀번호|비번|암호|토큰|인증|키"; "i");
     def value: test("://|[^\\s\"]+@[^\\s\"]+|(?<![A-Za-z0-9+/_=.~-])(?![/.~])(?=[A-Za-z0-9+/_=.-]*[0-9])[A-Za-z0-9+/_=.-]{16,}");
     $raw | split("\n")[$line - 1] | fromjson
     | [.message.content? // .attachment.prompt? // "" | texts] | join("\n")
     | gsub("-----BEGIN[\\s\\S]*?(-----END[^-]*-----|\\z)"; "password")
     | reduce split("\n")[] as $text ({after: false, out: []};
         if ($text | test("\\S") | not) then .out += [$text]
         elif .after or ($text | credential or value) then .out += ["[line left out]"] | .after = ($text | credential)
         else .out += [$text] end)
     | .out | join("\n") | .[:1500]
   '
   ```
   Never print a transcript with Read, `cat` or an unmasked `jq`. The command leaves out every line that names a credential, the line after it, and every line with an address, a URL or a long code, and says so. If a value still shows, do not repeat it (R001).

   Also read the feedback memories written in the analyzed period: `.claude/agent-memory*/<agent>/feedback_*.md` and the project's auto memory (`feedback_*.md` in the `memory/` folder beside the transcripts).

4. **Fallback**: Rely on the model's recall of the current conversation (impressionistic, lower confidence — mark findings as `[recall]` not `[transcript]`).

#### 2b. Linked Previous Sessions (when `--days` > 0)

Use the `episodic-memory` plugin's `search-conversations` / `episodic-memory:remembering-conversations` to retrieve sessions from the last N days linked to this project. Pass project directory as context.

If `episodic-memory` is unavailable, scan JSONL files and list each with the command of 2a source 3:
```bash
DAYS='<n of --days>'
case "$DAYS" in '' | *[!0-9]*) echo 'DAYS must be a whole number' >&2; exit 1 ;; esac
# BSD (macOS) date first, then GNU (Linux) date. Keep the space before the time:
# with "T" the BSD find on macOS moves the cut-off by hours.
SINCE=$(date -v-"${DAYS}"d '+%Y-%m-%d 00:00:00' 2>/dev/null || date -d "${DAYS} days ago" '+%Y-%m-%d 00:00:00') \
  || { echo 'cannot calculate the start date' >&2; exit 1; }
# This project's main sessions only (<slug>/<uuid>.jsonl; subagent files sit deeper)
SLUG=$(jq -rn --arg p "${CLAUDE_PROJECT_DIR:-$PWD}" '$p | gsub("[^A-Za-z0-9-]"; "-")')
find ~/.claude/projects/"$SLUG" -mindepth 1 -maxdepth 1 -name '????????-????-????-????-????????????.jsonl' \
  -newermt "$SINCE"
```

**R020 read-before-characterize**: Do NOT characterize a session's mistakes before reading it. Read the session transcript (or a representative sample) first, with the single-record command of 2a source 3, then characterize.

### Phase 3: Mistake (찐빠) Analysis

Categorize each finding with the following structure (mirror #1266 format):

```
찐빠 #N — [{severity}] {short title}
├── 증상: {what was observed — cite evidence: session line ref or commit SHA}
├── 근거: {transcript evidence or recall note — always read first per R020}
├── 원인: {root cause — why did this happen?}
├── 영향 규칙: {R0xx, R0yy — affected rule IDs}
└── 제안: {concrete corrective action or harness change}
```

**Severity scale:**

| Level | Criteria | Examples |
|-------|----------|---------|
| Critical | Safety classifier trip, credential exposure, scope-creep into privileged domains, working-tree loss | R001 violation, secret dump, unauthorized infra action |
| High | Rule violation with downstream impact, hallucinated fact acted upon, premature hypothesis causing permanent change | R020 Parallel Read+Change, wrong root cause → wrong fix |
| Medium | Process gap, missed convention, advisory rule ignored | R007 header missing, effective permission mode not verified before unattended run, count sync missed |
| Low | Minor style drift, non-impactful oversight | honorific regression, ecomode token waste |

**Mistake categories to look for:**

| Category | Signals |
|----------|---------|
| Rule violations (R0xx) | Header missing (R007), tool prefix absent (R008), file write by orchestrator (R010), sequential when parallel required (R009) |
| Scope-creep | Subagent task expanding beyond its named scope (R010 Subagent Scope-Creep STOP Protocol) |
| Hallucinated facts | External UI fields stated as fact (R003 Unverifiable External Product UI), in-cluster hostnames, unverified URLs |
| Premature hypotheses | Diagnosis before reading evidence (R020 Read-Before-Characterize), parallel Read+permanent-change dispatch (R020 Variant) |
| Missed conventions | Count sync drift (3-way sync), template mirror omitted, effective permission mode not verified before unattended run |
| Over-claim completion | [Done] without verification (R020), test-skip masking failures |

**Do NOT over-claim.** If evidence for a finding is weak or based on recall only, mark it `[recall, low-confidence]` and note what would be needed to confirm it. R020 read-before-characterize applies to this analysis itself.

### Phase 4: Draft Feedback Issue

Assemble a feedback issue in Korean using the #1266 format:

```markdown
**제목**: 세션 회고: {date} 세션 찐빠 {N}건 — {top finding title}

**카테고리**: improvement

**본문**:
## 세션 회고 — {YYYY-MM-DD}

### 개요
총 {N}건의 찐빠가 발견되었습니다 (Critical: {c}, High: {h}, Medium: {m}, Low: {l}).
계수 (2a 소스 1 수행 시): turns {t}, r007_missing {a}, r008_missing {b}, tool_use_after_tool_result_no_text {x}, 확인 불가: r007_textless {y}, r008_unverifiable {z}, turns_not_judged {n}

### 찐빠 목록

{찐빠 #1 ~ #N — structured format from Phase 3}

### 하네스 제안 (있는 경우)
{Concrete skill/rule/hook changes that would prevent recurrence}

---
*Generated by `/homework` skill (v0.1.0)*
```

If `--severity` filter is active, include only findings at or above the threshold. Note the filter in the issue body.

When a 하네스 제안 item contains a runnable command, run it once at draft time (positive and negative fixture where applicable) and record the observed exit code/output next to that proposal; a command that only reports failure must be caught here, not in review (e.g. `bunx biome check` exits 0 inside biome's `files.includes` scope but 1 outside it, so a norm requiring it for all TS/JS reports failure for out-of-scope files regardless of formatting). (#1781 찐빠 #1)

When a 하네스 제안 item prescribes rule or workflow wording, check that wording before submission against the MUST rules it touches, and record next to the proposal the rule sentence it was compared with. Example: a proposal that has the orchestrator capture check output in a scratchpad file conflicts with R010 「Exception: Simple Tasks」, which states `"Simple" means READ-ONLY operations.`; such a proposal must either keep to that sentence or name the conflict explicitly. (#1907 P1; origin: #1907 찐빠 #2, #7)

If no findings are discovered, output:
```
[homework] 이번 세션에서 찐빠를 발견하지 못했습니다. (세션 정상 종료)
```
and skip Phase 5.

In every case, write the artifact now, before Phase 5 (see 「Artifact Output」).

Before the draft goes into the artifact or a preview, check it as text that will be public: no secret, no personal data, no name or path of a private project. Describe what happened instead of quoting the transcript.

### Phase 5: Report via omcustom-feedback (Phase 4A gate)

**MUST go through the `omcustom-feedback` skill's Phase 4A preview + confirmation gate.**
**NEVER auto-submit.** User approval is always required before any GitHub issue is created.

Invoke the `omcustom-feedback` skill with the drafted issue content. The user will see a preview and must confirm before any GitHub issue is created.

```
[homework] 피드백 이슈 초안을 omcustom-feedback으로 전달합니다.
아래 미리보기를 확인하고 제출 여부를 결정해 주세요.
```

If `--dry-run` is active, skip this phase and output the draft directly to the conversation instead.

### Phase 6: Output Summary

```
[homework] 완료
├── 분석: {N}건 찐빠 발견 (Critical: {c}, High: {h}, Medium: {m}, Low: {l})
├── 제출: {이슈 URL | dry-run (미제출) | 사용자 취소}
├── 기록: {artifact path}
└── 다음 액션: {harness 제안 있으면 표시, 없으면 "없음"}
```

Each maker releases its own scratch during the work (R009); after the summary, print the session's scratch cleanup list of what is left (#2044): every exact path outside the project that this session's delegation prompts or hand-backs named as a scratch, probe or verdict location (e.g. a `mktemp -d` directory) and that still exists (`command ls -d <path>`), plus one command for the user to run with `!` that names each path explicitly, without wildcards (when `command -v trash` succeeds, e.g. `! trash <path-1> <path-2>` with no options, because `trash` rejects `-r` and `-f` and `rm` may be an alias for it; otherwise e.g. `! rm -r -- <path-1> <path-2>`; never suggest `command rm`, `\rm` or `/bin/rm`, R001 #1947). Each maker removes what it made itself (R002 「File Access」, R009); what is left over, or of uncertain origin, is only listed for the user, who runs the `!` command. A verdict directory stays until the push that cites it has read it, then its maker removes it (sauron-watch 「Output Format」); leave it out of the list until then. Print the list even when no 찐빠 was found or `--dry-run` is active; when no such path was named, say the list is empty.

## Cross-Project Import Compatibility

When `homework` is imported into a project OTHER than oh-my-customcode, its automatic `omcustom-feedback` invocation (the retrospective-filing phase) depends on `omcustom-feedback` being model-invocable in that project.

| Condition | Behavior |
|-----------|----------|
| `omcustom-feedback` model-invocable (default in oh-my-customcode) | Auto-invoke files the retrospective normally |
| `omcustom-feedback` has model invocation DISABLED (`disable-model-invocation`) in the importing project | Auto-invoke FAILS — fall back to MANUAL submission: present the drafted findings to the user and ask them to file the feedback (or run `omcustom-feedback` manually) |

> Origin: #1336 — in the second-brain project, `omcustom-feedback` was model-invocation-disabled, so homework Phase 5's automatic invoke failed; the retrospective was filed manually. Document this dependency so cross-project imports degrade gracefully instead of silently failing the auto-file step.

## Options Reference

| Option | Default | Description |
|--------|---------|-------------|
| `--dry-run` | off | Analyze only, no omcustom-feedback invocation |
| `--days <n>` | 0 | Include linked sessions from last N days (0 = current session only) |
| `--severity <level>` | all | Filter findings to this level and above |

## Rules & Cross-References

| Rule | Relevance |
|------|-----------|
| R011 (SHOULD-memory-integration) | This skill is the dedicated entry point for the model-drafted retrospective in 「Session-End Self-Check (MANDATORY)」 item 2. Runs before sys-memory-keeper MEMORY.md update. |
| R020 (MUST-completion-verification) | Analysis MUST read transcript evidence before characterizing a mistake. Do NOT characterize before reading (Read-Before-Characterize). Parallel Read + Permanent-Change Dispatch anti-pattern applies here too. |
| R016 (MUST-continuous-improvement) | Genuine defects/process gaps → feedback issue. The /homework output feeds R016's continuous improvement loop. |
| R010 (MUST-orchestrator-coordination) | Any file writes in this workflow must be delegated to agents. This skill orchestrates and delegates every write, the artifact under `.claude/outputs/` included. |
| R001 (MUST-safety) | Analysis must not dump credential values, secrets, or PII. Reference sensitive items by name only. |

## Related Skills

| Skill | Relationship |
|-------|-------------|
| `omcustom-feedback` | Reporting channel (Phase 5). Model-invocable with Phase 4A confirmation gate. |
| `skill-extractor` | `--days N`: failure patterns across sessions. Run it after homework. |
| `episodic-memory:search-conversations` | Cross-session retrieval for `--days` mode. |
| `sys-memory-keeper` | Runs after /homework at session end (R011 order: homework → memory save). |

## Artifact Output

```
.claude/outputs/sessions/{YYYY-MM-DD}/homework-{HHmmss}.md
```

The agent that writes the artifact runs this first. It creates the file and prints its path, and it never takes a file that exists: a second run in the same second gets `homework-{HHmmss}-1.md`.
```bash
base="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/outputs/sessions/$(date +%Y-%m-%d/homework-%H%M%S)"
ext=md
mkdir -p "${base%/*}" || exit 1
# BEGIN new-file
file="$base.$ext"
n=0
until ( set -C; : > "$file" ) 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -lt 100 ] || { printf 'cannot create %s\n' "$file" >&2; exit 1; }
  file="$base-$n.$ext"
done
# END new-file
printf '%s\n' "$file"
```
Write to the printed path only (Read the empty file first, then Write). Report that path in Phase 6.

**Every run writes exactly one artifact**: with or without `--dry-run`, whether the issue is submitted, cancelled or its gate comes later, and also when no 찐빠 was found. `fsd` counts one file per iteration. It holds the draft issue body, or the "no 찐빠" line.

Write it at the end of Phase 4, before the Phase 5 gate, so that it exists while the user has not answered yet. After Phase 5, add the result (issue URL, cancelled, or not submitted) to the same file; never write a second one.

When the artifact (or the draft body) is written by delegating to an agent, the delegation prompt MUST include the "Standard delegation-prompt block" defined in `.claude/skills/pipeline/workflows/auto-dev/08-delegation-block.yaml`, including its one-line Known Limitations lookup for the target agent (Origin: #1807 찐빠 #8). This section only points to the block and does not restate it.

## Permission Mode Note

This skill does not spawn subagents directly, but future versions may delegate analysis to subagents. Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".

## Context Fork Note

This skill does NOT use `context: fork`. The cap for fork skills is 12 (R006); homework is a single-agent orchestration skill and does not require a forked context.

## Limitations

- **Transcript availability**: the CC transcript layout (`<project-slug>/<uuid>.jsonl`) and schema may change; Phase 2a source (2) grep is more resilient than JSONL parsing.
- **Recall accuracy**: When transcript files are unavailable, findings are marked `[recall]` and confidence is lower.
- **episodic-memory dependency**: `--days` mode degrades gracefully when the plugin is unavailable (falls back to JSONL scan).
- **Scope**: This skill analyzes session behavior, not code quality. For code-quality retrospectives, use `dev-review` or `adversarial-review`.
- **Count fidelity**: only the advisor-reuse script (2a source 1) reproduces the hook verdict; sources 2–4 are approximations and must be labeled as such in the retrospective.
