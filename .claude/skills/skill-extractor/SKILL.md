---
name: skill-extractor
description: Analyze task trajectories to propose reusable SKILL.md candidates from successful patterns; --days N mines failures across sessions
scope: core
user-invocable: true
argument-hint: "[--mode success|failure] [--threshold <n>] [--all] [--days <n>] [--min-repeat <n>] [--cluster-only] [--dry-run]"
version: 1.1.0
---

# Skill Extractor

Analyze completed task outcomes to identify reusable patterns and propose new SKILL.md candidates. Inspired by Hermes Agent's self-learning skill extraction — adapted for oh-my-customcode's compilation metaphor.

## Philosophy

In the compilation metaphor: task trajectories are runtime traces, and extracted skills are new source code. This skill turns successful execution patterns into reusable knowledge artifacts.

```
Runtime traces (task outcomes) → Pattern analysis → SKILL.md proposal → User approval → mgr-creator
```

## Usage

```
/skill-extractor                    # Analyze current session outcomes
/skill-extractor --threshold 2      # Lower success threshold (default: 3)
/skill-extractor --mode failure     # Analyze feedback memories instead (see the last section)
/skill-extractor --all              # All recorded sessions of this project
/skill-extractor --days 14          # Failure patterns in the transcripts of all projects
/skill-extractor --dry-run          # Preview proposals without writing
```

## Options

```
--mode            success (default) or failure
--threshold, -t   Minimum success count for pattern qualification (default: 3)
--dry-run, -d     Preview proposals to stdout only, no file writes
--all             Include all sessions (not just current, requires task outcome history)
--days <n>        Mine failure patterns in the transcripts of the last n days (default: 14)
--min-repeat, -r  Only with --days: minimum repetitions of a candidate (default: 3)
--cluster-only    Only with --days: show the clusters, propose no skill
```

**`--days N` reads main sessions of all projects of the last N days (default 14). Only with this option.** Use it when the same failure pattern repeats 3 times or more (R016 Skill Promotion); no hook or schedule starts it. With `--days`, Read `.claude/skills/skill-extractor/cross-session.md` first and follow it instead of the workflow below. If it cannot be read, say so and stop. That file never prints raw transcript text; without it, do not open a transcript in any other way (R001).

- `--days` has no short form: `-d` is `--dry-run`.
- `--days` does not combine with `--mode` or `--all`: say so and stop.

`--dry-run` wins over every other instruction in this skill, in both modes and with `--days`: no artifact, no delegation to mgr-creator. `--all` belongs to `--mode success`; the failure mode always reads all feedback memories.

## Workflow

### Phase 1: Collect Task Outcomes

Read task outcome data from the session:

```bash
SESSIONS='<current | all, only with --all>'
d=$(bash "$(git rev-parse --show-toplevel)/.claude/hooks/scripts/omcustom-state-dir.sh") || exit 1
case "$SESSIONS" in
  current) name=".claude-task-outcomes-$PPID" ;;
  all) name='.claude-task-outcomes-*' ;;
  *) echo 'SESSIONS must be current or all' >&2; exit 1 ;;
esac
find "$d" -maxdepth 1 -type f -name "$name" -size +0
```

If the command fails: report the failure and stop. If it prints no path: report "No task outcomes recorded in this session." (with `--all`: "in any session") and stop. Read every printed file.

With `--all` the files hold the sessions of every project of this user: use only the entries whose `cwd` is in this project, and tell the user how many sessions remain. The state directory is temporary, so older sessions may be missing.

Parse JSONL entries. Each entry has:
```json
{"timestamp": "2026-04-05T09:30:00Z", "agent_type": "lang-typescript-expert", "model": "inherit", "outcome": "success", "pattern_used": "unknown", "skill": "typescript-best-practices", "description": "Fixed the type error in the auth module", "error_summary": "", "duration_seconds": 15, "session_id": "…", "cwd": "…"}
```

`outcome` does not tell success from failure: the hook runs on SubagentStop, which carries no error signal, so every record says `success`. A record only proves that an agent finished. `description` is the start of the agent's last message, and `skill` is empty when that message names none.

**Confirm each run**: count it as a success only when the session shows it, for example passing tests, an accepted review, a commit, or a result that you checked. Every other run, failed or without such evidence, counts against the rate.

### Phase 2: Pattern Detection

Group outcomes by `(agent_type, skill)` tuple:

```
Pattern: (lang-typescript-expert, typescript-best-practices)
  → success (confirmed): 5, not confirmed: 1, total records: 6
  → success_rate: 0.83
  → descriptions: ["Fix type error...", "Refactor module...", ...]
```

Filter qualifying patterns:
- `success_count >= threshold` (default: 3), confirmed runs only
- `success_rate >= 0.8`, confirmed runs divided by all records of the pattern
- Not already an existing skill (check `.claude/skills/*/SKILL.md`)

### Phase 3: Generate Proposals

For each qualifying pattern, generate a SKILL.md proposal:

```markdown
## Proposal: {proposed-skill-name}

**Source Pattern**: {agent_type} + {skill} ({success_count} successes, {success_rate}% rate)
**Confidence**: {low|medium|high} (based on count and rate)

### Proposed SKILL.md

name: {proposed-name}
description: {inferred from common description patterns}
scope: core
user-invocable: false

### Rationale
{Why this pattern should be extracted as a skill — based on frequency and success rate}

### Overlap Check
{List any existing skills with >50% keyword overlap}
```

**Confidence scoring**:
Take the first row that fits, from the top:

