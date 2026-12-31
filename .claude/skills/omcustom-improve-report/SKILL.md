---
name: omcustom-improve-report
description: Read-only report of improvement suggestions from eval-core analysis engine
scope: harness
user-invocable: true
---

# Improve Report

Display improvement suggestions from eval-core analysis engine as read-only report. No file modifications, no GitHub mutations.

## Purpose

Surface actionable improvement suggestions gathered by the eval-core analysis engine. Reads from eval-core's local database and renders insights as structured markdown. Useful for understanding routing quality, skill effectiveness, and agent usage patterns.

## Usage

```
/omcustom-improve-report
```

## Workflow

### Step 1: Check eval-core availability

Run from the root of the oh-my-customcode repository. eval-core is a workspace package of that repository; it is not part of the npm package, so other projects do not have it.

```bash
ls packages/eval-core/src/cli/index.ts
```

If not found → skip to Step 4 (fallback).

### Step 2: Run analysis

```bash
bun run packages/eval-core/src/cli/index.ts analyze --format markdown
```

Never add `--save` here: without it the command reads a copy of the database. It creates no database and changes none.

### Step 3: Data sufficiency check

Read the number in the output line `Sessions recorded: {N}`:

| Sessions recorded | Confidence | Behavior |
|-------------------|------------|----------|
| < 5 | `[confidence: low]` | Show results with message: "최소 5세션 이상의 데이터가 필요합니다. 현재 데이터로도 초기 분석은 가능하지만, 정확도는 제한적입니다." |
| 5–20 | `[confidence: medium]` | Show results with medium confidence note |
| > 20 | `[confidence: high]` | Show results normally |

### Step 4: Display

If output contains data → display as structured markdown with confidence annotation prepended.

If Step 1 found no eval-core:

```
[omcustom-improve-report] 데이터 없음
이 프로젝트에는 eval-core가 없습니다. 이 보고서는 oh-my-customcode 저장소에서만 동작합니다.
```

If `Sessions recorded: 0` AND there are no suggestions:

```
[omcustom-improve-report] 데이터 없음
아직 수집된 세션 데이터가 없습니다. 더 많은 세션을 진행한 후 다시 실행하세요.
```

If the command fails: show its error. A failure is not "데이터 없음".

## Notes

- **Read-only**: No file modifications, no GitHub issue creation, no external mutations
- **R010 compliant**: Only executes Bash for read-only analysis — no write operations delegated
- **Graceful fallback**: Shows the message above if eval-core or its DB doesn't exist
- **Confidence-aware**: Reports data sufficiency alongside results per R011 conventions