| Successes | Rate | Confidence |
|-----------|------|------------|
| >= 10 | >= 0.9 | high |
| >= 6 | >= 0.85 | medium |
| every other pattern that qualified in Phase 2 | | low |

### Phase 4: Present to User

Display proposals in ranked order (highest confidence first):

```
[skill-extractor] {N} skill candidates detected

  1. [high] proposed-skill-name
     Source: {agent_type} + {skill} (12 successes, 92%)
     Description: {inferred description}

  2. [medium] another-skill-name
     Source: {agent_type} + {skill} (7 successes, 86%)
     Description: {inferred description}

Select [1-N] to create, "all" to create all, or "skip" to cancel:
```

### Phase 5: Create Skill (on approval)

Delegate to mgr-creator with the proposal context:
- Proposed name and description
- Source pattern data
- Confidence level
- Any overlap warnings

mgr-creator handles: SKILL.md creation, template sync.

## Selection Discipline (evidence-gated)

Before proposing a SKILL candidate, apply this gate. Default to NOT creating a new skill — prefer strengthening an existing skill/rule.

### Evidence Hierarchy

Rank supporting evidence; only direct, repeated success qualifies:

| Tier | Evidence | Action |
|------|----------|--------|
| 1 Direct | Pattern executed successfully ≥2 times in observed trajectories | Eligible to propose |
| 2 Inferred | Pattern plausible but observed once | Hold — do not propose yet |
| 3 Speculative | Pattern imagined from a single description | Reject |

### 4-Criteria Selection Gate

A pattern becomes a candidate only if ALL four hold:

1. Reusable across ≥2 distinct contexts (not one-off)
2. Non-trivial — encodes real workflow knowledge, not a single command
3. Not already covered by an existing skill (run an overlap check first)
4. Demonstrated success ≥2 times (Evidence Hierarchy tier 1)

### Two-Phase Restraint

- **Phase 1 (broad)**: collect all repeated patterns as raw candidates.
- **Phase 2 (restrain)**: filter through the 4-criteria gate. Default to NOT creating a skill; prefer strengthening an existing skill/rule over spawning a new one.

> Borrowed from /scout #1268 (evidence-hierarchy + selection gate + two-phase restraint). Reference: issue #1268.

## Integration

| System | How |
|--------|-----|
| task-outcome-recorder | Reads JSONL outcomes as input data |
| mgr-creator | Delegated skill creation on user approval |
| skills-sh-search | Check agentskills.io for existing equivalent before creating |
| R011 (memory) | User Model tracks extraction decisions in Override Decisions |

## Hook Integration

No hook analyzes outcomes automatically since v2.0.51; run this skill to analyze the outcomes file.

## Safety

- **User approval required**: Never auto-creates skills
- **Overlap check**: Prevents duplicating existing skills
- **Dry-run mode**: Preview without side effects
- **Confidence transparency**: All proposals show confidence scores

## --mode failure (Skillify Pattern)

feedback memory에 누적된 실패 패턴을 분석하여 영구 구조(스킬 또는 규칙 확장)로 전환하는 모드.

### 입력

- `.claude/agent-memory*/<agent>/feedback_*.md` (누적된 실패 메모리)
- `~/.claude/projects/<slug>/memory/feedback_*.md` (프로젝트 auto memory)
- MEMORY.md의 Feedback Memories 섹션

### 처리

1. 각 feedback memory의 **Why/How to apply** 필드에서 공통 패턴 추출
2. 2회 이상 관찰된 패턴은 후보로 제안하고, 3회 이상 반복된 패턴만 "failure pattern"으로 격상해 신규 스킬 생성 대상으로 삼음 (R016 Quantitative threshold)
3. 후보 각각에 대해:
   - 기존 스킬 확장으로 해결 가능? → 스킬 업데이트 제안
   - 규칙 명문화가 더 적합? → R016 Matrix "Skill Promotion" 열에 등록
   - 신규 스킬이 필요? → context fork cap(R006, 최대 12개) 여유 확인 후 제안

### 출력

`.claude/outputs/sessions/{YYYY-MM-DD}/skill-extractor-failure-{HHmmss}.md` 아티팩트 (R006 Artifact Channel Protocol). `--dry-run`이면 만들지 않고 결과를 대화에만 출력합니다.

아티팩트를 쓰는 에이전트가 먼저 아래 명령을 실행합니다. 명령은 파일을 만들고 경로를 출력하며, 이미 있는 파일은 쓰지 않습니다(같은 초의 두 번째 실행은 이름 끝에 `-1`이 붙습니다). 출력된 경로에만 씁니다 (빈 파일을 Read한 뒤 Write).

```bash
base="${CLAUDE_PROJECT_DIR:-$PWD}/.claude/outputs/sessions/$(date +%Y-%m-%d/skill-extractor-failure-%H%M%S)"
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

### Tool: Writing artifacts under .claude/outputs/

Under the `bypassPermissions` permission mode, subagents write directly to `.claude/outputs/sessions/` with the Write tool — direct `.claude/**` writes are permitted (CC v2.1.121+, #1101). No `/tmp` staging or script wrapping is needed. Read-only Bash on `.claude/outputs/` (e.g., `cat`, `head`, `wc`) is allowed for verification.

Reference: R006/R010 sensitive-path handling (direct `.claude/**` write under bypassPermissions), #1101.


### 참조

- R016 `MUST-continuous-improvement.md` Defect Response Matrix — Skill Promotion 열
- Skillify 내재화 배경: issue #972
- context fork cap: `.claude/rules/MUST-agent-design.md` Skill Frontmatter "Context Fork Criteria"
