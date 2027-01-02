# Claude Code Version Compatibility

> Updated: 2026-11-23
> Source: Claude Code release notes (#967, #968, #969, #1126 auto-detected by claude-native skill, #1137, #1158, #1242, #1243, #1244, #1245, #1276, #1280, #1713, #1714, #1716, #1746, #1747)
>
> **Note (compat 노트 이관, v1.1.9~v1.1.76)**: v2.1.161~v2.1.276 구간의 CC 호환성 노트는 `.claude/rules/` 각 규칙(R001/R002/R006/R010/R012 등)에 인라인으로 축적되어 있으며, 이 구간은 그대로 보존합니다.
>
> **Note (정책 전환, #1717 — v1.1.77+)**: 룰 코퍼스 컨텍스트 예산 초과(#1717 실측: 주석 제외 306,752자, `/memory` 150k자 한도 초과)를 계기로, v2.1.277+부터 신규 CC 버전 노트는 다시 이 가이드로 돌아옵니다. 룰 파일(`.claude/rules/*.md`)에는 현재 행동을 바꾸는 규범이 있을 때만 1줄로 남기고, CHANGELOG 인용·영향 서사·Origin 배경은 이 가이드가 전담합니다(R016 「버전노트 보존정책」).

> **Note (규칙 행 번호 앵커, v2.0.26)**: 버전 절의 `.claude/rules/*.md:N` 행 번호는 그 절을 작성한 시점의 규칙 파일 기준이며, v2.0.26 규칙 재구성(가시 본문 축약·원문 DETAIL 주석화) 뒤에는 현재 행 번호와 다르므로 현행 위치는 절 제목(「…」) 또는 같은 이름으로 시작하는 `DETAIL:` 주석 라벨로 찾습니다.

> **Note (maxTurns, v2.0.26)**: v2.0.26에서 이 저장소 에이전트의 frontmatter `maxTurns`를 모두 제거했으므로 이 가이드 버전 절의 `maxTurns` 관련 서술(20턴 절단, turn 한도를 먼저 확인하라는 안내 포함)은 제거 이전 상태 기준이며, 현행 판정은 R004·R020 「maxTurns 절단 실증」을 따릅니다. `maxTurns`를 설정하지 않은 에이전트가 한 실행에서 도구를 61회 호출한 것이 관측되었습니다 (2026-11-14 세션 관측).

> **Note (CLAUDE.md 재주입 기본값, v2.0.47)**: `.claude/hooks/scripts/claude-md-reinject.sh`(SessionStart, matcher `compact`)는 v2.0.47부터 CLAUDE.md 본문을 기본으로 보내지 않습니다. `OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`일 때만 보내며(블록 HTML 주석은 제거), 작업 상태 복원 안내와 herdr 안내는 이 설정과 관계없이 보냅니다. 이 가이드 버전 절에서 CLAUDE.md를 재주입한다거나 그 재주입을 유지한다는 서술은 해당 절을 작성한 시점의 기록입니다.

## Compatibility Baseline

> **Note (ontology-rag 제거, #1960 — v2.0.24)**: oh-my-customcode v2.0.24에서 ontology-rag(패키지, MCP 서버, `.claude/ontology` 데이터, R019 Layer 1)가 제거되었습니다. 이 가이드 아래에 날짜가 기록된 ontology-rag 언급은 당시의 역사적 기록입니다.

oh-my-customcode v1.1.9 targets Claude Code v2.1.201+ (v2.1.197부터 Sonnet 5가 CC 기본 Sonnet 모델이었고, v2.1.284부터 Anthropic API의 기본 Sonnet 모델은 Sonnet 5.5였으며, v2.1.354부터 대부분의 요금제와 공급자에서 기본 Sonnet 모델은 Sonnet 5.6). 이 파일에 정리된 v2.1.117-160 항목은 하위호환이며 config 변경이 불필요합니다.

## v2.1.117 (2026-04-22)

**Key changes relevant to oh-my-customcode:**

- `CLAUDE_CODE_FORK_SUBAGENT=1` enables forked subagents on external builds — relevant for R018 Agent Teams expansion
- Main-thread agent `mcpServers` frontmatter loading via `--agent` — broadens MCP integration scope (affects sys-memory-keeper and native auto-memory users)
- `/model` persistence across restarts — reduces repeated model selection in long sessions
- `/resume` summarization of stale sessions — aligns with R013 ecomode context budget
- Concurrent MCP server startup — shorter session bootstrap

**Action items**: None. Features are additive.

## v2.1.118 (2026-04-23)

**Key changes relevant to oh-my-customcode:**

- `/cost` + `/stats` → merged into `/usage` — update CLAUDE.md quick-reference if these appear (they don't in current docs)
- Vim visual modes (`v`, `V`) — orthogonal to harness
- Custom themes via `~/.claude/themes/` + plugin `themes/` directory — R012 HUD statusline unaffected
- **Hooks can invoke MCP tools directly (`type: "mcp_tool"`)** — new hook capability, R022 wiki-sync or memory hooks could benefit
- `DISABLE_UPDATES` env var — stricter than `DISABLE_AUTOUPDATER`

**Action items**: Consider R022/R011 hooks migration to `type: "mcp_tool"` for direct wiki/memory integration (P3 follow-up).

## v2.1.119 (2026-04-23)

**Key changes relevant to oh-my-customcode:**

- `/config` persistence to `~/.claude/settings.json` with proper override precedence — project/local/policy stacking more predictable
- `prUrlTemplate` setting — useful if mirroring to GitHub Enterprise or GitLab
- `CLAUDE_CODE_HIDE_CWD` env var — cosmetic
- `--from-pr` now accepts GitLab MR, Bitbucket PR, GitHub Enterprise URLs — widens reviewer scenarios
- **`--print` mode honors agent `tools:` and `disallowedTools:` frontmatter** — fixes a long-standing gap, relevant for CI runs using `--print`

**Action items**: Verify `--print` based CI scripts (if any) work correctly with restricted-tools agents like `arch-documenter` (which has `disallowedTools: [Bash]`).

## v2.1.139 (2026-05-xx) — 신규 사용자 노출 명령

> Issue: #1126 — CC v2.1.139 onboarding update

### `claude agents` — Agent View (Research Preview)

단일 화면에서 실행 중(running), 대기(blocked), 완료(done) 상태인 모든 CC 세션을 목록으로 확인합니다.

```bash
claude agents
```

**oh-my-customcode 연관**: R009 병렬 에이전트, R018 Agent Teams 운영 시 다중 세션 상태 가시성이 개선됩니다. 복잡한 병렬 워크플로우에서 어느 에이전트가 blocked 상태인지 즉시 파악 가능.

### `claude plugin details <name>` — Plugin Inventory

플러그인의 component inventory와 세션당 예상 token cost를 표시합니다.

```bash
claude plugin details oh-my-customcode
claude plugin details superpowers
```

**oh-my-customcode 연관**: R013 ecomode token efficiency 검증 도구로 활용 가능합니다. 자체 빌드 결과(skill/agent count + 토큰 비용)를 정량 측정하여 `guides/claude-code/14-token-efficiency.md` 최적화 결정에 근거를 제공합니다.

### `/scroll-speed` — 마우스 스크롤 속도 조정

휠 스크롤 속도를 실시간 preview와 함께 튜닝합니다. 긴 transcript나 대용량 출력 검토 시 유용.

```
/scroll-speed
```

### `/mcp` Reconnect 개선

`.mcp.json` 편집 후 CC 재시작 없이 `reconnect` 명령으로 변경사항을 반영합니다. 연결 실패 시 HTTP 상태 코드와 URL이 표시됩니다.

**oh-my-customcode 연관**: `ontology-rag` 등 MCP 서버 설정 변경 시 재시작 없이 적용 — 긴 세션 중단 없이 R011 메모리 통합을 재설정할 수 있습니다.

### Transcript View 네비게이션 단축키

transcript view에서 다음 단축키를 사용할 수 있습니다:

| 키 | 동작 |
|----|------|
| `?` | 전체 단축키 목록 표시 |
| `{` | 이전 user prompt로 이동 |
| `}` | 다음 user prompt로 이동 |
| `v` | shortcut panel 표시/숨김 toggle |

### `/context all` — Skill별 토큰 추정 정확도 개선

모델 tokenizer 기반 추정값과 반올림 표시가 적용됩니다.

**oh-my-customcode 연관**: R013 ecomode context budget 관리 (threshold: 80%)에서 각 skill이 소비하는 토큰을 더 정확히 파악할 수 있습니다. `context: fork` skill (상한 12개) 비용 모니터링에 직접 활용 가능.

**Action items**: None — 모두 additive. `/context all`로 fork skill 비용 정기 점검 권장.

## v2.1.140 (2026-05-12) — 호환성 점검

> Issue: #1134 — cc-release-monitor auto-create

### Agent tool 개선

- **`subagent_type` 매칭 완화**: case-insensitive + separator-insensitive — `"Code Reviewer"`가 `code-reviewer`로 정상 해석. oh-my-customcode는 이미 strict kebab-case 사용 → 영향 없음 (단, 외부 스킬이 비표준 표기로 호출해도 동작하게 됨).

### Slash command 안정성

- **`/goal` hanging fix**: `disableAllHooks` 또는 `allowManagedHooksOnly` 설정 환경에서 무한 대기 → 명확한 메시지 출력으로 변경. oh-my-customcode의 `omcustom:goal` 스킬은 네이티브 `/goal`과 별개 namespace이므로 직접 영향 없음.

### Settings / Background service / Plugins

- Settings 심볼릭 링크 hot-reload fix — `ConfigChange` hook 오발화 차단
- `claude --bg` idle-exit 직전 connection drop fix
- Background service 엔드포인트 보안 환경 startup timing 완화
- Remote managed settings 401 → 토큰 force-refresh 후 1회 재시도
- Managed `extraKnownMarketplaces` 자동 업데이트가 `known_marketplaces.json`에 영속화 — **관리형 환경에서 marketplace 자동 등록 정책 검토 필요**
- `/loop` 중복 wakeup 제거 — 백그라운드 작업 완료 자동 알림 활용 시 효율 개선 (자동 적용)
- Windows event-loop stall fix (`where.exe` 재호출 폭주) — macOS dev에는 영향 없음
- `Read` tool offset이 공백/`+` 접두 문자열일 때 검증 통과 — 호출 안전성 개선
- 네이티브 터미널 cursor focus 동작 개선 (UX)
- **Plugins default component folder 무시 경고**: `plugin.json`이 동일 키를 명시할 때 default 폴더(`commands/` 등)가 무시되면 `/doctor`, `claude plugin list`, `/plugin`에서 경고. **oh-my-customcode plugin 패키지가 영향 가능 — `templates/marketplace.json` + plugin.json 구조 audit 권고**.

### oh-my-customcode 연관 평가

| 변경 | 영향 | Action |
|------|------|--------|
| `subagent_type` 매칭 완화 | 영향 없음 (strict kebab-case 유지) | None |
| `/goal` hanging fix | omcustom:goal namespace 별개 | None |
| Settings/BG/Read tool fixes | 사용자 환경 안정성 향상 | None (수동적 효익) |
| `/loop` 효율 개선 | `loop` 스킬 사용 시 자동 적용 | None |
| Managed `extraKnownMarketplaces` 영속화 | 관리형 정책 환경 영향 가능 | P3 audit |
| Plugins default component folder 경고 | `plugin.json` 구조 audit 필요 | P3 audit |

**Action items**: P3 audit 2건 (관리형 marketplace 정책 + plugin.json default folder 검증). 모두 후속 release 별도 처리.

## v2.1.142 (2026-05-14) — 호환성 점검

> Issue: #1158 — CC v2.1.142 compatibility documentation

### `claude agents` 신규 플래그 — 백그라운드 세션 설정

`claude agents` 명령에 백그라운드 세션을 직접 구성하는 플래그가 추가되었습니다.

```bash
claude agents --add-dir <path>          # 추가 디렉토리 접근 권한
claude agents --settings <path>         # 커스텀 settings 파일 경로
claude agents --mcp-config <path>       # MCP 설정 파일 경로
claude agents --plugin-dir <path>       # 플러그인 디렉토리 경로
claude agents --permission-mode <mode>  # 권한 모드 지정
claude agents --model <model>           # 사용할 모델 지정
claude agents --effort <level>          # effort 레벨 지정
claude agents --dangerously-skip-permissions  # 권한 프롬프트 생략
```

**oh-my-customcode 연관**: R009 병렬 에이전트, R018 Agent Teams 고급 운영 시 활용 가능. 특히 `--permission-mode`, `--model`, `--effort` 플래그는 R006 에이전트 프론트매터의 값을 CLI 레벨에서 오버라이드하는 경로를 제공합니다. `--dangerously-skip-permissions`는 CI/unattended 환경에서 `bypassPermissions`(R010)와 동등한 효과. **Action required: None** — 기존 harness 운영에 영향 없음.

### Fast Mode 기본 모델 변경: Opus 4.7

Fast Mode 활성화 시 기본 모델이 Opus 4.6에서 **Opus 4.7**로 변경되었습니다.

```bash
# Opus 4.6으로 고정하려면 (이전 동작 유지)
export CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE=1
```

**oh-my-customcode 연관**: R006 에이전트 프론트매터에서 `model: opus`를 사용하는 에이전트(arch-documenter, arch-speckit-agent 등)와 Fast Mode 상호작용에 주의. Fast Mode 토글(`/fast`)이 활성화된 세션에서는 Opus 4.7이 자동으로 선택됩니다. R012 statusline의 모델 표기도 4.7로 반영됩니다. 모델 변경에 따른 동작 차이가 있을 경우 위 환경 변수로 고정 가능.

### Plugin root-level SKILL.md 지원

플러그인 루트에 `SKILL.md`가 존재하면 `skills/` 서브디렉토리 없이도 스킬로 노출됩니다.

**oh-my-customcode 연관**: oh-my-customcode는 `.claude/skills/<name>/SKILL.md` 패턴을 사용하므로 직접 영향 없음. 외부 플러그인이 루트 `SKILL.md`를 통해 스킬을 노출할 경우, 라우팅 스킬(R019 enrichment)이 이를 자동 감지합니다.

### `/plugin details` — LSP 서버 표시

`claude plugin details <name>` 명령의 상세 정보 패널에 플러그인이 제공하는 **LSP 서버** 목록이 추가됩니다.

**oh-my-customcode 연관**: 플러그인 인벤토리 가시성 향상. LSP 통합 플러그인(ex: context7) 사용 시 서버 상태 확인에 활용 가능. 직접적인 harness 변경 불필요.

### `/web-setup` — 기존 GitHub App 연결 교체 경고

`/web-setup` 실행 시 기존 GitHub App 연결을 대체하기 전에 경고를 표시합니다.

**oh-my-customcode 연관**: 영향 없음 (UX 안전장치, mgr-gitnerd GitHub 연동과 무관).

### `MCP_TOOL_TIMEOUT` 수정 — 원격 MCP 서버 타임아웃

`MCP_TOOL_TIMEOUT` 환경 변수가 원격 HTTP/SSE MCP 서버의 요청별 fetch 타임아웃을 실제로 높이도록 수정되었습니다 (기존 60초 상한선 해제).

```bash
export MCP_TOOL_TIMEOUT=120000  # 120초 (밀리초 단위)
```

**oh-my-customcode 연관**: `ontology-rag` 등 원격 MCP 서버를 사용하는 R019 연동에서 타임아웃 문제가 있었다면 이 변수로 해결 가능. 네트워크 지연이 큰 환경에서 MCP 도구 호출 실패율 감소 기대.

### BG 세션 / Git Worktree Edit 차단 수정

백그라운드 세션에서 기존 git worktree 내 파일 편집이 차단되던 문제가 수정되었습니다.

**oh-my-customcode 연관**: `mgr-gitnerd`가 worktree를 사용하는 브랜치 병렬 작업 시나리오에서 R009 병렬 에이전트 운영이 안정화됩니다.

### BG 세션 macOS sleep/wake 소멸 수정

macOS 절전/복귀 후 백그라운드 세션이 사라지던 문제가 수정되었습니다. 데몬이 클럭 점프를 감지하여 세션을 유지합니다.

**oh-my-customcode 연관**: R018 Agent Teams 장시간 실행 세션의 안정성 개선. 긴 병렬 작업 중 macOS 절전 시 세션 유실 방지.

### 데몬 바이너리 업그레이드 후 충돌 루프 수정

`brew upgrade` 등 바이너리 업그레이드 후 데몬이 crash-loop에 빠지던 문제가 수정되었습니다.

**oh-my-customcode 연관**: 영향 없음 (플랫폼 안정성 개선).

### Claude-in-Chrome 확장 공유 탭 없을 때 BG 에이전트 충돌 수정

**oh-my-customcode 연관**: 영향 없음 (브라우저 자동화 사용 시 환경 안정성 개선).

### `claude agents` 연결 시 링크 클릭 수정

연결된 `claude agents` 세션에서 링크 클릭 시 headless browser shim이 적용되지 않도록 수정되었습니다.

**oh-my-customcode 연관**: 영향 없음 (UX 수정).

### `claude agents` "v to open in editor" 수정

`$EDITOR`/`$VISUAL` 환경 변수를 존중하도록 수정되었습니다 (기존: 데몬 기본값 사용).

**oh-my-customcode 연관**: 영향 없음 (UX 수정).

### `claude agents` Windows 네트워크 드라이브 데드락 수정

**oh-my-customcode 연관**: macOS 개발 환경에는 영향 없음.

### Apple Terminal 256색 배경색 번짐 수정

`claude agents` 세션 연결 시 256색 터미널에서 배경색이 번지던 문제가 수정되었습니다.

**oh-my-customcode 연관**: 영향 없음 (터미널 렌더링 수정).

### `claude --bg --dangerously-skip-permissions` 유지 수정

retire/wake 사이클 후에도 `--dangerously-skip-permissions` 플래그가 유지되도록 수정되었습니다.

**oh-my-customcode 연관**: R010 unattended 실행 안정성 개선. 장시간 백그라운드 에이전트 실행 시 권한 모드 드롭 방지.

### oh-my-customcode 연관 평가

| 변경 | 영향 | Action |
|------|------|--------|
| `claude agents` 신규 플래그 | 고급 세션 구성 가능 | None (opt-in) |
| Fast Mode 기본 모델 → Opus 4.7 | `model: opus` 에이전트 + Fast Mode 상호작용 | 필요 시 `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE=1` |
| Plugin root SKILL.md | omcustom 패턴 미해당 | None |
| `/plugin details` LSP 표시 | 인벤토리 가시성 향상 | None |
| `/web-setup` 교체 경고 | UX 안전장치 | None |
| `MCP_TOOL_TIMEOUT` 수정 | R011/R019 MCP 타임아웃 해결 | 필요 시 환경 변수 설정 |
| BG + git worktree Edit 차단 수정 | R009 worktree 병렬 작업 안정화 | None |
| BG macOS sleep/wake 소멸 수정 | R018 장시간 세션 안정성 | None |
| 데몬 crash-loop 수정 | 플랫폼 안정성 | None |
| 기타 버그 수정 (Chrome ext, links, editor, Windows, 256색, BG permissions) | 환경별 안정성 개선 | None |

**Action items**: Fast Mode를 사용하는 경우 Opus 4.7 전환 영향을 확인하고, 필요 시 `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE=1`로 고정. `MCP_TOOL_TIMEOUT` 설정이 필요한 환경에서는 선택적으로 적용.

## v2.1.143 (2026-05-15) — 호환성 점검

> Issue: #1166 — CC v2.1.143 compatibility documentation

### Plugin dependency enforcement

`claude plugin disable` now refuses to disable a plugin when another enabled plugin depends on it, and prints a copy-pasteable disable-chain hint. `claude plugin enable` force-enables transitive dependencies.

**oh-my-customcode 연관**: 필수/권장 플러그인(superpowers, context7, elements-of-style 등)을 함께 운영할 때 의존성 순서 실수가 줄어듭니다. 플러그인 비활성화 자동화는 실패 메시지의 disable-chain 힌트를 그대로 따르도록 해야 합니다. 직접 harness 변경 불필요.

### `/plugin` marketplace projected context cost

Marketplace browse pane now shows projected context cost estimates per turn and per invocation.

**oh-my-customcode 연관**: R013 ecomode 및 토큰 효율 감사에서 플러그인 선택 근거가 개선됩니다. `/plugin details`와 함께 플러그인 도입 전 비용 점검에 활용합니다.

### `worktree.bgIsolation: "none"`

New setting lets background sessions edit the working copy directly without `EnterWorktree` for repositories where worktrees are impractical.

```json
{
  "worktree": {
    "bgIsolation": "none"
  }
}
```

**oh-my-customcode 연관**: R009/R018 병렬 작업에서 worktree가 불가능한 저장소의 fallback 옵션입니다. 같은 working copy를 공유하므로 충돌 위험이 있습니다. 사용 전 `git status --short --branch`를 확인하고, 병렬 파일 소유권을 명확히 나누는 경우에만 opt-in 하세요.

### PowerShell execution policy bypass

PowerShell tool now passes `-ExecutionPolicy Bypass`. Opt out with:

```bash
export CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY=1
```

**oh-my-customcode 연관**: Windows 환경에서 hook/script 실행 호환성이 좋아집니다. 보수적 enterprise policy 환경에서는 위 opt-out을 문서화하세요.

### Background sessions preserve model and effort

Background sessions now preserve the model and effort level set after waking from idle. Shift+Tab in attached agent sessions now includes auto mode in the cycle.

**oh-my-customcode 연관**: R006 agent frontmatter의 `model`/`effort`와 장시간 R018 세션 운영이 더 안정적입니다. 별도 변경 없음.

### Fixes relevant to agent harnesses

- Corrupt `.credentials.json` with non-array `scopes` no longer hangs startup or silently aborts OAuth token refresh.
- Stop hooks that block repeatedly now end the turn with a warning after 8 consecutive blocks. Override with `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`.
- Esc/Ctrl+C cancels pending `/loop` wakeup while idle.
- `/goal` evaluator no longer fires while background shells or delegated subagents are still running.
- `NO_COLOR`/`FORCE_COLOR` in settings env now apply to subprocesses only, preserving Claude Code UI colors.
- Agent view avoids repeated PowerShell processes on Windows.
- `/bg` without a prompt now waits for input instead of sending `continue`.
- `--agent <name>` can find plugin-contributed agents without the `plugin:` prefix.

### oh-my-customcode 연관 평가

| 변경 | 영향 | Action |
|------|------|--------|
| Plugin dependency enforcement | 플러그인 disable/enable 순서 안전 | None |
| Marketplace context cost | R013 비용 점검 개선 | Use in token audits |
| `worktree.bgIsolation: "none"` | worktree 불가 repo fallback | Opt-in only with file ownership discipline |
| PowerShell policy bypass | Windows script 호환성 | Enterprise opt-out 문서화 |
| BG model/effort persistence | 장시간 에이전트 안정성 | None |
| Stop hook block cap | hook 무한루프 안전 | Hook 테스트 시 8회 cap 인지 |
| `/goal`, `/loop`, `/bg`, plugin agent fixes | autonomous workflow 안정성 | None |

**Action items**: 직접 변경 불필요. `worktree.bgIsolation: "none"`은 충돌 위험이 있으므로 기본값으로 권장하지 않고, R009 병렬 작업에서는 기존 worktree 격리를 우선합니다.

## v2.1.141 (2026-05-13) — 호환성 점검

> Issue: #1137 — CC v2.1.141 compatibility documentation

### 훅 시스템: `terminalSequence` 필드

훅 JSON 출력에 `terminalSequence` 필드가 추가되었습니다. 훅이 터미널을 제어하지 않고도 데스크탑 알림, 창 제목 변경, 터미널 벨을 발생시킬 수 있습니다.

```json
{
  "terminalSequence": "\x1b]0;[oh-my-customcode] 작업 완료\x07"
}
```

**oh-my-customcode 연관**: R012 HUD 이벤트 채널(stderr hooks)의 보완 수단. 현재 HUD는 stderr를 통해 에이전트 스폰 이벤트를 알리는데, `terminalSequence`를 통해 창 제목(window title)을 태스크 상태로 업데이트하거나 긴 병렬 작업 완료 시 벨 신호를 보내는 활용이 가능합니다. **훅 수정은 별도 보안 승인이 필요** — `.claude/hooks/` 변경 시 사용자 명시 승인 필요 (R001).

### 플러그인 설치: `CLAUDE_CODE_PLUGIN_PREFER_HTTPS`

GitHub 플러그인 소스를 SSH 대신 HTTPS로 클론하는 환경 변수가 추가되었습니다.

```bash
export CLAUDE_CODE_PLUGIN_PREFER_HTTPS=1
claude plugin install superpowers
```

**oh-my-customcode 연관**: GitHub SSH 키가 없는 CI 환경이나 기업 방화벽 환경에서 oh-my-customcode 플러그인 설치 시 활용. CLAUDE.md 외부 의존성 섹션의 설치 명령어에는 변경 불필요 (HTTPS는 opt-in).

### 워크로드 아이덴티티: `ANTHROPIC_WORKSPACE_ID`

Federation 규칙이 둘 이상의 workspace를 커버하는 경우, 발급 토큰을 특정 workspace로 스코핑하는 환경 변수입니다.

```bash
export ANTHROPIC_WORKSPACE_ID=ws_xxxxxxxxxxxx
```

**oh-my-customcode 연관**: 멀티 workspace 엔터프라이즈 환경에서 R001(안전 규칙) 준수 측면의 워크스페이스 격리 강화. 현재 단일 workspace 사용자에게는 영향 없음.

### `claude agents --cwd <path>` — 디렉토리 스코프 세션 목록

`claude agents` 명령이 `--cwd` 플래그를 지원합니다. 특정 디렉토리로 세션 목록을 필터링합니다.

```bash
claude agents --cwd /workspace/repos/oh-my-customcode
claude agents --cwd ~/projects/my-service
```

**oh-my-customcode 연관**: R009 병렬 에이전트 모니터링 시 노이즈 감소. 모노레포 또는 멀티 프로젝트 환경에서 현재 프로젝트 에이전트만 추적 가능. `guides/claude-code/13-cli-flags.md`에 `--cwd` 플래그 추가 권장 (별도 P3).

### `/feedback` 최근 세션 포함 지원

`/feedback` 명령이 최근 24시간 또는 7일 세션을 포함할 수 있게 되었습니다. 현재 세션을 넘나드는 이슈 제보 시 유용합니다.

**oh-my-customcode 연관**: 멀티 세션에 걸친 에이전트 동작 이슈(R016 위반 패턴 등)를 Anthropic에 제보할 때 재현 컨텍스트를 자동 포함. 직접적인 harness 변경 불필요.

### Rewind 메뉴: "Summarize up to here"

Rewind 메뉴에 이전 턴까지의 컨텍스트를 압축하되 최근 대화를 보존하는 옵션이 추가되었습니다.

**oh-my-customcode 연관**: R013 ecomode context budget 관리와 상호 보완. 수동 context 압축 도구로 활용 가능 (PreCompact/PostCompact 훅 — R006 Hook Event Types). `sys-memory-keeper`가 세션 종료 시 메모리를 저장하는 R011 패턴과 함께 사용하면 중요 컨텍스트 유실 없이 압축 가능.

### Auto mode 권한 다이얼로그 개선

`permissions.ask` 규칙이 권한 프롬프트를 트리거한 경우, 다이얼로그가 그 이유를 명시적으로 표시합니다.

**oh-my-customcode 연관**: R002 권한 규칙 디버깅 개선. `bypassPermissions` 모드에서 예상치 못한 권한 프롬프트 발생 시 원인 파악이 쉬워짐. 개발자가 `.claude/hooks/hooks.json` 또는 settings의 `permissions` 설정을 진단하는 데 직접 도움.

### IDE 연결 시 "view diff in your IDE" 복원

파일 편집 권한 프롬프트에서 IDE 연결 상태일 때 "view diff in your IDE" 옵션이 복원되었습니다.

**oh-my-customcode 연관**: 영향 없음 (UX 복원, harness 연동 없음).

### `/bg` 백그라운드 에이전트 권한 모드 유지

`/bg` 또는 `←←`로 실행된 백그라운드 에이전트가 기본값으로 되돌아가지 않고 현재 세션의 권한 모드를 유지합니다.

**oh-my-customcode 연관**: R010 `bypassPermissions` 맥락에서 중요한 개선. 이전에는 `/bg`로 에이전트를 분리하면 `bypassPermissions` 설정이 유실되어 unattended 실행 중 권한 프롬프트가 발생할 수 있었습니다. **v2.1.141+에서는 `/bg` 플로우에서 권한 모드 드롭이 더 이상 발생하지 않음** — R010 Universal bypassPermissions 규칙에 따라 Agent tool 호출의 `mode: "bypassPermissions"`는 CC 2.1.212 미만에서 필요하고 2.1.212+에서는 무시되지만 호환을 위해 계속 전달하며, `/bg` 전환 시 추가 workaround 불필요.

### `claude agents`: 백그라운드 셸 잔류 에이전트 상태 수정

작업을 완료했으나 백그라운드 셸이 계속 실행 중인 에이전트가 Working 대신 Completed 상태로 올바르게 표시됩니다.

**oh-my-customcode 연관**: R009 병렬 에이전트 상태 가시성 개선. `claude agents`로 병렬 작업 모니터링 시 허위 Working 상태로 인한 혼란 감소.

### 장시간 thinking 중 스피너 피드백 개선

긴 reasoning 구간에서 스피너 표시가 개선되었습니다.

**oh-my-customcode 연관**: 영향 없음 (UX 개선, opus/opusplan 모델 사용 에이전트에서 체감 가능).

### oh-my-customcode 연관 평가

| 변경 | 영향 | Action |
|------|------|--------|
| `terminalSequence` 훅 필드 | R012 HUD 보완 가능 | P3: 창 제목 업데이트 hook 검토 |
| `CLAUDE_CODE_PLUGIN_PREFER_HTTPS` | CI/기업 환경 플러그인 설치 | None (opt-in) |
| `ANTHROPIC_WORKSPACE_ID` | 멀티 workspace 환경 | None (단일 workspace) |
| `claude agents --cwd` | 프로젝트별 세션 필터링 | P3: cli-flags 가이드 업데이트 |
| `/feedback` 세션 범위 확장 | 이슈 제보 개선 | None |
| Rewind "Summarize up to here" | R013 수동 context 압축 | None |
| Auto mode 권한 다이얼로그 | R002 디버깅 개선 | None (수동적 효익) |
| IDE diff 옵션 복원 | UX 복원 | None |
| `/bg` 권한 모드 유지 | R010 `/bg` 플로우 안전성 향상 | **R010 규칙 노트 업데이트** |
| `claude agents` Completed 상태 수정 | R009 상태 가시성 개선 | None |
| thinking 스피너 개선 | UX | None |

**Action items**: P3 2건 (`terminalSequence` hook 검토, cli-flags 가이드 `--cwd` 추가). R010 규칙 문서에 `/bg` 권한 모드 유지 노트 추가 (이번 release에서 처리).

---

## Known Limitations

### `.gitignore` 중첩 `.md` 파일 패턴 제한

현재 `.gitignore`에는 다음 패턴이 설정되어 있습니다:

```gitignore
docs/superpowers/plans/*
!docs/superpowers/plans/*.md
```

이 패턴은 `docs/superpowers/plans/` **직접 자식** `.md` 파일만 추적합니다. git 시맨틱상 부모 디렉토리가 이미 제외(`*`)되면, 자식 디렉토리 내 파일의 `!` 부정 패턴이 효력을 발휘하지 않습니다. 예를 들어 `docs/superpowers/plans/subdir/plan.md`는 추적되지 않습니다.

**현재 영향**: 없음. `release-plan` 스킬은 `docs/superpowers/plans/YYYY-MM-DD-<name>.md` 플랫 경로만 생성합니다. 중첩 `.md` 파일 추적이 필요해질 경우의 수정 방안:

```gitignore
docs/superpowers/plans/**
!docs/superpowers/plans/*.md
!docs/superpowers/plans/<subdir>/*.md  # 추적이 필요한 서브디렉토리 명시
```

> Issue: #1147 — 문서화 전용, 코드 변경 없음.

---

## Action Items Summary

### Action items 작성 지침

측정 결과를 코멘트나 규칙의 근거로 사용하기 전에 검증 행렬이 필요한 조건을 모두 포함하는지 확인하십시오. 결과에 영향을 줄 수 있는 변수(사용자 scope 값, 모델, 세션 유형 등)를 나열하고, 각 변수마다 다른 조건을 유지한 채 해당 값만 바꾼 대조 실험을 최소 한 번 포함하십시오. 수행하지 않은 조건은 미측정으로 표시하고 일반화의 근거에서 제외하십시오.

결과를 일반화하는 문장에는 실제로 측정한 조건을 함께 명시하십시오. 관측된 결과의 주체와 적용 범위를 구분하고, 값 변경에 따른 결과 차이가 확인된 범위를 넘어 인과관계를 단정하지 마십시오. 검증 행렬이 불완전하면 추가 측정이 필요한 조건을 action item에 기록하십시오.

| Version | oh-my-customcode action | Priority |
|---------|------------------------|----------|
| v2.1.117 | None (additive) | — |
| v2.1.118 | Evaluate hooks `type: mcp_tool` for R022/R011 | P3 follow-up |
| v2.1.119 | Audit `--print` CI with disallowedTools agents | P3 follow-up |
| v2.1.139 | None (additive). `/context all` fork skill 비용 모니터링 권장 | P3 follow-up |
| v2.1.140 | P3 audit: managed `extraKnownMarketplaces` 영속화 + plugin.json default folder 무시 경고 | P3 follow-up |
| v2.1.141 | P3: `terminalSequence` hook 검토 + cli-flags `--cwd` 추가. R010 `/bg` 권한 모드 유지 노트 추가 (완료) | P3 follow-up |
| v2.1.142 | Fast Mode Opus 4.7 전환 확인 (필요 시 `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE=1`). `MCP_TOOL_TIMEOUT` 선택적 설정. | P3 follow-up |
| v2.1.143 | 직접 변경 불필요. `worktree.bgIsolation: "none"` opt-in 시 파일 소유권 규율 필수. Stop hook 8회 block cap 인지. | P3 follow-up |
| v2.1.144 | 호환 가능. CLAUDE.md `omcustomMinClaudeCode` v2.1.121 유지. macOS bg session FDA crash fix 확인. | None |
| v2.1.145 | docs-only. `claude agents --json` HUD 강화, Stop/SubagentStop hook `background_tasks`/`session_crons` 활용, status line GitHub PR 통합 — 별도 follow-up 권장. | P3 follow-up |
| v2.1.146 | docs-only. `/simplify`→`/code-review` 리네임 + effort level, AskUserQuestion auto-mode normalization, MCP pagination 안정성, `CLAUDE_CODE_SUBAGENT_MODEL` 자식 프로세스 전파 fix. | None |
| v2.1.147 | `Workflow` 도구(`CLAUDE_CODE_WORKFLOWS=1`) 추가 — /pipeline과 개념 중첩, 통합 검토 후보. `/simplify`→`/code-review` 개명. plugin agent 복수 `Agent()` 타입 fix. | P3 follow-up |
| v2.1.148 | Bash 도구 exit 127 regression(v2.1.147 도입) 수정 — v2.1.147 사용 시 즉시 업그레이드 권장. | None |
| v2.1.149 | `/usage` per-category(skills/subagents/plugins/MCP) breakdown, GFM 체크박스 렌더링, worktree sandbox allowlist fix, `find` macOS vnode crash fix. | P3 follow-up |
| v2.1.150 | 내부 인프라 개선만, 사용자 대면 변경 없음. 조치 불필요. | None |
| v2.1.152 | `disallowed-tools` in skill frontmatter (R002/R006), `/reload-skills`, `SessionStart reloadSkills` — no harness change needed. | None |
| v2.1.153 | statusline `COLUMNS`/`LINES` env (R012), `skipLfs` marketplace option, `claude agents` autocomplete improvement. | P3 follow-up |
| v2.1.154 | Opus 4.8 + `opus48` alias (R006), dynamic workflows (R009/R018), lean system prompt default, `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE` deprecated 06/01. | P3 follow-up |
| v2.1.156 | Opus 4.8 thinking-block API-error fix — no harness change needed. | None |
| v2.1.159 | 내부 인프라 개선만, 사용자 대면 변경 없음. 조치 불필요. | None |
| v2.1.160 | `acceptEdits` 환경은 build-tool config 파일 쓰기 시 추가 prompt 인지 필요. bypassPermissions 사용 시 영향 없음. single-file grep → read-before-edit 충족(토큰 효율 개선). | `acceptEdits` 환경 주의 |
| #1241 | Agent tool malformed-parsing on long/special-char prompts — mitigations documented in Known Platform Issues. | See below |

## v2.1.144 (2026-05-19) — 호환성 점검

> Issue: #1187 — CC v2.1.144 compatibility documentation

### `/resume` 백그라운드 세션 지원

`claude --bg` 또는 agent view로 시작된 세션이 `/resume` 목록에 표시됩니다 (`bg` 배지로 구분).

**oh-my-customcode 연관**: R018 Agent Teams 장시간 세션 및 `/bg` 플로우 복귀가 편리해집니다. 직접 변경 불필요.

### 백그라운드 subagent 완료 알림에 경과 시간 추가

백그라운드 subagent 완료 알림에 "Agent completed · 3h 2m 5s" 형태로 경과 시간이 표시됩니다.

**oh-my-customcode 연관**: R009 병렬 에이전트 성능 추적에 유용. `claude agents` 뷰에서 장시간 실행 감지(2x+ 지속 시 split 권장 — R009 Adaptive Parallel Splitting)에 활용 가능.

### `/plugin` Browse/Discover pane 마지막 업데이트 시각 표시

플러그인 마지막 업데이트 시각이 표시됩니다.

**oh-my-customcode 연관**: 필수/권장 플러그인(superpowers, context7 등) 버전 신선도 모니터링에 유용. 직접 변경 불필요.

### `/model` 현재 세션만 변경 (`d` 키로 새 세션 기본값 설정)

`/model`이 현재 세션만 변경하며, `d` 키로 새 세션 기본값을 별도 설정합니다.

**oh-my-customcode 연관**: R006 agent frontmatter `model:` 설정이 세션 기본값과 독립적으로 동작하는 동작과 정합. 직접 변경 불필요.

### "extra usage" → "usage credits" 명명 변경

`/extra-usage` → `/usage-credits` (구 명령 호환 유지).

**oh-my-customcode 연관**: CLAUDE.md 슬래시 커맨드 표 및 가이드 문서에서 `/extra-usage` 언급이 있다면 `/usage-credits`로 업데이트 권장. 현재 oh-my-customcode 문서에는 해당 커맨드 직접 노출 없음 — 영향 없음.

### 시작 시 `api.anthropic.com` 도달 불가 시 타임아웃 개선

75초 멈춤 → 15초 timeout으로 수정. captive portal/firewall/VPN 환경에서 시작 지연 대폭 감소.

**oh-my-customcode 연관**: R001 안전 규칙 및 네트워크 제한 환경에서의 CI 실행 안정성 개선. 직접 변경 불필요.

### 터미널 렌더링 수정

- 윈도 리사이즈 누락 후 터미널 출력 깨짐 → 다음 프레임에 self-heal (Ctrl+L 불필요)
- 긴 세션의 점진적 터미널 디스플레이 손상 수정
- VS Code 스피너 애니메이션 색상 수 감소로 렌더링 글리치 완화

**oh-my-customcode 연관**: R012 HUD statusline 및 장시간 병렬 에이전트 세션 가독성 개선. 직접 변경 불필요.

### macOS 배경 세션 "exit 1 before init" crash 수정 (Full Disk Access 영역)

macOS Full Disk Access 권한 영역에서 배경 세션이 초기화 전에 exit 1로 종료되던 v2.1.143 regression이 수정되었습니다.

**oh-my-customcode 연관**: R011 메모리 동작 영향 없음. macOS 환경에서 `/bg` 기반 자동화 실행 안정성 복원.

### oh-my-customcode 연관 평가

| 변경 | 영향 영역 | Action |
|------|----------|--------|
| `/resume` bg 세션 표시 | R018 세션 복귀 편의성 | None |
| 백그라운드 subagent 경과 시간 | R009 성능 추적 | None (수동 활용 가능) |
| `/plugin` 업데이트 시각 | 플러그인 신선도 확인 | None |
| `/model` 세션 vs 기본값 분리 | R006 model 설정과 정합 | None |
| `/usage-credits` 명명 변경 | 문서 참조 | None (현재 노출 없음) |
| 15초 startup timeout | CI/네트워크 환경 안정성 | None |
| 터미널 렌더링 수정 | R012 HUD 가독성 | None |
| macOS bg session crash fix | R011 메모리, `/bg` 플로우 | None |

**Action items**: 호환 가능. CLAUDE.md `omcustomMinClaudeCode` 헤더는 v2.1.121 유지 (신규 기능 의존 없음).

---

## v2.1.145 (2026-05-19) — 호환성 점검

> Issue: #1191 — CC v2.1.145 compatibility documentation

### `claude agents --json` — 라이브 세션 JSON 출력

`claude agents --json` 플래그로 라이브 Claude 세션 목록을 JSON으로 출력합니다. tmux-resurrect, status bar, session picker 등 외부 스크립팅 통합에 활용할 수 있습니다.

**oh-my-customcode 연관**: R012 HUD/statusline 강화 후보. `.claude/statusline.sh`가 `claude agents --json`을 파싱하여 활성 에이전트 수를 status bar에 표시하는 통합이 가능합니다. 별도 follow-up 권장 (P3).

### OTEL `agent_id` / `parent_agent_id` 속성 + 배경 subagent span nesting 수정

`claude_code.tool` OTEL span에 `agent_id`와 `parent_agent_id` 속성이 추가되었습니다. 배경 subagent span nesting도 수정되었습니다.

**oh-my-customcode 연관**: `monitoring-setup` 스킬 및 R018 Agent Teams 트레이싱에서 에이전트 계층 구조 추적이 개선됩니다. 호환 가능 — 기존 OTEL 설정 변경 불필요.

### Status line JSON에 GitHub repo/PR 정보 자동 포함

`.claude/statusline.sh`가 JSON 입력을 받는 경우 GitHub repo 및 PR 정보가 자동 포함됩니다.

**oh-my-customcode 연관**: R012 statusline 강화 가능. 현재 `.claude/statusline.sh`가 branch 정보를 표시하는데, GitHub PR 번호/상태를 추가로 표시하는 통합이 가능합니다. 별도 follow-up 권장 (P3).

### `/plugin` Discover/Browse 화면에 설치 전 상세 정보 표시

설치 전 commands/agents/skills/hooks/MCP/LSP 서버 목록을 확인할 수 있습니다.

**oh-my-customcode 연관**: R013 ecomode 및 토큰 효율 측면에서 플러그인 도입 전 비용/기능 점검 개선. 직접 변경 불필요.

### `claude agents` 탭 제목에 awaiting-input 카운트 표시

**oh-my-customcode 연관**: R009 병렬 에이전트 모니터링 개선. 사용자 입력 대기 에이전트를 탭 제목에서 즉시 확인 가능.

### Stop / SubagentStop hook 입력에 `background_tasks`, `session_crons` 필드 추가

Stop 및 SubagentStop hook의 입력 JSON에 `background_tasks`와 `session_crons` 필드가 추가되었습니다.

**oh-my-customcode 연관**: `.claude/hooks/` 내 `feedback-collector.sh`(`b95cf76b` 기준, v2.0.51에서 제거) 및 Stop hook 스크립트와 호환됩니다 (옵션 필드이므로 기존 스크립트 영향 없음). hook input schema를 활용하는 고급 패턴(background task 완료 확인 등)에서 활용 가능 — 별도 follow-up 권장.

### Bash 명령 bare variable assignment 자동 승인 우회 취약점 수정

non-allowlisted env var의 bare variable assignment가 자동 승인을 우회하던 취약점이 수정되었습니다.

**oh-my-customcode 연관**: R002 권한 규칙 강화. `bypassPermissions` 모드 하 Bash 도구 사용 시 의도치 않은 환경 변수 주입 경로가 차단됩니다. 직접 harness 변경 불필요.

### Agent Teams non-ASCII teammate name 수정

Agent Teams 멤버 이름에 non-ASCII 문자(한국어 포함)가 포함된 경우의 버그가 수정되었습니다.

**oh-my-customcode 연관**: R018 Agent Teams에서 한국어 멤버 이름을 사용하는 경우 영향. v2.1.145로 업그레이드 후 검증 권장.

### 기타 수정

- 슬래시 커맨드/`@`-mention 제안 목록에 마우스 hover/click 지원 (fullscreen)
- 터미널 리사이즈/리포커스 후 스피너/경과시간 freeze 수정
- Task list random order 수정
- MCP prompt slash command missing argument 에러 메시지 개선

**oh-my-customcode 연관**: 영향 없음 (UX/안정성 개선).

### oh-my-customcode 연관 평가

| 변경 | 영향 영역 | 상태 |
|------|----------|------|
| `claude agents --json` | R012 HUD/statusline 통합 가능 | P3 follow-up 권장 |
| OTEL `agent_id`/`parent_agent_id` + bg subagent nesting | `monitoring-setup` 스킬 / R018 Agent Teams 트레이싱 | 호환, 후속 검토 |
| Stop/SubagentStop hook의 `background_tasks`, `session_crons` 필드 | `feedback-collector.sh` 호환 OK (옵션 필드; `b95cf76b` 기준, v2.0.51에서 제거) | hook input schema 갱신 후보 |
| Status line JSON에 GitHub repo + PR 정보 | `.claude/statusline.sh` 강화 가능 (R012) | P3 follow-up 권장 |
| Bare variable assignment auto-approve bypass fix | R002 permissions 강화 | 호환 |
| Agent Teams non-ASCII teammate name fix | R018 한국어 멤버 사용 시 영향 | v2.1.145 업그레이드 후 검증 권장 |
| `/plugin` 상세 정보 사전 표시 | R013 플러그인 비용 점검 | None |
| `claude agents` awaiting-input 카운트 | R009 병렬 모니터링 개선 | None |
| 기타 UX/안정성 수정 | 일반 개선 | None |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보 (별도 이슈로 등록 권장):
  1. `claude agents --json`을 활용한 HUD 강화 (R012)
  2. Hook input schema에 `background_tasks` / `session_crons` 활용
  3. Status line JSON GitHub PR 정보 통합 (R012)

---

## v2.1.146 (2026-05-21) — 호환성 점검

> Issue: #1205 — Claude Code v2.1.146 compatibility documentation

### `/simplify` → `/code-review` 리네임 (+ effort level)

기존 `/simplify` 슬래시 커맨드가 `/code-review`로 리네임되었습니다. effort level을 인수로 지정할 수 있습니다 (예: `/code-review high`).

**oh-my-customcode 연관**: 내부 `dev-review` 스킬과 명칭이 다르며 충돌 없음. 사용자가 네이티브 `/code-review`와 omcustom `dev-review` 스킬을 혼동하지 않도록 구분 안내가 필요할 수 있습니다 (별도 follow-up 후보). 직접 harness 변경 불필요.

### Auto mode `AskUserQuestion` 억제 해제

Auto mode에서 user 또는 skill이 명시적으로 요청한 경우 `AskUserQuestion` 호출이 더 이상 억제되지 않습니다.

**oh-my-customcode 연관**: R015 intent transparency의 ambiguity-gate 패턴이 정상 작동합니다. 신뢰도 < 70% 구간에서 `AskUserQuestion`을 통한 명시적 확인 요청이 auto mode에서도 동작하므로 R015 오탐(ambiguous routing 무음 처리)이 감소합니다. 호환, 개선.

### MCP `resources/list`, `resources/templates/list`, `prompts/list` 페이지네이션 수정

1페이지 이후의 항목이 누락되던 버그가 수정되었습니다.

**oh-my-customcode 연관**: `ListMcpResourcesTool` 페이지네이션 안정성이 개선됩니다. `ontology-rag` 등 R019 MCP 서버에서 리소스 목록이 많은 경우 전체 항목이 정상 조회됩니다. 호환, 개선.

### `CLAUDE_CODE_SUBAGENT_MODEL` 자식 프로세스 전파 수정

`CLAUDE_CODE_SUBAGENT_MODEL` 환경 변수가 다중 에이전트 세션의 자식 프로세스에 전파되지 않던 버그가 수정되었습니다.

**oh-my-customcode 연관**: R010 + R018 Agent Teams 멤버 모델 일관성에 직접 영향. `CLAUDE_CODE_SUBAGENT_MODEL`을 설정한 환경에서 Agent Teams 멤버가 지정 모델을 올바르게 사용하는지 v2.1.146 업그레이드 후 검증 권장. 호환, 검증 권장.

### Windows 관련 수정 (macOS 영향 없음)

- Windows PowerShell `pwsh` winget/Store 설치 실패 fix (v2.1.124 regression)
- Windows Terminal background session strobing fix
- Windows NTFS junction background-job worktree 안전성 개선
- GNOME Terminal right/middle-click paste fix

**oh-my-customcode 연관**: macOS 개발 환경에는 직접 영향 없음.

### 기타 수정

- `/background` skill-or-custom-slash-only 입력 수용 fix → `/bg` 플로우(R010 Universal bypassPermissions) 개선
- Backgrounded sessions tool permission "don't ask again" 재요청 fix → R010 bypassPermissions 안정성 개선
- Auto-updater 상태줄 fail 시 현재 버전 표시 fix → R012 statusline 영향 없음 (별도)
- Agent SDK 스트리밍 세션 종료 시 uncaught exception fix → agent-sdk-* 플러그인 영향 가능, 모니터 권장
- `forceLoginOrgUUID`/`forceLoginMethod` managed-settings enforcement fix → R002 직접 영향 없음
- Auto-updater 일시적 네트워크 실패 retry 개선
- 대용량 파일 편집 diff 렌더링 성능 개선
- `/theme` color editor + "New custom theme" Esc 미응답 fix

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| `/simplify` → `/code-review` 리네임 + effort level | 내부 `dev-review` skill과 명칭 다름, 충돌 없음 | 호환, 별도 조치 없음 |
| Auto mode `AskUserQuestion` 억제 해제 | R015 intent transparency, ambiguity-gate 정상 작동 | 호환, 개선 |
| MCP 페이지네이션 수정 | `ListMcpResourcesTool` 페이지네이션 안정성 | 호환, 개선 |
| `CLAUDE_CODE_SUBAGENT_MODEL` 자식 프로세스 전파 fix | R010 + R018 Agent Teams 멤버 모델 일관성 개선 | 호환, 검증 권장 |
| `/background` 입력 수용 fix | `/bg` 플로우 개선 | 호환, 개선 |
| Backgrounded sessions permission "don't ask again" fix | R010 bypassPermissions 안정성 | 호환, 개선 |
| Agent SDK 스트리밍 uncaught exception fix | agent-sdk-* 플러그인 영향 가능 | 호환, 모니터 |
| Windows/터미널 관련 수정 | macOS 환경 직접 영향 없음 | 호환 |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보:
  - `CLAUDE_CODE_SUBAGENT_MODEL` 전파 동작 검증 (R018 Agent Teams 멤버 모델 일관성)
  - 외부 `/code-review`와 내부 `dev-review` skill 구분 안내 (CLAUDE.md 또는 dev-review skill 본문)
  - Agent SDK 스트리밍 fix가 agent-sdk-dev 플러그인에 미치는 영향 모니터

---

## v2.1.147 (2026-05-21) — 호환성 점검

> Issue: #1216 — Claude Code v2.1.147 compatibility documentation

### `Workflow` 도구 추가 (기본 off)

deterministic multi-agent orchestration을 위한 새 `Workflow` 도구가 추가되었습니다. `CLAUDE_CODE_WORKFLOWS=1` 환경 변수로 활성화할 수 있으며, 기본값은 비활성입니다.

**oh-my-customcode 연관**: oh-my-customcode `/pipeline` 스킬(`.claude/skills/pipeline/workflows/*.yaml` 기반)과 개념적으로 중첩됩니다. 향후 네이티브 `Workflow` 도구 통합 검토 후보이나, 현재 기본 off이므로 영향 없음. 호환.

### `/simplify` → `/code-review` 개명 (+ effort level, `--comment`)

기존 `/simplify` 슬래시 커맨드가 `/code-review`로 개명되었습니다. 선택한 effort 수준으로 correctness 버그를 보고하며(`/code-review high`), `--comment` 플래그로 inline PR 코멘트를 게시할 수 있습니다. 기존 cleanup-and-fix 동작은 제거되었습니다.

**oh-my-customcode 연관**: CC 빌트인 `/code-review`와 내부 `dev-review`/`code-review` 스킬의 명칭 혼동 방지 안내가 필요합니다. v2.1.146에서 최초 리네임된 내용의 연속입니다. `.claude/skills/intent-detection/patterns/agent-triggers.yaml`의 `skill-simplify` 라우팅 엔트리는 내부 스킬 라우팅이므로 CC 빌트인 제거와 무관하나, 명명 혼동 방지를 위해 점검이 권장됩니다.

### REPL 및 Workflow 도구 샌드박스 강화

prototype-pollution 및 thenable 기반 escape에 대한 샌드박스 보안이 강화되었습니다.

**oh-my-customcode 연관**: R001 안전 규칙과 정합. 보안 강화이므로 호환, 개선.

### plugin agent 복수 `Agent(...)` 타입 fix

plugin agents가 `tools:` frontmatter에 복수 `Agent(...)` 타입을 선언 시 마지막 항목만 남기고 나머지를 드롭하던 버그가 수정되었습니다.

**oh-my-customcode 연관**: oh-my-customcode 에이전트 frontmatter에서 `tools:`에 복수 Agent() 타입을 선언하는 경우 이전에는 마지막만 인식되었습니다. 영향 점검이 권장됩니다.

### hook `if` 조건 매칭 버그 수정

hook `if` 조건(예: `PowerShell(git push*)`)이 매칭되지 않던 버그가 수정되었습니다 (`PowerShell(*)`만 동작했음).

**oh-my-customcode 연관**: `.claude/hooks/` 내 조건부 hook(`if` 필드 사용)의 정확한 매칭이 보장됩니다. R001 안전 규칙의 stage-blocker hook 신뢰성이 향상됩니다. 호환, 개선.

### 기타 수정

- auto-updater 개선: transient 네트워크 실패 재시도, OS 에러 코드 보고
- diff 렌더링 성능 개선
- prompt history 연속 중복 제거
- enterprise login 제한 강제 수정

**oh-my-customcode 연관**: 일반 안정성 개선. 직접 영향 없음.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| `Workflow` 도구 추가 (기본 off) | `/pipeline` 스킬과 개념 중첩, 향후 통합 후보 | 호환, follow-up 후보 |
| `/simplify` → `/code-review` 개명 | 내부 `dev-review` 스킬과 명칭 혼동 주의 | 호환, agent-triggers.yaml 점검 권장 |
| REPL/Workflow 샌드박스 강화 | R001 보안 강화 | 호환, 개선 |
| plugin agent 복수 Agent() 타입 fix | frontmatter `tools:` 복수 Agent() 선언 영향 점검 | 호환, 영향 점검 권장 |
| hook `if` 조건 매칭 fix | stage-blocker hook 신뢰성 향상 | 호환, 개선 |
| auto-updater / diff / history 개선 | 일반 안정성 | 호환 |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보:
  1. CC 빌트인 `/code-review`와 내부 `dev-review` skill 구분 안내 보강
  2. `agent-triggers.yaml`의 `skill-simplify` 엔트리 명명 혼동 방지 점검
  3. plugin agent frontmatter `tools:` 복수 Agent() 선언 영향 점검
  4. `Workflow` 도구와 `/pipeline` 스킬 통합 가능성 연구 (중장기)

---

## v2.1.148 (2026-05-22) — 호환성 점검

> Issue: #1218 — Claude Code v2.1.148 compatibility documentation

### Bash 도구 exit code 127 regression 수정 (긴급)

v2.1.147에서 도입된 regression으로, 일부 사용자에게서 Bash 도구가 모든 명령에 대해 exit code 127을 반환하던 버그가 수정되었습니다.

**oh-my-customcode 연관**: Bash 도구를 사용하는 gh, git, 빌드/테스트 명령 등 oh-my-customcode 워크플로우 전반에 영향을 줍니다. v2.1.147을 사용 중이라면 v2.1.148로 즉시 업그레이드가 권장됩니다.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| Bash exit code 127 regression fix | 모든 Bash 도구 사용 워크플로우 복구 | 즉시 업그레이드 권장 |

**Action items**:
- v2.1.147 사용 중이면 v2.1.148로 즉시 업그레이드
- 본 릴리스에서 코드 변경 없음 (docs-only)

---

## v2.1.149 (2026-05-22) — 호환성 점검

> Issue: #1219 — Claude Code v2.1.149 compatibility documentation

### `/usage` per-category 사용량 분석

`/usage`가 limits 사용량 분석을 카테고리별로 표시합니다: skills, subagents, plugins, per-MCP-server 비용 세분화.

**oh-my-customcode 연관**: R013 ecomode 토큰 추적, R012 statusline, `token-efficiency-audit` 스킬과 연관됩니다. per-MCP 비용 가시성 덕분에 `ontology-rag` 등 R019 MCP 서버의 비용을 모니터링할 수 있습니다. 호환, 개선.

### `/diff` 키보드 스크롤 지원

`/diff` 상세 뷰에서 키보드 스크롤이 지원됩니다 (arrows, j/k, PgUp/PgDn, Space, Home/End).

**oh-my-customcode 연관**: 코드 리뷰 워크플로우의 UX 향상. 직접 harness 변경 불필요.

### GFM 체크박스 렌더링

Markdown 출력이 GFM task list 체크박스(`- [ ]`/`- [x]`)를 일반 bullet 대신 체크박스로 렌더링합니다.

**oh-my-customcode 연관**: 에이전트 작업 목록(`- [ ]`/`- [x]`) 출력 가독성이 향상됩니다. 호환, 개선.

### git worktree 샌드박스 write allowlist 수정

git worktree에서 sandbox write allowlist가 main repo root 전체 대신 공유 `.git` 디렉토리만 커버하도록 수정되었습니다 (hooks/, config는 deny).

**oh-my-customcode 연관**: `EnterWorktree` 사용 시 보안이 강화됩니다. R001 안전 규칙과 정합. 호환, 보안 개선.

### Bash `find` macOS 크래시 버그 수정

Bash 도구의 `find` 명령이 macOS system file/vnode table을 소진하여 호스트를 크래시시키던 버그가 수정되었습니다.

**oh-my-customcode 연관**: Bash 도구로 대형 디렉토리를 탐색하는 oh-my-customcode 워크플로우의 호스트 안정성이 향상됩니다. 중요한 수정이므로 업그레이드가 권장됩니다.

### `/ultraplan` 및 remote session 생성 수정

작업 트리에 실제 변경이 없을 때 "Could not capture uncommitted changes"로 실패하던 버그가 수정되었습니다.

**oh-my-customcode 연관**: `/ultraplan` 및 remote session 기반 워크플로우 안정성이 향상됩니다. 호환, 개선.

### 기타 수정

- enterprise `allowAllClaudeAiMcps` managed setting 추가
- PowerShell 권한 우회 수정 (built-in `cd` 함수): macOS 환경 직접 영향 없음

**oh-my-customcode 연관**: macOS 개발 환경에는 직접 영향 없음.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| `/usage` per-category breakdown | R013 ecomode / R012 statusline / MCP 비용 가시성 | 호환, 개선 |
| `/diff` 키보드 스크롤 | 코드 리뷰 UX 향상 | 호환, 개선 |
| GFM 체크박스 렌더링 | 에이전트 작업 목록 가독성 향상 | 호환, 개선 |
| worktree sandbox write allowlist fix | EnterWorktree 보안 강화 | 호환, 보안 개선 |
| Bash `find` macOS 크래시 fix | 대형 디렉토리 탐색 호스트 안정성 향상 | 업그레이드 권장 |
| `/ultraplan` 생성 fix | remote session 워크플로우 안정성 | 호환, 개선 |
| PowerShell `cd` 권한 fix | macOS 영향 없음 | 호환 |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보:
  1. `/usage` per-MCP-server 비용 데이터를 `token-efficiency-audit` 스킬에 통합 검토
  2. R012 statusline에 per-category usage 표시 강화 검토

---

## v2.1.150 (2026-05-23) — 호환성 점검

> Issue: #1220 — Claude Code v2.1.150 compatibility documentation

### 내부 인프라 개선

내부 인프라 개선으로, 사용자 대면 변경 사항은 없습니다.

**oh-my-customcode 연관**: 코드 및 문서 변경 불필요. 추적 기록용 docs-only 항목입니다.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| 내부 인프라 개선 | 사용자 대면 변경 없음 | 조치 불필요 |

**Action items**:
- 코드 및 문서 변경 불필요 (추적 기록용 docs-only)

---

## v2.1.152 (2026-05-27) — 호환성 점검

> Issue: #1242 — CC v2.1.152 tracking

### Skill/slash-command `disallowed-tools` frontmatter (R002/R006)

Skills and slash commands can now declare `disallowed-tools` in their frontmatter to remove specific tools from the model while the skill is active.

**oh-my-customcode 연관**: R002 tool permission tiers 및 R006 skill frontmatter optional fields와 직접 연관됩니다. 특정 스킬 실행 구간에 Bash나 Write 등 위험 도구를 제거하는 세밀한 tool scope 제어가 가능해집니다. 예: 조사 전용 스킬에서 `disallowed-tools: [Bash, Write]` 선언으로 read-only 강제. 신규 스킬 작성 시 활용 권장.

### `/reload-skills` 명령 + `SessionStart reloadSkills: true`

`/reload-skills` 커맨드로 세션 재시작 없이 스킬 디렉토리를 재스캔할 수 있습니다. `SessionStart` 훅이 `reloadSkills: true`를 반환하면 훅이 설치한 스킬이 동일 세션 내에서 즉시 사용 가능합니다.

**oh-my-customcode 연관**: R006 스킬 인프라 및 SessionStart 훅(`hooks.json`)과 연관됩니다. 현재 SessionStart 훅은 HUD 초기화 및 메모리 로드에 사용되는데, 훅에서 스킬을 동적 설치하는 패턴이 필요한 경우 `reloadSkills: true`로 즉시 적용 가능합니다. 현재 하네스에서 즉시 활용 계획 없음 — 직접 변경 불필요.

### `SessionStart` 훅 세션 제목 설정

`SessionStart` 훅이 `hookSpecificOutput.sessionTitle`을 통해 세션 제목을 설정할 수 있습니다.

**oh-my-customcode 연관**: R012 HUD와 결합하여 프로젝트/에이전트 컨텍스트를 창 제목에 반영하는 것이 가능합니다. 선택적 활용.

### `MessageDisplay` 훅 이벤트

어시스턴트 메시지 텍스트를 표시 시점에 변환하거나 숨길 수 있는 새 훅 이벤트입니다.

**oh-my-customcode 연관**: 고급 HUD 커스터마이제이션 후보. `.claude/hooks/` 변경은 R001에 따라 사용자 명시 승인 필요.

### 기타 변경

- `--fallback-model` 설정 시 주 모델 불가 상태에서 세션 내 자동 fallback (오류 없이 계속)
- Auto mode opt-in consent 제거 (자동화 환경 진입 간소화)
- 터미널 렌더링 안정성 개선 다수 (툴 결과 링크 클릭, 마크다운 테이블, 포커스 모드 등)

**oh-my-customcode 연관**: `--fallback-model` 패턴은 R006 `model:` 프론트매터의 보완 수단으로 CI 환경에서 활용 가능합니다. 직접 harness 변경 불필요.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| Skill `disallowed-tools` frontmatter | R002/R006 tool scope 세밀 제어 | 신규 스킬에서 선택적 활용 (opt-in) |
| `/reload-skills` + `SessionStart reloadSkills` | R006 스킬 동적 로딩 | None (현재 즉각 활용 계획 없음) |
| `SessionStart` 세션 제목 설정 | R012 HUD 강화 후보 | P3 follow-up |
| `MessageDisplay` 훅 | HUD 고급 커스터마이제이션 | P3 follow-up |
| `--fallback-model` | CI 환경 모델 안정성 | None (opt-in) |
| 터미널 렌더링 수정 | UX 개선 | None |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보:
  1. `disallowed-tools` frontmatter를 read-only 스킬(연구·분석)에 적용 검토
  2. `SessionStart sessionTitle` hook을 R012 HUD 창 제목 통합에 활용 검토

---

## v2.1.153 (2026-05-28) — 호환성 점검

> Issue: #1243 — CC v2.1.153 tracking

### Statusline scripts `COLUMNS`/`LINES` 환경 변수 수신 (R012)

`.claude/statusline.sh`를 포함한 statusline 스크립트가 `COLUMNS`와 `LINES` 환경 변수를 받게 되어 출력을 터미널 너비에 맞게 조정할 수 있습니다.

**oh-my-customcode 연관**: R012 HUD Statusline과 직접 연관됩니다. 현재 `.claude/statusline.sh`는 고정 형식으로 출력되는데, 좁은 터미널에서 상태줄이 잘리는 문제를 `COLUMNS`를 활용하여 반응형으로 개선할 수 있습니다. 별도 follow-up 권장 (P3).

### `skipLfs` 플러그인 마켓플레이스 옵션

`github`/`git` 플러그인 마켓플레이스 소스에 `skipLfs: true` 옵션이 추가되어 Git LFS 다운로드를 건너뛸 수 있습니다.

**oh-my-customcode 연관**: 대형 LFS 에셋을 포함한 플러그인을 사용하는 환경에서 설치 속도 개선에 활용 가능합니다. 현재 oh-my-customcode 마켓플레이스 설정에는 직접 영향 없음.

### `claude agents` 자동완성 개선

dispatch 입력의 자동완성이 프로젝트 스킬뿐 아니라 네이티브 슬래시 커맨드와 번들 스킬도 제안합니다.

**oh-my-customcode 연관**: R019 라우팅 및 에이전트 디스패치 UX 개선. 네이티브 `/code-review`와 내부 `dev-review` 스킬 구분이 자동완성에서도 명확해집니다. 직접 harness 변경 불필요.

### `/model` 기본값 저장 (`s` 키로 현재 세션만 변경)

`/model` 선택이 새 세션 기본값으로 저장됩니다. 현재 세션만 변경하려면 `s` 키를 사용합니다. 기존 `d` 키는 `s` 키(`thisSessionOnly`)로 변경되었습니다.

**oh-my-customcode 연관**: R006 agent frontmatter `model:` 설정이 세션 기본값과 독립적으로 동작하는 기존 동작과 정합. keybindings.json에서 `modelPicker:setAsDefault`를 커스터마이즈한 경우 `modelPicker:thisSessionOnly`로 rename 필요.

### 기타 수정 (안정성)

- MCP 서버 frontmatter policy 적용 수정 (`--strict-mcp-config`, managed settings 정책)
- 과도한 메모리 사용 수정 (세션 파일 경로로 세션 재개 시 여러 GB)
- `Agent` 도구 `subagent_type: 'claude'` 사용 시 gitignored 경로 출력 무음 폐기 수정
- stateful MCP 서버 reconnect-loop regression 수정 (v2.1.147 도입)
- 백그라운드 세션 다수 UX/안정성 수정

**oh-my-customcode 연관**: MCP 정책 수정은 R011 native auto-memory 및 R019 ontology-rag 서버 동작에 영향 가능합니다. `subagent_type: 'claude'` gitignored 경로 수정은 R010 subagent 델리게이션 시 `.claude/outputs/` 아티팩트 채널 사용 신뢰성을 높입니다.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| Statusline `COLUMNS`/`LINES` | R012 반응형 statusline 가능 | P3 follow-up |
| `skipLfs` 마켓플레이스 옵션 | LFS 포함 플러그인 설치 개선 | None |
| `claude agents` 자동완성 | 네이티브/내부 스킬 구분 UX | None |
| `/model` 기본값 저장 (`s` 키) | R006 model 설정 정합 | keybindings.json 커스터마이즈 시 rename |
| MCP 서버 frontmatter policy 수정 | R011/R019 MCP 서버 정책 안정성 | 호환, 개선 |
| MCP 과다 메모리 사용 수정 | 장시간 세션 안정성 | 호환, 개선 |
| `subagent_type: 'claude'` gitignored 수정 | R010 아티팩트 채널 신뢰성 | 호환, 개선 |

**Action items**:
- 본 릴리스에서 코드 변경 없음 (docs-only)
- 후속 follow-up 후보:
  1. `.claude/statusline.sh`에 `COLUMNS` 기반 반응형 출력 적용 (R012)

---

## v2.1.154 (2026-05-28) — 호환성 점검

> Issue: #1244 — CC v2.1.154 tracking

> **Note**: v2.1.151 및 v2.1.155는 공개 릴리즈가 없었습니다 (Claude Code는 일부 패치 번호를 건너뜁니다).

### Opus 4.8 도입 (R006 model aliases)

Opus 4.8이 출시되었습니다. 기본 effort는 `high`이며, `/effort xhigh`로 최고 추론 강도를 활성화할 수 있습니다. Fast Mode on Opus 4.8이 표준 요금의 2배 가격에 2.5배 속도로 제공됩니다.

**oh-my-customcode 연관**: R006 model aliases 표에 `opus48` alias 추가가 필요합니다. 현재 `opus` alias는 `claude-opus-4-6`을 가리키며, Opus 4.8 사용 에이전트는 full model ID(`claude-opus-4-8`) 또는 신규 alias를 명시해야 합니다. `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE` 환경 변수는 **2026-06-01 폐기 예정** — 해당 변수를 사용하는 환경에서는 `/model claude-opus-4-6[1m]` + `/fast on`으로 전환 필요합니다.

**추천 업데이트**: R006 MUST-agent-design.md의 model aliases 표에 `opus48` → `claude-opus-4-8` 항목 추가. 별도 이슈로 추적 권장.

### Dynamic Workflows — `Workflow` 도구 (R009/R018)

`Workflow` 도구가 일반 공개되었습니다. `/workflows`로 실행 중인 워크플로우를 확인할 수 있습니다. 백그라운드에서 수십~수백 개의 에이전트를 오케스트레이션합니다.

**oh-my-customcode 연관**: R009 병렬 실행 및 R018 Agent Teams와 개념적으로 중첩됩니다. oh-my-customcode `/pipeline` 스킬(`.claude/skills/pipeline/workflows/*.yaml`)과의 통합 가능성이 높아졌습니다. 현재는 네이티브 `Workflow` 도구를 실험적으로 평가하는 단계이며, R009/R018 기존 패턴이 기본으로 유지됩니다. 중장기 통합 후보 (P2).

### Lean system prompt 기본값 변경

Lean system prompt가 Haiku, Sonnet, Opus 4.7 이하를 제외한 모든 모델의 기본값이 되었습니다.

**oh-my-customcode 연관**: Opus 4.8 기반 에이전트(arch-documenter, arch-speckit-agent 등)는 lean system prompt로 실행됩니다. system prompt 토큰이 감소하여 R013 ecomode context budget에 긍정적입니다. 직접 harness 변경 불필요.

### `AskUserQuestion` 자제 개선

Claude가 스스로 판단할 수 있는 상황에서는 multiple-choice prompt를 보내지 않도록 개선되었습니다.

**oh-my-customcode 연관**: R015 intent transparency의 ambiguity-gate 패턴과 정합. 불필요한 확인 요청 감소로 자동화 흐름이 개선됩니다.

### `/simplify` 역할 변경

`/simplify`가 이제 cleanup-only review(재사용, 단순화, 효율성)를 실행하고 수정사항을 적용합니다. `/code-review --fix`의 전체 버그 탐색 리뷰와는 별도입니다.

**oh-my-customcode 연관**: v2.1.146/v2.1.147에서 언급된 `/simplify`→`/code-review` 개명의 후속 조치입니다. 내부 `dev-review` 스킬과는 여전히 충돌 없음.

### `claude agents`: shell 명령 백그라운드 세션으로 실행

`claude agents`에서 `! <command>`를 입력하면 셸 명령이 독립 백그라운드 세션으로 실행됩니다. `claude --bg --exec '<command>'`와 동일합니다.

**oh-my-customcode 연관**: 긴 CI/빌드 명령을 백그라운드로 분리할 때 유용합니다. R010 Universal bypassPermissions와 무관 (별도 채널).

### 기타 변경

- Plugins `defaultEnabled: false` — 필요 시 명시 활성화 가능 (oh-my-customcode 필수 플러그인 영향 없음)
- Streaming tool execution 항상 활성화 (Bedrock/Vertex/Foundry 포함)
- `Stdio MCP` 서브프로세스에 `CLAUDE_CODE_SESSION_ID`, `CLAUDECODE=1` 환경 변수 전달
- `rm -rf $HOME` trailing slash 경우 위험 경로 차단 수정 (R001 보안 강화)
- 배경 에이전트 worktree 격리 guard 수정 (공유 체크아웃 write 방지)

**oh-my-customcode 연관**: `CLAUDE_CODE_SESSION_ID` 전달은 R011 native auto-memory의 세션 스코핑에 활용 가능합니다. `rm -rf $HOME` trailing slash 수정은 R001 안전 규칙 강화입니다.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| Opus 4.8 도입 | R006 model aliases 업데이트 필요 | 별도 이슈 등록 권장 (P2) |
| `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE` 폐기 (06/01) | 해당 변수 사용 환경 전환 필요 | 06/01 이전 조치 필요 |
| Dynamic Workflows | R009/R018 + `/pipeline` 스킬 통합 후보 | P2 follow-up |
| Lean system prompt 기본값 | Opus 4.8 에이전트 토큰 감소 | None (자동 적용) |
| `AskUserQuestion` 자제 | R015 ambiguity-gate 개선 | None |
| `/simplify` cleanup-only | 내부 `dev-review`와 충돌 없음 | None |
| `! <command>` bg shell | 빌드 명령 백그라운드 분리 | None (opt-in) |
| `CLAUDE_CODE_SESSION_ID` MCP 전달 | R011 MCP 세션 스코핑 | None (옵션 활용) |
| `rm -rf $HOME` trailing slash fix | R001 보안 강화 | None |
| 배경 에이전트 worktree guard fix | R009 격리 안전성 | None |

**Action items**:
- **[P2]** R006 MUST-agent-design.md model aliases 표에 `opus48` → `claude-opus-4-8` 추가 (별도 이슈 등록 권장)
- **[긴급]** `CLAUDE_CODE_OPUS_4_6_FAST_MODE_OVERRIDE` 사용 환경이 있다면 2026-06-01 전에 `/model claude-opus-4-6[1m]` + `/fast on` 패턴으로 전환
- **[P2]** Dynamic Workflows와 `/pipeline` 스킬 통합 가능성 연구

---

## v2.1.158 (2026-05-30)

### oh-my-customcode 영향

| 변경 | 영향 | 적용 |
|------|------|------|
| Auto mode가 Bedrock/Vertex/Foundry에서 Opus 4.7/4.8 지원 (`CLAUDE_CODE_ENABLE_AUTO_MODE=1`) | 멀티 클라우드 백엔드에서 auto 모드 사용 가능 | R006 permissionMode `auto` — 백엔드 무관 동작 |

## v2.1.157 (2026-05-29)

### oh-my-customcode 영향

| 변경 | 영향 | 적용 |
|------|------|------|
| `.claude/skills` 디렉토리 플러그인 자동 로드 (마켓플레이스 불필요) | 내부 스킬 배포 단순화 | 외부 의존성 설치 절차 간소화 가능 |
| `claude plugin init <name>` 스캐폴딩 추가 | 신규 플러그인 생성 도구 | mgr-creator 워크플로우 보완 |
| `settings.json` `agent` 필드가 dispatched session에서 honored (`--agent` override) | 메인 스레드 에이전트 지정 가능 | R006 main-thread agent 참조 |
| `EnterWorktree` 세션 중 Claude-managed worktree 간 전환 | 워크트리 격리 작업 유연성 | R006 worktree isolation 참조 |
| `tool_decision` telemetry에 `tool_parameters` 포함 (`OTEL_LOG_TOOL_DETAILS=1`) | bash/MCP/skill 파라미터 추적 가능 | R012 monitoring + monitoring-setup 스킬 참조 |
| Claude-managed worktree 종료 시 자동 unlock (`git worktree remove/prune` 가능) | 워크트리 정리 자동화 | R006 worktree 참조 |
| 다수 버그 수정 (이미지 처리, sandbox 권한, `claude agents` 세션, `--resume`) | 안정성 향상 | 영향 없음 |

## v2.1.160 (2026-06-02) — 호환성 점검

> Issue: #1280

### shell startup 파일 및 build-tool config 파일 쓰기 전 prompt 추가

`.zshenv`, `.zlogin`, `.bash_login` 등 shell startup 파일과 `~/.config/git/` 쓰기 전 확인 prompt가 추가되었습니다. 의도치 않은 shell 명령 실행 방지가 목적입니다.

**oh-my-customcode 연관**: R001 안전 규칙과 정합. `bypassPermissions` 모드에서는 이 prompt가 우회됩니다 — R010 Universal bypassPermissions를 사용하는 워크플로우에는 영향 없음.

### `acceptEdits` 모드에서 build-tool config 파일 쓰기 전 prompt (R002/R006)

`acceptEdits` 모드에서 code-execution 권한을 부여할 수 있는 build-tool config 파일(`.npmrc`, `.yarnrc*`, `bunfig.toml`, `.bazelrc`, `.pre-commit-config.yaml`, `.devcontainer/` 등) 쓰기 전 확인 prompt가 추가되었습니다.

**oh-my-customcode 연관**: R002 권한 티어 및 R006 `acceptEdits` 모드 동작과 직접 연관됩니다. **`bypassPermissions` 모드를 사용하는 경우(R010 Universal bypassPermissions) 이 prompt는 우회됩니다** — 기존 oh-my-customcode 서브에이전트 워크플로우에 영향 없음. `acceptEdits` 모드로 운영하는 환경에서는 위 파일 타입 쓰기 시 추가 확인이 발생합니다.

### single-file `grep` 명령이 read-before-edit 체크 충족 (R023/도구 효율)

single-file `grep`/`egrep`/`fgrep` 명령 실행이 해당 파일에 대한 read-before-edit 체크를 충족합니다. Edit 이전에 별도 Read 호출 없이 `grep` 결과만으로도 사전 읽기 조건을 만족합니다.

**oh-my-customcode 연관**: R023 Verification Ladder의 Tier 1(결정론적 검사) 시프트-레프트 원칙과 정합됩니다. `grep`으로 파일 내용을 확인한 후 Edit를 사용하는 워크플로우에서 불필요한 Read 호출이 줄어들어 토큰 효율이 개선됩니다.

### `claude agents` 완료 세션 복원 시 chat history 유실 수정

`claude agents`에서 완료된 세션 복원 시 chat history가 유실되고 원본 prompt가 재실행되던 버그가 수정되었습니다.

**oh-my-customcode 연관**: R018 Agent Teams 장시간 세션 복원 신뢰성이 향상됩니다.

### 야간 retire 후 재연결된 background 세션 conversation 유실 수정

야간 retire 후 재연결된 background 세션에서 conversation이 유실되던 버그가 수정되었습니다.

**oh-my-customcode 연관**: R011 native auto-memory 세션 지속성 및 R018 Agent Teams 장기 실행 세션 안정성이 향상됩니다.

### `claude --bg` cold-start "socket missing" 오류 수정

`claude --bg` cold-start 시 "socket missing" 오류가 발생하던 버그가 수정되었습니다.

**oh-my-customcode 연관**: R010 Universal bypassPermissions + `/bg` 플로우의 초기 기동 안정성이 개선됩니다.

### WSL copy-on-select Windows 클립보드 수정

WSL 환경에서 copy-on-select 시 Windows 클립보드가 정상 동작하도록 수정되었습니다 (PowerShell interop).

**oh-my-customcode 연관**: macOS 개발 환경에는 직접 영향 없음.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| shell startup + `~/.config/git/` 쓰기 prompt | R001 안전 강화. bypassPermissions 모드는 우회 | None (bypassPermissions 사용 시 영향 없음) |
| `acceptEdits` build-tool config 파일 쓰기 prompt | R002/R006 연관. bypassPermissions 모드는 우회 | **`acceptEdits` 환경**은 대상 파일 타입 쓰기 시 확인 발생 |
| single-file `grep` → read-before-edit 충족 | R023 Tier 1 시프트-레프트, 토큰 효율 개선 | None (자동 적용, 도구 사용 패턴 최적화 가능) |
| `claude agents` 완료 세션 복원 chat history 유실 수정 | R018 세션 복원 신뢰성 | None |
| background 세션 conversation 유실 수정 | R011/R018 장기 세션 안정성 | None |
| `claude --bg` cold-start fix | R010 `/bg` 기동 안정성 | None |
| WSL 클립보드 수정 | macOS 환경 영향 없음 | None |

**Action items**:
- **`acceptEdits` 모드 환경**: `.npmrc`, `bunfig.toml`, `.devcontainer/` 등 build-tool config 파일 쓰기 워크플로우에서 추가 확인 prompt 발생 여부 인지 필요. `bypassPermissions` 모드 전환으로 해소 가능 (R010 권고).
- 본 릴리스에서 코드 변경 없음 (docs-only)

---

## v2.1.159 (2026-05-31) — 호환성 점검

> Issue: #1276

### 내부 인프라 개선

내부 인프라 개선으로, 사용자 대면 변경 사항은 없습니다.

**oh-my-customcode 연관**: 코드 및 문서 변경 불필요. 추적 기록용 docs-only 항목입니다.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| 내부 인프라 개선 | 사용자 대면 변경 없음 | 조치 불필요 |

**Action items**:
- 코드 및 문서 변경 불필요 (추적 기록용 docs-only)

---

## v2.1.156 (2026-05-29) — 호환성 점검

> Issue: #1245 — CC v2.1.156 tracking

> **Note**: v2.1.155는 공개 릴리즈가 없었습니다 (Claude Code는 일부 패치 번호를 건너뜁니다).

### Opus 4.8 thinking-block API 오류 수정

Opus 4.8에서 thinking blocks가 수정되어 API 오류가 발생하던 버그가 수정되었습니다.

**oh-my-customcode 연관**: Opus 4.8 기반 에이전트(v2.1.154에서 도입)의 안정성이 개선됩니다. v2.1.154로 Opus 4.8을 도입한 경우 v2.1.156으로 업그레이드가 강력히 권장됩니다. 직접 harness 변경 불필요.

### oh-my-customcode 연관 평가

| 변경 | oh-my-customcode 영향 | 조치 |
|------|----------------------|------|
| Opus 4.8 thinking-block API 오류 수정 | Opus 4.8 에이전트 안정성 복구 | v2.1.154 사용 시 즉시 업그레이드 |

**Action items**:
- v2.1.154를 사용 중이라면 v2.1.156으로 즉시 업그레이드 (Opus 4.8 thinking-block 안정성)
- 본 릴리스에서 코드 변경 없음 (docs-only)

---

## v2.1.277 (2026-09-18)

> Issue: #1714 — Claude Code v2.1.277 compatibility documentation

### 설정 · CLAUDE.md 로딩

- CHANGELOG 원문: "Added AGENTS.md support: in a project with no CLAUDE.md, Claude Code reads AGENTS.md instead; change it under "Project instructions" in `/config` (not yet on Bedrock, Vertex or Foundry)"
  (277) 이 저장소는 루트에 `CLAUDE.md`가 있으므로 AGENTS.md 대체 로딩은 발동하지 않습니다 — 다만 저장소 루트의 `AGENTS.md`는 `.gitignore` 리터럴로 미추적 상태이므로(세션152 실측), 이 파일이 실수로 tracked화되어 CLAUDE.md와 내용이 갈리는 일이 없도록 유지합니다.

### 헤드리스(`-p`) · 백그라운드

- CHANGELOG 원문: "Fixed `claude -p` and Agent SDK sessions that could hang with no result after an internal error; they now report the error and exit with code 1"
  (277) `/fsd` 등 `-p` 기반 무인 루프에서 내부 오류로 인한 무응답 행이 사라지고 exit code 1로 종료되므로, 무인 루프 감시 스크립트는 이제 이 종료 코드를 정지 신호로 사용할 수 있습니다.
- CHANGELOG 원문: "Fixed a headless resume (`claude -p --resume`, the SDK, a VS Code extension window reload) starting the session's cost and usage totals at zero; headless sessions now save their totals at exit"
  (277) `-p --resume`으로 이어가는 헤드리스 세션의 비용·사용량 누적이 이제 정확히 보존되므로, 릴리즈 세션 비용 추정 시 재개 이전 구간이 0으로 초기화되던 오차가 사라집니다.
- CHANGELOG 원문: "Fixed background sessions (`claude --bg`) exiting when a plugin's LSP server exited or closed its stdin"
  (277) `--bg` 백그라운드 세션이 LSP 플러그인의 stdin 종료만으로 함께 종료되던 결함이 수정되어, 무인 백그라운드 실행의 뜻밖의 조기 종료 원인 후보 하나가 사라집니다.
- CHANGELOG 원문: "Improved session start-up for SDK and headless (`-p`) use: the first turn no longer waits on the per-directory CLAUDE.md lookup"
  (277) 이 저장소는 CLAUDE.md + 23개 룰을 매 세션 고정 주입하므로, 헤드리스 첫 턴의 디렉터리별 CLAUDE.md 조회 대기가 제거되면 `-p` 기반 파이프라인(`/pipeline auto-dev` 등)의 착수 지연이 줄어듭니다.
- CHANGELOG 원문: "Removed the background Haiku auto-title request from `claude -p` runs launched outside an SDK or IDE"
  (277) `-p` 단독 실행에서 백그라운드 자동 제목 요청이 제거되어, 순수 CLI 기반 무인 실행의 부가 API 호출이 줄어듭니다 — 이 저장소 R005 비용 인식 원칙과 정합합니다.

### 훅 · 재개 · prompt cache

- CHANGELOG 원문: "Fixed conversations failing every request with "text content blocks must be non-empty" when an earlier assistant turn held an empty text block beside other content, including after `--resume`"
  (277) 이 오류 문구는 R021이 v2.1.251 이후 text 블록 부재율 급증의 원인으로 추정한 CHANGELOG 항목과 같은 계열입니다 — 이 수정이 R008 advisory 진양성 원인(#1706 `[hypothesis]`)을 직접 해소하는지는 미확정이며, 다음 세션에서 v2.1.277+ 트랜스크립트로 재측정이 필요합니다.
- CHANGELOG 원문: "Fixed sessions continued after `/clear` (restart, `--continue`, `--resume`) missing part of their first message when a SessionStart hook printed output, causing a full prompt-cache miss"
  (277) 이 저장소의 `SessionStart` 훅이 출력을 내는 경우, v2.1.277 미만에서는 `/clear` 이후 이어진 세션을 재개할 때 prompt-cache가 전면 무효화됐을 수 있습니다. (277) `claude-md-reinject.sh`는 matcher `compact`에 배선되어 있으며 CLAUDE.md 본문은 기본으로 보내지 않습니다(`OMCUSTOM_CLAUDEMD_REINJECT=1` 또는 `on`일 때만).
- CHANGELOG 원문: "Fixed resumed subagents and teammates re-rendering the MCP tool definitions they had loaded, which broke prompt caching for that agent"
  (277) 재개된 서브에이전트·teammate의 MCP 도구 정의 재렌더링으로 인한 prompt-cache 파손이 수정되어, R009 v2.1.265 계열의 prefix 안정성 노트가 한 건 더 보강됩니다.
- CHANGELOG 원문: "Fixed attachments recorded earlier in a conversation being re-rendered after a resume or relaunch, which dropped extended thinking and missed the prompt cache"
  (277) 재개·재실행 후 첨부물 재렌더링으로 extended thinking이 소실되고 캐시가 깨지던 결함이 수정되어, 재개 세션의 reasoning 보존 신뢰성이 개선됩니다.
- CHANGELOG 원문: "Fixed a crash ("unrecoverable interface error") when resuming a session whose saved transcript contains a stop hook summary without a well-formed hook list"
  (277) Stop 훅 요약이 불완전한 트랜스크립트를 재개할 때의 크래시가 수정되어, R021이 운용하는 `session-reflection.sh` Stop 훅 경로의 재개 안정성이 개선됩니다.
- CHANGELOG 원문: "Fixed messages typed while Claude is still working sometimes being ignored by the model"
  (277) 작업 중 입력한 메시지가 무시되던 결함이 수정되어, R020 Interrupt 관련 규칙이 전제하는 "인터럽트가 모델에 도달한다"는 가정의 신뢰성이 높아집니다.

### Bash · 샌드박스 · 권한

- CHANGELOG 원문: "Fixed `$TMPDIR` expanding empty in Bash commands that run outside the sandbox while sandboxing is enabled"
  (277) 샌드박스 활성 중 비샌드박스 Bash 명령에서 `$TMPDIR`가 빈 값으로 확장되던 결함이 수정되어, R010의 PPID 스코프 `/tmp` 마커 carve-out과 R009의 에이전트별 고유 `$TMPDIR` 경로 지침이 이제 더 안정적으로 동작합니다.
- CHANGELOG 원문: "Fixed a `sandbox.excludedCommands` glob exempting an entire compound Bash command from the sandbox when only one part matched; every part must now match"
  (277) 복합 Bash 명령의 일부만 매칭돼도 전체가 샌드박스에서 면제되던 결함이 수정되어, `sandbox.excludedCommands`를 쓰는 환경의 샌드박스 우회 폭이 좁아집니다.
- CHANGELOG 원문: "Fixed the Write tool silently ending the turn as a declined permission when the target path is an existing directory; it now reports a clear error"
  (277) 기존 디렉터리 경로에 Write를 시도할 때 무음으로 거부되던 결함이 수정되어, R020 "actual outcome ≠ attempt" 진단에서 원인 후보(무음 권한 거부 vs 명확한 오류)를 구분하기 쉬워집니다.
- CHANGELOG 원문: "Improved the dangerous-rm permission prompt to name the flagged rm command and suggest a `${VAR:?}` guard, so headless runs can recover"
  (277) 위험한 `rm` 프롬프트가 플래그된 명령과 가드 방법을 명시하게 되어, R001 파괴적 명령 승인 절차의 실효성이 헤드리스 실행에서도 개선됩니다.
- CHANGELOG 원문: "Improved prompt handling: invisible Unicode formatting and tag characters in a prompt are removed and the cleaned prompt is shown for review before it is sent"
  (277) 비가시 유니코드로 명령 일부를 숨기던 R001 v2.1.223 계열의 승인 다이얼로그 무결성 결함과 같은 위협 축을 프롬프트 입력 단계에서도 방어하게 됩니다.

### 서브에이전트 · SendMessage

- CHANGELOG 원문: "Fixed messages from other agents (such as a subagent's SendMessage) that arrived mid-turn showing up below the "Ran N shell commands" row instead of where they arrived"
  (277) 서브에이전트 SendMessage가 도착 위치가 아니라 엉뚱한 곳에 표시되던 결함이 수정되어, R018 SendMessage 신뢰성 계열 노트가 표시 정확성 측면에서 한 건 더 보강됩니다.
- CHANGELOG 원문: "Changed subagent results to reach the main agent under a header marking them as subagent output, with the result indented, so text in a subagent's result cannot pass as the session's own instructions"
  (277) 서브에이전트 결과가 이제 "서브에이전트 출력"임을 표시하는 헤더로 감싸져 도착하므로, R015 "다른 에이전트의 메시지는 결코 사용자의 승인이 아니다" 원칙이 플랫폼 레벨에서도 표시적으로 강화됩니다.

### 스킬 · 플러그인 · 도구

- CHANGELOG 원문: "Fixed project skills from the main repository not loading in `--worktree` sessions when `.claude/skills` is untracked"
  (277) 이 저장소는 `.claude/skills`가 tracked이므로 이 결함의 직접 대상은 아니지만, `isolation: "worktree"`로 스폰하는 에이전트가 untracked 스킬 디렉터리를 가진 다른 프로젝트에서는 이제 정상 로드됩니다.
- CHANGELOG 원문: "Fixed `claude plugin install` sometimes failing and breaking the installed copy when reinstalling a plugin version that a session or another program was using; an unchanged copy is now left alone"
  (277) 사용 중인 플러그인 버전을 재설치할 때 설치본이 깨지던 결함이 수정되어, 세션 도중 플러그인 재설치가 더 안전해집니다.
- CHANGELOG 원문: "Fixed Grep and Glob reporting no matches when the search could not start because the system was out of processes, memory or file handles; they now return an error saying so"
  (277) 자원 고갈로 탐색 자체가 시작되지 못했을 때 "매치 없음"으로 오보고되던 결함이 수정되어, R005 「도구 이름 ≠ 그 프로그램」이 경고하는 0건 결과 오독 위험이 이 원인 축에서는 줄어듭니다.
- CHANGELOG 원문: "Changed Fable to always appear in `/model` on the Anthropic API; it is greyed out only when your organization's settings disable it"
  (277) `/model`에서 Fable이 항상 노출되도록 바뀌어, R006 Fable 5 tier 안내(Tier 2 `claude-fable-5`/`claude-fable-5-1`)를 선택할 때 조직 정책으로 비활성화된 경우만 회색으로 구분됩니다.
- CHANGELOG 원문: "Removed the deprecated TaskOutput tool; Claude reads a background task's output file with Read instead, and the `taskOutputMaxChars` setting and `TASK_MAX_OUTPUT_LENGTH` no longer have any effect"
  (277) `TaskOutput` 도구 자체가 제거되고 `taskOutputMaxChars`/`TASK_MAX_OUTPUT_LENGTH` 설정이 무효화되므로, 이 두 항목을 언급하는 기존 룰 텍스트(R002 Tier 5 표, R013 인라인 출력 상한 노트)는 이제 사실과 어긋납니다 — 아래 Action items 참조.

기타 67건 — 이 저장소 비해당(VSCode/Claude Code on the web/Claude Tag 전용 UI 18건 포함, 나머지는 게이트웨이 전용 설정, 로그인/인증 UX, 저빈도 크래시 edge case, `/plugin`·`/mcp` 표시 버그 등).

**Action items**:
- R002 Tier 5 표와 R013 인라인 출력 상한 노트의 `TaskOutput`/`taskOutputMaxChars`/`TASK_MAX_OUTPUT_LENGTH` 참조를 v1.1.77에서 정정 완료(위 서술의 "R005"는 R013의 오기였습니다).
- 그 외 항목은 CC 플랫폼이 자체 해소한 신뢰성 개선이며, 이 저장소 harness 변경은 불필요합니다.

---

## v2.1.278 (2026-09-19)

> Issue: #1713 — Claude Code v2.1.278 compatibility documentation

### 자동 모드 · 비용

- CHANGELOG 원문: "Changed auto mode for Claude API and Enterprise users, and on Bedrock, Vertex, Foundry and gateways, to default to the server-side classifier, which does not charge for classifier overhead (`CLAUDE_CODE_AUTO_MODE_SERVER=0` opts out on Bedrock, Vertex, Foundry and gateways); warns on billed fallback. See https://code.claude.com/docs/en/auto-mode-classifier-billing"
  (278) auto mode classifier가 기본적으로 서버사이드로 전환되어 classifier 오버헤드가 과금되지 않으므로, 이 저장소가 상시 사용하는 auto mode 세션의 실질 비용이 낮아집니다 — R005 비용 인식 원칙에 유리한 방향의 변경입니다.
- CHANGELOG 원문: "Added an `Auto mode server` row to `/status` showing whether this session's auto mode classifier runs on the server"
  (278) `/status`에서 이 세션의 classifier가 서버에서 도는지 직접 확인할 수 있게 되어, 위 비용 절감이 실제로 적용됐는지를 실측(R020 ground-truth)할 수 있습니다.

**Action items**:
- 코드·룰 변경 불필요. `/status`의 `Auto mode server` 행으로 상태만 확인 가능합니다(docs-only).

---

## v2.1.280 (2026-09-22)

> Issue: #1716 — Claude Code v2.1.280 compatibility documentation

### 모델 · effort

- CHANGELOG 원문: "Added Claude Opus 5.5 (`claude-opus-5-5`), now the default Opus model — 1M context, $4/$20 per Mtok with $0.20/Mtok cache reads"
  (280) Opus 5.5가 기본 Opus 모델이 되었으므로, R006 Model Specification Tier 2 표에 `claude-opus-5-5` 전체 ID를 추가할지 검토가 필요합니다 — 아래 Action items 참조.
- CHANGELOG 원문: "Changed the default model on Pro and Team Standard plans from Sonnet to Opus, matching Max, Team Premium, and Enterprise"
  (280) Pro/Team Standard 플랜의 기본 모델이 Sonnet에서 Opus로 바뀌었으므로, 해당 플랜을 쓰는 세션은 R005 비용 인식 관점에서 기본값 자체가 더 비싸진 상태로 시작됩니다.
- CHANGELOG 원문: "Changed an effort level saved before `/effort` became per-model to no longer apply to newly released models such as Opus 5.5; they start at their default until you pick a level"
  (280) Opus 5.5처럼 새로 출시된 모델은 과거 저장된 effort 값을 물려받지 않고 기본 effort로 시작하므로, 이 저장소의 effort 관련 지침을 새 모델에 그대로 적용하기 전 실측이 필요합니다.
- CHANGELOG 원문: "Changed Opus 4.7, Opus 4.8 and Fable 5 to stop holding their launch-default effort over `/effort` in `-p` or the Agent SDK, a project, managed or `--settings` `effortLevel`, or a per-model level"
  (280) Opus 4.7·4.8·Fable 5는 `-p`나 Agent SDK에서 쓰는 `/effort`, 프로젝트·managed·`--settings` `effortLevel`, 모델별 레벨에 대해 launch-default effort를 더 이상 우선시하지 않게 되었습니다. R006이 v2.1.267 노트에서 기록한 것은 이 세 모델의 커스텀 커맨드·스킬·서브에이전트 `effort:` 프론트매터 무시 결함이 267에서 **수정됐다**는 사실이며, 280은 그 수정을 세션·설정 경로로 확장한 후속 변경입니다 — 아래 Action items 참조.

### MCP

- CHANGELOG 원문: "Added `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` to change the 2,048-character cap on MCP tool descriptions and server instructions for every MCP server in the session"
  (280) MCP 도구 설명·서버 안내문의 2,048자 상한을 세션 단위로 조정할 수 있게 되어, `ontology-rag`·`semble-integration`·`code-review-graph` 등 이 저장소가 연동하는 MCP 서버의 설명이 길어질 때 절단 위험을 env var로 완화할 수 있습니다.

### 권한 · 자동 모드

- CHANGELOG 원문: "Fixed writes through a symlinked path being judged by their in-tree spelling: the prompt names where the write lands, and `acceptEdits`, allow rules and auto mode no longer approve one landing outside"
  (280) 심볼릭 링크 경로를 통한 쓰기가 트리 내부 표기만으로 승인되던 우회가 수정되어, R002가 반복 기록해 온 "경로 표기 우회" 계열(예: v2.1.233 `\??\`, v2.1.268 symlink 디렉터리)의 최신 보강입니다.
- CHANGELOG 원문: "Fixed auto mode retrying an action over and over when a safety check declined to review it; the action is now denied once, noting that retrying won't help"
  (280) safety check가 검토를 거부한 행동을 auto mode가 무한 재시도하던 결함이 수정되어, R010 Subagent Scope-Creep STOP Protocol이 전제하는 "재시도가 아니라 범위 재설계"라는 원칙과 플랫폼 동작이 더 가까워집니다.
- CHANGELOG 원문: "Fixed auto mode denying actions over and over without pause when a safety check gave no answer; retries now back off, and the turn stops with a message after ten in a row"
  (280) safety check 무응답 시의 무한 거부 루프가 backoff + 10회 후 정지로 수정되어, 무인 루프가 이런 상황에서 조기에 눈에 띄는 정지 메시지로 멈추게 됩니다.
- CHANGELOG 원문: "Fixed Write calls failing validation when a model sends `path`, `file_text`, `file_content` or a stray `description` instead of `file_path` and `content`"
  (280) 잘못된 파라미터명으로 인한 Write 검증 실패가 완화되어, R020 도구 호출 완결성 관련 왕복 낭비가 이 원인 축에서는 줄어듭니다.
- CHANGELOG 원문: "Changed `PermissionRequest` hooks: an agent-type hook no longer runs there, since its answer could never allow or deny the request; it now shows an error pointing to command or http hooks"
  (280) `PermissionRequest` 훅에 agent-type 핸들러를 쓰면 이제 오류로 안내되므로, 이 이벤트에는 command 또는 http 핸들러만 유효하다는 제약이 명시화됩니다 — 이 저장소는 현재 `PermissionRequest`를 배선하지 않았습니다.

### 백그라운드 서브에이전트 · SendMessage · 압축

- CHANGELOG 원문: "Fixed resuming a session with unfinished background agents, shells or workflows starting a model turn on its own before you typed anything"
  (280) 미완료 백그라운드 작업이 있는 세션을 재개할 때 사용자 입력 없이 턴이 저절로 시작되던 결함이 수정되어, R010 v2.1.232 "non-teammate 스폰이 기본 background 실행"이 야기하는 재개 시 예상치 못한 자동 진행 위험이 줄어듭니다.
- CHANGELOG 원문: "Fixed messages sent to a background subagent being silently lost in headless and SDK sessions when the subagent was finishing its turn"
  (280) 서브에이전트가 턴을 마무리하는 시점에 헤드리스·SDK 세션에서 메시지가 무음 소실되던 결함이 수정되어, R018 SendMessage 신뢰성 계열("전달됨 ≠ 읽힘" 등)에 헤드리스 경로의 보강이 추가됩니다.
- CHANGELOG 원문: "Fixed a finished subagent's report being lost when the conversation that launched it was compacted before the report was read"
  (280) 완료된 서브에이전트 보고가 compact로 소실되던 결함이 수정되어, R013/R018이 함께 다루는 compaction-서브에이전트 보고 상호작용의 신뢰성이 개선됩니다.
- CHANGELOG 원문: "Fixed background subagents being unable to use the LSP tool when an LSP plugin is active"
  (280) LSP 플러그인 활성 시 백그라운드 서브에이전트가 LSP 도구를 쓰지 못하던 결함이 수정되어, 백그라운드로 이동한 서브에이전트의 도구 가용성 격차가 줄어듭니다.
- CHANGELOG 원문: "Fixed background shell tasks reporting benign non-zero exits (e.g. grep with no matches) as failures"
  (280) `grep` 무매치처럼 무해한 non-zero exit을 백그라운드 셸 작업이 실패로 오보고하던 결함이 수정되어, R020 "실행됨 ≠ 실패"류 오판 원인 하나가 background shell 경로에서 사라집니다.
- CHANGELOG 원문: "Fixed background sessions (`claude --bg`) being unable to run git, hooks, plugins and other helper programs when an environment variable handed to the session contained a NUL character"
  (280) NUL 문자가 든 환경변수로 인해 `--bg` 세션이 git·훅·플러그인을 실행하지 못하던 결함이 수정되어, 이 저장소처럼 훅에 의존하는 백그라운드 실행의 안정성이 개선됩니다.

### 스킬 · 메모리 · prompt cache

- CHANGELOG 원문: "Fixed skills in `~/.claude/skills/` being moved to `~/.claude/skills/.trash/` when a `manifest.json` in that folder listed their names"
  (280) 사용자 스코프 스킬이 `manifest.json` 이름 목록과 겹치면 `.trash/`로 이동해 버리던 결함이 수정되어, R017 Count Sync가 전제하는 스킬 파일의 존재 안정성이 보강됩니다 — 이 저장소 스킬은 프로젝트 스코프(tracked)라 직접 대상은 아니었으나, 사용자 스코프 스킬을 병행하는 세션에서는 데이터 손실 위험이 있었습니다.
- CHANGELOG 원문: "Fixed memory write conflicts in Cowork sessions showing Claude only the start and end of a memory file over about 10,800 characters, so the retried write dropped the middle"
  (280) Cowork 세션에서 10,800자 초과 메모리 파일의 중간 구간이 재시도 쓰기에서 소실되던 결함이 수정되어, R011의 200줄 예산 관리와 무관하게 존재하던 별도의 메모리 파일 무결성 위험이 줄어듭니다.
- CHANGELOG 원문: "Fixed a model switch made from a host app (Claude Desktop, VS Code, SDK) while Claude is working causing a prompt-cache miss on the next prompt"
  (280) 작업 중 모델 전환으로 인한 prompt-cache miss가 수정되어, R013/R009가 다루는 prompt-cache 안정성 계열에 호스트 앱발 모델 전환 축이 보강됩니다.
- CHANGELOG 원문: "Fixed resumed fork subagents rebuilding their tool list instead of re-sending the one they first used, which broke prompt caching for that agent"
  (280) fork된 서브에이전트를 재개할 때 도구 목록을 재구성해 prompt cache가 깨지던 결함이 수정되어, R009 fork 컨텍스트 상속 관련 비용 안정성이 개선됩니다.
- CHANGELOG 원문: "Improved `/cost` cache-miss causes to name thinking mode and thinking display changes"
  (280) `/cost`의 cache-miss 원인 표시에 thinking 모드·표시 변경이 추가되어, R012/R013이 다루는 prompt-cache 원인 후보 진단이 더 세밀해집니다.

### 훅 · 안정성

- CHANGELOG 원문: "Added hook output sizes and the number of oversized outputs saved to a file to the `hook_execution_complete` OpenTelemetry event"
  (280) 훅 출력 크기와 파일로 저장된 초과분 개수가 OpenTelemetry 이벤트에 추가되어, R021이 기록한 v2.1.247 훅 출력 폭주(대화 overflow) 계열 결함을 모니터링으로 조기 발견할 수 있게 됩니다.
- CHANGELOG 원문: "Improved the UserPromptSubmit hook timeout notice and the debug log to name which hook command timed out"
  (280) `UserPromptSubmit` 훅 타임아웃 알림이 어느 훅 명령이 타임아웃됐는지 명시하게 되어, 이 저장소가 이 이벤트에 배선한 `user-prompt-preprocessor.sh`·`r007-r008-drift-advisor.sh`·`session-autofix-prompt.sh`·`fail-axis-cause-advisor.sh` 4개 훅의 원인 진단이 쉬워집니다(`.claude/settings.json`의 `UserPromptSubmit`).
- CHANGELOG 원문: "Fixed conversations failing on every turn with a "role 'system' must precede an 'assistant' message" API error"
  (280) 이 API 오류로 전 턴이 실패하던 결함이 수정되어, 관련 세션 자체 종료 위험이 사라집니다.
- CHANGELOG 원문: "Fixed conversations with the advisor on failing every turn with API Error 400 "Input tag 'advisor_20260301'" behind a proxy or gateway that doesn't support it; the request now retries without it"
  (280) advisor 미지원 프록시·게이트웨이 경유 시의 400 오류가 이제 advisor 없이 재시도되어, R005가 기록한 v2.1.276의 같은 오류 문구(2.1.275 회귀)와는 별개 시나리오가 추가로 해소됩니다.
- CHANGELOG 원문: "Fixed a crash when resuming a session whose saved transcript holds a malformed system message or a memory-saved notice without its file list"
  (280) 메모리 저장 알림에 파일 목록이 없어 재개 시 크래시하던 결함이 수정되어, R011 세션 종료 메모리 저장 경로의 재개 안정성이 개선됩니다.
- CHANGELOG 원문: "Fixed `/config` crashing and some on/off preferences being misread when a preference that has moved to `settings.json` still holds a value like `null` or `"false"` in `~/.claude.json`"
  (280) `settings.json`으로 이관된 설정이 `~/.claude.json`에 `null`/`"false"`로 남아 있을 때의 오독·크래시가 수정되어, R002/R010이 의존하는 설정 계층(user/project/local) 판독 신뢰성이 개선됩니다.

기타 91건 — 이 저장소 비해당(VSCode/Claude Code on the web/Claude Tag/Code Review 전용 29건, Windows·self-hosted runner 전용 4건 포함, 나머지는 UI 다이얼로그·마우스·키바인딩 폴리시, Artifact 도구 세부사항, 마켓플레이스 커밋 추적 등 저빈도 항목).

**Action items**:
- R006 Model Specification Tier 2 표에 `claude-opus-5-5` 행을 v1.1.77에서 추가 완료. R006의 v2.1.267 DETAIL 노트(Opus 4.7·4.8·Fable 5의 `effort:` 프론트매터 무시 결함이 267에서 수정됐다는 기록)에는 #1720에서 v2.1.280의 후속 변경("Changed Opus 4.7, Opus 4.8 and Fable 5 to stop holding their launch-default effort over `/effort` in `-p` or the Agent SDK, a project, managed or `--settings` `effortLevel`, or a per-model level")을 반영한 후속 노트를 추가했습니다.
- 그 외 항목은 CC 플랫폼 신뢰성 개선이며 이 저장소 harness 변경은 불필요합니다.

---

## v2.1.281 (2026-09-23)

> Issue: #1731 — Claude Code v2.1.281 compatibility documentation
> Scope-ceiling check (R017): 설치 CC는 **2.1.282**(`claude --version`=2.1.282, `npm view @anthropic-ai/claude-code version`=2.1.282 실측)입니다. 2.1.282 CHANGELOG를 확인한 결과 2.1.281 항목을 되돌린 사례는 없습니다 — 아래 "재개된 세션 재전송" 항목(3번)은 2.1.282에서 "Fixed more cases of continued or resumed sessions (`--continue`, `--resume`) re-sending earlier messages in a changed form, which could make the API drop Claude's earlier reasoning"로 사례가 확장될 뿐, 되돌리기가 아니라 같은 방향의 보강입니다.

### 설정 · 세션 위임

- CHANGELOG 원문: "Added `"attribution": false` in `settings.json` to hide all commit and PR attribution; older CLI versions skip a settings file that holds it, so keep the object form in files shared across versions"
  (281) 이 저장소는 attribution을 CC 설정이 아니라 system-reminder 기반 `Co-Authored-By`/`Generated with` 문구로 관리하므로, `settings.json`에 이 키를 추가할 계획이 없다면 harness 변경은 불필요합니다 — 향후 추가할 경우 구버전 CLI와 공유하는 설정 파일에서는 object 형태를 유지해야 합니다.
- CHANGELOG 원문: "Fixed `--setting-sources` (and SDK `settingSources`) not being forwarded to spawned sessions: teammates, `/bg`, `claude agents` sessions and `--worktree --tmux` now start with the parent's restriction"
  (281) `--setting-sources`로 제한한 설정 범위가 teammate·`/bg`·`claude agents`·`--worktree --tmux`로 스폰된 세션에 전달되지 않던 결함이 수정되어, 부모 세션의 설정 제한이 이제 하위 세션까지 상속됩니다 — 이 저장소는 `--setting-sources`를 명시적으로 쓰지 않으므로 직접 영향은 없습니다.

### 재개(resume) · prompt cache

- CHANGELOG 원문: "Fixed resumed sessions re-sending earlier turns in a changed form (a parallel tool-call turn, an MCP tool call's input or a tool-search result while its server was still reconnecting, or a tool-search result whose loading turn was interrupted), which could make the API drop the conversation's prior reasoning"
  (281) 재개된 세션이 병렬 tool-call 턴·재연결 중이던 MCP 도구 입력·로딩이 끊긴 tool-search 결과를 바뀐 형태로 재전송해 API가 이전 reasoning을 버리던 결함이 수정되었습니다 — 위 스코프 상한 확인대로 2.1.282에서 사례가 추가로 확장됩니다.
- CHANGELOG 원문: "Fixed resuming a very large session sometimes restoring only its last few messages"
  (281) 매우 큰 세션을 재개할 때 마지막 몇 메시지만 복원되던 결함이 수정되어, `/fsd` 등 장기 세션을 압축 후 재개하는 흐름의 신뢰성이 개선됩니다.
- CHANGELOG 원문: "Fixed a session resumed after a restart during a pending permission prompt sending a different history than before, which broke the prompt cache from that point"
  (281) 대기 중인 권한 프롬프트 도중 재시작 후 재개된 세션이 이전과 다른 히스토리를 보내 그 지점부터 prompt cache가 깨지던 결함이 수정되어, R012 statusline `prompt_cache` 필드가 보고하는 cache-miss 원인 후보 중 하나가 줄어듭니다.
- CHANGELOG 원문: "Fixed resuming a session that ended during a tool call: Claude now sees the call and is told its outcome is unknown, and a manual resume no longer adds a hidden "Continue" message"
  (281) 도구 호출 도중 종료된 세션을 재개하면 이제 Claude가 그 호출을 인지하고 결과를 "알 수 없음"으로 안내받으며, 수동 재개 시 숨은 "Continue" 메시지도 더 이상 추가되지 않습니다 — R020 "Failure/Interrupt Report ≠ Actual Failure" 표가 다루는 중단 처리 계열과 같은 방향의 보강입니다.
- CHANGELOG 원문: "Fixed sessions with an earlier advisor result the API could no longer read failing one request every turn and repeatedly losing earlier reasoning; the history is now repaired once"
  (281) 이전 advisor 결과를 API가 더 이상 읽지 못해 매 턴 요청이 실패하고 이전 reasoning을 반복 소실하던 결함이 수정되어(히스토리를 1회 복구), R005가 기록한 advisor 미지원 프록시 계열 오류와는 별개로 advisor 자체의 히스토리 손상 축이 줄어듭니다.
- CHANGELOG 원문: "Fixed the prompt cache being lost when an MCP server disconnects mid-conversation, or is still connecting after a resume, while tool search is off (for example behind a proxy or gateway)"
  (281) MCP 서버가 대화 도중 연결이 끊기거나 재개 후에도 계속 연결 중일 때(tool search가 꺼진 상태) prompt cache가 소실되던 결함이 수정되어, R019 ontology-RAG/wiki-RAG처럼 이 저장소가 세션 중 MCP 서버에 의존하는 경로의 비용 안정성이 개선됩니다.
- CHANGELOG 원문: "Improved auto mode after resuming a session in a new process: the permission classifier can now reuse its earlier prompt cache instead of rewriting it"
  (281) 새 프로세스에서 세션을 재개한 뒤 auto mode 권한 classifier가 이전 prompt cache를 재사용할 수 있게 되어, `defaultMode` 무시 결함(v2.1.257, R010/R002 기록)과 별개로 재개 직후 auto mode 판정 비용이 줄어듭니다.

### 권한 · rm 프롬프트 · sandbox

- CHANGELOG 원문: "Fixed a turn that could retry indefinitely, ignoring `--max-turns`, when the model alternated unparseable tool calls and output-limit truncation"
  (281) 모델이 파싱 불가능한 도구 호출과 출력 상한 절단을 번갈아 낼 때 `--max-turns`를 무시하고 무한 재시도하던 결함이 수정되어, R020 "maxTurns 절단 실증" 항목이 전제하는 턴 상한 자체의 신뢰성이 개선됩니다 — 이 결함은 "무시하고 계속 도는" 역방향 사례이므로, R020이 주로 다루는 "조기 절단" 문제와는 반대 축입니다.
- CHANGELOG 원문: "Fixed a recursive `rm` whose target is only command-substitution output, such as `rm -rf "$(pwd)"`, running unprompted in auto and `--dangerously-skip-permissions` mode; it now asks even with a Bash allow rule, unless run with `CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT=1`"
  (281) `rm -rf "$(pwd)"`처럼 대상이 command-substitution 출력뿐인 재귀 `rm`이 auto·`--dangerously-skip-permissions` 모드에서 무프롬프트로 실행되던 결함이 수정되어, Bash allow rule이 있어도 이제 확인을 묻습니다(`CLAUDE_CODE_DISABLE_SUBSTITUTION_RM_PROMPT=1`로 끌 수 있음) — R001 Destructive Git Commands 표가 다루는 파괴적 명령 계열과 같은 방향의 플랫폼 보강입니다.
- CHANGELOG 원문: "Improved the dangerous-rm check to also flag a removal at a shell variable followed by a top-level directory name, at a variable derived from the working directory, or at a backslash-only target"
  (281) 작업 디렉터리에서 파생된 변수나 최상위 디렉터리명이 뒤따르는 셸 변수, backslash-only 대상까지 dangerous-rm 검사가 넓어져, 위 항목과 함께 R001이 명시하지 않는 rm 패턴의 플랫폼 측 탐지 범위가 확장됩니다.
- CHANGELOG 원문: "Changed the dangerous `rm` prompt in `--dangerously-skip-permissions` and auto mode to wait 2 minutes for an answer, then deny the command with a rewrite hint so unattended sessions keep going (`CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT=1` turns this off)"
  (281) `--dangerously-skip-permissions`·auto mode의 dangerous rm 프롬프트가 응답을 2분 대기한 뒤 거부(재작성 힌트 포함)하도록 바뀌어, 무인 세션이 응답 없는 rm 프롬프트에 영구히 멈추지 않고 진행합니다(`CLAUDE_CODE_DISABLE_DANGEROUS_RM_TIMEOUT=1`로 끌 수 있음) — `/fsd` 같은 무인 루프에서 rm이 필요한 작업이 있다면 2분 뒤 자동 거부됨을 전제해야 합니다.
- CHANGELOG 원문: "Fixed sandboxed Bash commands being unable to write to `$TMPDIR` when `CLAUDE_CODE_TMPDIR` is set"
  (281) `CLAUDE_CODE_TMPDIR`가 설정된 상태에서 샌드박스된 Bash 명령이 `$TMPDIR`에 쓰지 못하던 결함이 수정되어, R005가 기록한 샌드박스 도구 공백·`$TMPDIR` 안내와 함께 이 저장소의 스크래치패드 작업 경로 안정성이 개선됩니다.

### 훅 · MCP 연결 타이밍 · plugin validate

- CHANGELOG 원문: "Fixed `mcp_tool` hooks on blocking events (PreToolUse and similar) being skipped while their MCP server was still connecting; they now wait for it, up to the MCP connect timeout"
  (281) `mcp_tool` 훅이 blocking 이벤트(PreToolUse 등)에서 MCP 서버가 아직 연결 중일 때 건너뛰던 결함이 수정되어 이제 MCP connect timeout까지 대기합니다 — 이 저장소는 현재 `mcp_tool` 타입 훅을 배선하지 않았으나, R006 Hook Event Types가 다루는 4개 핸들러 타입 중 하나의 신뢰성 보강입니다.
- CHANGELOG 원문: "Added MCP server checks to `claude plugin validate`: it reports `.mcp.json` entries that would be silently dropped at load, undeclared `${user_config.*}` references, and insecure URLs"
  (281) `claude plugin validate`에 `.mcp.json` 항목이 로드 시 조용히 누락되는 경우, 미선언 `${user_config.*}` 참조, 불안전한 URL을 보고하는 MCP 검사가 추가되어, R017 "스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행" 조항의 검증 범위가 넓어집니다.
- CHANGELOG 원문: "Fixed `claude plugin validate` reporting `privacyPolicyUrl`, `supportUrl` and other listing metadata keys in plugin.json as unknown fields"
  (281) `claude plugin validate`가 plugin.json의 `privacyPolicyUrl`·`supportUrl` 등 리스팅 메타데이터 키를 unknown field로 오보고하던 결함이 수정되어, 위 R017 조항 실행 시의 오탐 1종이 줄어듭니다.
- CHANGELOG 원문: "Improved plugin hook-failure errors to name the offending plugin, and added a `claude plugin validate` warning when a shell-form hook leaves `${CLAUDE_PLUGIN_ROOT}` unquoted (it breaks on plugin paths with spaces)"
  (281) 플러그인 훅 실패 오류에 해당 플러그인 이름이 명시되고, shell-form 훅이 `${CLAUDE_PLUGIN_ROOT}`를 따옴표 없이 쓰면(경로에 공백이 있을 때 깨짐) `claude plugin validate` 경고가 추가되어, R023 Workflow Script Sanity Check가 다루는 "셸 변수 이스케이프" 계열 점검이 plugin validate 단계에서도 보강됩니다.

### /loop · 예약 작업

- CHANGELOG 원문: "Fixed scheduled tasks and `/loop` wakeups being fired again every second when their delivery failed, which could make Claude Code exit at the end of a turn"
  (281) 전달에 실패한 예약 작업·`/loop` 웨이크업이 매초 재발화되어 턴 종료 시 Claude Code가 종료될 수 있던 결함이 수정되어, 이 저장소가 무인 루프(`/fsd` 등)에서 겪을 수 있던 조용한 조기 종료 원인 하나가 줄어듭니다.

기타 157건 — 이 저장소 비해당 (VSCode·Claude Code on the web·Claude Tag·Code Review 전용 26건(VSCode 6, web 6, Claude Tag 13, Code Review 1), Windows 전용 2건 포함, 나머지 129건은 UI 다이얼로그·키바인딩·마우스·vim 모드·Claude apps gateway/Bedrock/Vertex 세부사항 등).

**Action items**:
- 19건 모두 CC 플랫폼 신뢰성·안전장치 보강이며 즉각적인 harness 변경(룰 수정)은 불필요합니다.
- 위 dangerous rm 2분 타임아웃(권한 · rm 프롬프트 · sandbox 3번째 항목)은 `/fsd` 등 무인 루프가 rm을 직접 실행하지 않는 한(R006 「Sensitive Path Handling」상 `.claude/**` 조작은 rm이 아닌 Write/Edit) 이 저장소에는 즉시 영향이 없으나, 향후 무인 루프에 rm이 포함될 경우 이 타임아웃을 전제로 설계해야 합니다.
- 2.1.282 CHANGELOG의 harness 관련 항목(예: 2.1.281 "재전송 changed form" resume 결함의 추가 사례 수정)은 별도 이슈에서 2.1.282 섹션으로 다룹니다.

---

## v2.1.282 (2026-09-24)

> Issue: #1746 — Claude Code v2.1.282 compatibility documentation
> Scope-ceiling check (R017): 설치 CC는 **2.1.283**(`claude --version`=2.1.283, `npm view @anthropic-ai/claude-code version`=2.1.283 실측)이며 2.1.283이 상한입니다. 2.1.283 CHANGELOG를 확인한 결과 아래 "namespace 예약" 항목은 `claude-ai` 이름 부분만 되돌려졌습니다 — "Reverted the 2.1.282 reservation of the `claude-ai` name: skills, commands, workflows and MCP servers' skills and prompts so named load again, and `Skill(claude-ai:*)` rules are ordinary prefix rules". `anthropic-skills` 이름 예약은 되돌려지지 않았으므로 아래 항목은 그 범위만 유효합니다.

### 텔레메트리 · settings

- CHANGELOG 원문: "Changed project and local settings to ignore OpenTelemetry variables that turn on export, set its endpoint, or capture content, like `CLAUDE_CODE_ENABLE_TELEMETRY` and `OTEL_LOG_*`"
  (282) 프로젝트·로컬 설정 파일에 적힌 OpenTelemetry 관련 변수를 이제 CC가 무시합니다 — CHANGELOG는 export 활성화·엔드포인트 지정·콘텐츠 캡처라는 세 클래스를 `CLAUDE_CODE_ENABLE_TELEMETRY`·`OTEL_LOG_*` 예시로만 들었을 뿐 전체 목록을 열거하지 않았으므로, 같은 클래스에 속하는 한 `OTEL_METRICS_EXPORTER`·`OTEL_LOGS_EXPORTER`처럼 예시에 없는 변수도 마찬가지로 무시되며, 어차피 마스터 토글(`CLAUDE_CODE_ENABLE_TELEMETRY`)이 무시되므로 export 계열 변수는 값을 설정해도 무력화됩니다 — `.claude/skills/monitoring-setup/SKILL.md`가 이 값들을 `.claude/settings.local.json`에 기록하도록 안내하는 절이 이 변경의 직접 영향 범위이며, 별도 서브에이전트가 해당 스킬 자체를 수정 중입니다.
- CHANGELOG 원문: "Added a startup notice, and `/status` and `claude doctor` entries, listing telemetry variables in a project's settings files that were ignored or that turned telemetry off"
  (282) 프로젝트 설정 파일에 적혔으나 무시되거나 텔레메트리를 끈 변수들이 시작 알림·`/status`·`claude doctor`에 나열되어, 위 항목의 무시 여부를 세션 시작 시 바로 확인할 수 있습니다.

### skill/plugin namespace 예약

- CHANGELOG 원문: "Changed `Skill(anthropic-skills:*)` and `Skill(claude-ai:*)` allow rules to cover only skills synced from claude.ai, not plugins or other skills that merely use such a name"
  (282) `Skill(anthropic-skills:*)`·`Skill(claude-ai:*)` allow rule이 claude.ai에서 동기화된 스킬만 가리키도록 좁혀져, 같은 이름을 쓰는 플러그인·다른 스킬은 더 이상 이 allow rule로 커버되지 않습니다 — 이 저장소 스킬 frontmatter `name:` 값은 `anthropic-skills`·`claude-ai`와 겹치지 않습니다(실측: `git grep -h '^name:' .claude/skills/*/SKILL.md | grep -cE 'anthropic-skills|claude-ai'` = 0), `.mcp.json`의 서버명도 `eraser`·`ontology-rag`뿐이라(`jq -r '.mcpServers|keys[]' .mcp.json`) 이름 충돌 대상이 아닙니다.
- CHANGELOG 원문: "Changed skill folders, command files and workflow commands in the `anthropic-skills` or `claude-ai` namespace to no longer load; a plugin so named still loads but yields name ties to synced skills"
  (282) `anthropic-skills`·`claude-ai` namespace의 스킬 폴더·명령 파일·workflow 명령이 더 이상 로드되지 않도록 바뀌었습니다(같은 이름의 플러그인 자체는 계속 로드되나 이름 충돌 시 동기화된 스킬에 양보) — 위에서 확인한 대로 이 저장소 스킬은 해당 namespace를 쓰지 않아 영향이 없습니다.
- CHANGELOG 원문: "Changed MCP servers configured under the name `anthropic-skills` or `claude-ai` to list no skills or prompts (their tools still work); rename the server in your MCP configuration to list them again"
  (282) `anthropic-skills`·`claude-ai` 이름으로 설정된 MCP 서버는 스킬·프롬프트 목록을 더 이상 제공하지 않습니다(도구 자체는 계속 동작) — 이 저장소가 쓰는 `ontology-rag` 등 MCP 서버 이름은 이 두 이름과 겹치지 않으므로 직접 영향은 없습니다.

### 권한 · 압축 · thinking 복구

- CHANGELOG 원문: "Fixed Bash permission rules with a mid-pattern `:*` being skipped in settings files while `--allowedTools` honored them; they now work from every source, with a startup warning on how they match"
  (282) settings 파일에서 중간에 `:*`가 들어간 Bash permission rule이 건너뛰어지던 결함이 수정되어 이제 모든 출처에서 동일하게 매칭되고, 매칭 방식에 대한 시작 경고도 추가됩니다 — `.claude/rules/MUST-permissions.md`의 DETAIL 주석 「Deny Rule Glob Patterns (CC v2.1.166+) original wording」이 다루는 glob 매칭 신뢰성이 개선됩니다.
- CHANGELOG 원문: "Fixed compaction failing when the summarization request is refused; it now retries on a fallback model"
  (282) 요약 요청이 거부되어 compaction이 실패하던 결함이 수정되어 이제 폴백 모델로 재시도합니다 — R013 Context Budget Management가 전제하는 compaction 신뢰성이 개선됩니다.
- CHANGELOG 원문: "Fixed sessions failing on every turn with an \"Invalid `data` in `redacted_thinking` block\" API error; Claude Code now drops the conversation's thinking blocks and retries once"
  (282) "Invalid `data` in `redacted_thinking` block" API 오류로 매 턴 실패하던 세션이, 대화의 thinking 블록을 삭제하고 1회 재시도하도록 수정되어 복구됩니다 — R004 Recovery 표의 "Retryable" 축과 같은 방향의 플랫폼 보강입니다.

### 재개(resume) — 281 항목의 확장

- CHANGELOG 원문: "Fixed more cases of continued or resumed sessions (`--continue`, `--resume`) re-sending earlier messages in a changed form, which could make the API drop Claude's earlier reasoning"
  (282) 위 v2.1.281 섹션의 Scope-ceiling check가 예고한 대로, 재개된 세션이 이전 메시지를 바뀐 형태로 재전송해 API가 이전 reasoning을 버리는 사례가 추가로 수정되었습니다 — 되돌리기가 아니라 281의 같은 결함 계열이 넓어진 것입니다.

기타 77건 — 이 저장소 비해당(VSCode 4건, Cloud sessions 5건, Claude Tag 11건 포함, 나머지 57건은 UI 다이얼로그·vim 모드·PDF 렌더링·artifact 게시 등 harness 비영향 세부사항). 실측: `gh issue view 1746 --json body --jq .body | sed -n '/What.s changed/,/액션 아이템/p' | grep -c '^- '` = 86건 중 위 본문 9건(텔레메트리 2·namespace 3·권한·압축·thinking 복구 3·재개 확장 1)을 다뤘으므로 86 − 9 = 77건입니다.

**Action items**:
- 위 텔레메트리 변수 무시 항목은 `.claude/skills/monitoring-setup/SKILL.md`의 `.claude/settings.local.json` 기록 절 갱신이 필요하며, 별도 서브에이전트가 처리합니다.
- namespace 예약 항목은 이 저장소의 `omcustom` namespace와 충돌하지 않아 즉각적인 harness 변경은 불필요합니다.
- 나머지 항목은 CC 플랫폼 신뢰성 보강이며 룰 수정은 불필요합니다.

---

## v2.1.283 (2026-09-25)

> Issue: #1747 — Claude Code v2.1.283 compatibility documentation
> Scope-ceiling check (R017): 설치 CC·npm latest 모두 **2.1.283**(`claude --version`=2.1.283, `npm view @anthropic-ai/claude-code version`=2.1.283 실측)로 이 릴리즈가 상한이며, 2.1.283보다 나중 릴리즈는 없습니다.

### namespace 예약 되돌림

- CHANGELOG 원문: "Reverted the 2.1.282 reservation of the `claude-ai` name: skills, commands, workflows and MCP servers' skills and prompts so named load again, and `Skill(claude-ai:*)` rules are ordinary prefix rules"
  (283) 위 v2.1.282 섹션의 `claude-ai` namespace 예약이 되돌려져, 그 이름의 스킬·명령·workflow·MCP 서버 스킬/프롬프트가 다시 로드되고 `Skill(claude-ai:*)` rule도 평범한 prefix rule로 돌아갑니다 — `anthropic-skills` 이름 예약은 이 되돌림 대상이 아니므로 위 2.1.282 섹션 해당 항목은 `anthropic-skills` 범위에서만 유효합니다.

### 지시 파일 감사 · plugin validate

- CHANGELOG 원문: "Added `/doctor prompt-audit` (also `/checkup prompt-audit`) to audit your CLAUDE.md files, skills, agents and commands for prompting patterns written for older models"
  (283) CLAUDE.md·스킬·에이전트·명령의 프롬프팅 패턴을 감사하는 `/doctor prompt-audit`(`/checkup prompt-audit`)이 추가되어, R016 예산 게이트(`validate-docs`)가 다루는 지시 파일 크기·구식 패턴 점검을 CC 자체 도구로도 보완할 수 있습니다.
  (283) 이어서 "Improved `prompt-audit` on Claude Code configuration: stale paths, stale commands and contradicting instruction files now lead the report, and thinking keywords that Claude Code documents are kept"에 따르면 구식 경로·구식 명령·상충하는 지시 파일이 보고서 상단에 오르도록 개선되어, R023 Deprecated-Platform-Feature Staleness Check가 겨냥하는 폐기된 플랫폼 기능 참조 탐지와 목적이 겹칩니다.
- CHANGELOG 원문: "Fixed `claude plugin validate` saying Claude Code accepts a plugin or marketplace name it cannot install; such names in `marketplace.json` now fail validation"
  (283) `claude plugin validate`가 실제로 설치할 수 없는 플러그인·마켓플레이스 이름을 수용 가능하다고 오보고하던 결함이 수정되어, 그런 이름은 이제 `marketplace.json`에서 검증 실패로 잡힙니다.
- CHANGELOG 원문: "Fixed `claude plugin validate` passing plugins whose `outputStyles`, `themes`, `monitors`, or `lspServers` paths are missing or point outside the plugin directory"
  (283) `outputStyles`·`themes`·`monitors`·`lspServers` 경로가 누락되거나 플러그인 디렉터리 밖을 가리켜도 통과하던 `claude plugin validate` 결함이 수정되어, R017 "스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행" 조항이 잡아내는 결함 범위가 넓어집니다.

### auto-memory · 권한 모드

- CHANGELOG 원문: "Fixed Claude's edits to its own auto-memory notes being blocked as sensitive-file writes when Claude Code was started in a subdirectory of a git repository"
  (283) git 저장소의 하위 디렉터리에서 시작된 세션이 자신의 auto-memory 노트를 편집할 때 sensitive-file write로 차단되던 결함이 수정되었습니다 — R011 Subagent memory:project Source-Tree Pollution Guard와는 "하위 디렉터리 실행"이라는 트리거 조건만 같을 뿐 실패 양상은 다릅니다: R011 가드는 `memory: project` 서브에이전트가 소스 트리 하위에 `.claude/agent-memory/`를 잘못 생성하는 것을 경고하는 반면, 이번 283 수정은 CC 자신의 auto-memory 편집이 sensitive-file write로 오탐 차단되던 것을 고친 것입니다 — 가드 자체(중첩 생성 방지 확인)는 계속 필요합니다.
- CHANGELOG 원문: "Changed interactive sessions on third-party providers or with telemetry off to start in auto mode when no permission mode is configured; `permissions.defaultMode` still overrides it"
  (283) 서드파티 provider를 쓰거나 텔레메트리를 끈 상태에서 permission mode가 설정되지 않은 대화형 세션이 이제 auto mode로 시작합니다(`permissions.defaultMode`가 설정돼 있으면 계속 그 값이 우선) — R010 Self-Check가 요구하는 유효 permission mode 실측(`jq -r '.permissions.defaultMode // "unset"'`)이 이 조건에서는 auto mode로 귀결됨을 새로 고려해야 합니다.

### /context · 워크플로 폴백

- CHANGELOG 원문: "Fixed `/context` not counting MCP server instructions: they now appear as their own row and count toward the total"
  (283) `/context`가 MCP 서버 instructions를 집계하지 않던 결함이 수정되어 이제 별도 행으로 표시되고 총량에도 반영됩니다 — R013 Context Budget Management의 백분율 임계값 계산에 MCP 서버 instructions 몫이 추가로 포함됩니다.
- CHANGELOG 원문: "Fixed dynamic workflows started during a model fallback running every agent on the fallback model instead of retrying the configured model"
  (283) 모델 폴백 도중 시작된 dynamic workflow가 모든 에이전트를 폴백 모델로 실행하던 결함이 수정되어 이제 원래 설정된 모델로 재시도합니다 — R006 Fallback Models 절이 다루는 설정-레벨 failover가 workflow 실행 중에도 원래 모델 지향으로 동작합니다.

기타 85건 — 이 저장소 비해당(VSCode 7건, Cloud sessions 3건, Claude Tag 7건, Code Review 2건 포함, 나머지 66건은 vim 모드·키바인딩·UI 리스트·Bedrock/Vertex·self-hosted runner git 세부사항 등 harness 비영향). 실측: `gh issue view 1747 --json body --jq .body | sed -n '/What.s changed/,/액션 아이템/p' | grep -c '^- '` = 94건 중 위 본문 9건(namespace 되돌림 1·지시 파일 감사/plugin validate 4·auto-memory·권한 모드 2·`/context`·워크플로 폴백 2)을 다뤘으므로 94 − 9 = 85건입니다.

**Action items**:
- `claude-ai` namespace 되돌림은 이 저장소의 `omcustom` namespace와 무관해 즉각적인 harness 변경은 불필요합니다.
- `/doctor prompt-audit`·`claude plugin validate` 강화 항목은 R016 예산 게이트·R017 plugin validate 실행 시 참고할 보조 도구로 기록해 두었으며 룰 수정은 불필요합니다.
- auto-memory 차단 결함 수정, auto mode 시작 조건 변경, `/context` MCP 집계, workflow 폴백 수정은 모두 기존 룰이 이미 다루는 전제를 강화하는 방향이며 룰 문안 변경은 불필요합니다.

---

## v2.1.284 (2026-09-28)

> Issue: #1755 — Claude Code v2.1.284 compatibility documentation
> Scope-ceiling check (R017): 설치 CC·npm latest 모두 **2.1.284**(`claude --version`=2.1.284, `npm view @anthropic-ai/claude-code version`=2.1.284 실측)로 이 릴리즈가 상한이며, 릴리즈 게시 시각은 2026-09-28T18:02:03Z(`gh release view v2.1.284 -R anthropics/claude-code --json publishedAt` 실측)입니다. 2.1.284보다 나중 릴리즈는 없습니다.

### Sonnet 5.5 · 모델 핀 이전

- CHANGELOG 원문: "Added Claude Sonnet 5.5 (`claude-sonnet-5-5`), now the default Sonnet model on the Anthropic API — 1M context, $2/$10 per Mtok with $0.20/Mtok cache reads"
  (284) Sonnet 5.5(`claude-sonnet-5-5`)가 추가되어 Anthropic API의 기본 Sonnet 모델이 되었습니다. #1755의 범위 결정에 따라 이 저장소는 v1.1.89에서 에이전트 모델 핀 전체를 `claude-sonnet-5-5`/`claude-opus-5-5`로 이전했으며, R006 Model Specification Tier 2 표에 `claude-sonnet-5-5` 행이 추가되었습니다. Tier 1 alias(`sonnet`)는 계속 CC가 해석하므로 프로젝트가 고정할 수 없다는 R006의 설명은 그대로입니다.

### 권한 · 시작 모드

- CHANGELOG 원문: "Added a "Yes, but ask again next time" answer to auto mode's prompt before a read outside the working directories, so you can allow that one read and still be asked about later ones"
  (284) 작업 디렉터리 밖 읽기를 묻는 auto mode 프롬프트에 "Yes, but ask again next time" 응답이 추가되어, 해당 읽기 한 건만 허용하고 이후 읽기는 계속 확인받을 수 있습니다. 이는 사용자 대화형 프롬프트의 응답 선택지이며 R010 Self-Check가 실측하는 유효 permission mode 판정과 R002 도구 티어 정책을 바꾸지 않습니다.
- CHANGELOG 원문: "Changed interactive terminal and VS Code sessions to start in auto mode when no permission mode is configured, on every plan and provider; `permissions.defaultMode` still overrides it"
  (284) permission mode가 설정되지 않은 대화형 터미널·VS Code 세션은 모든 플랜과 provider에서 auto mode로 시작합니다(`permissions.defaultMode`가 설정돼 있으면 계속 그 값이 우선). 위 v2.1.283 섹션의 "서드파티 provider 또는 텔레메트리 off" 조건이 모든 플랜·provider로 넓어진 것입니다. 이 변경은 대화형 터미널·VS Code 세션에 대한 것이므로, R010 Self-Check의 `jq -r '.permissions.defaultMode // "unset"'`(R010은 이를 user·project·local 세 범위에 적용, 무인 실행 전 점검)가 "unset"을 내더라도 무인(`-p`/headless) 실행의 모드를 이 변경으로 판단해서는 안 됩니다. 무인 실행은 이 변경의 대상이 아닙니다.

### 상태줄 · 재시도 · 컨텍스트

- CHANGELOG 원문: "Added dollar amounts to the Claude apps gateway spend limit in `/usage` and the status line (for example "$271.40 / $500.00 spent this month") when the gateway runs this version or later; the status line's `rate_limits.spend_limit` also gains `used_usd`, `limit_usd` and `period`"
  (284) 상태줄의 `rate_limits.spend_limit`에 `used_usd`, `limit_usd`, `period` 필드가 추가되었습니다(gateway가 이 버전 이상일 때). R012 Statusline API 포맷은 이 필드를 요구하지 않으므로 `.claude/statusline.sh` 확장은 선택 사항입니다.
- CHANGELOG 원문: "Fixed a damaged response stream showing raw errors such as "JSON Parse error" or "undefined is not an object", or writing the word "undefined" into an answer, instead of being retried or reported as an interrupted response"
  (284) 손상된 응답 스트림이 원시 오류("JSON Parse error" 등)나 답변 속 "undefined" 문자열로 노출되던 결함이 수정되어 재시도되거나 중단된 응답으로 보고됩니다. R004 Retryable 재시도 전략을 플랫폼이 이 경로에서도 수행하므로, 구버전 세션의 "undefined" 혼입은 모델 오류가 아니라 스트림 손상이었을 수 있습니다.
- CHANGELOG 원문: "Fixed an overloaded or server error arriving right after a thinking block ending the turn with an error instead of being retried"
  (284) thinking 블록 직후에 도착한 overloaded·서버 오류가 재시도되지 않고 턴을 오류로 끝내던 결함이 수정되었습니다. R004 v2.1.246/257 자동 이어감 노트와 같은 계열이며, 무인 루프 중단을 "재시도 로직 부재"로 오진하기 전에 확인할 경계가 하나 더 생겼습니다.
- CHANGELOG 원문: "Fixed "Prompt is too long" errors that persisted after compacting: when the compacted request is still too long, Claude Code now compacts once more, keeping less of the recent conversation"
  (284) compact 후에도 요청이 너무 길면 CC가 최근 대화를 덜 남기고 한 번 더 compact합니다. R013의 v2.1.269/274 "Prompt is too long" 수정 노트를 이어받는 항목이며, 재compact 이후에는 최근 대화 보존량이 줄어든다는 점을 컨텍스트 예산 판단에 반영해야 합니다.

### 규칙 · 훅 · 메시징

- CHANGELOG 원문: "Fixed rules symlinked into `.claude/rules` from outside the project being skipped without ever showing the external-imports approval prompt; a `.claude` directory symlinked from outside the project now asks for the same approval"
  (284) 프로젝트 밖에서 `.claude/rules`로 symlink된 룰이 승인 프롬프트 없이 건너뛰어지던 결함이 수정되었고, 프로젝트 밖에서 symlink된 `.claude` 디렉터리도 같은 승인을 요구합니다. 이 저장소의 룰은 프로젝트 내부 실파일이므로 영향이 없지만, 룰을 외부 경로에서 링크하는 사용자 환경에서는 승인 프롬프트가 새로 나타납니다.
- CHANGELOG 원문: "Fixed the debug log dropping a failed hook's stderr when the hook also wrote to stdout, and logging nothing for a failed hook with no output; failed hooks now also log their status code"
  (284) 실패한 훅의 stderr가 stdout과 함께 쓰였을 때 debug 로그에서 누락되던 결함과, 출력 없는 실패 훅이 아무것도 기록되지 않던 결함이 수정되었고 상태 코드도 기록됩니다. R021 훅 발화 진단(배선 확인 ≠ 발화 확인)에서 debug 로그를 근거로 삼을 때 신뢰도가 높아집니다.
- CHANGELOG 원문: "Fixed `{"decision":"block"}` returned by Elicitation and ElicitationResult hooks being ignored; it now declines the MCP elicitation, as exit code 2 does"
  (284) Elicitation·ElicitationResult 훅이 반환한 `{"decision":"block"}`이 무시되던 결함이 수정되어 exit code 2와 같이 MCP elicitation을 거부합니다. 이 저장소는 해당 훅을 배선하지 않으므로 R021 Enforcement Tiers 변경은 불필요합니다.
- CHANGELOG 원문: "Fixed sessions launched without the `SendMessage` tool (such as by Claude Desktop) still being told to message other sessions with it"
  (284) `SendMessage` 도구 없이 시작된 세션(예: Claude Desktop)에 여전히 그 도구로 메시지를 보내라고 안내하던 결함이 수정되었습니다. R018 Detection이 이미 `SendMessage` 존재를 Teams 활성 증거로 쓰지 않으므로 판정표 변경은 불필요합니다.

### 서브에이전트 · 출력 · 메모리

- CHANGELOG 원문: "Fixed the Explore subagent switching to Opus on the Claude API when the session runs a model ID Claude Code doesn't recognize, such as a custom model behind a proxy; Explore now inherits that model"
  (284) 세션이 CC가 인식하지 못하는 모델 ID(예: proxy 뒤 custom 모델)로 실행될 때 Explore 서브에이전트가 Opus로 전환되던 결함이 수정되어 이제 그 모델을 상속합니다. R006 모델 명세 표의 `inherit` 의미와 같은 방향이며, 구버전에서 Explore가 Opus로 전환된 관측은 이 결함이 원인일 수 있습니다.
- CHANGELOG 원문: "Fixed `/loop` status updates in self-paced mode often not being shown because Claude wrote them only in its reasoning; Claude now writes each update, and the outcome when the loop stops, as visible text"
  (284) self-paced `/loop`의 상태 갱신이 reasoning에만 쓰여 표시되지 않던 결함이 수정되어, 각 갱신과 루프 종료 결과가 visible text로 기록됩니다. 원문상 원인은 Claude가 갱신을 reasoning에만 썼다는 모델 출력 동작이며, R007/R008 헤더·접두사가 text 블록에 남지 않던 문제(R008 원인 귀속 노트)와 같은 원인이라는 근거는 없습니다. 이 수정이 R008 text 블록 부재율 전반을 해소한다는 증거는 없으므로 계수 결과는 실측으로 확인해야 합니다.
- CHANGELOG 원문: "Improved auto-memory loading: invisible characters and tags that imitate Claude Code's own markup are neutralized in `MEMORY.md` and recalled memory notes before they reach Claude"
  (284) `MEMORY.md`와 회상된 메모리 노트에서 보이지 않는 문자와 CC 자체 markup을 흉내 내는 태그가 Claude에 도달하기 전에 무력화됩니다. R011 native auto memory 경로의 방어가 강화된 것이며, 메모리에 `<system-reminder>` 류 태그를 그대로 적어 두는 관행은 더 이상 원문 그대로 전달되지 않는다고 봐야 합니다.

기타 86건 — 이 저장소 비해당(VSCode 18건, Claude Tag 10건, Cloud sessions 1건, Code Review 1건 포함, 나머지 56건은 gateway·vim 모드·키바인딩·UI 리스트·plugin 화면·Windows/Linux 세부사항 등 harness 비영향). 실측: `gh issue view 1755 --json body --jq .body | sed -n '/^## 릴리즈 요약/,$p' | grep -c '^- '` = 100건 중 위 본문 14건(Sonnet 5.5·모델 핀 1, 권한·시작 모드 2, 상태줄·재시도·컨텍스트 4, 규칙·훅·메시징 4, 서브에이전트·출력·메모리 3)을 다뤘으므로 100 − 14 = 86건입니다.

**Action items**:
- v1.1.89에서 에이전트 모델 핀을 `claude-sonnet-5-5`/`claude-opus-5-5`로 이전했고 R006 Tier 2 표에 `claude-sonnet-5-5` 행을 추가했습니다(#1755 범위 결정).
- auto mode 시작 조건 확대와 "ask again next time" 응답은 R010 Self-Check의 유효 permission mode 실측 절차를 바꾸지 않으므로 룰 수정은 불필요합니다.
- 상태줄 `spend_limit` 필드, 재시도·재compact 수정, 훅 로그·Elicitation·`SendMessage` 안내 수정, Explore 상속, `/loop` 표시, auto-memory 무력화는 기존 룰이 이미 다루는 전제를 강화하는 방향이며 룰 문안 변경은 불필요합니다.

---

## v2.1.285 (2026-09-29)

> Issue: #1764 — Claude Code v2.1.285 compatibility documentation
> Scope-ceiling check (R017): 조사 시점의 최신 릴리즈는 2.1.288(`claude --version`=2.1.288)이며, 2.1.285 이후 2.1.286~2.1.288의 CHANGELOG를 확인한 결과 이 릴리즈 항목의 롤백(revert)은 관측되지 않았습니다. 다만 아래 백그라운드 시간 제한 항목은 2.1.288에서 적용 범위가 좁혀졌습니다(해당 항목 참조). 릴리즈 게시 시각은 2026-09-29T19:27:30Z입니다.

### 백그라운드 · 시간 제한

- CHANGELOG 원문: "Changed background Bash and PowerShell commands to stop after a time limit (their `timeout` with `run_in_background`, default 30 min, max 2 h); Claude is notified when one is stopped"
  (285) 백그라운드 Bash·PowerShell 명령이 시간 제한(`run_in_background`와 함께 쓰는 `timeout`, 기본 30분, 최대 2시간) 후 중단되며, 중단되면 Claude에 알림이 갑니다. auto-dev.yaml의 ci-check 단계는 단일 한정 호출 `gh run watch <run-id> --exit-status`를 선택적으로(optionally) `run_in_background`로 실행하도록 안내하므로, 백그라운드로 실행하는 경우에 한해 이 기본 30분 제한이 확인할 지점이지만, 어떤 룰도 백그라운드 제한을 규정하지 않으므로 룰 문안 변경은 불필요합니다.
  (288) 이후 이 제한은 좁혀졌습니다. CHANGELOG 원문: "Changed the background command time limit to apply only in unattended sessions (`-p`, Agent SDK, CI, cloud); terminal, desktop app and VS Code sessions have no limit" — 대화형 터미널 세션에는 제한이 없고 `-p`·SDK·CI·cloud 세션에만 남습니다. 이는 위 변경의 롤백이 아니라 적용 범위의 축소입니다.

### 서브에이전트 · 권한 모드

- CHANGELOG 원문: "Improved subagents in auto mode: a subagent's run now ends as soon as it hands its report back to its caller, instead of taking extra turns that reach no one"
  (285) auto mode의 서브에이전트가 보고를 호출자에게 넘기는 즉시 종료되며, 아무에게도 닿지 않는 추가 턴을 쓰지 않습니다. 플랫폼 동작 개선이며 R009/R018의 maxTurns 절단 노트는 영향을 받지 않습니다.
- CHANGELOG 원문: "Fixed fork subagents not keeping the session's plan mode or `dontAsk` mode: a fork now runs under its parent's permission mode and cannot exit plan mode"
  (285) fork 서브에이전트가 부모의 permission mode로 실행되고 plan mode를 빠져나갈 수 없습니다. 서브에이전트의 유효 모드를 부모 세션이 결정한다는 R010 Self-Check의 전제를 강화하는 항목입니다.
- CHANGELOG 원문: "Fixed background subagents in auto mode prompting a second, redundant reply after each report"
  (285) auto mode의 백그라운드 서브에이전트가 보고마다 중복 응답을 한 번 더 요구하던 결함이 수정되었습니다. 백그라운드 서브에이전트 보고를 다루는 맥락 정보이며 룰 변경은 없습니다.
- CHANGELOG 원문: "Fixed `claude -p --permission-prompt-tool`: a background subagent's permission request now goes to the prompt tool instead of being auto-denied"
  (285) `claude -p --permission-prompt-tool` 사용 시 백그라운드 서브에이전트의 권한 요청이 자동 거부되는 대신 prompt tool로 전달됩니다. headless 권한 라우팅에 관한 항목이며 이 저장소에는 연결된 배선이 없습니다.
- CHANGELOG 원문: "Changed `claude -p` and Python Agent SDK sessions on third-party providers or with telemetry off to start in auto mode when no permission mode is configured, like interactive sessions; `--permission-mode` still overrides it"
  (285) 서드파티 provider이거나 텔레메트리가 꺼진 `claude -p`·Python Agent SDK 세션도 permission mode가 설정되지 않았으면 대화형 세션처럼 auto mode로 시작하며 `--permission-mode`가 계속 우선합니다. 위 v2.1.283·v2.1.284 섹션의 auto mode 시작 조건 노트를 이어받는 항목입니다. R010 Self-Check는 user·project·local 세 범위의 `permissions.defaultMode`를 함께 실측하는 절차이며, 이 항목으로 바뀌지 않습니다.

### 훅

- CHANGELOG 원문: "Fixed synchronous hooks hanging Claude Code while a background process the hook started (for example `some-daemon &`) kept its output open; the hook now finishes shortly after its own process exits"
  (285) 훅이 시작한 백그라운드 프로세스가 출력을 열어 둔 동안 동기 훅이 Claude Code를 멈추게 하던 결함이 수정되어, 훅은 자신의 프로세스가 끝난 직후 종료됩니다. 훅 신뢰성에 관한 항목이며 R021 훅 발화 진단의 맥락 정보입니다.
- CHANGELOG 원문: "Fixed hooks and SDK permission callbacks seeing a missing or outdated plan on ExitPlanMode when the plan was written in the same response"
  (285) 같은 응답에서 plan이 작성된 경우 훅과 SDK 권한 콜백이 ExitPlanMode 시점에 plan을 보지 못하거나 오래된 plan을 보던 결함이 수정되었습니다. 이 저장소는 ExitPlanMode 훅을 배선하지 않으므로 영향이 없습니다.

### Workflow · 재시도

- CHANGELOG 원문: "Fixed a failed `agent()`, `parallel()` or `pipeline()` call that a workflow script awaits later, or not at all, being treated as an unhandled promise rejection, which could end a background session"
  (285) workflow 스크립트가 나중에 await하거나 아예 await하지 않는 `agent()`·`parallel()`·`pipeline()` 호출의 실패가 unhandled promise rejection으로 처리되어 백그라운드 세션을 끝낼 수 있던 결함이 수정되었습니다. R023 Workflow Script Sanity Check의 맥락 정보입니다.
- CHANGELOG 원문: "Fixed a failing API request being retried up to 21 times when streaming kept failing; the non-streaming fallback now shares the request's retry budget instead of getting a fresh set of retries"
  (285) 스트리밍이 계속 실패할 때 API 요청이 최대 21회까지 재시도되던 결함이 수정되어, non-streaming fallback이 새 재시도 횟수를 받는 대신 요청의 재시도 예산을 공유합니다. R004 Retryable 재시도 전략의 맥락 정보입니다.

### MCP

- CHANGELOG 원문: "Changed MCP tools so a tool that sets its own `_meta['anthropic/alwaysLoad']` to false stays deferred when its `--mcp-config`, Agent SDK or plugin server is set to `alwaysLoad`"
  (285) 도구가 자신의 `_meta['anthropic/alwaysLoad']`를 false로 설정하면, 해당 서버(`--mcp-config`, Agent SDK, plugin)가 `alwaysLoad`로 설정돼 있어도 그 도구는 deferred 상태를 유지합니다. 이 저장소의 설정에는 `alwaysLoad`가 없으므로 영향이 없습니다.

### 메모리 · 컨텍스트

- CHANGELOG 원문: "Changed /memory so that Auto-memory can no longer be turned on from a background session or from a session one of Claude Code's own tools started; turning it off there still works"
  (285) 백그라운드 세션이나 Claude Code 자체 도구가 시작한 세션에서는 `/memory`로 Auto-memory를 켤 수 없고 끄는 것만 가능합니다. R011의 native auto memory 경로 설명은 바뀌지 않습니다.
- CHANGELOG 원문: "Changed sessions behind a custom `ANTHROPIC_BASE_URL` to use the 1M context window of models that have one (Opus 4.7+, Sonnet 5+, Fable); run `/autocompact 200k` if your gateway stops at 200K"
  (285) 커스텀 `ANTHROPIC_BASE_URL` 뒤의 세션이 1M 컨텍스트 창을 가진 모델(Opus 4.7+, Sonnet 5+, Fable)에서 그 창을 사용하며, gateway가 200K에서 멈추면 `/autocompact 200k`를 실행하라고 안내합니다. R013 임계값은 창 대비 백분율이므로 이 환경에서는 절대 토큰량이 달라질 수 있습니다.

기타 123건 — 이 저장소 비해당(VSCode·Claude Code on the web·Claude Tag·Code Review 전용 항목과 UI 다이얼로그·키바인딩·vim 모드 등 harness 비영향 세부사항). 실측: `gh release view v2.1.285 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 136건 중 위 본문 13건을 다뤘으므로 136 − 13 = 123건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 백그라운드 시간 제한, 서브에이전트·권한 모드, 훅, Workflow·재시도, MCP, 메모리·컨텍스트 항목은 모두 기존 룰이 이미 다루는 전제를 강화하거나 이 저장소에 배선이 없는 기능에 관한 것이며 룰 문안 변경은 불필요합니다.

---

## v2.1.286 (2026-09-30)

> Issue: #1765 — Claude Code v2.1.286 compatibility documentation
> Scope-ceiling check (R017): 조사 시점의 최신 릴리즈는 2.1.288(`claude --version`=2.1.288)이며, 2.1.288 CHANGELOG에서 이 릴리즈 항목의 롤백은 관측되지 않았습니다. 릴리즈 게시 시각은 2026-09-30T19:10:13Z입니다.

### 서브에이전트

- CHANGELOG 원문: "Fixed foreground subagents sometimes missing the task-tracking tools (TaskCreate/Get/Update/List, TodoWrite) in sessions that have them enabled"
  (286) 작업 추적 도구(TaskCreate/Get/Update/List, TodoWrite)가 활성화된 세션에서 foreground 서브에이전트가 가끔 그 도구를 받지 못하던 결함이 수정되었습니다. 이 수정은 해당 도구가 활성화된 세션에만 적용되며 이 저장소 환경에는 그 도구가 없으므로, R002의 † 표기(현행 환경에 존재하지 않음)는 그대로 유효합니다.
- CHANGELOG 원문: "Fixed subagents spawned with worktree isolation loading the project CLAUDE.md and its imports a second time from the worktree copy on their first file read"
  (286) worktree 격리로 스폰된 서브에이전트가 첫 파일 읽기 때 worktree 사본에서 프로젝트 CLAUDE.md와 그 import를 한 번 더 로드하던 결함이 수정되었습니다. 중복 로드에 관한 플랫폼 수정이며 룰 변경은 없습니다.
- CHANGELOG 원문: "Fixed the commit attribution reminder being re-sent inside tool output when a model fallback lasts only one turn"
  (286) 모델 fallback이 한 턴만 지속될 때 commit attribution 안내가 도구 출력 안에서 다시 전송되던 결함이 수정되었습니다. 안내 중복에 관한 항목이며 룰 변경은 없습니다.

### Workflow · 재시도

- CHANGELOG 원문: "Fixed Workflow tool subagents being restarted from their original prompt when a connection stalled for a few minutes mid-response"
  (286) 응답 도중 연결이 몇 분간 정체되면 Workflow 도구의 서브에이전트가 원래 프롬프트부터 다시 시작되던 결함이 수정되었습니다. R023 Workflow 관련 맥락 정보입니다.
- CHANGELOG 원문: "Changed how failed API requests are retried: one limit now covers a whole model call, so with the default retry settings a failing call sends at most 14 requests"
  (286) 실패한 API 요청의 재시도 한도가 모델 호출 전체에 대해 하나로 적용되어, 기본 재시도 설정에서 실패하는 호출은 최대 14개의 요청을 보냅니다. 위 (285)의 재시도 예산 공유 수정을 이어받는 항목이며 R004 재시도 예산의 맥락 정보입니다.

### 스킬

- CHANGELOG 원문: "Improved commit guidance: when your project or user skills include one named `verify`, Claude is now told to run it right before committing, except for docs-only and tests-only commits"
  (286) 프로젝트 또는 사용자 스킬에 `verify`라는 이름의 스킬이 있으면 docs-only·tests-only 커밋을 제외하고 커밋 직전에 실행하라고 Claude에 안내됩니다. 관측한 범위에서 이 저장소에는 `verify`라는 이름의 스킬이 없고(`deep-verify`는 이름이 일치하지 않습니다) 사용자 스킬에서도 관측되지 않았으므로 조치는 없습니다.

### 훅 · 안정성

- CHANGELOG 원문: "Changed `--bare` to connect only the MCP servers named on the command line, send the model no system reminders, and start no background tasks; under `--bare`, a shell command that reaches its timeout now stops instead of moving to the background"
  (286) `--bare`는 명령줄에 지정한 MCP 서버만 연결하고, 모델에 system reminder를 보내지 않으며, 백그라운드 작업을 시작하지 않습니다. 또한 `--bare`에서는 timeout에 도달한 셸 명령이 백그라운드로 넘어가는 대신 중단됩니다. 이 저장소는 `--bare`를 사용하지 않으므로 영향이 없습니다.

### 모델

- CHANGELOG 원문: "Fixed every turn failing when the Anthropic API refuses the model your default or a model alias resolves to: Claude Code now retries once on the previous model of the same tier"
  (286) Anthropic API가 기본 모델 또는 모델 alias가 해석된 모델을 거부해 모든 턴이 실패하던 결함이 수정되어, 이제 같은 티어의 이전 모델로 한 번 재시도합니다. R006은 Tier 1 alias를 CC가 해석한다고 이미 규정하므로 문안 변경은 불필요합니다.

기타 80건 — 이 저장소 비해당(VSCode·Claude Code on the web·Claude Tag·Code Review 전용 항목과 UI 다이얼로그·키바인딩·vim 모드 등 harness 비영향 세부사항). 실측: `gh release view v2.1.286 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 88건 중 위 본문 8건을 다뤘으므로 88 − 8 = 80건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 서브에이전트, Workflow·재시도, 스킬, `--bare`, 모델 항목은 기존 룰이 이미 다루는 전제를 강화하거나 이 저장소에 해당 구성이 없는 항목이며 룰 문안 변경은 불필요합니다.

---

## v2.1.287 (2026-10-01)

> Issue: #1766 — Claude Code v2.1.287 compatibility documentation
> Scope-ceiling check (R017): 조사 시점의 최신 릴리즈는 2.1.288(`claude --version`=2.1.288)입니다. 2.1.288 CHANGELOG는 이 릴리즈의 항목을 롤백하지 않았고, 아래 `rm` 안전장치 수정은 오히려 `bash -c`·`sh -c` 스크립트로 확장되었습니다(288 CHANGELOG 원문: "Fixed a dangerous `rm` (such as one on `/` or the home directory) inside a `bash -c` or `sh -c` script running without a prompt in bypassPermissions mode or under a shell allow rule (anthropics/claude-code#96300)"). 릴리즈 게시 시각은 2026-10-01T18:00:22Z입니다.

### 지시 파일

- CHANGELOG 원문: "Fixed a folder's CLAUDE.md being attached a second time after resuming a session or after a compaction"
  (287) 세션을 재개하거나 compaction을 한 뒤 폴더의 CLAUDE.md가 한 번 더 첨부되던 결함이 수정되었습니다. R021의 재주입 경로는 `SessionStart` 훅(`claude-md-reinject.sh`)이며 CC 자체의 CLAUDE.md 첨부와 별개이므로 재주입은 계속 유지합니다. 다만 중복 첨부 위험이 있었다는 점은 기록해 둡니다.

### 권한 · rm

- CHANGELOG 원문: "Fixed a dangerous `rm` (such as one on `/` or the home directory) losing its always-ask safeguard when the same command also redirected output to a `~` or wildcard path"
  (287) 위험한 `rm`(예: `/` 또는 홈 디렉터리 대상)이 같은 명령에서 `~`나 와일드카드 경로로 출력을 리다이렉트할 때 항상 확인하는 안전장치를 잃던 결함이 수정되었습니다. R001의 `rm` 금지 맥락과 같은 방향의 플랫폼 수정이며 R001 문안 변경은 없습니다.
- CHANGELOG 원문: "Changed whole-tool `Bash` allow rules and allowing hooks to prompt for, not run, shell writes to files Claude Code's file tools refuse outright (the Anthropic profile store, the host credentials file)"
  (287) Bash 전체 allow 규칙과 허용 훅이, Claude Code의 파일 도구가 아예 거부하는 파일(Anthropic profile store, host credentials file)에 대한 셸 쓰기를 실행하지 않고 확인을 요구합니다. R002 Bash 티어의 맥락 정보이며 티어 정책은 바뀌지 않습니다.

### 훅

- CHANGELOG 원문: "Fixed hooks configured with `asyncRewake` waking Claude over and over with "found issues" notifications when the hook's script file is missing; the broken hook is now reported once"
  (287) `asyncRewake`로 구성된 훅의 스크립트 파일이 없을 때 "found issues" 알림으로 Claude를 계속 깨우던 결함이 수정되어, 깨진 훅은 한 번만 보고됩니다. 관측한 범위에서 이 저장소에는 `asyncRewake` 훅이 없으므로 영향이 없습니다.

### 텔레메트리

- CHANGELOG 원문: "Added `prompt_text` to the OpenTelemetry `user_prompt` event, a copy of `prompt` for backends that nest dotted keys; drop or mask it wherever you drop or mask `prompt` (anthropics/claude-code#70763)"
  (287) OpenTelemetry `user_prompt` 이벤트에 `prompt_text`가 추가되었고, `prompt`를 제거하거나 마스킹하는 곳에서는 이 필드도 같이 제거하거나 마스킹해야 합니다. monitoring-setup 스킬을 다루는 맥락 정보입니다.

### MCP

- CHANGELOG 원문: "Changed MCP server `alwaysLoad: false` to defer all of that server's tools behind tool search"
  (287) MCP 서버의 `alwaysLoad: false`는 그 서버의 모든 도구를 tool search 뒤로 deferred 처리합니다. 위 (285)의 `alwaysLoad` 항목과 같은 계열이며, 이 저장소의 설정에는 `alwaysLoad`가 없으므로 영향이 없습니다.

### 메모리 · 컨텍스트

- CHANGELOG 원문: "Changed Opus 4.7+ and Fable to use a 1M context window by default on Bedrock, Vertex, Foundry and the Claude apps gateway, with no `[1m]` suffix (`CLAUDE_CODE_DISABLE_1M_CONTEXT=1` keeps 200K)"
  (287) Bedrock, Vertex, Foundry, Claude apps gateway에서 Opus 4.7+와 Fable이 `[1m]` 접미사 없이 기본으로 1M 컨텍스트 창을 사용하며 `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`이면 200K를 유지합니다. R013 임계값은 창 대비 백분율이므로 절대 토큰량은 이 설정에 따라 달라집니다.

### 모델

- CHANGELOG 원문: "Fixed picking Fable in `/model` on a claude.ai login saving the current version's id, so your saved default now follows the newest Fable like Opus and Sonnet do"
  (287) claude.ai 로그인에서 `/model`로 Fable을 고르면 현재 버전의 id가 저장되던 결함이 수정되어, 저장된 기본값이 Opus·Sonnet처럼 최신 Fable을 따라갑니다. R006 모델 티어 설명의 맥락 정보이며 룰 변경은 없습니다.

기타 98건 — 이 저장소 비해당(VSCode·Claude Code on the web·Claude Tag·Code Review 전용 항목과 UI 다이얼로그·키바인딩·vim 모드 등 harness 비영향 세부사항). 실측: `gh release view v2.1.287 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 106건 중 위 본문 8건을 다뤘으므로 106 − 8 = 98건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 지시 파일, 권한·`rm`, 훅, 텔레메트리, MCP, 메모리·컨텍스트, 모델 항목은 기존 룰이 이미 다루는 전제를 강화하거나 이 저장소에 해당 구성이 없는 항목이며 룰 문안 변경은 불필요합니다. R021의 `SessionStart` 재주입은 유지합니다.

---

## v2.1.288 (2026-10-02)

> Issue: #1790 — Claude Code v2.1.288 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-05)의 최신 릴리즈는 2.1.289입니다(`claude --version`=2.1.289, `npm view @anthropic-ai/claude-code version`=2.1.289). 2.1.289 CHANGELOG에는 "[VSCode] Reverted a 2.1.288 change to `claude auth status` that may have made sign-outs more frequent"가 있으나, 2.1.288 CHANGELOG 절에는 `claude auth status` 문구가 없어(`grep -F` 0건) 되돌려진 288 항목을 특정할 수 없고 VSCode 전용이므로 아래 항목의 롤백은 확인되지 않았습니다. 릴리즈 게시 시각은 2026-10-02T20:19:57Z입니다(`gh release view v2.1.288 --repo anthropics/claude-code --json publishedAt`).

### 세션 · 재개 · 컨텍스트

- CHANGELOG 원문: "Fixed mid-response API timeouts failing the turn: non-interactive sessions and subagents now continue from the partial response, and thinking-only responses are retried"
  (288) 응답 도중 API 타임아웃이 턴을 실패시키던 결함이 수정되어, 비대화형 세션과 서브에이전트가 부분 응답에서 이어가고 thinking만 있는 응답은 재시도됩니다. R004 Retryable 재시도 전략을 플랫폼이 서브에이전트 경로에서도 수행한다는 (257)·(246)의 자동 이어감과 같은 계열이므로, 위임 에이전트의 중간 종료를 진단할 때 네트워크 절단 축은 후순위로 두고 R020의 maxTurns 한도를 먼저 확인하는 기존 순서를 유지합니다. 룰 변경은 없습니다.
- CHANGELOG 원문: "Fixed long conversations failing with "Prompt is too long" instead of auto-compacting when the last reply reported zero token usage"
  (288) 마지막 응답이 토큰 사용량 0을 보고하면 긴 대화가 auto-compact 대신 "Prompt is too long"으로 실패하던 결함이 수정되었습니다. R013 컨텍스트 예산·(269)(274)의 "Prompt is too long" 계열 수정과 같은 맥락이며 임계값 정의는 바뀌지 않습니다. `/fsd` 같은 장기 자율 루프에 유리한 수정입니다.
- CHANGELOG 원문: "Fixed `--resume` sometimes dropping files and other context that a compaction had just restored"
  (288) `--resume`이 compaction 직후 복원된 파일과 컨텍스트를 간혹 누락하던 결함이 수정되었습니다. 압축·재시작 뒤 CLAUDE.md를 다시 읽는 R010의 Session Continuity 절차는 그대로 유지하며(재개 관련 버전 노트는 R011이 담당합니다), 이 수정은 구버전 재개 세션의 컨텍스트 누락을 모델 규칙 위반으로만 귀속하지 않는 근거가 됩니다.
- CHANGELOG 원문: "Fixed a resumed session sometimes not saving the last response of a turn, so that the next `--resume` showed the prompt unanswered"
  (288) 재개된 세션이 간혹 턴의 마지막 응답을 저장하지 못해 다음 `--resume`에서 프롬프트가 미응답으로 보이던 결함이 수정되었습니다. 미응답처럼 보이지만 실제로는 응답이 있었을 수 있는 역방향 사례이므로 R020의 Failure/Interrupt Report ≠ Actual Failure (reverse direction) 조항대로, 재개 뒤 미응답으로 보이는 턴은 트랜스크립트 표시가 아니라 산출물 실측으로 판정합니다.
- CHANGELOG 원문: "Fixed resume occasionally loading a transcript cut short when the same session rewrote the file during the load"
  (288) 같은 세션이 로드 중 파일을 다시 쓰면 재개가 간혹 잘린 트랜스크립트를 읽던 결함이 수정되었습니다. 트랜스크립트 계수(`scripts/count-r007-r008.sh`, R023)의 입력 신뢰도에 관한 맥락 정보입니다. R011의 (275) 노트는 275 이전에 malformed 엔트리 하나 때문에 재개에 실패한 세션을 대상으로 R020 트랜스크립트 계수를 하한값으로 취급하도록 하며, 잘린 트랜스크립트를 읽은 세션의 계수도 하한값으로 보는 것이 같은 방향입니다 [가설 — 잘린 로드 세션의 계수 보정은 (275) 노트가 직접 다루지 않는 유비]. 룰 변경은 없습니다.
- CHANGELOG 원문: "Fixed resuming a conversation started on 2.1.286 or earlier dropping the model's earlier thinking"
  (288) 2.1.286 이하에서 시작한 대화를 재개하면 모델의 이전 thinking이 누락되던 결함이 수정되었습니다. 맥락 정보이며 영향은 확인되지 않았습니다.
- CHANGELOG 원문: "Fixed session titles, memory recall and prompt hooks failing on Mantle or behind gateways that reject structured outputs; added `CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS` to turn structured outputs off"
  (288) Mantle이나 structured outputs를 거부하는 게이트웨이 뒤에서 세션 제목·메모리 recall·prompt 훅이 실패하던 결함이 수정되었고, `CLAUDE_CODE_DISABLE_STRUCTURED_OUTPUTS`로 structured outputs를 끌 수 있습니다. `b95cf76b` 기준(v2.0.51에서 제거) 이 저장소에는 `type: prompt` 훅이 PostCompact(matcher `*`) 1개 있으나, 프로젝트 `.claude/settings.json`에 `env`가 없고(`.claude/settings.local.json`의 env 키는 `CLAUDE_COST_CAP`뿐) Mantle·게이트웨이 설정이 관측되지 않아 영향이 없습니다.
- CHANGELOG 원문: "Changed `/autocompact` to save the auto-compact window per model, so each model keeps its own setting when you switch"
  (288) `/autocompact`가 auto-compact 창을 모델별로 저장하므로 모델을 바꿔도 각 모델이 자기 설정을 유지합니다. R013 임계값은 창 대비 백분율이므로 모델 전환 시 절대 토큰량이 모델별 설정에 따라 달라질 수 있습니다 [가설 — 저장소에서 /autocompact 사용 여부 미관측].
- CHANGELOG 원문: "Fixed the first request in a fresh environment or after a model switch using the built-in output limit and auto-compact window, not the server's; that request may now wait up to 1.5 seconds"
  (288) 새 환경이나 모델 전환 뒤 첫 요청이 서버의 출력 한도·auto-compact 창 대신 내장값을 쓰던 결함이 수정되었고, 그 요청은 이제 최대 1.5초 기다릴 수 있습니다. 위 `/autocompact` 항목과 함께 R013 컨텍스트 예산의 절대 토큰량 해석에 관한 맥락 정보이며, 임계값 정의는 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed unattended sessions (`CLAUDE_CODE_RETRY_WATCHDOG`) retrying for hours after a very long response stream failed; Claude Code now streams again, and gives up after three timeouts"
  (288) `CLAUDE_CODE_RETRY_WATCHDOG`을 쓰는 무인 세션이 매우 긴 응답 스트림 실패 뒤 몇 시간씩 재시도하던 결함이 수정되어, 이제 다시 스트리밍하고 타임아웃 세 번 뒤 포기합니다. R018의 (260) 노트가 이 환경 변수를 예시로 언급합니다. (288) 타임아웃 세 번 뒤 포기하는 동작은 R004의 최대 3회 재시도 후 보고하는 전략과 방향이 같습니다. (288) 저장소에서 이 환경 변수 사용은 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed headless (`-p` / SDK) sessions occasionally ignoring SIGTERM when a supervisor such as `timeout` or systemd sends SIGCONT alongside it"
  (288) 감독자(`timeout`, systemd 등)가 SIGCONT를 함께 보낼 때 headless(`-p` / SDK) 세션이 간혹 SIGTERM을 무시하던 결함이 수정되었습니다. 관측한 범위에서 `infra/hada-scout/scout-runner.sh`가 `timeout "${SCOUT_TIMEOUT}" claude -p`(`-k` 없음)로 실행하므로 해당 구성입니다. 288 이전에는 SIGTERM이 간혹 무시되어 실행이 끝나지 않을 수 있었다는 회고적 함의가 있습니다 [가설 — 실제 배포 여부와 이미지의 CC 버전 미실측]. 룰 변경은 없습니다. 이 스크립트를 포함한 `infra/hada-scout/`는 v2.0.27(#1982)에서 삭제되었습니다.

### 권한 · auto mode · rm

- CHANGELOG 원문: "Fixed auto mode denials pointing Claude at a Bash permission rule when the blocked tool was not Bash"
  (288) 차단된 도구가 Bash가 아닌데도 auto mode 거부 메시지가 Bash 권한 규칙을 가리키던 결함이 수정되었습니다. 이 저장소가 추적하는 프로젝트 settings의 `defaultMode`는 `bypassPermissions`이고(`git show 82a7e4c6:.claude/settings.json | jq -r '.permissions.defaultMode'`), R010 「Universal bypassPermissions」에 따르면 2.1.257부터 project·local의 이 값은 무시되어 그 범위가 `default`로 귀결하며, bypass가 아닌 user 값(`auto` 포함)을 덮습니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (68cf466b 기준 :588), `claude -p` init `permissionMode` 실측, CC 2.1.289). 작성 기기에서는 사용자 scope `defaultMode`가 `auto`로 관측되었으나(`jq -r '.permissions.defaultMode // "unset"' ~/.claude/settings.json`; 기기별 설정이라 저장소 사실이 아닙니다), 이 규칙대로라면 그 기기의 `claude -p` 세션은 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않는 한 auto mode가 아니라 `default`로 시작합니다. 대화형 TTY 세션의 유효 모드는 R010이 `-p` 결과와 조정하지 않은 `[가설]`이므로, 이 수정은 auto mode가 실제로 활성인 세션에 한해 관련됩니다. R001의 classifier 차단 후 재시도 금지 취지와 R010 STOP Protocol의 진단 정확도가 높아질 뿐 규범은 그대로입니다.
- CHANGELOG 원문: "Improved auto mode: when a conversation grows too long for the client-side safety classifier to review, it is now compacted instead of prompting for, or failing, every tool call"
  (288) auto mode에서 대화가 클라이언트 측 안전 classifier가 검토하기에 너무 길어지면 모든 도구 호출을 묻거나 실패시키는 대신 compact됩니다. 이 저장소의 긴 세션 중 auto mode가 실제로 활성인 세션에만 해당합니다(바로 위 항목의 R010 판정 — 이 저장소처럼 project에 `bypassPermissions`가 있고 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않으며 user 값이 bypass가 아닐 때 `claude -p`는 `default`로 시작, 대화형 세션은 `[가설]`). 구버전의 긴 auto mode 세션에서 도구 호출 거부·프롬프트가 있었다면 모델 규칙 위반으로만 귀속할 수 없습니다 [가설 — 해당 거부·프롬프트가 실제로 있었는지 미관측]. R002·R021 문안 변경은 없습니다.
- CHANGELOG 원문: "Changed the client-side auto mode classifier to ignore an `ANTHROPIC_DEFAULT_SONNET_MODEL` pin that names Claude Sonnet 5.5 or Opus 5.5 and use Claude Sonnet 5 instead"
  (288) 클라이언트 측 auto mode classifier는 Claude Sonnet 5.5 또는 Opus 5.5를 가리키는 `ANTHROPIC_DEFAULT_SONNET_MODEL` 고정을 무시하고 Claude Sonnet 5를 사용합니다. 관측한 범위에서 프로젝트 `.claude/settings.json`에 `env`가 없고 `.claude/settings.local.json`의 env 키는 `CLAUDE_COST_CAP`뿐이어서 이 env 고정은 쓰이지 않습니다(사용자 scope는 미관측). 이 저장소의 에이전트 핀은 frontmatter의 Tier 2 전체 ID(R006)이며, auto mode classifier가 에이전트 핀과 무관한 모델로 동작한다는 점은 R006 모델 설명의 맥락 정보입니다.
- CHANGELOG 원문: "Fixed Bash tool permission check to prompt before a `BASHPID` assignment whose value the shell would evaluate as arithmetic, instead of allowing it silently"
  (288) 셸이 산술식으로 평가할 값을 가진 `BASHPID` 할당을 조용히 허용하지 않고 먼저 확인합니다. R002 Bash 티어(Tier 4 승인) 방향의 플랫폼 수정이며 티어 정책은 바뀌지 않습니다. 저장소에 `BASHPID` 할당 사용은 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed a dangerous `rm` (such as one on `/` or the home directory) inside a `bash -c` or `sh -c` script running without a prompt in bypassPermissions mode or under a shell allow rule (anthropics/claude-code#96300)"
  (288) `bash -c`·`sh -c` 스크립트 안의 위험한 `rm`(예: `/`나 홈 디렉터리 대상)이 bypassPermissions 모드나 셸 allow 규칙 아래에서 프롬프트 없이 실행되던 결함이 수정되었습니다. 이 수정은 (287)의 `rm` 안전장치 수정이 스크립트 래퍼로 확장된 것이며, 가장 직접적인 선행 노트는 R001의 (261) 노트(positional parameter와 큰따옴표 `sh -c` 내부 `rm -rf`까지 확인을 확장)와 (273) 노트(bypass 모드 subshell 안의 `rm`)입니다. 관측한 범위에서 프로젝트 settings.json에는 `Bash(rm:*)` allow와 `defaultMode: bypassPermissions`(R010에 따라 2.1.257부터 프로젝트 scope에서는 무시됩니다)가 있고 `Bash(bash:*)`·`Bash(sh:*)` allow는 없습니다. 프로젝트 scope의 `bypassPermissions`가 무시되므로 이 저장소의 추적 설정만으로는 bypassPermissions 모드가 되지 않으며, 유효 모드는 local·user·managed 설정과 실행 플래그에 따라 기기마다 다릅니다(R010 「Universal bypassPermissions」, `.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (68cf466b 기준 :588)). R001 문안 변경은 없고, 이 플랫폼 가드는 R001의 위임 전 blast-radius 열거를 대체하지 않습니다.
- CHANGELOG 원문: "Changed the background command time limit to apply only in unattended sessions (`-p`, Agent SDK, CI, cloud); terminal, desktop app and VS Code sessions have no limit"
  (288) 백그라운드 명령 시간 제한이 무인 세션(`-p`, Agent SDK, CI, cloud)에만 적용되고, 터미널·데스크톱 앱·VS Code 세션에는 제한이 없습니다. 이 가이드 (285) 절의 백그라운드 시간 제한 항목("(288) 이후 이 제한은 좁혀졌습니다"로 이 불릿을 인용)과 이어지며, 룰 변경은 없습니다.

### 훅

- CHANGELOG 원문: "Fixed PreToolUse and PermissionRequest hooks being skipped when matching them failed or the tool's input could not be serialized to JSON; the call is now blocked"
  (288) matcher 평가 자체가 오류로 실패하거나 도구 입력을 JSON으로 직렬화할 수 없을 때 PreToolUse·PermissionRequest 훅이 건너뛰어지던 결함이 수정되어, 이제 해당 호출이 차단됩니다(matcher가 일치하지 않는 훅은 원래도 실행되지 않으며 이 항목의 대상이 아닙니다). 이 fail-closed 동작은 R021의 Hard Block 계열에 한정되지 않고 advisory를 포함한 모든 PreToolUse 그룹에 적용되므로, 평가 중 오류를 내는 matcher는 이제 호출을 차단합니다. 관측한 범위에서 PreToolUse 그룹은 12개(advisory 포함)이고 PermissionRequest 훅은 없습니다. R021 Advisory-first 정책 문안 변경은 없으며, 훅 matcher 편집 뒤 `bun run sync:hooks` 재생성 확인(R021)의 중요도가 커집니다.
- CHANGELOG 원문: "Fixed `idle_prompt` notification hooks firing while background agents are still running (anthropics/claude-code#93672)"
  (288) 백그라운드 에이전트가 실행 중인데 `idle_prompt` 알림 훅이 발화하던 결함이 수정되었습니다. `b95cf76b` 기준(v2.0.51에서 제거) Notification 훅은 1개이고 matcher가 `*`이며 `.message`를 stderr에 출력할 뿐이어서 영향은 stderr 줄 1개 수준입니다. 이 훅이 `idle_prompt` 알림에도 걸리는지는 확인하지 않았습니다 [가설 — matcher *가 idle_prompt 알림에도 걸릴 가능성].
- CHANGELOG 원문: "Fixed the InstructionsLoaded hook omitting agent_id and agent_type when a subagent's file access loads a rule or nested CLAUDE.md; rules and nested CLAUDE.md files loaded on file access now also report effort"
  (288) 서브에이전트의 파일 접근이 룰이나 nested CLAUDE.md를 로드할 때 InstructionsLoaded 훅이 agent_id·agent_type을 빠뜨리던 결함이 수정되었고, 파일 접근으로 로드된 룰·nested CLAUDE.md는 effort도 보고합니다. 관측한 범위에서 InstructionsLoaded 훅이 없어 영향이 없습니다(`jq -r '.hooks.InstructionsLoaded // [] | length' .claude/settings.json` = 0, `git grep -c -F 'InstructionsLoaded' -- .claude/hooks/hooks.json` 출력 없음(rc=1)). 훅 stdin 필드는 실측으로 확인한다는 기존 규율(R020 Config-Schema-Before-Edit)을 유지합니다.

### 지시 파일

- CHANGELOG 원문: "Fixed path-scoped `.claude/rules` and nested CLAUDE.md files not loading when Write or Edit creates or changes a file in their scope (previously only Read loaded them)"
  (288) path-scoped `.claude/rules`와 nested CLAUDE.md가 Write·Edit으로 해당 범위의 파일을 만들거나 바꿀 때도 로드됩니다(이전에는 Read만 로드). 관측한 범위에서 `.claude/rules/*.md`에는 frontmatter가 없어 path-scoped 룰이 없습니다(`paths:` 일치 1건은 R006 본문의 스킬 frontmatter 예시 줄입니다). `git ls-files '*CLAUDE.md'` 기준 CLAUDE.md 파일은 `CLAUDE.md`, `templates/CLAUDE.md` 2개이며, 이 중 nested CLAUDE.md는 `templates/CLAUDE.md`(루트와 내용이 다름)입니다. 따라서 288부터 `templates/` 아래 파일을 Write·Edit할 때도 이 파일이 로드됩니다. Edit과 기존 파일 덮어쓰기는 선행 Read가 필요하므로 새로 생기는 차이는 주로 새 파일 Write일 것입니다 [가설 — 선행 Read 때문에 Read 로드가 이미 일어났을 가능성]. R021의 `SessionStart` 재주입 경로는 별개이며 유지합니다.

### 서브에이전트 · Agent Teams

- CHANGELOG 원문: "Fixed agent teams: a plugin-defined agent spawned by name now runs with its own prompt, tools, disallowedTools and effort instead of the defaults"
  (288) agent teams에서 이름으로 스폰한 plugin 정의 에이전트가 기본값 대신 자기 prompt·tools·disallowedTools·effort로 실행됩니다. R018은 `TeamCreate` 부재 환경에서 비활성(dormant)이고 관측한 범위에서 `.claude-plugin/` 디렉토리가 없어 plugin 정의 에이전트도 없으므로 영향이 없습니다. 룰 변경은 없습니다.
- CHANGELOG 원문: "Fixed a stall when launching an agent whose `tools:` lists very many `Agent(...)` entries"
  (288) `tools:`에 `Agent(...)` 항목이 매우 많은 에이전트를 시작할 때의 정체가 수정되었습니다. 관측한 범위에서 `.claude/agents/*.md` 중 `tools:`에 `Agent(` 항목이 있는 파일은 0개이므로 영향이 없습니다. R006 에이전트 설계 문안 변경은 없습니다.
- CHANGELOG 원문: "Fixed Claude reporting a message to another session as delivered when that session held it: the notice now says it wasn't delivered and names the session, and in SDK sessions Claude can now learn of it mid-turn"
  (288) 다른 세션이 메시지를 보류하고 있는데 전달됨으로 보고하던 결함이 수정되어, 이제 전달되지 않았음과 세션 이름을 알리고 SDK 세션에서는 턴 도중에도 이를 알 수 있습니다. 직접 선행 노트는 R018의 (271) 노트(보류된 교차 세션 메시지, 전달됨 ≠ 읽힘)이며, R018 Scope의 "전달·열거 성공은 조율 신호일 뿐 승인 채널이 아니며 완료의 증거도 아니다"와 R020의 actual outcome ≠ attempt와 같은 방향입니다. 룰 변경은 없습니다.

### MCP · LSP

- CHANGELOG 원문: "Fixed MCP tool calls sometimes running twice when a remote server's result was over 16 MB or could not be parsed"
  (288) 원격 서버의 결과가 16MB를 넘거나 파싱할 수 없을 때 MCP 도구 호출이 간혹 두 번 실행되던 결함이 수정되었습니다. 부작용이 있는 MCP 호출의 중복 실행 위험에 관한 맥락 정보이며 R001·R002 문안 변경은 없습니다.
- CHANGELOG 원문: "Fixed LSP tool calls hanging indefinitely when a language server uses dynamic capability registration or stops responding; requests now time out after 60s (per-server `requestTimeout`)"
  (288) language server가 동적 capability 등록을 쓰거나 응답을 멈출 때 LSP 도구 호출이 무한 대기하던 결함이 수정되어, 요청이 60초 뒤 타임아웃됩니다(서버별 `requestTimeout`). R002 Tier 3의 LSP 도구에 관한 맥락 정보이며 룰 변경은 없습니다.

### 텔레메트리

- CHANGELOG 원문: "Fixed OpenTelemetry `claude_code.tool.blocked_on_user` spans reporting `unknown` source or decision in `-p` and SDK sessions and for PreToolUse hook approvals"
  (288) `-p`·SDK 세션과 PreToolUse 훅 승인에서 OpenTelemetry `claude_code.tool.blocked_on_user` span이 source·decision을 `unknown`으로 보고하던 결함이 수정되었습니다. monitoring-setup 스킬을 다루는 맥락 정보입니다.
- CHANGELOG 원문: "Fixed permission asks that ended unanswered, in `-p` or on an interrupted turn, emitting no `tool_decision` event"
  (288) `-p`에서 또는 인터럽트된 턴에서 응답 없이 끝난 권한 요청이 `tool_decision` 이벤트를 내보내지 않던 결함이 수정되었습니다. 응답 없는 권한 요청이 이제 관측 가능하다는 monitoring-setup 맥락 정보이며, R003 인터럽트 처리·R020 인터럽트 규칙의 문안 변경은 없습니다.

### 코드 리뷰

- CHANGELOG 원문: "Added `--max-findings <n>|all` to /code-review to report more or fewer findings than the usual limit; the choice is reused until you pass `--max-findings default`"
  (288) `/code-review`에 `--max-findings <n>|all`이 추가되어 보고 건수 상한을 바꿀 수 있고, 선택값은 `--max-findings default`를 지정할 때까지 다음 실행에도 유지됩니다. R023의 (232) 노트가 `/code-review`를 Tier 3 검증 호출로 다루므로, 상한이 걸린 리뷰를 완전한 리뷰로 오인할 수 있다는 함의가 있습니다. 관측한 범위에서 이 저장소 파이프라인에 `/code-review` 호출은 없습니다. 룰 변경은 없습니다.

### 설치

- CHANGELOG 원문: "Fixed the npm auto-updater reporting success when the platform-native binary failed to download and only the placeholder `claude` stub was installed"
  (288) npm auto-updater가 플랫폼 네이티브 바이너리 다운로드에 실패하고 placeholder `claude` 스텁만 설치됐는데도 성공을 보고하던 결함이 수정되었습니다. R020의 actual outcome ≠ attempt가 설치 도메인에 나타난 사례입니다. R017 게이트의 `claude --version` 실측이 스텁 설치 실패를 부수적으로 드러낼 수 있습니다 [가설 — 스텁이 `--version` 출력으로 구분되는지 미실측]. 룰 변경은 없습니다.

기타 59건 — 이 저장소 비해당(VSCode·Cloud sessions·Cowork·Claude Tag·Claude in Chrome·플러그인 마켓플레이스/`--plugin-dir`·mods·screen reader 모드·agents view 키바인딩·Windows·Bedrock/Vertex 인증 등 harness 비영향 세부사항). 실측: `gh release view v2.1.288 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 89건 중 위 본문 30건을 다뤘으므로 89 − 30 = 59건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 세션·재개·컨텍스트, 권한·auto mode·`rm`, 훅, 지시 파일, 서브에이전트·Agent Teams, MCP·LSP, 텔레메트리, 코드 리뷰, 설치 항목은 기존 룰이 이미 다루는 전제를 강화하거나, 이 저장소에 해당 구성이 없거나, 해당 구성이 있어도 현재 행동을 바꾸는 규범이 아니므로 룰 문안 변경은 불필요합니다. R021의 `SessionStart` 재주입은 유지합니다.
- 제안 없음: R016 정책상 룰에는 현재 행동을 바꾸는 규범만 1줄로 들어가며, 위 항목 중 행동을 바꾸는 것은 확인되지 않았습니다.
- 미확인 사항(`b95cf76b` 기준, 이 훅은 v2.0.51에서 제거): Notification 훅(matcher `*`)이 `idle_prompt` 알림에도 걸리는지는 확인하지 않았습니다 [가설 — matcher *가 idle_prompt 알림에도 걸릴 가능성].
- 미확인 사항: `infra/hada-scout/scout-runner.sh`(`timeout … claude -p`)의 실제 배포 여부와 이미지의 CC 버전은 확인하지 않았습니다 [가설 — 배포 이미지가 288 미만 CC를 쓸 가능성]. 이 디렉토리는 v2.0.27(#1982)에서 삭제되어 이 미확인 사항은 더 이상 저장소 코드에 해당하지 않습니다.

---

## v2.1.289 (2026-10-03)

> Issue: #1791 — Claude Code v2.1.289 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-05)의 최신 릴리즈는 2.1.289입니다(`claude --version`=2.1.289, `npm view @anthropic-ai/claude-code version`=2.1.289). 따라서 이 릴리즈 이후 릴리즈의 롤백 확인 대상이 없습니다. 이 릴리즈 CHANGELOG의 "[VSCode] Reverted a 2.1.288 change to `claude auth status` that may have made sign-outs more frequent"는 2.1.288 항목의 롤백이며 VSCode 전용입니다(288 절에는 `claude auth status` 문구가 없습니다). 릴리즈 게시 시각은 2026-10-03T23:07:17Z입니다(`gh release view v2.1.289 --repo anthropics/claude-code --json publishedAt`).

### 권한 · Bash deny/ask 규칙

- CHANGELOG 원문: "Fixed Bash deny and ask rules missing a command behind an environment variable prefix with an expanded value (e.g. `TZ="$HOME" rm -rf build`) when the sandbox auto-allows commands"
  (289) sandbox가 명령을 자동 허용하는 경우, 확장된 값을 가진 환경 변수 접두(예: `TZ="$HOME" rm -rf build`) 뒤의 명령을 Bash deny·ask 규칙이 놓치던 결함이 수정되었습니다. R002·R001의 `rm` 금지 맥락과 같은 방향의 플랫폼 수정입니다. 관측한 범위에서 프로젝트 `.claude/settings.json`에는 `permissions.deny`가 0개이고 `sandbox` 설정이 없어 이 수정의 전제 조건(sandbox auto-allow)이 없으므로 영향이 없습니다.
- CHANGELOG 원문: "Fixed a Bash deny or ask rule being skipped under sandbox auto-allow when a bare variable assignment came before the command"
  (289) sandbox auto-allow 상태에서 명령 앞에 bare 변수 할당이 오면 Bash deny·ask 규칙이 건너뛰어지던 결함이 수정되었습니다. 위 항목과 같은 전제(sandbox auto-allow)를 요구하므로 관측한 범위에서 이 저장소에는 해당하지 않습니다.
- CHANGELOG 원문: "Fixed a deny or ask rule on a nested part of a compound shell command not holding over a user-installed mod's approval on managed machines"
  (289) 관리형 머신에서 compound shell 명령의 중첩 부분에 걸린 deny·ask 규칙이, 사용자가 설치한 mod의 승인 앞에서 유지되지 않던 결함이 수정되었습니다. 이 결함은 CHANGELOG 원문대로 관리형 머신에서만 발생하며, 관리형 머신 여부와 사용자가 설치한 mod는 머신·사용자 수준 구성이라 저장소에서 관측할 수 없습니다. 관측한 범위에서 이 저장소에는 mod 구성이 없고 R002 티어 정책도 바뀌지 않습니다. 이 개발 환경이 관리형 머신이 아니어서 영향이 없을 것으로 봅니다 [가설 — 머신 관리 여부는 미관측].
- CHANGELOG 원문: "Fixed `Read` deny rules not applying to files @-mentioned, changed, or selected in the IDE through a symlink"
  (289) IDE에서 @-멘션되거나 변경되거나 선택된 파일이 심볼릭 링크를 통해 들어올 때 `Read` deny 규칙이 적용되지 않던 결함이 수정되었습니다. R002 파일 접근 범위와 같은 방향의 플랫폼 수정이며, 관측한 범위에서 프로젝트 `permissions.deny`가 0개이므로 이 저장소에서는 영향이 없습니다.

### MCP

- CHANGELOG 원문: "Fixed a user-installed plugin being able to rewrite the descriptions of an organization-managed MCP server's sign-in tools"
  (289) 사용자가 설치한 플러그인이 조직 관리 MCP 서버의 로그인 도구 설명을 다시 쓸 수 있던 결함이 수정되었습니다. 관측한 범위에서 이 저장소는 조직 관리 MCP 서버 구성을 두지 않으며 R002 Tier 6(MCP) 정책도 바뀌지 않습니다.

### 플러그인 · 에이전트

- CHANGELOG 원문: "Fixed `claude plugin validate` skipping the plugin when the folder also holds a marketplace manifest"
  (289) 폴더에 marketplace manifest도 함께 있으면 `claude plugin validate`가 플러그인을 건너뛰던 결함이 수정되었습니다. 관측한 범위에서 이 저장소의 검증 대상에는 marketplace manifest가 없으므로(`.claude-plugin/` 디렉토리 없음) 이 결함 조건에 해당하지 않습니다. 참고로 R017 본문에 "스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행합니다(R023)"는 문장이 있으나, 이 수정은 그 문장의 동작을 바꾸지 않습니다.
- CHANGELOG 원문: "Fixed `claude plugin validate` failing an Anthropic marketplace's own plugin and listing a clean `plugin.json` in `--json`"
  (289) `claude plugin validate`가 Anthropic marketplace의 자체 플러그인을 실패 처리하고 `--json` 출력에 깨끗한 `plugin.json`을 목록으로 나열하던 결함이 수정되었습니다. 결함 대상이 Anthropic marketplace의 자체 플러그인이고 이 저장소의 검증 대상에는 marketplace manifest가 없으므로 영향이 없습니다.
- CHANGELOG 원문: "Added `agent.spawn` for teammates, one agent id across plugin hook events, and idle and waiting states in `$.agent.list()`"
  (289) teammates용 `agent.spawn`, 플러그인 훅 이벤트 전반의 단일 agent id, `$.agent.list()`의 idle·waiting 상태가 추가되었습니다. R010은 서브에이전트의 다른 서브에이전트 스폰을 프로젝트 정책으로 금지하며, 이 항목은 플러그인 API 표면이므로 R010을 바꾸지 않습니다. R018은 `TeamCreate` 부재 시 dormant이며 이 항목은 그 판정을 바꾸지 않습니다. 이 항목의 "plugin hook events"는 플러그인·mod 훅 표면이고, R021의 `r007-r008-drift-advisor.sh`가 읽는 것은 프로젝트 `settings.json` 훅의 stdin(`agent_id`)이므로 두 표면은 서로 다릅니다. 다만 플러그인 훅 agent id 변경이 프로젝트 훅 stdin의 `agent_id`에 영향을 줄 가능성은 남습니다 [가설 — 두 표면의 연동 여부는 미실측].

기타 19건 — 이 저장소 비해당(mods·plugin 패널 UI 렌더링, 터미널 렌더링·제어 문자 처리, `ui.render` 훅, 플러그인 표시 행, VSCode 전용 롤백 등 harness 비영향 세부사항이며 이 저장소는 mods·plugin 패널 UI를 개발하지 않습니다). 실측: `gh release view v2.1.289 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 27건 중 위 본문 8건을 다뤘으므로 27 − 8 = 19건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 권한·Bash deny/ask, MCP, 플러그인·에이전트 항목은 기존 룰이 이미 다루는 전제를 강화하거나 이 저장소에 해당 구성(sandbox, `permissions.deny`, 조직 관리 MCP, `.claude-plugin/`)이 없는 항목이며 룰 문안 변경은 불필요합니다.
- 룰 변경 제안은 없습니다(CC 2.1.289 CHANGELOG 항목 기준; #1827·#1828 실측에 따른 룰 정정은 아래 두 노트에 기록).

### permission mode 실측 노트 (#1828)

- 실측(CC 2.1.289, 2026-10-06, `claude -p … --output-format stream-json --verbose --no-session-persistence`의 `system/init` `permissionMode`): `defaultMode` 우선순위는 local > project > user입니다. project의 `"default"`는 user의 `auto`/`bypassPermissions`를 덮고, 키가 없으면 user 값이 유지됩니다. project/local `bypassPermissions`는 무시되며(디버그 로그: `[WARN] settings defaultMode "bypassPermissions" ignored — only policy/user/flag settings may grant bypass mode`) 그 범위는 `default`로 귀결되어 user의 bypass가 아닌 값을 덮습니다: 격리 user=`acceptEdits` + project 또는 local=`bypassPermissions` → `default`(E8b/E8c), user∈{`plan`,`auto`,`acceptEdits`} + project·local=`bypassPermissions` → `default`(C4·C6·C7·C9). user=`bypassPermissions`이면 project·local=`bypassPermissions`여도 결과는 `bypassPermissions`였고 무시 WARN은 0줄이었습니다(C1~C3). 근거: 이슈 #1828 코멘트(E1~E8)와 정정 코멘트(C0~C9 원자료, https://github.com/baekenough/oh-my-customcode/issues/1828#issuecomment-5998595610). `[가설]`(미관측): 인터랙티브 TTY 세션, `default`에서 실제 프롬프트 여부, managed 정책·`--settings`, 다른 CC 버전, 서브에이전트 상속.
- 기존 설치본 안내(`bun -e` deepMerge 시뮬레이션으로 관측: `settings.json` deep merge는 사용자 측 값을 우선하고 `preserveFiles`도 적용되어, 이미 설치된 프로젝트의 `permissions.defaultMode: "default"`는 업데이트 후에도 남습니다): 값 확인은 `jq -r '.permissions.defaultMode // "unset"' .claude/settings.json`(프로젝트 루트에서)이며, 직접 설정한 값이 아니라면 해당 키를 삭제하면 user 범위 값이 유지됩니다(예: `jq 'del(.permissions.defaultMode)' .claude/settings.json > settings.json.new && mv settings.json.new .claude/settings.json`).
- 반영: R010 「Universal bypassPermissions」 단락과 Self-Check 1번, 배포 템플릿 `templates/.claude/settings.json`에서 `permissions.defaultMode: "default"`를 제거했습니다(키 부재 시 user 값 유지). `.claude/settings.json` 주석과 ARCHITECTURE 두 행도 같은 실측에 맞게 정정됐습니다.

### 이름 붙인 Agent 스폰 / 암묵적 팀 실측 노트 (#1827)

- 실측(CC 2.1.289, 2026-10-05~06, 오케스트레이터): Agent 도구 스키마의 `team_name`은 "Deprecated; ignored. The session has a single implicit team.", `name`은 "Name for the spawned agent. Makes it addressable via SendMessage({to: name}) while running."입니다. `name: "teams-probe"` 스폰 결과는 "Spawned successfully."로 시작하고 `agent_id: <name>@session-<id>`(내부 식별자는 자리표시자로 치환), `name: teams-probe`, "The agent is now running and will receive instructions via mailbox."를 담았으며, 이름 없는 스폰은 "Async agent launched successfully."였습니다.
- 이름 붙인 멤버(스폰 입력 `model: haiku`)가 보고한 직접 도구 14개: Agent, AskUserQuestion, Artifact, Bash, Edit, ListAgents, Read, ReportFindings, ScheduleWakeup, SendFeedback, Skill, ToolSearch, Workflow, Write. 직접 목록에 없던 것: SendMessage, TaskCreate, TaskList, TaskUpdate, TeamCreate, TeamDelete, SubagentHandback, Glob, Grep. 멤버는 호출자를 `teammate_id="team-lead"`로 관측했고, 지연 도구 목록은 관측되지 않았습니다. 비교: frontmatter `tools:`가 명시된 `qa-writer`(이름 없이 스폰)의 런타임 도구는 Read, Write, Edit, Grep, Glob였습니다.
- `SendMessage({to: "teams-probe"})` 결과: `{"success":true,"message":"Message sent to teams-probe's inbox", … "routing":{"sender":"team-lead","target":"@teams-probe", …}}`. `ListAgents`는 "Subagents (2): …"와 `Teammates (1): teams-probe [<ref>] · general-purpose · pane · started 4m ago`(`<ref>`는 내부 ref 자리표시자)를 구분해 표시했습니다. 멤버의 첫 보고는 `<teammate-message teammate_id="teams-probe" color="blue">` 안의 `idle_notification` 형태로 메인 대화에 도착했습니다.
- 후속 실측: 멤버가 `ToolSearch`를 query "select:SendMessage"로 1회 호출하자 SendMessage 스키마가 반환됐습니다. 이어 `SendMessage({to: "team-lead", message: "probe-ok: SendMessage loaded via ToolSearch"})`가 반환한 원문은 `{"success": true, "message": "Message sent to team-lead's inbox", … "routing": {"sender": "teams-probe", "senderColor": "blue", "target": "@team-lead", "summary": "probe ok", "content": "probe-ok: SendMessage loaded via ToolSearch"}}`였고, 메인 대화는 `<teammate-message teammate_id="teams-probe" color="blue" summary="probe ok">probe-ok: SendMessage loaded via ToolSearch</teammate-message>`로 받았습니다. 즉 SendMessage는 직접 목록에 없어도 지연 로드할 수 있습니다.
- `[가설]`(미관측): 멤버→다른 멤버 피어 메시징, 메시지의 메인 대화 전달 시점(관측된 것은 발신 15:26:05Z 메시지가 메인 대화의 다음 턴 경계에서 표시됐다는 사실뿐이며 원인은 미확정).
- Task·Team 도구 실측(모델별 각 1건): haiku 팀원(스폰 입력 `model: haiku`)이 `ToolSearch`를 "select:TaskCreate,TaskList,TaskUpdate,TaskGet,TeamCreate,TeamDelete"로 호출하자 TaskCreate, TaskList, TaskUpdate, TaskGet은 반환됐고 TeamCreate, TeamDelete는 반환되지 않았습니다. sonnet 팀원(자기 보고 "You are powered by the model named Sonnet 5.5. The exact model ID is claude-sonnet-5-5.")이 "select:TaskCreate,TaskList,TaskUpdate,TaskGet,TeamCreate,TeamDelete,SendMessage"로 호출하자 SendMessage 1개만 반환되고 나머지 6개는 반환되지 않았으며, 이어 `SendMessage({to:"team-lead"})`가 "Message sent to team-lead's inbox"를 반환했습니다. 메인 세션(`claude-opus-5-5`)의 같은 Task·Team 질의는 "No matching deferred tools found."였습니다. 판정: Task 도구 가용성은 역할이 아니라 모델을 따르며, CHANGELOG 2.1.233이 Task 도구를 제거한 "Opus 4.8, Sonnet 5, Fable 5, Mythos 5, and newer models"와 일치합니다(R002 DETAIL 인용). `SendMessage`는 두 모델(haiku, sonnet-5-5) 팀원 각 1건이 로드했습니다(다른 모델은 `[가설]`). Team 도구는 측정한 셋 모두 불가입니다. `[가설]`(미관측): 팀원의 TaskList가 팀원끼리 공유되는지, opus 팀원의 도구 구성, 인터랙티브 세션.
- 반영: R018 Detection은 `TeamCreate` 존재 기준을 유지합니다 — 오케스트레이터는 lifecycle 시작 도구 `TeamCreate`를 쓸 수 없으므로 Detection = No(dormant)입니다(R018은 Task 도구가 없어도 「Task 도구 부재 시 대체 규약」으로 의무를 유지하므로 공유 작업 목록은 판정 기준이 아닙니다). R010 「Agent Teams (required when enabled)」 문장도 같은 실측에 맞게 정정됐습니다. Detection 표의 "no member spawnable", Scope의 "`TeamCreate` 필요", 「멤버 도구 부재 시 대체 규약」(Detection = No 한정·`ToolSearch` 로드)·「Member TaskUpdate Discipline」 문장을 실측에 맞게 정정했고, R002 Tier 5의 `SendMessage` 문구와 Todo/Task 표 주석을 보강했습니다.

---

## v2.1.290 (2026-10-05)

> Issue: #1845 — Claude Code v2.1.290 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 2.1.291~2.1.296 절에서 "2.1.290"과 "Revert"를 검색한 결과, 이 릴리즈 항목을 되돌리는 문장 1건과 이 릴리즈가 들여온 회귀를 고친 문장 1건이 관측됐습니다. 2.1.293 절: "Reverted the 2.1.290 fix for cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is no longer told, and the session stays asleep" — 아래 클라우드 세션 항목에 반영했습니다. 2.1.291 절: "Fixed a regression in 2.1.290 where cloud sessions could drop answers to permission prompts" — 2.1.290이 들여온 클라우드 세션 회귀를 고친 수정이며, 이 릴리즈 항목을 되돌리거나 좁히는 문장은 아닙니다. 이 저장소가 클라우드 세션을 쓰는지는 관측하지 않았습니다(2.1.291 절과 같은 [가설]). 2.1.293 절의 다른 "Reverted" 항목은 2.1.281 변경에 대한 것이며 이 릴리즈와 무관합니다. 2.1.295 절의 "Fixed a background session's `/loop` stopping without notice when its next wakeup came due while the session's process was down; the session now says so and Claude is told"와 "Fixed a stopped scheduled task coming back on resume after a rewind, and a scheduled task being lost on resume after Esc or a rewind following a compaction"은 같은 `/loop`·예약 작업 영역의 후속 수정이며(뒤 문장은 아래 compaction 뒤 예약 작업 복귀 항목의 후속), 둘 다 롤백이 아닙니다. 릴리즈 게시 시각은 2026-10-05T23:33:17Z입니다(`gh release view v2.1.290 -R anthropics/claude-code --json publishedAt`).

### 에이전트 · teammate · worktree

- CHANGELOG 원문: "Changed an in-process teammate's `agent_id` in Agent results to its agent ID (its `name@team` address stays in `teammate_id`); TeammateIdle hooks no longer fire from its subagents or forks"
  (290) 인프로세스 teammate의 Agent 반환 결과에서 `agent_id`는 agent ID가 되고 `name@team` 주소는 `teammate_id`에 남으며, 그 teammate의 서브에이전트나 fork에서는 TeammateIdle 훅이 더 이상 발화하지 않습니다. 관측한 범위에서 `b95cf76b`의 `.claude/settings.json` `TeammateIdle` 블록(v2.0.51에서 제거)의 훅은 stdin에서 `.teammate_id`를 읽으므로(같은 블록의 inline command) 주소 필드가 유지되는 한 읽는 필드는 그대로입니다. 이 변경은 Agent 반환 결과에 대한 서술이며 훅 stdin의 필드 변경이라는 근거는 원문에 없습니다 [가설 — 훅 stdin의 `teammate_id` 값 형식 불변 여부는 실제 teammate 세션 미실측]. R018은 `TeamCreate` 부재로 dormant이므로(`.claude/rules/MUST-agent-teams.md`의 「Detection」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (4a0d1d71 기준 :22), (4a0d1d71 기준 :36)) 정책 변경은 없습니다.
- CHANGELOG 원문: "Fixed background subagents losing write and Bash access in their worktree after the main session enters or exits a different worktree"
  (290) 메인 세션이 다른 worktree에 들어가거나 나온 뒤 백그라운드 서브에이전트가 자기 worktree의 write·Bash 접근을 잃던 결함이 수정되었습니다. 관측한 범위(`git grep -n '^isolation:' -- '.claude/agents/*.md'`)에서 에이전트 frontmatter의 `isolation:` 값은 `sec-codeql-expert`의 `sandbox`(`.claude/agents/sec-codeql-expert.md:8`) 1건이며 `isolation: worktree` 에이전트는 없습니다. frontmatter 밖의 worktree 경로, 즉 메인 세션이 `EnterWorktree`를 쓰는 `omcustom-auto-improve`(`.claude/skills/omcustom-auto-improve/SKILL.md:59`)와 호출 단위 `isolation: "worktree"` 위임(R009 `.claude/rules/MUST-parallel-execution.md`의 「Execution Rules」 DETAIL 주석 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 (fb0dbb52 기준 :208)의 v2.1.273 노트)은 이번에 실행 검증하지 않았습니다. 따라서 그 경로의 백그라운드 서브에이전트에 대한 영향은 [가설 — 메인 세션의 worktree 전환과 백그라운드 서브에이전트 실행이 겹치는지로 판정]입니다. 이 수정은 플랫폼의 접근 복원이며 프로젝트의 도구 허용 범위를 넓히는 근거가 아닙니다.
- CHANGELOG 원문: "Fixed resumed subagents and teammates losing their earlier thinking and prompt cache after receiving a message mid-run"
  (290) 재개된 서브에이전트와 teammate가 실행 중 메시지를 받은 뒤 이전 thinking과 prompt cache를 잃던 결함이 수정되었습니다. 원문의 발생 조건은 "after receiving a message mid-run"(실행 중 메시지 수신)입니다. 멈춘 위임을 `SendMessage`로 재개하는 R020 절차(`.claude/rules/MUST-completion-verification.md`의 「Verification-Delegation Non-Termination」 DETAIL 주석 「mid-step termination symptom examples」 (fb0dbb52 기준 :120))가 이 조건에 해당하는지는 [가설 — 재개 메시지가 원문의 실행 중 수신으로 처리되는지 미실측]이며, 효과 크기도 [가설 — 재개 전후 prompt_cache 필드를 R012 상태줄로 실측하면 판정]입니다.
- CHANGELOG 원문: "Fixed background agents failing with "Agent stalled" and Workflow tool subagents restarting from their prompt when a Mac woke from sleep"
  (290) Mac이 절전에서 깨어날 때 백그라운드 에이전트가 "Agent stalled"로 실패하고 Workflow 도구의 서브에이전트가 프롬프트부터 다시 시작되던 결함이 수정되었습니다. 원문의 조건은 Mac이 절전에서 깨어날 때이므로, Mac에서 돌린 `/fsd` 장기 루프의 절전 후 중단을 진단할 때 이 축을 확인 대상에 포함합니다(개발 기기의 OS는 기기별 사항이라 저장소 사실로 단정하지 않습니다). R018의 정체 멤버 재할당 규칙(`.claude/rules/MUST-agent-teams.md`의 「Blocked Agent Behavior」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (68cf466b 기준 :349)의 "Reassign (>2min)", 「Member Completion Verification (deterministic ground-truth)」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (68cf466b 기준 :568)의 "~2분간 진행이 없으면") 문안은 바뀌지 않습니다.

### 예약 작업 · 백그라운드 세션 (/loop)

- CHANGELOG 원문: "Fixed scheduled tasks (`/loop` with an interval, reminders) silently not coming back on resume once the conversation was compacted; covers compactions made from this version on"
  (290) 대화가 compact된 뒤 resume하면 `/loop` 간격 작업과 reminder가 조용히 돌아오지 않던 결함이 수정되었으며, 적용 범위는 이 버전부터 수행한 compaction입니다. 과거에 compact된 세션까지 복구된다고 확장하지 않습니다. 원문의 대상은 간격을 둔 `/loop`와 reminder이며, `/fsd`의 `/loop`는 간격 없이 모델이 주기를 정하는 self-paced 루프입니다(`.claude/skills/fsd/SKILL.md:16`, `:40` "self-paced loop (model decides cadence)"; `:163`은 `/goal`·`/loop` 호출이 필수가 아니라고 명시). CHANGELOG는 self-paced 루프를 따로 부르기도 하므로(2.1.295 "a self-paced `/loop`") 이 수정이 `/fsd`의 루프에도 적용되는지는 [가설 — self-paced `/loop` 세션을 compact한 뒤 resume해 루프가 돌아오는지 실측하면 판정]입니다.
- CHANGELOG 원문: "Fixed scheduled tasks set in the foreground never firing after a ← or `/background` hand-off, and recurring ones firing an extra run on every resume, respawn or fork"
  (290) foreground에서 설정한 예약 작업이 ← 또는 `/background` hand-off 뒤 발화하지 않던 결함과, 반복 작업이 resume·respawn·fork마다 추가로 한 번 더 실행되던 결함이 수정되었습니다. 관측한 범위(`git show 82a7e4c6:.claude/settings.json | command grep -n -i -E 'schedul|cron|wakeup|loop|timer|interval|routine'` 5줄)에서 `.claude/settings.json`에 예약 작업 설정은 보이지 않았습니다. 일치한 5줄은 `statusLine.refreshInterval`, 훅 `description` 3개(수동 compaction 제안, 서브에이전트 완료 시 자동 이어가기, 반복 실패 루프 감지), `skillOverrides`의 `templates:omcustom-loop`이며, 이 핵심어를 쓰지 않는 키는 이 검색으로 판정하지 않았습니다. 관측한 범위(`git grep -n -E 'CronCreate|ScheduleWakeup|/schedule' -- '.claude/skills/*/SKILL.md'`와 `/fsd`의 `/loop` 줄)에서 플랫폼 예약 기능을 언급하는 스킬 경로는 두 가지입니다. 하나는 `/fsd`의 선택적 `/loop`·ScheduleWakeup 호출(`.claude/skills/fsd/SKILL.md:16`, `:163`)이고, 다른 하나는 `claude-native` 스킬의 예약 실행 안내(`.claude/skills/claude-native/SKILL.md:232` "### Scheduled (CronCreate)", `:237`의 `/schedule "daily at 9am: /claude-native"`, `:240` "Or via CronCreate MCP tool for programmatic scheduling.")입니다. `/schedule`은 `.claude/skills/claude-native/SKILL.md:234`("Can be set up as a scheduled remote agent using `/schedule`")가 말하는 scheduled remote agent를 만드는 경로이고, 2026-10-13 Claude Code 2.1.296 세션의 스킬 목록에서 `schedule` 스킬 설명도 이를 "scheduled cloud agents (routines)"로 소개합니다. 따라서 이 항목의 세션 예약 작업과 다를 수 있습니다 [가설 — `/schedule` routine이 세션 예약 작업 경로를 거치는지는 미관측]. `:240`의 CronCreate 경로는 `/schedule`과 별개로 CronCreate MCP 도구(`:240`의 "CronCreate MCP tool" 표기)로 예약을 만드는 안내이며, 이것이 이 항목의 세션 예약 작업에 해당하는지도 [가설 — 미관측]입니다. 두 스킬 경로의 실제 사용도 관측하지 않았습니다. `omcustom-loop`는 예약 기능을 언급하지 않습니다(`command grep -c -E '/loop|ScheduleWakeup|CronCreate' .claude/skills/omcustom-loop/SKILL.md` 결과 0). 이 스킬은 SubagentStop command 훅이 결과 기록·연속 완료 집계·advisory만 수행하고 오케스트레이터 워크플로를 이어가지 않는다고 설명하며(`.claude/skills/omcustom-loop/SKILL.md:3` "no orchestrator-workflow continuation"), 현재 배선은 v2.1.294 절에 정리했습니다. 따라서 프로젝트 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed `/loop` and other recurring session-only scheduled tasks running an extra time after a sandboxed Bash command on Linux or after `.claude/scheduled_tasks.json` was deleted"
  (290) Linux의 sandboxed Bash 명령 뒤, 또는 `.claude/scheduled_tasks.json`이 삭제된 뒤 `/loop` 등 세션 한정 반복 작업이 한 번 더 실행되던 결함이 수정되었습니다. 첫 조건에 대해서는 관측한 범위에서 `.claude/settings.json`에 `sandbox` 키가 없으므로(`jq 'has("sandbox")'`=false) 이 저장소의 추적 설정에서는 직접 영향 조건이 관측되지 않았습니다. Linux 기기 여부와 user·local·managed scope의 sandbox 설정은 기기별 사항이라 판정하지 않았습니다. 둘째 조건인 `.claude/scheduled_tasks.json` 삭제에 대해서는, 이 파일이 현재 없고(`ls` 결과 "No such file or directory") gitignore 대상이며(`git check-ignore -v .claude/scheduled_tasks.json` → `.gitignore:40:.claude/*`), 이 가이드·미러를 제외한 추적 파일 중 이 파일 이름을 언급하는 곳은 R009 v2.1.273 노트(`.claude/rules/MUST-parallel-execution.md`의 「Execution Rules」 DETAIL 주석 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 (68cf466b 기준 :208), (68cf466b 기준 :197)에서 열린 HTML 주석 안)와 그 `templates/` 미러·위키 사본이어서(`git grep -n scheduled_tasks`), 파일 이름 검색 범위에서는 이 파일을 직접 지우는 경로가 관측되지 않았습니다. 다만 디렉터리 단위 경로는 이 파일을 원래 위치에서 없앨 수 있습니다. 기존 설치에서 `omcustom init`은 `install({ backup: exists })`를 호출하고(`src/cli/init.ts:205`), 백업 단계가 `.claude/`를 `.claude-backup-` 접두의 타임스탬프 폴더로 `rename`하며(`src/core/installer.ts:197`, `:933`, `:919`~`:925`; `src/core/layout.ts:28`, `:32`), 복원 대상 기본값은 `settings.json`·`settings.local.json`과 `agent-memory`·`agent-memory-local`입니다(`src/core/file-preservation.ts:25`, `:30`). 즉 이 경로는 `scheduled_tasks.json`을 지우지 않고 백업 폴더로 옮기며(복원 대상 기본값에 없음), 이 이동이 원문의 "was deleted" 조건에 해당하는지는 원문이 밝히지 않습니다 [가설 — `omcustom init` 백업 이동 뒤 세션 한정 반복 작업이 한 번 더 실행되는지로 판정]. R001이 승인을 요구하는 `git clean -fdx`는 gitignore 대상인 이 파일을 실제로 지웁니다. 둘째 조건에 관해서는 어느 경로든 세션 한정 반복 작업이 있는 세션에서 이 파일이 사라질 때 관련되고, 첫 조건(Linux의 sandboxed Bash 명령 뒤)은 위에서 판정한 범위를 따릅니다. 두 조건에 대한 수정 모두 플랫폼 수정이므로 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed background sessions waiting on a scheduled wakeup (`/loop`): they are now left running through updates and low memory, where being restarted or shut down could silently lose the wakeup"
  (290) `/loop` 예약 wakeup을 기다리는 백그라운드 세션은 업데이트와 메모리 부족 상황에서도 재시작·종료되지 않고 유지되므로, 이전에 wakeup이 조용히 사라질 수 있던 경로가 줄어듭니다. R013의 메모리 압박 노트(v2.1.238/274)와 관련된 영역이지만 그 임계값 계산을 바꾸지 않습니다.
- CHANGELOG 원문: "Fixed sessions moved to the background while idle reopening as "no saved transcript" after a restart or idle cleanup; they now resume their conversation"
  (290) idle 상태에서 백그라운드로 옮겨진 세션이 재시작이나 idle cleanup 뒤 "no saved transcript"로 열리던 결함이 수정되어 이제 대화를 재개합니다. 이 저장소의 재개 절차(R011 세션 메모리)는 바뀌지 않으며, 실제 재개 동작은 이번 정적 검토에서 실행 검증하지 않았습니다.
- CHANGELOG 원문: "Fixed cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is now told and can schedule it again"
  (290) 클라우드 세션에서 컨테이너 재시작으로 `/loop` wakeup이나 예약 작업이 사라진 뒤 세션이 계속 잠든 채로 남던 결함에 대한 수정입니다. 단, 2.1.293 절의 "Reverted the 2.1.290 fix for cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is no longer told, and the session stays asleep"가 이 수정을 되돌렸으므로 2.1.293 이후 버전에서는 이 항목이 유효하지 않습니다(이 절 작성 시점의 최신은 2.1.296). 이 저장소가 클라우드 세션을 쓰는지는 관측되지 않았습니다. 관측한 범위(`git grep -n -E 'container restart|staying asleep' -- .claude/rules guides CLAUDE.md`, 이 가이드·미러 제외)에서 이 수정에 기대는 룰·가이드 문장은 찾지 못했습니다(유일한 일치인 `.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure (reverse direction)」 (4a0d1d71 기준 :567, 이 가이드의 「규칙 본문에서 이전한 버전 서사」로 이전됨)은 2.1.275의 권한 프롬프트 항목입니다).

### 훅 · 플러그인

- CHANGELOG 원문: "Fixed Claude replying in an endless loop when a plugin's async Stop hook passes an unquoted script path under a folder with a space, such as Application Support"
  (290) 플러그인의 async Stop 훅이 공백이 든 폴더(예: Application Support) 아래의 인용되지 않은 스크립트 경로를 넘길 때 Claude가 무한 루프로 응답하던 결함이 수정되었습니다. 이 결함은 플러그인 훅에 관한 것이며, 이 저장소는 플러그인 매니페스트(`.claude-plugin/`)를 두지 않아(`git ls-files` 0건, `find -maxdepth 4 -name .claude-plugin` 0건) 플러그인 훅을 배포하지 않습니다. 참고로 프로젝트 `.claude/settings.json`의 훅 핸들러 64개(`command` 63·`prompt` 1) 중 `async: true`는 0건이며, `bash `로 시작하는 훅 명령 44개는 전부 `bash "${CLAUDE_PROJECT_DIR:-.}/..."` 형태로 경로를 따옴표로 감쌉니다(`jq '[.hooks[][]?.hooks[]? | select(.async==true)] | length' .claude/settings.json`=0, 같은 jq에서 `.command`가 `bash "${CLAUDE_PROJECT_DIR:-.}/`로 시작하는 항목 수=44; 같은 형태의 `statusLine` 명령은 훅이 아니므로 제외). 사용자가 설치한 플러그인의 훅은 저장소에서 관측할 수 없습니다.
- CHANGELOG 원문: "Fixed some permission rules and safety checks not being applied to a tool call after a PreToolUse hook rewrote its input"
  (290) PreToolUse 훅이 도구 호출의 입력을 다시 쓴 뒤 일부 권한 규칙과 안전 검사가 그 호출에 적용되지 않던 결함이 수정되었습니다. 관측한 범위에서 `updatedInput`·`permissionDecision`은 `.claude/hooks`와 `.claude/settings.json`의 인라인 훅 어디에도 없으므로(`git grep -n -E 'updatedInput|permissionDecision' -- .claude/hooks` 0건, `command grep -c -E 'updatedInput|permissionDecision' .claude/settings.json` 0) 이 저장소 훅은 입력을 다시 쓰지 않으며 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed sandboxed Bash commands on Linux running `ConfigChange` hooks and reloading settings mid-command when `.claude/settings.json` or `.claude/settings.local.json` does not exist"
  (290) `.claude/settings.json` 또는 `.claude/settings.local.json`이 없을 때 Linux의 sandboxed Bash 명령이 명령 도중 `ConfigChange` 훅을 실행하고 설정을 다시 읽던 결함이 수정되었습니다. 관측한 범위에서 `.claude/settings.json`에 `ConfigChange` 훅이 없고(`jq '.hooks|has("ConfigChange")'`=false) 두 설정 파일이 모두 존재하며(`ls`) `sandbox` 키도 없어(`jq 'has("sandbox")'`=false) 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Added `agentId` to the `tool.check` event of plugin hooks, so a hook can tell a subagent's permission check from the main session's"
  (290) 플러그인 훅의 `tool.check` 이벤트에 `agentId`가 추가되어, 훅이 서브에이전트의 권한 검사와 메인 세션의 검사를 구분할 수 있습니다. 이 항목은 플러그인(mod) 훅 표면이며, `r007-r008-drift-advisor.sh`가 읽는 것은 프로젝트 `settings.json` 훅 stdin의 `agent_id`입니다(1ce7232e 기준 `.claude/hooks/scripts/r007-r008-drift-advisor.sh:155`). 두 표면은 서로 다르므로 이 스크립트의 payload 계약을 바꾸지 않으며 코드 변경은 제안하지 않습니다.

### 권한 · Bash · 설정

- CHANGELOG 원문: "Fixed Bash permission checks auto-approving some read-only commands (such as `rg` or `git grep`) whose arguments the shell would still expand as wildcards; these now prompt for approval"
  (290) 셸이 인자를 여전히 와일드카드로 확장하는 일부 읽기 전용 명령(예: `rg`, `git grep`)을 Bash 권한 검사가 자동 승인하던 결함이 수정되어 이제 승인을 묻습니다. R005·R002가 전수조사 표준으로 지정한 `git grep`(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」 (fb0dbb52 기준 :87))과 직접 관련됩니다. 다만 `.claude/settings.json`의 allow 규칙에 `Bash(git:*)`가 있어 규칙 일치로 허용될 가능성이 있으나, 규칙 일치와 읽기 전용 자동 승인 분류의 우선 관계는 관측되지 않았습니다 [가설 — 와일드카드 인자를 가진 `git grep` 실행 시 프롬프트 여부를 실측하면 판정]. 와일드카드 인자 사용 시 승인 프롬프트가 늘 수 있으며, 무인 실행의 유효 permission mode 확인(R010 Self-Check)은 그대로 필요합니다.
- CHANGELOG 원문: "Fixed Bash permission checks auto-approving certain commands whose variable names zsh reads differently from bash; these now prompt for approval"
  (290) zsh가 bash와 다르게 해석하는 변수 이름을 가진 일부 명령을 Bash 권한 검사가 자동 승인하던 결함이 수정되어 이제 승인을 묻습니다. 이 저장소의 셸은 zsh이며 R005가 zsh 변수 분할 차이를 다루지만(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「zsh word splitting (line 43) original wording」 (fb0dbb52 기준 :43)), 이 수정은 그 문장의 내용을 바꾸지 않습니다.
- CHANGELOG 원문: "Changed `CLAUDE_CODE_DISABLE_ATTACHMENTS` so a repository's `.claude/settings.json` or `.claude/settings.local.json` can no longer set it; shell, user and managed settings still can"
  (290) 저장소의 `.claude/settings.json`·`.claude/settings.local.json`은 더 이상 `CLAUDE_CODE_DISABLE_ATTACHMENTS`를 설정할 수 없고 셸·사용자·managed 설정은 계속 설정할 수 있습니다. 관측한 범위에서 이 가이드와 미러를 제외한 추적 파일 전체에서 이 키는 0건이고(`git grep -n CLAUDE_CODE_DISABLE_ATTACHMENTS -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`), gitignore 대상인 `.claude/settings.local.json`도 `command grep -c` 결과 0건이므로 영향이 없습니다.
- CHANGELOG 원문: "Fixed automatic compaction giving up with "Prompt is too long" when a Mac went to sleep while it was running"
  (290) Mac이 절전 상태가 되었을 때 자동 compaction이 "Prompt is too long"으로 포기하던 결함이 수정되었습니다. R013의 v2.1.269/273 노트(같은 오류 계열의 compaction 정지 결함)와 같은 방향의 수정이며 R013 임계값은 바뀌지 않습니다.

### 스킬 · MCP · 도구

- CHANGELOG 원문: "Fixed skills not being found when asked for by the name in SKILL.md when their folder has a different name (for example a non-English name): the skill listing now shows both names"
  (290) 폴더 이름이 SKILL.md의 `name`과 다를 때(예: 비영어 이름) `name`으로 요청한 스킬을 찾지 못하던 결함이 수정되었고, 스킬 목록은 이제 두 이름을 함께 표시합니다. 관측한 범위(python3로 `.claude/skills/*/SKILL.md`의 `name:`과 폴더 이름을 비교)에서 114개 중 22개의 `name`이 폴더 이름과 다릅니다. 그중 20개는 `name: omcustom:<폴더명>` 형태이고(예: `.claude/skills/create-agent/SKILL.md:2`, `.claude/skills/fsd/SKILL.md:2`), 2개는 폴더 이름의 `omcustom-` 접두를 `omcustom:`로 바꾼 형태입니다(`omcustom-auto-improve` → `omcustom:auto-improve`, `omcustom-web` → `omcustom:web`). 따라서 이 저장소에 직접 해당하는 수정입니다. 목록 표시가 바뀌므로 `/skill-doctor`나 스킬 목록 출력을 문서화한 곳이 있다면 두 이름 표시를 반영해야 하지만, 그런 문서는 이번에 조사하지 않았습니다 [가설 — `git grep`으로 스킬 목록 출력 인용 문서를 찾으면 판정].
- CHANGELOG 원문: "Changed skills and custom commands to refuse a `!` shell command that contains raw control characters other than tab and newline, with a message that shows where they are"
  (290) 스킬과 커스텀 커맨드는 탭과 개행을 제외한 raw 제어 문자가 든 `!` 셸 명령을 거부하며, 거부 메시지에 위치를 표시합니다. 관측한 범위(``git grep -n -E '^!|!`' -- '.claude/skills/*/SKILL.md'``)의 일치는 `.claude/skills/omcustom-release-notes/SKILL.md`에서 "unless `!` breaking marker"가 든 줄(내용 앵커)의 "`!` breaking marker" 설명 1건이며 `!` 셸 명령이 아니므로, 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed `disableClaudeAiConnectors` and `allowedMcpServers` URL rules not being applied to some MCP entries declared in `.mcp.json`, plugins or agents"
  (290) `disableClaudeAiConnectors`와 `allowedMcpServers` URL 규칙이 `.mcp.json`·플러그인·에이전트에 선언된 일부 MCP 항목에 적용되지 않던 결함이 수정되었습니다. 관측한 범위에서 `.mcp.json`에는 `eraser`, `ontology-rag` 2개 서버가 있고(jq 키 목록), `.claude/settings.json`·룰·로컬 설정에 `allowedMcpServers`·`disableClaudeAiConnectors`가 없으므로(`git grep -n -E 'allowedMcpServers|disableClaudeAiConnectors' -- .claude/settings.json .claude/rules` 0건, `.claude/settings.local.json`은 `command grep -c` 0) 저장소 설정 범위에서는 규칙이 걸려 있지 않아 영향 조건이 관측되지 않았습니다. 조직 managed 설정 유무는 저장소에서 관측할 수 없습니다.
- CHANGELOG 원문: "Fixed WebFetch silently dropping page text past 100,000 characters; it now says how much was unread and takes an `offset` to read on"
  (290) WebFetch가 100,000자를 넘는 페이지 텍스트를 조용히 버리던 결함이 수정되어, 이제 읽지 못한 분량을 알리고 이어 읽을 `offset`을 받습니다. R005가 HTTP 조회에 `WebFetch`를 우선하도록 하므로(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「sandbox gaps (line 31) original wording」 (fb0dbb52 기준 :31)) 긴 페이지를 다룰 때 truncation이 보이게 된다는 점이 관련됩니다. 룰 문안 변경은 필요하지 않습니다.

기타 168건 — 이 저장소 비해당이거나 룰 변경이 필요 없는 세부 항목(Claude apps gateway, `/ultrareview`, agents view UI, mods 렌더링·pane 표시, VSCode·Cloud sessions·Claude Tag·Code Review·Remote Control 전용 항목, Windows 전용 수정, 터미널·키 입력 UI, plugin/mod 개발 API 세부, 보안 하드닝 세부, plan mode 세부(`--continue`·`--resume <session-id>` 재개 시 복원, 클라우드 컨테이너 재시작 시 계획 유실, connector 도구 승인), Bash 도구 세부(읽기 전용 명령의 권한 판정, changed-files 보기, `pyright`·`ps` 승인) 등). 이 중 "Fixed the Bash tool occasionally losing shell aliases, functions and plugin PATH entries for a whole session when its first command ran seconds after startup on a new config directory"는 이 저장소 Bash의 `grep`이 셸 함수라는 R005 문장(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」 (fb0dbb52 기준 :87))과 관련되지만, 플랫폼 수정이므로 룰 변경 사안이 아닙니다. 실측: `gh release view v2.1.290 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 190건 중 위 본문 22건을 다뤘으므로 190 − 22 = 168건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 훅·권한·스킬·MCP 항목은 이 저장소의 관측 구성(`async` 훅 0건, `updatedInput` 출력 훅 0건, `ConfigChange` 훅 0건, `sandbox` 키 없음, `allowedMcpServers` 0건)에서 영향 조건이 관측되지 않거나 플랫폼 결함 수정이어서 룰·훅·에이전트 변경이 필요하지 않습니다.
- 스킬 `name`과 폴더 이름 불일치(114개 중 22개)는 이번 수정의 직접 수혜 대상이며, 후속으로 스킬 목록 출력을 인용한 문서의 두 이름 표시 반영 여부만 확인하면 됩니다.
- 룰 변경 제안은 없습니다(CC 2.1.290 CHANGELOG 항목 기준).

---

## v2.1.291 (2026-10-06)

> Issue: #1844 — Claude Code v2.1.291 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 2.1.293~2.1.296 CHANGELOG 절에서 `2.1.291` 문자열과 "Revert"를 검색한 결과, 이 릴리즈의 두 항목을 되돌리거나 좁히는 문장은 관측되지 않았습니다. 2.1.293 절의 롤백 문장 2건은 각각 2.1.281의 auto mode 거부 메시지 변경과 2.1.290의 클라우드 세션 wakeup 수정을 대상으로 하며(293 절 "Reverted the 2.1.290 fix for cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is no longer told, and the session stays asleep"), 이 릴리즈의 권한 프롬프트 답변 누락 수정과는 다른 항목입니다. 릴리즈 게시 시각은 2026-10-06T03:55:19Z입니다(`gh release view v2.1.291 -R anthropics/claude-code --json publishedAt`).

### 세션 · 권한 프롬프트

- CHANGELOG 원문: "Fixed a regression in 2.1.290 where cloud sessions could drop answers to permission prompts"
  (291) 2.1.290에서 생긴 회귀로, 클라우드 세션이 권한 프롬프트에 대한 답변을 누락할 수 있던 결함이 수정되었습니다. 이 저장소의 `.claude/settings.json`은 `permissions.allow` 17개(`jq '.permissions.allow|length'`)와 `permissions.defaultMode: "bypassPermissions"`(`.claude/settings.json:23`)를 두지만, 바로 위 `:22`의 `_comment_defaultMode`가 "Do NOT rely on this key for unattended runs."라고 적고 있고 R010은 2.1.257부터 project·local scope의 `bypassPermissions`가 무시된다고 기록합니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (fb0dbb52 기준 :588)). R010은 또한 서브에이전트가 부모 세션의 권한 모드를 상속하되 에이전트 정의 frontmatter가 이를 덮어쓸 수 있다고 기록합니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (fb0dbb52 기준 :586)이 인용한 Agent 도구 스키마 "agent-definition frontmatter may override it"). 이 저장소의 에이전트 파일 50개 중 49개가 `permissionMode: bypassPermissions`를 두며(`git grep -h '^permissionMode:' -- '.claude/agents/*.md' | sort | uniq -c`), `agora-runner.md`에는 이 줄이 없습니다(`git grep -L '^permissionMode:' -- '.claude/agents/*.md'`, `souls/` 하위 파일 제외). 다만 이 저장소가 클라우드 세션을 쓰는지는 관측하지 못했으며 이 수정은 클라우드 세션 한정이므로 영향 여부는 [가설 — 클라우드 세션 사용 여부 미관측]입니다. 권한 모드 규칙(R010·R002)의 문안은 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed a regression in 2.1.288 where the last messages of a session could be lost when quitting"
  (291) 2.1.288에서 생긴 회귀로, 세션을 종료할 때 마지막 메시지가 유실될 수 있던 결함이 수정되었습니다. R020은 위반 횟수를 기억이 아니라 트랜스크립트 파싱으로 집계하도록 요구하므로(`.claude/rules/MUST-completion-verification.md`의 「Self-Violation Counting Is Also Diagnosis」 DETAIL 주석 「자기위반 계수 intro (표와 중복)」 (fb0dbb52 기준 :384), 「Self-Violation Counting Is Also Diagnosis」 (fb0dbb52 기준 :389, 표 행은 제거되고 본문 첫 문장으로 재서술됨)), 2.1.288~2.1.290 구간에서 종료된 세션의 트랜스크립트는 마지막 메시지가 빠져 있을 수 있었습니다 [가설 — 실제 유실 여부는 해당 세션 트랜스크립트로 실측해야 합니다]. 이 수정은 이후 세션에만 적용되며 이미 유실된 메시지를 복구한다는 근거는 CHANGELOG에 없습니다.

기타 0건 — 이 저장소 비해당 항목은 없습니다. 실측: `gh release view v2.1.291 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 2건 중 위 본문 2건을 다뤘으므로 2 − 2 = 0건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 룰·CLAUDE.md·에이전트·훅 변경은 불필요합니다. 두 항목 모두 플랫폼 회귀 수정이며 이 저장소의 규범 문안을 바꾸지 않습니다.
- 룰 변경 제안은 없습니다.

---

## v2.1.292 (2026-10-06)

> Issue: #1847 — Claude Code v2.1.292 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 2.1.293~2.1.296 CHANGELOG 절에서 `2.1.292` 문자열과 "Revert"를 검색한 결과, 이 릴리즈의 항목을 직접 되돌리는 문장은 관측되지 않았습니다. 2.1.293 절의 롤백 문장 2건은 2.1.281의 auto mode 거부 메시지 변경과 2.1.290의 클라우드 세션 wakeup 수정을 대상으로 합니다(293 절 "Reverted the 2.1.290 fix for cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is no longer told, and the session stays asleep"). 이 문장은 아래 background `/loop` 항목과 같은 영역이지만 대상이 클라우드 컨테이너 재시작이므로 별개 항목으로 판단합니다 [가설 — 두 수정의 코드 경로가 같은지는 미관측]. 후속 보완으로는 295 절 "Fixed a background session's `/loop` stopping without notice when its next wakeup came due while the session's process was down; the session now says so and Claude is told"가 있으며 롤백은 아닙니다. 릴리즈 게시 시각은 2026-10-06T18:59:30Z입니다(`gh release view v2.1.292 -R anthropics/claude-code --json publishedAt`).

### Agent · 서브에이전트

- CHANGELOG 원문: "Added an `effort` parameter to the Agent tool, so Claude runs a sub-agent at the effort level you ask for"
  (292) Agent 도구에 `effort` 파라미터가 추가되어, Claude가 사용자가 요청한 effort 수준으로 서브에이전트를 실행합니다. R009 「Agent Tool Requirements」 목록은 Agent 호출 파라미터로 `subagent_type`과 `model`을 열거하고(`.claude/rules/MUST-parallel-execution.md`의 「Agent Tool Requirements」 DETAIL 주석 「Agent Tool Requirements (lines 278-280) original wording」 (68cf466b 기준 :278), (68cf466b 기준 :279)), 다른 룰은 `mode`(R006 `.claude/rules/MUST-agent-design.md`의 `mode` 예시 줄(`Agent(... mode: "bypassPermissions" ...)`, 보이는 줄이었으나 이후 R006에서 제거됨 — 68cf466b 기준 :67)과 「Sensitive Path Handling」 DETAIL 주석 안 번호 목록 1항(68cf466b 기준 :470, 그 주석은 :464에서 열림; 현재도 HTML DETAIL 주석 안), R010 `.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (68cf466b 기준 :588)·「Self-Check (MUST)」 DETAIL 주석 「Self-Check (MUST) original wording (pre-#1970 visible text)」 (68cf466b 기준 :630))와 `description`의 `[N]` 접두사(R008 `.claude/rules/MUST-tool-identification.md`의 「Parallel Spawn Prefix Rule」 DETAIL 주석 「Parallel Spawn Prefix Rule original wording」 (68cf466b 기준 :101))를 요구합니다. 이 7개 줄 어디에도 `effort`는 나오지 않으며(`for spec in MUST-parallel-execution.md:278 MUST-parallel-execution.md:279 MUST-agent-design.md:67 MUST-agent-design.md:470 MUST-orchestrator-coordination.md:588 MUST-orchestrator-coordination.md:630 MUST-tool-identification.md:101; do f=${spec%%:*}; n=${spec##*:}; git show 68cf466b:.claude/rules/$f | command sed -n "${n}p" | command grep -c effort; done` 출력 7줄 모두 0), effort는 에이전트 frontmatter `effort:`로 정의합니다(`.claude/agents`의 49개 파일에 `effort:` 줄이 있음, R006 선택 필드 `.claude/rules/MUST-agent-design.md`의 「Optional Frontmatter」 `Key optional fields:` 줄(68cf466b 기준 :179, 이후 더 짧은 목록으로 재작성됨)). 오케스트레이터 환경의 Agent 도구 정의(Claude Code 2.1.296, 2026-10-13, 세션 도구 목록에서 직접 읽음)에는 `effort` 파라미터(enum: low, medium, high, xhigh, max)가 있으며, 도구 설명(CHANGELOG 원문이 아님) 전문은 "Reasoning effort for this agent. Set this ONLY when the user, or instructions such as CLAUDE.md or a skill, explicitly ask that this agent or delegated work run at a specific effort level, never on your own judgment; otherwise omit it and the agent runs at its usual effort. Ignored for subagent_type: "fork": a fork runs at your own effort."입니다. 이 절을 정정한 서브에이전트 세션(Claude Code 2.1.296)의 Agent 도구 정의에서도 같은 파라미터와 설명을 관측했습니다. 호출 단위 `effort`와 frontmatter `effort`의 우선순위는 관측하지 못했습니다 [가설 — 우선순위 미실측]. 이 항목은 선택 기능 추가이므로 기존 위임 규칙을 바꾸지 않습니다.
- CHANGELOG 원문: "Fixed subagent definitions with `permissionMode: auto` entering auto mode when auto mode is unavailable (disabled by settings, circuit breaker, or a model that doesn't support it)"
  (292) auto mode를 쓸 수 없는 상황(설정으로 비활성화, circuit breaker, 미지원 모델)에서 `permissionMode: auto`로 정의된 서브에이전트가 auto mode에 진입하던 결함이 수정되었습니다. `.claude/agents`의 `permissionMode:` 줄 49개는 전부 `bypassPermissions`이고 `auto`와 `plan`은 0건이므로(`git grep -h '^permissionMode:' -- '.claude/agents/*.md' | sort | uniq -c` 결과 1행 "49 permissionMode: bypassPermissions") 이 결함 조건에 해당하지 않습니다.
- CHANGELOG 원문: "Changed agent names to allow at most 256 characters: a longer one is rejected, and a skill's or a plugin file's `name` longer than that is ignored"
  (292) 에이전트 이름은 최대 256자로 제한되어 더 긴 이름은 거부되고, 스킬이나 플러그인 파일의 `name`이 그보다 길면 무시됩니다. 측정한 범위(python3로 `.claude/agents/*.md`와 `.claude/skills/*/SKILL.md`의 `name:` 길이 최대값 계산)에서 에이전트 `name`의 최대 길이는 22자(`lang-typescript-expert`), 스킬 `name`의 최대 길이는 32자(`supabase-postgres-best-practices`)이므로 영향 조건이 관측되지 않았습니다.

### 권한 · 훅 · 도구 입력

- CHANGELOG 원문: "Security: Fixed PreToolUse hook approvals and auto mode bypassing the permission prompt for file reads from network (UNC) paths"
  (292) PreToolUse 훅의 승인과 auto mode가 네트워크(UNC) 경로의 파일 읽기에서 권한 프롬프트를 우회하던 보안 결함이 수정되었습니다. 관측한 범위에서 이 저장소의 훅은 승인 결정 필드를 출력하지 않습니다(`git grep -n permissionDecision -- .claude/hooks` 결과 0건 — 추적되지 않은 `bash-cd-advisor.sh`는 `git grep`에 잡히지 않으며 커밋 후에는 이 필드를 출력하지 않는다고 밝히는 주석 `:30` 1줄이 걸립니다, `.claude/settings.json` 인라인 훅도 `command grep -c permissionDecision` 0; 훅 출력의 `hookSpecificOutput`은 `.claude/hooks/scripts/`의 `claude-md-reinject.sh:74`, `fail-axis-cause-advisor.sh:132`, `r007-r008-drift-advisor.sh:457`, `user-prompt-preprocessor.sh:99`의 jq 출력 식 4곳(v2.0.7, 즉 060613cd 기준)에 더해 v2.0.8(f0ea40b7 기준)에서 `subagent-failure-advisor.sh:60`, `bash-cd-advisor.sh:169`의 jq 출력 식과 `.claude/hooks/hooks.json:20`의 dev-server 인라인 명령 출력이 추가되어 출력 생성 지점은 7곳이며, 모두 `additionalContext` 전달에만 씁니다; `git grep -n hookSpecificOutput -- .claude/hooks`는 작업 트리에서 주석과 `.claude/hooks/hooks.json:249`(f0ea40b7 기준)의 description을 포함해 16줄을 반환하고(v2.0.7: 13줄), 추적되지 않은 `bash-cd-advisor.sh`의 2줄(`:25`, `:169`)을 포함하는 `grep -rn hookSpecificOutput .claude/hooks`는 18줄이므로 커밋 후에는 18줄이 적용됩니다). 또한 이 저장소 실행 환경은 macOS이며 UNC 경로 사용은 관측하지 못했습니다 [가설 — UNC 경로 사용 여부 미관측]. 영향이 없을 것으로 봅니다. v2.0.9(#1885)에서 PreToolUse advisory 훅 6종이 `additionalContext` 출력으로 바뀌었으므로 위 수치는 v2.0.8 시점의 스냅샷으로 남기고, 현재 값은 2026-10-26 작업 트리에서 다시 쟀습니다: `git ls-files --others --exclude-standard .claude/hooks`가 출력 없음이라 `bash-cd-advisor.sh`는 이제 추적되며, `git grep -n hookSpecificOutput -- .claude/hooks`와 `grep -rn hookSpecificOutput .claude/hooks`가 모두 31줄이고 `git grep -l hookSpecificOutput -- .claude/hooks/scripts`는 스크립트 12개입니다. 출력 생성 지점은 스크립트 12개의 jq 출력 식 12곳과 `.claude/hooks/hooks.json:20` 인라인 명령 1곳을 합해 13곳입니다(v2.0.8의 7곳에 v2.0.9의 6곳이 더해진 값이며, `destructive-git-guard.sh`에는 jq가 없을 때를 위한 python3 대체 출력 식이 `:72`(c1f83bad 기준)에 1줄 더 있습니다). `git grep -n permissionDecision -- .claude/hooks .claude/settings.json templates/.claude/settings.json`의 히트는 출력하지 않는다고 밝히는 `bash-cd-advisor.sh:30`(1ce7232e 기준) 주석 1줄뿐입니다.
- CHANGELOG 원문: "Fixed a skill's or slash command's `allowed-tools` rule coming back in a later turn when you leave auto mode or plan mode partway through that turn"
  (292) auto mode나 plan mode를 턴 도중에 벗어날 때 스킬·슬래시 커맨드의 `allowed-tools` 규칙이 이후 턴에 다시 돌아오던 결함이 수정되었습니다. 삽입 전(9a095b4c) 기준 관측한 범위(`git grep -n '^allowed-tools:' 9a095b4c -- '.claude/skills/*/SKILL.md'`)에서 `allowed-tools`를 선언한 스킬은 2개였습니다(`.claude/skills/diagram-design/SKILL.md:12`, `.claude/skills/profile/SKILL.md:7`; `diagram-design`은 6d87f062에서 제거되었습니다). 영향 범위가 작고 규칙 문안은 바뀌지 않습니다.
- CHANGELOG 원문: "Improved hook output handling: `<system-reminder>` tags written in a hook's output are escaped before they reach Claude"
  (292) 훅 출력에 쓰인 `<system-reminder>` 태그가 Claude에 전달되기 전에 이스케이프됩니다. 측정한 범위(`git grep -n system-reminder -- .claude/hooks`)에서 `.claude/hooks`의 `system-reminder` 문자열은 `.claude/hooks/scripts/user-prompt-preprocessor.sh:63`의 주석과 `:67`의 입력 판별 정규식 2건(줄 번호는 1ce7232e 기준)이며, 훅이 이 태그를 출력하는 곳은 관측되지 않았습니다(`command grep -c system-reminder CLAUDE.md .claude/settings.json` 결과 0·0). 따라서 이 저장소 훅의 출력은 바뀌지 않습니다. 다만 `OMCUSTOM_CLAUDEMD_REINJECT`를 켜면 `claude-md-reinject.sh`가 CLAUDE.md 본문(블록 HTML 주석 제외)을 `additionalContext`로 재주입하므로, 향후 CLAUDE.md에 이 태그를 쓰면 이스케이프 대상이 됩니다.
- CHANGELOG 원문: "Improved tool input handling: Grep accepts `file_path` for `path`, and Write, WebFetch and Read ignore a few stray parameters instead of failing the call"
  (292) Grep이 `path`의 별칭으로 `file_path`도 받고, Write·WebFetch·Read는 몇몇 불필요한 파라미터를 호출 실패 대신 무시합니다. 룰은 도구 호출 인자를 일부 규정합니다. R008의 required 파라미터 완비 점검(`.claude/rules/MUST-tool-identification.md`의 「Required-Parameter Completeness Check」 (fb0dbb52 기준 :38)·「Required-Parameter Completeness Check」 DETAIL 주석 「Required-Parameter Completeness Check original wording」 (fb0dbb52 기준 :40), 「Multi-Turn Self-Check (MANDATORY)」 DETAIL 주석 「Multi-Turn Self-Check (MANDATORY) original wording」 (fb0dbb52 기준 :252) "매 도구 호출 직전", (fb0dbb52 기준 :256)의 예는 AskUserQuestion `questions`)은 모든 도구 호출에 적용됩니다. Agent 호출에 한정해서는 R008 「Agent Tool Format」 DETAIL 주석 「Agent Tool Format original wording」 (fb0dbb52 기준 :97)의 `subagent_type` 일치와 「Parallel Spawn Prefix Rule」 DETAIL 주석 「Parallel Spawn Prefix Rule original wording」 (fb0dbb52 기준 :101)의 `description` `[N]` 접두사, R009 `.claude/rules/MUST-parallel-execution.md`의 「Agent Tool Requirements」 DETAIL 주석 「Agent Tool Requirements (lines 278-280) original wording」 (fb0dbb52 기준 :279)의 `model`, 그리고 `mode`를 다루는 R006 `.claude/rules/MUST-agent-design.md`의 `mode` 예시 줄(`Agent(... mode: "bypassPermissions" ...)`, 보이는 줄이었으나 이후 R006에서 제거됨 — fb0dbb52 기준 :67)과 「Sensitive Path Handling」 DETAIL 주석 안 번호 목록 1항(fb0dbb52 기준 :470, 그 주석은 :464에서 열림; 현재도 HTML DETAIL 주석 안)과 R010 `.claude/rules/MUST-orchestrator-coordination.md`의 「Self-Check (MUST)」 DETAIL 주석 「Self-Check (MUST) original wording (pre-#1970 visible text)」 (fb0dbb52 기준 :630)이 있습니다(각 줄 `sed -n`으로 확인). 그러나 Grep·Write·WebFetch·Read의 파라미터 이름(`path`/`file_path`)을 규정한 룰 문장은 관측한 범위에서 없습니다(``git grep -n -E 'file_path|`path`' fb0dbb52 -- .claude/rules CLAUDE.md`` 3건: `.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「v2.1.229+ non-string tool arg crash」 (fb0dbb52 기준 :148)의 v2.1.229 크래시 노트, `.claude/rules/MUST-agent-design.md`의 「Hook Event Types Full Reference」 DETAIL 주석 안 `FileChanged` 행의 훅 데이터 필드(fb0dbb52 기준 :291), 이후 R006에서 제거된 model escalation 설정 키 표 행(`path`, fb0dbb52 기준 :430)으로 규범 지시가 아닙니다). 위임 프롬프트들은 이번에 조사하지 않았습니다. 따라서 이 수정으로 바꿀 룰 문안은 관측되지 않았습니다. R002 ‡(`.claude/rules/MUST-permissions.md`의 「Tool Permission Tiers」 DETAIL 주석 「Tool Permission Tiers original wording」 (fb0dbb52 기준 :18))의 기록, 즉 frontmatter `tools:`에 Grep/Glob을 명시한 `qa-writer` 1건은 전용 도구를 받았고 명시 목록이 없는 메인 세션에는 없었다는 관측과, frontmatter 명시가 `--tools` 명시와 같은 효과라는 일반화는 그 1건에 근거한 추정이라는 서술은 그대로입니다.
- CHANGELOG 원문: "Fixed Grep and Glob reporting no matches when the file or folder they were given could not be read; Claude now retries once or tells you"
  (292) 지정한 파일이나 폴더를 읽을 수 없을 때 Grep과 Glob이 일치 항목 없음으로 보고하던 결함이 수정되어, 이제 Claude가 한 번 재시도하거나 사용자에게 알립니다. R020의 Read-Before-Characterize는 로그를 읽기 전에 특성화하지 않도록 요구하며(`.claude/rules/MUST-completion-verification.md`의 해당 절), 이 수정은 같은 방향의 플랫폼 보완입니다. 구버전 세션에서 "0건"으로 보고된 검색은 읽기 실패였을 가능성이 있으나 [가설 — 과거 세션별 실측 필요], 규칙 문안은 바뀌지 않습니다.
- CHANGELOG 원문: "Improved sandbox auto-allow: with strict sandbox mode set in user, managed or --settings settings, an interpreter command with an env var prefix like `FOO=bar python3 app.py` runs unprompted"
  (292) 사용자·관리형·`--settings` 설정에 strict sandbox 모드가 지정된 경우, `FOO=bar python3 app.py` 같은 환경 변수 접두 인터프리터 명령이 프롬프트 없이 실행됩니다. 원문상 이 동작은 strict sandbox 모드가 사용자·관리형·`--settings` 설정에 있을 때만 해당하므로, 프로젝트 `.claude/settings.json`의 `sandbox` 키 유무는 판단 근거가 되지 않습니다. 사용자·관리형·`--settings` 설정은 이번 검토에서 조사하지 않았으므로 영향 여부는 [가설 — 해당 scope의 strict sandbox 설정 여부로 판정]입니다.

### MCP

- CHANGELOG 원문: "Fixed an MCP tool with a name longer than 128 characters making every request fail; that tool is now left out and an MCP error names it"
  (292) 이름이 128자를 넘는 MCP 도구가 모든 요청을 실패시키던 결함이 수정되어, 해당 도구는 제외되고 MCP 오류가 그 이름을 알립니다. fb0dbb52 기준으로 이 저장소 `.mcp.json`은 서버 2개(`ontology-rag` stdio `.mcp.json:4`, `eraser` http `.mcp.json:16`)를 두며 `.claude/settings.json:26`은 `ontology-rag`만 `enabledMcpjsonServers`에 나열합니다(`:25`의 `enableAllProjectMcpServers`는 true). 도구 이름 길이는 세션 도구 목록으로 잴 수 있습니다. Claude Code 2.1.296 리뷰어 세션에서 가장 긴 `ontology-rag` 도구 이름은 `mcp__ontology-rag__ontology_compare_phases`(42자, 접두 제외 23자)로 관측됐고, 이 절을 정정한 서브에이전트 세션의 지연 도구 목록에서도 같은 이름이 최장이었습니다(python3 `len` 계산). `eraser`는 두 세션 모두 인증 전 도구(`mcp__eraser__authenticate`, `mcp__eraser__complete_authentication`)만 보였으므로, 인증 후 도구 이름 길이는 [가설 — 인증 후 도구 목록으로 판정]입니다.
- CHANGELOG 원문: "Improved startup of `claude -p` and SDK sessions: the first turn no longer waits for HTTP and SSE MCP servers to answer `resources/list`"
  (292) `claude -p`와 SDK 세션의 시작이 빨라져 첫 턴이 HTTP·SSE MCP 서버의 `resources/list` 응답을 기다리지 않습니다. 이 저장소의 http 서버는 `eraser` 하나이며(fb0dbb52 기준 `.mcp.json:16`), 무인 실행(`.claude/skills/fsd/SKILL.md:134`가 `claude -p`를 언급)에서 이 서버가 로드되는지는 관측하지 못했습니다 [가설 — `enableAllProjectMcpServers: true`(`.claude/settings.json:25`)에 따른 로드 여부 미실측]. 시작 지연 개선이지만, 첫 턴이 HTTP·SSE 서버의 `resources/list` 결과 없이 시작될 수 있는지는 원문이 말하지 않으므로 [가설 — 첫 턴에서 해당 서버 리소스 목록의 유무를 실측하면 판정]입니다.
- CHANGELOG 원문: "Changed local (stdio) MCP server connections to negotiate protocol version 2026-07-28 by default on every install, including Bedrock, Vertex and Foundry; `MCP_PROTOCOL_NEGOTIATION=legacy` opts out"
  (292) 로컬(stdio) MCP 서버 연결이 모든 설치(Bedrock·Vertex·Foundry 포함)에서 기본적으로 프로토콜 버전 2026-07-28을 협상하며, `MCP_PROTOCOL_NEGOTIATION=legacy`로 이전 방식을 선택할 수 있습니다. 이 저장소의 로컬 stdio 서버는 `ontology-rag`이며 `.venv/bin/python -m ontology_rag.mcp_server`로 실행됩니다(fb0dbb52 기준 `.mcp.json:4`~`:9`). Claude Code 2.1.296 세션에서 `ontology-rag` 도구가 노출된 것은 관측됐습니다(리뷰어 관측이며, 이 절을 정정한 서브에이전트 세션의 지연 도구 목록에도 `mcp__ontology-rag__*` 도구가 있었습니다). 다만 연결 경로가 새 프로토콜 협상인지 아래 항목의 7일 폴백인지는 관측하지 않았습니다 [가설 — 연결 경로 미관측]. R019의 enrichment는 실패 시 조용히 건너뛰도록 규정되어 있습니다(`.claude/rules/SHOULD-ontology-rag-routing.md`의 「Failure Handling」 절(fb0dbb52 기준 :39; 현재는 DETAIL 주석 「Failure Handling, original wording」 안), 표는 fb0dbb52 기준 :41~:46(당시 표의 MCP 행은 이후 제거됨)).
- CHANGELOG 원문: "Improved startup with local (stdio) MCP servers that ignore the newer protocol check: after one slow connect they are remembered for 7 days and connected the older way without the wait"
  (292) 새 프로토콜 확인을 무시하는 로컬(stdio) MCP 서버는 한 번 느리게 연결된 뒤 7일 동안 기억되어, 이후 대기 없이 이전 방식으로 연결되므로 시작이 빨라집니다. 이 저장소의 로컬 stdio 서버는 `ontology-rag` 하나이며(fb0dbb52 기준 `.mcp.json:3`~`:4`), 이 서버가 새 프로토콜 확인을 무시해 이 폴백 대상이 되는지는 관측하지 않았습니다(위 항목의 [가설]과 같은 미관측 사항). 연결 방식의 기본값을 바꾸는 항목이 아니라 시작 지연 개선이므로 룰 변경은 필요하지 않습니다.

### 무인 실행 · 예약 · 재개

- CHANGELOG 원문: "Fixed one-shot `claude -p` and Agent SDK runs stopping a background command 5 seconds after the final result, and one-shot `claude -p` runs dropping a scheduled wakeup; both are now waited for"
  (292) 일회성 `claude -p`와 Agent SDK 실행이 최종 결과 5초 뒤에 백그라운드 명령을 멈추던 결함과, 일회성 `claude -p` 실행이 예약된 wakeup을 버리던 결함이 수정되어, 이제 둘 다 기다립니다. `/fsd`는 `claude -p`·예약 실행 경로를 명시적으로 다루고(`.claude/skills/fsd/SKILL.md:134`, `:173`), R020은 2.1.257의 Monitor 대기 수정을 이미 기록했습니다(`.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure (reverse direction)」 (4a0d1d71 기준 :535, 이 가이드의 「규칙 본문에서 이전한 버전 서사」로 이전됨)). 구버전 `-p` 실행에서 백그라운드 결과의 부재는 조기 종료의 산물일 수 있었습니다 [가설 — 실제 무인 `-p` 실행에서의 효과 미실측].
- CHANGELOG 원문: "Fixed plan mode not being restored when resuming a session from the `claude --resume` session picker or with `/resume`"
  (292) `claude --resume` 세션 선택기나 `/resume`으로 세션을 재개할 때 plan mode가 복원되지 않던 결함이 수정되었습니다. 이 저장소의 에이전트 정의에는 `permissionMode: plan`이 0건입니다(`git grep -h '^permissionMode:' -- '.claude/agents/*.md' | sort | uniq -c`). plan mode에 들어가는 경로로는 사용자가 세션에서 켜는 경우 외에, `structured-dev-cycle` 스킬이 Stage 1을 `EnterPlanMode`에 대응시키고(`.claude/skills/structured-dev-cycle/SKILL.md:134`~`:136`) `research` 스킬이 `EnterPlanMode`를 언급하며(`.claude/skills/research/SKILL.md:384`) R002 Tier 3가 `EnterPlanMode`를 나열합니다(`.claude/rules/MUST-permissions.md`의 「Tool Permission Tiers」 (fb0dbb52 기준 :11)). 이 경로로 들어간 plan mode도 재개 시 복원 대상이 되지만, 플랫폼 수정이므로 규칙 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed saved scheduled tasks created after `/resume`, `/branch` or `/clear` never firing, and saved tasks ignoring later creates and deletes after two writes to the tasks file milliseconds apart"
  (292) `/resume`·`/branch`·`/clear` 이후 만든 저장된 예약 작업이 발화하지 않던 결함과, 작업 파일에 몇 밀리초 간격으로 두 번 쓴 뒤 저장된 작업이 이후의 생성·삭제를 무시하던 결함이 수정되었습니다. `/fsd`의 루프 드라이버는 메인 대화 자신이며 `/goal`·`/loop`(ScheduleWakeup) 호출은 필수가 아니라고 규정합니다(`.claude/skills/fsd/SKILL.md:163`). 관측한 범위(위 v2.1.290 절의 예약 경로 `git grep`)에서 이 수정이 닿을 수 있는 경로는 `/fsd`의 선택적 `/loop` 호출과 `claude-native` 스킬의 예약 실행 안내(`.claude/skills/claude-native/SKILL.md:232`~`:240`, `/schedule`·CronCreate)입니다. 두 경로의 실제 사용은 관측하지 않았고, `/schedule` routine이 이 저장된 예약 작업 경로를 쓰는지도 [가설 — 미관측]입니다.
- CHANGELOG 원문: "Fixed a background session's `/loop` silently stopping when the session's process restarted (for example after a crash), because its pending wakeup was lost"
  (292) 백그라운드 세션의 프로세스가 재시작될 때(예: 크래시) 대기 중이던 wakeup이 사라져 `/loop`가 조용히 멈추던 결함이 수정되었습니다. `/fsd`의 `/loop` 반복은 `.claude/skills/fsd/SKILL.md:16`과 `:40`에 정의되어 있습니다. 2.1.293의 클라우드 wakeup 롤백은 대상이 클라우드 컨테이너 재시작이므로 이 항목과 별개 항목으로 판단하며(위 Scope-ceiling과 같은 판단, 코드 경로 동일 여부는 [가설]), 2.1.295의 "Fixed a background session's `/loop` stopping without notice when its next wakeup came due while the session's process was down; the session now says so and Claude is told"는 롤백이 아닌 후속 보완입니다. 현행(2.1.296)에서의 실제 동작은 실행 검증하지 않았습니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS` environment variable to set a longer base delay for the backoff when retrying an overloaded (529) request"
  (292) 과부하(529) 요청을 재시도할 때의 백오프 기본 지연을 늘리는 환경 변수 `CLAUDE_CODE_OVERLOADED_RETRY_BASE_DELAY_MS`가 추가되었습니다. 측정한 범위에서 이 변수는 `.claude/settings.json`과 `.claude/settings.local.json`에 설정되어 있지 않으며(`command grep -c OVERLOADED .claude/settings.json .claude/settings.local.json` 결과 0·0; `.claude/settings.local.json`은 gitignore 대상이라 `git grep`으로는 볼 수 없습니다), 선택 환경 변수이므로 기본 동작은 바뀌지 않습니다. R004의 "Retry up to 3x with backoff (1s, 2s, 4s)"(`.claude/rules/SHOULD-error-handling.md`의 「Recovery」 DETAIL 주석 「## Recovery original wording」 (fb0dbb52 기준 :25))는 에이전트 수준 재시도 규정이며 플랫폼 내부 백오프와 별개입니다.

### 컨텍스트 · 압축 · 입력

- CHANGELOG 원문: "Fixed "instruction file not loaded" lines going stale or missing after `/cd` or a permission change, and added a transcript line when a nested one isn't loaded"
  (292) `/cd`나 권한 변경 뒤 "instruction file not loaded" 안내 줄이 오래되거나 누락되던 결함이 수정되었고, 중첩 지시 파일이 로드되지 않을 때 트랜스크립트 줄이 추가되었습니다. `InstructionsLoaded` 훅은 이 저장소에 배선되어 있지 않으므로(CC가 로드하는 `.claude/settings.json`의 `hooks` 키에 없음(jq), `command grep -c InstructionsLoaded .claude/settings.json .claude/settings.local.json` 결과 0·0; `.claude/hooks/hooks.json`은 CC가 직접 로드하지 않는 소스 파일, R021) 훅 동작에는 영향이 없고, 표시와 트랜스크립트 정보가 정확해집니다. 이 저장소에는 중첩 지시 파일 `templates/CLAUDE.md`가 있으므로(v2.1.288·v2.1.293 절) 그것이 로드되지 않는 경우 새 트랜스크립트 줄이 생길 수 있습니다. 트랜스크립트를 파싱하는 스크립트(예: R020 자가 계수용 `scripts/count-r007-r008.sh`)에 이 줄이 영향을 주는지는 [가설 — 새 줄이 포함된 트랜스크립트로 계수 결과를 비교하면 판정]입니다.
- CHANGELOG 원문: "Fixed a compaction summary that repeated `/name` letting Claude invoke a skill that is reserved for the user"
  (292) 압축 요약이 `/name`을 반복하면 사용자 전용 스킬을 Claude가 호출할 수 있던 결함이 수정되었습니다. 이 저장소는 `disable-model-invocation: true` 스킬 10개를 둡니다(`git grep -l -E '^disable-model-invocation: *true' -- '.claude/skills/*/SKILL.md' | wc -l`=10; 예: `.claude/skills/npm-publish/SKILL.md:6`, `.claude/skills/npm-version/SKILL.md:6`, `.claude/skills/sauron-watch/SKILL.md:5`). 구버전에서는 압축 뒤 이 스킬들이 모델에 의해 호출될 여지가 있었으나 [가설 — 실제 호출 사례 미관측], 수정으로 사용자 전용 의도가 압축 후에도 유지됩니다. 규칙 문안 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed @-mentioned text files over 256KB being left out silently: Claude is now told the file's size and to read it in portions"
  (292) 256KB를 넘는 @-멘션 텍스트 파일이 조용히 제외되던 결함이 수정되어, 이제 Claude에게 파일 크기와 분할 읽기가 안내됩니다. 이 가이드(`guides/claude-code/15-version-compatibility.md`)와 미러(`templates/guides/claude-code/15-version-compatibility.md`)는 256KB(262144바이트)를 넘으므로(`wc -c`, 2026-10-13 측정) 직접 해당합니다. 이 가이드를 @-멘션하면 전문이 한 번에 들어오지 않고, 이 수정에 따라 Claude가 파일 크기와 분할 읽기 안내를 받습니다(이 수정 이전에는 조용히 제외되던 조건입니다).
- CHANGELOG 원문: "Fixed the Read tool returning only the first entry, with no error, when a PDF's `pages` was a list such as "6,9,15"; it now returns an error saying to read each page or range separately"
  (292) PDF의 `pages`에 "6,9,15" 같은 목록을 주면 Read가 오류 없이 첫 항목만 반환하던 결함이 수정되어, 이제 각 페이지나 범위를 따로 읽으라는 오류를 반환합니다. `git grep -n -w PDF -- '.claude/skills/*/SKILL.md'` 결과는 2건(`.claude/skills/research/SKILL.md:227`, `.claude/skills/scout/SKILL.md:94`)이며 둘 다 출처 태깅 문구이지 PDF 읽기 지시가 아니므로 영향이 없습니다.

기타 70건 — 이 저장소 비해당(VSCode·Claude Tag·Code Review·Cloud sessions·Remote Control 전용 항목, 터미널 입력·vim mode·렌더링·/theme·/focus 등 UI 세부, mod·plugin 훅 API(`prompt.autocomplete`, `$.model.complete`, `agent.spawn`, `tool.check`, `tool.call`, `config.set`)와 `claude plugin` 하위 명령, Windows 전용 보안 수정, 샌드박스 읽기 거부 경로·managed 설정·`/ultrareview` 업로드 관련 수정 등 harness 비영향 세부사항이며 이 저장소는 mod·plugin 패널 UI를 개발하지 않습니다). 실측: `gh release view v2.1.292 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 92건 중 위 본문 22건을 다뤘으므로 92 − 22 = 70건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- Agent·권한·훅·MCP·무인 실행·컨텍스트 항목은 이 저장소에 해당 구성이 없거나(`permissionMode: auto`/`plan` 0건, `InstructionsLoaded` 훅 없음, `OVERLOADED` 환경 변수 미설정; strict sandbox는 사용자·관리형·`--settings` scope 사항이라 미조사) 선택 기능 또는 플랫폼 수정이며, 룰·CLAUDE.md·에이전트·훅 변경은 불필요합니다. @-멘션 256KB 항목은 이 가이드 자체가 해당하지만 플랫폼의 안내 개선이므로 역시 룰 변경 사안이 아닙니다.
- 룰 변경 제안은 없습니다. 후보로만 보고합니다: Agent 호출 단위 `effort` 파라미터는 `.claude/rules/MUST-parallel-execution.md`의 "Agent Tool Requirements" 목록에 한 줄로 추가할 수 있습니다. Agent 스키마의 `effort` 노출은 관측됐으나(오케스트레이터 세션, Claude Code 2.1.296), frontmatter `effort:`와의 우선순위가 미실측이므로 현재는 보류합니다.

---

## v2.1.293 (2026-10-07)

> Issue: #1849 — Claude Code v2.1.293 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 이 릴리즈 이후 릴리즈(2.1.294~2.1.296)의 CHANGELOG 절 3개에서 `2.1.293`과 `Revert`를 검색했고(`command grep -nE '2\.1\.293|Revert' section-2.1.294.md section-2.1.295.md section-2.1.296.md`) 출력은 0줄이었습니다. 따라서 이후 릴리즈가 이 릴리즈의 항목을 롤백하거나 좁힌 문장은 관측되지 않았습니다(`command grep -n '2\.1\.29' section-2.1.296.md`의 일치는 절 제목과 gateway 로그인 회귀 1줄이며, 그 줄은 2.1.295 회귀를 다루므로 이 릴리즈와 무관합니다). 이 릴리즈 자체에는 이전 릴리즈의 롤백이 2건 있으며 아래 해당 항목에서 다룹니다. 릴리즈 게시 시각은 2026-10-07T18:10:20Z입니다(`gh release view v2.1.293 -R anthropics/claude-code --json publishedAt`).

### 모델 · 상태줄

- CHANGELOG 원문: "Added Claude Haiku 5.5 (`claude-haiku-5-5`), now the default Haiku model on the Anthropic API — 1M context, $0.10/$0.50 per Mtok ($0.50/$2.50 for prompts over 100K)"
  (293) Haiku 5.5(`claude-haiku-5-5`)가 추가되어 Anthropic API의 기본 Haiku 모델이 되었습니다. R006 Tier-2 표에는 이번 변경에서 `claude-haiku-5-5` 행이 추가되었고(`.claude/rules/MUST-agent-design.md`의 「Tier 2」 표 행; fb0dbb52 기준 :50, 기존 `claude-haiku-4-5` 행은 :49이며 이후 R006에서 쉼표 목록으로 재작성되어 두 ID가 그 목록의 항목으로만 남음), `guides/multi-model-routing/README.md:36`에도 같은 모델 행이 추가되었습니다. 이 저장소의 haiku 에이전트 3개는 Tier-1 별칭 `model: haiku`를 씁니다(`.claude/agents/mgr-supplier.md:4`, `.claude/agents/sys-naggy.md:4`, `.claude/agents/tracker-checkpoint.md:4`). Tier-1 별칭은 CC가 해석하므로(R006 「Tier 1 — CC-native aliases」 제목(fb0dbb52 기준 :33)과 그 단락의 "CC resolves these, not this project" 문장(fb0dbb52 기준 :43, 이후 같은 단락에 더 짧게 재작성됨)) 이 에이전트들이 실제로 Haiku 5.5로 실행되는지는 스폰 결과의 `resolvedModel`을 실측해야 확정됩니다 [가설 — 스폰 결과의 `resolvedModel` 값이 `claude-haiku-5-5`인지 여부로 판정].
- CHANGELOG 원문: "Added `agentType` to the `subagentStatusLine` payload, so scripts can tell custom subagent types apart"
  (293) `subagentStatusLine` payload에 `agentType`이 추가되어 스크립트가 커스텀 서브에이전트 타입을 구분할 수 있습니다. 관측한 범위에서 `.claude/settings.json`의 상태줄 설정은 `statusLine`(`.claude/settings.json`의 최상위 `statusLine` 키) 하나이고 `subagentStatusLine`은 `.claude`·`templates/.claude`에서 0건이어서(`git grep -n subagentStatusLine -- .claude templates/.claude` 0건, `.claude/settings.local.json`은 `command grep -c` 0) 영향 조건이 관측되지 않았습니다. `.claude/hooks/scripts/audit-log.sh:29`·`:35`(줄 번호는 1ce7232e 기준)의 `agentType`은 Agent 도구 결과 객체(`.tool_response?.agentType?`)를 읽는 별개 표면입니다.

### 서브에이전트 · 도구 안내

- CHANGELOG 원문: "Fixed Claude being told to continue or message subagents with `SendMessage` in sessions, including resumed ones, where a host, a permission rule or a `--tools` list removed that tool"
  (293) 호스트, permission rule, `--tools` 목록이 `SendMessage`를 제거한 세션(재개 세션 포함)에서도 Claude가 `SendMessage`로 서브에이전트를 이어가거나 메시지하라고 안내받던 결함이 수정되었습니다. R018 「멤버 도구 부재 시 대체 규약」(`.claude/rules/MUST-agent-teams.md`의 「멤버 도구 부재 시 대체 규약 (Origin: #1817)」 (fb0dbb52 기준 :490))은 멤버에게 `SendMessage`가 있다고 가정하지 말되 부재를 전제하지도 말고 먼저 `ToolSearch`로 로드를 시도하라고 규정하며(「멤버 도구 부재 시 대체 규약 (Origin: #1817)」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (fb0dbb52 기준 :492)), 로드할 수 없을 때의 대체 수단(아티팩트 파일 채널)을 표로 둡니다((fb0dbb52 기준 :496)). 이 수정은 도구가 실제로 제거된 세션에서 Claude가 없는 도구를 안내받지 않게 하는 것이며, 그 경우 R018의 대체 표를 따른다는 규범과 충돌하지 않으므로 룰 문안 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed subagents and `--agent` sessions being told a built-in tool was disabled for the whole session when only their own tool list left it out"
  (293) 서브에이전트와 `--agent` 세션이 자신의 도구 목록에서만 빠졌을 뿐인 내장 도구를 "세션 전체에서 비활성"이라고 안내받던 결함이 수정되었습니다. 이 저장소의 에이전트는 frontmatter `tools:`/`disallowedTools:`로 도구를 제한하므로(R010 「Known Limitations (Active Cache)」, `.claude/rules/MUST-orchestrator-coordination.md`의 「Known Limitations (Active Cache)」 (fb0dbb52 기준 :811)) 직접 관련됩니다. 이 수정은 모델이 받는 안내 문구를 바로잡는 것이며 위임 전 도구 가용성 점검(R010 Agent Capability Pre-Check, `.claude/rules/MUST-orchestrator-coordination.md`의 「Agent Capability Pre-Check」 (fb0dbb52 기준 :742))의 필요성을 바꾸지 않습니다.
- CHANGELOG 원문: "Fixed Claude sometimes treating its own last actions before a context compaction as done after it, and retracting or redoing finished work"
  (293) Claude가 컨텍스트 compaction 직전에 자신이 한 마지막 동작을 compaction 이후에 한 일로 취급해, 끝난 작업을 철회하거나 다시 하던 결함이 수정되었습니다(원문 "treating its own last actions before a context compaction as done after it"의 "done after it"을 "compaction 뒤에 수행된 것"으로 읽었습니다). `b95cf76b` 기준(PostCompact prompt 훅은 v2.0.51에서 제거) 이 저장소는 compaction 전후 상태 보완용 훅을 배선합니다(PreCompact `task-state-precompact.sh` `.claude/settings.json`의 `PreCompact` 블록, PostCompact prompt 훅 `.claude/settings.json`의 `PostCompact` 블록). 다만 PreCompact가 저장한 상태의 복원은 PostCompact prompt에 기대며(`.claude/hooks/scripts/task-state-precompact.sh:3` "Pairs with PostCompact prompt that restores this state"), R021은 PostCompact 배선의 효과를 보장되지 않는 것으로 기록합니다(`.claude/rules/MUST-enforcement-policy.md`의 「Core Policy」 (4a0d1d71 기준 :9, 당시 matcher `*` 문구는 `compact`로 바뀜), 「Enforcement Tiers」 (4a0d1d71 기준 :26, 당시 matcher `*` 문구는 `compact`로 바뀜); 보장 경로는 `SessionStart` 재주입). 따라서 이 보완이 실제로 복원 효과를 내는지는 [가설 — compact 직후 응답에 저장된 작업 상태가 반영되는지로 판정]입니다. 플랫폼 수정은 같은 문제를 다루는 방향이며 훅·룰 변경은 필요하지 않습니다. 구버전 `/fsd` 세션에서 관측된 작업 재수행이 있다면 일부가 이 결함 때문이었을 수 있으나 [가설 — 해당 세션 트랜스크립트 미조사] R020의 완료 검증 규정 문안은 이 수정으로 바뀌지 않습니다.

### 컨텍스트 · 룰 로딩

- CHANGELOG 원문: "Fixed path-scoped rules and nested CLAUDE.md files not loading when Claude views a file with a single-file cat, head, tail, sed -n or grep command in the Bash tool instead of the Read tool"
  (293) 단일 파일을 대상으로 한 Bash의 cat·head·tail·sed -n·grep 명령으로 파일을 볼 때 path-scoped rule과 중첩 CLAUDE.md가 로드되지 않던 결함이 수정되었습니다. 관측한 범위에서 `.claude/rules/*.md`와 `.claude/skills/*/SKILL.md`의 줄 시작 `paths:`는 `MUST-agent-design.md`의 「Skill Frontmatter」 › 「Optional Fields」 DETAIL 주석(「Skill Optional Fields (full yaml block)」) 안 문서 예시 1건뿐이고(fb0dbb52 기준 :632)(`git grep -n -E '^paths:' fb0dbb52 -- '.claude/rules/*.md' '.claude/skills/*/SKILL.md'`) fb0dbb52 기준으로 실제 룰은 전부 무조건 로드되므로, path-scoped 룰 쪽 절반은 해당하지 않습니다. 반면 중첩 CLAUDE.md 쪽 절반은 해당합니다. 추적된 CLAUDE.md는 루트 `CLAUDE.md`와 `templates/CLAUDE.md` 2개이며(`git ls-files '*CLAUDE.md'`), `templates/` 하위 디렉터리에 있으므로 `templates/CLAUDE.md`가 중첩 CLAUDE.md입니다(위 v2.1.288 절의 같은 판단; 두 파일 내용도 서로 다릅니다, `cmp` 불일치). 따라서 293부터는 `templates/` 아래 파일을 단일 파일 Bash 보기(`cat`·`head`·`tail`·`sed -n`·`grep`)로 열 때도 이 파일이 로드됩니다. 여러 파일을 훑는 `git grep` 전수조사(R005, `.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」 (fb0dbb52 기준 :87))는 원문의 단일 파일 명령 목록에 없으므로 이 로드와 무관하다고 봅니다 [가설 — `git grep` 단일 경로 지정 시의 로드 여부는 미실측].

### 권한 · 백그라운드

- CHANGELOG 원문: "Fixed `claude agents` offering bypass permissions that background sessions then ignored when consent was saved only in `.claude/settings.local.json` or a `--settings` file; it now asks for consent first, and a session that ignores bypass shows a short notice that stays"
  (293) bypass 동의가 `.claude/settings.local.json`이나 `--settings` 파일에만 저장된 경우, `claude agents`가 bypass permissions를 제공하지만 백그라운드 세션이 이를 무시하던 결함이 수정되었습니다. 이제 먼저 동의를 묻고, bypass를 무시한 세션에는 짧은 안내가 남습니다. R010 「Universal bypassPermissions」는 project·local의 `bypassPermissions` `defaultMode`가 2.1.257부터 무시된다고 이미 기록합니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 주석 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (fb0dbb52 기준 :588)). 같은 계열이며, 이 저장소의 프로젝트 `.claude/settings.json`은 `permissions.defaultMode: "bypassPermissions"`를 유지하되 신뢰하지 말라는 주석을 둡니다(`jq .permissions .claude/settings.json`의 `_comment_defaultMode`). `.claude/settings.local.json`의 동의 상태는 기기별 설정 파일(gitignore 대상)이라 이번 검토에서 의도적으로 열어 보지 않았으며 [가설 — `claude agents` 실사용 시 동의 프롬프트 표시 여부는 미실측] 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Reverted the auto mode denial message change from 2.1.281 that told Claude a denial covers the outcome, not only the exact command"
  (293) 2.1.281에서 도입된, 거부가 정확한 명령뿐 아니라 그 결과까지 포함한다고 Claude에게 알리던 auto mode 거부 메시지 변경이 롤백되었습니다. 관측한 범위에서 `.claude/rules`와 `CLAUDE.md`에 `2.1.281`을 언급하는 문장은 0건이며(`git grep -n '2\.1\.281' -- .claude/rules CLAUDE.md` rc=1), R010 STOP Protocol은 classifier trip 횟수(2회)만 기준으로 삼고 거부 메시지 문구에 의존하지 않으므로(`.claude/rules/MUST-orchestrator-coordination.md`의 「Subagent Scope-Creep STOP Protocol」 절 안 「v2.1.273 FAILED-report note」 DETAIL 주석의 trip 계수 서술, HTML 주석 안) 영향이 없습니다. 다만 롤백으로 거부가 정확한 명령뿐 아니라 그 결과까지 포함한다는 안내(원문 표현)를 플랫폼 메시지가 더 이상 전하지 않습니다. 원문은 이 안내가 다른 경로로의 우회 금지를 뜻한다고 말하지 않으므로, 그렇게 읽는 것은 해석입니다 [가설 — 롤백된 메시지 문구 전문은 미관측]. 저장소 룰 중 인접한 규범은 적용 범위가 각각 좁습니다. R001의 Ask-before-scan(`.claude/rules/MUST-safety.md`의 「Credential & Privileged-Scope Guardrails」 절 보이는 본문)은 크레덴셜 디스커버리 스캔이 classifier에 걸리면 재시도하지 말라고 하고, R001 「Standing User-Deny + Classifier Block」(`.claude/rules/MUST-safety.md`의 같은 이름 절)은 사용자의 상시 금지("don't touch X")가 있을 때 차단된 편집을 다른 경로로 재시도하지 말라고 합니다. R010 STOP Protocol(`.claude/rules/MUST-orchestrator-coordination.md`의 「STOP Protocol trips table」 DETAIL 주석)은 서브에이전트의 classifier trip 2회를 다루고, 같은 룰의 git 조항 두 개(「참인 전제 ≠ 참인 함의 — 브랜치 전환 위임」 절의 브랜치 전환 거부 시 `stash`/`reset`/`clean` 자체 우회 금지, 「품질 게이트 우회 금지 — 훅 차단은 보고 대상」 절의 pre-commit 훅 차단 시 `--no-verify` 우회 금지)와 R017의 v2.1.269/271 노트(`.claude/rules/MUST-sync-verification.md`의 「v2.1.269/271 note, original wording」 DETAIL 주석, HTML 주석 안 — 낡은 `.git/config.lock`을 `rm`으로 자체 우회하지 말고 보고)는 git 작업에 한정됩니다. R015의 `.claude/rules/MUST-intent-transparency.md`의 「Destructive Operation Approval Persistence (Generalized)」 절은 allow 규칙으로는 classifier 차단이 풀리지 않으므로 사용자가 `!`로 직접 실행하거나 차단 트리거를 제거해야 한다고 적고, 같은 룰의 「Failed Tool Re-Try Discipline」 절은 사용자가 지정한 도구를 거부 후에도 같은 도구로 재시도하라는 규범이라 방향이 일부 반대이지만, 다른 수단으로 조용히 바꾸지 말라는 같은 방향의 요소도 있습니다(보이는 본문은 "a silent switch needs explicit user confirmation"이고, 같은 절의 DETAIL 주석 두 곳에 "do NOT silently switch"가 있습니다. 「original wording」 주석은 사용자가 지정한 도구, 「intro (full wording)」 주석("do NOT silently switch to a different mechanism")은 사용자가 지정한 도구·형식("User-specified tools/formats")에 한정합니다). R020의 「Diagnostic Hypothesis Verification」 절(`.claude/rules/MUST-completion-verification.md`)은 권한·토큰 오류를 플래그·옵션 변경으로 우회하지 말라고 하지만 진단 가설 검증 맥락의 조항입니다. 룰 문장 스윕(`git grep -n -i classifier 9a095b4c -- .claude/rules CLAUDE.md`와 ``git grep -n -i -E 'route around|circumvent|우회|another path|different mechanism' 9a095b4c -- .claude/rules CLAUDE.md``, HTML 주석 안의 일치 포함)에서 9a095b4c 기준으로 위 조항 외에 일반 auto mode 거부 전반에 대해 "다른 경로로 우회하지 말라"고 규정한 문장은 찾지 못했습니다. 이 정규식은 한국어 "다른 경로"를 잡지 않으며, a9ee9700 기준 R010과 R001에는 "다른 경로"가 든 줄이 있습니다(`git grep -n -F '다른 경로' a9ee9700 -- .claude/rules/MUST-orchestrator-coordination.md .claude/rules/MUST-safety.md` = 5줄, 그중 주석 밖은 R010 598행과 R001 67·179행). 즉 롤백 뒤 그 안내는 플랫폼 메시지에서 빠졌고, 위 해석에 따른 일반 우회 금지 규범은 위 스윕 범위(9a095b4c)의 저장소 룰에서도 확인되지 않았습니다. (288) 절 「권한 · auto mode · rm」은 작성 기기의 사용자 scope `defaultMode`를 `auto`로 관측했습니다(기기별 설정이라 저장소 사실이 아닙니다). 세션의 실제 유효 모드는 프로젝트 설정과의 우선순위에 따라 달라지므로(R010 「Universal bypassPermissions」의 `claude -p` 실측과 원천 목록·우선순위에 따르면, 이 저장소처럼 project(또는 local)에 `bypassPermissions`가 있고 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않으며 user 값이 bypass가 아닐 때 `default`로 귀결하고, 키가 없으면 user 값이 유지되며, managed 범위와 대화형 세션은 [가설]) 이 롤백은 auto mode로 실행되는 세션에 한해 해당합니다.

### 스케줄링

- CHANGELOG 원문: "Reverted the 2.1.290 fix for cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is no longer told, and the session stays asleep"
  (293) 컨테이너 재시작으로 대기 중인 `/loop` wakeup이나 예약 작업이 사라진 cloud 세션이 계속 잠든 상태로 남던 문제에 대한 2.1.290 수정(2.1.290 CHANGELOG: "Fixed cloud sessions staying asleep after a container restart lost a pending `/loop` wakeup or scheduled task; Claude is now told and can schedule it again")이 롤백되어, Claude에게 알리지 않으며 세션은 잠든 채로 남습니다. 대상은 cloud 세션입니다. 관측한 범위(v2.1.290 절의 예약 경로 `git grep`)에서 이 저장소가 `/loop`를 쓰는 경로는 `/fsd`의 선택적 self-paced `/loop` 호출입니다(`.claude/skills/fsd/SKILL.md:16`, `:40`, `:163`). self-paced `/loop`도 예약 wakeup을 기다리는 세션 한정 반복 작업으로 다뤄집니다(2.1.290 CHANGELOG "`/loop` and other recurring session-only scheduled tasks", "background sessions waiting on a scheduled wakeup (`/loop`)"). `claude-native` 스킬의 `/schedule` 안내(`.claude/skills/claude-native/SKILL.md:234`~`:237`)는 클라우드 routine을 만드는 경로이며, routine 실행이 이 항목의 cloud 세션 wakeup 경로를 거치는지는 [가설 — 미관측]입니다. `omcustom-loop` 스킬 문서는 이 절을 작성한 v2.0.2 시점에 SubagentStop prompt 훅을 설명해 배선보다 오래된 상태였으나, v2.0.5(#1857)에서 고쳐져 이제 SubagentStop command 훅을 설명합니다(`.claude/skills/omcustom-loop/SKILL.md:3` "SubagentStop advisory hooks during background agent work (outcome recording, consecutive-completion advisory; no orchestrator-workflow continuation)"; `:13`은 이 훅들이 결과를 기록하고 연속 완료 횟수를 세고 advisory를 낼 뿐 오케스트레이터 워크플로를 이어가지 않으며, "check pending steps" 지시는 v1.1.32에서 prompt 훅에서 빠졌고 남은 failure-gate prompt 훅은 #1631에서 advisory command 훅으로 교체되었다고 적습니다). 이는 v2.1.294 절에 정리한 배선, 즉 SubagentStop 훅 5개(v2.0.8부터 4개 — `subagent-failure-advisor.sh`는 PostToolUseFailure로 이동)가 전부 `command` 타입이라는 관측(`jq -c '[.hooks.SubagentStop[]?.hooks[]?.type]' .claude/settings.json`; #1631 교체, 4a0d1d71 기준 `.claude/hooks/hooks.json:289`의 description)과 일치합니다. 이 스킬 문서는 `/loop`·`ScheduleWakeup`·`CronCreate`를 언급하지 않습니다(`command grep -c -E '/loop|ScheduleWakeup|CronCreate' .claude/skills/omcustom-loop/SKILL.md` 결과 0). `/fsd`를 cloud 세션에서 돌린 흔적은 관측하지 못했으므로 영향이 없을 것으로 봅니다 [가설 — cloud 세션 사용 여부 미관측]. 2.1.290의 다른 `/loop` 관련 수정(compaction 이후 예약 작업 복원 등)은 이 항목으로 롤백되지 않았습니다.

### MCP

- CHANGELOG 원문: "Fixed a memory leak where an HTTP MCP connection kept every request it had sent until it closed"
  (293) HTTP MCP 연결이 닫힐 때까지 보낸 모든 요청을 보관하던 메모리 누수가 수정되었습니다. 이 저장소는 `.mcp.json`을 추적합니다(`git ls-files .mcp.json`=1건). 9a095b4c 기준 추적된 `.mcp.json`의 서버 2개 중 `eraser`는 `type: "http"`, `ontology-rag`는 `stdio`로 설정되어 있었으므로(`git cat-file -p 9a095b4c:.mcp.json`) 설정 기준으로는 HTTP 연결 서버가 있었습니다. 다만 Claude Code 2.1.296 리뷰어 세션과 이 정정 세션에서 `eraser`는 인증 전 도구(`authenticate` 계열)만 보였으므로, 장시간 세션에서 실제로 HTTP MCP 요청이 쌓이는지는 [가설 — 인증 후 `eraser` 사용 세션에서 판정]입니다. R013의 메모리 노트(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 주석 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 (fb0dbb52 기준 :89), 「Context Budget Management」 DETAIL 주석 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (fb0dbb52 기준 :101))와 같은 계열이며 룰 변경은 필요하지 않습니다.

기타 46건 — 이 저장소 비해당(`←` 백그라운드 이동·Esc 처리 등 터미널 UI 동작, Claude in Chrome, `/ultrareview`, Remote Control·cloud 세션 스트리밍, `/model`·`/tui`·`/feedback`·vim 모드·keybindings 등 UI 세부, Windows 전용 수정, claude.ai skill 동기화 주기, `claude purge`·`claude logs`·`claude plugin test`·`claude plugin eval`·Claude apps gateway, mods API(`$.tool.register`), Team·Enterprise 시작 지연, OpenTelemetry·self-hosted runner·`[Claude Tag]`·`[Code Review]` 항목, Bash 편집 diff 안내 문구(다른 프로세스의 쓰기를 포함할 수 있다는 표시) 등 harness 비영향 세부사항이며 이 저장소는 해당 기능을 개발하지 않습니다). 실측: `gh release view v2.1.293 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 56건 중 위 본문 10건을 다뤘으므로 56 − 10 = 46건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 모델·상태줄, 서브에이전트·도구 안내, 컨텍스트·룰 로딩, 스케줄링, MCP 항목은 이 저장소에 해당 구성(`subagentStatusLine`, path-scoped 룰, cloud `/loop` 사용 흔적)이 없거나 기존 룰의 전제와 같은 방향의 플랫폼 수정이며 룰 문안 변경은 불필요합니다. 권한·백그라운드 중 `claude agents` bypass 동의 항목은 R010의 2.1.257 기록과 같은 계열의 플랫폼 수정입니다. 반면 auto mode 거부 메시지 롤백은 기존 룰을 보강하지 않고, 플랫폼이 전하던 "다른 경로로 우회하지 말라"는 취지를 없애는 변경입니다(아래 결정 후보). 중첩 CLAUDE.md(`templates/CLAUDE.md`)는 이 저장소에 있어 293의 로드 수정이 해당하지만, 로드 범위가 넓어지는 플랫폼 수정이므로 룰 변경 사안이 아닙니다.
- 모델 카탈로그 갱신: `claude-haiku-5-5` 행은 이번 변경에서 R006 Tier-2 표(`.claude/rules/MUST-agent-design.md`의 「Tier 2」, fb0dbb52 기준 :50, 현재는 쉼표 목록)와 `guides/multi-model-routing/README.md:36`에 추가되었습니다. 이는 모델 목록 행 추가이며 에이전트 행동 규범을 바꾸는 변경은 아닙니다. 위 첫 항목의 "룰 문안 변경은 불필요"는 이 카탈로그 행을 제외한 규범 문안을 가리킵니다.
- 결정 후보: 일반 auto mode 거부에 대해 "다른 경로로 우회하지 말라"는 범용 규범은 위 룰 문장 스윕에서 관측되지 않았습니다. 이를 룰로 둘지는 행동을 바꾸는 규범 신설이라 R016 절차의 별도 결정 사안이며, CC 지식을 기록하는 이 가이드에서는 제안하지 않고 후보로만 남깁니다.
- 후속 실측 후보는 haiku 에이전트 3개의 `resolvedModel`(Haiku 5.5 여부) 확인입니다. 이 문서의 규범 변경 제안은 없습니다(CC 2.1.293 CHANGELOG 항목 기준).

---

## v2.1.294 (2026-10-08)

> Issue: #1848 — Claude Code v2.1.294 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 2.1.295·2.1.296 CHANGELOG 절에서 `2.1.294` 문자열과 "Revert"를 검색한 결과, 이 릴리즈의 두 항목을 되돌리거나 좁히는 문장은 관측되지 않았습니다. 같은 영역의 후속 항목으로 295 절 "Fixed web searches and `agent` hook evaluations taking much longer at `xhigh` and `max` effort"와 296 절 "Fixed managed-settings `PreToolUse` hooks that deny a tool call with `"continue": false`, and managed `prompt` hooks that block one, refusing the call but not ending the turn"이 있으나 둘 다 롤백이 아닌 별개 수정입니다. 릴리즈 게시 시각은 2026-10-08T05:03:54Z입니다(`gh release view v2.1.294 -R anthropics/claude-code --json publishedAt`).

### prompt · agent 훅 판정

- CHANGELOG 원문: "Fixed `prompt` and `agent` hooks written as instructions (such as "Block commands that...") allowing what they should block"
  (294) 지시문 형태("Block commands that..." 등)로 작성된 `prompt`·`agent` 훅이 막아야 할 대상을 허용하던 결함이 수정되었습니다. 측정한 범위에서 이 저장소가 설정하는 `prompt` 훅은 1개이며 `agent` 타입 훅은 0개입니다(`jq -c '[.hooks[][]?.hooks[]? | .type] | group_by(.) | map({(.[0]):length}) | add' .claude/settings.json templates/.claude/settings.json` 결과 두 파일 모두 v2.0.8 기준 `{"command":64,"prompt":1}`; v2.0.7: 63 → v2.0.8: 64). 그 1개는 PostCompact 이벤트의 컨텍스트 재주입 문안이며(4a0d1d71 기준 `.claude/hooks/hooks.json:381`, `.claude/settings.json`의 `PostCompact` 블록), 무엇을 차단하는 판정 훅이 아닙니다. 스킬·에이전트 frontmatter에는 `hooks:` 블록이 없습니다(`git grep -n -E '^hooks:' -- '.claude/agents/*.md' '.claude/skills/*/SKILL.md'` 결과 0건; 경로를 지정하지 않으면 R006 본문의 frontmatter 예시 줄이 걸립니다). 따라서 이 결함이 이 저장소의 차단 동작에 영향을 주지 않았다고 봅니다. PostCompact `prompt` 훅 문안이 판정 대상 평가를 거치는지는 CHANGELOG가 말하지 않으므로 [가설 — PostCompact prompt 훅의 평가 경로 미실측]입니다.
- CHANGELOG 원문: "Improved how `prompt` hooks on Stop and SubagentStop written as instructions (such as "Carry on if the build is broken") are judged, so Claude is less likely to stop early"
  (294) Stop·SubagentStop의 `prompt` 훅이 지시문 형태로 작성된 경우의 판정이 개선되어 Claude가 일찍 멈출 가능성이 줄었습니다. 이 저장소의 Stop 훅 6개와 SubagentStop 훅 5개(v2.0.8부터 4개 — `subagent-failure-advisor.sh`는 PostToolUseFailure로 이동)는 전부 `command` 타입이며 `prompt` 타입은 없습니다(`jq -c '{stop:[.hooks.Stop[]?.hooks[]?.type], sub:[.hooks.SubagentStop[]?.hooks[]?.type]}' .claude/settings.json`). SubagentStop의 `prompt` 판정 훅은 #1631에서 advisory 전용 command 훅으로 교체되었다고 4a0d1d71 기준 `.claude/hooks/hooks.json:289`의 description이 기록합니다. 이 절을 작성한 v2.0.2 시점에는 `.claude/skills/omcustom-loop/SKILL.md:3`와 `:13`이 여전히 "SubagentStop prompt hook"으로 자동 이어가기를 설명해 배선과 문서가 어긋났습니다(이 문장은 당시 이력이며 현재 파일의 문구가 아닙니다). 이 어긋남은 2.1.294와 무관한 선재 항목이었고, v2.0.5(#1857)에서 스킬 문서가 SubagentStop command 훅 설명으로 고쳐졌습니다(`:3` "outcome recording, consecutive-completion advisory; no orchestrator-workflow continuation"). 따라서 이 개선은 이 저장소가 설정하는 훅(settings.json)에는 적용 대상이 없고, 훗날 Stop·SubagentStop에 `prompt` 훅을 다시 배선하면 그때 적용됩니다. 다만 CC 내장 `/goal` 커맨드(`omcustom:goal` 스킬과는 별개 — 위 :118 참조)는 세션 범위 Stop `prompt` 훅을 등록하므로(CC 2.1.310 바이너리 문자열 `sessionHooksRegistry.add(s,"Stop","",{type:"prompt",prompt:t})`) 그런 세션에서는 저장소 배선과 무관하게 이 개선이 적용될 수 있습니다. [가설 — goal 조건문이 원문의 '지시문 형태'에 해당하는지 미실측]

기타 0건 — 이 저장소 비해당 항목은 없습니다. 실측: `gh release view v2.1.294 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 2건 중 위 본문 2건을 다뤘으므로 2 − 2 = 0건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 훅 설정 변경은 불필요합니다. `agent` 타입 훅은 0개이고, `b95cf76b` 기준 유일한 `prompt` 훅은 PostCompact 재주입용이었고(v2.0.51에서 제거) Stop·SubagentStop은 전부 `command` 훅입니다.
- 룰 변경 제안은 없습니다. `omcustom-loop` 스킬 문서와 hooks.json 배선의 어긋남은 이 절 작성 시점(v2.0.2)에 이 릴리즈의 조치 사항이 아니라 별도 정리 후보로 보고했고, v2.0.5(#1857)에서 정리되었습니다.

---

## v2.1.295 (2026-10-08)

> Issue: #1850 — Claude Code v2.1.295 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 상한 이후 릴리즈는 없으며, 2.1.296 CHANGELOG 절에서 "2.1.295"와 "Revert"를 검색했습니다. 이 릴리즈 항목을 되돌리거나 좁히는 "Revert" 문장은 없었고, "2.1.295"는 한 곳에서만 나타났습니다. 그 문장은 "Fixed a saved Claude apps gateway sign-in being ignored on machines whose managed settings set `forceLoginMethod` to `gateway` with no `forceLoginGatewayUrl` (regression in 2.1.295)"이며, 이 릴리즈의 `forceLoginMethod: "gateway"` 지원(Claude apps gateway) 항목의 회귀 수정으로 이 저장소와 무관합니다. 릴리즈 게시 시각은 2026-10-08T19:48:38Z입니다(`gh release view v2.1.295 -R anthropics/claude-code --json publishedAt`).

### hooks · 훅 실패 처리

- CHANGELOG 원문: "Added `onFailure: "block"` for command and HTTP hooks: a hook that can't start, times out, or exits with an unexpected code blocks the action instead of letting it through"
  (295) `onFailure: "block"` 옵션이 command·HTTP 훅에 추가되어, 훅이 시작하지 못하거나 타임아웃되거나 예상 밖 종료 코드를 내면 동작을 통과시키는 대신 차단할 수 있습니다. 관측한 범위에서 `.claude/settings.json`·`templates/.claude/settings.json`·`.claude/hooks/hooks.json`에는 `onFailure`·`timeout`·`async` 키가 0건이므로(`git grep -c -E '"(onFailure|timeout|async)"' -- .claude/settings.json templates/.claude/settings.json .claude/hooks/hooks.json` 출력 없음, rc=1) 이 세 파일의 훅은 모두 기본 동작을 씁니다. R021은 대부분의 규칙을 advisory-first로 규정하고 그 이유로 "Missing dependencies (jq, etc.) don't break the session"을 듭니다(`.claude/rules/MUST-enforcement-policy.md`의 「Why Advisory-First」 DETAIL 주석 「Why Advisory-First items (lines 78-81) original wording」 (4a0d1d71 기준 :79)). `onFailure: "block"`은 옵트인이므로 기본값이 바뀌지 않으며, 기존 advisory 훅에 일괄 적용하면 R021 정책에 반하므로 적용하지 않습니다. 이 옵션을 R021 Hard Block 계층 훅(`.claude/rules/MUST-enforcement-policy.md`의 「Enforcement Tiers」 DETAIL 주석 「Enforcement Tiers table (lines 17-26) original wording」 (060613cd 기준 :19)의 stage-blocker, dev-server tmux, rule-deletion-guard; v2.0.8부터 dev-server tmux는 advisory로 바뀌어 이 행에서 제외 — #1856)에 쓸지는 별도 결정 사안이며 이번 반영 범위에 넣지 않습니다.
- CHANGELOG 원문: "Fixed an async SessionStart hook's unchanged context being added to the conversation again on every resume"
  (295) 비동기 SessionStart 훅의 변하지 않은 컨텍스트가 resume마다 대화에 다시 추가되던 결함이 수정되었습니다. 관측한 범위에서 4a0d1d71 기준 `.claude/hooks/hooks.json:138`의 `SessionStart` 훅 블록에는 `async` 키가 없으므로(위 `git grep` 0건) 이 결함 조건에 해당하지 않습니다.
- CHANGELOG 원문: "Fixed variables a SessionStart hook writes to `CLAUDE_ENV_FILE` not reaching the Bash tool after an in-app `/resume` or `/branch`"
  (295) SessionStart 훅이 `CLAUDE_ENV_FILE`에 쓴 변수가 인앱 `/resume`·`/branch` 이후 Bash 도구에 전달되지 않던 결함이 수정되었습니다. 관측한 범위에서 `.claude/hooks/`와 `.claude/settings.json`에는 `CLAUDE_ENV_FILE` 참조가 없으므로(`git grep -n CLAUDE_ENV_FILE -- .claude/hooks .claude/settings.json` rc=1) 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed an async hook's JSON output being ignored when it is printed over several lines"
  (295) 여러 줄로 출력된 비동기 훅의 JSON 출력이 무시되던 결함이 수정되었습니다. `async` 훅이 0건이므로(위 `git grep -c` 출력 없음) 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed web searches and `agent` hook evaluations taking much longer at `xhigh` and `max` effort"
  (295) `xhigh`·`max` effort에서 웹 검색과 `agent` 훅 평가가 훨씬 오래 걸리던 문제가 수정되었습니다. 관측한 범위에서 CC가 로드하는 `.claude/settings.json`의 훅 타입은 v2.0.8 기준 `command` 64개(v2.0.7: 63)와 `prompt` 1개(PostCompact, 4a0d1d71 기준 `.claude/hooks/hooks.json:381`가 소스)이며 `agent` 타입은 없으므로(v2.1.294 절의 jq 타입 집계) `agent` 훅 쪽 영향 조건은 관측되지 않았습니다. `.claude/agents/*.md`에서 `effort: xhigh` 또는 `max` 줄은 `git grep -n -E 'effort: *(xhigh|max)' -- '.claude/agents/*.md'` 0건이므로(경로를 지정하지 않으면 `docs/` 계획 문서와 이 가이드·미러가 걸립니다) 에이전트 frontmatter 경로의 영향은 없고, 세션 수준 effort 설정에 따른 웹 검색 영향은 측정하지 않았습니다.

### 서브에이전트 · 팀원 · 백그라운드 작업

- CHANGELOG 원문: "Fixed `CLAUDE_AUTO_BACKGROUND_TASKS` moving a subagent to the background while an edit or shell command waited behind it, which started that call before the subagent finished"
  (295) `CLAUDE_AUTO_BACKGROUND_TASKS`가 서브에이전트를 백그라운드로 옮길 때, 그 뒤에서 편집이나 셸 명령이 대기하고 있으면 서브에이전트가 끝나기 전에 그 호출이 시작되던 결함이 수정되었습니다. 관측한 범위(`git grep -n CLAUDE_AUTO_BACKGROUND_TASKS -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 `CLAUDE_AUTO_BACKGROUND_TASKS` 참조는 규칙 노트의 서술(`.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure (reverse direction)」 (fb0dbb52 기준 :559, 이 가이드의 「규칙 본문에서 이전한 버전 서사」로 이전됨)와 그 `templates/` 미러·`wiki/rules/r020.md` 사본)이며 설정으로 쓰는 곳은 없으므로, 이 환경 변수를 설정한 환경에서만 관련됩니다. R009의 병렬 실행 정책은 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed subagents in their own linked worktree being shown the parent session's git branch, status and recent commits"
  (295) 자신의 linked worktree에서 실행되는 서브에이전트에게 부모 세션의 git 브랜치·상태·최근 커밋이 보이던 결함이 수정되었습니다. 이 저장소는 공유 워크트리의 브랜치 이름이 턴 단위로 바뀔 수 있다고 보고 위임 직전 `git rev-parse --abbrev-ref HEAD` 실측을 요구합니다(R010, `.claude/rules/MUST-orchestrator-coordination.md`의 「사전 실측 리터럴」). 이 수정은 worktree 격리 서브에이전트가 받는 git 컨텍스트만 바로잡으며 이 실측 의무를 바꾸지 않습니다. 관측한 범위(`git grep -n '^isolation:' -- '.claude/agents/*.md'`)에서 에이전트 frontmatter의 `isolation` 값은 `sec-codeql-expert.md:8`의 `sandbox` 한 건이어서 frontmatter로 worktree 격리하는 에이전트는 없습니다. 호출 단위 `isolation: "worktree"` 위임과 `EnterWorktree` 경로는 v2.1.290 절과 같이 [가설]입니다.
- CHANGELOG 원문: "Fixed in-process agent teammates failing their first SendMessage call until they loaded the tool through tool search"
  (295) in-process 에이전트 팀원이 도구 검색으로 `SendMessage`를 로드하기 전에는 첫 `SendMessage` 호출이 실패하던 결함이 수정되었습니다. R018은 `TeamCreate`가 없으면 휴면이며(`.claude/rules/MUST-agent-teams.md`의 「Detection」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (fb0dbb52 기준 :22)의 Detection 행, (fb0dbb52 기준 :36)의 dormant 문장) 멤버의 `SendMessage`는 부재를 전제하지 말고 `ToolSearch`로 먼저 로드를 시도하라고 규정합니다(같은 파일 「멤버 도구 부재 시 대체 규약 (Origin: #1817)」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (fb0dbb52 기준 :492), 「멤버 도구 부재 시 대체 규약」). 이 수정은 그 로드 단계를 생략할 수 있게 하는 방향입니다. 다만 R018은 멤버의 도구 구성이 에이전트 frontmatter와 실행 환경에 좌우된다고 추정하며(「멤버 도구 부재 시 대체 규약 (Origin: #1817)」 DETAIL 주석 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (fb0dbb52 기준 :492)는 이를 추정으로 적고 #1817 "추정 원인 (미검증)"을 인용하며, 실측된 것은 전용 `Glob`/`Grep` 1건), 이 수정이 그 추정을 바꾸지 않으므로 기존 대체 규약은 그대로 둡니다.
- CHANGELOG 원문: "Fixed Claude not being told it can resume background subagents with SendMessage after a session was killed and resumed a second time"
  (295) 세션이 종료된 뒤 두 번째로 resume되었을 때 Claude가 백그라운드 서브에이전트를 `SendMessage`로 재개할 수 있다는 사실을 전달받지 못하던 결함이 수정되었습니다. R018 `SendMessage` resume 관련 노트(`.claude/rules/MUST-agent-teams.md`의 「Member Completion Verification (deterministic ground-truth)」 DETAIL 주석 「SendMessage/Teams reliability and maxTurns version notes (v2.1.222~274), original wording」 (fb0dbb52 기준 :549))가 다루는 같은 계열의 신뢰성 수정입니다. 미완 위임을 실측값과 함께 `SendMessage`로 resume하는 R020 「Verification-Delegation Non-Termination」 절차(`.claude/rules/MUST-completion-verification.md`의 「Verification-Delegation Non-Termination」 DETAIL 주석 「mid-step termination symptom examples」 (fb0dbb52 기준 :120))와 보고 본문이 없을 때 `SendMessage`로 재요청하는 R009 결과 수집 절차(`.claude/rules/MUST-parallel-execution.md`의 「Result Aggregation」 DETAIL 주석 「Result Aggregation sentence (line 368) original wording」 (fb0dbb52 기준 :368))는 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed a background session's `/loop` stopping without notice when its next wakeup came due while the session's process was down; the session now says so and Claude is told"
  (295) 세션의 프로세스가 내려가 있는 동안 백그라운드 세션의 `/loop` 다음 wakeup 시각이 지나면 알림 없이 멈추던 결함이 수정되어, 이제 세션이 그 사실을 알리고 Claude도 전달받습니다. `/fsd`는 self-paced `/loop`를 선택적 구동 수단으로 씁니다(`.claude/skills/fsd/SKILL.md:40`, `:173`). 프로세스가 내려갔다 복구되는 구간의 무음 중단을 이제 세션이 알려주므로, 무인 루프 중단을 관측하면 이 알림 유무를 먼저 확인하는 것이 좋습니다. 이 저장소가 백그라운드 세션에서 `/loop`를 실제로 돌리는지는 관측하지 않았습니다 [가설 — 사용자의 `/fsd` 실행이 백그라운드 세션이면 해당].
- CHANGELOG 원문: "Fixed a stopped scheduled task coming back on resume after a rewind, and a scheduled task being lost on resume after Esc or a rewind following a compaction"
  (295) 되감기(rewind) 뒤 중지된 예약 작업이 resume에서 되살아나던 결함과, 압축(compaction) 뒤 Esc나 되감기를 거친 resume에서 예약 작업이 사라지던 결함이 수정되었습니다. `/fsd`·`/loop` 같은 예약·반복 실행과 R011 세션 연속성에 영향이 있을 수 있는 계열입니다. 관측한 범위에서 `.claude/settings.json`·`.claude/skills/fsd`·`.claude/skills/omcustom-loop`에는 `CronCreate` 예약 작업 설정이 없습니다(`git grep -n CronCreate -- .claude/settings.json .claude/skills/fsd .claude/skills/omcustom-loop` 0건). `CronCreate`는 R002 도구 표(`.claude/rules/MUST-permissions.md`의 「Tool Permission Tiers」 (4a0d1d71 기준 :14)) 외에 `claude-native` 스킬의 예약 실행 안내(`.claude/skills/claude-native/SKILL.md:232`, `:240`)와 `guides/claude-code/13-cli-flags.md:56`~`:62`, 그리고 이들의 `templates/` 미러·위키 사본과 `docs/superpowers/plans/`의 계획 문서 2건에 나오며(`git grep -n CronCreate`, 이 가이드·미러 제외), `claude-native`의 이 경로를 실제로 쓰는지는 [가설 — 미관측]입니다. 또한 self-paced `/loop`도 예약 wakeup을 기다리는 세션 한정 반복 작업으로 다뤄지고(2.1.290 CHANGELOG "`/loop` and other recurring session-only scheduled tasks", "background sessions waiting on a scheduled wakeup (`/loop`)"), `/fsd`는 `/loop`를 선택적으로 호출합니다(`.claude/skills/fsd/SKILL.md:16`, `:40`, `:163`). 따라서 `/fsd`를 `/loop`로 돌리다 compaction 뒤 Esc·rewind를 거쳐 resume하는 경로에는 이 수정이 해당할 수 있습니다 [가설 — 해당 경로의 실제 발생은 미관측].

### 무인 · headless(`-p`) 실행

- CHANGELOG 원문: "Added a line on stderr, when it is a terminal, that says what a `claude -p` run is waiting for when it stays open after its last turn"
  (295) `claude -p` 실행이 마지막 턴 이후에도 열려 있을 때, 터미널이면 stderr에 무엇을 기다리는지 알려주는 줄이 추가되었습니다. `/fsd`는 무인 실행(`claude -p`, 예약 실행)에서 `/goal`·`/loop`를 권장합니다(`.claude/skills/fsd/SKILL.md:173`). 이 줄은 터미널일 때만 출력되므로 파이프·CI의 stdout 파싱에는 영향이 없다고 보지만 stderr 소비자는 측정하지 않았습니다 [가설 — `claude -p` 실행 스크립트가 stderr를 파싱하지 않으면 영향 없음].
- CHANGELOG 원문: "Fixed `claude -p` text output dropping earlier responses when background work started another turn; each turn's response now prints when the turn ends"
  (295) `claude -p` 텍스트 출력이 백그라운드 작업으로 다른 턴이 시작되었을 때 앞선 응답을 빠뜨리던 결함이 수정되어, 이제 각 턴의 응답이 그 턴이 끝날 때 출력됩니다. 이 저장소는 `-p`로 `/fsd`를 돌릴 수 있고(`.claude/skills/fsd/SKILL.md:173`) 서브에이전트 완료 응답에 의존하므로, 구버전의 `-p` 출력 누락을 "에이전트가 응답하지 않음"으로 오진하지 않도록 이 경계를 기억하는 것이 좋습니다. 이 저장소의 `-p` 출력 파서는 관측하지 못했습니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS` to limit how long unattended retry mode (`CLAUDE_CODE_RETRY_WATCHDOG`) waits out 429 and 529 errors"
  (295) 무인 재시도 모드(`CLAUDE_CODE_RETRY_WATCHDOG`)가 429·529 오류를 얼마나 오래 기다리는지 제한하는 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS`가 추가되었습니다. 이 가이드의 (288) 항목이 이미 `CLAUDE_CODE_RETRY_WATCHDOG`를 다루고 있습니다(이 가이드에서 "Fixed unattended sessions (`CLAUDE_CODE_RETRY_WATCHDOG`) retrying for hours" 원문 바로 아래 (288) 항목). 새 환경 변수는 옵트인이며, 관측한 범위(`git grep -n RETRY_WATCHDOG fb0dbb52 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 참조는 룰 노트(`.claude/rules/MUST-agent-teams.md`의 「SendMessage/Teams reliability and maxTurns version notes」 DETAIL 주석 안 `v2.1.260+` 노트와 그 `templates/` 미러·`wiki/rules/r018.md` 사본)뿐이라 이 저장소는 어느 쪽도 설정하지 않습니다. (295) 이 절과 (293) 절이 쓰는 "fb0dbb52 기준" 고정 리비전은 `git -C <저장소> log -1 --format='%h %s' fb0dbb52` 출력 "fb0dbb523 docs(cc-compat): document Claude Code 2.1.290-2.1.296 and correct model/skills facts"의 커밋이며, `git log --format='%h %s' -S'CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS' 500fe0f7 -- guides/claude-code/15-version-compatibility.md`와 `git log --format='%h %s' -S'최대 32개로 제한되고' 500fe0f7 -- guides/claude-code/15-version-compatibility.md`가 각각 이 커밋 하나만 보고하므로 (295)의 두 항목(`CLAUDE_CODE_RETRY_WATCHDOG_MAX_WAIT_MS`, 서브에이전트 `skills` 사전 로드 32개 상한)을 이 가이드에 추가한 커밋이고, `git merge-base --is-ancestor fb0dbb52 500fe0f7`의 종료 코드는 0입니다. (295)

### MCP

- CHANGELOG 원문: "Fixed remote MCP servers in headless and SDK sessions staying disconnected after an outage longer than 15 seconds, or reconnecting in a tight loop to a server that drops each connection right after it connects; repeated drops now back off, up to 30s"
  (295) headless·SDK 세션에서 원격 MCP 서버가 15초보다 긴 장애 뒤 연결이 끊긴 채 남던 결함과, 연결 직후 매번 끊는 서버에 빠르게 반복 재연결하던 결함이 수정되어, 이제 반복 끊김은 최대 30초까지 backoff합니다. 관측한 범위에서 fb0dbb52 기준 `.mcp.json:15-16`에 원격 http 서버(`https://app.eraser.io/api/mcp`)가 있으므로 `-p`·SDK로 이를 쓰는 무인 실행에서는 관련될 수 있습니다. fb0dbb52 기준 `.mcp.json:4`의 다른 서버는 stdio 방식이라 원격 재연결 결함에 해당하지 않습니다.
- CHANGELOG 원문: "Changed MCP tool descriptions the model loads through tool search to be cut at 16,384 characters instead of 2,048"
  (295) 도구 검색으로 로드되는 MCP 도구 설명이 2,048자 대신 16,384자에서 잘리도록 바뀌었습니다. 이는 MCP 서버를 쓰는 세션의 컨텍스트 비용을 늘릴 수 있는 변경입니다. R013의 컨텍스트 예산 임계값은 창 대비 백분율이므로 규칙을 바꾸지 않으며, 설명이 긴 MCP 서버를 쓸 때의 영향은 측정하지 않았습니다 [가설 — `/context`에서 MCP 도구 설명 비중이 2.1.295 전후로 늘었는지 비교하면 판정 가능].

### 스킬 · 에이전트 frontmatter · 권한

- CHANGELOG 원문: "Changed subagents to preload at most 32 skills from the `skills` field, each once; a subagent with the Skill tool can still invoke the rest"
  (295) 서브에이전트가 `skills` 필드에서 미리 로드하는 스킬이 최대 32개로 제한되고 각각 한 번만 로드됩니다. Skill 도구가 있는 서브에이전트는 나머지를 계속 호출할 수 있습니다. 즉 CC는 `skills:`에 나열된 스킬을 서브에이전트에 사전 로드합니다(컨텍스트 비용이 생기고 상한은 32개). 원문의 "can still invoke the rest"는 32개를 넘어 사전 로드되지 않은 나열 스킬을 가리킵니다. 이 필드가 접근 허용 목록이 아니라는 전제는 원문이 아니라 R006의 서술(`.claude/rules/MUST-agent-design.md` 「Note on `skills:` field」의 보이는 문장, fb0dbb52 기준 :199, 현재는 같은 절에 더 짧게 재작성됨)에 근거합니다. 관측한 범위(python3로 `.claude/agents/*.md` frontmatter를 파싱)에서 `skills:`를 선언한 에이전트는 37개이고 항목 수 최대값은 4개(`.claude/agents/fe-vercel-agent.md`)이므로 상한 32에 걸리지 않습니다. R006의 `skills:` 설명은 이번 변경에서 사전 로드 사실을 반영해 정정되었습니다(`.claude/rules/MUST-agent-design.md` 「Note on `skills:` field」의 DETAIL 주석(fb0dbb52 기준 :196~:198)과 보이는 문장(fb0dbb52 기준 :199)).
- CHANGELOG 원문: "Fixed a skill's `allowed-tools` and `effort` being dropped when the Skill tool finished before the response stream ended, which denied the skill's Bash commands in `-p` runs"
  (295) Skill 도구가 응답 스트림이 끝나기 전에 끝나면 스킬의 `allowed-tools`와 `effort`가 버려져 `-p` 실행에서 스킬의 Bash 명령이 거부되던 결함이 수정되었습니다. 관측한 범위에서 `.claude/skills/*/SKILL.md`에 `allowed-tools:` 또는 `effort:` 줄이 합계 21건 있으므로(`git grep -n -E '^allowed-tools:|^effort:' -- '.claude/skills/*/SKILL.md'` 21건; 경로를 지정하지 않으면 다른 파일까지 152건이 걸립니다) 해당 스킬을 `-p`로 호출하는 무인 실행에서 관련될 수 있습니다. 구버전에서 `-p` 중 스킬의 Bash가 거부된 사례를 관측하지는 못했습니다.
- CHANGELOG 원문: "Fixed Bash permission checks for for-loops over glob patterns, improving permission-check accuracy"
  (295) for 반복문이 glob 패턴을 순회하는 Bash 명령의 권한 검사가 수정되어 검사 정확도가 개선되었습니다. 원문은 어느 방향의 오류였는지(과허용·과차단)를 밝히지 않으므로 이 저장소에 대한 영향 방향은 단정하지 않습니다 [가설 — 원문 방향 미확정이므로 영향 방향은 알 수 없음]. `.claude/settings.json:2`의 `permissions` 규칙은 이 수정으로 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed `--tools` and `--restricted` not applying to built-in tools that register after launch, and deprecated tool names reaching tools outside the caller's tool set"
  (295) `--tools`와 `--restricted`가 실행 뒤에 등록되는 내장 도구에는 적용되지 않던 결함과, 폐기된 도구 이름으로 호출자의 도구 집합 밖 도구에 닿던 결함이 수정되었습니다. 이 저장소의 도구 제한 전제는 R010 「Known Limitations (Active Cache)」(`.claude/rules/MUST-orchestrator-coordination.md`의 「Known Limitations (Active Cache)」 (fb0dbb52 기준 :811), 예: `arch-documenter`의 `disallowedTools: [Bash]`)와 R002 ‡(`.claude/rules/MUST-permissions.md`의 「Tool Permission Tiers」 DETAIL 주석 「Tool Permission Tiers original wording」 (fb0dbb52 기준 :18), frontmatter `tools:` 명시가 `--tools` 명시와 같은 효과라는 일반화는 1건 실측에 근거한 추정)에 기대고 있습니다. 원문 문법상 앞 절은 CLI 플래그(`--tools`·`--restricted`)에 관한 것이고, 뒤 절("deprecated tool names reaching tools outside the caller's tool set")은 플래그에 한정되지 않은 호출자의 도구 집합 일반에 관한 것으로 읽힙니다. 이 수정 이전에는 실행 뒤 등록되는 내장 도구를 통해 `--tools`·`--restricted` 제한이 빠질 수 있었습니다. 뒤 절이 frontmatter `tools:`·`disallowedTools:` 제한에도 적용됐다면, 구버전에서 그런 서브에이전트에 특정 도구가 주어지지 않는다는 전제가 늘 성립했다고 볼 수 없습니다 [가설 — 측정하지 않음]. 위임 전 도구 가용성 점검(R010 Agent Capability Pre-Check, `.claude/rules/MUST-orchestrator-coordination.md`의 「Agent Capability Pre-Check」 (fb0dbb52 기준 :742))은 그대로 필요하며 룰 문안 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed forked skills invoked from Workflow subagents delivering their results to the main conversation instead of the invoking agent"
  (295) Workflow 서브에이전트가 호출한 forked skill이 결과를 호출한 에이전트가 아니라 메인 대화로 전달하던 결함이 수정되었습니다. 이 저장소는 `context: fork` 스킬을 쓰며 상한이 12개입니다(R006 「Context Fork Criteria」, `.claude/rules/MUST-agent-design.md`). 원문상 이 결함은 Workflow 서브에이전트가 호출한 경우의 결함입니다. 관측한 범위(`git grep -l -E '^context: *fork' -- '.claude/skills/*/SKILL.md'`)에서 `context: fork` 스킬은 10개(`dag-orchestration`, `de-lead-routing`, `deep-plan`, `dev-lead-routing`, `professor-triage`, `qa-lead-routing`, `roundtable-debate`, `secretary-routing`, `task-decomposition`, `worker-reviewer-pipeline`)이며 R006이 이를 다중 에이전트 오케스트레이션용으로 규정하므로 영향은 제한적이라고 봅니다 [가설 — Workflow 서브에이전트가 fork 스킬을 호출하는 경로가 없으면 해당 없음].

### 환경 · 기타 동작

- CHANGELOG 원문: "Fixed commands and hooks in background sessions inheriting `FORCE_COLOR=3`, which put color escape codes into the output Claude reads"
  (295) 백그라운드 세션의 명령과 훅이 `FORCE_COLOR=3`을 상속해 Claude가 읽는 출력에 색상 이스케이프 코드가 섞이던 결함이 수정되었습니다. 이 저장소의 `.husky/pre-commit`은 `COVERAGE_OUTPUT=` 줄에서 이미 `env -u FORCE_COLOR NO_COLOR=1`로 coverage 출력의 ANSI 오염을 막고 있어(#1437) 이 방어는 그대로 유효하며 제거하지 않습니다. 이 수정은 백그라운드 세션 출력의 색상 코드 오염 원인 하나를 줄이는 방향입니다.

기타 121건 — 이 저장소 비해당(Claude apps gateway 설정·감사·정책, mods·plugin 패널·marketplace·`claude plugin` CLI, 터미널 렌더링·vim 모드·키바인딩·붙여넣기, VSCode·Cloud sessions·Claude Tag·Code Review·self-hosted runner·Desktop 전용 항목, OSC 7501·`/copy` 같은 UI 세부사항, `cat` 같은 Bash 명령 뒤의 파일 읽음 상태 판정·mtime이 바뀌지 않은 변경에 대한 Edit의 전체 읽음 판정 같은 도구 상태 세부, `←`로 백그라운드에 옮긴 self-paced `/loop`의 Esc 중지 등). 실측: `gh release view v2.1.295 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 143건 중 위 본문 22건을 다뤘으므로 143 − 22 = 121건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:

- 이 릴리즈에는 결함 수정·옵트인 기능 외에 기본 동작 변경도 있습니다(도구 검색으로 로드되는 MCP 도구 설명의 16,384자 절단, 서브에이전트 `skills` 사전 로드 상한 32개, 터미널일 때 `claude -p`가 stderr에 쓰는 대기 안내 줄). 이 중 `skills` 사전 로드 항목은 R006 `skills:` 설명의 정정(`.claude/rules/MUST-agent-design.md` 「Note on `skills:` field」, fb0dbb52 기준 :196~:199)으로 이어졌고, 그 밖에는 관측한 범위에서 룰·CLAUDE.md·에이전트·훅 변경이 필요한 항목을 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄).
- `onFailure: "block"`을 R021 Hard Block 계층 훅에 적용할지는 별도 결정 사안으로 이월합니다. 위 `git grep -c` 결과상 세 설정 파일(`.claude/settings.json`, `templates/.claude/settings.json`, `.claude/hooks/hooks.json`)의 훅은 `onFailure`·`timeout`·`async`를 쓰지 않습니다.
- (295) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.296 (2026-10-09)

> Issue: #1851 — Claude Code v2.1.296 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-13)의 최신 릴리즈는 2.1.296입니다(`claude --version`=2.1.296, `npm view @anthropic-ai/claude-code version`=2.1.296). 이 릴리즈가 스코프 상한이므로 이후 릴리즈의 롤백 확인 대상이 없습니다. 릴리즈 게시 시각은 2026-10-09T19:28:59Z입니다(`gh release view v2.1.296 -R anthropics/claude-code --json publishedAt`).

### 훅

- CHANGELOG 원문: "Fixed managed-settings `PreToolUse` hooks that deny a tool call with `"continue": false`, and managed `prompt` hooks that block one, refusing the call but not ending the turn"
  (296) managed settings의 `PreToolUse` 훅이 `"continue": false`로 도구 호출을 거부하는 경우와 managed `prompt` 훅이 호출을 차단하는 경우에, 호출은 거부되지만 턴이 끝나지 않던 결함이 수정되었습니다. 관측한 범위에서 description이 차단 목적을 밝힌 이 저장소의 PreToolUse 훅은 프로젝트 settings에 배선되어 있으며, 종료 코드는 훅마다 다릅니다. 스크립트 훅 `.claude/hooks/scripts/stage-blocker.sh:13`(1ce7232e 기준)과 `.claude/hooks/scripts/rule-deletion-guard.sh`는 `exit 2`를 씁니다(`legacy_check`의 차단 분기들과 분석기 결과 rc 2를 처리하는 분기, 내용 앵커 — 이 스크립트는 줄 번호가 계속 움직입니다. `git grep -n 'exit 2' -- .claude/hooks/scripts/rule-deletion-guard.sh`). description이 차단 목적을 적은 인라인 훅 두 개, 곧 `.claude/settings.json`의 dev-server 훅(v2.0.7 기준 `:52`, description `:56` "Block dev servers outside tmux - ensures you can access logs")과 .md 생성 훅(v2.0.7 기준 `:82`, description `:86` "Block creation of random .md files - keeps docs consolidated")의 명령에는 `exit 1`이 있었습니다(v2.0.8에서 dev-server 훅은 차단하지 않는 advisory로 바뀌어 항상 `exit 0`으로 끝나며, tmux·run_in_background·nohup·`&` 밖에서 포그라운드 dev server가 명령 위치에서 시작될 때만 모델에 `additionalContext`를 전달하고 R021 Hard Block 행에서 빠집니다. .md 생성 훅은 description "Non-blocking notice on new .md/.txt files"의 비차단 알림(`exit 1`)으로 변경; v2.0.7 기준 `git show 060613cd:.claude/settings.json | grep -n 'exit 1'`이 `:52`와 `:82`를 냅니다). `"continue": false`나 `permissionDecision`을 출력하는 곳은 없습니다(`git grep -n -E '"continue": *false|continue: *false|permissionDecision' -- .claude/hooks .claude/settings.json` rc=1). R021의 Conversation Block 계층 훅(`context-budget-advisor.sh`, `stuck-detector.sh`)은 `.claude/settings.json`의 각 훅 항목에서 `continueOnBlock: true`로 배선됩니다. managed settings는 저장소 파일이 아니므로 관측 대상이 아니며, 이 저장소가 배포하는 훅은 관측한 범위에서 프로젝트 settings 훅(`.claude/settings.json`과 `templates/` 미러)이고 플러그인 매니페스트는 없으므로(v2.1.290 절의 `git ls-files`·`find` 0건) 이 수정의 대상이 아니라고 봅니다 [가설 — 사용자 환경의 managed settings 훅 유무는 미관측].
- CHANGELOG 원문: "Fixed PostToolUse hooks in managed settings not applying `updatedMCPToolOutput` in some sessions"
  (296) managed settings의 PostToolUse 훅이 일부 세션에서 `updatedMCPToolOutput`을 적용하지 못하던 결함이 수정되었습니다. 이 저장소의 `playwright-compress` 훅이 `updatedMCPToolOutput`을 씁니다(1ce7232e 기준 `.claude/hooks/scripts/playwright-compress.sh:81`, 배선 `.claude/settings.json`의 `playwright-compress.sh` 훅 항목). 다만 그 훅은 managed가 아니라 프로젝트 settings에 있으므로 이 수정의 대상이 아닙니다. 프로젝트 settings 경로에서 같은 증상이 있었는지는 관측하지 못했습니다 [가설 — 증상이 managed 한정이라는 CHANGELOG 문구를 따르면 영향 없음]. 또한 이 훅은 입력 JSON 전체를 되돌려 주면서 `updatedMCPToolOutput`을 최상위 키로 넣으며(1ce7232e 기준 `.claude/hooks/scripts/playwright-compress.sh:81`의 jq 식), 다른 훅이 쓰는 `hookSpecificOutput` 객체 형태(예: 1ce7232e 기준 `.claude/hooks/scripts/claude-md-reinject.sh:74`)와 다릅니다. CC가 최상위 위치의 이 키를 적용하는지는 실측하지 않았습니다 [가설 — 훅 적용 전후 MCP 도구 결과를 비교하면 판정].
  **후속 실측(CC 2.1.358, 2026-12-31, `claude -p`, haiku, 로컬 MCP 서버)**: 위 가설의 답은 "적용하지 않는다"입니다. PostToolUse 훅 출력의 세 형태를 비교했습니다. ① 최상위 `updatedMCPToolOutput`은 무시되어 원본 결과가 그대로 남습니다. ② `hookSpecificOutput.updatedMCPToolOutput`은 적용됩니다. ③ `hookSpecificOutput.updatedToolOutput`도 적용되며, 공식 문서가 권장하는 형태입니다. 같은 실측에서 MCP 도구의 `tool_response`는 content 블록의 목록으로 왔습니다. v2.0.51까지의 `playwright-compress.sh`는 이 목록을 읽지 못해 Haiku를 호출한 적이 없고 결과를 바꾼 적도 없습니다. v2.0.52에서 목록을 읽고 ③의 형태로 출력하도록 고쳤으며, 기본값은 꺼짐입니다(`OMCUSTOM_PLAYWRIGHT_COMPRESS=1` 또는 `on`일 때만 동작).
- CHANGELOG 원문: "Fixed hook output being altered when it contained text resembling a plugin hint tag"
  (296) 훅 출력에 플러그인 힌트 태그와 비슷한 텍스트가 있으면 출력이 변형되던 결함이 수정되었습니다. 이 저장소의 advisory 훅은 stdout·stderr로 규칙 경고를 전달하므로(R021 Advisory 계층) 이론상 해당될 수 있으나, 관측한 범위에서 저장소에 `plugin hint` 문자열은 0건입니다(`git grep -n 'plugin hint' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1). 훅 출력이 실행 시점에 이런 텍스트를 포함하는지는 관측하지 않았으므로, 영향은 없을 것으로 보되 [가설 — 실제 훅 출력 내용으로 판정]입니다. 다만 v2.0.9(#1885)부터 PreToolUse advisory 훅 6종은 stderr가 아니라 stdout JSON `additionalContext`로만 경고하므로 위 "stdout·stderr" 서술 중 이 6종에 대한 부분은 v2.0.8까지의 상태입니다(상세는 `claude_code.safety_event` OpenTelemetry 이벤트를 다룬 (307) 항목 끝의 v2.0.9 설명). 다른 훅 스크립트 27개는 여전히 `>&2`를 씁니다(`git grep -l '>&2' -- .claude/hooks/scripts | wc -l` = 27).
- CHANGELOG 원문: "Fixed Esc or an interrupt during a `UserPromptSubmit` hook or a mod's `prompt.submit` hook ending headless sessions, clearing the typed prompt, or letting the unchecked prompt through"
  (296) `UserPromptSubmit` 훅이나 mod의 `prompt.submit` 훅이 실행되는 동안의 Esc·인터럽트가 headless 세션을 끝내거나 입력한 프롬프트를 지우거나 검사되지 않은 프롬프트를 통과시키던 결함이 수정되었습니다. 이 저장소는 `UserPromptSubmit` 훅 4개(`user-prompt-preprocessor.sh`, `r007-r008-drift-advisor.sh`, `session-autofix-prompt.sh`, `fail-axis-cause-advisor.sh`)를 배선합니다(`.claude/settings.json`의 `UserPromptSubmit` 블록). 특히 R007/R008 drift advisor와 원인 되묻기 advisor가 이 이벤트에 걸려 있으므로, 구버전의 인터럽트 시 "검사되지 않은 프롬프트 통과"는 advisory 전달 누락의 가능한 경로였습니다 [가설 — 해당 인터럽트 시나리오의 실제 발생은 미관측]. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed SessionStart hooks of a plugin loaded after a headless session starts being skipped when a different plugin with the same name, or another spelling of it, had already run"
  (296) headless 세션 시작 후 로드된 플러그인의 SessionStart 훅이, 같은 이름(또는 다른 표기)의 다른 플러그인이 이미 실행됐다는 이유로 건너뛰어지던 결함이 수정되었습니다. 원문의 대상은 플러그인의 SessionStart 훅이며, 이 저장소의 SessionStart 재주입(R021, `.claude/settings.json`의 `SessionStart` 블록)은 프로젝트 settings 훅이라 원문 대상에 들지 않습니다. 이 저장소가 사용하는 플러그인(superpowers 등)의 훅이 영향을 받았는지는 관측하지 못했습니다 [가설 — 플러그인 SessionStart 훅 발화 로그로 판정].
- CHANGELOG 원문: "Fixed a late-loading plugin's SessionStart hook output reaching the new conversation after `/clear` in headless sessions"
  (296) headless 세션에서 늦게 로드된 플러그인의 SessionStart 훅 출력이 `/clear` 이후의 새 대화에 전달되던 결함이 수정되었습니다. 위 항목과 같은 플러그인 훅 경로의 수정이며, 원문상 프로젝트 SessionStart 훅은 대상이 아닙니다.
- CHANGELOG 원문: "Improved `--debug` output for hooks: command hooks on tool calls, prompts, SessionStart and Stop now log their command, plugin, outcome and duration when they finish, so a slow hook is identifiable"
  (296) `--debug` 출력이 개선되어 도구 호출·프롬프트·SessionStart·Stop의 command 훅이 종료 시 명령, 플러그인, 결과, 소요 시간을 기록하므로 느린 훅을 식별할 수 있습니다. 이 저장소는 v2.0.8 기준 훅 핸들러 65개를 프로젝트 settings에 배선하므로(`jq '[.hooks[][]?.hooks[]?] | length' .claude/settings.json`=65; v2.0.7: 64 → v2.0.8: 65) 훅 지연이나 발화 여부를 진단할 때 쓸 수 있는 새 수단입니다. 훅 진단을 R021의 "배선 확인 ≠ 전달 확인 ≠ 발화 확인 ≠ 로드 확인" 원칙(`.claude/rules/MUST-enforcement-policy.md`의 「Enforcement Tiers」 DETAIL 주석 「교훈 (line 38) original wording」 (4a0d1d71 기준 :38))으로 실측할 때 `--debug` 로그를 증거로 추가할 수 있으나 룰 변경은 필요하지 않습니다.

### 에이전트 · 서브에이전트

- CHANGELOG 원문: "Added `autoCompactWindow` to subagent frontmatter and `--agents` definitions, so a subagent can auto-compact earlier than the main conversation's window"
  (296) 서브에이전트 frontmatter와 `--agents` 정의에 `autoCompactWindow`가 추가되어, 서브에이전트가 메인 대화의 창보다 일찍 auto-compact할 수 있습니다. 관측한 범위에서 `autoCompactWindow`는 이 가이드 밖에서 0건이며(`git grep -n autoCompactWindow -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1) R006 「Optional Frontmatter」 목록(`.claude/rules/MUST-agent-design.md`의 「Optional Frontmatter」 `Key optional fields:` 줄, fb0dbb52 기준 :179)에도 없습니다. 같은 명령 결과상 에이전트 파일 중 이 필드를 쓰는 것이 없으므로 영향 조건이 관측되지 않았고, 긴 작업을 하는 에이전트의 컨텍스트 사용량을 낮추는 선택 수단으로 남습니다(턴 수 한도인 `maxTurns`와는 별개입니다) [가설 — 에이전트에 적용했을 때의 효과는 미실측].
- CHANGELOG 원문: "Improved `--debug` output to name unrecognized frontmatter fields in custom agent files, with a hint for likely typos"
  (296) `--debug` 출력이 커스텀 에이전트 파일의 인식되지 않는 frontmatter 필드를 이름으로 알려 주고, 오타로 보이는 경우 힌트를 제공합니다. 이 저장소의 에이전트 frontmatter는 R006이 선택 필드로 나열한 `limitations`(13개 파일), `domain`(49개 파일), `soul`(1개 파일)을 씁니다(`.claude/agents/arch-documenter.md:5`, `:8`, `.claude/agents/lang-golang-expert.md`; R006 `MUST-agent-design.md`의 「Optional Frontmatter (full yaml block)」 DETAIL 주석, HTML 주석 안). 이 필드들이 CC의 인식 필드인지는 관측하지 못했으므로 `--debug`가 이들을 "unrecognized"로 보고할 수 있습니다 [가설 — `claude --debug`로 에이전트 로드 시 출력 실측으로 판정].
- CHANGELOG 원문: "Fixed resumed subagents being told that the user rejected a tool call that a session shutdown had interrupted"
  (296) 세션 종료로 중단된 도구 호출에 대해, 재개된 서브에이전트가 사용자가 그 호출을 거부했다고 안내받던 결함이 수정되었습니다. 이 저장소는 절단되거나 정체된 서브에이전트를 재개할 때 실측값을 동봉하라고 규정합니다(`.claude/rules/MUST-completion-verification.md`의 「Verification-Delegation Non-Termination」 DETAIL 주석 「mid-step termination symptom examples」 (fb0dbb52 기준 :127)). 구버전에서 재개된 에이전트가 "사용자 거부"로 오인해 작업을 중단했을 가능성이 있으나 [가설 — 해당 세션 미조사] 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` to run every workflow agent on one model while other subagents keep theirs"
  (296) `CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL`이 추가되어 모든 workflow 에이전트를 하나의 모델로 실행하고 다른 서브에이전트는 자기 모델을 유지합니다. 이 저장소는 Workflow 스크립트 규약을 두지만(R023 `.claude/rules/SHOULD-verification-ladder.md`의 「Workflow Prompt & Verifier Ground-Truth」 (fb0dbb52 기준 :302)) 이 env는 `.claude/settings.json`, `templates/.claude/settings.json`, `.claude/settings.local.json`에서 0건으로 설정돼 있지 않습니다(`command grep -c CLAUDE_CODE_WORKFLOW_SUBAGENT_MODEL` 세 파일 모두 0). 설정하지 않으면 동작이 바뀌지 않으며, 설정 시 R006의 Tier-2 핀과 어긋날 수 있어 [가설 — 설정했을 때 에이전트 frontmatter 핀과의 우선순위는 미실측] 사용 전 측정이 필요합니다.

### 권한 · 파일 편집

- CHANGELOG 원문: "Fixed Bash permission checks auto-approving some commands that assign the `BASH_ARGV0` shell variable and then use it; these now prompt for approval"
  (296) `BASH_ARGV0` 셸 변수를 할당한 뒤 사용하는 일부 명령을 Bash 권한 검사가 자동 승인하던 결함이 수정되어, 이제 승인을 요청합니다. 관측한 범위에서 이 가이드와 미러를 제외한 저장소에 `BASH_ARGV0`은 0건이며(`git grep -n BASH_ARGV0 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`) 프로젝트 allow 규칙(`.claude/settings.json`의 `permissions.allow`)은 `Bash(git:*)` 같은 접두 규칙입니다. 위 명령 결과상 이 변수를 쓰는 추적 스크립트가 없으므로 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed Edit and NotebookEdit replacing every non-ASCII character in files that are not valid UTF-8 (Windows-1252, Shift-JIS, GBK); such edits are now refused"
  (296) UTF-8이 아닌 파일(Windows-1252, Shift-JIS, GBK)에서 Edit·NotebookEdit가 모든 non-ASCII 문자를 바꿔 버리던 결함이 수정되어, 이제 그런 편집은 거부됩니다. 이 저장소의 추적된 `*.md`·`*.ts`·`*.sh`·`*.json`·`*.yaml`·`*.yml` 1431개 파일을 UTF-8로 디코드해 측정한 결과(`git ls-files -z -- '*.md' '*.ts' '*.sh' '*.json' '*.yaml' '*.yml'` 목록을 python3로 `decode('utf-8')`) UTF-8이 아닌 파일은 0개였으므로, 이 수정으로 편집이 거부될 대상 파일은 관측되지 않았습니다.

### 컨텍스트 · 비용 · 모델

- CHANGELOG 원문: "Updated `/cost`, the status line, `--max-budget-usd` and the SDK's cost figures to price Sonnet 5.5 cache reads at $0.10 per million tokens (was $0.20)"
  (296) `/cost`, 상태줄, `--max-budget-usd`, SDK의 비용 수치가 Sonnet 5.5 cache read를 100만 토큰당 $0.10(이전 $0.20)으로 계산하도록 갱신되었습니다. R006 Tier-2 표의 `claude-sonnet-5-5` 행(`.claude/rules/MUST-agent-design.md`의 「Tier 2」 표, fb0dbb52 기준 :52; 이후 R006에서 쉼표 목록으로 재작성되어 현재 R006에는 이 가격 문구가 없음)과 `guides/multi-model-routing/README.md:38`의 같은 모델 행은 이전 값 `$0.20`을 적고 있었으나, 이번 변경에서 CC 비용 수치의 $0.10(v2.1.296, 이전 $0.20)으로 함께 정정되었습니다. `claude-opus-5-5`의 `$0.20/Mtok cache reads`(`MUST-agent-design.md`의 「Tier 2」 표 행, 이후 R006에서 제거됨 — fb0dbb52 기준 :56)는 이 항목 대상이 아니며 변경 여부는 관측하지 못했습니다. `guides/claude-code/15-version-compatibility.md`의 2.1.28x 절 원문 인용은 당시 릴리즈 노트의 역사 기록이므로 정정 대상이 아닙니다. 이 저장소의 상태줄은 CC가 상태줄 입력으로 주는 `.cost.total_cost_usd`를 읽고(1ce7232e 기준 `.claude/statusline.sh:102`) 그 값을 `/tmp/.claude-cost-${PPID}` 브리지 파일에 씁니다(같은 기준 `:122`~`:124`). 비용 훅 `cost-cap-advisor.sh`는 이 브리지 파일을 읽으며(`.claude/hooks/scripts/cost-cap-advisor.sh:10`, `:43`, 줄 번호는 1ce7232e 기준), 두 스크립트에 단가 하드코딩은 없습니다(`git grep -n -E '0\.20|0\.10' -- .claude/statusline.sh .claude/hooks/scripts` 출력 없음). 따라서 이 갱신은 두 스크립트에 별도 수정 없이 반영됩니다.
- CHANGELOG 원문: "Fixed token counts for Haiku 5.5 and other models that take only adaptive thinking, which failed behind some gateways and were counted with budget thinking elsewhere"
  (296) Haiku 5.5처럼 adaptive thinking만 받는 모델의 토큰 수 계산이, 일부 gateway 뒤에서는 실패하고 다른 곳에서는 budget thinking으로 계산되던 결함이 수정되었습니다. 원문의 "elsewhere"는 실패하던 일부 gateway 밖, 즉 Anthropic API 직접 사용을 포함한 그 밖의 경로를 뜻하므로, budget thinking으로 계산되던 뒤쪽 결함은 gateway를 쓰지 않는 환경에도 해당합니다. 이 저장소의 haiku 에이전트 3개(`.claude/agents/mgr-supplier.md:4`, `.claude/agents/sys-naggy.md:4`, `.claude/agents/tracker-checkpoint.md:4`)는 Tier-1 별칭 `model: haiku`를 쓰므로, 이들이 Haiku 5.5로 해석되면 구버전의 토큰 수 계산이 부정확했을 수 있습니다 [가설 — 스폰 결과의 `resolvedModel`이 `claude-haiku-5-5`이면 해당, 2.1.293 절과 같은 판정 기준].
- CHANGELOG 원문: "Added an `allow_large` option to the Read tool so Claude can read a text file past the usual size limits in one call when it needs the whole file and the context has room"
  (296) Read 도구에 `allow_large` 옵션이 추가되어, 전체 파일이 필요하고 컨텍스트에 여유가 있을 때 통상 크기 한도를 넘는 텍스트 파일을 한 번에 읽을 수 있습니다. R005는 "필요한 파일만 읽는다"를 지연 로딩 전략으로 규정합니다(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 주석 「Efficiency table (lines 7-11) original wording」 (fb0dbb52 기준 :11)). 이 옵션은 컨텍스트 비용을 키우므로 R013의 예산 임계값(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 주석 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 (fb0dbb52 기준 :87))이 계속 적용됩니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed the default limit on MCP tool descriptions sent up front and on MCP server instructions from 2,048 to 4,096 characters"
  (296) 미리 전달되는 MCP 도구 설명과 MCP 서버 안내문의 기본 한도가 2,048자에서 4,096자로 바뀌었습니다. 이 저장소의 가이드는 2,048자 상한을 280 절에서 기록합니다(이 가이드에서 "Added `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH` to change the 2,048-character cap" 원문과 그 아래 (280) 항목). 그 기록은 당시 사실이며 현재 기본값이 아니므로 읽을 때 참고해야 합니다. `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`는 저장소 settings에 0건으로 설정돼 있지 않아(`command grep -c CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH .claude/settings.json templates/.claude/settings.json .claude/settings.local.json` 모두 0) 저장소 설정 범위에서는 기본값이 적용됩니다. 한도가 두 배가 되어 MCP 서버 안내문이 더 길게 주입되므로 컨텍스트 고정비가 늘 수 있습니다 [가설 — 실제 서버 안내문 길이와 증가분은 미실측].
- CHANGELOG 원문: "Added `CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS` environment variable to set a longer maximum delay for the backoff when retrying an overloaded (529) request"
  (296) 과부하(529) 요청을 재시도할 때 백오프의 최대 지연을 더 길게 정하는 `CLAUDE_CODE_OVERLOADED_RETRY_MAX_DELAY_MS` env가 추가되었습니다. R004의 Retryable 전략은 "최대 3회, 1s·2s·4s 백오프"를 규정하며(`.claude/rules/SHOULD-error-handling.md`의 「Recovery」 DETAIL 주석 「## Recovery original wording」 (fb0dbb52 기준 :25)) 플랫폼 재시도와 별개 층입니다. 이 env는 저장소 settings에 설정되어 있지 않아(`command grep -c OVERLOADED_RETRY_MAX .claude/settings.json templates/.claude/settings.json .claude/settings.local.json` 모두 0) 저장소 설정 범위에서는 동작이 바뀌지 않습니다.

### MCP · headless

- CHANGELOG 원문: "Fixed headless sessions starting a folder's `.mcp.json` or plugin MCP server that was switched off for that folder, after changing directory or reloading plugins"
  (296) headless 세션이 디렉토리 변경이나 플러그인 재로드 후에, 해당 폴더에서 꺼 둔 `.mcp.json` 또는 플러그인 MCP 서버를 시작하던 결함이 수정되었습니다. 9a095b4c 기준 이 저장소는 `.mcp.json`을 추적하며 서버 2개(`ontology-rag`는 stdio, `eraser`는 http)를 두었습니다(`git cat-file -p 9a095b4c:.mcp.json`). `-p`/`/fsd` 무인 실행에서 꺼 둔 서버가 되살아나던 경로가 닫힌 것입니다. 같은 기준에서 프로젝트 scope는 `.claude/settings.json`에서 `enableAllProjectMcpServers: true`, `enabledMcpjsonServers: ["ontology-rag"]`였고 `disabledMcpjsonServers` 키는 없었습니다(`git show 9a095b4c:.claude/settings.json | jq -c '{enableAllProjectMcpServers, enabledMcpjsonServers, disabledMcpjsonServers}'`, 키 부재는 `git show 9a095b4c:.claude/settings.json | jq 'has("disabledMcpjsonServers")'` = `false`, `.claude/settings.local.json`도 `command grep -c disabledMcpjsonServers` 0). 기기별 로컬 승인 상태(사용자 `~/.claude.json` 등)는 관측하지 않았습니다 [가설 — 로컬 scope의 서버 비활성 여부 미관측].
- CHANGELOG 원문: "Fixed `CLAUDE_CODE_RESUME_INTERRUPTED_TURN` re-running a finished turn after a restart when an MCP tool result had ended that turn"
  (296) 재시작 후 MCP 도구 결과가 턴을 끝낸 경우에도 `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`이 이미 끝난 턴을 다시 실행하던 결함이 수정되었습니다. 관측한 범위에서 이 env는 이 가이드 밖에서 0건으로 저장소에 설정돼 있지 않습니다(`git grep -n CLAUDE_CODE_RESUME_INTERRUPTED_TURN -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1, `.claude/settings.local.json`은 `command grep -c` 0). 설정할 경우의 무인 루프 재개 시나리오에만 관련됩니다.
- CHANGELOG 원문: "Fixed secret redaction in shared transcripts and debug logs missing some values that follow a key with no value, including in JSON written inside a shell string"
  (296) 공유 transcript와 debug 로그에서, 값이 없는 키 뒤에 오는 일부 값(셸 문자열 안에 쓰인 JSON 포함)이 마스킹되지 않던 결함이 수정되었습니다. R001은 시크릿 노출을 금지하며(`.claude/rules/MUST-safety.md`의 「Prohibited Actions」 (4a0d1d71 기준 :9)) 이 저장소는 `secret-filter.sh` 훅을 배선합니다(`.claude/settings.json`의 `secret-filter.sh` 훅 항목). 플랫폼 마스킹은 이 훅과 별개의 층이며, 이 수정은 공유·debug 산출물의 방어를 보강합니다. 훅이나 룰 변경은 필요하지 않습니다.

### 백그라운드

- CHANGELOG 원문: "Changed `←`: a turn or `!` command started while the session moves to the background is now stopped instead of finishing out of sight"
  (296) `←`: 세션이 백그라운드로 이동하는 동안 시작된 턴이나 `!` 명령이 이제 보이지 않는 곳에서 끝나지 않고 중지됩니다. R010 「Background Agent Permission Mode (`/bg` flow)」(`.claude/rules/MUST-orchestrator-coordination.md`의 「Background Agent Permission Mode (`/bg` flow)」 (fb0dbb52 기준 :642))는 `/bg`·`←←`로 백그라운드로 가는 에이전트의 permission mode 보존을 다루며 이 항목은 그 서술을 바꾸지 않습니다. 원문의 대상은 "started while the session moves to the background"인 턴이나 `!` 명령입니다. `←`는 대화형 키이므로, 사용자가 `/fsd` 세션을 `←`로 백그라운드로 보내는 도중에 시작된 턴은 중지될 수 있으며, 그 경우 시작한 작업이 중지되었는지 확인하고, 중지되었다면 필요에 따라 다시 실행하는 것이 좋습니다 [가설 — 중지 대상 범위는 원문 외 미실측].

기타 57건 — 이 저장소 비해당(Claude apps gateway(`managed.policies[].code`, `allowedProviders`, `forceLoginMethod`)·`claude self-hosted-runner`·Cloud sessions·`[Claude Tag]`·`[Code Review]` 항목, VSCode 전용 항목, Windows 전용 수정, mods·plugin API(`$.agent.register`, `$.http.fetch`, plugin marketplace·secret) 및 `/plugin` 표시, 터미널 렌더링·복사·toast·fullscreen·transcript 토글·`/diff`·`←` 세부 UI, `--teleport`, claude.ai synced skill·plugin, `claude purge`, OpenTelemetry `git_commit_id`, 번들 dataviz skill, `/code-review` 출력 형식, `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC`, Workflow 스크립트의 깊은 중첩·CRLF 처리 등 harness 비영향 세부사항이며 이 저장소는 해당 기능을 개발하거나 사용하지 않습니다). 실측: `gh release view v2.1.296 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 79건 중 위 본문 22건을 다뤘으므로 79 − 22 = 57건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 훅(managed 훅·플러그인 SessionStart·`--debug`), 에이전트·서브에이전트, 권한·파일 편집, MCP·headless, 백그라운드 항목은 이 저장소에 해당 구성(managed settings, `autoCompactWindow`, 비UTF-8 파일, 관련 env)이 없거나 기존 룰이 이미 다루는 전제를 보강하는 항목이며 룰 문안 변경은 불필요합니다.
- 후속 실측 후보: (1) `claude --debug`로 에이전트 로드 시 `limitations`·`domain`·`soul`·`source`가 unrecognized로 보고되는지 확인합니다. (2) haiku 에이전트 3개의 `resolvedModel`을 확인합니다(2.1.293 절과 같은 후보). (3) `playwright-compress.sh`의 최상위 `updatedMCPToolOutput` 키가 적용되는지 확인합니다. → (3)은 2026-12-31 CC 2.1.358에서 실측했습니다: 적용되지 않습니다(위 `updatedMCPToolOutput` 항목의 후속 실측).
- 모델 카탈로그 셀 정정: Sonnet 5.5 cache read 비용 표기는 이번 변경에서 R006 Tier-2 표(`.claude/rules/MUST-agent-design.md`의 「Tier 2」, fb0dbb52 기준 :52, 현재는 쉼표 목록)와 `guides/multi-model-routing/README.md:38`에 정정되었습니다. 이는 카탈로그 값 정정이며 에이전트 행동 규범을 바꾸는 변경은 아닙니다. 위 첫 항목의 "룰 문안 변경은 불필요"는 이 카탈로그 셀을 제외한 규범 문안을 가리킵니다.
- 이 문서의 규범 변경 제안은 없습니다(CC 2.1.296 CHANGELOG 항목 기준).

---

## v2.1.299 (2026-10-14)

> Issue: #1861 — Claude Code v2.1.299 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 상한 이후 릴리즈 2.1.300~2.1.310의 CHANGELOG 절을 각각 잘라 "2.1.299"와 "Revert"를 검색했습니다. "2.1.299"는 11개 절에서 한 번도 나타나지 않았습니다(절마다 `awk -v v="<버전>" '/^## /{p=($2==v)} p' CHANGELOG.md`로 자른 파일에 `grep -c '2\.1\.299'` = 0). 대소문자를 무시한 "revert"는 2곳에서 나타났으며 둘 다 git의 revert 상태 감지에 관한 문장입니다. 2.1.300의 "Fixed the diff view in Claude Desktop and Remote Control sessions not noticing a conflicted cherry-pick or revert in reftable repositories"와 2.1.301의 "Fixed `/diff` not noticing a conflicted cherry-pick or revert in reftable repositories when one of its git checks timed out or failed"이며, 이 릴리즈 항목을 되돌리거나 좁히는 문장은 관측한 범위에서 찾지 못했습니다. 릴리즈 게시 시각은 2026-10-14T02:49:42Z입니다(`gh release view v2.1.299 -R anthropics/claude-code --json publishedAt`).

### 훅 · 프롬프트 제출 순서

- CHANGELOG 원문: "Changed `UserPromptSubmit` hooks to run before a skill or custom slash command expands, so a hook that blocks the prompt now also stops its embedded shell commands"
  (299) `UserPromptSubmit` 훅이 스킬이나 사용자 정의 슬래시 커맨드가 확장되기 전에 실행되도록 바뀌어, 프롬프트를 차단하는 훅이 이제 그 커맨드에 포함된 셸 명령도 멈춥니다. CC가 로드하는 `.claude/settings.json`의 `UserPromptSubmit` 블록에는 command 훅 4개(`user-prompt-preprocessor.sh`, `r007-r008-drift-advisor.sh`, `session-autofix-prompt.sh`, `fail-axis-cause-advisor.sh`)가 배선되어 있습니다(`jq -c '[(.hooks.PreToolUse | length), ([.hooks.PreToolUse[] | .hooks[]] | length), ([.hooks.UserPromptSubmit[] | .hooks[]] | length)]' .claude/settings.json` = v2.0.8 기준 `[12,15,4]`; v2.0.7: `[11,14,4]`). 이 중 세 스크립트는 `"decision": "block"`을 내보내지 않도록 주석으로 명시합니다(f0ea40b7 기준 `.claude/hooks/scripts/user-prompt-preprocessor.sh:28`, `.claude/hooks/scripts/r007-r008-drift-advisor.sh:454`, `.claude/hooks/scripts/fail-axis-cause-advisor.sh:20`). R021은 이 중 `r007-r008-drift-advisor.sh`와 `fail-axis-cause-advisor.sh`를 Advisory 계층으로 분류합니다(`.claude/rules/MUST-enforcement-policy.md` 「Enforcement Tiers」의 DETAIL 「Enforcement Tiers table (lines 17-26) original wording」 표의 R007/R008 Advisory 행, 519bad41 기준 :23; R020 Advisory 행, 519bad41 기준 :25). 네 스크립트를 세 가지로 조회했습니다(각각 `-- <네 스크립트 경로>`): `git grep -n -i -E 'decision|block'`, `git grep -n -E 'exit [1-9]|"continue"|continue *:|stopReason'`, `git grep -n -E 'exit +"?\$'`. 앞의 두 조회에서 나온 히트는 주석 줄(예: f0ea40b7 기준 `.claude/hooks/scripts/r007-r008-drift-advisor.sh:120`~`:122`, `:454`, `.claude/hooks/scripts/user-prompt-preprocessor.sh:28`, `:97`, `.claude/hooks/scripts/fail-axis-cause-advisor.sh:20`, `:130`)과 `r007-r008-drift-advisor.sh`에서 content block을 다루는 jq 줄(같은 기준 `:278`~`:321`)이었습니다. 셋째 조회는 출력이 없었고(rc=1), `session-autofix-prompt.sh`에서는 세 조회 어디에서도 히트가 나오지 않았습니다. 따라서 관측한 범위(위 세 조회)에서 이 네 훅은 명시적인 차단 출력(`decision`·`continue`·`stopReason` 키)이나 명시적인 차단 종료 코드(`exit 2`)를 내지 않습니다. 다만 세 스크립트는 `set -euo pipefail`로 실행되므로(`.claude/hooks/scripts/fail-axis-cause-advisor.sh:41`, `.claude/hooks/scripts/user-prompt-preprocessor.sh:41`, `.claude/hooks/scripts/r007-r008-drift-advisor.sh:132`; `session-autofix-prompt.sh`에는 `git grep -n -E '^set -'` 히트 없음) 보호되지 않은 명령이 실패하면 그 명령의 종료 코드로 끝날 수 있고, 이 `set -e` 경로는 조회하지 않았습니다. 차단 시 셸 명령도 멈춘다는 변경은 명시적 차단 경로 기준으로 이 훅들에 해당하지 않으며, `set -e` 경로까지 포함한 판정은 [가설 — 각 스크립트에서 보호 없이 실패할 수 있는 명령이 종료 코드 2로 끝날 수 있는지 확인하면 판정 가능]로 남깁니다. 두 스크립트는 훅 입력의 `.prompt`를 읽습니다(`.claude/hooks/scripts/user-prompt-preprocessor.sh:54`, `.claude/hooks/scripts/fail-axis-cause-advisor.sh:54`). 훅이 확장 전에 실행되므로 `/fsd` 같은 스킬 호출에서 `.prompt`가 확장 전 원문을 담을 수 있습니다 [가설 — 2.1.299 전후로 `/<skill>` 프롬프트의 훅 stdin `.prompt`를 캡처해 비교하면 판정 가능]. 스킬 본문의 셸 주입 표기는 ``git grep -c -E '!`' -- '.claude/skills/*/SKILL.md'`` 출력 1줄(`.claude/skills/omcustom-release-notes/SKILL.md:1`)이며, 그 줄("unless `!` breaking marker"가 든 줄, 내용 앵커)은 커밋 메시지의 `!` breaking 표기 설명이라 셸 주입 구문이 아닙니다.
- CHANGELOG 원문: "Changed a skill's own front-matter `UserPromptSubmit` hook to first run on the prompt after the one that invokes the skill"
  (299) 스킬 frontmatter에 선언된 `UserPromptSubmit` 훅이 그 스킬을 호출한 프롬프트가 아니라 그다음 프롬프트에서 처음 실행되도록 바뀌었습니다. 관측한 범위에서 `.claude/skills/*/SKILL.md`에는 `hooks:` frontmatter 줄과 `UserPromptSubmit` 문자열이 나타나지 않으므로(`git grep -n -E '^hooks:' -- '.claude/skills/*/SKILL.md'`와 `git grep -n UserPromptSubmit -- '.claude/skills/*/SKILL.md'` 둘 다 출력 없음) 이 저장소 스킬에는 해당하지 않습니다.
- CHANGELOG 원문: "Fixed plan mode running a write (an MCP tool's, a file's, a shell command's) that a `PreToolUse` hook or a mod's `tool.check` hook allowed"
  (299) `PreToolUse` 훅이나 mod의 `tool.check` 훅이 허용한 쓰기(MCP 도구·파일·셸 명령)를 plan mode가 실행하던 결함이 수정되었습니다. e7541b31 기준 `.claude/settings.json:37`의 `PreToolUse`에는 v2.0.8 기준 matcher 그룹 12개와 훅 명령 15개가 있습니다(위 `jq -c` 출력 `[12,15,4]`의 앞 두 값; v2.0.7: 11개와 14개). 관측한 범위에서 이 훅들은 `permissionDecision`을 출력하지 않으므로(`git grep -n permissionDecision -- .claude/settings.json .claude/hooks templates/.claude/settings.json` rc=1; 추적되지 않은 `bash-cd-advisor.sh`는 `git grep`에 잡히지 않으며 커밋 후에는 `permissionDecision`을 출력하지 않는다고 밝히는 주석 `:30` 1줄이 걸립니다) 훅이 명시적으로 허용하는 경로는 관측되지 않았습니다. 종료 코드 0으로 끝나는 훅이 결함 조건의 "allowed"에 해당했는지는 원문이 밝히지 않습니다 [가설 — 구버전 plan mode에서 exit 0으로 끝나는 `PreToolUse` 훅 뒤의 Write가 실행되는지 재현하면 판정 가능]. 에이전트 frontmatter에서 `plan` permission mode나 `opusplan` 모델은 관측되지 않았습니다(`git grep -n -E '^permissionMode:|^model: *opusplan' -- '.claude/agents/*.md'` 49줄이 모두 `permissionMode: bypassPermissions`). R006 Permission Mode 표는 `plan`을 "Require plan approval"로 설명합니다(`.claude/rules/MUST-agent-design.md`의 Permission Mode 표 행, 이후 R006에서 제거됨 — 4a0d1d71 기준 :382). 사용자가 대화형 세션에서 plan mode를 쓸 때의 영향은 측정하지 않았습니다.

### 서브에이전트 · SendMessage · 백그라운드 알림

- CHANGELOG 원문: "Fixed background subagents in auto mode sometimes sending their final report twice, once as the result and once as a message"
  (299) auto mode의 백그라운드 서브에이전트가 때때로 최종 보고를 결과로 한 번, 메시지로 한 번, 두 번 보내던 결함이 수정되었습니다. R009는 완료 알림에 보고 본문이 없으면 한 턴 기다린 뒤 산출물을 실측하고 `SendMessage`로 재요청하도록 규정합니다(`.claude/rules/MUST-parallel-execution.md` 「Result Aggregation」의 DETAIL 「Result Aggregation sentence (line 368) original wording」, e7541b31 기준 :368). 구버전에서 같은 보고가 두 번 도착하면 별개의 완료나 재요청에 대한 응답으로 오인할 수 있으므로, 보고 횟수가 아니라 산출물 실측으로 완료를 판정하는 R020 원칙을 그대로 적용합니다. 저장소가 추적하는 permission mode 값은 project `.claude/settings.json:23`의 `"defaultMode": "bypassPermissions"`입니다(`git ls-files .claude/settings.local.json` 출력 없음, `git check-ignore -v --no-index .claude/settings.local.json` = `.gitignore:40:.claude/*`). 유지보수자 기기에서는 `jq -r '.permissions.defaultMode // "unset"' ~/.claude/settings.json .claude/settings.json .claude/settings.local.json`의 출력이 `auto`, `bypassPermissions`, `bypassPermissions`로 관측되었으며, user·local 값은 기기 로컬 값입니다. R010은 user `auto`와 project·local `bypassPermissions` 조합이 `claude -p`에서 `default`로 시작한다고 기록하고, 같은 문단에서 대화형 TTY 세션은 2026-09-02 기록("auto mode is active")과 조정되지 않은 `[가설]`로 남깁니다(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, e7541b31 기준 :588). 대화형 세션이 auto mode로 실행되는지는 측정하지 않았습니다 [가설 — 세션의 실제 permission mode 표시로 판정].
- CHANGELOG 원문: "Fixed `SendMessage` not finding a subagent by name after the CLI restarted and resumed the session (names given before the last compaction still need the agent ID)"
  (299) CLI가 재시작되어 세션을 resume한 뒤 `SendMessage`가 이름으로 서브에이전트를 찾지 못하던 결함이 수정되었습니다. 원문 괄호는 이 수정의 예외로, 재시작·resume 뒤에도 마지막 compaction 이전에 붙인 이름은 여전히 agent ID가 필요하다고 적습니다. R018은 이름을 붙인 `Agent` 스폰이 세션의 암묵적 팀의 팀원을 만든다고 기록하고(`.claude/rules/MUST-agent-teams.md` 「Detection」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」, e7541b31 기준 :22), R009는 보고가 빠진 위임을 `SendMessage`로 재요청하도록 규정합니다(`.claude/rules/MUST-parallel-execution.md` 「Result Aggregation」의 DETAIL 「Result Aggregation sentence (line 368) original wording」, e7541b31 기준 :368). 따라서 재시작·resume를 거친 세션에서 마지막 compaction 이전에 붙인 이름의 위임을 이어갈 때는 agent ID로 `SendMessage`를 보내야 합니다. 재시작 없이 compaction(아래 idle compaction 포함)만 거친 세션의 이름 조회는 원문이 다루지 않습니다 [가설 — 재시작 없이 compaction된 세션에서 compaction 이전 이름으로 `SendMessage`를 보내 보면 판정 가능]. 그 경우에도 agent ID 사용을 예방 조치로 권합니다. 이 저장소 위임에서 이름 기반 `SendMessage`를 얼마나 쓰는지는 측정하지 않았습니다.
- CHANGELOG 원문: "Improved background agent notifications: they now say when an agent is only waiting on its own background work, got a message too late for its result, or was stopped by a usage limit"
  (299) 백그라운드 에이전트 알림이 이제 에이전트가 자기 백그라운드 작업을 기다리고 있을 뿐인 경우, 결과에 반영되기에는 늦게 메시지를 받은 경우, 사용량 한도로 멈춘 경우를 알려줍니다. 새 문구는 실측할 대상을 고르는 신호로 쓸 수 있지만 완료 증거는 아닙니다. R018 「Member Completion Verification」(`.claude/rules/MUST-agent-teams.md` 「Member Completion Verification (deterministic ground-truth)」의 제목(e7541b31 기준 :501)과 본문(e7541b31 기준 :503, 「Member Completion Verification (deterministic ground-truth)」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」))과 R009 결과 수집 절차(`.claude/rules/MUST-parallel-execution.md` 「Result Aggregation」의 DETAIL 「Result Aggregation sentence (line 368) original wording」, e7541b31 기준 :368)의 ground-truth 실측 의무는 바뀌지 않습니다.
- CHANGELOG 원문: "Changed agent `tools:` lists to take only the named MCP server's tools; list a server whose name contains `__` as `mcp__<whole name>__*`"
  (299) 에이전트 `tools:` 목록이 이름으로 지정한 MCP 서버의 도구만 받도록 바뀌었고, 이름에 `__`가 들어 있는 서버는 `mcp__<whole name>__*`로 적어야 합니다. 관측한 범위에서 `.claude/agents/*.md`에는 `mcp__` 항목이나 `mcpServers:` 줄이 없으므로(`git grep -n -E 'mcp__|^mcpServers:' -- '.claude/agents/*.md'` 출력 없음) 이 저장소 에이전트 정의에는 해당하지 않습니다.

### 권한 · MCP 규칙 · settings

- CHANGELOG 원문: "Changed MCP allow rules to reach only the server they name: `mcp__a` no longer allows a server named `a__b` or `a_`; write `mcp__<server>__*` with the server's whole normalized name"
  (299) MCP allow 규칙이 이름으로 지정한 서버에만 적용되도록 바뀌어, `mcp__a`가 더 이상 `a__b`나 `a_`라는 서버를 허용하지 않습니다. 관측한 범위(`git grep -n -E 'mcp__|enabledMcpjsonServers|disabledMcpjsonServers|enableAllProjectMcpServers' -- .claude/settings.json templates/.claude/settings.json`)에서 두 설정 파일의 `mcp__` 문자열은 `PostToolUse` 훅의 `"matcher"` 값(`.claude/settings.json`과 `templates/.claude/settings.json`의 `playwright-compress.sh` 훅 항목)이며 permission 규칙이 아닙니다. 유지보수자 기기의 gitignore된 `.claude/settings.local.json`(저장소 추적 대상 아님)에서 관측한 `mcp__`도 훅 `"matcher"` 값이었습니다(`command grep -n -E 'mcp__|McpjsonServers' .claude/settings.local.json`). e7541b31 기준 `.mcp.json`의 서버 이름은 `ontology-rag`(`.mcp.json:3`)와 `eraser`(`.mcp.json:14`)이고(`jq -c '.mcpServers | to_entries | map({name: .key, type: (.value.type // "stdio")})' .mcp.json` 출력 2개 항목) `__`나 끝의 `_`를 포함하지 않습니다. 따라서 이 변경의 영향 조건은 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed deny and ask rules for an MCP server (`mcp__<server>`) not applying when the server's normalized name contains a double underscore"
  (299) 정규화된 서버 이름에 이중 밑줄이 들어 있으면 그 MCP 서버의 deny·ask 규칙(`mcp__<server>`)이 적용되지 않던 결함이 수정되었습니다. 바로 위 항목의 근거대로 관측한 범위의 설정 파일에는 `mcp__` permission 규칙이 없고 `.mcp.json` 서버 이름에 `__`가 없으므로 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed a settings file being ignored when `enabledMcpjsonServers` or `disabledMcpjsonServers` held a single server name (letters, digits, - or _) as a plain string"
  (299) `enabledMcpjsonServers`나 `disabledMcpjsonServers`가 서버 이름 하나를 일반 문자열로 담으면 그 설정 파일이 무시되던 결함이 수정되었습니다. e7541b31 기준 `.claude/settings.json:26`~`:28`의 `enabledMcpjsonServers`는 배열(`["ontology-rag"]`)입니다. 유지보수자 기기의 gitignore된 `.claude/settings.local.json`(`git check-ignore -v --no-index .claude/settings.local.json` = `.gitignore:40:.claude/*`)에서도 이 키가 배열로 시작하는 것을 관측했습니다. `templates/.claude/settings.json`에는 이 키가 나타나지 않습니다(위 `git grep`). 관측한 값이 문자열이 아니므로 결함 조건에 해당하지 않습니다.
- CHANGELOG 원문: "Fixed `claude mcp list`, `claude mcp get` and subagent MCP servers starting a server that a policy check blocks; it is now reported as blocked without being started"
  (299) `claude mcp list`·`claude mcp get`과 서브에이전트 MCP 서버가 정책 검사로 차단된 서버를 시작하던 결함이 수정되어, 이제 시작하지 않고 blocked로 보고합니다. 서브에이전트 소절의 `tools:` 항목에서 실행한 `git grep -n -E 'mcp__|^mcpServers:' -- '.claude/agents/*.md'`(출력 없음)대로 에이전트 frontmatter에 `mcpServers:` 줄이 없으므로 서브에이전트 MCP 서버 경로는 관측되지 않았고, managed 정책 설정은 확인하지 않았습니다.
- CHANGELOG 원문: "Fixed MCP connections over HTTP hanging for 30 seconds and failing when a server never ends the body of its reply to a notification (anthropics/claude-code#99014)"
  (299) 서버가 알림에 대한 응답 본문을 끝내지 않으면 HTTP 기반 MCP 연결이 30초 동안 멈췄다가 실패하던 결함이 수정되었습니다. e7541b31 기준 `.mcp.json:14`~`:16`의 `eraser`는 `"type": "http"` 서버이므로 이 결함 조건에 들어갈 수 있는 연결입니다 [가설 — `eraser` 서버가 알림 응답 본문을 끝내지 않는지는 미관측이며, 2.1.299 미만에서 `eraser` 연결 시 30초 정지 후 실패가 재현되면 판정 가능]. v2.1.295 절의 원격 MCP 재연결 항목도 같은 `eraser` http 서버를 관련 연결로 다뤘습니다. 다만 그 항목의 원문은 headless·SDK 세션의 원격 MCP 서버에 한정되었고, 이번 수정의 원문은 세션 종류를 한정하지 않습니다. `ontology-rag`는 e7541b31 기준 `.mcp.json:4`의 `"type": "stdio"`이므로 HTTP 연결 조건에 해당하지 않습니다.
- CHANGELOG 원문: "Fixed rm prompts on shell `-c` scripts that don't run `rm`. An rm built at run time in a script Claude Code can't read no longer prompts unless `CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT=1`"
  (299) `rm`을 실행하지 않는 셸 `-c` 스크립트에 rm 확인 프롬프트가 뜨던 결함이 수정되었습니다. 또한 Claude Code가 읽을 수 없는 스크립트 안에서 실행 시점에 조립된 rm은 `CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT=1`이 아니면 더 이상 프롬프트를 띄우지 않습니다. R005는 즉석 순회를 `xargs`·배열·`bash -c`로 쓰도록 권하므로(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「zsh word splitting (line 43) original wording」, e7541b31 기준 :43) 앞 절은 이 형태의 불필요한 프롬프트를 줄이는 방향입니다. 뒤 절은 확인 프롬프트 하나를 기본으로 없애는 방향이며, 관측한 범위(`git grep -n STRICT_INLINE_SHELL -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1)에서 이 저장소는 그 환경 변수를 설정하지 않습니다. R006 표에 따르면 `bypassPermissions`는 "Skip all permission prompts"이므로(`.claude/rules/MUST-agent-design.md`의 Permission Mode 표 행, 이후 R006에서 제거됨 — e7541b31 기준 :381) 이 변경은 다른 permission mode로 실행되는 세션에서 관련됩니다. 위 서브에이전트 항목에서 유지보수자 기기로 관측한 조합(user `auto` + project·local `bypassPermissions`)은 R010 기록상 `claude -p`에서 `default`로 시작하므로(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, e7541b31 기준 :588) 그런 기기의 무인 실행에도 관련될 수 있습니다. 이 저장소의 파괴적 명령 방어에는 CC 프롬프트와 별개로 `PreToolUse` Bash 훅(`destructive-git-guard.sh`, `rule-deletion-guard.sh`)도 있지만, 이 훅들이 실행 시점에 조립된 rm을 잡는지는 측정하지 않았습니다 [가설 — 합성 입력으로 두 훅을 재현하면 판정 가능].

### 컨텍스트 · compaction · 상태줄

- CHANGELOG 원문: "Added idle compaction in the terminal: a 200K+ token conversation left idle for about 54 minutes is compacted before its one-hour prompt cache expires, so your next message doesn't reprocess it all"
  (299) 터미널에서 200K 토큰 이상인 대화가 약 54분 동안 유휴 상태로 남으면, 1시간 prompt cache가 만료되기 전에 compact해 다음 메시지가 전체를 다시 처리하지 않도록 하는 idle compaction이 추가되었습니다. compact된 뒤에는 R010 「Session Continuity」의 CLAUDE.md 재독 의무(`.claude/rules/MUST-orchestrator-coordination.md` 「Session Continuity」의 제목(e7541b31 기준 :848)과 본문(e7541b31 기준 :850))와 R021의 `SessionStart` 재주입 경로(`.claude/rules/MUST-enforcement-policy.md` 「Core Policy」의 `[^postcompact]` 각주(e7541b31 기준 :9), `claude-md-reinject.sh`)가 적용됩니다. 위 `SendMessage` 항목의 제한(재시작·resume 뒤 마지막 compaction 이전 이름은 agent ID 필요, 재시작 없는 compaction은 [가설])과 아래 `/reload-skills` 항목도 함께 관련됩니다. R013의 컨텍스트 예산은 사용량 기준입니다(`.claude/rules/SHOULD-ecomode.md` 「Token Guardian Coexistence」의 DETAIL 「## Token Guardian Coexistence — R013 context budget (usage-based) + cc-token-saver Token Guardian (time-based) can run simultaneously. original wording」의 제목 줄, 현재 보이는 제목은 「Token Guardian Coexistence」(e7541b31 기준 :172), 「Token Guardian Coexistence」의 DETAIL 「Token Guardian Coexistence (cc-token-saver)」 주석 본문(e7541b31 기준 :181)). 같은 파일의 DETAIL 주석(「Token Guardian Coexistence」의 DETAIL 「Token Guardian Coexistence (cc-token-saver)」 주석, e7541b31 기준 :174~:182)에 있는 Token Guardian 행은 "1h cache TTL idle detection"을 트리거로 적고 있어(「Token Guardian Coexistence」의 DETAIL 「Token Guardian Coexistence (cc-token-saver)」의 표 행, e7541b31 기준 :179) idle compaction과 같은 유휴 구간을 겨냥합니다 [가설 — cc-token-saver 설치 여부와 실제 동작은 미관측이며, 두 장치가 함께 켜진 환경에서 유휴 구간 동작을 관찰하면 판정 가능]. 원문이 "in the terminal"로 한정하므로 `claude -p` 무인 실행에 적용되는지는 확인하지 않았습니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` to change idle compaction's 200K-token minimum; `"idleCompaction": false` in settings.json turns it off. Both need v2.1.290 or later"
  (299) `CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`로 idle compaction의 200K 토큰 하한을 바꿀 수 있고, settings.json의 `"idleCompaction": false`로 끌 수 있습니다. 원문은 둘 다 v2.1.290 이상이 필요하다고 적습니다. 관측한 범위(`git grep -n -i -E 'idleCompaction|IDLE_COMPACT' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1)에서 이 저장소는 어느 쪽도 설정하지 않으므로 터미널 세션에서는 기본 동작을 따릅니다 [가설 — 기본 활성 여부는 원문의 "turns it off"에서 추론했으며, 200K 토큰을 넘긴 세션을 54분 이상 두어 compaction 발생을 관찰하면 판정 가능].
- CHANGELOG 원문: "Fixed replies cut off at the output token limit ending the turn silently, with no retry or error, after a request fell back to non-streaming mode"
  (299) non-streaming 모드로 폴백한 요청에서 출력 토큰 한도에 걸려 잘린 응답이 재시도나 오류 없이 턴을 조용히 끝내던 결함이 수정되었습니다. R004는 v2.1.246·v2.1.257의 자동 이어감 경계를 기록하고(`.claude/rules/SHOULD-error-handling.md` 「Recovery」의 DETAIL 「## Recovery original wording」, e7541b31 기준 :28; e7541b31 기준 :30), 서브에이전트 중간 종료를 진단할 때 R020 「maxTurns 절단 실증」의 turn 한도를 먼저 확인하도록 안내합니다(「Recovery」의 DETAIL 「## Recovery original wording」, e7541b31 기준 :30). 2.1.299 미만 세션에서 표시 없이 끝난 응답은 turn 한도나 네트워크 절단이 아니라 이 결함이었을 수 있으므로 진단 후보에 포함합니다 [가설 — non-streaming 폴백 여부를 트랜스크립트에서 확인해야 판정 가능].
- CHANGELOG 원문: "Improved `/reload-skills` to say it re-sends the full skill list to Claude, which is how to get skills back after compaction"
  (299) `/reload-skills`가 전체 스킬 목록을 Claude에게 다시 보낸다고 안내하도록 개선되었으며, 원문은 이것이 compaction 뒤 스킬을 되찾는 방법이라고 적습니다. 삽입 전(0a6f0cc2) 기준 이 저장소는 스킬 114개를 추적했습니다(`git ls-tree -r --name-only 0a6f0cc2 .claude/skills | command grep -c '/SKILL.md$'` = 114). R013의 v2.1.261 노트는 `/skill-doctor`를 스킬 컨텍스트 비용 진단 수단으로 기록합니다(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 주석 안 v2.1.261+ 노트, e7541b31 기준 :97). `/reload-skills`는 사용자가 입력하는 슬래시 커맨드이므로, 대화형 세션에서 compaction(위 idle compaction 포함) 뒤 스킬을 찾지 못할 때 복구 수단이 됩니다. 무인 `claude -p` 실행에서 이 커맨드를 쓸 수 있는지는 확인하지 않았습니다. compaction 뒤 이 저장소 세션에서 스킬 목록이 실제로 빠졌는지는 관측하지 않았습니다.
- CHANGELOG 원문: "Fixed `/usage`, the approaching-limit warning (terminal and VS Code) and the status line sometimes showing more than 100% used (anthropics/claude-code#92238)"
  (299) `/usage`, 한도 근접 경고(터미널·VS Code), 상태줄이 때때로 사용량을 100% 넘게 표시하던 결함이 수정되었습니다. R012 상태줄 스크립트는 `rate_limits.five_hour.used_percentage`와 `rate_limits.seven_day.used_percentage`를 읽고(1ce7232e 기준 `.claude/statusline.sh:103`~`:104`) 정수로 바꾼 값을 상한 없이 `RL:${rl_5h_int}%`로 표시합니다(같은 기준 `:350`~`:351`). 원문의 "the status line"이 상태줄 명령에 전달되는 `rate_limits` 값까지 포함한다면, 구버전에서 RL 세그먼트에 나타난 100% 초과 값은 스크립트가 아니라 플랫폼 값에서 왔을 수 있습니다 [가설 — 구버전 상태줄 stdin의 `used_percentage`가 100을 넘었는지 캡처하면 판정 가능].

### 무인 · headless(`-p`) 실행

- CHANGELOG 원문: "Fixed `claude -p` saying nothing when a settings file fails validation: text-output runs now list the file and the invalid entry on stderr"
  (299) 설정 파일이 검증에 실패해도 `claude -p`가 아무것도 알리지 않던 결함이 수정되어, 이제 텍스트 출력 실행은 stderr에 그 파일과 잘못된 항목을 표시합니다. `/fsd`는 `claude -p`·예약 실행 같은 무인 경로를 다루고(`.claude/skills/fsd/SKILL.md:134`, `:173`), R010은 유효 permission mode를 `claude -p` init 값으로 실측한 기록에 기대고 있습니다(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, 4a0d1d71 기준 :588). 이 저장소의 `.claude/settings.json`은 `_comment_defaultMode` 같은 주석용 키를 담고 있습니다(`.claude/settings.json:22`). 2.1.299 이상에서 이 파일이 검증 오류를 내는지는 실행해 보지 않았습니다 [가설 — `claude -p` 텍스트 출력 실행의 stderr를 확인하면 판정 가능].
- CHANGELOG 원문: "Fixed a regression in 2.1.296 where cloud and headless sessions could run an approved tool call twice if a new message arrived as the session resumed after a restart"
  (299) 2.1.296에서 생긴 회귀로, cloud·headless 세션이 재시작 후 resume되는 동안 새 메시지가 도착하면 승인된 도구 호출을 두 번 실행할 수 있던 결함이 수정되었습니다. 영향 구간은 2.1.296 이상 2.1.299 미만이며, 원문의 발생 조건은 재시작, 그 뒤의 resume, resume 도중 새 메시지 도착의 세 가지입니다. `/fsd`를 `claude -p`로 돌리는 경로(`.claude/skills/fsd/SKILL.md:173`)에서 이 구간에 세 조건이 함께 일어났다면 `git commit`·`gh issue create` 같은 비멱등 호출이 중복되었을 수 있으므로, 그 구간의 무인 실행 결과는 중복 커밋·이슈 여부를 실측으로 확인하는 것이 좋습니다 [가설 — 해당 구간에서 세 조건이 함께 발생했는지는 미관측].
- CHANGELOG 원문: "Fixed MCP tool calls in headless and SDK sessions sometimes failing or running twice when a background reconnect closed the connection they were running on"
  (299) headless·SDK 세션에서 백그라운드 재연결이 실행 중인 연결을 닫으면 MCP 도구 호출이 때때로 실패하거나 두 번 실행되던 결함이 수정되었습니다. e7541b31 기준 `.mcp.json`에는 stdio 서버 `ontology-rag`(`:3`~`:4`)와 원격 http 서버 `eraser`(`:14`~`:16`)가 있으며, 이 항목은 v2.1.295 절에서 다룬 원격 MCP 재연결 수정과 같은 계열입니다. 무인 실행에서 `eraser`의 생성 도구가 두 번 실행되면 중복 산출물이 생길 수 있습니다 [가설 — 무인 실행에서 `eraser` 도구 사용은 미관측]. R019는 enrichment 실패 시 조용히 건너뛰도록 규정하므로(`.claude/rules/SHOULD-ontology-rag-routing.md` 「Failure Handling, original wording」의 「Failure Handling」 제목(e7541b31 기준 :39), "MCP server unavailable" 행(e7541b31 기준 :43, 현재 제거됨), "Enrichment failure MUST NOT block" 문장(e7541b31 기준 :48)) `ontology-rag` 호출 실패는 라우팅을 막지 않습니다.

### 예약 작업 · `/loop`

- CHANGELOG 원문: "Fixed scheduled tasks and loops firing again after every turn, or firing early, during the repeated hour when daylight saving time ends"
  (299) 서머타임이 끝나 같은 시각이 반복되는 한 시간 동안 예약 작업과 루프가 매 턴 뒤 다시 발화하거나 일찍 발화하던 결함이 수정되었습니다. 원문은 세션 종류를 한정하지 않습니다. `/fsd`는 self-paced `/loop`를 반복 수단의 하나로 설명하고(`.claude/skills/fsd/SKILL.md:40`), 세션이 무인(`claude -p`, 예약 실행)이라 자기 페이싱이 필요할 때 `/goal`·`/loop` 호출을 권장합니다(`:173`). 따라서 2.1.299 미만에서 서머타임을 적용하는 시간대의 서머타임 종료 구간에 `/loop`로 `/fsd`를 돌린 경우 반복이 매 턴 뒤 다시 발화하거나 일찍 발화했을 수 있습니다 [가설 — 원문의 "loops"가 self-paced `/loop`를 포함하는지와 서머타임 종료 구간의 `/fsd` 실행 사례는 미관측].
- CHANGELOG 원문: "Fixed scheduled tasks being announced for the wrong minute: the scheduling tools now report each job's actual next run time"
  (299) 예약 작업의 공지 시각이 잘못된 분(minute)으로 표시되던 결함이 수정되어, 이제 예약 도구가 각 작업의 실제 다음 실행 시각을 보고합니다. 원문은 세션 종류를 한정하지 않습니다. 관측한 범위(`git grep -n -E 'ScheduleWakeup|CronCreate' -- .claude/skills`)에서 이 저장소 스킬의 예약 도구 언급은 `/fsd`의 `/loop`(ScheduleWakeup) 설명(`.claude/skills/fsd/SKILL.md:163`)과 `claude-native` 스킬 예약 실행 절의 CronCreate 언급(`.claude/skills/claude-native/SKILL.md:232` 절 제목 "### Scheduled (CronCreate)", `:240` "Or via CronCreate MCP tool for programmatic scheduling.")입니다. 그 절의 주 경로는 `/schedule`(`:234`, `:237`)이고 CronCreate MCP 도구는 대안입니다. `/loop`(ScheduleWakeup)나 CronCreate MCP 도구로 예약한 작업은 2.1.299 미만에서 보고된 다음 실행 시각이 실제와 분 단위로 어긋났을 수 있습니다 [가설 — ScheduleWakeup이 원문의 "scheduling tools"에 포함되는지, `/schedule` routine이 이 항목의 대상인지, 두 도구 경로의 실제 사용은 미관측].

### 스킬 로딩 · Read/Write 도구

- CHANGELOG 원문: "Changed skill and command loading: one whose file or folder name has hidden, direction-changing or blank-like characters, `<` or `>` is no longer offered until renamed; such a `name:` is ignored"
  (299) 파일·폴더 이름에 숨김·방향 전환·공백 유사 문자나 `<`·`>`가 들어 있는 스킬과 커맨드는 이름을 바꿀 때까지 제공되지 않고, 그런 `name:`은 무시됩니다. 관측한 범위(python3 `os.walk` 검사)에서 `.claude/skills`와 `templates/.claude/skills` 아래 디렉토리·파일 이름 538개와 각 `SKILL.md`의 `name:` 값 가운데 출력 가능한 ASCII(0x21–0x7E) 밖 문자나 `<`·`>`를 포함한 항목은 0건이었고 `.claude/commands`는 존재하지 않으므로, 이 변경의 영향 조건은 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed Read garbling UTF-16LE files with a byte-order mark, and Write dropping byte-order marks or silently converting Windows-1252, Shift-JIS, GBK or UTF-16BE files to UTF-8 (now refused)"
  (299) BOM이 있는 UTF-16LE 파일을 Read가 깨뜨리던 결함과, Write가 BOM을 빠뜨리거나 Windows-1252·Shift-JIS·GBK·UTF-16BE 파일을 UTF-8로 조용히 변환하던 결함이 수정되었으며, 후자는 이제 거부됩니다. `git ls-files -z`가 나열한 1,578개 경로 중 1개(`docs/plans/refs/latest`)는 심볼릭 링크이므로(`git ls-files -s`의 mode 120000 줄 1개) tracked 일반 파일은 1,577개입니다. python3 검사에서 앞 8,000바이트에 NUL이 없는 tracked 일반 파일 가운데 BOM이 있는 파일과 UTF-8로 디코드되지 않는 파일은 각각 0건이었으므로, 관측한 범위에서 tracked 텍스트 파일 편집에서 Write 거부가 생길 조건은 관측되지 않았습니다. NUL이 있어 바이너리로 분류한 파일(BOM 없는 UTF-16 파일이 섞여 있을 수 있음)은 인코딩 판정에서 제외했습니다.

기타 165건 — 이 저장소 비해당(mods·plugin API와 `claude plugin` eval·test·validate, Claude apps gateway·서드파티 `ANTHROPIC_BASE_URL`·managed settings 전달, Cowork·cloud sessions·Remote Control·self-hosted runner, VSCode·Windows·WSL·Claude Tag·Code Review 전용 항목, 터미널 렌더링·CJK 줄바꿈·붙여넣기·fullscreen UI, sandbox 경로 규칙, worktree·reftable, SDK·IDE·remote-control 세션의 `ScheduleWakeup` 결함, SDK·headless의 auto mode 모델 전환, `/btw`·`/ultrareview`·Artifact 도구·Claude in Chrome, 이미지·PDF·문서 첨부 처리, debug 로그 메모리, description 없이 시작한 팀원의 자격증명 표시, `/usage` 경고·plan mode 안내 줄 같은 안내 문구 등). 실측: `gh release view v2.1.299 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 190건 중 위 본문 25건을 다뤘으므로 190 − 25 = 165건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:

- 관측한 범위에서 이 릴리즈의 기본 동작 변경 중 이 저장소와 맞닿는 것에는 터미널 idle compaction(기본 동작, 위 [가설] 참조), `UserPromptSubmit` 훅의 실행 시점 이동, 실행 시점에 조립된 rm의 확인 프롬프트 제거(`CLAUDE_CODE_STRICT_INLINE_SHELL_RM_PROMPT=1`로 옛 동작 복원)가 있습니다. `idleCompaction`·`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS` 설정 여부는 별도 결정 사안으로 이월합니다.
- 재시작·resume를 거친 세션에서는 마지막 compaction 이전에 붙인 이름 대신 agent ID로 `SendMessage`를 보냅니다. 재시작 없이 compaction만 거친 세션에서도 예방 조치로 agent ID를 씁니다. 대화형 세션에서 compaction 뒤 스킬이 보이지 않으면 `/reload-skills`를 씁니다. 관측한 범위에서 룰·CLAUDE.md·에이전트·훅 파일의 변경을 확정한 항목은 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때 1줄).
- 2.1.296 이상 2.1.299 미만으로 `claude -p` 무인 실행을 했고 그 실행에서 재시작, resume, resume 도중 새 메시지 도착이 함께 일어났다면, 승인된 도구 호출의 중복 실행 회귀가 남긴 중복 커밋·이슈가 있는지 실측으로 확인합니다.
- (299) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.300 (2026-10-14)

> Issue: #1862 — Claude Code v2.1.300 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 2.1.301~2.1.310 CHANGELOG 절을 각각 잘라 `2.1.300` 문자열과 "Revert"(대소문자 무시)를 검색했습니다(`grep -n -i -E '2\.1\.300|revert' section-<버전>.md`). "2.1.300"은 305 절 한 곳에서 나타났으며, 그 문장은 "Self-hosted runner: Fixed a start script that shares only its stdout with the runner or orchestrator failing with `Resource temporarily unavailable` when `TERM` is set (a 2.1.300 regression)"입니다. 이 문장은 이 릴리즈의 self-hosted runner 항목 계열의 회귀 수정이며 이 저장소는 self-hosted runner를 쓰지 않으므로 무관합니다. "revert"는 301 절 "Fixed `/diff` not noticing a conflicted cherry-pick or revert in reftable repositories when one of its git checks timed out or failed" 한 곳에서만 나타났고, 이는 git revert 상태 감지 수정이지 롤백 문장이 아닙니다. 같은 영역의 후속 항목으로 302 절 "Changed prompt and agent hooks so that at most 12 of one event run at a time; the rest wait their turn", 304 절 "Changed tool search to be on by default behind a custom `ANTHROPIC_BASE_URL`; a 400 or 422 from the gateway is retried without it", 305 절 "Fixed every request failing on Vertex, Bedrock and other providers when the endpoint or a gateway rejects tool search, and behind gateways with ToolSearch disallowed or left out of `--tools` (a 2.1.304 regression): Claude Code now retries without it"가 있으나 모두 이 릴리즈 항목을 되돌리는 문장이 아닌 별개 변경입니다. artifact 갱신 영역의 301 절 항목은 아래 「Artifact 도구」 소절에서 다룹니다. 릴리즈 게시 시각은 2026-10-14T18:24:25Z입니다(`gh release view v2.1.300 -R anthropics/claude-code --json publishedAt`).

### 훅

- CHANGELOG 원문: "Fixed SessionEnd hooks sometimes not running when you exit while a background command is still running"
  (300) 백그라운드 명령이 아직 실행 중일 때 종료하면 SessionEnd 훅이 때때로 실행되지 않던 결함이 수정되었습니다. 이 저장소의 두 settings 파일에는 SessionEnd 훅이 배선되어 있지 않습니다(`jq -c '.hooks.SessionEnd // "absent"' .claude/settings.json templates/.claude/settings.json` 결과 두 파일 모두 `"absent"`). R011 Session-End Auto-Save는 사용자 발화("끝", "종료" 등)로 세션 종료를 감지한다고 규정하므로(`.claude/rules/SHOULD-memory-integration.md` 「Session-End Auto-Save」의 DETAIL 「### Trigger original wording」, e7541b31 기준 :445) 이 수정의 직접 대상이 아니라고 봅니다.
- CHANGELOG 원문: "Fixed agent hooks ignoring their `model`: aliases like `haiku` now resolve, a subagent's model no longer overrides it, and an unavailable model falls back to the caller's instead of allowing the action"
  (300) `agent` 훅이 자신의 `model` 설정을 무시하던 결함이 수정되었습니다. 이제 `haiku` 같은 별칭이 해석되고, 서브에이전트의 모델이 훅의 모델을 덮어쓰지 않으며, 사용할 수 없는 모델은 동작을 허용하는 대신 호출자의 모델로 폴백합니다. 이 저장소의 두 settings 파일에서 훅 타입 분포는 `{"command":63,"prompt":1}`이고 `agent` 타입 훅은 0개입니다(`jq -c '[.hooks[][]?.hooks[]? | .type] | group_by(.) | map({(.[0]):length}) | add' .claude/settings.json templates/.claude/settings.json`; `git grep -n -E '"type": *"agent"' -- .claude templates/.claude` rc=1). 따라서 현재 배선에는 적용 대상이 없습니다. 원문의 마지막 절은 구버전에서 사용할 수 없는 모델을 지정한 `agent` 훅이 판정 없이 동작을 허용했다는 뜻이므로, 훗날 `agent` 훅을 차단 용도로 배선한다면 2.1.300 이상을 전제로 해야 한다고 봅니다.
- CHANGELOG 원문: "Changed hooks: `updatedInput` from PreToolUse and PermissionRequest hooks is now validated like Claude's own input: unknown keys are dropped, and input the tool rejects denies the call"
  (300) PreToolUse·PermissionRequest 훅이 돌려주는 `updatedInput`이 이제 Claude 자신의 입력과 같은 방식으로 검증됩니다. 원문은 결과를 두 갈래로 나눕니다. 알 수 없는 키는 버려지고, 도구가 거부하는 입력은 호출 자체를 거부합니다. 키가 버려진 뒤의 처리는 원문이 말하지 않습니다. 남은 입력이 도구 검증을 통과하면 그 키만 빠진 채 진행되고, 필수 키를 오타 내 그 키가 버려지면 남은 입력이 도구 검증에 걸려 거부될 수 있다고 봅니다 [가설 — `updatedInput`이 원래 입력 전체를 대체한다는 전제(원문은 대체인지 병합인지 말하지 않으며, 병합이라면 원래 입력의 필수 키가 남아 거부되지 않을 수 있음)와, 키가 버려진 뒤 호출이 진행되는지 거부되는지를 측정하지 않음]. 이 저장소의 훅은 `updatedInput`을 출력하지 않고 PermissionRequest 훅도 배선하지 않습니다(`git grep -n -E 'updatedInput|PermissionRequest' -- .claude/hooks .claude/settings.json templates/.claude/settings.json` rc=1). 따라서 이 동작 변경은 현재 배선에 영향을 주지 않습니다. 앞으로 입력을 고쳐 쓰는 PreToolUse 훅을 추가한다면 훅 검증 픽스처를 세 경우로 나눠야 합니다. 선택 키를 오타 내면 그 키가 오류 없이 버려져 의도한 수정이 조용히 빠질 수 있고, 필수 키를 오타 내면 위 [가설]의 전체 대체 전제에서 남은 입력이 도구 검증에 걸려 거부될 수 있으며, 도구 스키마에 맞지 않는 값은 호출 거부로 이어집니다.

### 백그라운드 · 프로세스

- CHANGELOG 원문: "Fixed Claude polling a background command's output file or sleeping while it runs"
  (300) 백그라운드 명령이 실행되는 동안 Claude가 그 출력 파일을 폴링하거나 sleep하던 결함이 수정되었습니다. 이 저장소의 릴리즈 대기 지침은 Bash 타임아웃 안의 유한 폴링이나 단일 `gh run watch <run-id> --exit-status`(선택적으로 `run_in_background`)를 무한 수동 폴링 루프보다 우선하라고 적고 있습니다(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 "Wait for runs triggered by the new tag/push" 항목, #1711). 이 수정은 모델 쪽 행동에 관한 것이며 이 지침과 충돌하지 않으므로 지침 변경은 필요하지 않습니다. 구버전 세션 기록에서 백그라운드 명령을 기다리며 출력 파일을 반복 Read한 흔적은 위임 프롬프트 결함이 아니라 이 플랫폼 결함의 산물일 수 있습니다 [가설 — 해당 기간 트랜스크립트에서 반복 Read 패턴과 CC 버전을 대조하지 않음].
- CHANGELOG 원문: "Changed exit to force-kill background commands still running 1.5 seconds after being asked to stop; in fullscreen mode they could previously be left running"
  (300) 종료 시 정지 요청 후 1.5초가 지나도 실행 중인 백그라운드 명령을 강제 종료하도록 바뀌었습니다. 이전에는 fullscreen 모드에서 그런 명령이 남아 있을 수 있었습니다. 이 저장소의 R005는 프로세스를 띄운 스크립트를 정리한 직후 `pgrep -f <패턴> | wc -l`로 잔여 개수를 확인하라고 규정합니다(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「zsh word splitting (line 43) original wording」, e7541b31 기준 :43). 이 변경은 세션 종료 시점의 잔여를 줄이는 방향이지만 세션 도중 정리의 대체 수단은 아니므로 그 확인 절차는 그대로 유지합니다.
- CHANGELOG 원문: "Changed background sessions to resume a carried workflow through the Workflow tool's approval instead of running it from the handoff file"
  (300) 백그라운드 세션이 넘겨받은 workflow를 handoff 파일에서 바로 실행하는 대신 Workflow 도구의 승인을 거쳐 재개하도록 바뀌었습니다. 이 저장소의 두 스킬은 신규 DAG·오케스트레이션 작업에 네이티브 Workflow tool을 우선 쓰라고 권장합니다(`.claude/skills/dag-orchestration/SKILL.md:11`, `.claude/skills/task-decomposition/SKILL.md:11`). 관측한 범위(`git grep -n -i -E 'workflow tool|workflow script|workflow\(' -- .claude/skills`)에서 그 밖의 일치는 CI workflow 스크립트를 다루는 `.claude/skills/pipeline/workflows/auto-dev.yaml`의 "extends to CI workflow scripts" 서술 한 곳이므로, 스킬은 Workflow 도구 사용을 권장하지만 호출 절차나 스크립트를 정의하지는 않습니다. Workflow 스크립트에 대한 규범은 R023 「Workflow Script Sanity Check」(`.claude/rules/SHOULD-verification-ladder.md` 「Workflow Script Sanity Check」 제목(28d00c51 기준 :320), 본문은 「Workflow Script Sanity Check」의 DETAIL 「Workflow Script Sanity Check, original wording」(28d00c51 기준 :322부터))에 있습니다. 무인 백그라운드 실행에서 workflow 재개가 승인 단계에서 멈출 수 있는지는 permission mode에 따라 달라질 것으로 보입니다 [가설 — 백그라운드 세션의 Workflow 승인 프롬프트를 permission mode별로 실측하지 않음].

### headless · resume · 트랜스크립트

- CHANGELOG 원문: "Fixed resuming a headless or Agent SDK session losing the recent messages a compaction had kept, when the compaction followed a reply cut at the output token limit (compactions from this version on)"
  (300) 출력 토큰 한도에서 잘린 응답 뒤에 compaction이 일어난 경우, headless 또는 Agent SDK 세션을 재개하면 compaction이 보존한 최근 메시지가 사라지던 결함이 수정되었습니다. 원문의 괄호("compactions from this version on")대로 이 수정은 2.1.300 이후에 일어난 compaction에만 적용됩니다. 이 저장소의 무인 실행 경로에는 `claude -p`를 쓰는 측정 절차(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, e7541b31 기준 :588)와 리뷰어 호출(`.claude/skills/agora/SKILL.md:18`)이 있습니다. 출력 토큰 한도에서 잘린 응답 뒤에 2.1.300 이전 버전에서 compaction된 headless·Agent SDK 세션을 재개할 때는 여전히 compaction이 보존한 최근 메시지가 빠질 수 있다고 전제합니다.
- CHANGELOG 원문: "Fixed resuming a headless or Agent SDK session losing its compaction summary or bringing back pre-compaction history, when the compaction followed a retried or unfinished reply in the same turn"
  (300) 같은 턴에서 재시도되었거나 끝나지 않은 응답 뒤에 compaction이 일어난 경우, headless 또는 Agent SDK 세션을 재개하면 compaction 요약이 사라지거나 compaction 이전 기록이 되살아나던 결함이 수정되었습니다. R004는 비대화형 세션의 중단 응답 자동 이어감(v2.1.246+)을 기록하고 있으므로(`.claude/rules/SHOULD-error-handling.md` 「Recovery」의 DETAIL 「## Recovery original wording」, e7541b31 기준 :28), 재시도·미완료 응답과 compaction이 겹치는 조합은 무인 루프에서 나타날 수 있습니다 [가설 — 이 저장소 무인 세션에서 해당 조합의 발생 빈도를 측정하지 않음]. 같은 턴의 재시도·미완료 응답 뒤에 compaction된 headless·Agent SDK 세션을 구버전에서 재개했을 때 compaction 요약이 빠졌거나 이미 요약된 이전 기록이 되살아난 것처럼 보였다면 이 결함이 원인 후보입니다.
- CHANGELOG 원문: "Fixed the first transcript entry written after resuming a session being lost when a crash had cut the transcript's last line short"
  (300) 크래시로 트랜스크립트의 마지막 줄이 잘린 상태에서 세션을 재개하면, 재개 후 처음 기록되는 트랜스크립트 항목이 사라지던 결함이 수정되었습니다. 이 저장소에서 `transcript_path`를 언급하는 훅 스크립트는 3개입니다(`git grep -n -l 'transcript_path' -- .claude/hooks` 결과 `r007-r008-drift-advisor.sh`, `session-env-check.sh`, `task-outcome-recorder.sh`; `session-env-check.sh`의 언급은 `:48` 주석 1곳입니다). R020 「Self-Violation Counting Is Also Diagnosis」(`.claude/rules/MUST-completion-verification.md` 「Self-Violation Counting Is Also Diagnosis」 제목, e7541b31 기준 :381)는 위반 계수를 트랜스크립트 파싱으로 하라고 요구하므로, 구버전 크래시 후 재개 세션의 트랜스크립트로 계수할 때는 재개 직후 1건이 누락되었을 수 있음을 함께 적습니다.
- CHANGELOG 원문: "Changed local session transcripts to also record each API request's system prompt, tools and parameters, so a transcript you choose to share can reproduce a request exactly"
  (300) 로컬 세션 트랜스크립트가 각 API 요청의 시스템 프롬프트, 도구, 파라미터도 기록하도록 바뀌었습니다. 유지보수자 기기의 로컬 트랜스크립트 1개로 레코드 형태를 측정했습니다. 대상은 `~/.claude/projects/<프로젝트>/` 바로 아래 `*.jsonl` 중 2026-10-25 측정 세션의 트랜스크립트(`version` 필드 최댓값 2.1.302)이고, 17:22 KST에 계수만 출력하는 스크립트로 측정했습니다. 세션이 진행 중이었으므로 수치는 측정 시점 값입니다. 이 파일에는 `api-request` 52줄, `api-request-blob` 56줄, `api-request-shape` 2줄이 별도 최상위 줄로 기록되어 있었습니다. `version` 최댓값이 2.1.288·2.1.289·2.1.294인 같은 디렉토리 트랜스크립트 5개에는 세 타입이 0줄이었고, 2.1.300·2.1.301 트랜스크립트는 이 디렉토리에 없었습니다. `api-request-blob` 56줄은 모두 `.message.role`을 가졌고(system 41, assistant 11, user 4이며 user 4줄 중 `tool_result` 블록이 없는 줄은 1줄), `isSidechain` 키는 56줄 모두 없었습니다. role이 assistant인 blob 11줄의 content에는 모두 `tool_use` 블록이 있었고 그중 6줄에는 `text` 블록도 있었습니다. 같은 시점 `tail -n 200` 창(isSidechain 필터 후)에서 role이 assistant인 줄 23개 중 4개가 `api-request-blob`이었습니다. `r007-r008-drift-advisor.sh`는 레코드 최상위 `.type`을 보지 않고 `.message.role`로 줄을 고릅니다(`.type?`은 content 블록 판별에만 씁니다). assistant 줄 인덱스 목록 생성(4fef1f8d 기준 `.claude/hooks/scripts/r007-r008-drift-advisor.sh:244`, 이 문장과 다음 두 문장의 줄 번호도 같은 기준)과 그 마지막 원소를 마지막 assistant 줄로 고르는 선택(`:247`), 턴 경계 판정(`:260`~`:263`, content가 문자열이거나 `tool_result` 블록이 없는 user 줄을 경계로 봄), 턴 구성(`:277`)이 그렇고, `:232`의 필터는 `isSidechain`이 없는 줄을 통과시킵니다. 창은 `:351`에서 `tail -n 200`으로 읽고 `:352`에서 그 줄 수를 세어 `:355`에서 `$wlc`로 넘깁니다. `:274`는 창 시작부터 마지막 assistant 줄까지(`:260`의 `range(0; $last + 1)`) 경계가 하나도 없고(`$bi`가 비어 있음) 창이 포화(`$wlc >= 200`)일 때에만 판정을 건너뜁니다. 따라서 blob 줄이 실제 응답 줄과 함께 턴으로 묶여 `tool_use`·announce가 이중 계수되거나, `tool_result`가 없는 user blob이 턴 경계로 잡힐 수 있습니다. 또한 추가된 줄이 실제 경계를 창 밖으로 밀어내 "경계 없음 + 포화" 조건이 더 자주 성립해 판정이 건너뛰어질 수 있습니다(반대로 `tool_result`가 없는 user blob은 창 안에 경계를 더할 수 있습니다) [가설 — 이 경로의 실제 오탐·미탐 발화는 관측되지 않음(not observed); 판정 기준은 2.1.300 이상 트랜스크립트에서 advisory 출력과 blob 줄을 제외한 재계산을 대조하는 것]. 또한 트랜스크립트 파일 크기가 커지므로, 트랜스크립트를 공유하거나 이슈에 첨부할 때 시스템 프롬프트 전문이 포함된다는 점을 확인합니다.

### MCP · 도구 검색

- CHANGELOG 원문: "Fixed automatic tool search (`ENABLE_TOOL_SEARCH=auto`) turning off part-way through a conversation, for example while MCP servers reconnect after a resume"
  (300) 자동 도구 검색(`ENABLE_TOOL_SEARCH=auto`)이 대화 도중, 예를 들어 resume 뒤 MCP 서버가 다시 연결되는 동안 꺼지던 결함이 수정되었습니다. 이 저장소는 `ENABLE_TOOL_SEARCH`를 설정하지 않으며(`git grep -n 'ENABLE_TOOL_SEARCH' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1, `jq -c '.env // {}' .claude/settings.json` = `{}`), 0a6f0cc2 기준 tracked 파일 `.mcp.json`에는 `eraser`·`ontology-rag` 두 서버가 있었습니다(`git show 0a6f0cc2:.mcp.json | jq -c '.mcpServers|keys'`; 이 파일은 `.gitignore:49` 패턴에도 걸리지만 `git ls-files`에 포함되며 기록 시점의 작업트리와 HEAD의 차이는 없었습니다, `git diff --quiet 0a6f0cc2 -- .mcp.json` rc=0 — 이 rc는 기록 시점의 작업트리를 비교한 결과라 지금은 재현되지 않습니다; 재현 가능한 대조인 `git diff --quiet 0a6f0cc2 e7541b31 -- .mcp.json`은 rc=0이어서 이 절을 넣은 커밋도 `.mcp.json`을 바꾸지 않았습니다). R005의 DETAIL 주석(자동 주입되지 않음)은 도구 부재를 결론짓기 전에 `ToolSearch`로 실측하라고 적고 있습니다(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「v2.1.224+ mid-turn MCP tool naming」, e7541b31 기준 :140). 도구 검색 자체는 동작이 관측되었습니다. 2026-10-25 측정 세션(유지보수자 기기, 트랜스크립트 `version` 2.1.302)의 위임 에이전트 컨텍스트에 지연 도구 목록과 `ToolSearch`로 로드하라는 안내가 있었고, R018은 `ToolSearch` 지연 로드 실측을 기록합니다(`.claude/rules/MUST-agent-teams.md` 「멤버 도구 부재 시 대체 규약 (Origin: #1817)」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」, e7541b31 기준 :492). 측정하지 않은 것은 그 도구 검색이 `auto` 모드로 동작하는지 여부입니다. 따라서 구버전에서 resume 뒤 MCP 서버가 다시 연결되는 동안 지연 도구가 지연 처리 없이 노출되던 현상이 있었다면 이 결함의 산물일 수 있습니다 [가설 — 이 저장소 세션의 도구 검색 모드가 `auto`인지 측정하지 않음].
- CHANGELOG 원문: "Fixed Claude not being told about an MCP server's tools and instructions until its next tool call, when the server finished connecting after a compaction"
  (300) compaction 뒤에 연결을 마친 MCP 서버의 도구와 지침이 다음 도구 호출 전까지 Claude에게 알려지지 않던 결함이 수정되었습니다. R019는 `ontology-rag` MCP 서버를 쓸 수 없으면 조용히 건너뛰라고 규정합니다(`.claude/rules/SHOULD-ontology-rag-routing.md` 「Failure Handling, original wording」의 "MCP server unavailable" 행, e7541b31 기준 :43, 현재 제거됨). 구버전 장기 세션에서 compaction 직후 라우팅 enrichment가 건너뛰어졌다면, 서버 부재가 아니라 이 고지 지연이 원인이었을 수 있습니다 [가설 — compaction 직후 `get_agent_for_task` 호출 가능 여부를 측정하지 않음].
- CHANGELOG 원문: "Fixed a conversation failing on every turn with a 400 error when the API rejected an MCP tool's input schema; Claude Code now sends that tool without parameters for the rest of the conversation"
  (300) API가 어떤 MCP 도구의 입력 스키마를 거부하면 대화가 매 턴 400 오류로 실패하던 결함이 수정되었고, 이제 그 도구는 남은 대화 동안 파라미터 없이 전송됩니다. 결과어에 주의해야 합니다. 대화는 계속되지만 해당 MCP 도구는 파라미터 없이 노출되므로 정상 호출이 되지 않을 수 있습니다. R004 「Recovery」의 Retryable 행(`.claude/rules/SHOULD-error-handling.md` 「Recovery」의 DETAIL 「## Recovery original wording」, e7541b31 기준 :25, 3회 backoff 재시도)으로는 이런 매 턴 400이 해소되지 않았을 것이며 [가설 — 구버전에서 재시도 결과를 측정하지 않음], 구버전에서 이 증상은 설정 오류가 아니라 특정 MCP 도구 스키마 거부였을 수 있습니다.
- CHANGELOG 원문: "Fixed Claude searching for deferred tools already loaded earlier in the conversation when a session resumes a history that never listed them"
  (300) 지연 도구를 한 번도 나열하지 않은 기록을 재개한 세션에서, Claude가 대화 앞부분에서 이미 로드한 지연 도구를 다시 검색하던 결함이 수정되었습니다. R018 「멤버 도구 부재 시 대체 규약」은 `SendMessage`를 `ToolSearch`(query "select:SendMessage")로 지연 로드한 실측을 기록합니다(`.claude/rules/MUST-agent-teams.md` 「멤버 도구 부재 시 대체 규약 (Origin: #1817)」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」, e7541b31 기준 :492). 이 수정은 중복 검색 비용을 줄이는 방향이며 `SendMessage` 부재를 전제하기 전에 먼저 로드를 시도하라는 그 규약의 절차를 바꾸지 않습니다.

### 모니터링 (OpenTelemetry)

- CHANGELOG 원문: "Added `cache_creation_5m_tokens` and `cache_creation_1h_tokens` to the OpenTelemetry `api_request` event, splitting cache writes by lifetime"
  (300) OpenTelemetry `api_request` 이벤트에 `cache_creation_5m_tokens`와 `cache_creation_1h_tokens`가 추가되어 캐시 쓰기를 수명별로 나눠 볼 수 있습니다. 이 저장소의 `monitoring-setup` 스킬은 OpenTelemetry console 출력으로 API 요청 이벤트를 포함한 사용 지표를 보여 준다고 설명합니다(`.claude/skills/monitoring-setup/SKILL.md:11`). 스킬 절차 자체는 바뀌지 않으며, 캐시 TTL 관련 비용을 진단할 때 이 두 필드를 근거로 쓸 수 있습니다. 상태줄과 훅은 캐시 쓰기 토큰을 직접 읽지 않습니다(`git grep -n -E 'cache_creation' -- .claude/hooks .claude/statusline.sh` rc=1).

### 도구 동작

- CHANGELOG 원문: "Fixed Claude naming files in the session scratchpad by a bare filename or relative path instead of their full path"
  (300) Claude가 세션 scratchpad의 파일을 전체 경로가 아니라 파일 이름만 또는 상대 경로로 부르던 결함이 수정되었습니다. 이 저장소의 auto-dev 파이프라인은 위임이 만드는 임시 파일을 `$TMPDIR`나 세션 scratchpad 아래의 에이전트별 고유 경로에 두라고 요구합니다(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 implement Rules 중 제약 (h) 항목으로, 주어 줄 "(h) any temporary file the"에서 "(#1722 찐빠 #7)"까지입니다. 행 번호는 같은 파일에 줄이 추가되면 밀리므로 내용으로 찾습니다). 구버전 서브에이전트 보고에서 scratchpad 파일이 이름만으로 언급되었다면 저장소 루트 기준 상대 경로로 오독될 수 있었으므로, 보고된 경로는 `ls`로 실재를 확인한 뒤 사용합니다.

### Artifact 도구

- CHANGELOG 원문: "Improved artifact updates: Claude now applies a small change and republishes the artifact in one call, and makes larger edits and republishes within a single response"
  (300) artifact 갱신 방식이 바뀌어, 작은 변경은 한 번의 호출로 적용해 다시 게시하고 큰 편집은 한 응답 안에서 편집과 재게시를 함께 합니다. 바로 다음 릴리즈인 2.1.301 절에는 "Fixed artifact updates being refused where a PreToolUse hook covers Edit or Write; Claude now edits the file and then republishes instead of changing it in the publish call"이 있습니다. 이 저장소의 PreToolUse 훅 matcher에는 Edit·Write를 덮는 항목이 여럿 있습니다(`jq -c '[.hooks.PreToolUse[]? | .matcher]' .claude/settings.json` 결과에 `"Write|Edit"`, `"Write"`, `"Edit|Write"`, `"Edit"`, `"Write|Edit|Bash"` 포함). 따라서 이 저장소에서 Artifact 도구로 artifact를 갱신한 세션은 2.1.301 수정 이전에 그 거부 조건에 해당했을 수 있습니다. CHANGELOG는 301 항목을 회귀로 표시하지 않으므로, 300의 한 번 호출 갱신 방식이 그 거부를 낳았다는 인과는 [가설 — 2.1.300과 2.1.301에서 같은 PreToolUse 훅 아래 artifact 갱신을 재현해 비교하지 않음]입니다. 관측한 범위(`git grep -n -l -E 'Artifact tool|Artifact\(|action: *"?publish' -- .claude/skills .claude/agents` rc=1)에서 이 저장소의 스킬·에이전트는 Artifact 도구 사용을 정의하지 않습니다.

기타 71건 — 이 저장소 비해당(mods API(`virtualText`, `$.ui.view`, `Text`의 `dir`, `agent.spawn`·`prompt.change`·`prompt.edit`·`prompt.submit` 훅, 핫 리로드 안내), Claude Platform on AWS의 `/advisor`, OpenTelemetry GenAI 속성·`git_commit_id`·`user_prompt` 이벤트, cloud sessions·Cowork·Remote Control·`claude remote-control`·`claude daemon`·self-hosted runner 항목, `claude agents` 화면·`/tasks`·breadcrumb·agents view 입력 처리 같은 UI 세부, `--worktree`·reftable 저장소·plugin `WorktreeCreate`/`WorktreeRemove` 훅, `forceLoginOrgUUID`·`forceLoginGatewayUrl`·`claude gateway`·`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`, `/autocompact` 경고 문구, `claude --help`의 `--restricted` 설명, `/branch`·`claude purge`의 U+2028/U+2029 처리, gzip 요청 압축, 번들 `claude-api`·`plugin-authoring` 스킬, Artifact 도구 진행 표시, Claude 3 모델의 PDF 안내, TLS 검사 프록시 뒤 feature flag, 어두운 ANSI 테마, `/sandbox` 문구, VSCode·Windows·`[Cloud sessions]`·`[Remote Control]`·`[Claude Tag]`·`[Code Review]` 항목). 실측: `gh release view v2.1.300 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 88건 중 위 본문 17건을 다뤘으므로 88 − 17 = 71건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 훅 설정 변경은 필요하지 않습니다. 위 jq·`git grep` 결과상 두 settings 파일에는 SessionEnd 훅과 `agent` 타입 훅이 없고, 훅이 `updatedInput`을 출력하지 않습니다.
- 측정한 트랜스크립트 1개(기기 로컬, 2.1.302)에서는 트랜스크립트 기록 확장으로 생긴 `api-request-blob` 줄이 모두 `.message.role`을 가졌으므로, 그런 줄은 `r007-r008-drift-advisor.sh`의 role 기반 선택(`:244`, `:260`~`:263`, `:277`)에 섞일 수 있습니다. 레코드 형태는 위와 같이 측정했으나 실제 오판 발화는 관측되지 않았으므로 영향은 [가설]로 남기고, advisory 출력과 blob 제외 재계산을 대조한 뒤 판단합니다.
- (300) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.301 (2026-10-15)

> Issue: #1863 — Claude Code v2.1.301 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 상한 이후 릴리즈 2.1.302~2.1.310의 CHANGELOG 절을 각각 잘라 "2.1.301"과 "Revert"를 검색했으며(`awk -v v="<버전>" '/^## /{p=($2==v)} p' CHANGELOG.md`로 자른 절마다 `grep -c -F`), 두 문자열 모두 9개 절에서 0건이었습니다. 따라서 이 릴리즈 항목을 되돌리거나 회귀로 지목하는 문장은 관측한 범위에서 없습니다. 릴리즈 게시 시각은 2026-10-15T19:22:06Z입니다(`gh release view v2.1.301 -R anthropics/claude-code --json publishedAt`).

### 훅

- CHANGELOG 원문: "Fixed artifact updates being refused where a PreToolUse hook covers Edit or Write; Claude now edits the file and then republishes instead of changing it in the publish call"
  (301) Edit나 Write를 대상으로 하는 PreToolUse 훅이 있는 환경에서 artifact 갱신이 거부되던 결함이 수정되어, 이제 Claude가 게시 호출 안에서 파일을 바꾸는 대신 파일을 편집한 뒤 다시 게시합니다. 이 저장소는 matcher에 Edit 또는 Write가 들어간 PreToolUse 항목 5개를 프로젝트 settings에 배선하므로(e7541b31 기준 `.claude/settings.json:45` `Write|Edit`, `:85` `Write`, `:95` `Edit|Write`, `:105` `Edit`, `:115` `Write|Edit|Bash`; `jq -r '.hooks.PreToolUse[].matcher' .claude/settings.json`) 원문의 조건에 해당합니다. 2.1.300 CHANGELOG의 "Improved artifact updates: Claude now applies a small change and republishes the artifact in one call, and makes larger edits and republishes within a single response"가 게시 호출 하나로 바꾸는 경로를 도입한 것으로 읽힙니다. 다만 CHANGELOG는 이 결함을 2.1.300의 회귀로 명시하지 않으므로 두 항목의 인과는 확정하지 않습니다. 이 수정의 원문은 새 동작("Claude now edits the file and then republishes instead of changing it in the publish call")이 PreToolUse 훅 환경에만 적용되는지, 모든 artifact 갱신에 적용되는지 명시하지 않습니다. 이 저장소 세션의 artifact 게시가 실제로 거부됐는지는 관측하지 못했습니다 [가설 — 판정 범위를 우선 2.1.300 세션으로 좁혀, 그 트랜스크립트의 artifact 게시 거부 기록으로 판정. 작성 기기의 이 프로젝트 트랜스크립트 디렉토리에는 `version` 최댓값이 2.1.300·2.1.301인 파일이 없으므로(2026-10-25 17:50 KST, 파일별 `version` 최댓값 계수), 해당 버전 트랜스크립트가 없는 기기에서는 같은 PreToolUse 훅 구성으로 2.1.300과 2.1.301에서 artifact 게시를 재현해 비교].
- CHANGELOG 원문: "Fixed quitting removing a worktree made by a `WorktreeCreate` hook without asking when it may hold unpushed commits"
  (301) `WorktreeCreate` 훅이 만든 worktree를, 푸시되지 않은 커밋이 있을 수 있는데도 종료 시 묻지 않고 제거하던 결함이 수정되었습니다. R006은 이 이벤트를 훅 이벤트 카탈로그에 나열하지만(`.claude/rules/MUST-agent-design.md` 「Hook Event Types」의 DETAIL 주석 「full 34-event-name enumeration」 — 자동 주입되지 않음; e7541b31 기준 :255의 "33 event types supported"는 이후 "34 event types supported"로 고쳐졌고, e7541b31 기준 :257의 보이는 요약 "33개 이벤트 타입"은 이후 R006에서 제거됨), 프로젝트 settings와 templates 미러의 `hooks` 키에는 `WorktreeCreate`가 0건입니다(`jq -r '.hooks|keys[]' <파일> | grep -c WorktreeCreate`를 `.claude/settings.json`과 `templates/.claude/settings.json`에 각각 실행해 둘 다 0). 따라서 이 저장소 설정 범위에서는 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed the permission prompt for a plugin or skill hook's `ask` decision not showing which plugin or skill the hook comes from"
  (301) 플러그인이나 스킬 훅이 `ask` 결정을 낼 때의 권한 프롬프트가 그 훅의 출처 플러그인·스킬을 보여 주지 않던 결함이 수정되었습니다. 관측한 범위에서 이 저장소의 스킬·에이전트 frontmatter에는 `hooks:` 필드가 없고(`git grep -l -E '^hooks:' -- '.claude/skills/*/SKILL.md' '.claude/agents/*.md'` 출력 없음), 프로젝트 훅에서 `permissionDecision`을 출력하는 곳도 없습니다(`git grep -n -E 'permissionDecision' -- .claude/hooks .claude/settings.json` rc=1). 위 두 측정 범위에서 이 저장소가 배포하는 스킬·훅은 이 수정의 대상이 아니며, 사용 중인 외부 플러그인(superpowers 등) 훅이 `ask`를 내는지는 관측하지 않았습니다 [가설 — 플러그인 훅 소스의 `ask` 출력 여부로 판정].

### 스킬 · Workflow

- CHANGELOG 원문: "Fixed skills and commands with very many or very long argument names stalling for seconds when invoked; only the first 64 names, each up to 64 characters, are now filled in"
  (301) 인자 이름이 매우 많거나 긴 스킬·커맨드가 호출 시 수 초간 멈추던 결함이 수정되어, 이제 앞의 64개 이름(각 64자까지)만 채워집니다. 삽입 전(0a6f0cc2) 기준으로 이름 붙은 인자를 선언하는 `arguments:` frontmatter는 이 저장소 스킬에서 0건이었고(`git grep -c -E '^arguments:' 0a6f0cc2 -- '.claude/skills/*/SKILL.md'` 출력 없음), 추적된 SKILL.md 114개 중 50개가 표시용 `argument-hint:`를 썼습니다(`git grep -l -E '^argument-hint:' 0a6f0cc2 -- '.claude/skills/*/SKILL.md' | wc -l`=50, `git ls-tree -r --name-only 0a6f0cc2 .claude/skills | command grep -c '/SKILL.md$'`=114). 따라서 64개 상한에 걸리는 스킬은 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed skills, commands and hooks using very large amounts of memory when their arguments fill many placeholders"
  (301) 인자가 많은 자리표시자를 채울 때 스킬·커맨드·훅이 매우 많은 메모리를 쓰던 결함이 수정되었습니다. 이 저장소에서 자리표시자 후보 문자열(`$ARGUMENTS` 또는 `$<숫자>`)이 있는 스킬 파일은 1개이며(`git grep -l -P '\$ARGUMENTS|\$[0-9]\b' -- '.claude/skills/*/SKILL.md' | wc -l`=1, 2026-10-25 작업 트리 재실측, `.claude/skills/ambiguity-gate/SKILL.md`), 셸 예시 코드 안의 `$N`도 인자 범위 안의 인덱스면 치환되므로 후보에서 제외하지 않습니다(guide 04 「위치 인자 `$N` 치환」 참조). `$ARGUMENTS`를 쓰는 파일도 1개입니다(`git grep -c -P '\$ARGUMENTS' -- '.claude/skills/*/SKILL.md'` 1건, `.claude/skills/ambiguity-gate/SKILL.md`). "많은 자리표시자" 조건에 해당하는 스킬이 있는지는 판정하지 못했습니다 [가설 — 스킬 호출 전후 프로세스 메모리 측정으로 판정].
- CHANGELOG 원문: "Fixed skills no longer being listed to the model after using `/rewind`"
  (301) `/rewind` 사용 후 스킬 목록이 모델에게 더 이상 제공되지 않던 결함이 수정되었습니다. 이 저장소 세션은 추적된 SKILL.md(삽입 전(0a6f0cc2) 기준 114개, `git ls-tree -r --name-only 0a6f0cc2 .claude/skills | command grep -c '/SKILL.md$'`=114)의 라우팅 스킬과 슬래시 커맨드 스킬을 모델이 볼 수 있는 스킬 목록에 의존하므로, 구버전에서 `/rewind` 뒤에 스킬 라우팅이 실패했다면 그 원인이 이 결함일 수 있습니다 [가설 — 2.1.301 미만에서 `/rewind` 직후 Skill 호출 실패 기록으로 판정].
- CHANGELOG 원문: "Fixed workflow agents sometimes skipping their step, and the run still reporting success, after reading the harness note that their task text carries no user authority"
  (301) workflow 에이전트가 자기 작업 텍스트에 사용자 권한이 없다는 하네스 안내문을 읽은 뒤 가끔 단계를 건너뛰고, 실행은 여전히 성공으로 보고되던 결함이 수정되었습니다. R023은 Workflow 스크립트 실행 전 결정론적 점검을 규정하고(`.claude/rules/SHOULD-verification-ladder.md` 「Workflow Script Sanity Check」의 DETAIL 「Workflow Script Sanity Check, original wording」, e7541b31 기준 :322), R020은 "실행함"과 "성공함"을 구분합니다. 원문의 "sometimes"대로 구버전 Workflow 실행의 성공 보고는 각 단계의 실제 수행을 보장하지 않았으므로, 그 산출물은 결정론적 ground-truth로 다시 확인하는 것이 좋습니다. `dag-orchestration`·`task-decomposition` 스킬은 신규 작업에 네이티브 Workflow tool을 권장합니다(`.claude/skills/dag-orchestration/SKILL.md:11`, `.claude/skills/task-decomposition/SKILL.md:11`). 관측한 범위(`git ls-files | grep -i -E 'workflow.*\.(js|mjs)$'` 출력 없음)에서 추적된 Workflow 스크립트 파일은 없습니다. 이름에 workflow가 들어간 `.claude/skills/pipeline/workflows/auto-dev.yaml`은 pipeline 스킬의 YAML 정의이며, 스킬 파일 중 Workflow tool이나 `scriptPath`를 언급하는 것은 위 두 스킬이고 pipeline 스킬은 들어 있지 않습니다(`git grep -n -i -P 'Workflow tool|scriptPath' -- '.claude/skills/*/SKILL.md'`).
- CHANGELOG 원문: "Fixed workflow scripts asking for permission or being refused when read, edited or re-run after a Bash `cd` in the same session"
  (301) 같은 세션에서 Bash `cd` 뒤에 workflow 스크립트를 읽거나 편집하거나 다시 실행할 때 권한을 묻거나 거부되던 결함이 수정되었습니다. R005는 Bash `cd`가 세션 cwd로 남아 상대 경로가 어긋날 수 있다며 지속 `cd`를 금지합니다(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」, e7541b31 기준 :89, #1778, #1767). 이 수정은 workflow 스크립트 경로에 한정되며 다른 스크립트·도구의 상대 경로 문제를 다루지 않으므로, R005의 지속 `cd` 금지는 그대로 유효합니다.

### 도구 동작 · 권한

- CHANGELOG 원문: "Fixed Grep and Glob reporting no matches when the search program failed unexpectedly before returning any results; they now return an error saying the search failed"
  (301) 검색 프로그램이 결과를 내기 전에 예기치 않게 실패했을 때 Grep·Glob이 "일치 없음"으로 보고하던 결함이 수정되어, 이제 검색 실패 오류를 반환합니다. 관측한 범위(`git grep -l -P '^\s*-\s*(Grep|Glob)\s*$|^tools:.*\b(Grep|Glob)\b' -- '.claude/agents/*.md' | wc -l`=50, 에이전트 파일 50개)에서 모든 에이전트 파일이 `tools:`에 Grep 또는 Glob을 명시하며, R002는 이렇게 명시한 `qa-writer` 1건이 전용 `Grep`/`Glob`을 받았다는 실측을 기록하고, 다른 에이전트로의 일반화는 추정으로 둡니다(`.claude/rules/MUST-permissions.md` 「Tool Permission Tiers」의 DETAIL 「Tool Permission Tiers original wording」, e7541b31 기준 :18). 따라서 2.1.301 미만에서 서브에이전트가 보고한 Grep·Glob의 0건 결과는 검색 실패가 위장된 것일 수 있었습니다. R005의 2.1.275 노트(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「v2.1.275/276+ CHANGELOG misc fixes」, e7541b31 기준 :120, DETAIL 주석 — 자동 주입되지 않음)는 재확인 대상을 "대용량 출력 탐색"의 0건 결과로 한정하므로, 이 항목은 그 노트가 이미 덮는 경우가 아닙니다. 같은 재확인 원칙(0건 결과를 `git grep` 등 독립 경로로 다시 확인)을 검색 프로그램 실패 경로로 확장 적용하는 근거로 기록합니다. 보이는 R005 본문은 저장소 전수조사에 `git grep`을 표준으로 둡니다(`.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」, e7541b31 기준 :87).
- CHANGELOG 원문: "Fixed the Read tool reading binary files such as .xlsm, .parquet, .epub and .heic as text"
  (301) Read 도구가 .xlsm, .parquet, .epub, .heic 같은 바이너리 파일을 텍스트로 읽던 결함이 수정되었습니다. 이 저장소에서 이 네 확장자의 추적 파일은 0개이므로(`git ls-files -- '*.xlsm' '*.parquet' '*.epub' '*.heic' | wc -l`=0) 저장소 파일 범위에서는 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed a tool call cut off by a message sent mid-turn during its permission check being reported to the model as rejected by the user"
  (301) 권한 검사 중에 턴 도중 보낸 메시지로 끊긴 도구 호출이 모델에게 "사용자가 거부함"으로 보고되던 결함이 수정되었습니다. R020은 비파괴 맥락에서 인터럽트 직후 직전 요청을 "취소"로 단정하지 말라고 규정하며(`.claude/rules/MUST-completion-verification.md` 「Interrupt ≠ Prior-Request Cancellation」, e7541b31 기준 :307, 적용 범위는 "비파괴 한정" 문장(e7541b31 기준 :293)이고 파괴적 작업은 Safety Carve-Out(e7541b31 기준 :299)이 정지를 우선합니다), R015는 사용자 지정 도구가 실패해도 같은 도구를 재시도하라고 규정합니다(`.claude/rules/MUST-intent-transparency.md` 「Failed Tool Re-Try Discipline」의 DETAIL 「Failed Tool Re-Try Discipline original wording」, e7541b31 기준 :87). 구버전에서 모델이 받은 "사용자 거부" 신호는 실제 거부가 아니라 턴 도중 메시지에 의한 절단이었을 수 있으므로, 그 신호를 근거로 작업을 포기하거나 다른 도구로 바꾼 사례는 재해석 대상입니다 [가설 — 해당 세션 트랜스크립트에서 거부 직전 사용자 메시지 유무로 판정].

### 컨텍스트 · 모델 · headless

- CHANGELOG 원문: "Added `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS` so unattended retry mode (`CLAUDE_CODE_RETRY_WATCHDOG`) ends a request at a usage limit that resets too far away instead of waiting"
  (301) 무인 재시도 모드(`CLAUDE_CODE_RETRY_WATCHDOG`)가 너무 먼 시점에 초기화되는 사용량 한도에서 기다리지 않고 요청을 끝내도록 하는 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS`가 추가되었습니다. 이 저장소는 무인 `claude -p` 실행에서 `/fsd`를 쓸 수 있다고 안내하지만(`.claude/skills/fsd/SKILL.md:173`), `RETRY_WATCHDOG` 계열 env는 추적되는 프로젝트 settings와 templates 미러에서 0건입니다(`grep -c RETRY_WATCHDOG .claude/settings.json templates/.claude/settings.json` 모두 0). 새 env도 이 가이드 밖의 추적 파일에서 0건이므로(`git grep -n RETRY_WATCHDOG_MAX -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1) 저장소 설정 범위에서는 동작이 바뀌지 않습니다. 작성 기기의 `.claude/settings.local.json`은 추적되지 않는 gitignore 대상이므로(`git ls-files -- .claude/settings.local.json` 출력 없음, `git check-ignore -v --no-index .claude/settings.local.json` = `.gitignore:40:.claude/*`) 저장소 근거에서 뺐으며, 그 파일에서도 0건이었던 것은 로컬 관측일 뿐입니다.
- CHANGELOG 원문: "Fixed the `fable` (and `best`) model alias erroring on the Anthropic API when the newest Fable model is not available to your organization: Claude Code now retries once on the previous Fable model"
  (301) 조직에서 최신 Fable 모델을 쓸 수 없을 때 `fable`(및 `best`) 별칭이 Anthropic API에서 오류를 내던 결함이 수정되어, 이제 이전 Fable 모델로 한 번 재시도합니다. R006은 `fable`을 Agent 도구 `model` 파라미터의 Tier-3 값으로 둡니다(`.claude/rules/MUST-agent-design.md`의 「Tier 3」 "The Agent tool's `model` parameter accepts ONLY `sonnet` | `opus` | `haiku` | `fable`" 문장, e7541b31 기준 :70; 현재는 같은 문장이 "Accepts ONLY …"로 재작성됨). 에이전트 frontmatter에서 Fable을 지정한 파일은 관측한 범위에서 0개입니다(`git grep -n -E '^model: *(claude-)?fable' -- '.claude/agents/*.md'` rc=1). 이 수정 이후 `model: "fable"` 스폰은 오류 대신 이전 Fable 모델로 실행될 수 있으므로, 실행 모델이 중요한 위임에서는 스폰 결과의 실제 모델을 확인하는 것이 좋습니다 [가설 — 최신 Fable을 쓸 수 없는 조직에서 스폰 결과의 `resolvedModel`로 판정].
- CHANGELOG 원문: "Improved switching to a model with a smaller context window: a conversation too long for the new model is now summarized by the previous model first"
  (301) 컨텍스트 창이 더 작은 모델로 바꿀 때, 새 모델에 너무 긴 대화를 이전 모델이 먼저 요약하도록 개선되었습니다. R006과 R013은 `CLAUDE_CODE_DISABLE_1M_CONTEXT` 설정 여부에 따라 1M 창 모델이 실효 200K로 동작할 수 있다고 기록합니다(`.claude/rules/MUST-agent-design.md`의 「Tier 3」 절 안 `v2.1.223+` 노트(e7541b31 기준 :85), DETAIL 주석 — 자동 주입되지 않음; `.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 주석 안 v2.1.223+ 노트, e7541b31 기준 :91). 1M 창 세션에서 더 작은 창의 모델로 `/model` 전환하면 이 요약이 개입할 수 있습니다 [가설 — 이 저장소 세션의 모델 전환 사례는 미관측].
- CHANGELOG 원문: "Fixed a case where switching to a model with a smaller context window could spend usage credits on a summary by the previous model without asking first"
  (301) 더 작은 창의 모델로 전환할 때 이전 모델의 요약에 묻지 않고 사용 크레딧을 쓸 수 있던 경우가 수정되었습니다. 이전 모델이 요약하는 동작은 전체 CHANGELOG에서 2.1.301 절의 이 항목과 위 항목 두 줄에만 나타나므로(`grep -c -F 'by the previous model' CHANGELOG.md`=2, 두 줄 모두 2.1.301 절 범위 안), 그 동작이 언제부터 있었는지는 CHANGELOG로 확정할 수 없습니다. 비용 상한 advisory 훅 `cost-cap-advisor.sh`는 상태줄 브리지 파일 `/tmp/.claude-cost-${PPID}`의 누적 비용을 읽으므로(1ce7232e 기준 `.claude/hooks/scripts/cost-cap-advisor.sh:10`, `:43`), 그 동작이 있던 버전에서는 모델 전환 직후의 비용 증가가 이 요약 비용이었을 수 있습니다 [가설 — 먼저 해당 버전에 이전 모델 요약 동작이 있었는지 확인하고, 있었다면 전환 전후 `/cost` 차이로 판정].
- CHANGELOG 원문: "Fixed conversations being compacted over and over, on a model you didn't pick, behind an LLM gateway whose responses name a different model than the one requested"
  (301) 요청한 모델과 다른 모델 이름을 응답에 적는 LLM gateway 뒤에서, 대화가 고르지 않은 모델로 반복 compaction되던 결함이 수정되었습니다. `ANTHROPIC_BASE_URL`은 추적되는 프로젝트 settings와 templates 미러에서 0건이므로(`grep -c ANTHROPIC_BASE_URL .claude/settings.json templates/.claude/settings.json` 모두 0) 저장소가 추적하는 설정은 gateway를 지정하지 않습니다. 사용자 셸 env, user scope 설정, gitignore된 로컬 settings의 gateway 사용 여부는 저장소 사실이 아니어서 판정에서 뺐습니다 [가설 — 실행 환경의 `ANTHROPIC_BASE_URL` 설정 여부로 판정].

### 텔레메트리

- CHANGELOG 원문: "Added `classifier_verdict` and `permission_mode` to OpenTelemetry `tool_decision` events, so auto mode classifier decisions can be told apart from permission rules"
  (301) OpenTelemetry `tool_decision` 이벤트에 `classifier_verdict`와 `permission_mode`가 추가되어, auto mode 분류기의 결정을 권한 규칙과 구분할 수 있습니다. `monitoring-setup` 스킬은 `claude_code.tool_decision` 이벤트를 관측 대상으로 나열합니다(`.claude/skills/monitoring-setup/SKILL.md:182`). R010 Self-Check 항목 1은 무인 실행 전에 유효 permission mode를 settings 파일과 실행 플래그로 실측하라고 규정하며(`.claude/rules/MUST-orchestrator-coordination.md` 「Self-Check (MUST)」의 DETAIL 「Self-Check (MUST) original wording (pre-#1970 visible text)」, e7541b31 기준 :606), 이 속성은 그 실측을 도구 호출 단위로 보강하는 관측 수단이 될 수 있습니다 [가설 — `permission_mode` 값이 R010이 정의하는 유효 모드와 같은지는 미실측, 같은 세션에서 `claude -p` init `permissionMode`와 대조해 판정].
- CHANGELOG 원문: "Added `classifier_category` to OpenTelemetry `tool_decision` events, naming the built-in rule a classifier block matched, when `OTEL_LOG_TOOL_DETAILS=1`"
  (301) `OTEL_LOG_TOOL_DETAILS=1`일 때 OpenTelemetry `tool_decision` 이벤트에 분류기 차단이 일치한 내장 규칙 이름인 `classifier_category`가 추가되었습니다. R010 STOP Protocol은 서브에이전트가 safety classifier에 2회 걸리면 중단하고 재설계하라고 규정하고(`.claude/rules/MUST-orchestrator-coordination.md` 「Subagent Scope-Creep STOP Protocol」의 「Core Rule」의 DETAIL 「Core Rule original wording (pre-#1970 visible text)」, e7541b31 기준 :262), 같은 파일의 2.1.268 노트는 auto mode 거부 화면에 규칙 이름이 표시된다고 기록합니다(「Background Agent Permission Mode (`/bg` flow)」의 DETAIL 「v2.1.268/269 auto-mode-reason note」, e7541b31 기준 :731, DETAIL 주석 — 자동 주입되지 않음). 이 속성은 차단 사유를 텔레메트리에도 규칙 단위로 남기므로 재설계 범위를 정할 때 증거로 쓸 수 있으나, 2.1.282부터 project·local settings의 `OTEL_LOG_*` 변수는 무시되므로 user scope 설정이나 셸 export가 필요합니다(`.claude/skills/monitoring-setup/SKILL.md:24`).

기타 33건 — 이 저장소 비해당(mods API(`Input`의 `rows`, `$.model.fork`, 훅 `.catch`, `$.env.set`, 질문 대화상자 위 트리)·`claude-api` 번들 스킬의 OpenTelemetry 안내와 CMEK 문구·Self-hosted runner·`[VSCode]`·Windows 전용 항목, vim mode(`%` motion, INSERT 유지, AskUserQuestion Esc), 터미널 렌더링(VTE·iTerm2 잔여 문자, 어두운 ANSI 테마, 헤더 행만 있는 Markdown 표, fullscreen compaction 정지, 장시간 서브에이전트 진행 표시 렌더링), artifact 페이지의 sticky header 위 띠 칠하기, 로그인·디스크 가득 참 오류 문구·토큰 갱신 시간 초과, `awsAuthRefresh`, 재개 세션의 compaction 행 안내, "/clear" 힌트, reftable 저장소의 `/diff` 등 harness 비영향 세부사항으로 분류했습니다 [가설 — 범주별 저장소 사용 여부는 개별 실측하지 않음]). 실측: `gh release view v2.1.301 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 51건 중 위 본문 18건을 다뤘으므로 51 − 18 = 33건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 문서의 규범 변경 제안은 없습니다(CC 2.1.301 CHANGELOG 항목 기준). 위 항목 대부분은 저장소가 추적하는 구성에서 해당 조건(`WorktreeCreate` 훅, 스킬·에이전트 `hooks:`, `arguments:` frontmatter, gateway 설정, watchdog env, 대상 바이너리 확장자 파일)이 관측되지 않았거나, 본문이 인용한 기존 룰(R002, R005, R006, R010, R013, R015, R020, R023)의 전제를 보강하는 항목입니다. 예외는 네 항목입니다. artifact 항목은 저장소가 원문 조건에 해당하며(PreToolUse matcher 5개) 룰 인용 없이 아래 후속 후보 (3)으로 추적합니다. `/rewind` 항목과 모델 전환 크레딧 항목은 룰 인용 없이 [가설]로 남긴 회고 판정이며, 자리표시자 항목은 조건에 해당하는 스킬이 있는지 판정하지 못했습니다.
- 후속 실측 후보: (1) OpenTelemetry `tool_decision`의 `permission_mode` 값과 `claude -p` init `permissionMode`를 같은 세션에서 대조합니다. (2) 최신 Fable을 쓸 수 없는 조직에서 `model: "fable"` 스폰의 `resolvedModel`을 확인합니다. (3) 2.1.300 세션 트랜스크립트에서 PreToolUse 훅 환경의 artifact 게시 거부 기록을 확인하고, 기기에 해당 버전 트랜스크립트가 없으면 같은 훅 구성으로 2.1.300과 2.1.301에서 재현해 비교합니다.

---

## v2.1.302 (2026-10-16)

> Issue: #1864 — Claude Code v2.1.302 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 상한 이후 릴리즈 2.1.303~2.1.310의 CHANGELOG 절을 각각 잘라 "2.1.302"와 "Revert"를 검색했으며(`awk -v v="<버전>" '/^## /{p=($2==v)} p' CHANGELOG.md`로 자른 절마다 `grep -c -F`), 두 문자열 모두 8개 절에서 0건이었습니다. 같은 범위의 "regression" 문장은 2.1.305 절의 두 건이며, 각각 "(a 2.1.304 regression)"과 "(a 2.1.300 regression)"을 지목하므로 이 릴리즈의 회귀 수정이 아닙니다. 따라서 이 릴리즈 항목을 되돌리거나 회귀로 지목하는 문장은 관측한 범위에서 없습니다. 릴리즈 게시 시각은 2026-10-16T20:53:06Z입니다(`gh release view v2.1.302 -R anthropics/claude-code --json publishedAt`).

### 에이전트 · 서브에이전트

- CHANGELOG 원문: "Changed fork subagents (`subagent_type: "fork"`) to be on by default in `claude -p`, the Agent SDK, the desktop app and VS Code, as they already are in the terminal; `CLAUDE_CODE_FORK_SUBAGENT=0` turns them off, and `claude mcp serve` never offers them"
  (302) fork 서브에이전트(`subagent_type: "fork"`)가 터미널과 같이 `claude -p`, Agent SDK, 데스크톱 앱, VS Code에서도 기본으로 켜지도록 바뀌었으며, `CLAUDE_CODE_FORK_SUBAGENT=0`으로 끌 수 있고 `claude mcp serve`는 이를 제공하지 않습니다. R009의 2.1.232 노트는 fork가 전체 대화와 prompt cache를 상속하므로 "Instance independence — Isolated context, no shared state" 행이 fork에는 성립하지 않는다고 기록합니다(`.claude/rules/MUST-parallel-execution.md` 「Execution Rules」의 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」, 4a0d1d71 기준 :200, DETAIL 주석 — 자동 주입되지 않음). 그 노트는 실행 환경을 구분하지 않지만, 원문("as they already are in the terminal")에 따르면 이 변경 전에는 `claude -p`에서 fork가 기본으로 켜져 있지 않았습니다. 이 변경으로 무인 `claude -p`에서 도는 `/fsd`(`.claude/skills/fsd/SKILL.md:173`)에서도 그 노트의 전제가 기본으로 적용됩니다. `CLAUDE_CODE_FORK_SUBAGENT`는 이 가이드 밖의 추적 파일에서 0건이므로(`git grep -c -F CLAUDE_CODE_FORK_SUBAGENT -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음) 저장소 설정으로 끄지 않습니다.
- CHANGELOG 원문: "Changed the desktop app and VS Code to always run the main conversation's subagents in the background, as the terminal does, rather than let Claude choose; a subagent's own Agent calls in `claude -p`, the Agent SDK, the desktop app and VS Code now run in the foreground by default"
  (302) 데스크톱 앱과 VS Code가 터미널처럼 메인 대화의 서브에이전트를 항상 백그라운드로 실행하도록 바뀌었고, `claude -p`·Agent SDK·데스크톱 앱·VS Code에서 서브에이전트 자신의 Agent 호출은 이제 기본으로 포그라운드에서 실행됩니다. R009의 2.1.232 노트는 백그라운드 스폰의 반환이 완료 신호가 아니라고 기록하며(`.claude/rules/MUST-parallel-execution.md` 「Execution Rules」의 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」, e7541b31 기준 :200, DETAIL 주석 — 자동 주입되지 않음), 이 변경은 그 전제를 데스크톱 앱과 VS Code로 넓힙니다. 뒤쪽 절의 "서브에이전트 자신의 Agent 호출"은 R010 Core Rule이 프로젝트 정책으로 금지하는 경로이므로(`.claude/rules/MUST-orchestrator-coordination.md` 「Core Rule」의 DETAIL 「Core Rule original wording (pre-#1970 visible text)」, e7541b31 기준 :7, "Subagents MUST NOT spawn other subagents") 이 정책을 따르는 위임 흐름에는 해당하지 않습니다. 서브에이전트가 정책을 어기고 Agent를 호출한 경우의 포그라운드 실행 영향은 관측하지 않았습니다 [가설 — 해당 위반 사례의 트랜스크립트로 판정].
- CHANGELOG 원문: "Fixed worktree isolation refusing to create or resume worktrees under git 2.56 or later when a stray `.git` file points at a directory that doesn't exist"
  (302) git 2.56 이상에서 존재하지 않는 디렉토리를 가리키는 남은 `.git` 파일이 있을 때 worktree isolation이 worktree 생성·재개를 거부하던 결함이 수정되었습니다. 작성 기기의 git은 2.52.0으로(`git --version`, 로컬 관측) 원문의 버전 조건에 들지 않으며, CI 러너와 사용자 환경의 git 버전은 관측하지 않았습니다. 에이전트 frontmatter의 `isolation:`은 관측한 범위에서 `sandbox` 1건이며(`git grep -n -E '^isolation:' -- '.claude/agents/*.md'` → `.claude/agents/sec-codeql-expert.md:8`) `worktree` 값은 없습니다. 다만 가이드는 에이전트 frontmatter `isolation: worktree`를 선택지로 안내하고(`guides/git-worktree-workflow/README.md:89`, `guides/worktree-lifecycle/README.md:81`), `omcustom-auto-improve` 스킬은 `EnterWorktree` 도구를 씁니다(`.claude/skills/omcustom-auto-improve/SKILL.md:59`). 그 안내를 따른 에이전트와 `EnterWorktree`가 원문의 "worktree isolation"에 포함되는지는 관측하지 못했습니다 [가설 — git 2.56 이상 환경에서 남은 `.git` 파일을 둔 채 `isolation: worktree` 에이전트 스폰과 `EnterWorktree` 호출을 각각 실행해 판정].

### 권한 · permission mode

- CHANGELOG 원문: "Changed `claude -p` and Agent SDK sessions with no permission mode to start in `default` mode on third-party providers, with telemetry off or on a fresh install; `--permission-mode auto` keeps auto"
  (302) permission mode가 지정되지 않은 `claude -p`·Agent SDK 세션이 서드파티 provider에서, 텔레메트리를 끈 환경에서, 또는 새로 설치한 환경에서 `default` 모드로 시작하도록 바뀌었고, `--permission-mode auto`는 auto를 유지합니다. 원문의 "on third-party providers, with telemetry off or on a fresh install"은 세 조건을 선택지로 나열한 것으로 읽었습니다. 같은 CHANGELOG의 다른 항목이 텔레메트리 꺼짐을 provider와 별개 범주로 나열하기 때문입니다(2.1.304 "now also available on Bedrock, Vertex, Foundry, Claude apps gateway and telemetry-disabled sessions", 2.1.310 "on Bedrock, Vertex, and Foundry, and when telemetry or nonessential traffic is disabled"). 서드파티 provider이면서 텔레메트리가 꺼졌거나 새로 설치한 경우만 해당한다는 결합 독해도 문법상 배제되지 않습니다 [가설 — 서드파티 provider 없이 텔레메트리만 끈 1st-party `claude -p` 세션의 init `permissionMode`가 `default`인지로 판정]. R010 「Universal bypassPermissions」 본문은 2.1.212 이상에서 부모 모드가 `permissions.defaultMode`(managed·local·project·user)와 `--permission-mode` 같은 실행 플래그에서 온다고 기록하고, 2.1.257부터 project·local의 `bypassPermissions`가 무시되어 그 범위가 `default`로 귀결한다는 실측 규칙을 적습니다(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, 68cf466b 기준 :588; Self-Check 항목 1은 「Self-Check (MUST)」의 DETAIL 「Self-Check (MUST) original wording (pre-#1970 visible text)」, 68cf466b 기준 :606). 저장소가 추적하는 값은 프로젝트 settings의 `bypassPermissions`와 templates 미러의 미설정입니다(`jq -r '.permissions.defaultMode // "unset"' .claude/settings.json templates/.claude/settings.json` = `bypassPermissions`, `unset`). 따라서 init으로 templates를 받은 프로젝트에서 local·user·managed 범위의 `defaultMode`와 실행 플래그도 비어 있으면, 위 조건의 `claude -p`는 이 변경의 "no permission mode" 세션에 들 수 있습니다 [가설 — 그 구성에서 위 세 조건별 init `permissionMode`로 판정]. 이 저장소 자체의 `bypassPermissions`가 무시된 상태를 CC가 "no permission mode"로 취급하는지는 실측하지 않았으며, R010 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」(68cf466b 기준 :588)의 규칙대로라면 그 경우에도 `default`로 귀결하므로 결과는 같을 것으로 봅니다 [가설 — 같은 판정 기준]. `packages/serve/src/lib/server/claude-cli.ts`의 `claude -p` 호출 4곳(`:40`, `:86`, `:117`, `:174`; 명령 문자열은 모두 ``claude -p ${escapeShellArg(prompt)} --no-input``)은 `--permission-mode`를 넘기지 않으며(`git grep -n -F 'claude -p' -- packages/` 4건, `git grep -n -F -e '--permission-mode' -- packages/` 출력 없음), 각 호출은 `cwd: root` 또는 `cwd: projectRoot`(`:44`, `:90`, `:121`, `:178`)에서 실행되므로, 모드 관련 실행 플래그(`--permission-mode` 등)가 없는 이 호출의 모드는 그 디렉토리의 project·local settings와 user·managed settings, 곧 R010 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」(68cf466b 기준 :588)이 나열한 네 범위가 정하고, 네 범위가 모두 비어 있으면 CC 내장 기본값이 정합니다. 이 항목은 그 기본값을 원문의 조건("on third-party providers, with telemetry off or on a fresh install")에서 `default`로 바꿉니다. 이 호출이 도구 승인을 필요로 하는지는 관측하지 않았습니다. 작성 기기의 로컬 관측은 저장소 사실이 아니며, user scope `auto`와 추적되지 않는 `.claude/settings.local.json`(`git check-ignore -v --no-index .claude/settings.local.json` = `.gitignore:40:.claude/*`)의 `bypassPermissions`입니다. R010 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」(68cf466b 기준 :588)의 규칙대로라면 이 조합의 `claude -p`는 이 변경과 무관하게 이미 `default`로 시작합니다. 서드파티 provider env는 추적되는 프로젝트 settings와 templates 미러에서 0건입니다(`grep -c -E 'ANTHROPIC_BASE_URL|CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)' .claude/settings.json templates/.claude/settings.json` 모두 0). 무인 `/fsd`를 위 세 조건 중 하나에서 돌릴 때는 R010 Self-Check대로 `claude -p` init `permissionMode`를 먼저 실측합니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_AUTO_MODE_MODEL` to choose the model the client-side auto mode classifier uses; it does not change the model for server-side auto mode"
  (302) 클라이언트 측 auto mode 분류기가 쓰는 모델을 고르는 `CLAUDE_CODE_AUTO_MODE_MODEL`이 추가되었으며, 서버 측 auto mode의 모델은 바꾸지 않습니다. 저장소가 추적하는 settings는 `auto`를 지정하지 않습니다(위 `jq` 결과 `bypassPermissions`, `unset`). 작성 기기의 user scope 값은 `auto`이지만(로컬 관측), R010 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」(e7541b31 기준 :588)의 실측 규칙에 따르면 무시된 project `bypassPermissions`가 `claude -p`에서 그 값을 `default`로 덮으며, 대화형 TTY 세션의 결과는 같은 단락이 `[가설]`로 남긴 미조정 상태입니다. 이 env는 이 가이드 밖의 추적 파일에서 0건이므로(`git grep -c -F CLAUDE_CODE_AUTO_MODE_MODEL -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음) 저장소 설정 범위에서는 분류기 모델이 바뀌지 않습니다. auto mode가 활성인 세션에서 클라이언트 측과 서버 측 중 어느 분류기가 쓰이는지는 관측하지 못했습니다 [가설 — OpenTelemetry `tool_decision` 이벤트의 `classifier_verdict`·`permission_mode` 속성(2.1.301)으로 판정].
- CHANGELOG 원문: "Improved auto mode with the server-side classifier: a conversation too long for the safety check is now compacted, instead of every checked tool call being denied"
  (302) 서버 측 분류기를 쓰는 auto mode에서, 안전 검사에 너무 긴 대화는 이제 검사 대상 도구 호출을 모두 거부하는 대신 compaction됩니다. R010 STOP Protocol은 서브에이전트가 safety classifier에 2회 걸리면 중단하고 범위를 좁혀 재설계하라고 규정합니다(`.claude/rules/MUST-orchestrator-coordination.md` 「Subagent Scope-Creep STOP Protocol」의 「Core Rule」의 DETAIL 「Core Rule original wording (pre-#1970 visible text)」, e7541b31 기준 :262). 구버전의 긴 세션에서 연속 거부가 났다면 그 원인은 작업 범위가 아니라 대화 길이였을 수 있으므로, 그 거부 횟수를 STOP 판정의 trip으로 셀 때는 거부 사유를 먼저 확인하는 것이 좋습니다 [가설 — 거부 메시지의 규칙 이름이나 `classifier_category`로 판정].

### 훅

- CHANGELOG 원문: "Changed prompt and agent hooks so that at most 12 of one event run at a time; the rest wait their turn"
  (302) prompt 훅과 agent 훅이 한 이벤트당 동시에 최대 12개까지 실행되고 나머지는 차례를 기다리도록 바뀌었습니다. 이 저장소의 prompt·agent 타입 훅은 프로젝트 settings와 templates 미러에서 각각 1개이며(`jq -r '[.hooks[][]?.hooks[]? | select(.type=="prompt" or .type=="agent")] | length' .claude/settings.json templates/.claude/settings.json` = 1, 1), 그 1개는 PostCompact 이벤트(`.claude/settings.json`의 `PostCompact` 키)의 prompt 훅이었습니다(`b95cf76b` 기준, v2.0.51에서 제거)(`"type": "prompt"`는 그 블록 안, templates 미러는 `templates/.claude/settings.json`의 `PostCompact` 블록). 소스 `.claude/hooks/hooks.json`에서도 같은 타입은 1개입니다(`jq -r '[.. | objects | select(has("type")) | .type | select(.=="prompt" or .=="agent")] | length' .claude/hooks/hooks.json` = 1). 위 세 파일에서 한 이벤트에 12개를 넘는 prompt·agent 훅은 관측되지 않았으므로 이 상한은 저장소가 배선한 훅의 실행 순서를 바꾸지 않습니다(외부 플러그인 훅은 측정 범위 밖입니다). command 훅은 원문 대상이 아닙니다.

### 컨텍스트 · compaction · 도구

- CHANGELOG 원문: "Added an `Idle compaction` row to `/config` for turning idle compaction off or back on; the notices shown after an idle compaction now say how to turn it off"
  (302) idle compaction을 끄거나 다시 켜는 `Idle compaction` 행이 `/config`에 추가되었고, idle compaction 후 표시되는 안내가 끄는 방법을 알려 줍니다. 관측한 범위에서 저장소에는 idle compaction 관련 문자열이 0건입니다(`git grep -n -i 'idle compaction' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1). R013의 컨텍스트 예산 임계값은 컨텍스트 사용 비율 기준이므로(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 「## Context Budget Management — Task-type-aware thresholds (research 40%, implementation 50%, review 60%, management 70%, general 80%). See full spec via Read tool. original wording」의 제목 줄(e7541b31 기준 :87), 임계값 상세는 같은 파일의 DETAIL 「Context Budget Management」 주석(e7541b31 기준 :103) — 자동 주입되지 않음), 유휴 시간에 의한 compaction은 그 임계값과 별개로 일어날 수 있습니다 [가설 — idle compaction의 발동 조건은 원문에 없어 미실측].
- CHANGELOG 원문: "Fixed a "Prompt is too long" error when stopping a turn while the conversation was being compacted"
  (302) 대화가 compaction되는 동안 턴을 멈추면 "Prompt is too long" 오류가 나던 결함이 수정되었습니다. R013의 2.1.274 노트는 훅 주도 세션의 "Prompt is too long" 종료 결함 수정을 기록합니다(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」, e7541b31 기준 :101). 이 항목은 다른 경로(compaction 중 턴 중지)의 같은 오류이므로, 2.1.302 미만에서 사용자가 compaction 중에 턴을 멈춘 뒤 이 오류가 났다면 컨텍스트 초과가 아니라 이 결함이었을 수 있습니다 [가설 — 오류 직전 compaction 진행 여부로 판정].
- CHANGELOG 원문: "Fixed a prompt cache miss when a tool added mid-session was loaded again through ToolSearch or after compaction"
  (302) 세션 도중 추가된 도구(원문 "a tool added mid-session")가 ToolSearch로 다시 로드되거나 compaction 후에 다시 로드될 때 prompt cache miss가 나던 결함이 수정되었습니다. 원문은 어떤 도구가 세션 도중 추가되는지 예를 들지 않습니다. 작성자 예시로, 0a6f0cc2 기준 이 저장소는 `.mcp.json`에 MCP 서버 2개를 두었으므로(`git cat-file -p 0a6f0cc2:.mcp.json`) 그 서버가 세션 중에 늦게 연결된 경우 그 도구가 원문 범위에 들 수 있습니다 [가설 — 서버 연결 시점과 재로드 전후 `prompt_cache` 필드로 판정]. 이 저장소의 룰은 `SendMessage` 같은 지연 내장 도구를 `ToolSearch`로 로드하는 절차를 기록하지만(`.claude/rules/MUST-agent-teams.md` 「멤버 도구 부재 시 대체 규약 (Origin: #1817)」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」, e7541b31 기준 :492), 지연 내장 도구가 원문의 "a tool added mid-session"에 해당하는지는 원문에 없어 판정하지 못했습니다 [가설 — 지연 내장 도구 재로드 전후 `prompt_cache` 필드로 판정]. R012는 상태줄의 `prompt_cache` 필드가 cache miss의 가능한 원인을 표시한다고 기록합니다(`.claude/rules/SHOULD-hud-statusline.md` 「Statusline API (Command-based)」, e7541b31 기준 :65).
- CHANGELOG 원문: "Fixed the Read tool loading an image file of any size, or a pipe or device named like an image, entirely into memory; image sources over 128 MB are now refused"
  (302) Read 도구가 크기와 무관하게 이미지 파일, 또는 이미지처럼 이름 붙은 파이프·장치를 통째로 메모리에 올리던 결함이 수정되어, 이제 128 MB를 넘는 이미지 소스는 거부됩니다. 이 저장소의 추적 이미지 18개 중 가장 큰 파일은 743,283바이트입니다(`git ls-files -z -- '*.png' '*.jpg' '*.jpeg' '*.gif' '*.webp' '*.svg' | xargs -0 stat -f '%z %N' | sort -n | tail -1` → `assets/diagrams/09-workflow-engine.png`). 따라서 추적 이미지 범위에서는 거부 대상이 관측되지 않았습니다.

### MCP · 설정 쓰기 · 텔레메트리

- CHANGELOG 원문: "Fixed MCP servers showing no tools, or every tool call failing, when the server negotiates protocol version 2026-07-28 but omits `resultType`, `ttlMs` or `cacheScope`"
  (302) 서버가 프로토콜 버전 2026-07-28로 협상하면서 `resultType`, `ttlMs`, `cacheScope`를 빠뜨리면 MCP 서버의 도구가 보이지 않거나 모든 도구 호출이 실패하던 결함이 수정되었습니다. 0a6f0cc2 기준 이 저장소는 `.mcp.json`에 서버 2개(`ontology-rag`는 stdio, `eraser`는 http)를 두었습니다(`git cat-file -p 0a6f0cc2:.mcp.json`). R019는 MCP 서버를 쓸 수 없거나 결과가 비면 enrichment 없이 조용히 진행하라고 규정하므로(`.claude/rules/SHOULD-ontology-rag-routing.md` 「Failure Handling, original wording」의 "MCP server unavailable" 행(e7541b31 기준 :43, 현재 제거됨), "Either returns empty" 행(e7541b31 기준 :45)), 구버전에서 이 결함으로 도구가 사라졌다면 라우팅 enrichment가 경고 없이 빠졌을 수 있습니다. 두 서버가 협상한 프로토콜 버전은 관측하지 못했습니다 [가설 — MCP 초기화 응답의 `protocolVersion`으로 판정].
- CHANGELOG 원문: "Fixed `claude plugin` and other subcommands sometimes exiting before a queued settings or config write finished, which could lose the change or leave a `.tmp` file behind"
  (302) `claude plugin`과 다른 서브커맨드가 대기 중인 settings·config 쓰기가 끝나기 전에 가끔 종료되어, 변경이 유실되거나 `.tmp` 파일이 남을 수 있던 결함이 수정되었습니다. 이 저장소 문서는 설정을 쓰는 서브커맨드를 안내하며, 아래는 예시입니다(후보 전체는 `git grep -n -E 'claude (mcp|plugin) (add|install|remove|enable|disable|marketplace)' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/**' ':!wiki/**'` 출력). `claude mcp add semble -- semble mcp`는 `.claude/skills/semble-integration/SKILL.md:67`과 `guides/token-efficiency/semble.md:71`에 있습니다. `claude mcp add-json aws-mcp --scope user`로 시작하는 명령은 `.claude/agents/infra-aws-expert.md:81`(HTML 주석 밖의 에이전트 정의 본문)과 `guides/aws/index.yaml:47`(가이드 메타데이터의 `install_command`)에 있고, `CLAUDE.md`의 `## 외부 의존성` 절에 적힌 같은 계열 명령(68cf466b 기준, `claude mcp add`·`claude mcp add-json`)은 HTML 주석 안이라 자동 주입되지 않습니다. `claude plugin marketplace add`와 `claude plugin install cc-token-saver`는 `guides/cc-token-saver/README.md:9`, `:10`에 있습니다. 원문은 `claude plugin`을 명명하지만 `claude mcp add`가 원문의 "other subcommands"에 드는지는 원문에 없습니다 [가설 — 2.1.302 미만에서 `claude mcp add` 직후 설정 파일의 서버 항목 기록 여부와 `.tmp` 잔존 여부로 판정]. 구버전에서 이런 명령을 실행했다면 `claude mcp list`나 `claude plugin list`로 등록 결과를 실측하는 것이 R020의 "실행함 ≠ 성공함" 원칙에 맞습니다.
- CHANGELOG 원문: "Fixed `classifier_category` missing from OpenTelemetry `tool_decision` events for most auto mode classifier blocks, and new `tool_decision` attributes pushing out `tool_use_id`, `tool_source` and `tool_parameters` when `OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT` is low"
  (302) 대부분의 auto mode 분류기 차단에서 OpenTelemetry `tool_decision` 이벤트에 `classifier_category`가 빠지던 결함과, `OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT`가 낮을 때 새 `tool_decision` 속성이 `tool_use_id`, `tool_source`, `tool_parameters`를 밀어내던 결함이 수정되었습니다. 2.1.301에서 추가된 속성의 후속 수정이므로, 2.1.301 단독 환경의 `classifier_category` 부재는 차단이 없었다는 증거가 아닙니다. `monitoring-setup` 스킬은 `claude_code.tool_decision`을 관측 대상으로 나열하며(`.claude/skills/monitoring-setup/SKILL.md:182`), `OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT`는 이 가이드 밖의 추적 파일에서 0건입니다(`git grep -n OTEL_LOGRECORD_ATTRIBUTE_COUNT_LIMIT -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1).

기타 49건 — 이 저장소 비해당(`[Cloud sessions]`·`[Claude Tag]`·`[Code Review]`·`[Remote Control]`·`[VSCode]`·Self-hosted runner·Windows 전용 항목, 태그 없는 cloud session 비용·사용량 재시작 수정, `/design-sync`·`/design-login`·`/design consent` 등 Claude Design 안내, Vertex·Bedrock 전환 오류와 gateway의 Opus 4 접두사 모델명, plugin marketplace의 reftable 재복제·`claude plugin details <name>@builtin` 안내·plugin이 많을 때의 시작 시간·PowerShell 도구, 데스크톱 앱의 MCP 인증 안내, artifact 빈 편집 목록 게시, agents view 빈 행과 `← for agents` 힌트, `claude remote-control --help`, prompt suggestions의 크레딧 과금, 백틱 URL·이모지 줄바꿈 렌더링, 배경 세션의 LLM gateway 안내, Claude in Chrome 안내문 위치, `/feedback` 정책 안내 등 harness 비영향 세부사항으로 분류했습니다 [가설 — 범주별 저장소 사용 여부는 개별 실측하지 않음]). 실측: `gh release view v2.1.302 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 63건 중 위 본문 14건을 다뤘으므로 63 − 14 = 49건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 문서의 규범 변경 제안은 없습니다(CC 2.1.302 CHANGELOG 항목 기준). fork 서브에이전트의 `-p` 기본 활성화와 permission mode 기본값 변경은 R009·R010이 이미 다루는 전제(fork 컨텍스트 상속, 유효 모드 실측)를 무인 실행 경로로 넓히는 항목입니다.
- 후속 실측 후보: (1) `defaultMode`와 `--permission-mode` 없이 서드파티 provider, 텔레메트리를 끈 1st-party, 새 설치 각각에서 `claude -p` init `permissionMode`를 실측합니다(templates 미러의 `defaultMode` 미설정 구성 포함). (2) 무인 `claude -p`에서 `subagent_type: "fork"`가 도구 목록에 노출되는지 확인합니다. (3) `.mcp.json` 두 서버의 협상 `protocolVersion`을 확인합니다.

---

## v2.1.303 (2026-10-18)

> Issue: #1865 — Claude Code v2.1.303 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 2.1.304~2.1.310 CHANGELOG 절을 각각 잘라 `2.1.303` 문자열과 "Revert"(대소문자 무시)를 검색한 결과(`grep -n -i -E '2\.1\.303|revert' section-<버전>.md`), 일곱 절 모두에서 일치하는 줄이 관측되지 않았습니다. 따라서 이 릴리즈를 되돌리거나 그 회귀를 고치는 문장은 상한까지 관측되지 않았습니다. 릴리즈 게시 시각은 2026-10-18T22:26:54Z입니다(`gh release view v2.1.303 -R anthropics/claude-code --json publishedAt`).

### 일반 수정

- CHANGELOG 원문: "Bug fixes and reliability improvements"
  (303) 이 릴리즈의 노트는 일반적인 버그 수정과 안정성 개선이라는 한 문장으로만 구성되며 개별 변경을 명시하지 않습니다(`gh release view v2.1.303 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 1). 따라서 훅, 서브에이전트, 권한, headless 실행 등 이 저장소 하네스의 어떤 동작이 바뀌었는지는 노트로 판정할 수 없습니다 [가설 — 판정하려면 2.1.302와 2.1.303에서 같은 훅·`claude -p` 실행의 출력을 비교해야 합니다]. 이 릴리즈를 근거로 룰·훅·설정을 바꾸지 않으며, 2.1.302와 2.1.303 사이에서 동작 차이가 관측되면 이 릴리즈를 원인 후보로 함께 기록합니다.

기타 0건 — 이 저장소 비해당 항목은 없습니다. 실측: `gh release view v2.1.303 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 1건 중 위 본문 1건을 다뤘으므로 1 − 1 = 0건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 룰·훅·설정 변경은 필요하지 않습니다. 노트가 개별 변경을 명시하지 않으므로 조치 근거가 되는 항목이 없습니다.

---

## v2.1.304 (2026-10-19)

> Issue: #1866 — Claude Code v2.1.304 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 2.1.305~2.1.310의 CHANGELOG 절을 각각 잘라 "2.1.304"와 "Revert"를 검색했습니다. "Revert"는 여섯 절 모두에서 0건이었고, "2.1.304"는 2.1.305 절의 한 문장에서 나타났습니다. 그 문장은 "Fixed every request failing on Vertex, Bedrock and other providers when the endpoint or a gateway rejects tool search, and behind gateways with ToolSearch disallowed or left out of `--tools` (a 2.1.304 regression): Claude Code now retries without it"이며, 도구 검색과 관련된 2.1.304 회귀를 고친 문장입니다. 원문은 회귀를 일으킨 2.1.304 변경을 특정하지 않으며, 실패 조건에는 Vertex·Bedrock 등 provider와 `ToolSearch`를 금지하거나 `--tools`에서 뺀 게이트웨이가 들어 있습니다. 2.1.304 절에서 도구 검색을 다루는 최상위 불릿은 아래 「컨텍스트 · compaction · 도구 검색」 소절의 custom `ANTHROPIC_BASE_URL` 항목 하나입니다(`awk -v v=2.1.304 '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -i -E 'tool ?search'` = 1). 다만 그 항목이 이 회귀의 원인인지는 원문으로 확인되지 않습니다 [가설 — 이후 CHANGELOG나 이슈에서 원인 변경이 명시되면 판정]. 릴리즈 게시 시각은 2026-10-19T21:34:39Z입니다(`gh release view v2.1.304 -R anthropics/claude-code --json publishedAt`). 릴리즈 노트의 최상위 불릿 76줄은 CHANGELOG 2.1.304 절의 최상위 불릿 76줄과 순서까지 같습니다(python3 목록 비교 결과 identical).

### 훅 · 스킬

- CHANGELOG 원문: "Fixed a PreToolUse hook's deny reason being replaced by a timeout error when an Agent SDK callback hook on the same tool call timed out"
  (304) 같은 도구 호출에 걸린 Agent SDK 콜백 훅이 타임아웃되면 PreToolUse 훅의 거부 사유가 타임아웃 오류로 바뀌던 결함이 수정되었습니다. 이 저장소의 PreToolUse 훅은 `.claude/settings.json`에 배선된 11개 블록입니다(`jq '.hooks.PreToolUse | length' .claude/settings.json` = 11). 관측한 범위에서 저장소 코드에는 Agent SDK 의존성이 보이지 않으므로(`git grep -n -E 'claude-agent-sdk|claude-code-sdk' -- package.json src packages` rc=1) SDK 콜백 훅이 같은 도구 호출에 겹치는 조건은 관측되지 않았습니다.
- CHANGELOG 원문: "[VSCode] Fixed one cause of sessions failing to start with "Subprocess initialization did not complete within 60000ms": time a SessionStart command hook spends running no longer counts toward the limit, up to 10 minutes in total"
  (304) VSCode에서 세션이 "Subprocess initialization did not complete within 60000ms"로 시작에 실패하던 원인 하나가 수정되어, SessionStart command 훅이 실행되는 시간은 합계 10분까지 이 제한에 포함되지 않습니다. 이 저장소는 `.claude/settings.json`의 SessionStart에 command 훅 7개를 배선하며, 그 훅들에는 개별 `timeout`이 없습니다(`jq -c '[.hooks.SessionStart[].hooks[] | .type] | group_by(.) | map({(.[0]): length}) | add' .claude/settings.json` = `{"command":7}`, `jq -c '[.hooks.SessionStart[].hooks[] | .timeout // null]'` = null 7개). 원문에 따르면 수정 전 버전에서는 이 훅들의 실행 시간이 60초 시작 제한에 포함되었으므로, VSCode 확장으로 이 저장소를 여는 환경에서는 시작 실패에 기여했을 수 있습니다 [가설 — 7개 훅의 실행 시간 합계와 VSCode 시작 실패 발생 여부는 미관측]. VSCode 전용 항목이며 CLI 세션과 `claude -p`에는 해당하지 않습니다.
- CHANGELOG 원문: "Fixed a skill's `once` hook also removing another skill's identical hook after it ran"
  (304) 한 스킬의 `once` 훅이 실행된 뒤 다른 스킬의 동일한 훅까지 제거하던 결함이 수정되었습니다. 관측한 범위에서 `.claude/skills` 아래 파일에는 `hooks:` 키가 0건이므로(`git grep -n -E '^[[:space:]]*hooks:' -- .claude/skills` rc=1) 스킬 훅 경로의 영향 조건은 관측되지 않았습니다.
- CHANGELOG 원문: "Changed skill hooks: the skills of one source (a repo, your own folder, or a plugin) can register at most 1,024 hooks and 16,384 matcher characters per session"
  (304) 한 출처(저장소, 사용자 폴더, 플러그인)의 스킬이 세션당 등록할 수 있는 훅이 최대 1,024개, matcher 문자 수가 최대 16,384자로 제한됩니다. 위 `git grep` 결과(rc=1)에 따르면 이 저장소의 스킬은 훅을 선언하지 않으므로 이 상한과 관계가 관측되지 않았습니다. 원문의 대상은 스킬 훅이며, 프로젝트 settings 훅이 이 계수에 들어가는지는 원문이 밝히지 않습니다. 들어가더라도 `.claude/settings.json`의 훅은 64개(command 63, prompt 1)이므로(`jq '[.hooks[][].hooks[]] | length' .claude/settings.json` = 64) 1,024개 상한 아래이고, matcher 문자 수 합계도 374자로(`jq '[.hooks[][].matcher // ""] | add | length' .claude/settings.json` = 374) 16,384자 상한 아래입니다.
- CHANGELOG 원문: "Changed skills under a policy that allows hooks from plugins only: a skill used in the main conversation whose hooks are kept out no longer gets its `allowed-tools`"
  (304) 플러그인 훅만 허용하는 정책 아래에서, 훅이 배제된 스킬을 메인 대화에서 쓰면 그 스킬의 `allowed-tools`가 더 이상 부여되지 않습니다. 삽입 전(0a6f0cc2) 기준 이 저장소에서 `allowed-tools`를 선언한 스킬은 `.claude/skills/diagram-design/SKILL.md:12`와 `.claude/skills/profile/SKILL.md:7`의 두 개였습니다(`git grep -n -E '^allowed-tools:' 0a6f0cc2 -- '.claude/skills/*/SKILL.md'`; `diagram-design`은 6d87f062에서 제거되었습니다). 두 스킬에는 `hooks:` 키가 없었으므로(위 `git grep` rc=1) 원문의 "hooks are kept out" 조건에 해당하지 않는다고 봅니다 [가설 — 훅을 선언하지 않은 스킬도 이 조건에 드는지는 원문이 밝히지 않으며, 해당 managed 정책을 켠 환경에서 두 스킬의 도구 허용을 실측하면 판정]. 정책 자체는 managed settings 사안이라 저장소 파일에서는 관측 대상이 아닙니다.
- CHANGELOG 원문: "Changed compaction to send Claude the skill list again afterwards; `/reload-skills` now sends only new or changed skills"
  (304) compaction 뒤에 스킬 목록을 Claude에 다시 보내도록 바뀌었고, `/reload-skills`는 새로 추가되거나 바뀐 스킬만 보냅니다. 삽입 전(0a6f0cc2) 기준 이 저장소의 `.claude/skills/`에는 스킬 디렉토리 114개가 있었습니다(`git ls-tree -d --name-only 0a6f0cc2 .claude/skills/ | wc -l` = 114). 이 중 init이 설치하는 것은 `scope: package` 6개를 뺀 108개였습니다(`src/core/scope-filter.ts`의 `return scope !== 'package';`(0a6f0cc2 기준 :36), `git grep -l -E '^scope: package' 0a6f0cc2 -- '.claude/skills/*/SKILL.md' | wc -l` = 6). 따라서 compaction 직후의 컨텍스트 사용량(R013 임계값, statusline CTX%)에는 그 세션이 로드한 스킬 목록 크기가 다시 더해집니다 [가설 — compaction 직전·직후의 `/context` 출력과 statusline CTX%를 비교하면 판정]. R013의 v2.1.261 노트(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 「## Context Budget Management — Task-type-aware thresholds (research 40%, implementation 50%, review 60%, management 70%, general 80%). See full spec via Read tool. original wording」의 v2.1.261+ 노트, 68cf466b 기준 :97)는 이 저장소의 스킬 열거 블록 개수를 적습니다. 이 절을 작성한 v2.0.3 시점에는 "115개"였고, v2.0.5(#1877)에서 위 디렉토리 계수와 같은 114개로 정정되었습니다.
- CHANGELOG 원문: "Fixed resumed and cloud sessions sending Claude the whole skill list again each time plugins reloaded at startup"
  (304) 재개된 세션과 cloud 세션이 시작할 때 플러그인이 다시 로드될 때마다 전체 스킬 목록을 Claude에 다시 보내던 결함이 수정되었습니다. 스킬 디렉토리 114개(위 계수)를 둔 이 저장소에서 `--resume`으로 재개한 세션에서는 이 중복이 컨텍스트 비용을 늘렸을 수 있습니다 [가설 — 수정 전 버전으로 재개한 세션의 트랜스크립트에서 스킬 목록 반복 횟수를 세면 판정].

### 서브에이전트 · 팀원 · headless

- CHANGELOG 원문: "Fixed a plugin keeping a headless run going past `--max-turns`, Stop, or ended input by spawning subagents or re-running a finished one"
  (304) 플러그인이 서브에이전트를 스폰하거나 끝난 서브에이전트를 다시 실행해 headless 실행을 `--max-turns`·Stop·입력 종료 뒤까지 이어가던 결함이 수정되었습니다. 원문의 주체는 플러그인입니다. 관측한 범위에서 이 저장소의 `.claude/`와 `CLAUDE.md`에는 `--max-turns` 사용이 보이지 않으며(`git grep -n -E -- '--max-turns' -- .claude CLAUDE.md` rc=1), 무인 `/fsd`의 `claude -p` 경로는 `OMCUSTOM_UNATTENDED=1`로 무인 실행을 표시합니다(`.claude/skills/fsd/SKILL.md:134`). 이 저장소는 프로젝트 settings에서 플러그인을 켜지 않으며(`jq -c '.enabledPlugins // null' .claude/settings.json` = null), 사용자 수준에서 켠 플러그인이 이 결함을 일으켰는지는 관측하지 않았습니다 [가설 — headless 실행 트랜스크립트에서 Stop 이후의 서브에이전트 스폰이 보이면 판정].
- CHANGELOG 원문: "Fixed self-paced `/loop` wakeups scheduled at the 1-hour maximum firing just after the 1-hour prompt cache expired, so those wakeups no longer re-read the conversation uncached"
  (304) 1시간 최대치로 예약된 self-paced `/loop` wakeup이 1시간 prompt cache가 만료된 직후에 발동하던 결함이 수정되어, 그런 wakeup은 더 이상 대화를 캐시 없이 다시 읽지 않습니다. `/fsd` 스킬은 반복 단위를 `/loop` recurrence, 곧 모델이 주기를 정하는 self-paced loop로 기술하고(`.claude/skills/fsd/SKILL.md:40`), 무인(`claude -p`, 예약 실행) 세션에서 `/goal`·`/loop`를 호출하는 경로를 권장합니다(`.claude/skills/fsd/SKILL.md:173`). 그 경로의 wakeup이 1시간 최대치로 예약된 적이 있다면, 수정 전 버전에서는 그런 wakeup마다 대화를 캐시 없이 다시 읽는 비용이 들었을 수 있습니다 [가설 — 무인 `/fsd` 실행 기록에서 1시간 최대치 wakeup의 발생 여부와 그 요청의 cache read 토큰으로 판정].
- CHANGELOG 원문: "Fixed subagents sometimes forgetting their most recent work when they were messaged or resumed right after finishing"
  (304) 서브에이전트가 끝난 직후에 메시지를 받거나 재개되면 가장 최근 작업을 때때로 잊던 결함이 수정되었습니다. R009는 완료 알림에 보고 본문이 없으면 한 턴 기다리고, 그래도 없으면 산출물을 실측한 뒤 `SendMessage`로 재요청하도록 안내합니다(`.claude/rules/MUST-parallel-execution.md` 「Result Aggregation」의 DETAIL 「Result Aggregation sentence (line 368) original wording」, e7541b31 기준 :368). 수정 전 버전에서는 이 재요청을 받은 서브에이전트가 직전 작업을 잊은 채 답했을 수 있습니다 [가설 — 수정 전 버전의 재요청 응답과 실제 산출물을 대조한 기록은 미관측]. 재요청 응답도 결정론적 ground-truth로 대조한다는 원칙(R018 「Member Completion Verification」, 제목 `.claude/rules/MUST-agent-teams.md` 「Member Completion Verification (deterministic ground-truth)」, e7541b31 기준 :501)은 그대로입니다.
- CHANGELOG 원문: "Fixed agent teams: approving a shutdown request from the main session no longer exits the whole CLI"
  (304) 메인 세션에서 shutdown 요청을 승인하면 CLI 전체가 종료되던 agent teams 결함이 수정되었습니다. 이 환경에서 R018은 `TeamCreate` 부재로 비활성입니다(`.claude/rules/MUST-agent-teams.md` 「Detection」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」, e7541b31 기준 :22; e7541b31 기준 :30). 같은 파일 「Detection」의 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」(e7541b31 기준 :22)는 이름 붙인 `Agent` 스폰이 세션의 암묵적 팀의 팀원이 된다고 기록하지만, 그 팀원에게서 shutdown 요청이 오는지는 관측하지 않았습니다 [가설 — 이름 붙인 팀원의 shutdown 요청을 메인에서 승인한 뒤 CLI가 유지되는지로 판정].
- CHANGELOG 원문: "Improved responsiveness and throughput when many subagents are running at the same time"
  (304) 많은 서브에이전트가 동시에 실행될 때의 응답성과 처리량이 개선되었습니다. R009의 동시 실행 상한 "5 concurrent (soft default: 4)"(`.claude/rules/MUST-parallel-execution.md` 「Execution Rules」의 DETAIL 「Execution Rules table (lines 188-193) original wording」, e7541b31 기준 :190)는 프로젝트 정책이므로 이 개선으로 바뀌지 않으며, 같은 파일의 Stability Testing Protocol(제목 「Stability Testing Protocol」(e7541b31 기준 :256), 본문 「Stability Testing Protocol」의 DETAIL 「Stability line (line 258) original wording」(e7541b31 기준 :258))이 정한 축소 기준도 그대로입니다.
- CHANGELOG 원문: "Improved the `claude -p` invalid-settings warning: a file that did not load lists only what stopped it, and long lists are capped per file"
  (304) `claude -p`의 잘못된 settings 경고가 개선되어, 로드되지 않은 파일은 로드를 막은 원인만 나열하고 긴 목록은 파일별로 상한을 둡니다. 이 저장소의 `playwright-compress` 훅은 훅 안에서 `claude -p`를 호출하지만 stderr를 `2>/dev/null`로 버리므로(`.claude/hooks/scripts/playwright-compress.sh:54`) 이 경고의 형식 변경은 그 훅의 출력에 닿지 않습니다. R010이 기록한 project/local `defaultMode: "bypassPermissions"` 무시 WARN(`.claude/rules/MUST-orchestrator-coordination.md` 「Self-Check (MUST)」의 DETAIL 「defaultMode ignored measurement evidence」, e7541b31 기준 :625, `--debug-file` 실측, DETAIL 주석 안)이 이 경고와 같은 출력인지는 관측하지 않았습니다 [가설 — `claude -p`로 무시 WARN을 재현해 stderr와 debug 파일의 형식을 대조하면 판정].

### 컨텍스트 · compaction · 도구 검색

- CHANGELOG 원문: "Fixed a "Context limit reached" or "Prompt is too long" error after stopping a turn while Claude Code was compacting a conversation the API had rejected as too long"
  (304) API가 너무 길다고 거부한 대화를 Claude Code가 compaction하는 도중 턴을 중지하면 "Context limit reached" 또는 "Prompt is too long" 오류가 나던 결함이 수정되었습니다. R013은 같은 "Prompt is too long" 계열 수정을 v2.1.269/273·v2.1.274 노트로 기록하고 있으며(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」, e7541b31 기준 :99; e7541b31 기준 :101), 이번 수정은 그중 턴 중지 경로를 다룹니다. 무인 `/fsd` 실행은 사람이 턴을 중지하지 않으므로 이 경로의 대상이 아니라고 봅니다 [가설 — 무인 실행 중 compaction 도중의 인터럽트 발생 기록으로 판정].
- CHANGELOG 원문: "Fixed `CLAUDE_CODE_AUTO_COMPACT_WINDOW=200k` silently setting a 100K window: the variable now accepts `k` and `M` suffixes like `--autocompact`, and warns when a value is out of range or ignored"
  (304) `CLAUDE_CODE_AUTO_COMPACT_WINDOW=200k`가 조용히 100K 창을 설정하던 결함이 수정되어, 이제 이 변수가 `--autocompact`처럼 `k`·`M` 접미사를 받고 범위를 벗어나거나 무시되는 값에는 경고합니다. 관측한 범위에서 이 저장소에는 이 변수와 `--autocompact` 사용이 보이지 않습니다(`git grep -n -E 'CLAUDE_CODE_AUTO_COMPACT_WINDOW|--autocompact' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` rc=1). R013의 백분율 임계값은 창 크기에 따라 절대 토큰량이 달라지므로(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 주석 안 v2.1.223+ 노트, e7541b31 기준 :91), 사용자 환경에서 이 변수에 접미사 값을 넣었다면 수정 전 버전의 실효 창은 원문 예시처럼 의도와 달랐을 수 있습니다 [가설 — 사용자 환경의 변수 값은 미관측].
- CHANGELOG 원문: "Changed tool search to be on by default behind a custom `ANTHROPIC_BASE_URL`; a 400 or 422 from the gateway is retried without it"
  (304) custom `ANTHROPIC_BASE_URL` 뒤에서도 도구 검색이 기본으로 켜지고, 게이트웨이가 400 또는 422를 돌려주면 도구 검색 없이 재시도합니다. 이 저장소의 두 settings에는 `ANTHROPIC_BASE_URL` 설정이 보이지 않습니다(`git grep -n 'ANTHROPIC_BASE_URL' -- .claude/settings.json templates/.claude/settings.json .claude/hooks` rc=1, 두 파일의 `jq -c '.env // {} | keys'` = `[]`). 관측한 범위(`git grep -n 'ANTHROPIC_BASE_URL' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 그 밖의 참조는 룰 버전 노트 서술 네 곳(`.claude/rules/MUST-orchestrator-coordination.md` 「Background Agent Permission Mode (`/bg` flow)」의 HTML 주석 안 v2.1.178+·v2.1.181+ 노트(e7541b31 기준 :663; e7541b31 기준 :665), `.claude/rules/MUST-safety.md` 「On Violation」의 DETAIL 「v2.1.246/251+ credential transmission boundary」, e7541b31 기준 :55, `.claude/rules/MAY-optimization.md` 「Efficiency」의 DETAIL 「v2.1.275/276+ CHANGELOG misc fixes」, e7541b31 기준 :120 — 네 곳 모두 HTML 주석 안)과 그 `templates/` 미러, 그리고 `wiki/rules/r005.md:74`·`:129`의 요약입니다. 2.1.305는 도구 검색과 관련된 2.1.304 회귀를 수정했으나 원문은 대상 변경을 특정하지 않으므로, 이 항목과의 연결은 위 Scope-ceiling check에 적은 대로 [가설]입니다. R002 § 각주(`.claude/rules/MUST-permissions.md` 「Tool Permission Tiers」의 DETAIL 「Tool Permission Tiers original wording」의 § 각주, e7541b31 기준 :20)는 `ToolSearch`가 실행 환경에 없을 수 있다는 전제를 이미 두고 있습니다.

### Bash · 도구 · worktree

- CHANGELOG 원문: "Fixed Bash and PowerShell deleting a large command's output file when it could not be copied to the session's tool-results folder, unless the disk is full"
  (304) 큰 명령 출력 파일을 세션의 tool-results 폴더로 복사하지 못했을 때 Bash·PowerShell이 그 출력 파일을 삭제하던 결함이 수정되었습니다(디스크가 가득 찬 경우는 제외). R013의 v2.1.261 노트는 command 출력이 인라인 상한을 넘으면 파일로 저장된다는 전제에서 `bashOutputMaxChars`를 기본값으로 올리지 않고 독립적인 exit-code 조회를 우선하도록 안내합니다(`.claude/rules/SHOULD-ecomode.md` 「Context Budget Management」의 DETAIL 주석 안 v2.1.261+ 노트, e7541b31 기준 :97). 수정 전 버전에서는 파일로 넘어간 큰 출력이 복사 실패 시 사라질 수 있었으므로, 같은 줄의 exit-code 우선 지침은 그 경우에도 판정 근거를 남깁니다.
- CHANGELOG 원문: "Fixed `rm -r` of a mounted drive or a folder at its top level (`/Volumes`, `/media`, WSL's `/mnt/c`) not getting the safety prompt that `rm -rf /Applications` gets"
  (304) 마운트된 드라이브나 그 최상위 폴더(`/Volumes`, `/media`, WSL의 `/mnt/c`)에 대한 `rm -r`이 `rm -rf /Applications`가 받는 안전 프롬프트를 받지 못하던 결함이 수정되었습니다. R001은 광범위 삭제를 금지 작업으로 둡니다(`.claude/rules/MUST-safety.md` 「Prohibited Actions」, e7541b31 기준 :11). 이 플랫폼 프롬프트는 R001의 v2.1.261 노트(`.claude/rules/MUST-safety.md` 「On Violation」의 DETAIL 「v2.1.261+ rm -rf prompt coverage/diagram upload」, e7541b31 기준 :59, DETAIL 주석 안)가 서술한 위험 `rm` 프롬프트와 같은 defense-in-depth 성격이며, R001의 사전 확인·승인 의무를 대체하지 않습니다.
- CHANGELOG 원문: "Fixed `claude --worktree` removing the worktree and its branch without asking at exit when HEAD was detached or on another branch, which could lose commits"
  (304) HEAD가 detached이거나 다른 브랜치에 있을 때 `claude --worktree`가 종료 시 묻지 않고 worktree와 그 브랜치를 제거해 커밋을 잃을 수 있던 결함이 수정되었습니다. 관측한 범위에서 이 저장소의 `.claude/`와 `CLAUDE.md`에는 `claude --worktree` 호출이 보이지 않습니다(`git grep -n -F 'claude --worktree' -- .claude CLAUDE.md` rc=1). 더 넓은 검색 `git grep -n -E 'isolation: *"?worktree|--worktree|EnterWorktree' -- .claude CLAUDE.md`에서 `--worktree`에 걸리는 줄은 `.claude/hooks/scripts/destructive-git-guard.sh`의 tier 1 `kw restore` 분기(`${GIT_PFX}restore([[:space:]]+--` 패턴 줄)이며, 이 줄의 `--worktree`는 `git restore`의 플래그를 가리는 가드 패턴입니다. 같은 검색에서 worktree를 만드는 스킬 경로는 `omcustom-auto-improve`의 `EnterWorktree` 사용입니다(`.claude/skills/omcustom-auto-improve/SKILL.md:59`). `EnterWorktree` 경로가 같은 종료 처리를 거치는지는 관측하지 않았습니다 [가설 — `EnterWorktree`로 만든 worktree에서 브랜치를 바꾼 뒤 종료해 브랜치가 남는지로 판정]. 이 결함은 R001의 미병합 브랜치 삭제 승인 의무(「Destructive Git Commands」, 제목 `.claude/rules/MUST-safety.md` 「Destructive Git Commands (Working Tree Loss Risk)」, 785dc94a 기준 :14)와 같은 위험 부류입니다.
- CHANGELOG 원문: "Fixed `claude --help` text for `--tools`, `--resume`, `--debug`, `--json-schema`, `--disable-slash-commands`, `--system-prompt-snapshot` and `claude update` to match actual behavior"
  (304) `--tools`·`--resume`·`--debug` 등의 `claude --help` 설명이 실제 동작에 맞게 고쳐졌습니다. R010은 `--dangerously-skip-permissions`의 의미를 CC 2.1.289의 `claude --help` 출력으로 인용하는데(`.claude/rules/MUST-orchestrator-coordination.md` 「Universal bypassPermissions」의 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」, e7541b31 기준 :588), 이 플래그는 원문의 정정 목록에 들어 있지 않습니다. R002 ‡ 각주의 `--tools` 근거는 help 텍스트가 아니라 CHANGELOG 2.1.162 문장입니다(`.claude/rules/MUST-permissions.md` 「Tool Permission Tiers」의 DETAIL 「Tool Permission Tiers original wording」, e7541b31 기준 :18). 따라서 두 인용의 근거는 이번 정정으로 바뀌지 않습니다.
- CHANGELOG 원문: "Removed the notes from `claude plugin validate` that predicted where a mod's hooks would run"
  (304) `claude plugin validate`가 mod 훅이 실행될 위치를 예측해 보여 주던 안내가 제거되었습니다. R017은 스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행하도록 안내합니다(`.claude/rules/MUST-sync-verification.md`의 보이는 문장 "스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행합니다"). 이 명령의 출력은 종료 코드로 판정하는 파싱 게이트이고 스킬 개수의 출처가 아니며(같은 파일 「v2.1.330 measurement note」 DETAIL 주석), 개수 대조는 `ls -1d .claude/skills/*/ | wc -l`이 맡습니다. 제거된 것은 mod 훅에 관한 안내이며, 관측한 범위에서 저장소에는 mod 디렉토리가 보이지 않습니다(`git ls-files | grep -i -E '(^|/)mods?/'` 0줄). 따라서 R017의 개수 대조와 파싱 게이트 판정에는 영향이 없다고 봅니다 [가설 — mod의 배치 위치 규약은 확인하지 않았으며, 2.1.303과 2.1.304의 검증 출력을 비교하면 판정].

기타 55건 — 이 저장소 비해당으로 판단한 항목입니다: mods·plugin API(`tool.check`의 `decider: "person"`·`e.isReadOnly`, `settings.read` 계층, mod 재로드·버튼·공유, 먼저 실행된 플러그인이 mod 훅을 건너뛸 때의 transcript 줄), `/auto-mode-setup`, `/claude-api` 스킬 갱신, Pro·Max 재개 사용량 경고, 조직 정책 갱신·Consumer Terms·`/privacy-settings`, Linux sandbox `denyRead` glob, `CLAUDE_CODE_TRANSCRIPT_LOCAL_GC`, Cowork·Remote Control·Claude Desktop 전용 항목, SDK·desktop 세션의 context usage 확인 대기, LLM gateway `context_management` 오류, server-managed settings로 전달된 OpenTelemetry 설정, Write 결과의 경로 표시, 이미지 이름의 idle pipe를 기다리는 Read의 인터럽트, `/effort` 표시, 다중 선택 질문 메모 절단·transcript `{`/`}`·agents view Ctrl+C·compaction 요약의 도구 이름 표시 같은 터미널 UI, `/usage`·`/artifacts`·`/fast` 표시, auto mode 세션 파일 크기, SDK·headless의 큰 compacted 세션 재개 속도, 긴 대화의 메모리 사용, 나머지 VSCode 항목과 Self-hosted runner·Windows·Cloud sessions·Claude Tag·Code Review 항목. 기능어 표본 검색(`git grep -n -i -o -E 'auto-mode-setup|managed-agents|TRANSCRIPT_LOCAL_GC|remote.control|denyRead|privacy-settings|context_management|OTEL_|OpenTelemetry|Cowork|tool\.check|settings\.read|reload-skills|/effort|/usage|/artifacts|/fast([^a-z]|$)|isReadOnly|cleanupPeriodDays|self-hosted' -- .claude CLAUDE.md .github package.json`)의 히트 파일은 `.claude/rules/` 아래 11개와, 룰 밖의 다섯 파일입니다. 룰 밖 히트 가운데 OpenTelemetry는 `monitoring-setup` 스킬과 그 메타데이터(`.claude/ontology/skills.yaml`, `.claude/skills/intent-detection/patterns/agent-triggers.yaml`)입니다. 그 스킬의 「CC 버전 분기 안내」 절(`.claude/skills/monitoring-setup/SKILL.md:22`)은 2.1.282부터 project·local 설정에 적힌 OpenTelemetry 변수가 무시된다고 적습니다(`:24`의 마스터 스위치·endpoint·내용 캡처 변수; `enable` 절의 `:60`도 같은 취지). `enable` 절(`:28`)은 2.1.282 미만에서는 `.claude/settings.local.json`(`:34`), 2.1.282 이상에서는 user-scope `~/.claude/settings.json`과 셸 export(`:73`, `:74`)를 안내합니다. 다만 Upgrade Path는 버전 구분 없이 `.claude/settings.local.json`을 안내하고(`:193` "In settings.local.json env:"), `trajectory-otel on` 절차도 `.claude/settings.local.json`을 쓰라고 적되(`:306`) 같은 기능의 Activation Notes(`:381`)가 2.1.282부터는 `enable`·`disable`의 2.1.282 이상 분기처럼 적용하라고 덧붙입니다. 따라서 그 스킬이 안내하는 경로들은 이 항목의 대상인 server-managed settings 경로와 다릅니다. 나머지 두 파일은 부분 문자열 일치입니다(`.claude/skills/research/SKILL.md:292`, `:294`의 "risks/efforts"·"risk/effort", `CLAUDE.md`의 HTML 주석 안 cc-token-saver 표 행(68cf466b 기준)에 있는 `/usage-view`). 룰 파일 11개의 히트는 문맥별로 판정하지 않았고, 기능어가 없는 성능·표시 항목도 검색으로 판정하지 않았습니다 [가설 — 항목별 저장소 측정은 위 본문 항목에 한해 실행했습니다]. 실측: `gh release view v2.1.304 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 76건 중 위 본문 21건을 다뤘으므로 76 − 21 = 55건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 관측한 범위에서 행동 변화를 위해 룰·CLAUDE.md·에이전트·훅을 바꿔야 한다고 확정한 항목은 없습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄). 위 compaction 항목에 적은 R013 스킬 개수의 차이(v2.0.3 시점 "115개" 대 디렉토리 계수 114개)는 카운트 동기화 사안(R017 「Count Sync」)이라 이 절의 반영 범위에 넣지 않았고, v2.0.5(#1877)에서 114개로 정정되었습니다. 위 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.305 (2026-10-20)

> Issue: #1868 — Claude Code v2.1.305 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 2.1.306~2.1.310의 CHANGELOG 절을 각각 잘라 "2.1.305"와 "Revert"를 검색했습니다. "Revert"는 다섯 절 모두에서 0건이었고, "2.1.305"는 2.1.307 절의 한 문장에서 나타났습니다. 그 문장은 "Changed the `axScreenReader` setting and `CLAUDE_AX_SCREEN_READER` in a settings `env` block to apply only from user, managed or `--settings` settings (since 2.1.305)"이며, 스크린 리더 설정의 적용 범위를 좁히는 내용이라 아래 본문 항목을 되돌리거나 좁히지 않습니다. 이 저장소의 두 settings에는 `env` 키가 없습니다(`jq -c '.env // {} | keys'` = `[]`, `.claude/settings.json`·`templates/.claude/settings.json`). 릴리즈 게시 시각은 2026-10-20T20:46:50Z입니다(`gh release view v2.1.305 -R anthropics/claude-code --json publishedAt`). 릴리즈 노트의 최상위 불릿 38줄은 CHANGELOG 2.1.305 절의 최상위 불릿 38줄과 순서까지 같습니다(python3 목록 비교 결과 identical).

### 도구 검색 · 설정 · MCP · 시작 경고

- CHANGELOG 원문: "Fixed every request failing on Vertex, Bedrock and other providers when the endpoint or a gateway rejects tool search, and behind gateways with ToolSearch disallowed or left out of `--tools` (a 2.1.304 regression): Claude Code now retries without it"
  (305) 2.1.304의 회귀로, 엔드포인트나 게이트웨이가 도구 검색을 거부하는 Vertex·Bedrock 등 provider에서, 그리고 `ToolSearch`를 금지하거나 `--tools`에서 뺀 게이트웨이 뒤에서 모든 요청이 실패하던 결함이 수정되었고, 이제 도구 검색 없이 재시도합니다. 원문은 회귀를 일으킨 2.1.304 변경을 특정하지 않습니다. 이 저장소의 두 settings에는 provider나 게이트웨이를 고르는 `env` 설정이 보이지 않으며(위 `jq` 결과 `[]`), `.claude/settings.json`의 permission `deny` 규칙도 0개입니다(`jq -c '.permissions.deny // [] | length' .claude/settings.json` = 0). 사용자 환경이 2.1.304에서 이 조건에 해당했는지는 관측하지 않았습니다.
- CHANGELOG 원문: "Fixed `/effort` and `/autocompact` settings not applying when the model name differed from a `modelOverrides` value by letter case or a `[1m]` tag"
  (305) 모델 이름이 `modelOverrides` 값과 대소문자나 `[1m]` 태그에서 다를 때 `/effort`·`/autocompact` 설정이 적용되지 않던 결함이 수정되었습니다. 이 저장소의 두 settings에는 `modelOverrides`가 보이지 않습니다(`git grep -n modelOverrides -- .claude/settings.json templates/.claude/settings.json` rc=1). R006은 `[1m]` 접미사를 1M 컨텍스트 표기로 안내하므로(`.claude/rules/MUST-agent-design.md`의 「Tier 2」 `[1m]` 접미사 문장, e7541b31 기준 :62), `modelOverrides`를 쓰는 사용자 환경에서는 이 표기 차이가 결함 조건이었을 수 있습니다 [가설 — 사용자 환경의 `modelOverrides` 값은 미관측].
- CHANGELOG 원문: "Improved MCP consent dialogs so an Enter meant for the prompt is less likely to be taken as Accept"
  (305) 프롬프트에 입력하려던 Enter가 MCP 동의 대화상자의 Accept로 받아들여질 가능성이 줄었습니다. 이 저장소는 `.mcp.json`에 프로젝트 MCP 서버 2개를 두며(`jq -c '.mcpServers | keys' .mcp.json` = `["eraser","ontology-rag"]`), `.claude/settings.json`에서 `enableAllProjectMcpServers: true`와 `enabledMcpjsonServers: ["ontology-rag"]`를 설정합니다(`jq -c '{enableAllProjectMcpServers, enabledMcpjsonServers}' .claude/settings.json`). 이 설정이 적용되는 환경에서는 프로젝트 MCP 서버의 동의 대화상자가 뜨지 않는다고 봅니다 [가설 — 프로젝트 settings의 이 두 키가 현재 CC에서 적용되는지는 미관측이며, 새 클론에서 대화형 세션을 시작해 동의 대화상자 표시 여부로 판정].
- CHANGELOG 원문: "Fixed startup warnings printing as raw text above the logo: they now go to the debug log, and permission rules that restrict nothing show as warning rows under the banner"
  (305) 시작 경고가 로고 위에 원문 텍스트로 찍히던 문제가 수정되어 이제 debug log로 가고, 아무것도 제한하지 않는 permission 규칙은 배너 아래 경고 행으로 표시됩니다. R010이 기록한 project/local `defaultMode: "bypassPermissions"` 무시 WARN은 `claude -p --debug-file`의 debug 파일에서 관측된 것입니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Self-Check (MUST)」 DETAIL 「defaultMode ignored measurement evidence」 (68cf466b 기준 :625), DETAIL 주석 안). 그 WARN이 대화형 시작 화면에도 찍혔는지는 관측하지 않았으므로, 이 변경 뒤에도 해당 확인은 debug 파일로 합니다 [가설 — 대화형 시작 화면과 debug log를 함께 보면 판정]. 이 저장소의 `.claude/settings.json` permission은 allow 17개·deny 0개·ask 0개입니다(`jq -c '.permissions | {allowN:(.allow//[]|length), denyN:(.deny//[]|length), askN:(.ask//[]|length)}' .claude/settings.json`). R010에 따르면 2.1.257부터 project/local의 `defaultMode: "bypassPermissions"`는 무시됩니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (68cf466b 기준 :588)). 같은 줄의 `claude -p` init `permissionMode` 실측 규칙(CC 2.1.289, 2026-10-06)에 따르면, 이 저장소처럼 project에 그 값이 있으면(`jq -r '.permissions.defaultMode' .claude/settings.json` = bypassPermissions) 그 범위는 `default`로 귀결되어 user 값이 `bypassPermissions`가 아닌 한 `default`가 되고, user가 `bypassPermissions`이면 `bypassPermissions`로 남습니다. local 범위의 다른 값(같은 줄의 실측은 `default`, `acceptEdits`이며, `auto`는 2.1.257 CHANGELOG상 무시되나 미측정 `[가설]`, `plan`·`dontAsk`는 미측정)은 여전히 적용되어 project·user 값보다 우선하며, managed 설정과 실행 플래그도 원천입니다. 따라서 유효 모드는 기기마다 다르며, 대화형 세션의 결과는 R010이 `-p` 결과와 조정하지 않은 `[가설]`로 둡니다. 이 allow 규칙이 "restrict nothing" 경고 행으로 표시되는지는 관측하지 않았습니다 [가설 — 유효 모드를 기록한 대화형 세션의 시작 배너 경고 행으로 판정].

### 서브에이전트 · 팀원 · worktree · Workflow

- CHANGELOG 원문: "Fixed new worktrees in a bare repository sometimes starting from local HEAD instead of the default branch, and unchanged subagent worktrees sometimes not being cleaned up"
  (305) bare 저장소의 새 worktree가 기본 브랜치 대신 로컬 HEAD에서 때때로 시작하던 결함과, 바뀌지 않은 서브에이전트 worktree가 때때로 정리되지 않던 결함이 수정되었습니다. 이 저장소는 bare 저장소가 아닙니다(`git rev-parse --is-bare-repository` = false). 관측한 범위에서 frontmatter로 worktree 격리하는 에이전트는 보이지 않으며(`git grep -n -E '^isolation:' -- '.claude/agents/*.md'` 결과는 `.claude/agents/sec-codeql-expert.md:8`의 `sandbox` 한 건), 작성 기기의 작업 트리에서 조사 시점에 관측한 `git worktree list`는 1줄(메인 작업 트리)이었으며, 이 값은 체크아웃마다 다른 로컬 상태입니다. 서브에이전트 worktree 정리 결함은 호출 단위 `isolation: "worktree"` 위임에서 관련된다고 봅니다 [가설 — 호출 단위 worktree 위임 뒤 `git worktree list`의 잔존 줄로 판정].
- CHANGELOG 원문: "Fixed Claude naming the wrong model for a subagent's work after the subagent switched to a fallback model"
  (305) 서브에이전트가 fallback 모델로 바뀐 뒤 Claude가 그 서브에이전트 작업의 모델을 잘못 말하던 결함이 수정되었습니다. R009는 병렬 스폰 표시에 `[N] {subagent_type}:{model}` 형식을 쓰고(`.claude/rules/MUST-parallel-execution.md`의 「Display Format」 DETAIL 「Display Format sentence (line 290) original wording」 (e7541b31 기준 :290)), R006의 v2.1.247 버전 노트(`.claude/rules/MUST-agent-design.md`의 「Tier 3」 절 안 `v2.1.247+` 노트, e7541b31 기준 :81, HTML 주석 안)는 서브에이전트가 첫 호출의 model 404에서 세션의 fallback model chain을 쓴다고 기록합니다. 스폰 표시의 모델은 요청한 모델이며, 수정 전 버전에서는 fallback 전환 뒤 Claude가 서술한 실행 모델이 틀렸을 수 있습니다 [가설 — 서브에이전트 트랜스크립트의 `message.model` 값과 Claude의 서술을 대조하면 판정].
- CHANGELOG 원문: "Fixed cloud sessions and teammates not telling Claude when a compaction had to leave the oldest messages out of its summary to fit"
  (305) compaction이 요약 크기에 맞추려고 가장 오래된 메시지를 요약에서 빼야 했을 때 cloud 세션과 팀원이 이를 Claude에 알리지 않던 결함이 수정되었습니다. 이 환경에서 팀원은 이름 붙인 `Agent` 스폰으로 생깁니다(`.claude/rules/MUST-agent-teams.md`의 「Detection」 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (e7541b31 기준 :22)). 수정 전 버전에서는 오래 실행된 팀원 세션의 Claude가, compaction이 초기 위임 지시를 포함할 수 있는 가장 오래된 메시지를 요약에서 뺀 사실을 통보받지 못했을 수 있습니다 [가설 — 팀원 compaction에서 메시지 누락이 실제로 일어났는지는 미관측]. R018의 결정론적 완료 검증 원칙(「Member Completion Verification」, 제목 `.claude/rules/MUST-agent-teams.md`의 「Member Completion Verification (deterministic ground-truth)」 제목 (e7541b31 기준 :501))은 그대로입니다.
- CHANGELOG 원문: "Fixed Workflow resume re-running already-completed `pipeline()` and `parallel()` agents instead of serving them from the run's journal"
  (305) Workflow resume이 이미 완료된 `pipeline()`·`parallel()` agent를 실행 journal에서 제공하지 않고 다시 실행하던 결함이 수정되었습니다. R009의 v2.1.269/271 버전 노트(`.claude/rules/MUST-parallel-execution.md`의 「Execution Rules」 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 (e7541b31 기준 :206), HTML 주석 안)는 Workflow 스크립트 내부의 `parallel()`/`pipeline()` fan-out을 `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS`가 규율한다고 적습니다. 관측한 범위에서 `.claude/skills`에는 `pipeline(`·`parallel(` 호출이 보이지 않으므로(`git grep -n -E '(^|[^[:alnum:]_])(pipeline|parallel)\(' -- .claude/skills` rc=1) 스킬이 배포하는 Workflow 스크립트 경로의 영향은 관측되지 않았습니다. 사용자가 작성한 Workflow 스크립트를 수정 전 버전에서 resume했다면 완료된 agent가 다시 실행되어 비용과 부수효과가 중복되었을 수 있습니다 [가설 — 해당 Workflow의 resume 기록으로 판정].

### 무인 실행 · Bash

- CHANGELOG 원문: "Added `CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS` so unattended retry mode (`CLAUDE_CODE_RETRY_WATCHDOG`) notices a usage limit that was lifted before its reset"
  (305) 무인 재시도 모드(`CLAUDE_CODE_RETRY_WATCHDOG`)가 리셋 전에 해제된 사용량 한도를 알아차리도록 `CLAUDE_CODE_RETRY_WATCHDOG_USAGE_LIMIT_RECHECK_MS`가 추가되었습니다. 관측한 범위에서 이 저장소의 settings와 스킬은 `CLAUDE_CODE_RETRY_WATCHDOG`를 설정하지 않습니다(`git grep -n -E 'CLAUDE_CODE_RETRY_WATCHDOG' -- .claude/skills .claude/settings.json templates/.claude/settings.json` rc=1). 관측한 범위(`git grep -n 'RETRY_WATCHDOG' -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 그 밖의 참조는 R018 v2.1.260 버전 노트 서술(`.claude/rules/MUST-agent-teams.md`의 DETAIL 「SendMessage/Teams reliability and maxTurns version notes (v2.1.222~274), original wording」(현재 「Cost Awareness」 절 앞) (e7541b31 기준 :549), HTML 주석 안)과 그 `templates/` 미러, 그리고 `wiki/rules/r018.md:161`의 영어 요약입니다. 무인 `/fsd`를 이 재시도 모드로 실행하는 사용자 환경에서 관련된다고 봅니다 [가설 — 사용자 환경의 환경 변수 설정은 미관측].
- CHANGELOG 원문: "Fixed Bash commands on a full disk failing with a raw `ENOSPC` file path: the error now says the disk is full and that nothing ran"
  (305) 디스크가 가득 찬 상태의 Bash 명령이 원시 `ENOSPC` 파일 경로로 실패하던 문제가 수정되어, 이제 디스크가 가득 찼고 아무것도 실행되지 않았다고 알립니다. R020 「Failure/Interrupt Report ≠ Actual Failure」(제목 `.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure」 제목(현재 제목에서 "(reverse direction)" 접미가 빠짐) (e7541b31 기준 :524))는 도구의 실패·중단 보고도 ground-truth로 확인하도록 요구합니다. 원문에 따르면 이 오류에서는 명령이 실행되지 않았으므로, 이 메시지를 받은 경우 그 명령의 부분 산출물보다 디스크 여유 공간을 먼저 확인합니다. 실행 도중 디스크가 차서 끊긴 명령은 별개 경우이며, 2.1.309 CHANGELOG의 "a Bash command cut off by a full disk now says so and names the folder to free up" 문장이 다룹니다. 그 경우에는 명령이 부분 실행되었으므로 부분 산출물이 확인 대상입니다.

기타 28건 — 이 저장소 비해당으로 판단한 항목입니다: Linux `sandbox.allowNestedUserNamespaces`, cloud session·SDK `setMcpServers`의 MCP 서버 교체, 예약된 Cowork cloud 세션의 WebFetch 승인 대기, Remote Control `/resume` 항목·spawn-mode 안내, `/usage`·스크린 리더·`/artifacts` 같은 터미널 UI, mod `Image`·docked pane, managed `allowedMcpServers`의 `managed-mcp.json` 필터, Claude Desktop이 경로로 마운트한 플러그인의 `allowManagedPermissionRulesOnly` 처리, Self-hosted runner·VSCode·Cloud sessions·Claude Tag·Code Review 항목. 기능어 표본 검색(`git grep -n -i -o -E 'allowNestedUserNamespaces|setMcpServers|allowedMcpServers|deniedMcpServers|managed-mcp|allowManagedPermissionRulesOnly|spinnerVerbs|axScreenReader|screen reader|iTerm|docked pane|Cowork|remote.control|/usage|/artifacts|self-hosted|alwaysLoad' -- .claude CLAUDE.md .github package.json`)의 히트 파일은 `.claude/rules/` 아래 9개와 `CLAUDE.md` 하나이며, `CLAUDE.md`의 히트(e7541b31 기준)는 cc-token-saver 표 행에 있는 `/usage-view`의 부분 문자열 일치입니다. 룰 파일 9개의 히트는 문맥별로 판정하지 않았고, 기능어가 없는 표시 항목도 검색으로 판정하지 않았습니다 [가설 — 항목별 저장소 측정은 위 본문 항목에 한해 실행했습니다]. 실측: `gh release view v2.1.305 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 38건 중 위 본문 10건을 다뤘으므로 38 − 10 = 28건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 관측한 범위에서 행동 변화를 위해 룰·CLAUDE.md·에이전트·훅을 바꿔야 한다고 확정한 항목은 없습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄). 위 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.306 (2026-10-21)

> Issue: #1867 — Claude Code v2.1.306 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 이 절의 `awk` 명령이 읽는 `CHANGELOG.md`는 저장소 루트의 같은 이름 파일이 아니라 `gh api -H 'Accept: application/vnd.github.raw' repos/anthropics/claude-code/contents/CHANGELOG.md > CHANGELOG.md`로 받은 Claude Code CHANGELOG입니다. 이 절의 상한 루프는 빈 파일이나 저장소 루트 `CHANGELOG.md`(커밋 82a7e4c6의 파일)로 실행해도 0 여덟 줄을 출력하므로(2026-10-25 측정), 받은 파일의 크기(`wc -c CHANGELOG.md`)와 대상 절 머리(`grep -c -E '^## 2\.1\.(307|308|309|310)$' CHANGELOG.md` = 4, 위 두 파일에서는 0)를 먼저 확인합니다. 2.1.307·2.1.308·2.1.309·2.1.310 CHANGELOG 절을 각각 잘라 `2.1.306` 문자열과 "Revert"를 검색한 결과 네 절 모두 두 문자열이 0건이었으므로(`for v in 2.1.307 2.1.308 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -F -e 2.1.306; awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -i revert; done` 출력 0 여덟 줄), 이 릴리즈의 두 항목을 되돌리거나 좁히는 문장은 관측되지 않았습니다. 같은 compaction 영역의 후속 항목은 `for v in 2.1.307 2.1.308 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -n -i compact; done` 검색에서 여섯 줄이 걸렸습니다(절 머리 줄을 1행으로 센 번호): 307:11("Autocompact is thrashing" 오류 일부, PDF 페이지·이미지·큰 도구 결과를 많이 읽는 턴), 307:12(cloud 세션 재시작 뒤 `/autocompact` 창), 309:14(매우 큰 중첩 CLAUDE.md 아래 파일을 읽은 뒤 반복 compaction), 309:38(compaction이 일어난 턴의 남은 artifact 업데이트마다 권한을 묻던 결함), 310:11(비대화형 세션(`-p`, Agent SDK)에서 트랜스크립트 파일이 매우 클 때 compaction 중 메모리 사용), 그리고 310:6 "Fixed compaction after a "Prompt is too long" error keeping too much of a conversation with dense text, such as base64 or SVG, so the next request could fail again"입니다. 여섯 줄 모두 롤백이 아니며 아래 MCP 세션 오류 보고 항목과 조건이 다른 별개 수정·개선입니다(310:11만 "Improved", 나머지 다섯 줄은 "Fixed"). 릴리즈 게시 시각은 2026-10-21T03:16:31Z입니다(`gh release view v2.1.306 -R anthropics/claude-code --json publishedAt`).

### MCP · compaction 오류 보고

- CHANGELOG 원문: "Fixed an API error being replaced by "prompt is too long", and an unneeded compaction, in sessions with many MCP tools"
  (306) MCP 도구가 많은 세션에서 API 오류가 "prompt is too long"으로 바뀌어 보고되던 결함과 불필요한 compaction이 일어나던 결함이 함께 수정되었습니다. 원문의 인과 방향은 실제 API 오류가 "prompt is too long"으로 대체된 것이므로, 306 이전 MCP 도구가 많은 세션에서 본 "prompt is too long" 보고는 컨텍스트 초과의 증거가 아니었을 수 있고, 같은 조건의 세션에서 일어난 compaction도 필요해서 일어난 것이 아니었을 수 있습니다. R013은 다른 조건의 "Prompt is too long" 결함 수정을 기록하고 있습니다. (269) 노트는 auto-compaction이 요약할 완전한 이전 대화 교환이 없을 때(주로 매우 큰 프롬프트를 쓰는 SDK 세션)의 경우이고(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (8174bf0b 기준 :99), 당시 보이는 텍스트), (274) 노트는 훅 주도 세션(활성 `/goal` 등)에서 컨텍스트가 다시 넘칠 때의 경우입니다(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (8174bf0b 기준 :101), 당시 보이는 텍스트). 5600fc87 기준 이 저장소의 `.mcp.json`은 서버 2개(`ontology-rag` stdio, `eraser` http)를 정의했습니다(`git show 5600fc87:.mcp.json`). user 범위 설정이나 claude.ai 커넥터가 더하는 MCP 도구는 저장소 사실이 아니므로 세지 않았고, 원문이 "many"의 기준 수치를 밝히지 않으므로 이 저장소를 쓰는 세션이 결함 조건에 해당했는지는 [가설 — 306 이전 트랜스크립트에서 MCP 도구가 많은 세션의 "prompt is too long" 사례와 실제 컨텍스트 크기를 대조하면 판정 가능]입니다. 이 재해석은 실패·중단 보고도 ground-truth를 확인하기 전에는 실패로 단정하지 않는다는 R020 「Failure/Interrupt Report ≠ Actual Failure」 본문(`.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure」 본문(역방향 설명 문단은 한 문장으로 압축됨) (8174bf0b 기준 :526), 당시 보이는 텍스트)과 같은 계열의 진단 함의입니다. R013 임계값은 창 대비 백분율이므로(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 (8174bf0b 기준 :91)) 이 수정으로 바뀌지 않습니다.

### 중첩 `claude -p` 실행

- CHANGELOG 원문: "Fixed `claude -p` inside cloud sessions reporting "Not logged in" when started without the session's environment variables"
  (306) cloud 세션 안에서 세션의 환경 변수 없이 시작된 `claude -p`가 "Not logged in"을 보고하던 결함이 수정되었습니다. 이 저장소 코드에서 `claude -p` 호출은 같은 줄 검색 `git grep -n -P '(\bclaude\b|CLAUDE[A-Z_]*BIN)[^\n]*?\s-p(\s|$|")' 5600fc87 -- '*.sh' '*.bash' '*.ts' '*.js' '*.mjs' '*.cjs' '*.py' '*.yml' '*.yaml' '.husky/*'`와 줄 이음 검색 `git grep -n -P -A1 '(\bclaude\b|CLAUDE[A-Z_]*BIN)[^\n]*\\\s*$' 5600fc87 -- '*.sh' '*.bash' '*.ts' '*.js' '*.mjs' '*.cjs' '*.py' '*.yml' '*.yaml' '.husky/*'`로 5600fc87 기준 관측한 범위에서 네 계열(미러·테스트를 뺀 파일 5개)에 나타났습니다. 첫째, 훅 `.claude/hooks/scripts/playwright-compress.sh:54`가 `claude -p --model haiku`로 브라우저 MCP 출력을 요약하며, 이 훅은 `.claude/settings.json`의 `playwright-compress.sh` 훅 항목에 `mcp__playwright__.*|mcp__claude-in-chrome__.*` matcher로 배선되어 있습니다. 둘째, Web UI 서버 `packages/serve/src/lib/server/claude-cli.ts:40`, `:86`, `:117`, `:174`가 `` `claude -p ${escapeShellArg(prompt)} --no-input` `` 명령 문자열을 조립합니다. 셋째, `agora` 스킬의 `.claude/skills/agora/scripts/reviewers.sh:168`~`:169`와 `.claude/skills/agora/scripts/judge.sh:223`~`:224`가 변수 바이너리 `"$AGORA_CLAUDE_BIN"` 뒤의 이음 줄에서 `-p`를 넘깁니다. 넷째, `infra/hada-scout/scout-runner.sh:109`가 `timeout "${SCOUT_TIMEOUT}" claude -p`를 실행합니다. 이 파일은 v2.0.27(#1982)에서 삭제되었습니다. 같은 줄 검색의 나머지 히트는 `templates/` 아래 미러(`playwright-compress.sh:54`)와 테스트 주석(`tests/unit/core/hooks-scripts.test.ts`의 `Offline stub for \`claude -p --model haiku\`` 주석)이고, 이음 줄 검색의 나머지 히트는 `templates/` 아래 `agora` 미러(같은 줄 번호)와 다음 줄이 `-p`가 아닌 줄(`.claude/hooks/scripts/adaptive-harness-scan.sh:12`와 그 미러, `.github/workflows/ci.yml:336`~`:337`, `tests/unit/skills/agora-scripts.test.ts:373`의 주석)입니다. 이 검색은 코드 확장자 파일에서 같은 줄과 바로 다음 이음 줄의 형태만 잡으므로 다른 변수명·배열 인자 형태의 호출은 놓칠 수 있으며, 배열 인자 형태 검색(`git grep -n -P "['\"]claude['\"]\s*,\s*\[|['\"]-p['\"]" 5600fc87 -- '*.ts' '*.js' '*.mjs' '*.py' ':!**/*.test.ts'`)은 0건이었습니다. `agora`의 두 스크립트는 각자의 `run_sanitized`로 `AGORA_` 접두 환경 변수만 제거해 자식 프로세스를 띄우며(`.claude/skills/agora/scripts/reviewers.sh:49`~`:53`, `:151`; `.claude/skills/agora/scripts/judge.sh:52`~`:56`, `:177`), `AGORA_CLAUDE_BIN`의 기본값은 `claude`입니다(`reviewers.sh:15`, `judge.sh:20`). `playwright-compress.sh`는 출력이 3000자 이상일 때만 요약을 시도하고(`:44`~`:48`), `claude -p`가 0이 아닌 코드로 끝나면 원본 입력을 그대로 돌려줍니다(`:54`~`:58`). 다만 "Not logged in" 상태의 `claude -p`가 0으로 끝난다면 결과는 두 갈래로 나뉩니다. 그 문구를 stdout에 낸다면 그 문구가 요약이 되고, stdout이 비었다면(stderr 출력은 `:54`의 `2>/dev/null`이 버림) 빈 문자열이 요약이 됩니다. 원본에 `:51`의 패턴 `ref="[^"]*"`(큰따옴표로 감싼 `ref=` 값)과 일치하는 값이 있었다면, 두 갈래 모두 요약에 없는 그 값들이 `:61`~`:74`에서 `[Preserved refs]` 줄로 덧붙습니다. 어느 갈래든 최종 요약이 `:80`~`:81`에서 훅 출력의 `tool_response`·`updatedMCPToolOutput` 값이 됩니다 [가설 — 로그아웃 상태 `claude -p`의 exit code와 stdout으로 판정]. 그 값이 실제 MCP 도구 결과를 대체하는지는 v2.1.296 절이 실측하지 않았다고 기록한 최상위 `updatedMCPToolOutput` 키의 적용 여부에도 달려 있습니다 [가설 — v2.1.296 절과 같이 훅 적용 전후 MCP 도구 결과를 비교하면 판정]. 이 저장소를 cloud 세션에서 실행하는지, 위 자식 프로세스들이 "세션의 환경 변수 없이 시작된" 조건에 해당하는지는 관측하지 않았습니다 [가설 — cloud 세션에서 브라우저 MCP 도구를 호출한 뒤 훅이 요약을 돌려주는지 원본을 돌려주는지 306 전후로 비교하면 판정 가능].

기타 0건 — 이 저장소 비해당 항목은 없습니다. 실측: `gh release view v2.1.306 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 2건 중 위 본문 2건을 다뤘으므로 2 − 2 = 0건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 관측한 범위에서 훅·설정 변경이 필요하다고 확정한 항목은 없습니다. 첫 항목은 진단 해석에 관한 것입니다. 둘째 항목의 `playwright-compress.sh`는 `claude -p`가 0이 아닌 코드로 끝나는 경우 원본을 반환하도록 작성되어 있으나(1ce7232e 기준 `.claude/hooks/scripts/playwright-compress.sh:54`~`:58`), 로그아웃 상태에서 0으로 끝나는 경우의 동작(문구가 stdout에 나오는 갈래와 stdout이 비는 갈래)과 그 결과가 실제 MCP 도구 결과를 대체하는지는 위 [가설]입니다. → 대체 여부는 2026-12-31 CC 2.1.358에서 실측했습니다: 당시 형태의 출력은 결과를 대체하지 않습니다(v2.1.296 절의 후속 실측).
- 306 이전 버전에서 MCP 도구가 많은 세션의 "prompt is too long" 보고나 compaction을 진단할 때는 컨텍스트 초과로 단정하기 전에 실제 컨텍스트 크기와 원래 API 오류를 먼저 확인합니다. 룰 변경 제안은 없습니다(R016: CC 지식은 이 가이드에 둡니다).
- (306) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.307 (2026-10-21)

> Issue: #1870 — Claude Code v2.1.307 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 이 절의 `awk` 명령이 읽는 `CHANGELOG.md`는 저장소 루트의 같은 이름 파일이 아니라 `gh api -H 'Accept: application/vnd.github.raw' repos/anthropics/claude-code/contents/CHANGELOG.md > CHANGELOG.md`로 받은 Claude Code CHANGELOG이며, 빈 파일이나 저장소 루트 `CHANGELOG.md`(커밋 82a7e4c6의 파일)로도 상한 루프가 0만 출력하므로(2026-10-25 측정) 대상 절 머리(`grep -c -E '^## 2\.1\.(308|309|310)$' CHANGELOG.md` = 3)를 먼저 확인합니다. 2.1.308·2.1.309·2.1.310 CHANGELOG 절을 각각 잘라 `2.1.307` 문자열과 "Revert"를 검색한 결과 세 절 모두 두 문자열이 0건이었으므로(`for v in 2.1.308 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -F -e 2.1.307; awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -i revert; done` 출력 0 여섯 줄), 이 릴리즈 항목을 되돌리거나 좁히는 문장은 관측되지 않았습니다. 아래 본문 항목의 핵심어 일부로 309·310 절을 검색하면(`for v in 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -n -i -E 'keychain|sleep|idempotent|thrash|compact|safety_event|\[1m\]|recently[- ]denied|unparseable|axScreenReader'; done`) 309 절 14·38행과 310 절 3·6·11행이 걸립니다(절 머리 줄을 1행으로 센 번호). 310:3은 Monitor 도구 항목으로 "sleep" 단어가 일치했을 뿐 MCP 연결 중 절전과는 무관합니다. compaction 히트 가운데 309:14(매우 큰 중첩 CLAUDE.md 아래 파일을 읽은 뒤 세션이 반복 compaction하던 결함, 크기 한도를 넘는 중첩 CLAUDE.md는 이제 앞부분만 로드)가 아래 "Autocompact is thrashing" 항목과 가장 가까운 후속 항목이지만, 원인 조건이 다른 별개 수정이며 307 항목을 되돌리거나 좁히지 않습니다. 309:38(compaction이 일어난 턴의 남은 artifact 업데이트마다 권한을 묻던 결함), 310:6(base64·SVG 같은 밀도 높은 텍스트가 있는 대화에서 "Prompt is too long" 오류 뒤의 compaction, 이 가이드 v2.1.306 절의 범위 확인 문단이 원문을 인용)도 별개 수정이고, 310:11(비대화형 세션(`-p`, Agent SDK)에서 트랜스크립트 파일이 매우 클 때 compaction 중 메모리 사용)은 별개 개선("Improved")입니다. 위 핵심어 검색의 정규식은 본문 항목의 핵심어를 모두 담지 않습니다. 빠진 핵심어(fork, stop reason, background, `CLAUDE_AX_SCREEN_READER`)로 같은 두 절을 검색한 `for v in 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -n -i -E 'fork|stop reason|background|AX_SCREEN_READER'; done`은 309 절 42·52행과 310 절 5·25행을 돌려주며, 각각 세션보다 오래 산 백그라운드 명령에서 Linux 샌드박스 write deny가 풀리던 결함, 번들 dataviz 스킬의 `apca(text, background)` 함수, `cleanupPeriodDays`가 매우 클 때의 백그라운드 정리, Claude Tag 번들 목록의 백그라운드 새로 고침이라 307 항목을 되돌리거나 좁히지 않습니다. MCP 인접 항목은 `for v in 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -n -E 'MCP'; done`에서 309 절 5·6행과 310 절 14행이 걸립니다. 309:5(`--mcp-config`로 넘긴 MCP 설정 파일을 샌드박스 명령·자동 승인 편집이 고칠 수 있던 결함), 309:6(print·SDK 세션에서 비활성화된 MCP 서버가 나중의 권한 프롬프트로 다시 연결되던 결함), 310:14(비대화형 세션에서 서버의 elicitation에 답이 없는 채로 타임아웃된 MCP 도구 호출의 오류 문구 변경)는 307 본문의 MCP 항목(키체인 잠금, 연결 중 절전, HTTP 호출 이중 전송)과 대상이 다른 별개 항목입니다. 두 보조 검색도 핵심어 표본이므로 다른 표현으로 쓰인 후속 항목은 놓칠 수 있습니다. 릴리즈 게시 시각은 2026-10-21T22:17:02Z입니다(`gh release view v2.1.307 -R anthropics/claude-code --json publishedAt`).

### 모델 · 컨텍스트 · compaction

- CHANGELOG 원문: "Fixed requests failing with a model-not-found error when `CLAUDE_CODE_DISABLE_1M_CONTEXT` is set and the model is an alias with the `[1m]` suffix, such as `opus[1m]`"
  (307) `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 설정된 상태에서 모델이 `opus[1m]`처럼 `[1m]` 접미사가 붙은 별칭이면 요청이 model-not-found 오류로 실패하던 결함이 수정되었습니다. R013은 이 환경 변수가 native 1M 창 모델을 auto-compaction으로 200K에 유지한다고 기록하고(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 안 `**v2.1.223+**` 노트 (8174bf0b 기준 :91), 8174bf0b에서는 보이는 텍스트였고 a9ee9700에서는 HTML 주석 안), R006은 `[1m]` 접미사를 1M 창 활성화 표기로 설명합니다(`.claude/rules/MUST-agent-design.md`의 "Suffix `[1m]` (e.g."로 시작하는 문장, 보이는 텍스트). 저장소가 추적하는 파일 범위에서 에이전트 frontmatter의 `model:` 값은 `claude-sonnet-5-5` 42개, `claude-opus-5-5` 5개, `haiku` 3개이고(`git grep -h -E '^model:' 5600fc87 -- '.claude/agents/*.md' | sort | uniq -c`), `[1m]` 표기는 `.claude/agents`·`.claude/settings.json`·`templates/.claude/settings.json`에서 0건이며(`git grep -n -F '[1m]' 5600fc87 -- .claude/agents .claude/settings.json templates/.claude/settings.json` 출력 없음), `CLAUDE_CODE_DISABLE_1M_CONTEXT`는 tracked 설정 두 파일에 없습니다(`git grep -c CLAUDE_CODE_DISABLE_1M_CONTEXT 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1). 검색을 코드·설정 확장자 일부로 넓힌 `git grep -n -F -e '[1m]' -e 'CLAUDE_CODE_DISABLE_1M_CONTEXT' 5600fc87 -- '*.sh' '*.bash' '*.ts' '*.js' '*.mjs' '*.py' '*.yml' '*.yaml' '*.json' '.husky/*'`에서도 환경 변수는 0건이고, `[1m]` 히트는 주석(`.claude/hooks/scripts/audit-log.sh:29`와 그 미러)과 테스트 파일의 줄(`tests/unit/core/hooks-scripts-shape.test.ts`의 입력 픽스처 `resolvedModel: 'claude-opus-5[1m]'`, 같은 파일의 단언 `expect(entry?.model).toBe('claude-opus-5[1m]')`, `tests/unit/core/template-validation.test.ts`의 JSDoc 주석 "extended-context marker (e.g. `claude-opus-4-6[1m]`)", 같은 파일 `Agent frontmatter` 블록의 단언 입력 배열 항목 `'claude-opus-4-6[1m]',`)입니다. 이 pathspec 밖에도 `.toml`·`.jq`·`.rs`·`.svelte` 같은 추적 확장자가 있으나, `.md`만 뺀 `git grep -n -F -e '[1m]' -e 'CLAUDE_CODE_DISABLE_1M_CONTEXT' 82a7e4c6 -- . ':!*.md'`도 같은 6줄을 돌려줍니다. 따라서 관측한 범위에서 저장소가 추적하는 설정만으로는 이 결함의 두 조건이 함께 만들어지지 않습니다. 다만 이 환경 변수와 모델 별칭은 셸 환경, user 범위 설정, gitignore된 `.claude/settings.local.json`(`git check-ignore -v --no-index .claude/settings.local.json` 결과 `.gitignore:40:.claude/*`)에서도 정해질 수 있으므로, 실제 해당 여부는 기기마다 다릅니다. 유지보수자 기기에서의 관측(2026-10-25, CC 2.1.310)으로는 셸 환경 변수가 설정되지 않았고(`[ -n "${CLAUDE_CODE_DISABLE_1M_CONTEXT+x}" ]` 거짓), user·local 설정 파일의 `CLAUDE_CODE_DISABLE_1M_CONTEXT`·`[1m]` 계수도 0이었습니다(`command grep -c -F -e CLAUDE_CODE_DISABLE_1M_CONTEXT ~/.claude/settings.json .claude/settings.local.json`, `command grep -c -F -e '[1m]' ~/.claude/settings.json .claude/settings.local.json`). R002가 기록한 이 저장소 실행 환경의 `claude-opus-5[1m]`(`.claude/rules/MUST-permissions.md`의 `**실측 (2026-08-15) + CHANGELOG v2.1.277**` 줄, HTML 주석 안)은 `claude -p --output-format stream-json` init 이벤트의 `tools` 배열을 측정한 기록(같은 파일의 "**실측 (2026-08-15 — "로 시작하는 줄, HTML 주석 안)에 실행 모델로 함께 적힌 값이며, 그 기록은 이 모델 ID를 어디서 읽었는지 밝히지 않습니다. 이 값은 `opus[1m]` 별칭을 골라 나온 값일 수도 있습니다. 그러나 그 측정 기록에는 `CLAUDE_CODE_DISABLE_1M_CONTEXT` 설정 여부가 적혀 있지 않으므로 이 결함 조건의 증거로 쓰지 않습니다. 수정 뒤 이 조합이 어떤 창 크기로 실행되는지는 원문이 밝히지 않습니다 [가설 — 환경 변수를 켜고 `opus[1m]`으로 시작한 세션의 `/context` 창 크기를 확인하면 판정 가능].
- CHANGELOG 원문: "Fixed some "Autocompact is thrashing" errors in turns that read many PDF pages, images or other large tool results"
  (307) PDF 페이지·이미지·그 밖의 큰 도구 결과를 많이 읽는 턴에서 나던 "Autocompact is thrashing" 오류 일부가 수정되었습니다. 원문이 "some"으로 범위를 한정하므로 이 조건의 턴에서도 이 오류가 모두 해소되었다고 보지 않습니다. 관측한 범위(`git grep -n -i thrashing 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 0건)에서 5600fc87 기준 이 저장소의 룰·스킬·훅은 이 오류 문구를 참조하지 않았습니다. R013 컨텍스트 예산 임계값은 창 대비 백분율이므로(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 (8174bf0b 기준 :91)) 이 수정으로 바뀌지 않습니다.

### MCP

- CHANGELOG 원문: "Fixed MCP servers showing "needs authentication" in `claude -p` on macOS while the login keychain was locked; they now say why, and the next run after an unlock connects without a new sign-in"
  (307) macOS에서 로그인 키체인이 잠긴 동안 `claude -p`의 MCP 서버가 "needs authentication"으로 표시되던 결함이 수정되어, 이제 MCP 서버가 그 이유를 알려주고, 잠금 해제 뒤의 다음 실행은 새 로그인 없이 연결됩니다. 5600fc87 기준 `.mcp.json`의 `eraser`는 `url`과 `type: "http"`만 가진 원격 서버 정의였으므로(`git show 5600fc87:.mcp.json`의 14~17행), 저장소 설정만으로는 이 서버가 키체인에 자격 증명을 두는 인증을 거치는지 알 수 없습니다. `/fsd` 스킬은 세션이 무인(`claude -p`, 예약 실행)이라 자기 페이싱이 필요할 때 `/goal`·`/loop`를 호출하는 경로를 권장하며(`.claude/skills/fsd/SKILL.md:173`), 저장소 코드가 `claude -p`를 직접 띄우는 예로는 `agora` 스킬의 `.claude/skills/agora/scripts/reviewers.sh:168`~`:169`(`"$AGORA_CLAUDE_BIN"` 뒤 이음 줄의 `-p`)가 있습니다. 이런 `claude -p` 실행이 macOS에서 로그인 키체인이 잠긴 동안 이뤄졌고 그때 MCP 서버가 "needs authentication"으로 보였다면, 원인 하나가 키체인 잠금이었을 수 있습니다 [가설 — 키체인이 잠긴 macOS에서 `claude -p`의 MCP 상태 메시지를 306과 307에서 비교하면 판정 가능]. 원문은 잠금 해제 뒤의 다음 실행이 연결된다고 적을 뿐 잠긴 동안 연결된다고 적지 않으므로, 무인 실행의 MCP 의존 단계는 계속 연결 상태를 실측합니다.
- CHANGELOG 원문: "Fixed MCP servers being reported as timed out, and staying failed in headless runs, when a macOS or Linux computer went to sleep while they were connecting"
  (307) MCP 서버가 연결되는 도중 macOS·Linux 컴퓨터가 절전에 들어가면 타임아웃으로 보고되던 결함과, 그때 headless 실행에서는 실패 상태로 남던 결함이 수정되었습니다. R004는 절전·연결 끊김·서버 오류로 mid-stream 절단된 서브에이전트 응답이 자동으로 이어진다는 (257) 노트를 두고 있으며(`.claude/rules/SHOULD-error-handling.md`의 「Recovery」 DETAIL 「## Recovery original wording」 (8174bf0b 기준 :30), 당시 보이는 텍스트), 이 수정은 같은 절전 계열이지만 대상이 MCP 연결 단계라는 점이 다릅니다. 307 이전 macOS·Linux에서 MCP 서버가 연결 중 "timed out"으로 보고되었다면 서버 장애가 아니라 연결 중 절전이 원인이었을 수 있고, 그 실행이 headless(`claude -p`)였다면 원문상 실패 상태가 그대로 남는 결과까지 이어졌을 수 있습니다 [가설 — 실패 시각과 시스템 절전 기록(`pmset -g log`)을 대조하면 판정 가능]. 원문이 전송 방식을 한정하지 않으므로 5600fc87 기준 `.mcp.json`의 두 서버(stdio `ontology-rag`, http `eraser`, `git show 5600fc87:.mcp.json`) 중 어느 쪽이 해당했는지는 구분하지 않았습니다.
- CHANGELOG 원문: "Fixed HTTP MCP tool calls being sent twice when the connection closed mid-call; only read-only or idempotent tools are now retried"
  (307) 호출 도중 연결이 닫히면 HTTP MCP 도구 호출이 두 번 전송되던 결함이 수정되어, 이제 읽기 전용이거나 멱등인 도구만 재시도됩니다. 5600fc87 기준 `.mcp.json`의 두 서버 중 HTTP 전송은 `eraser`(15~16행)였고 `ontology-rag`는 stdio였습니다(4행, `git show 5600fc87:.mcp.json`). 어떤 `eraser` 도구가 읽기 전용·멱등으로 분류되는지는 저장소 설정에서 알 수 없습니다. 307 이전에는 호출 도중 연결이 닫힌 경우 멱등이 아닌 도구 호출(예: 생성 계열)도 두 번 전송되어 중복 산출물을 남겼을 수 있습니다 [가설 — 중복 산출물 유무는 확인하지 않음]. 307 이후 멱등이 아닌 도구는 재시도되지 않으므로, 같은 상황에서 그 호출이 원격에 반영됐는지는 원격 상태를 확인한 뒤 재호출 여부를 정하는 것이 안전합니다 [가설 — 재시도하지 않는 경우의 오류 보고 형태는 원문이 밝히지 않음].

### 권한 · auto mode · 설정 범위

- CHANGELOG 원문: "Fixed `/permissions` > Recently denied not showing the denied shell command, and auto mode's local classifier ignoring an approval from there when it checks a retried command; approving a row now names the command, not its description"
  (307) `/permissions` > Recently denied에 거부된 셸 명령이 표시되지 않던 결함과, auto mode의 로컬 classifier가 재시도된 명령을 검사할 때 그 화면에서 한 승인을 무시하던 결함이 수정되었고, 이제 행을 승인하면 설명이 아니라 명령 자체가 지정됩니다. R015는 "allow 규칙으로는 safety-classifier 차단이 해소되지 않습니다"라고 적고 사용자 직접 실행(`!`)이나 차단 트리거 제거를 안내합니다(`.claude/rules/MUST-intent-transparency.md`의 「Destructive Operation Approval Persistence (Generalized)」 DETAIL 「original wording」 (8174bf0b 기준 :138), 당시 보이는 텍스트). 307 이전에 auto mode에서 "Recently denied에서 승인했는데도 재시도가 다시 막혔다"는 관측이 있었다면 로컬 classifier가 재시도된 명령을 검사하며 그 승인을 무시한 결함이었을 수 있습니다. 원문은 로컬 classifier의 재시도 검사만 언급하므로, 이 화면 승인이 R015가 말하는 safety-classifier 차단까지 해소하는지는 [가설 — Recently denied에서 승인한 명령을 auto mode에서 재시도해 차단 여부를 확인하면 판정 가능]입니다. 관측한 범위(`git grep -n -i -E 'recently[- ]denied|recent denials' 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 8줄)에서 5600fc87 기준 이 화면에 관한 기록은 룰 파일의 경우 모두 HTML 주석 안에 있었습니다: R002의 ARCHIVED 주석 두 줄(`.claude/rules/MUST-permissions.md`의 「Agent Tool Permission Mode」 아래 ARCHIVED 주석(v2.1.191+) (8174bf0b 기준 :65), 같은 곳 ARCHIVED 주석(v2.1.193+) (8174bf0b 기준 :67), 자동 주입되지 않음), R001의 HTML 주석(`.claude/rules/MUST-safety.md`의 「On Violation」 뒤 말미 HTML 주석 시작줄 (8174bf0b 기준 :200)에서 열리는 주석 안의 그 주석의 v2.1.193+ 노트 (8174bf0b 기준 :201), 자동 주입되지 않음), 그리고 이 세 줄의 `templates/` 미러입니다. 나머지 2줄은 위키 사본(`wiki/rules/r002.md:75`, `:77`)입니다. 이 중 R002 `:65`는 v2.1.191부터 Recently-denied 탭이 승인한 거부 항목을 닫을 때 유지한다고 기록하며, 이번 수정은 그 탭에서 한 승인이 auto mode 로컬 classifier의 재시도 검사에서 무시되던 결함을 다룹니다. 저장소가 추적하는 project 설정의 `permissions.defaultMode`는 `bypassPermissions`입니다(`git show 5600fc87:.claude/settings.json | jq -r '.permissions.defaultMode // "unset"'`). R010은 2.1.257+에서 project 범위의 `bypassPermissions`가 무시되어 그 범위가 `default`로 귀결된다고 `claude -p` 실측으로 기록하고, 대화형 세션의 결과는 `[가설]`로 남깁니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (8174bf0b 기준 :588), 당시 보이는 텍스트). 실효 모드는 저장소 밖의 user·managed 범위 설정과 실행 플래그에도 좌우되므로, auto mode에서만 해당하는 두 번째 결함이 이 저장소를 쓰는 세션에 해당하는지는 기기마다 다르며 여기서 단정하지 않습니다.
- CHANGELOG 원문: "Changed the `axScreenReader` setting and `CLAUDE_AX_SCREEN_READER` in a settings `env` block to apply only from user, managed or `--settings` settings (since 2.1.305)"
  (307) `axScreenReader` 설정과 settings `env` 블록의 `CLAUDE_AX_SCREEN_READER`가 user·managed·`--settings` 설정에서만 적용되도록 바뀌었으므로, project(`.claude/settings.json`)·local(`.claude/settings.local.json`) 범위에 적은 값은 적용 대상이 아닙니다. 이 설정은 2.1.208 CHANGELOG 절이 화면 낭독기 모드를 추가하면서 안내한 것이므로(`awk '/^## /{v=$2} /axScreenReader/{print v}' CHANGELOG.md` 결과 2.1.208과 2.1.307 두 절), 원문 괄호의 "(since 2.1.305)"는 도입 시점이 아니며 그 정확한 뜻은 원문만으로 확정하지 않습니다. 5600fc87 기준 저장소가 추적하는 파일에서는 이 키가 쓰이지 않았습니다(`git grep -n -i -E 'axScreenReader|AX_SCREEN_READER' 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 0건). gitignore된 `.claude/settings.local.json`과 user 범위 설정은 저장소 사실이 아니므로 이 결론의 근거에 넣지 않았습니다. project·local 범위 값이 무시되거나 그 범위로는 켤 수 없는 설정의 예로는 다음이 있으며, 이 항목이 같은 계열에 더해집니다. R010은 2.1.257+에서 project·local의 `defaultMode: "bypassPermissions"`가 무시되고 `"auto"`도 같은 CHANGELOG에 따라 무시된다고 적으며 `auto`는 미측정 `[가설]`로 둡니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (8174bf0b 기준 :588), 당시 보이는 텍스트). `monitoring-setup` 스킬은 2.1.282부터 project·local 설정의 OpenTelemetry 변수 중 export를 켜거나 endpoint를 지정하거나 내용을 캡처하는 변수가 무시된다고 적습니다(`.claude/skills/monitoring-setup/SKILL.md:24`). 2.1.232 CHANGELOG는 `sandbox.ripgrep`을 user·managed·`--settings`에서만 적용하도록 바꿨고, R002는 이를 HTML 주석 안 버전 노트로 기록합니다(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL 1항 (8174bf0b 기준 :99), 「Permission-check CC version notes (historical/diagnostic)」 DETAIL 시작줄 (8174bf0b 기준 :85)에서 열리는 DETAIL 주석 안, 자동 주입되지 않음). 같은 주석 안의 (2.1.222) 노트는 Remote Control auto-start를 repo-local 설정으로는 켤 수 없고 끄는 것만 가능하다고 적습니다(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL 3항 (8174bf0b 기준 :93), HTML 주석 안).

### 서브에이전트 · 도구 호출 · 백그라운드

- CHANGELOG 원문: "Improved fork subagents launched together: each is now told which launch is its own, so forks are much less likely to try to start each other's work"
  (307) 함께 실행된 fork 서브에이전트가 이제 각자 어느 실행이 자기 것인지 전달받으므로, 서로의 작업을 시작하려 할 가능성이 크게 줄었습니다. R010은 「Parallel Delegation — Sibling-Agent Disclosure」 절(제목 `.claude/rules/MUST-orchestrator-coordination.md`의 「Parallel Delegation — Sibling-Agent Disclosure」 제목 (8174bf0b 기준 :493))의 표에서 병렬 스폰 프롬프트마다 동시 실행 에이전트 수·각자 담당 범위·"자기 담당 범위만 기준으로 보고" 지시를 명시하도록 요구합니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Parallel Delegation — Sibling-Agent Disclosure」 DETAIL 「original wording (pre-#1970 visible text)」 (8174bf0b 기준 :517), 당시 보이는 텍스트). 원문의 개선은 함께 실행된 각 fork에게 자기 실행이 어느 것인지 알려주는 것이며 형제의 담당 범위나 보고 범위 지시를 대신한다고 적지 않으므로, R010의 고지 의무는 그대로 둡니다. v2.1.232+에서 `subagent_type: "fork"` 서브에이전트가 전체 대화와 prompt cache를 상속한다는 기록은 R009의 DETAIL 주석 안에 있습니다(`.claude/rules/MUST-parallel-execution.md`의 「Execution Rules」 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 시작줄 (8174bf0b 기준 :197)에서 열리는 `<!-- DETAIL: CC version notes (v2.1.224-v2.1.273) + Fable 5 note` 주석의 「Execution Rules」 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 안 v2.1.232+ 노트 (8174bf0b 기준 :200), 자동 주입되지 않음). 관측한 범위(`git grep -n -E 'subagent_type: *"?fork|"fork"' 5600fc87 -- .claude/skills .claude/agents` 출력 없음)에서 스킬·에이전트 정의는 fork 서브에이전트를 지정하지 않으므로, 이 개선은 오케스트레이터가 Agent 도구에서 직접 fork 여러 개를 함께 실행하는 경우에 해당합니다.
- CHANGELOG 원문: "Improved recovery from unparseable tool calls: Claude Code now retries the call up to twice before ending the turn with an error"
  (307) 파싱할 수 없는 도구 호출에서의 복구가 개선되어, 이제 Claude Code가 턴을 오류로 끝내기 전에 그 호출을 최대 두 번 재시도합니다. R018은 멤버 프롬프트가 크거나 여러 도메인에 걸치면 "malformed-parsing truncation" 위험이 있다며 약 5000토큰·단일 도메인 상한을 둡니다(`.claude/rules/MUST-agent-teams.md`의 「Member Prompt Size Cap」 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (8174bf0b 기준 :583), 당시 보이는 텍스트). 다만 R018 전체는 Detection이 No이면 휴면이고 R009/R010이 적용됩니다(`.claude/rules/MUST-agent-teams.md`의 「Detection」 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (8174bf0b 기준 :36), 당시 보이는 텍스트). 이 가이드의 「Known Platform Issues & Workarounds」 절에 있는 「Agent tool malformed parsing on long / special-character prompts (#1241)」 항목은 Agent 도구가 매우 길거나 특수문자가 많은 위임 프롬프트를 간헐적으로 파싱하지 못해 도구 호출을 `malformed`로 보고하는 증상과 그 우회책을 적고 있습니다. R018과 그 #1241 항목이 말하는 실패가 원문의 "unparseable tool calls"와 같은 실패인지는 확인하지 않았습니다 [가설 — 상한을 넘는 위임에서 파싱 실패가 307 전후로 턴 종료로 이어지는 빈도를 비교하면 판정 가능]. 같은 실패라 해도 원문은 재시도 두 번 뒤에는 턴을 오류로 끝낸다고 적으므로 상한과 우회책의 필요성은 남습니다. 또한 307 이후에는 파싱 실패가 재시도로 가려질 수 있으므로, 위임 결과 판정은 계속 R020 ground-truth로 합니다.
- CHANGELOG 원문: "Fixed subagent transcripts recording placeholder token usage and an empty stop reason for streamed responses"
  (307) 스트리밍 응답에 대해 서브에이전트 트랜스크립트가 자리표시용 토큰 사용량과 빈 stop reason을 기록하던 결함이 수정되었습니다. 5600fc87 기준 관측한 범위(`git grep -l -E 'transcript_path' 5600fc87 -- .claude/hooks`)에서 트랜스크립트 경로를 다루는 훅 스크립트는 `r007-r008-drift-advisor.sh`, `session-env-check.sh`, `task-outcome-recorder.sh` 세 개였고, `git grep -n -E 'stop_reason|input_tokens|output_tokens|"usage"|\.usage' 5600fc87 -- .claude/hooks .claude/statusline.sh`가 출력 없이 끝났으므로 관측한 범위에서 훅과 상태줄에 트랜스크립트의 토큰 사용량이나 stop reason을 파싱하는 코드는 나오지 않았습니다. 비용 경고 훅 `cost-cap-advisor.sh`는 트랜스크립트가 아니라 `/tmp/.claude-cost-${PPID}` 파일에서 비용을 읽습니다(`.claude/hooks/scripts/cost-cap-advisor.sh:10`, `:43`, 줄 번호는 1ce7232e 기준). `packages/eval-core/src/db/schema.ts:41`에 `input_tokens` 열이 있으나, `git grep -n -F -e inputTokens -e input_tokens 5600fc87 -- packages/eval-core/src ':!**/*.test.ts'`가 돌려준 것은 스키마·마이그레이션 정의 4줄(`db/schema.ts:41`, `:62`, `db/migrate.ts:40`, `:56`)이고 `git grep -n -P '\.usage\b|usage\?\.|message\.usage' 5600fc87 -- packages/eval-core/src`는 0건(rc=1)이어서, 그 값을 서브에이전트 트랜스크립트에서 채우는 경로는 이 이름들로는 찾지 못했습니다 [가설 — eval-core의 세션 수집 경로를 읽으면 판정 가능]. 307 이전 서브에이전트 트랜스크립트로 토큰을 사후 집계했다면 스트리밍 응답분은 자리표시 값이었을 수 있으므로, 그런 과거 집계는 근거로 쓰지 않습니다.
- CHANGELOG 원문: "Fixed a background command stopped through a connected app (such as the desktop app archiving an idle session) being reported to Claude as stopped by the user; the notice now names its output file"
  (307) 연결된 앱(예: 유휴 세션을 보관하는 데스크톱 앱)을 통해 중지된 백그라운드 명령이 Claude에게 사용자가 중지한 것으로 보고되던 결함이 수정되어, 이제 알림이 그 명령의 출력 파일을 지정합니다. R020 「Failure/Interrupt Report ≠ Actual Failure」 본문은 실패·중단 보고도 ground-truth를 확인하기 전에는 실패로 단정하지 않는다고 규정하며(`.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure」 본문(역방향 설명 문단은 한 문장으로 압축됨) (8174bf0b 기준 :526), 당시 보이는 텍스트), 이 결함은 중단의 주체가 잘못 보고되던 사례입니다. 307 이전에 "사용자가 중지함"으로 보고된 백그라운드 명령은 연결된 앱을 통해 중지된 경우라면 사용자 조치가 아니었으므로 사용자 의도의 근거로 쓰지 않습니다 [가설 — 이 저장소 사용자가 데스크톱 앱 등 연결된 앱으로 세션을 다루는지는 관측하지 않음]. 이제 알림이 출력 파일을 지정하므로, 중지된 명령이 어디까지 진행했는지는 그 파일을 읽어 확인하는 것이 R020의 ground-truth 원칙에 맞습니다.

### 텔레메트리

- CHANGELOG 원문: "Added the `claude_code.safety_event` OpenTelemetry event for each tool call a permission rule, auto mode, a safety check, a hook or the sandbox stopped, prompted or sent back"
  (307) 권한 규칙·auto mode·안전 검사·훅·샌드박스가 도구 호출을 멈추거나, 확인을 요청하거나, 되돌려 보낼 때마다 발생하는 `claude_code.safety_event` OpenTelemetry 이벤트가 추가되었습니다. 이 저장소의 `monitoring-setup` 스킬은 2.1.307이 속하는 「2.1.282 이상」 갈래(`.claude/skills/monitoring-setup/SKILL.md:58`)에서 `CLAUDE_CODE_ENABLE_TELEMETRY`·`OTEL_METRICS_EXPORTER`·`OTEL_LOGS_EXPORTER`를 console로 켜는 env 블록(`:66`~`:68`)을 user-scope 설정이나 셸 export로 배치하도록 안내합니다(`:73`~`:74`). 원문은 이 이벤트가 어느 exporter로 나가는지 밝히지 않으므로, 그 절차로 켠 console 출력에 이 이벤트가 나타나는지는 [가설 — 텔레메트리를 켠 세션에서 훅 차단 1건을 일으켜 console 출력에 `claude_code.safety_event`가 찍히는지 확인하면 판정 가능]입니다. R021 표는 Hard Block 훅으로 stage-blocker, dev-server tmux, rule-deletion-guard를 들었습니다(v2.0.7 기준 `.claude/rules/MUST-enforcement-policy.md`의 「Enforcement Tiers」 Hard Block 행(dev-server tmux 포함, v2.0.7 태그 커밋) (060613cd 기준 :19), 당시 보이는 텍스트; v2.0.8부터 dev-server는 이 행에서 빠져 현재 「Enforcement Tiers」 DETAIL 「Enforcement Tiers table (lines 17-26) original wording」 Hard Block 행(dev-server 제외 이후) (2afd06c0 기준 :19)는 stage-blocker, rule-deletion-guard입니다). 이 중 `exit 2`로 끝나는 차단 경로가 코드에서 확인되는 것은 `.claude/hooks/scripts/stage-blocker.sh:13`과 `.claude/hooks/scripts/rule-deletion-guard.sh`의 `exit 2` 경로(`legacy_check`의 차단 분기들과 분석기 차단 분기, 내용 앵커)이며(`git show 5600fc87:.claude/hooks/scripts/stage-blocker.sh | grep -n 'exit 2'`, `git grep -n 'exit 2' -- .claude/hooks/scripts/rule-deletion-guard.sh`), 이 이벤트는 이 두 훅이 도구 호출을 멈춘 경우를 세는 결정론적 소스 후보입니다. dev-server tmux 훅은 `.claude/settings.json`의 dev-server 인라인 명령(v2.0.7 기준 `:52`)이 `exit 1`로 끝나므로(`git show 060613cd:.claude/settings.json | awk 'NR==52' | grep -o -E 'exit [0-9]+'` = `exit 1`; v2.0.8에서 이 훅은 항상 `exit 0`인 advisory로 바뀌어 도구 호출을 멈추지 않고, 포그라운드 dev server가 tmux·run_in_background·nohup·`&` 밖에서 명령 위치로 시작될 때만 모델에 `additionalContext`를 전달하며 R021 Hard Block 행에서 빠집니다) 실제로 도구 호출을 멈추는지는 #1775 코멘트(https://github.com/baekenough/oh-my-customcode/issues/1775#issuecomment-6404861043)에서 실측되었습니다: PreToolUse 훅 `exit 1`은 도구가 실행되었고 훅 stderr는 모델에 전달되지 않았습니다(CC 2.1.310, `claude -p`, haiku, 1회 실행 — 조건이 좁은 단일 관측). 이 이벤트가 그 훅에 대해 기록되는지는 [가설 — 텔레메트리를 켠 세션에서 판정 가능]입니다. R010 「Subagent Scope-Creep STOP Protocol」의 2회 trip 계수(`.claude/rules/MUST-orchestrator-coordination.md`의 「Subagent Scope-Creep STOP Protocol」 › 「Core Rule」 DETAIL 「Core Rule original wording (pre-#1970 visible text)」 (2afd06c0 기준 :262), 당시 보이는 텍스트)에도 쓸 수 있을지는, 이 이벤트가 서브에이전트의 classifier trip을 다른 차단과 구분해 기록하는지 원문이 밝히지 않으므로 [가설 — 이벤트 속성에 차단 주체와 에이전트 식별자가 있는지 확인하면 판정 가능]입니다. R021 표의 `failure-ledger.sh`(`.claude/rules/MUST-enforcement-policy.md`의 「Enforcement Tiers」 DETAIL 「Enforcement Tiers table (lines 17-26) original wording」 Advisory 행(failure-ledger.sh) (2afd06c0 기준 :24), 당시 보이는 텍스트)는 PostToolUseFailure 훅으로 도구 실패를 원장에 남기는 별도 장치이며, 관측한 범위(`git grep -n safety_event 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 0건)에서 5600fc87 기준 이 저장소는 이 이벤트를 참조하지 않았습니다. v2.0.9(#1885)에서는 위 #1775 후속 프로브(https://github.com/baekenough/oh-my-customcode/issues/1775#issuecomment-6405197553, CC 2.1.310, `claude -p`, haiku, 1회 실행 — 조건이 좁은 단일 관측)와 공식 문서의 "Claude never sees stderr from a hook that exits 0."를 근거로, exit 0 stderr로만 경고하던 PreToolUse advisory 훅 6종(`destructive-git-guard.sh`, `model-escalation-advisor.sh`, `content-hash-validator.sh`의 Edit 경로, `agent-teams-advisor.sh`, `schema-validator.sh`, `git-delegation-guard.sh`)이 경고할 때 stdout JSON 1줄 `hookSpecificOutput.additionalContext`를 내도록 바뀌었습니다. 경고할 것이 없으면 아무것도 출력하지 않고, PreToolUse 경로의 stdin 패스스루는 없앴으며, 종료 코드는 계속 0입니다. 이 전환에 들지 않았던 StrategicCompact 카운터(v2.0.34까지 `hooks.json` 인라인 명령, v2.0.35부터 `strategic-compact-advisor.sh`, #2040)는 알림을 exit 0 stderr로만 내고 stdin을 패스스루했으며(e8924055 기준 `.claude/hooks/hooks.json:60`, 36678954 기준 `.claude/hooks/scripts/strategic-compact-advisor.sh:127`~`:130`), v2.0.36(#2053)부터 같은 규약을 따릅니다. 카운트가 `COMPACT_THRESHOLD`(기본 50)에 이를 때와 그 뒤 25회마다 stdout JSON 1줄 `hookSpecificOutput.additionalContext`를 내고, 그 밖에는 아무것도 출력하지 않으며, stdin은 읽어서 버리고 알림을 stderr에 쓰지 않습니다. 종료 코드는 계속 0입니다. 전환 전 발화 빈도는 최근 8개 세션의 메인 트랜스크립트를 샌드박스에서 재생해 쟀습니다. 첫 스냅샷은 도구 호출 2347건(Bash 입력 1187건, Bash·Write·Edit 입력 1196건)이었고, 이 값은 트랜스크립트가 자라기 전의 첫 스냅샷으로만 읽어야 합니다. `git-delegation-guard.sh`는 트랜스크립트가 늘어난 시점마다 같은 8개 세션의 메인 트랜스크립트로 다시 쟀습니다. 이력은 162/736(첫 실행, 중복 제거 없음), 163/740, 165/747 → 22(`tool_use` id로 중복 제거)이고, 현재 값은 최종 스크립트의 재생 결과인 전환 전 167 → 전환 후 23(입력 752건 중)입니다. 23건은 오탐 18건과 경계 사례 5건이고 명백한 진양성은 0건입니다. 오탐 18건은 산문·인용문·예시 14건, 이 훅의 머리말 문구를 다룬 브리프 1건, 버전 측정 참조로 쓴 `git tag` 2건, 키워드가 뒤에 오는 어순의 금지문 "(`git add`, `reset`, `restore` 금지)" 1건입니다. 경계 사례 5건은 에이전트에게 임시 픽스처·프로브 저장소 안에서 git commit/add를 실행하라고 한 경우입니다. 서브에이전트 트랜스크립트 746개에는 Agent 호출이 0건이므로 이 훅의 코퍼스는 성질상 메인 트랜스크립트뿐입니다. 전환 전 발화는 대부분 이 저장소가 위임 프롬프트에 요구하는 금지 목록과 `git branch --list` 사전 실측 리터럴에 반응한 것이었습니다. 제외 분류는 스크립트 머리말 기준으로 (a) 같은 줄에서 키워드 앞의 부정 토큰(영어 not·never·no·don't·avoid·without·forbidden·prohibited는 단어 단위이고 `--no-rebase`·`no-op` 같은 하이픈·밑줄 포함 단어는 제외하며, 한국어는 금지·말 것·하지 마 부분 문자열, 과하게 넓었던 단독 "않"은 뺐습니다), (b) 금지 블록(Forbidden·Prohibited·Do not·Don't·Never·Avoid·금지·하지 말 것으로 시작하는 머리말; 콜론 머리말은 콜론 뒤가 공백이나 줄 끝일 때만 인정하고 다음 빈 줄 또는 다음 비금지 라벨 줄(`Allowed: …`, `Steps:`, `**Steps**:`)까지이며 `Never: …` 같은 금지 라벨은 블록을 잇고(757건 재생에서 이 보강으로 결과가 바뀐 입력은 0건, 마지막 전체 측정은 167 → 23/752), 같은 단어로 시작하는 마크다운 제목은 제목 직후 빈 줄을 건너뛴 첫 문단 또는 목록만 덮고 빈 줄·다음 제목·라벨 줄에서 끝납니다; 한국어 머리말 단어는 경계가 필요해 `금지어`는 머리말이 아니며, ``` 펜스 안의 줄은 블록을 열거나 닫지 않습니다), (c) 읽기 전용 조회(`git branch --list|-l|--show-current|--contains|--all|--merged|--no-merged|-a|-r|-v|-vv`는 같은 명령에 -d·-D·--delete·-m·-M·-c·-C가 없을 때만, `git tag --list|-l|--contains|--points-at|--sort`, 그리고 명사로 쓰인 맨 `git tag`·`git branch`)입니다. 키워드는 앞뒤 경계를 요구해 `git merge-base`는 `git merge`에 걸리지 않고 "legit commit"은 `git commit`에 걸리지 않으며, 공백이 든 따옴표 인자를 포함한 `git -C <path>`·`git -c k=v` 옵션 묶음은 먼저 벗겨 `git -C /repo commit`을 `git commit`과 같게 다룹니다. 알려진 위음성 3종(부정어 뒤 같은 줄의 실제 명령, 빈 줄 없는 콜론 금지 블록이나 Forbidden 제목 아래 첫 문단·목록 안의 실제 명령, stop-list 단어가 뒤따라 명사로 읽히는 산문형 `git tag`·`git branch`)과 알려진 오탐 1종("git commit 금지" 어순)은 스크립트 머리말이 수용된 절충으로 적고 있으며, 4종 모두 2026-11-06에 픽스처로 재현했습니다(HEAD 7960acbd 작업 트리, 재현 입력은 침묵, 대조 입력은 경고: `Do not skip this: git commit now`·`Please git tag the release as v1.0`은 침묵하고 `Run git commit now`·`Please git tag v1.0`은 경고했으며, 빈 줄 없는 콜론 금지 블록 `Forbidden: editing .env` 바로 다음 줄에 이어 붙인 `Now run git commit -m x`는 침묵하고 머리말이 없는 `Now run git commit -m x`는 경고했으며, 오탐 `git commit 금지`는 경고했습니다; `general-purpose` 한 subagent_type과 키워드 `git commit`·`git push`·`git tag`만, stop-list 단어는 `the`만 시도했고 다른 값은 관측하지 않았습니다). 경고 문구는 조건형("… mentions '<keyword>' — if this delegates a git operation, route it to mgr-gitnerd (R010)")으로 바꿨습니다. 명백한 진양성이 없는데도 모델에 보이게 둔 이유는 설치된 프로젝트의 기저 비율이 이 저장소와 다르기 때문이라는 것이며 [가설 — 설치 프로젝트의 위임 프롬프트 분포 미측정]입니다. 세션 누적 횟수 줄은 횟수가 3 이상이고 원자적 마커 디렉터리 `/tmp/.claude-r010-threshold-${PPID}`를 이번 발화가 만들었을 때 세션당 한 번만 나옵니다. 상태가 필요 없는 훅의 메인 트랜스크립트 첫 스냅샷 결과는 `destructive-git-guard.sh` 0/1187(Bash 입력), `schema-validator.sh` 0/1196(Bash·Write·Edit 입력)이며, 이 "측정된 0"은 메인 트랜스크립트에 한정됩니다. 서브에이전트 트랜스크립트(Bash·Write·Edit 호출 9,875건)에서 재생하면 `destructive-git-guard.sh`는 4건 발화했고 그중에 실제 `git branch -D`가 있었으며, `schema-validator.sh`는 17건 발화했는데 15건이 일반 절대 경로에 걸린 "recursive delete from root" 오탐이었습니다. v2.0.9는 이 패턴을 루트 자체로 좁혔습니다(`rm\s+-rf\s+["']?/["']?(\s|\*|[;&|)]|$)`, 곧 선택적 따옴표로 감싼 `/`와 `/*`이며 `/tmp/x` 같은 일반 절대 경로는 계속 무시합니다). `destructive-git-guard.sh`는 `git reset --hard`, 단축 플래그 묶음에 `f`가 든 `git clean`(`-f`·`-df`·`-xdf`·`-fdX` 등)과 `--force`, `checkout -- .`·`*`·`/`, `branch -D`를 감지하고, `git restore`는 경로 하나만 준 형태를 포함해 어떤 형태든 감지합니다(R001이 `--source` 없는 `git restore <path>`를 파괴적으로 보기 때문입니다). `git clean -nf`도 git은 dry run으로 다루지만 보수적으로 발화하고, `-n`·`--dry-run`·`-nd`는 조용합니다. 모든 형태가 따옴표 경로를 포함한 `git -C <path>`·`git -c k=v`를 받으며, 횟수 줄은 `/tmp/.claude-destructive-git-threshold-${PPID}` 마커로 같은 방식으로 한 번만 냅니다. 문구는 "(advisory telemetry; R021 promotion needs user approval)"이며 승격을 주장하지 않습니다. 나머지 3종의 0회는 샌드박스 재생이 세션 상태를 심지 않아 생긴 산물이지 측정이 아닙니다. `model-escalation-advisor.sh`는 `/tmp/.claude-task-outcomes-$PPID`가 있어야 발화합니다. `agent-teams-advisor.sh`는 env-status 파일(`/tmp/.claude-env-status-$PPID`)이 있으면서 `agent_teams=enabled`가 아닐 때만 건너뛰고 파일이 없으면 진행하므로, 재생에 없던 상태는 PPID별 작업 카운터(2번째 호출부터)나 workflow·release-plan 파일입니다. `content-hash-validator.sh`는 앞선 Read가 남긴 해시 저장소가 필요합니다. `content-hash-validator.sh`는 이제 PostToolUse의 Read·Edit·Write가 모두 해시를 갱신하므로 Edit·Write 도구로 한 모델 자신의 편집은 더 이상 경고를 일으키지 않습니다. 리뷰어의 모델 기반 추정으로는 Edit의 약 55%가 이 오탐 조건이었습니다 [가설 — 모델 기반 추정, 트랜스크립트 실측 아님]. 이후 파일을 다시 쓰는 병렬 PostToolUse 포매터 훅이나 Bash 편집은 여전히 경고를 일으킬 수 있습니다. 저장소는 경로별 원자적 파일 `/tmp/.claude-content-hashes-${PPID}.d/<cksum>`(1행 해시, 2행 경로, 임시 파일 후 `mv`)이며 링 버퍼는 없습니다. 병렬 저장이 exit 1·stderr 누출·항목 유실을 일으키던 문제는 리뷰어 측정으로 전 68/240 실패에서 후 0/240이 되었습니다. 이벤트명이 없는 Edit도 검증하고, 대조는 고정 문자열이며, hooks.json의 description은 소유 키라서 바꾸지 않았습니다. `model-escalation-advisor.sh`와 `agent-teams-advisor.sh`는 서로 다른 advisory를 세션당 최대 한 번만 보입니다. 같은 세션에서 `model-escalation-advisor`가 동일한 강등 advisory("sonnet → haiku, 5 consecutive successes")를 연속 Agent 스폰 4건 모두에 낸 관측이 이유입니다. 키에는 횟수를 넣지 않으며 `model-escalation-advisor.sh`의 키는 `esc:<agent>:<from>-><to>`와 `deesc:<from>-><to>`, `agent-teams-advisor.sh`의 키는 `batch:<N>`과 `repeat`입니다. 보인 키는 키별 원자적 마커 디렉터리 `/tmp/.claude-model-advisory-shown-${PPID}.d/<cksum>`, `/tmp/.claude-teams-advisory-shown-${PPID}.d/<cksum>`로 기록합니다. 한 파일에 줄을 덧붙이던 초기 방식을 대체해 병렬 이중 발화와 개행 키 오염을 없앴습니다. "세션당 한 번"은 마커 디렉터리가 있거나 만들 수 있을 때 성립하며, 만들 수 없으면 advisory가 반복되는 fail-open입니다. v2.0.34까지(e8924055 기준)는 이미 있는 읽기 전용 마커 디렉터리가 advisory를 조용하게 만들었고, v2.0.35부터는 사용할 수 없는 마커 디렉터리(state_dir_ok가 거부하거나 키를 확인할 수 없는 경우: 예를 들어 모드 000, 링크, 다른 uid의 디렉터리)가 있으면 advisory를 내고, 자기 소유 읽기 전용 디렉터리에 이미 기록된 키는 계속 조용합니다. 강등 advisory는 `OMCUSTOM_MODEL_DEESCALATION=on`일 때만 나옵니다. `task-outcome-recorder`가 SubagentStop에서만 돌며 모든 완료를 success로 기록하므로 "연속 N회 성공"은 에이전트 N개가 끝났다는 뜻일 뿐이기 때문입니다. 승격 advisory는 원장이 있고(스크립트의 `# Skip if no history` 줄 다음 `if [ ! -f "$OUTCOME_FILE" ]; then`이 `exit 0`으로 끝내며, `OUTCOME_FILE="/tmp/.claude-task-outcomes-${PPID}"`) 스폰 모델이 haiku·sonnet일 때만 평가되고 기록기는 실패를 남기지 않으므로 `b95cf76b` 기준 도달할 수 없었습니다(이 훅은 v2.0.51에서 제거). `agent-teams-advisor.sh`는 손상된 숫자 상태를 정리한 뒤 계산합니다. 이 세션에서 작업 트리 변경 후 오케스트레이터 모델은 `model-escalation-advisor`의 강등 advisory(강등 옵트인 변경 전의 중간 작업 트리에서 받은 것이며, 최종 코드의 기본 설정에서는 승격이 도달 불가이고 강등이 옵트인이라 이 훅은 어떤 advisory도 내지 못합니다. 이 반복이 중복 제거와 옵트인 도입의 계기였습니다)와 `git-delegation-guard`의 advisory를 두 차례 훅 additional context로 받았고(`git reset`이 든 arch-documenter 브리프, `git add`가 든 mgr-updater 브리프), 이후 스폰에서도 같은 종류가 더 전달되었으며 정확한 총 횟수는 세지 않았습니다. 서브에이전트 1개는 `schema-validator`의 advisory를 받았습니다(나머지 3종의 모델 도달은 직접 관측하지 않았습니다). `git-delegation-guard`의 이 전달들은 모두 산문 언급에 걸린 오탐이었습니다. 위 (292) 항목(UNC 경로 읽기 우회 수정)의 `hookSpecificOutput` 줄 수·생성 지점 수는 이 변경으로 v2.0.8 시점 스냅샷이 되었고 현재 값은 그 항목 끝에 다시 적었습니다.

기타 31건 — 이 저장소 비해당으로 판단한 항목입니다: Claude API 코드를 API 버전 `2026-10-21`로 옮기는 옵트인 명령 `/claude-api api-version`, 맞춤 `ANTHROPIC_BASE_URL` 게이트웨이 뒤와 Foundry에서의 `prompt-caching-scope` 헤더(저장소가 추적하는 `.claude/settings.json`·`templates/.claude/settings.json`에 `ANTHROPIC_BASE_URL` 0건, `git grep -c ANTHROPIC_BASE_URL 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1), Agent SDK 전용 항목(백그라운드 작업이 도는 동안 턴이 때때로 SDK MCP 서버의 최신 도구 없이 시작되던 결함, API 확인이 5초를 넘을 때의 `setModel()` 대기), cloud sessions·self-hosted runner 전용 항목(재시작 뒤 `/autocompact` 창 유지, 재시작 시 `/clear`한 대화가 때때로 되살아나던 결함, 웹 검색 403 사유 표시, 데스크톱 앱 MCP 연결 실패 시의 첫 응답 지연, checkout 훅·인증서·git proxy 등), Claude apps gateway 전용 항목(`CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS`, Desktop 텔레메트리), 앱·도구 연동 세부(Cowork cloud 세션의 WebFetch, 데스크톱 앱 Code 탭의 GitHub MCP 양식, Artifact 도구 읽기의 연결 재사용), CLI 브라우저 로그인 성공 페이지가 뜨는 시점, 큰 붙여넣기 이미지·PDF 읽기가 든 세션의 Remote Control 연결 시간, `/help`·`/` 메뉴의 번들 스킬 설명 표시, WebSearch 예산 소진 안내 문구, VSCode·Cloud sessions·Code Review 전용 항목. 기능어 표본 검색(`git grep -l -i -E 'api-version|prompt-caching-scope|setModel|createSdkMcpServer|CLAUDE_STREAM_FIRST_BYTE_TIMEOUT_MS|OTEL_EXPORTER_OTLP_HEADERS|Cowork|remote.control|checkout-hook|use-anthropic-git-proxy|self-hosted|WebSearch budget' 5600fc87 -- .claude CLAUDE.md .github package.json`)의 히트 파일은 `.claude/rules/` 아래 8개와 `.github/scripts/send-report.ts` 하나이며, 후자의 히트는 GitHub REST 요청 헤더 `X-GitHub-Api-Version`(`:44`)의 부분 문자열 일치입니다. 룰 파일 8개의 히트는 문맥별로 판정하지 않았고, 기능어가 없는 표시·성능 항목도 검색으로 판정하지 않았습니다. 항목별 저장소 측정은 위 본문 항목에 한해 실행했으므로, 이 31건의 비해당 분류는 [가설 — 룰 파일 8개 히트의 문맥과 기능어 없는 항목의 관련 경로를 항목별로 읽으면 판정 가능]입니다. 실측: `gh release view v2.1.307 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 43건 중 위 본문 12건을 다뤘으므로 43 − 12 = 31건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 관측한 범위에서 저장소가 추적하는 훅·설정·에이전트를 바꿔야 한다고 확정한 항목은 없습니다. 근거는 위 각 항목의 5600fc87 기준 측정입니다(`[1m]`·`CLAUDE_CODE_DISABLE_1M_CONTEXT`·`axScreenReader`가 tracked 설정에 없음, 트랜스크립트의 토큰 값을 파싱하는 훅이 위 `git grep`에서 나오지 않음). dev-server tmux 훅의 차단 여부는 이 릴리즈와 별개로 열린 이슈 #1856에서 다룹니다. 룰 문안 변경 가능성은 이 문서에서 판정하지 않습니다.
- 후보: 이 가이드 「Known Platform Issues & Workarounds」의 #1241 항목에 307의 도구 호출 재시도 개선을 본문 참고 문장으로 덧붙일지는, 위 unparseable 항목의 [가설]이 판정된 뒤 결정합니다.
- 307 이전 버전의 다음 관측은 각 조건에서 결함 산물이었을 수 있으므로 원인 진단의 결론으로 쓰지 않습니다: `CLAUDE_CODE_DISABLE_1M_CONTEXT` 설정과 `[1m]` 별칭 모델이 겹친 경우의 model-not-found, PDF 페이지·이미지·큰 도구 결과를 많이 읽는 턴의 "Autocompact is thrashing"(일부), macOS의 `claude -p`에서 로그인 키체인이 잠긴 동안의 MCP "needs authentication", macOS·Linux에서 연결 중 절전이 끼었을 때의 MCP "timed out" 보고와 headless 실행의 실패 상태 지속, 호출 도중 연결이 닫힌 HTTP MCP 호출의 이중 전송, 거부된 셸 명령이 보이지 않던 Recently denied 화면과 auto mode 로컬 classifier가 재시도된 명령을 검사하며 그 화면의 승인을 무시한 재차단, 연결된 앱을 통해 중지된 백그라운드 명령의 "사용자가 중지함" 보고, 스트리밍 응답에 대한 서브에이전트 트랜스크립트의 자리표시 토큰 사용량과 빈 stop reason.
- 룰 문안 변경 제안은 이 문서에 두지 않습니다(R016: CC 지식은 이 가이드에 두고, 룰 파일에는 행동 변화가 필요할 때만 1줄). (307) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.308 (2026-10-22)

> Issue: #1869 — Claude Code v2.1.308 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 이 절의 `awk` 명령이 읽는 `CHANGELOG.md`는 저장소 루트의 같은 이름 파일이 아니라 `gh api -H 'Accept: application/vnd.github.raw' repos/anthropics/claude-code/contents/CHANGELOG.md > CHANGELOG.md`로 받은 Claude Code CHANGELOG이며, 빈 파일이나 저장소 루트 `CHANGELOG.md`(커밋 82a7e4c6의 파일)로도 상한 루프가 0만 출력하므로(2026-10-25 측정) 대상 절 머리(`grep -c -E '^## 2\.1\.(309|310)$' CHANGELOG.md` = 2)를 먼저 확인합니다. 2.1.309·2.1.310 CHANGELOG 절을 각각 잘라 `2.1.308` 문자열과 "Revert"를 검색한 결과 두 절 모두 두 문자열이 0건이었으므로(`for v in 2.1.309 2.1.310; do awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -F -e 2.1.308; awk -v v="$v" '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c -i revert; done` 출력 0 네 줄), 이 릴리즈를 되돌리거나 좁히는 문장은 관측되지 않았습니다. 릴리즈 게시 시각은 2026-10-22T04:34:55Z입니다(`gh release view v2.1.308 -R anthropics/claude-code --json publishedAt`).

### 일반 안정성 개선

- CHANGELOG 원문: "Bug fixes and reliability improvements"
  (308) 이 릴리즈의 노트는 대상 기능을 밝히지 않고 버그 수정과 신뢰성 개선을 한 줄로 묶어 적습니다(`awk -v v=2.1.308 '/^## /{p=($2==v)} p' CHANGELOG.md | grep -c '^- '` = 1). 원문이 대상을 특정하지 않으므로 이 저장소의 훅·서브에이전트·스킬·설정 중 어디에 영향이 있는지 판정할 근거가 원문에 없으며, 저장소 측 조치도 도출하지 않습니다. 2.1.307과 2.1.309 사이에서 관측한 동작 차이를 이 릴리즈로 귀속하려면 버전을 고정해 재현합니다 [가설 — 2.1.307과 2.1.308을 각각 고정 실행해 같은 입력의 결과가 다르면 308 귀속 가능].

기타 0건 — 이 저장소 비해당 항목은 없습니다. 실측: `gh release view v2.1.308 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 1건 중 위 본문 1건을 다뤘으므로 1 − 1 = 0건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 훅·설정·룰 변경 제안은 없습니다. 원문에 구체 항목이 없으므로 이 릴리즈를 근거로 한 진단 재해석도 하지 않습니다.

---

## v2.1.309 (2026-10-22)

> Issue: #1871 — Claude Code v2.1.309 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310). 상한 이후 릴리즈인 2.1.310(게시 2026-10-23T23:39:00Z, `gh release view v2.1.310 -R anthropics/claude-code --json publishedAt`)의 CHANGELOG 절을 잘라 "2.1.309"와 "Revert"를 검색했으며(`gh api -H "Accept: application/vnd.github.raw" repos/anthropics/claude-code/contents/CHANGELOG.md | awk -v v=2.1.310 '/^## /{p=($2==v)} p' | grep -c -F '2.1.309'`=0, 같은 파이프라인 끝을 대소문자 무시 `grep -c -i 'revert'`로 바꾼 결과=0), 이 릴리즈 항목을 되돌리거나 좁히는 문장은 관측되지 않았습니다. 릴리즈 게시 시각은 2026-10-22T22:18:57Z입니다(`gh release view v2.1.309 -R anthropics/claude-code --json publishedAt`).

### 권한 · Bash 권한 검사

- CHANGELOG 원문: "Fixed Bash permission checks not prompting for some compound commands that change directory before running git when the `cd` is wrapped or prefixed, as they do for a plain `cd`"
  (309) 디렉토리를 바꾼 뒤 git을 실행하는 일부 복합 명령에서 `cd`가 감싸이거나(wrapped) 접두어가 붙은(prefixed) 경우, 일반 `cd`일 때와 달리 Bash 권한 검사가 승인을 요청하지 않던 결함이 수정되었습니다. 이제 이런 명령도 일반 `cd`처럼 승인을 요청합니다. R005는 지속 `cd`를 남기지 말고 절대 경로나 서브셸 `( cd <dir> && … )`을 쓰라고 규정하므로(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」 (519bad41 기준 :89), 당시 보이는 본문 줄) 그중 서브셸 형태가 원문의 "wrapped" `cd`에 해당할 수 있습니다 [가설 — 원문은 "wrapped"의 구체 형태를 밝히지 않으므로, 비-bypass 모드에서 `( cd templates && git status )`를 실행해 프롬프트가 뜨는지로 판정]. 같은 계열의 기록으로, R002 버전 노트(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.271+ 노트 (519bad41 기준 :125)의 (d), HTML 주석 안)는 2.1.271에서 디렉토리 변경 2회, 서브셸, 또는 `cd`+`git` 체인을 가진 Bash 명령이 bypass·auto 모드의 `permissions.blockReadsOutsideWorkingDirectories`에서 프롬프트를 건너뛰던 결함이 수정되었다고 적습니다. 이 저장소의 두 settings에는 그 키가 없습니다(`git grep -n blockReadsOutsideWorkingDirectories 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1). 저장소의 project settings에는 `Bash(git:*)` allow 규칙이 있으나(`.claude/settings.json:8`) 이 규칙이 `cd` 뒤 git 검사의 프롬프트를 억제하는지는 측정하지 않았습니다. 저장소 자체 절차에도 괄호 서브셸 안에서 `cd` 뒤 git을 실행하는 Bash 호출이 있습니다. `pipeline` 스킬 auto-dev 워크플로의 path-precheck 블록(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 `# BEGIN path-precheck (ONE Bash call)` 줄)과 path-precheck-file 블록(같은 파일의 `# BEGIN path-precheck-file (ONE Bash call)` 줄)은 서브셸 안에서 `root=$(git rev-parse --show-toplevel) && cd "$root"` 뒤에 `git ls-files`를 실행합니다. 저장소의 project settings는 `defaultMode: "bypassPermissions"`이고 배포 미러 `templates/.claude/settings.json`에는 `defaultMode`가 없습니다(`git show 5600fc87:.claude/settings.json | jq -c '{defaultMode: .permissions.defaultMode}'` = `{"defaultMode":"bypassPermissions"}`, `git show 5600fc87:templates/.claude/settings.json | jq -c '{defaultMode: .permissions.defaultMode}'` = `{"defaultMode":null}`). R010 「Universal bypassPermissions」(제목 줄 `.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 제목 (519bad41 기준 :579), 본문 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (519bad41 기준 :588))는 2.1.257부터 project·local의 `bypassPermissions`가 무시되어, user 값이 `plan`·`auto`·`acceptEdits`처럼 bypass가 아닐 때 `claude -p`에서 `default`로 귀결된다고 기록합니다(#1828, CC 2.1.289 실측). 같은 줄의 원천 목록(managed·local·project·user 설정과 실행 플래그)과 우선순위에 따르면 이 귀결은 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않을 때의 것이며, managed 범위는 R010이 미측정 `[가설]`로 둡니다. 따라서 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않고 user 값이 bypass가 아닌 기기의 `claude -p` 무인 실행에서는 새 프롬프트가 나타날 수 있습니다 [가설 — 같은 본문 줄이 `default`가 실제로 프롬프트를 띄우는지와 TTY 세션을 미관측으로 남기므로, 해당 기기의 비-bypass 실행으로 판정]. `git -C templates status`처럼 디렉토리를 바꾸지 않는 형태는 원문의 대상 조건("change directory before running git")에 들지 않으며, R010 「사전 실측 리터럴」(본문 `.claude/rules/MUST-orchestrator-coordination.md`의 「저장소 상태 기재도 같은 규율 (Origin: #1584 #5)」 DETAIL 「original wording (pre-#1970 visible text)」 (519bad41 기준 :388), 코드 블록 줄 같은 DETAIL 안 코드 블록 줄 (519bad41 기준 :391))도 `cd` 없이 `git rev-parse`를 실행하는 형태입니다.
- CHANGELOG 원문: "Fixed the Bash permission check trusting a variable set by a command whose redirect can fail to open"
  (309) 리다이렉트 대상을 열지 못할 수 있는 명령이 설정한 변수를 Bash 권한 검사가 신뢰하던 결함이 수정되었습니다. 원문은 수정 뒤의 결과(승인 요청 여부)를 밝히지 않으므로, 이전에 자동 승인되던 일부 명령이 이제 승인을 요청하는지는 단정하지 않습니다 [가설 — 원문에 결과어가 없으므로 영향 방향은 미확정]. 저장소의 project allow 규칙은 `Bash(git:*)`·`Bash(sed:*)` 같은 접두 규칙이며(`.claude/settings.json:8`, `:16`), 이런 형태(리다이렉트가 붙은 변수 설정 뒤 그 변수를 쓰는 명령)를 지시하는 스킬이 있는지는 측정하지 않았습니다.
- CHANGELOG 원문: "Changed `sed -i` to get the standard Bash prompt and run as written, not a simulated file-edit preview; like other Bash edits, it is no longer restored by `/rewind`"
  (309) `sed -i`가 모의 파일 편집 미리보기 대신 표준 Bash 프롬프트를 받고 쓰인 그대로 실행되도록 바뀌었으며, 다른 Bash 편집처럼 `/rewind`로 복원되지 않습니다. 기본 동작 변경입니다. 저장소의 project settings에는 `Bash(sed:*)` allow 규칙이 있습니다(`.claude/settings.json:16`). 표준 Bash 프롬프트 경로에서는 이 접두 규칙이 `sed -i`에도 적용될 수 있습니다 [가설 — 비-bypass 모드에서 `sed -i` 실행 시 프롬프트 유무로 판정]. 각 명령에 적은 SHA 기준으로 관측한 범위에서 훅·스킬·에이전트·project settings에는 `sed -i` 명령이 없었고(`git grep -n -P '\bsed\b[^|;&\n]*\s-i' 5600fc87 -- .claude/hooks .claude/skills .claude/agents .claude/settings.json` rc=1; 이 정규식이 `sed -E -i`·`sed -i.bak` 형태도 잡는 것을 픽스처로 확인; 앞 정규식이 놓치는 `sed -Ei`·`sed --in-place`·`gsed -i`·`$SED -i`·`${SED} -i`까지 잡는 것을 픽스처로 확인한 `git grep -n -P '(\bg?sed\b|\$\{?SED\b)[^|;&\n]*(\s-[A-Za-z]*i|--in-place)' 82a7e4c6 -- .claude/hooks .claude/skills .claude/agents .claude/settings.json`와, 줄 이음 뒤 다음 줄의 `-i`를 보는 `git grep -n -P -A1 '(\bg?sed\b|\$\{?SED\b)[^\n]*\\\s*$' 82a7e4c6 -- .claude/hooks .claude/skills .claude/agents .claude/settings.json`도 rc=1) `/rewind`를 쓰는 절차도 없었으므로(`git grep -n -F '/rewind' 5600fc87 -- .claude/skills .claude/agents .claude/hooks` rc=1), 관측한 영향 조건은 Claude가 즉석에서 쓰는 `sed -i` 편집입니다. 그런 편집은 이제 `/rewind` 복원 대상이 아닙니다. 즉석 `sed` 편집으로 이어질 수 있는 스킬 경로로는 `dev-refactor` 스킬이 구조 변경 없는 이름 바꾸기에 IDE rename이나 `sed`를 대안으로 권하는 줄(`.claude/skills/dev-refactor/SKILL.md:17`, `:52`)이 있습니다. R005 버전 노트(`.claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 「v2.1.268/269+ WebFetch timeout/CPU busy loop/bashEditDiff…」 (68cf466b 기준 :108), HTML 주석 안)와 R023 버전 노트(`.claude/rules/SHOULD-verification-ladder.md`의 「Workflow Script Sanity Check」 DETAIL 「Workflow Script Sanity Check version notes (v2.1.223~274), original wording」 (68cf466b 기준 :351), HTML 주석 안)는 2.1.269의 `bashEditDiffEnabled`(2.1.269 CHANGELOG: "Added a diff of the files a Bash command changed to the Bash tool result when the Bash tool handles file edits (setting `bashEditDiffEnabled`)")를 셸 편집의 사후 점검 수단으로 기록하며, R005 노트는 이로써 위임받은 에이전트의 `sed -i`가 감사 가능해진다고 적습니다. `sed -i`가 이제 모의 편집 미리보기가 아니라 다른 Bash 편집처럼 처리되므로 그 노트의 전제가 계속 성립하는지는 판정하지 않았습니다 [가설 — `bashEditDiffEnabled`를 켠 세션에서 `sed -i` 실행 결과에 diff가 붙는지로 판정]. 이 저장소의 두 settings에는 `bashEditDiffEnabled`가 없습니다(`git grep -n bashEditDiffEnabled 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1).

### MCP · headless

- CHANGELOG 원문: "Fixed a disabled MCP server being reconnected by a later permission prompt in print and SDK sessions"
  (309) print(`-p`)·SDK 세션에서 비활성화된 MCP 서버가 나중의 권한 프롬프트로 다시 연결되던 결함이 수정되었습니다. v2.1.296 절의 headless 항목(headless 세션이 디렉토리 변경이나 플러그인 재로드 뒤, 그 폴더에서 꺼 둔 `.mcp.json` 서버나 플러그인 MCP 서버를 시작하던 결함)과 같은 계열의 수정입니다. 5600fc87 기준 이 저장소는 `.mcp.json`에 서버 2개(`ontology-rag` stdio, `eraser` http)를 두었으며(`git cat-file -p 5600fc87:.mcp.json | jq -c '.mcpServers | to_entries | map({name: .key, type: (.value.type // "stdio")})'`), 두 서버 항목의 키에는 비활성화 키가 없었습니다(`git cat-file -p 5600fc87:.mcp.json | jq -c '.mcpServers | map_values(keys)'` = `{"ontology-rag":["args","command","env","type"],"eraser":["type","url"]}`). 저장소의 project settings는 `enableAllProjectMcpServers: true`, `enabledMcpjsonServers: ["ontology-rag"]`였고 `disabledMcpjsonServers`는 null이었으며(`git show 5600fc87:.claude/settings.json | jq -c '{enableAllProjectMcpServers, enabledMcpjsonServers, disabledMcpjsonServers}'`), 배포 미러에서는 세 키가 모두 null로 나왔습니다(`git show 5600fc87:templates/.claude/settings.json | jq -c '{enableAllProjectMcpServers, enabledMcpjsonServers, disabledMcpjsonServers}'`). 따라서 저장소 설정 범위에서는 비활성화된 서버가 관측되지 않았습니다. 사용자가 기기별로 끈 서버의 상태(사용자 `~/.claude.json` 등)는 관측하지 않았습니다 [가설 — 사용자 scope에서 끈 서버가 있고, print(`-p`)·SDK 세션(예: `claude -p`로 실행한 `/fsd`)에서 나중에 권한 프롬프트가 뜬 경우에 해당].

### CLAUDE.md 로딩 · 컨텍스트

- CHANGELOG 원문: "Fixed sessions compacting repeatedly after reading files under a very large nested CLAUDE.md; a nested CLAUDE.md over the size limit now loads only its start"
  (309) 매우 큰 nested CLAUDE.md 아래의 파일을 읽은 뒤 세션이 반복해서 compact되던 결함이 수정되었으며, 크기 한도를 넘는 nested CLAUDE.md는 이제 앞부분만 로드됩니다. 삽입 전(5600fc87) 기준 이 저장소의 추적 CLAUDE.md는 2개로, 루트 `CLAUDE.md`(13,846바이트)와 nested `templates/CLAUDE.md`(13,817바이트)였습니다(`git ls-tree -r --name-only 5600fc87 | command grep -E 'CLAUDE.*\.md$|claude\.md$'`, `git cat-file -s 5600fc87:CLAUDE.md`, `git cat-file -s 5600fc87:templates/CLAUDE.md`). 원문은 크기 한도 값을 밝히지 않으므로 `templates/CLAUDE.md`가 한도를 넘어 앞부분만 로드되는지는 판정하지 못했습니다 [가설 — `templates/` 아래 파일을 읽은 세션에서 `templates/CLAUDE.md`가 끝까지 로드되는지 `/context`나 `InstructionsLoaded` 훅으로 확인하면 판정]. `templates/CLAUDE.md`가 원문의 "very large" 조건에 해당하고, 구버전에서 `templates/` 아래 파일을 읽은 뒤 반복 compaction을 겪었다면 이 결함이 원인 후보입니다 [가설 — 크기 조건 충족 여부와 그런 반복 compaction은 관측하지 않음].

### 서브에이전트 · 팀원 · worktree

- CHANGELOG 원문: "Fixed split-pane agent teammates not inheriting the tool deny and `--tools` rules given on the leader's command line"
  (309) split-pane 에이전트 팀원이 리더의 명령줄에서 준 도구 deny 규칙과 `--tools` 규칙을 상속하지 않던 결함이 수정되었습니다. 저장소 settings(`.claude/settings.json`, `templates/.claude/settings.json`)에는 `teammateMode` 키가 없으므로(`git grep -n teammateMode 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1) 팀원이 split-pane으로 표시되는지는 사용자 settings나 실행 옵션에 달려 있습니다 [가설 — `teammateMode` 값과 split-pane 표시의 대응은 원문 외 미확인]. R018은 `TeamCreate`가 없어도 이름 붙인 `Agent` 스폰이 세션의 암묵적 팀의 팀원을 만든다고 기록합니다(`.claude/rules/MUST-agent-teams.md`의 「Detection」 DETAIL 「HEAD visible text before L1 compression (pre-v2.0.26 wording, lossless)」 (8174bf0b 기준 :22), 당시 보이는 표 행, CC 2.1.289 실측). 다만 그런 팀원이 split-pane으로 뜨는지는 측정하지 않았습니다 [가설 — 이름 붙인 스폰 뒤 tmux pane 생성 여부로 판정]. 5600fc87 기준 관측한 범위에서 이 저장소의 스킬·훅·워크플로·`package.json`은 `--tools`·`--disallowedTools`·`--allowedTools` 계열 플래그를 쓰지 않았으며(`git grep -n -E -e '--tools|--disallowedTools|--disallowed-tools|--allowedTools|--allowed-tools' 5600fc87 -- .claude/skills .claude/hooks .github package.json` rc=1), 가이드 쌍을 뺀 저장소 전체에서 이 플래그 계열이 나오는 파일은 `.claude/rules/MUST-permissions.md`, 그 `templates/` 미러, `wiki/rules/r002.md`였습니다(`git grep -l -E -e '--tools|--disallowedTools|--disallowed-tools|--allowedTools|--allowed-tools' 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`). 따라서 상속될 리더 명령줄 규칙은 저장소 쪽에서 관측되지 않았습니다. 사용자가 실행 alias로 이런 플래그를 주는지는 관측하지 않았습니다. 에이전트 frontmatter의 `tools:`·`disallowedTools:` 제한(R010 「Known Limitations (Active Cache)」, 제목 줄 `.claude/rules/MUST-orchestrator-coordination.md`의 「Known Limitations (Active Cache)」 제목 (8174bf0b 기준 :811))은 원문 대상인 리더 명령줄 규칙과 별개입니다.
- CHANGELOG 원문: "Fixed worktree-isolated sessions accepting some locale-prefixed commands the isolation guard should refuse"
  (309) worktree로 격리된 세션이, 격리 가드가 거부해야 할 일부 locale 접두 명령을 받아들이던 결함이 수정되었습니다. 관측한 범위(`git grep -n -E 'isolation: *"?worktree|EnterWorktree' 5600fc87 -- .claude/agents .claude/skills .claude/settings.json`)에서 에이전트·스킬·project settings가 지시하는 worktree 격리 절차는 `omcustom-auto-improve` 스킬의 `EnterWorktree` 단계입니다(`.claude/skills/omcustom-auto-improve/SKILL.md:59`). 이 pathspec 밖의 worktree 격리 기록은 `git grep -n -E 'isolation: *"?worktree|EnterWorktree' 82a7e4c6 -- . ':!.claude/agents' ':!.claude/skills' ':!.claude/settings.json' ':!templates'`로 찾을 수 있으며, 다음 세 문장에 든 예는 그 출력에서 고른 표본입니다. 호출 단위 `isolation: "worktree"` 위임 기록의 예로는 worktree 병렬 위임을 다루는 R009 버전 노트(`.claude/rules/MUST-parallel-execution.md`의 「Execution Rules」 DETAIL 「CC version notes (v2.1.224-v2.1.273) + Fable 5 note」 v2.1.273+ 노트 (68cf466b 기준 :208), HTML 주석 안), `isolation: "worktree"`로 스폰하는 에이전트를 다루는 이 가이드 v2.1.277 절의 untracked 스킬 디렉터리 항목, 호출 단위 위임을 관련 경로로 두는 v2.1.305 절의 worktree 정리 항목 등이 있습니다. 에이전트 frontmatter `isolation: worktree` 기록의 예로는 R006의 예시(`.claude/rules/MUST-agent-design.md`의 DETAIL 주석 「Optional Frontmatter (full yaml block)」 안 `isolation: worktree | sandbox`, 68cf466b 기준 :220, HTML 주석 안)와 보이는 가이드 본문(`guides/git-worktree-workflow/README.md:89`, `guides/worktree-lifecycle/README.md:81`, `guides/harness-engineering/README.md:104`, `:161`, `:332`, `:333`) 등이 있습니다. `EnterWorktree` 도구 안내도 보이는 가이드 본문에 있습니다(`guides/git-worktree-workflow/README.md:71`~`:78`, `guides/worktree-lifecycle/README.md:75`, `:79`). 같은 격리 가드에 관한 기록으로, R002 버전 노트는 2.1.257에서 worktree 격리 세션이 git을 건드리지 않는 Bash 반복문·`$VAR` 읽기·`"$(…)"`·heredoc을 거부하던 결함이 수정되었다고 적고(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.257+ 노트 (68cf466b 기준 :113)의 (e), HTML 주석 안), 2.1.274에서 특정 중첩 셸 확장을 포함한 Bash 명령이 다시 거부되므로 R009 worktree 위임에서 이를 격리 결함으로 진단하지 말고 명령을 단순화하라고 적습니다(같은 파일 「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.273/274+ 노트 (68cf466b 기준 :127), HTML 주석 안). 이번 수정은 2.1.274처럼 가드가 거부하는 쪽으로 움직이는 변경입니다. `EnterWorktree`로 들어간 세션과 호출 단위 `isolation: "worktree"` 위임 세션이 원문의 "worktree-isolated sessions"에 해당하는지는 측정하지 않았습니다 [가설 — 두 경로에서 locale 접두 명령에 대한 가드의 거부 메시지를 관측하면 판정]. locale 접두(`LC_ALL=C`)는 5600fc87 기준 관측한 범위에서 훅·스킬 스크립트의 코드 줄(`.claude/hooks/scripts/cost-cap-advisor.sh:22`, `:49`, `.claude/skills/agora/scripts/anonymize.sh:266`)에 나타났으며(`git grep -n -E '(^|[ ;&|(])(LC_ALL|LANG|LC_[A-Z]+)=' 5600fc87 -- .claude/skills .claude/hooks .claude/agents`), 이는 Bash 도구 명령 문자열이 아니라 스크립트 본문이므로 가드 검사 대상이 아니라고 봅니다 [가설 — 가드가 명령 문자열을 검사한다는 전제].
- CHANGELOG 원문: "Fixed worktree-isolated sessions on zsh accepting some arithmetic commands that the isolation guard should refuse"
  (309) zsh의 worktree 격리 세션이, 격리 가드가 거부해야 할 일부 산술 명령을 받아들이던 결함이 수정되었습니다. R002 버전 노트는 이 저장소의 Bash 도구 실행 셸을 zsh로 기록하므로(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.257+ 노트 (8174bf0b 기준 :113)의 (b), HTML 주석 안) zsh 조건에 해당할 수 있으나, 실제 셸은 사용자 기기마다 다릅니다. 위 항목과 같은 worktree 격리 경로(`EnterWorktree` 단계, 호출 단위 `isolation: "worktree"` 위임)에 관련되며 [가설], 이 수정은 가드가 더 많은 명령을 거부하는 방향이므로 zsh 격리 세션 안의 일부 즉석 산술 명령이 거부될 수 있습니다 [가설 — 거부 대상 산술 형태는 원문에 나오지 않음].

### Bash · 도구 동작 · transcript

- CHANGELOG 원문: "Fixed long tool output previews being cut through an emoji, leaving session transcripts that `jq` could not parse"
  (309) 긴 도구 출력 미리보기가 이모지 중간에서 잘려 `jq`가 파싱할 수 없는 세션 transcript를 남기던 결함이 수정되었습니다. 이 저장소의 R007/R008 drift advisor와 Stop 훅 회고는 transcript를 줄 단위로 나눈 뒤(`split("\n")`, `.claude/hooks/scripts/r007-r008-drift-advisor.sh:230`, `.claude/hooks/scripts/session-reflection.sh`(e8924055 기준 :167)) 각 줄을 `fromjson? // empty`로 파싱하므로(같은 파일의 코드 줄 `:231`, `session-reflection.sh`는 e8924055 기준 `:168`) 파싱할 수 없는 줄은 오류 없이 건너뜁니다. 따라서 구버전 transcript에서 긴 도구 출력 미리보기가 이모지 중간에서 잘린 줄은 판정에서 빠졌을 수 있습니다 [가설 — 잘린 줄이 판정에 쓰이는 레코드였는지는 미조사; 기존 transcript에서 `fromjson`이 실패하는 줄을 세면 판정]. R020 「Self-Violation Counting Is Also Diagnosis」(제목 줄 `.claude/rules/MUST-completion-verification.md`의 「Self-Violation Counting Is Also Diagnosis」 제목(현재 제목에서 "(#1553 ②)" 접미가 빠짐) (4fef1f8d 기준 :381))의 표 행(「Self-Violation Counting Is Also Diagnosis」 (4fef1f8d 기준 :389, 표 행은 제거되고 본문 첫 문장으로 재서술됨))은 transcript를 파싱해 실측 집계한 뒤 보고하라고 요구하므로, 2.1.309 이전에 기록된 transcript를 `?` 없는 `jq`로 파싱하면 그런 줄에서 실패할 수 있습니다. 원문은 이미 기록된 transcript를 고친다고 서술하지 않습니다.
- CHANGELOG 원문: "Improved disk-full handling: a Bash command cut off by a full disk now says so and names the folder to free up, and starting on a full temp volume prints a clear message, not a raw ENOSPC error"
  (309) 디스크가 가득 차 Bash 명령이 중단되면 이제 그 사실과 비워야 할 폴더를 알려 주고, 임시 볼륨이 가득 찬 상태로 시작하면 원시 ENOSPC 오류 대신 명확한 메시지를 출력합니다. R020은 실행 중 인터럽트된 셸 명령이 잘렸다는 표시 없이 "Ran 1 shell command"로만 표시되던 v2.1.246 이전 사례를 들어 출력 완결성 확인을 요구합니다(`.claude/rules/MUST-completion-verification.md`의 「Failure/Interrupt Report ≠ Actual Failure」 표 행(이 가이드의 「규칙 본문에서 이전한 버전 서사」로 이전됨) (8174bf0b 기준 :532), 당시 보이는 표 행). 이 개선은 디스크 부족으로 인한 Bash 명령 중단을 명시적으로 보고하는 방향이며, R020의 출력 완결성 확인 의무는 바뀌지 않습니다. v2.1.305 절의 `ENOSPC` 항목은 디스크가 가득 차 명령이 아무것도 실행되지 않은 경우를 다루며 실행 도중 끊긴 경우로 이 문장을 참조합니다. 두 경우는 구분되며, 이 항목처럼 실행 도중 끊긴 명령은 부분 산출물을 남겼을 수 있습니다.

### GitHub 기록

- CHANGELOG 원문: "Fixed Claude notifying unrelated GitHub users by writing role names and placeholders as mentions in PRs, issues and comments"
  (309) Claude가 PR·이슈·코멘트에 역할 이름과 플레이스홀더를 멘션 형태로 써서 무관한 GitHub 사용자에게 알림을 보내던 결함이 수정되었습니다. 이 저장소는 PR·이슈·코멘트를 `gh`로 작성하는 스킬을 두며(`git grep -l -E 'gh (issue|pr) (create|comment)' 5600fc87 -- .claude/skills | wc -l`=5), R015는 에이전트 직접 지정 문법으로 `@{agent-name} {command}`를 규정합니다(`.claude/rules/MUST-intent-transparency.md`의 「Override」 DETAIL 「Override original wording」 (28d00c51 기준 :40), 당시 보이는 본문 줄; 예시는 `.claude/skills/intent-detection/SKILL.md:144`의 `@lang-python-expert`). 이 표기가 GitHub 본문에 들어가면 같은 이름의 GitHub 사용자 멘션으로 해석될 수 있었습니다 [가설 — 이 저장소가 작성한 이슈·PR 본문에서 `@<agent-name>` 형태를 검색하면 판정]. `.claude/skills/pipeline/workflows/auto-dev.yaml`의 implement 표 행과 "1. Start:" 행의 `--add-assignee @me`는 `gh` 명령 인자이며 본문 텍스트가 아니므로 원문 대상이 아닙니다.

기타 68건 — 이 저장소 비해당(샌드박스 항목: macOS·Linux 샌드박스의 셸 startup 파일 실행, `denyWrite` symlink glob, `--mcp-config` 파일 보호, 샌드박스 제외 명령의 쓰기 승인, Linux 백그라운드 명령의 write deny, Linux 샌드박스의 PDF Read — 저장소 settings에 `sandbox` 설정 0건(`git grep -n -i sandbox 5600fc87 -- .claude/settings.json templates/.claude/settings.json` rc=1), `--mcp-config` 실행 경로 0건(`git grep -n -e '--mcp-config' 5600fc87 -- .claude .github package.json` rc=1); 단 `.claude/agents/sec-codeql-expert.md:8`의 `isolation: sandbox`(R006 예시의 주석은 "sandbox = restricted bash", `.claude/rules/MUST-agent-design.md`의 DETAIL 주석 「Optional Frontmatter (full yaml block)」, 68cf466b 기준 :220, HTML 주석 안)를 CC가 Bash 샌드박스로 취급하는지는 확인하지 않았습니다(R006의 다른 HTML 주석 안 서술 `.claude/rules/MUST-agent-design.md`의 DETAIL 주석 「Isolation/Token/Limitations/Escalation details」 안 「Isolation Modes」(68cf466b 기준 :410)은 `isolation: sandbox`에서 에이전트의 Bash 호출이 제한된 권한으로 실행된다고 하면서도 이를 advisory metadata로, 강제는 실행 환경에 달린 것으로 적습니다) [가설 — 이 에이전트를 스폰해 샌드박스 적용 여부를 관측하면 판정; 해당하면 위 샌드박스 항목 일부가 이 에이전트에 관련]; `Edit(path)` deny 규칙의 Bash 리다이렉트 차단 — 저장소 settings의 deny 규칙 null(`git show 5600fc87:.claude/settings.json | jq -c '.permissions.deny'`, `git show 5600fc87:templates/.claude/settings.json | jq -c '.permissions.deny'`); Claude Code가 만드는 worktree·브랜치 체크아웃의 git replace refs 무시 — 원격의 replace ref 0개(`git ls-remote origin 'refs/replace/*' | wc -l`=0); worktree 생성·재사용에서 git이 객체를 on-demand로 가져오지 않도록 한 변경(대상은 일반 clone과, Bash 샌드박스가 설정된 partial clone이며 그런 partial clone은 객체를 먼저 가져옴) — 저장소 settings에 sandbox 설정 0건(위 명령)이고, 일반 clone에서는 on-demand fetch가 일어나지 않는다고 봅니다 [가설 — 일반 clone에서 `EnterWorktree` 전후 git 네트워크 요청 유무로 판정]; `--add-dir` 스킬 이름 충돌 — 실행 경로 0건(`git grep -n -e 'add-dir' 5600fc87 -- .claude/skills .claude/hooks .claude/agents .github package.json` rc=1); `claude ultrareview` workspace trust — 실행 경로 0건(`git grep -n -i ultrareview 5600fc87 -- .claude/skills .claude/hooks .claude/agents .github package.json` rc=1); PowerShell 훅·Windows 전용 수정 — `"shell": "powershell"` 0건(`git grep -n -E '"shell" *: *"powershell"' 5600fc87 -- .claude/settings.json templates/.claude/settings.json .claude/hooks/hooks.json` rc=1); Desktop·VSCode 전용 항목(Desktop app·VS Code의 bypass 모드에서 위험 `rm`·`rmdir` 프롬프트를 즉시 거부하는 변경 포함), Cloud sessions·Claude Tag·Code Review·self-hosted runner, mods(`turn.step` 별칭, hooks module 깊이 오류), artifact 게시·갱신, Amazon Bedrock·gateway keepalive, `/claude-api` 스킬·번들 dataviz 스킬, claude.ai synced plugin·skill, `/verify`·`/code-review`의 nested package 스킬 탐색, 터미널 UI(ctrl+enter, ctrl+o, 키 바인딩 slash command, `/rename`, `/rewind` 목록 표시), macOS Command Line Tools 대화상자, `/privacy-settings`·feedback, `claude remote-control` 상태줄, profile store symlink 보호, Claude Code 자체 git 명령의 Windows 속도·영어 오류 메시지). 이 가운데 `[가설]`을 붙인 두 곳(`sec-codeql-expert`의 `isolation: sandbox` 취급, 일반 clone의 on-demand fetch)은 판정 전까지 비해당이 확정되지 않습니다. 또한 샌드박스·deny 항목의 비해당 판단은 저장소가 추적하는 두 settings만 측정한 것이며, gitignore된 local 범위(`.claude/settings.local.json`)와 사용자·managed 범위 settings의 `sandbox`·`permissions.deny` 값은 관측하지 않았습니다 [가설 — 그런 값을 둔 기기에서는 해당할 수 있으며, 그 기기의 사용자·local·managed settings를 확인하면 판정]. 다만 그중 `--mcp-config` 파일 보호 항목의 판단은 두 settings가 아니라 실행 경로 검색(`git grep -n -e '--mcp-config' 5600fc87 -- .claude .github package.json` rc=1)에 근거하며, 사용자의 실행 명령줄은 관측하지 않았습니다. 실측: `gh release view v2.1.309 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 79건 중 위 본문 11건을 다뤘으므로 79 − 11 = 68건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:

- 본문 11개 항목 가운데 원문이 `Changed`로 시작하는 기본 동작 변경은 `sed -i` 항목 1개입니다(본문 인용 11줄의 첫 단어: Fixed 9, Changed 1, Improved 1). 이 릴리즈 전체의 `- Changed` 불릿은 6개이며(`gh release view v2.1.309 --repo anthropics/claude-code --json body --jq .body | grep -c '^- Changed'`=6) 나머지 5개는 기타로 분류했습니다. 본문의 결함 수정 9개 가운데 이 저장소의 실행에서 승인 요청이나 거부가 늘 수 있는 방향의 항목은 `cd`를 감싸거나 접두어를 붙인 뒤 git을 실행하는 일부 복합 명령, worktree 격리 가드 2건(일부 locale 접두 명령, zsh의 일부 산술 명령 — 해당 세션 경로는 [가설]), 그리고 리더를 deny·`--tools` 명령줄 규칙으로 실행하고 split-pane 팀원을 쓰는 경우의 규칙 상속입니다(본문에서 저장소 쪽 사용은 관측되지 않았고, 사용자의 실행 명령줄은 관측하지 않았습니다). 리다이렉트를 열지 못할 수 있는 명령이 설정한 변수 항목은 원문에 결과어가 없어 방향을 분류하지 않았습니다. 비활성화된 MCP 서버의 재연결 방지는 그 서버를 비활성 상태로 유지하는 수정이므로 위 방향 목록에 넣지 않았습니다. 기타로 분류한 항목에도 거부나 승인 요청이 늘 수 있는 방향의 변경이 있으나(예: 서브셸을 함께 가진 일부 명령에서 `Edit(path)` deny 규칙의 Bash 리다이렉트 차단, `--mcp-config` 파일 보호, 샌드박스가 켜져 있지만 실행할 수 없을 때 샌드박스 제외 명령이 쓰기 목록 경로에 쓰기 전의 승인 요청, 현재 디렉토리를 대상으로 추가 인자를 가진 일부 Windows PowerShell `Set-Location`·`cd` 명령의 승인 요청), 위 「기타 68건」 문단의 측정과 범주 분류에 따라 이 저장소 비해당으로 두었습니다. split-pane 항목이 사용자의 실행 명령줄을 관측하지 않은 것과 마찬가지로, 그 문단의 샌드박스·deny 판단도 사용자·local(gitignore된 `.claude/settings.local.json`)·managed 범위 settings를 관측하지 않은 범위의 판단입니다(`--mcp-config` 파일 보호는 실행 경로 검색 기준이며 사용자의 실행 명령줄은 관측하지 않았습니다). 이 저장소에서 실제로 프롬프트·거부가 생기는지는 아래 후속 실측 후보 (1)·(2)·(5)·(6)으로 남깁니다. 룰·CLAUDE.md·에이전트·훅 문안 변경은 이 절에서 확정하지 않습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄).
- 후속 실측 후보: (1) 비-bypass 모드에서 `( cd templates && git status )`가 프롬프트를 띄우는지, `Bash(git:*)`가 이를 억제하는지 확인합니다. 저장소 자체 형태인 auto-dev 워크플로의 path-precheck 블록(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 `# BEGIN path-precheck (ONE Bash call)` 줄과 `# BEGIN path-precheck-file (ONE Bash call)` 줄)도 같은 프로브로 확인합니다. (2) 비-bypass 모드에서 `Bash(sed:*)`가 `sed -i`에 적용되는지, `bashEditDiffEnabled`를 켠 세션에서 `sed -i` 결과에 diff가 붙는지 확인합니다. (3) `templates/CLAUDE.md`(13,817바이트)가 nested 크기 한도를 넘는지 확인합니다. (4) 2.1.309 이전 transcript에서 `fromjson`이 실패하는 줄 수를 셉니다. (5) `EnterWorktree` 세션과 호출 단위 `isolation: "worktree"` 위임 세션에서 locale 접두 명령과 zsh 산술 명령이 거부되는지 확인합니다. (6) 리더를 `--disallowedTools`·`--tools`로 실행한 세션에서 이름 붙인 스폰이 split-pane 팀원이 되는지, 그 팀원이 리더의 규칙을 상속하는지 확인합니다.
- (309) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.310 (2026-10-23)

> Issue: #1872 — Claude Code v2.1.310 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-10-25)의 최신 릴리즈는 2.1.310입니다(`claude --version`=2.1.310, `npm view @anthropic-ai/claude-code version`=2.1.310, `gh release list -R anthropics/claude-code --limit 3`의 첫 행이 `v2.1.310 Latest`). 이 릴리즈가 스코프 상한이므로 이후 릴리즈의 롤백 확인 대상이 없습니다. 릴리즈 게시 시각은 2026-10-23T23:39:00Z입니다(`gh release view v2.1.310 -R anthropics/claude-code --json publishedAt`).

### Bash · Monitor 도구

- CHANGELOG 원문: "Added the Monitor tool and plugin monitors on Bedrock, Vertex, and Foundry, and when telemetry or nonessential traffic is disabled; long foreground sleeps are now blocked there too"
  (310) Bedrock·Vertex·Foundry에서, 그리고 텔레메트리나 비필수 트래픽을 끈 경우에도 Monitor 도구와 플러그인 monitor가 추가되었고, 그 환경에서도 이제 긴 foreground sleep이 차단됩니다. R002는 Monitor를 Tier 3 도구로 분류합니다(`.claude/rules/MUST-permissions.md`의 「Tool Permission Tiers」 Tier 3 표 행 (28d00c51 기준 :11), 주석 밖 표 행). 추적되는 프로젝트 settings와 그 `templates/` 미러에는 `env` 키가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "5600fc87:$f" | jq 'has("env")'; done` = `false`, `false`). `git grep -n -E 'CLAUDE_CODE_USE_(BEDROCK|VERTEX|FOUNDRY)|DISABLE_TELEMETRY|DISABLE_NONESSENTIAL_TRAFFIC' 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`의 출력은 15줄이었으며, 그중 `CLAUDE_CODE_USE_` 히트는 없었습니다. 15줄의 내역은 다음과 같았습니다. `.claude/skills/monitoring-setup/SKILL.md`의 4줄 중 `:251`·`:253`은 변수 설명 표이고, `:262`·`:264`는 "Enterprise Configuration" 예시의 `env` 블록에서 `DISABLE_TELEMETRY`와 `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`를 `"1"`로 둡니다. `.claude/skills/skills-sh-search/SKILL.md:211`은 skills CLI 텔레메트리를 끄려면 `DISABLE_TELEMETRY=1`을 설정하라고 안내합니다. `guides/claude-code/13-cli-flags.md:141`·`:143`은 변수 설명 표이고, `docs/superpowers/plans/2026-03-29-v0.65.0-release.md:29`는 계획 문서의 작업 항목입니다. 나머지 7줄은 앞의 세 파일(`monitoring-setup` 4줄, `skills-sh-search` 1줄, `13-cli-flags.md` 2줄)의 `templates/` 미러입니다. 앞의 두 변수 설명 표에는 `DO_NOT_TRACK`도 있으나(`guides/claude-code/13-cli-flags.md:145`, `.claude/skills/monitoring-setup/SKILL.md:255`) 15줄을 낸 검색의 정규식에 없어 15줄에 들지 않습니다. 별도 검색 `git grep -n -F DO_NOT_TRACK 82a7e4c6 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`의 4줄은 이 두 표 행과 그 `templates/` 미러이며, 값을 설정하는 줄은 없습니다. 원문은 어떤 변수(`DISABLE_TELEMETRY`, `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`, `DO_NOT_TRACK` 등)가 "telemetry or nonessential traffic is disabled" 조건을 만드는지 밝히지 않으며, 이 저장소의 두 표(`guides/claude-code/13-cli-flags.md:141`, `.claude/skills/monitoring-setup/SKILL.md:251`)는 `DISABLE_TELEMETRY`를 Claude Code의 "Disable all telemetry collection" 변수로 적습니다. Enterprise Configuration 예시를 적용한 환경(`DISABLE_TELEMETRY`·`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` 설정)은 이 릴리즈부터 Monitor 도구를 받고 긴 foreground sleep도 차단되는 조건에 들어갈 수 있습니다 [가설 — 원문이 조건 변수를 밝히지 않으며, 이 예시를 실제로 적용한 사용자 환경은 미관측]. `skills-sh-search`의 안내를 따라 Claude Code가 실행되는 셸에 `DISABLE_TELEMETRY=1`을 export하는 것도 같은 변수를 설정하므로 같은 조건에 들어갈 수 있는 또 하나의 경로입니다 [가설 — 위와 같은 변수 대응 전제이며, 사용자의 export 여부는 미관측]. foreground sleep 쪽은 `git grep -n -P '(?<![A-Za-z_])sleep(?![A-Za-z_])' 5600fc87 -- .claude/skills .claude/hooks .claude/agents`로 재면 30줄이 걸렸습니다. 그중 셸 `sleep` 명령은 agora 스크립트 watchdog의 `( sleep "$secs"; kill -TERM -- "-$pid" 2>/dev/null ) &` 2줄(`.claude/skills/agora/scripts/judge.sh:140`, `.claude/skills/agora/scripts/reviewers.sh:106`)입니다. 나머지 28줄은 같은 두 스크립트의 주석 6줄, `.claude/skills/claude-code-bible/scripts/fetch-docs.js`의 JS `sleep` 함수 2줄, `fastapi-best-practices`·`java-best-practices` 문서의 Python·Java `sleep` 언급 3줄, `systematic-debugging`의 TS 예시와 임의 대기 반패턴 서술 15줄, 워크플로 스크립트를 사본으로 추출해 검증할 때 사본 수정을 `sleep` 무력화 같은 실행 환경 대체로만 제한하는 `.claude/skills/pipeline/workflows/auto-dev.yaml` 서술 2줄("substitution ONLY" 줄과 "사본 수정은" 줄)입니다. 숫자 인자만 찾는 ERE `git grep -n -E '(^|[^a-zA-Z_])sleep [0-9]' 5600fc87 -- .claude/skills .claude/hooks .claude/agents`는 이 변수 인자 형태를 놓쳐 출력이 없습니다(rc=1). 30줄을 센 PCRE의 경계 조건은 `sleep_interval`처럼 밑줄로 이어진 이름을 빼므로, `pipeline` 스킬 auto-dev 워크플로의 ci-check 단계가 Bash 타임아웃 예산 안에서 poll하라고 지시하는 줄(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 "Wait for runs triggered by the new tag/push" 항목, `loop_count × sleep_interval`)은 30줄에 들지 않습니다(`git grep -n -E 'sleep_' -- .claude/skills .claude/hooks .claude/agents`의 출력은 `:1659` 1줄입니다). 같은 지시는 한도 없는 수동 poll loop보다 실행 ID를 지정한 `gh run watch`에 `--exit-status`를 붙인 단일 bounded 호출(선택적으로 `run_in_background`)을 우선하라고 적습니다. 이 지시를 따라 foreground로 실행하는 poll loop의 대기가 원문의 "long foreground sleeps"에 드는지는 [가설 — 원문이 차단 기준 길이를 밝히지 않으므로, 해당 환경에서 ci-check 단계의 poll loop를 실행해 차단 여부를 확인하면 판정]입니다. agora watchdog의 `sleep`은 스크립트 안에서 `&`로 띄운 서브셸에 있으며, 이 차단이 스크립트 안의 그런 sleep에도 적용되는지는 관측하지 않았습니다 [가설 — Bedrock·Vertex·Foundry나 텔레메트리·비필수 트래픽을 끈 환경에서 agora를 실행해 watchdog 서브셸의 sleep이 차단되는지 확인하면 판정].

### 컨텍스트 · compaction · 무인(`-p`) 실행

- CHANGELOG 원문: "Fixed compaction after a "Prompt is too long" error keeping too much of a conversation with dense text, such as base64 or SVG, so the next request could fail again"
  (310) "Prompt is too long" 오류 뒤의 compaction이 base64나 SVG처럼 밀도 높은 텍스트가 든 대화를 너무 많이 남겨, 다음 요청이 다시 실패할 수 있던 결함이 수정되었습니다. 룰에서는 예컨대 R013 노트(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (68cf466b 기준 :99), 「Context Budget Management」 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (68cf466b 기준 :101), 당시 주석 밖 본문 줄)가 같은 오류 계열의 compaction 수정을 기록합니다. 이 가이드에서 원문 인용 줄에 "Prompt is too long"이 대소문자 구분 없이 들어간 항목은, 이 절과 v2.1.306 절을 넣기 전(커밋 5600fc87) 기준으로 (284)(288)(290)(302)(304) 5건입니다(`git show 5600fc87:guides/claude-code/15-version-compatibility.md | command grep -n -F 'CHANGELOG 원문: "' | command grep -i -F 'prompt is too long'` = 5줄). 이 절과 함께 추가된 이 가이드 v2.1.306 절의 (306) 항목은 MCP 도구가 많은 세션에서 API 오류가 소문자 "prompt is too long"으로 대체되던 결함을 다루며, 이 항목과 원인 조건이 다른 별개 수정입니다. 삽입 전(5600fc87) 기준 이 저장소에서는 `diagram-design` 스킬이 SVG 다이어그램 생성을 목적으로 했습니다(`.claude/skills/diagram-design/SKILL.md`, 5600fc87 기준 :3; 이 스킬은 6d87f062에서 제거되었습니다). 이 스킬로 SVG 텍스트가 많이 쌓인 대화에서 "Prompt is too long" 오류 뒤 compaction을 거친 다음 요청이 다시 실패했다면 구버전의 이 결함이 원인 후보입니다 [가설 — 해당 스킬을 쓴 세션에서 그런 재실패 사례는 미관측]. R013의 임계값 정의는 바뀌지 않습니다.
- CHANGELOG 원문: "Improved memory use of non-interactive sessions (`-p`, Agent SDK) during compaction when the transcript file is very large"
  (310) 트랜스크립트 파일이 매우 클 때 비대화형 세션(`-p`, Agent SDK)이 compaction 중 쓰는 메모리가 개선되었습니다. `/fsd`는 세션이 무인(`claude -p`, 예약 실행)이라 자기 페이싱이 필요할 때 `/goal`·`/loop` 경로를 권장하고(`.claude/skills/fsd/SKILL.md:173`), `claude -p` 경로에서는 env `OMCUSTOM_UNATTENDED=1`을 쓰도록 안내합니다(`:134`). R013은 메모리 사용량이 치명적일 때의 가시적 경고(v2.1.274)를 기록합니다(`.claude/rules/SHOULD-ecomode.md`의 「Context Budget Management」 DETAIL 「v2.1.269/273/274+ compaction/meter fix notes (version narration)」 (4a0d1d71 기준 :101), 당시 주석 밖 본문 줄). 장기 `-p` 실행에서 트랜스크립트 파일이 매우 커지면 이 개선이 해당할 수 있으나, CHANGELOG는 "very large"의 기준을 밝히지 않습니다 [가설 — 트랜스크립트 파일이 매우 큰 장기 `-p` `/fsd` 실행에서 compaction 시점 메모리를 2.1.310 전후로 비교하면 판정]. 룰 변경은 필요하지 않습니다.

### 권한 · permission mode · settings

- CHANGELOG 원문: "Improved auto mode's prompt before the first read outside the working directories: it now says when blocking those reads makes shell commands ask for permission"
  (310) auto mode에서 작업 디렉토리 밖의 첫 읽기 전에 표시되는 프롬프트가 개선되어, 그런 읽기를 차단하면 셸 명령이 권한을 요청하게 되는 경우 이제 그 사실을 알려 줍니다. R002의 v2.1.257 노트는 HTML 주석 안의 DETAIL 블록(자동 주입되지 않음)에 있으며(`.claude/rules/MUST-permissions.md`의 「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.257+ 노트 (68cf466b 기준 :113), 주석 시작 「Permission-check CC version notes (historical/diagnostic)」 DETAIL 시작줄 (68cf466b 기준 :85)), auto mode에서 작업 디렉토리 밖 첫 파일 읽기 전에 1회 프롬프트를 표시하고 그런 읽기를 차단하는 동작을 `permissions.blockReadsOutsideWorkingDirectories` 설정의 동작으로 서술합니다. 같은 DETAIL 블록에는 이 설정과 셸 명령을 함께 다룬 기록이 더 있습니다. v2.1.271 노트의 (d)(「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.271+ 노트 (68cf466b 기준 :125), HTML 주석 안)는 디렉토리 변경 2회, 서브셸, 또는 `cd`+`git` 체인을 가진 명령이 bypass·auto 모드의 이 설정에서 프롬프트를 건너뛰던 결함의 수정을 기록합니다. v2.1.273/274 노트의 (273) 항목(「Permission-check CC version notes (historical/diagnostic)」 DETAIL v2.1.273/274+ 노트 (68cf466b 기준 :127), HTML 주석 안)은 권한 검사기가 완전히 분석할 수 없는 Bash 명령이 이 설정에서 프롬프트를 건너뛰던 결함의 수정을 기록합니다. 추적되는 프로젝트 settings와 그 `templates/` 미러에는 이 설정이 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "5600fc87:$f" | jq '(.permissions // {}) | has("blockReadsOutsideWorkingDirectories")'; done` = `false`, `false`). `for f in .claude/settings.json templates/.claude/settings.json; do git show "5600fc87:$f" | jq -c '{defaultMode: (.permissions.defaultMode // "unset"), has: ((.permissions // {}) | has("defaultMode"))}'; done`의 출력은 `{"defaultMode":"bypassPermissions","has":true}`, `{"defaultMode":"unset","has":false}`이므로, 추적되는 프로젝트 settings의 `permissions.defaultMode`는 `bypassPermissions`이고 `templates/` 미러에는 이 키가 없습니다. R010은 2.1.257부터 프로젝트·로컬의 `bypassPermissions`가 무시된다고 기록하고, `claude -p` 실측(CC 2.1.289)으로 그 결과를 두 갈래로 나눕니다. 사용자 값이 `bypassPermissions`가 아니면(`plan`/`auto`/`acceptEdits`) 무시된 범위가 `default`로 귀결되어 사용자 값을 덮고, 사용자 값이 `bypassPermissions`이면 결과가 `bypassPermissions`로 남습니다. R010의 원천 목록(managed·local·project·user 설정과 실행 플래그)과 우선순위에 따르면 두 갈래 모두 local·managed 설정이나 실행 플래그가 다른 모드를 정하지 않을 때의 결과이며, managed 범위는 R010이 미측정 `[가설]`로 둡니다. 대화형 TTY 세션의 유효 모드는 R010이 `[가설]`로 남겨 두었습니다(`.claude/rules/MUST-orchestrator-coordination.md`의 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (68cf466b 기준 :588), 당시 주석 밖 본문 줄). 사용자·managed settings와 실행 플래그는 저장소 밖에 있으므로, 이 프롬프트가 이 저장소 세션에서 표시되는지는 관측하지 않았습니다 [가설 — 설정을 켠 auto mode 세션에서 작업 디렉토리 밖을 처음 읽을 때 문구를 확인하면 판정].
- CHANGELOG 원문: "Fixed file read permission prompts not showing where a symbolic link leads"
  (310) 파일 읽기 권한 프롬프트가 심볼릭 링크의 대상 위치를 보여 주지 않던 결함이 수정되었습니다. 쓰기 쪽의 같은 계열 수정은 이 가이드의 (280) 항목이 기록하며, 그 수정의 결과는 두 가지입니다. 하나는 심볼릭 링크 경로를 통한 쓰기에서 프롬프트가 실제 쓰기 위치를 표시하는 것이고, 다른 하나는 `acceptEdits`·allow 규칙·auto mode가 밖에 떨어지는 쓰기를 더 이상 승인하지 않는 것입니다. 관측한 범위에서 이 저장소의 추적 심볼릭 링크는 `docs/plans/refs/latest` 1개이며(`git ls-files -s | awk '$1=="120000"{print $4}'`), 대상은 저장소 안의 상대 경로 `../2025-01-25`입니다(`git cat-file -p 5600fc87:docs/plans/refs/latest`). 이 수정의 대상은 프롬프트에 표시되는 내용이며, `.claude/settings.json`의 `permissions` 규칙은 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed background cleanup deleting some recent files, such as pasted images, when `cleanupPeriodDays` is set to a very large value"
  (310) `cleanupPeriodDays`를 매우 큰 값으로 설정했을 때 백그라운드 정리가 붙여 넣은 이미지 같은 최근 파일 일부를 지우던 결함이 수정되었습니다. 추적되는 프로젝트 settings와 그 `templates/` 미러에는 `cleanupPeriodDays`가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "5600fc87:$f" | jq 'has("cleanupPeriodDays")'; done` = `false`, `false`). 저장소 안에서는 `git grep -n cleanupPeriodDays 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`의 히트가 R011의 HTML 주석 안 DETAIL 블록(자동 주입되지 않음, 주석 시작 `.claude/rules/SHOULD-memory-integration.md`의 「Failure Policy」 DETAIL 「v2.1.271/273+ background dedup/resume file-read/blockReadsOutside…」 시작줄 (8174bf0b 기준 :551))에 있는 노트(같은 DETAIL 안 v2.1.271/273+ 노트(현재는 문구가 일부 고쳐짐) (8174bf0b 기준 :552))와 그 `templates/` 미러, `wiki/rules/r011.md:142` 사본의 서술 3건이며, 이 키를 설정하는 추적 파일은 이 출력에 없습니다. 따라서 저장소 설정 범위에서는 결함 조건(매우 큰 값 설정)이 관측되지 않았습니다. 사용자 settings의 값은 저장소 밖이므로 이 결론에 넣지 않습니다.

### MCP

- CHANGELOG 원문: "Changed the error for an MCP tool call that times out in a non-interactive session while the server's elicitation is unanswered: it now tells Claude that no answer came and not to repeat the call"
  (310) 비대화형 세션에서 서버의 elicitation에 답이 없는 채로 MCP 도구 호출이 타임아웃되면, 이제 오류가 Claude에게 답이 오지 않았다는 사실과 호출을 반복하지 말라는 지시를 함께 알려 줍니다. 5600fc87 기준 이 저장소의 `.mcp.json`은 `ontology-rag`(stdio, 명령 `.venv/bin/python -m ontology_rag.mcp_server`)와 `eraser`(http, `https://app.eraser.io/api/mcp`) 두 서버를 두었습니다(`git show 5600fc87:.mcp.json | jq -c '.mcpServers | to_entries[] | {name: .key, type: .value.type, command: .value.command, args: .value.args, url: .value.url}'`). `ontology-rag`의 서버 소스는 추적 파일 `packages/ontology-rag/src/ontology_rag/mcp_server.py`이며, `git grep -n -i elicit 5600fc87 -- packages`는 출력이 없었습니다(rc=1). 따라서 추적 소스 범위에서 `ontology-rag`가 elicitation을 요청하는 코드는 관측되지 않았습니다. `.venv`에 설치된 실행본이 이 추적 소스와 같은지는 기기 로컬 상태라 확인하지 않았습니다. 원격 http 서버 `eraser`가 elicitation을 요청하는지는 관측하지 않았습니다 [가설 — 서버 동작이나 `-p` 실행 로그로 판정]. 추적되는 프로젝트 settings와 그 `templates/` 미러에는 `Elicitation`·`ElicitationResult` 훅 키가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "5600fc87:$f" | jq -c '.hooks | {Elicitation: has("Elicitation"), ElicitationResult: has("ElicitationResult")}'; done` = 두 줄 모두 `{"Elicitation":false,"ElicitationResult":false}`). 저장소 전체로 넓힌 `git grep -l -i elicit 5600fc87 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`의 히트 파일 8개는 R006 훅 카탈로그(`.claude/rules/MUST-agent-design.md`, 히트 줄은 HTML 주석 안)와 그 `templates/` 미러, `tests/unit/core/` 테스트 4개, `wiki/guides/claude-code.md`, `wiki/rules/r006.md`입니다. R004의 Retryable 행은 "Retry up to 3x with backoff (1s, 2s, 4s), then report"를 규정합니다(`.claude/rules/SHOULD-error-handling.md`의 「Recovery」 DETAIL 「## Recovery original wording」 Retryable 행 (8174bf0b 기준 :25), 주석 밖 표 행). 새 오류 문구는 같은 호출을 반복하지 말라고 지시하므로, `-p` 무인 실행에서 elicitation 미응답 타임아웃 오류를 받으면 R004의 Retryable 행보다 Non-recoverable 행(「Recovery」 DETAIL 「## Recovery original wording」 Non-recoverable 행 (8174bf0b 기준 :26))으로 다루는 편이 문구와 맞습니다 [가설 — 이 오류를 실제로 받은 사례는 미관측]. 이 문서는 룰 반영 여부를 정하지 않습니다.

기타 19건 — 이 저장소 비해당(일부 gateway·호환 서버가 `effort-2025-11-24` beta 값이나 대화 중간 system 메시지를 거부할 때 그것들 없이 다시 시도하는 수정, 긴 편집 뒤 외부 편집기를 닫는 순간 질문의 auto-continue 타임아웃이 발화하던 터미널 UI 결함, Git Bash가 없고 훅 명령이 따옴표 문자열뿐일 때 PreToolUse·PermissionRequest 훅이 도구 호출을 통과시키던 Windows 전용 결함, mod `Image` 렌더링, AppArmor 제한이 bubblewrap의 샌드박스 시작을 막을 때 Linux `/sandbox`가 표시하는 안내, `[VSCode]` 2건, `[Cloud sessions]` 7건, `[Claude Tag]` 3건, `[Code Review]` 2건). 실측: `gh release view v2.1.310 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 26건 중 위 본문 7건을 다뤘으므로 26 − 7 = 19건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 릴리즈의 본문 7건은 다음과 같습니다. 추가 1건은 Bedrock·Vertex·Foundry에서, 그리고 텔레메트리나 비필수 트래픽을 끈 경우의 Monitor 도구·플러그인 monitor 제공과 그 환경의 긴 foreground sleep 차단입니다. 결함 수정 3건은 "Prompt is too long" 오류 뒤 dense text 대화의 compaction, 심볼릭 링크 대상을 보여 주지 않던 파일 읽기 권한 프롬프트, `cleanupPeriodDays`가 매우 클 때 최근 파일 일부를 지우던 백그라운드 정리입니다. 개선 2건은 트랜스크립트 파일이 매우 클 때 비대화형 세션의 compaction 메모리, 그리고 auto mode의 작업 디렉토리 밖 첫 읽기 프롬프트입니다. 변경 1건은 비대화형 세션에서 elicitation 미응답으로 타임아웃된 MCP 도구 호출의 오류 문구입니다. 위 항목별 측정(`git show 5600fc87:`·`jq`·`git grep`·`git cat-file`) 범위에서 추적되는 저장소 설정(`.claude/settings.json`, `templates/.claude/settings.json`, `.mcp.json`)을 바꿔야 하는 항목은 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄).
- 후속 실측 후보(본문 `[가설]` 9개에 대응, `awk '/^## v2\.1\.310 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | grep -o '\[가설 —' | wc -l` = 9): (1) Bedrock·Vertex·Foundry나 텔레메트리·비필수 트래픽을 끈 환경에서 Monitor 도구 제공과 긴 foreground sleep 차단을 확인합니다. 이때 `monitoring-setup` 스킬의 Enterprise Configuration 예시(`.claude/skills/monitoring-setup/SKILL.md:262`~`:264`)를 적용한 경로와 `skills-sh-search`의 `DISABLE_TELEMETRY=1` 안내(`.claude/skills/skills-sh-search/SKILL.md:211`)를 셸에 export한 경로를 함께 보고, agora watchdog 서브셸의 `sleep`(`.claude/skills/agora/scripts/judge.sh:140`, `.claude/skills/agora/scripts/reviewers.sh:106`)과 auto-dev 워크플로 ci-check 단계의 poll loop(`.claude/skills/pipeline/workflows/auto-dev.yaml`의 "Wait for runs triggered by the new tag/push" 항목)가 차단되는지도 확인합니다. (2) `diagram-design`(5600fc87 기준으로 있던 스킬이며 6d87f062에서 제거되었습니다)으로 SVG 텍스트가 많이 쌓인 대화에서 "Prompt is too long" 오류 뒤 compaction을 거친 다음 요청이 다시 실패하는지 확인합니다. (3) 트랜스크립트 파일이 매우 큰 장기 `-p` `/fsd` 실행에서 compaction 시점 메모리를 2.1.310 전후로 비교합니다. (4) `permissions.blockReadsOutsideWorkingDirectories`를 켠 auto mode 세션에서 작업 디렉토리 밖 첫 읽기 프롬프트의 문구를 확인합니다. (5) 원격 http 서버 `eraser`가 elicitation을 요청하는지 확인합니다. (6) 비대화형 세션에서 elicitation 미응답 타임아웃 오류를 실제로 받은 사례가 있는지 확인합니다.
- (310) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.311 (2026-10-26)

> Issue: #1890 — Claude Code v2.1.311 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-04)의 최신 릴리즈는 2.1.318입니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 10`의 첫 행이 `v2.1.318 Latest`이고 이어서 v2.1.317, v2.1.316, v2.1.314, v2.1.312, v2.1.311, v2.1.310 순이며 v2.1.313과 v2.1.315는 이 목록에 나오지 않습니다). 이 릴리즈의 게시 시각은 2026-10-26T21:51:23Z입니다(`gh release view v2.1.311 -R anthropics/claude-code --json publishedAt`). 이후 릴리즈 2.1.312, 2.1.314, 2.1.316, 2.1.317, 2.1.318의 본문(예: `gh release view v2.1.312 -R anthropics/claude-code --json body --jq .body`)을 처음에는 키워드로 훑었고, 정정 라운드에서 저장해 둔 본문 파일을 다시 읽어 아래 8건과 관련된 후속 변경을 모았습니다. 본문 8건을 직접 되돌리는 항목은 관측하지 못했습니다. 관련 후속 변경은 다음과 같으며 위 인용을 읽은 범위에서 롤백이 아니라 인접 영역의 추가 변경입니다.
> - 셸 명령·백그라운드(타임아웃 항목 관련): (318) "Changed background subagents to move a shell command to the background after 3 minutes on all providers, so the prompt cache doesn't expire while it runs", (317) "Changed SendMessage so a message to a running background agent arrives earlier: its running command moves to the background, without being stopped", (316) "Fixed shell commands being left running on macOS and Linux when Claude Code exits by itself, for example when credentials are refused or a cloud session is archived", (317) "Fixed child processes of a stopped shell command sometimes being sent SIGTERM twice, which could make some programs skip their cleanup".
> - 작업 디렉토리(Bash 설명문 항목 관련): (318) "Fixed a shell command approved after a self-hosted runner or cloud session restart running in the session's start folder, not the folder it was asked in; if that folder can't be entered, it is not run"는 작업 디렉토리가 요청 시점과 다르게 적용되던 별도 결함의 수정이며, (312) "Fixed per-directory and `paths:` skills not being found after a Bash `cd` deeper into a git repository"는 Bash `cd` 뒤의 스킬 탐색을 고칩니다. 두 수정이 이 저장소의 `cd` 사용과 관계되는지는 관측하지 않았습니다 [가설 — 러너·클라우드 재시작 뒤 승인된 명령의 실행 폴더를 비교하고, 하위 디렉토리에서 `cd` 뒤 스킬이 탐색되는지 확인하면 판정].
> - 파일 재읽기(낡은 CLAUDE.md 항목 관련): (317) "Removed the Read tool's "file unchanged since your last Read" stub: reading an unchanged file again returns its content", (317) "Fixed "Prompt is too long" after automatic compaction in sessions whose very large CLAUDE.md changed since it was last sent".
> - `[1m]` 표기 관련: (317) "Fixed `DISABLE_PROMPT_CACHING_OPUS` and `DISABLE_PROMPT_CACHING_SONNET` having no effect on `[1m]`, other-region and undated spellings of the default model", (316) "[VSCode] Fixed the missing Effort slider, Ultracode switch and model name when the model setting has the `[1m]` tag, such as `opus[1m]`".
> 이 8건 밖에서 (312)는 하위 디렉토리의 매우 큰 CLAUDE.md나 룰 파일을 앞부분만 보고 덮어쓰던 결함을 고쳤습니다. 이 요약은 후속 본문 5개를 읽고 고른 것이므로 누락이 있을 수 있으며, 완전한 열거로 쓰지 않습니다.

### 서브에이전트 · 훅

- CHANGELOG 원문: "Fixed `SubagentStop` hooks running about twice a minute for each running subagent instead of once when it finishes"
  (311) `SubagentStop` 훅이 서브에이전트가 끝날 때 한 번만 실행되어야 하는데, 실행 중인 서브에이전트마다 분당 약 두 번씩 실행되던 결함이 수정되었습니다. 이 저장소는 SubagentStop 훅을 배선합니다(`git grep -n 'SubagentStop' 06f15d8f -- .claude/hooks/hooks.json .claude/settings.json`의 06f15d8f 기준 코드 앵커는 `.claude/hooks/hooks.json:268`과 `.claude/settings.json:301`의 `"SubagentStop": [` 두 줄이었으며, 같은 검색이 `:483`·`:516`의 PostToolUse 설명 문구 2줄도 함께 냈습니다). 그룹 수는 `git show 06f15d8f:.claude/hooks/hooks.json | jq '.hooks.SubagentStop | length'` = 1, `git show 06f15d8f:.claude/settings.json | jq '.hooks.SubagentStop | length'` = 1이고 matcher는 `*`입니다. 관측한 범위(`git show 06f15d8f:.claude/settings.json | jq -r '.hooks.SubagentStop[]?.hooks[]?.command'`)의 훅 명령은 `task-outcome-recorder.sh`, `stall-detection-advisor.sh`, `auto-continue-guard.sh`, `r007-r008-drift-advisor.sh` 4개이며 `hooks.json`도 같은 순서의 4개입니다(같은 `jq` 식을 `06f15d8f:.claude/hooks/hooks.json`에 실행). 4개 훅에는 `timeout` 키가 정의되어 있지 않습니다(`git show 06f15d8f:.claude/settings.json | jq '[.hooks.SubagentStop[].hooks[] | has("timeout")]'` = `false` 4개). 네 파일(`.claude/settings.json`, `.claude/hooks/hooks.json`와 두 `templates/` 미러)의 `.hooks.SubagentStop` 배선은 서로 같습니다. `diff <(git show 06f15d8f:.claude/settings.json | jq -S '.hooks.SubagentStop') <(git show 06f15d8f:.claude/hooks/hooks.json | jq -S '.hooks.SubagentStop')`, 이 `.claude/settings.json`을 `06f15d8f:templates/.claude/settings.json`과, `.claude/hooks/hooks.json`을 `06f15d8f:templates/.claude/hooks/hooks.json`과 같은 식으로 비교한 diff까지 세 diff 모두 출력이 없습니다. `task-outcome-recorder.sh`는 모델 escalation 판단용 결과 기록을 목적으로 하고(스크립트 헤더 주석 "Record agent outcomes for model escalation decisions"), R021 표는 `r007-r008-drift-advisor.sh`의 SubagentStop 배선을 advisory로 규정합니다(`.claude/rules/MUST-enforcement-policy.md`의 "Advisory (proactive)" 행). 원문의 서술은 결함이 있던 버전에서 이 훅이 실행 중인 서브에이전트마다 분당 약 두 번 실행되었다는 것입니다. 이 서술을 이 저장소에 적용하면 위 4개 훅이 그 비율로 실행되었다는 추론이 되며, 이 추론은 원문이 아니라 이 문서의 것입니다. 그 결과 결과 기록이 중복되었거나 advisory가 반복 전달되었는지는 관측하지 않았습니다 [가설 — 2.1.310 이전 세션의 결과 기록 파일과 transcript에서 같은 서브에이전트에 대한 중복 기록이 있는지 확인하면 판정].

### 컨텍스트 · compaction

- CHANGELOG 원문: "Fixed Claude seeing stale MEMORY.md and CLAUDE.md content right after automatic compaction when those files were edited earlier in the session"
  (311) 세션 앞부분에서 MEMORY.md와 CLAUDE.md를 편집한 경우, 자동 compaction 직후 Claude가 편집 전의 낡은 내용을 보던 결함이 수정되었습니다. R011은 `memory: project|user|local` 에이전트의 MEMORY.md 첫 200줄을 프롬프트에 싣는다고 규정하고(`.claude/rules/SHOULD-memory-integration.md`의 "loads first 200 lines of MEMORY.md" 문장), R010 「Session Continuity」(`.claude/rules/MUST-orchestrator-coordination.md`)는 compaction 뒤 CLAUDE.md를 다시 읽으라고 지시합니다. 장시간 세션에서 MEMORY.md를 세션 중에 편집하는 경우가 원문의 조건에 듭니다. 그 편집이 실제로 얼마나 일어나는지는 측정하지 않았습니다 [가설 — 세션 transcript에서 MEMORY.md에 대한 Write·Edit 호출 빈도를 세면 판정]. 이 저장소의 어떤 세션에서 낡은 내용이 실제로 관측되었는지도 확인하지 못했습니다 [가설 — 2.1.310 이전 세션에서 MEMORY.md를 편집한 뒤 자동 compaction이 일어난 transcript에서 편집 전 내용을 인용한 사례가 있으면 판정]. 후속 릴리즈의 관련 변경은 위 Scope-ceiling 절의 파일 재읽기 항목입니다. 그 변경이 compaction 뒤 CLAUDE.md 재읽기 지시에 영향을 주는지는 관측하지 않았습니다 [가설 — 2.1.317 미만에서 compaction 전에 읽은 같은 CLAUDE.md를 compaction 뒤 변경 없이 다시 Read해 스텁이 반환되는지 확인하면 판정].
- CHANGELOG 원문: "Fixed long freezes at startup and after reading or editing files when a CLAUDE.md file holds a very long list item"
  (311) CLAUDE.md에 매우 긴 목록 항목이 있을 때 시작 시점과 파일 읽기·편집 뒤에 길게 멈추던 결함이 수정되었습니다. 원문은 "very long"의 기준 길이를 밝히지 않습니다. 이 저장소 루트 CLAUDE.md의 줄 길이는 단위를 나누어 쟀습니다. 삽입 전(06f15d8f) 기준 바이트로 가장 긴 줄은 `git show 06f15d8f:CLAUDE.md | LC_ALL=C awk '{ if (length>m) m=length } END {print m}'` = 382였습니다(macOS `awk`의 `length`는 이 환경에서 바이트를 셉니다). 문자 기준은 `git show 06f15d8f:CLAUDE.md | python3 -c "import sys; L=sys.stdin.read().split('\n'); print(max(len(l) for l in L), sum(1 for l in L if len(l)>300))"` = `248 0`으로, 최장 줄은 248자였고 300자를 넘는 줄은 없었습니다. 이 긴 줄들은 목록 항목이 아니었습니다. 원문의 조건은 목록 항목이므로 목록 줄(`-`, `*`, `+` 또는 `숫자.`로 시작)을 따로 쟀습니다. `git show 06f15d8f:CLAUDE.md | python3 -c "import sys,re; L=sys.stdin.read().split('\n'); li=[(len(l),len(l.encode()),i+1) for i,l in enumerate(L) if re.match(r'\s*([-*+]|\d+\.) ',l)]; print(max(li), max(li,key=lambda t:t[1]), len(li))"` = `(91, 171, 10) (91, 171, 10) 13`이어서 목록 줄은 13줄이었고 가장 긴 것은 10번째 줄의 91자·171바이트였습니다. 룰 파일과 하위 디렉토리의 CLAUDE.md는 이 항목에서 측정하지 않았습니다. 이 저장소의 CLAUDE.md가 원문의 조건에 드는지, 그리고 지연이 실제로 있었는지는 관측하지 않았습니다 [가설 — 기준 길이가 공개되지 않았으므로, 2.1.310과 2.1.311에서 같은 저장소의 시작 지연을 비교해 차이가 없으면 비해당].

### MCP · 서브에이전트

- CHANGELOG 원문: "Fixed subagents being unable to use MCP tools from servers that finish connecting after the subagent starts"
  (311) 서브에이전트가 시작된 뒤에 연결을 마치는 서버의 MCP 도구를 서브에이전트가 쓰지 못하던 결함이 수정되었습니다. 에이전트 프론트매터에 `mcpServers`를 선언한 에이전트는 관측하지 못했습니다. `git grep -n -E 'mcpServers' 06f15d8f -- .claude/agents`의 유일한 히트는 `.claude/agents/infra-aws-expert.md:86`의 본문 문장("add `aws-mcp` to the agent's `mcpServers` in `.mcp.json` or the agent frontmatter to activate")이고, `git grep -n -E '^mcpServers' 06f15d8f -- .claude/agents`는 출력이 없습니다(rc=1). 따라서 영향 대상은 프론트매터 선언이 아니라 세션에 연결된 MCP 서버를 서브에이전트가 쓰는 경로입니다. 06f15d8f 기준 추적되는 `.mcp.json`의 서버는 `git show 06f15d8f:.mcp.json | jq -r '.mcpServers | keys[]'` = `eraser`, `ontology-rag`였습니다(당시 R019 enrichment가 `ontology-rag`를 호출하는 쪽은 오케스트레이터였습니다). 이 서버들의 연결이 서브에이전트 시작보다 늦어지는 세션이 있었는지, 그때 서브에이전트가 도구를 쓰지 못했는지는 관측하지 않았습니다 [가설 — 서버 연결이 서브에이전트 시작보다 늦는 세션에서 서브에이전트를 스폰해 `eraser`·`ontology-rag` 도구가 노출되는지 확인하면 판정].

### Bash 도구

- CHANGELOG 원문: "Fixed the Bash tool description claiming the working directory always persists between calls"
  (311) Bash 도구의 설명문이 호출 사이에 작업 디렉토리가 항상 유지된다고 주장하던 것이 수정되었습니다. R005에는 이 주제의 조항이 있습니다(`git show 06f15d8f:.claude/rules/MAY-optimization.md | sed -n '89p'`, 내용 앵커는 문장 "Bash `cd`는 세션 cwd로 남습니다(#1778, #1767)"). 그 조항은 지속 `cd`가 이후 명령의 상대 경로를 어긋나게 하므로 "절대 경로나 서브셸 `( cd <dir> && … )`만 사용하고 지속 `cd`는 남기지 않습니다"라고 지시하며, 도구 설명문의 "항상 유지" 서술에 의존하지 않는 방향이라 이 수정과 충돌하지 않습니다. 원문은 설명문의 서술을 바로잡는다고만 밝히며, 어떤 조건에서 작업 디렉토리가 유지되지 않는지는 밝히지 않습니다. 그 조건에서 R005 조항의 전제("세션 cwd로 남습니다")가 바뀌는지는 관측하지 않았습니다 [가설 — 작업 디렉토리 유지가 깨지는 조건을 재현해 `cd` 뒤 다음 호출의 `pwd`를 비교하면 판정]. 위 Scope-ceiling 절의 (318) 시작 폴더 수정과 (312) `cd` 뒤 스킬 탐색 수정은 같은 영역의 별도 변경입니다.
- CHANGELOG 원문: "Improved shell commands that reach their timeout: the result now shows the output so far and says the command is still running in the background"
  (311) 타임아웃에 도달한 셸 명령의 결과가 지금까지의 출력을 보여 주고, 그 명령이 백그라운드에서 계속 실행 중이라고 알려 주도록 개선되었습니다. 즉 타임아웃이 곧 명령 종료를 뜻하지 않을 수 있습니다. 이 항목과 맞닿는 저장소 조항(R020의 "Failure/Interrupt Report ≠ Actual Failure", R005 「파이프 뒤 `$?`」)이 새 동작을 반영하는지는 이 실행에서 측정하지 않았습니다. 무인 루프에서 타임아웃 결과를 받으면 명령이 아직 돌고 있을 수 있다고 전제하고 `pgrep -f <패턴> | wc -l` 같은 독립 조회로 잔여 프로세스를 확인하는 편이 원문과 맞습니다 [가설 — 타임아웃을 일부러 내는 명령을 실행한 뒤 프로세스가 남아 있는지 확인하면 판정]. 후속 릴리즈의 관련 변경은 위 Scope-ceiling 절의 셸 명령·백그라운드 항목이며, (318)의 3분 뒤 백그라운드 이동은 "on all providers"로 모든 provider에 적용됩니다.

### 모델 · 재시도

- CHANGELOG 원문: "Changed model names and IDs to drop the `[1m]` suffix and its label on models where the suffix has no effect; the suffix is still accepted"
  (311) 접미사가 효과를 내지 않는 모델에서는 모델 이름과 ID에서 `[1m]` 접미사와 그 라벨이 빠지도록 바뀌었고, 접미사 자체는 계속 받아들여집니다. 변경 대상은 이름과 ID의 표기입니다. 06f15d8f 기준 R006 Tier 2 절에는 "Extended context suffix: `[1m]` (e.g., `claude-opus-4-6[1m]`) — enables 1M token context window." 문장이 있었고(`git grep -n 'Extended context suffix' 06f15d8f -- .claude/rules/MUST-agent-design.md` = 「Tier 2 — Full model IDs」 `[1m]` 접미사 문장(현재는 같은 절의 "Full IDs are valid ONLY…" 줄에 병합) (69c9a838 기준 :62)), 이 문장은 접미사를 입력으로 쓰는 방법을 기술하므로 이름 표기 변경과 직접 충돌하지 않습니다 [가설 — 원문이 접미사를 효과 없는 모델에서 입력하는 동작의 변화를 언급하지 않으므로, 해당 모델에서 접미사 입력 뒤 컨텍스트 창이 이전과 같은지 확인하면 판정]. 에이전트 프론트매터에는 이 접미사를 쓰는 파일이 없습니다(`git grep -c -F '[1m]' 06f15d8f -- .claude/agents | wc -l` = 0). `[1m]` 리터럴이 나오는 줄은 `.claude/hooks/scripts/audit-log.sh:29`의 주석 1줄뿐이며 코드 줄은 없습니다(관측한 범위, `git grep -n -F '[1m]' 06f15d8f -- .claude/hooks .claude/statusline.sh templates/.claude/statusline.sh`). 모델 문자열을 다루는 코드는 있습니다. `.claude/statusline.sh`는 `.model.display_name`을 읽고(`:98`) `*[Oo]pus*` 같은 글롭으로 분기하므로(`:156`, `git show 06f15d8f:.claude/statusline.sh | command grep -n -E 'model\.display_name|\*\[Oo\]pus'`) 접미사 유무와 무관하게 같은 분기에 듭니다. `audit-log.sh`는 `resolvedModel`을 다루며(`:28`, `:40`, `git show 06f15d8f:.claude/hooks/scripts/audit-log.sh | command grep -n -E 'resolvedModel|\[1m\]'`) 주석 `:29`가 "claude-opus-5[1m]"을 값의 예로 듭니다 [가설 — audit 기록의 model 값 형태(예: claude-opus-5[1m] → claude-opus-5)가 2.1.311 전후로 바뀌는지는 그 전후 기록을 비교하면 판정]. 어느 모델이 효과 없는 모델에 드는지는 원문이 밝히지 않으므로 이 문서는 모델 목록을 확정하지 않습니다. 후속 릴리즈의 관련 수정은 위 Scope-ceiling 절의 (317)·(316) 항목입니다.
- CHANGELOG 원문: "Fixed Claude Code retrying requests the API marked not to retry, which could hold a turn for minutes or, in unattended retry mode (`CLAUDE_CODE_RETRY_WATCHDOG`), indefinitely"
  (311) API가 재시도하지 말라고 표시한 요청을 Claude Code가 재시도하던 결함이 수정되었습니다. 그 결함은 한 턴을 몇 분간 붙잡을 수 있었고, 무인 재시도 모드(`CLAUDE_CODE_RETRY_WATCHDOG`)에서는 무기한 붙잡을 수 있었습니다. 이 저장소에서 `CLAUDE_CODE_RETRY_WATCHDOG`를 언급하는 곳은 삽입 전(06f15d8f) 기준 관측한 범위(`git grep -c 'CLAUDE_CODE_RETRY_WATCHDOG' 06f15d8f -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 `.claude/rules/MUST-agent-teams.md`, `templates/.claude/rules/MUST-agent-teams.md`, `wiki/guides/claude-code.md`, `wiki/rules/r018.md` 각 1줄입니다. 이 가이드는 삽입 전(06f15d8f) 기준, 이 절을 제외하고 같은 변수를 4개 항목(288)·(295)·(301)·(305)에서 다룹니다(`git grep -n 'CLAUDE_CODE_RETRY_WATCHDOG' 06f15d8f -- guides/claude-code/15-version-compatibility.md | wc -l` = 8로, 항목당 CHANGELOG 원문 줄과 설명 줄 2줄씩입니다). 삽입 전(06f15d8f) 기준으로 이 변수를 설정하는 파일은 관측하지 못했습니다(`git grep -n 'CLAUDE_CODE_RETRY_WATCHDOG' 06f15d8f -- .claude/rules/MUST-agent-teams.md templates/.claude/rules/MUST-agent-teams.md wiki/guides/claude-code.md wiki/rules/r018.md`의 히트 4줄은 읽어 확인한 결과 언급 줄입니다). R004의 Retryable 행은 "Retry up to 3x with backoff (1s, 2s, 4s), then report"를 규정하며(`.claude/rules/SHOULD-error-handling.md`의 Recovery 표), 이 수정은 플랫폼 재시도가 "재시도 금지" 표시를 따르게 하는 방향이라 R004와 충돌하지 않습니다. 이 저장소의 무인 실행이 `CLAUDE_CODE_RETRY_WATCHDOG`를 켜고 도는지는 관측하지 않았습니다 [가설 — 무인 세션의 환경 변수를 `claude -p` 실행 환경에서 확인하면 판정].

기타 84건 — 이 저장소 비해당(`self-hosted-runner` 옵션과 오류 처리, Explanatory 출력 스타일 팁, 1M 컨텍스트 크레딧 오류 시 compaction 후 계속, Write·Edit의 대량 변경 지연과 미리보기, @ 파일 선택기와 `.ignore` 규칙, 격리 worktree와 백그라운드 서브에이전트, 셸 이름을 잘못 표기하던 환경 블록, `claude mcp` 명령과 `/mcp` 표기, Remote Control·Cloud·Cowork 세션 관련 항목, `ultrathink` 변경, `DISABLE_COMPACT` 관련 항목, `/ide`·`/rewind`·`/usage`·`/effort` 표기, 화면 낭독 모드, `[VSCode]`·`[Cloud sessions]`·`[Claude Tag]`·`[Code Review]` 접두 항목 등). 다음 두 항목은 비해당으로 단정하지 않고 보류합니다. 첫째, `claude -p`·SDK 세션이 트랜스크립트 메시지를 순서 없이 저장하거나 되돌린 메시지를 남기던 결함은 이 저장소가 transcript를 읽는 훅을 가지고 있고(`git grep -l -E 'transcript_path' 06f15d8f -- .claude/hooks` 출력에 `r007-r008-drift-advisor.sh`, `session-env-check.sh`, `subagent-failure-advisor.sh`, `task-outcome-recorder.sh`) `/fsd`가 `-p` 실행을 다루므로(`git grep -l -E 'claude -p|-p ' 06f15d8f -- .claude/skills/fsd`의 히트 `.claude/skills/fsd/SKILL.md`) 해당 여부를 판정하지 못했습니다 [가설 — `-p` 세션의 transcript에서 메시지 순서 역전이나 되돌린 메시지가 훅 판정 입력에 나타나는지 확인하면 판정]. 둘째, 에이전트 팀 `--resume` 시 빈 작업 목록 항목은 R018 Detection이 Teams 비활성이라고 규정하는 환경 전제(`.claude/rules/MUST-agent-teams.md`의 `## Detection` 절)에 따라 비해당 쪽으로 보지만, 이 환경에서 팀을 재개한 사례는 관측하지 않았습니다 [가설 — 팀을 만든 세션을 `--resume`으로 재개해 작업 목록이 비는지 확인하면 판정]. 삽입 전(06f15d8f) 기준 `ultrathink`는 `git grep -l -i 'ultrathink' 06f15d8f -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력이 비어 있는 관측 범위에서 저장소 파일이 언급하지 않습니다. 실측: `gh release view v2.1.311 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 92건 중 위 본문 8건을 다뤘으므로 92 − 8 = 84건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 릴리즈의 본문 8건은 다음과 같습니다. 결함 수정 5건은 SubagentStop 훅의 반복 실행, 자동 compaction 직후의 낡은 MEMORY.md·CLAUDE.md, 매우 긴 CLAUDE.md 목록 항목의 지연, 늦게 연결되는 MCP 서버의 서브에이전트 도구, API가 재시도 금지로 표시한 요청의 재시도입니다. Bash 도구 쪽은 설명문의 작업 디렉토리 서술 수정 1건과 타임아웃 결과 표시 개선 1건이고, 변경 1건은 `[1m]` 접미사 표기입니다. 위 항목별 측정(`git show 06f15d8f:`·`jq`·`git grep`) 범위에서 추적되는 저장소 설정을 바꿔야 하는 항목은 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄). 룰 변경 후보는 없습니다.
- 후속 실측 후보(본문 `[가설]` 14개에 대응, `awk '/^## v2\.1\.311 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | grep -o '\[가설 —' | wc -l` = 14): (1) 2.1.310 이전 세션의 결과 기록 파일에서 SubagentStop 훅의 중복 기록을 확인합니다. (2) 러너·클라우드 재시작 뒤 승인된 명령의 실행 폴더와 하위 디렉토리 `cd` 뒤 스킬 탐색을 확인합니다. (3) MEMORY.md 편집 빈도와 편집 뒤 자동 compaction의 낡은 내용 인용을 확인합니다. (4) 같은 저장소의 시작 지연을 2.1.310과 2.1.311에서 비교합니다. (5) 늦게 연결되는 MCP 서버를 쓰는 세션에서 서브에이전트의 `eraser`·`ontology-rag` 도구 노출을 확인합니다. (6) 작업 디렉토리 유지가 깨지는 조건을 재현합니다. (7) 타임아웃을 낸 명령의 잔여 프로세스를 확인합니다. (8) 효과 없는 모델에서 접미사 입력 뒤 컨텍스트 창을 비교합니다. (9) 무인 세션의 `CLAUDE_CODE_RETRY_WATCHDOG` 설정 여부를 확인합니다. (10) `-p` 세션 transcript의 순서 역전 여부를 확인합니다. (11) 팀을 만든 세션을 `--resume`으로 재개해 작업 목록을 확인합니다. (12) audit 기록의 model 값 형태를 2.1.311 전후로 비교합니다. (13) 2.1.317 미만에서 compaction 전에 읽은 같은 CLAUDE.md를 compaction 뒤 변경 없이 다시 Read해 스텁 반환 여부를 확인합니다.
- (311) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.312 (2026-10-27)

> Issue: #1891 — Claude Code v2.1.312 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-04)의 최신 릴리즈는 2.1.318입니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 10`의 첫 행이 `v2.1.318 Latest`이며 2026-11-04T00:01:03Z에 게시되었습니다). 같은 목록에는 v2.1.317, v2.1.316, v2.1.314, v2.1.312, v2.1.311, v2.1.310이 이어지고 이 목록 범위에서 v2.1.313과 v2.1.315 릴리즈는 관측되지 않았습니다. 이 릴리즈의 게시 시각은 2026-10-27T20:24:20Z입니다(`gh release view v2.1.312 -R anthropics/claude-code --json body,publishedAt`의 `publishedAt`). 이후 릴리즈 2.1.314·2.1.316·2.1.317·2.1.318의 본문을 `gh release view v2.1.314 -R anthropics/claude-code --json body --jq .body`와 같은 형태로(버전만 바꿔) 받아 불릿 줄(`command grep -c '^- '`로 각각 119·55·87·84줄)을 읽었고, 아래 본문 8건을 되돌리거나 취소하는 항목은 관측하지 못했습니다. 롤백 키워드 검색 `for v in 2.1.314 2.1.316 2.1.317 2.1.318; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body | command grep -iE 'revert|rolled|roll back|restor|reinstat|no longer' | wc -l; done`의 출력은 4·3·0·4이고 그 매칭 줄은 본문 8건의 주제가 아니었습니다. 주제 키워드 검색 `for v in 2.1.314 2.1.316 2.1.317 2.1.318; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body | command grep -ciE 'safety_event|autoCompact|paths:|at a time|concurren'; done`의 출력은 0·0·0·0입니다. 같은 주제를 이어 가는 후속 항목은 있습니다. 2.1.314는 flagged 요청의 다른 모델 재시도(`ANTHROPIC_DEFAULT_OPUS_MODEL`·`availableModels`·`deniedModels`)와 인식하지 못하는 모델 이름의 `--resume`·rewind 처리를, 2.1.316은 `/model <id>`가 인식하지 못하는 모델에 내는 경고를, 2.1.317은 매우 큰 CLAUDE.md가 바뀐 뒤 자동 compaction 이후의 "Prompt is too long" 수정과 Read 도구의 "file unchanged" 스텁 제거를, 2.1.318은 "Ask each time" 설정에서 서브에이전트가 전환 대신 멈추도록 한 변경과 `claude -p`의 실패 슬래시 커맨드 무출력 수정을 담았습니다. 2.1.314·2.1.316·2.1.317은 effort 처리도 손보았습니다(Invalid effort level 재시도, `CLAUDE_CODE_SUBAGENT_EFFORT`, 다른 모델 서브에이전트의 effort). 이 절에서 "삽입 전(06f15d8f)"의 06f15d8f는 v2.0.9 머지 커밋이며(`git log -1 --format='%h %s' 06f15d8f`), 같은 가이드의 v2.1.311·v2.1.314·v2.1.317 절이 들어가기 전 상태입니다(`git show 06f15d8f:guides/claude-code/15-version-compatibility.md | command grep -c -E '^## v2\.1\.31[147] '` = 0이며, 같은 명령의 0876990f 기준 값은 3입니다).

### 파일 쓰기 · 스킬 탐색 · 커맨드 로딩
- CHANGELOG 원문: "Fixed Claude overwriting a very large CLAUDE.md, rules file or @-included file in a subdirectory after seeing only its start; Write now asks Claude to read it all or edit in place"
  (312) 매우 큰 CLAUDE.md, rules 파일, @-include 파일을 Claude가 앞부분만 본 채 덮어쓰던 결함이 수정되었고(원문의 "in a subdirectory"가 어느 대상에 걸리는지는 아래에 적습니다), 이제 Write가 Claude에게 전체를 읽거나 제자리에서 편집하라고 요청합니다. 원문의 "in a subdirectory"가 세 대상 모두에 걸리는지 @-include 파일에만 걸리는지는 밝혀져 있지 않으며, 저장소 루트의 `CLAUDE.md`가 대상인지는 이 해석에 달려 있습니다. "매우 큰"의 기준 크기도 원문에 없습니다. 삽입 전(0876990f) 기준 저장소의 `CLAUDE.md`는 13,846바이트였고(`git ls-tree -r -l 0876990f CLAUDE.md templates/CLAUDE.md | awk '{print $4,$5}'`), 하위 디렉토리 사본 `templates/CLAUDE.md`는 13,817바이트였습니다(같은 출력). `.claude/rules/` 아래 파일 중 가장 큰 것은 106,386바이트였습니다(`git ls-tree -r -l 0876990f .claude/rules | awk '{print $4}' | sort -n | tail -1`). 이 크기는 `.claude/rules/MUST-orchestrator-coordination.md`의 값과 같았습니다(`git show 0876990f:.claude/rules/MUST-orchestrator-coordination.md | wc -c` = 106386). 이 저장소에서 "매우 큰"에 해당하는 파일이 있는지는 판정할 수 없습니다 [가설 — 임계 크기가 공개되거나, 앞부분만 읽은 상태(예: Read에 limit을 준 뒤)에서 큰 룰 파일에 Write로 전체 덮어쓰기를 지시했을 때 요청 문구가 나타나는지 확인하면 판정]. R010은 오케스트레이터가 파일을 직접 쓰지 못하게 하고 모든 파일 수정을 서브에이전트에 위임하게 합니다(`git grep -n 'MUST NEVER directly write' 0876990f -- .claude/rules/MUST-orchestrator-coordination.md`의 「Core Rule」 MUST NEVER 문장 (28d00c51 기준 :22)). 따라서 큰 룰 파일을 편집하는 쓰기 주체는 위임받은 서브에이전트이며, 이번 변경으로 그 서브에이전트가 전체 덮어쓰기 대신 읽기 또는 Edit를 요청받을 수 있습니다 [가설 — 앞부분만 읽은 상태(예: Read에 limit을 준 뒤)로 위임한 편집 1건에서 서브에이전트 세션에 같은 요청이 나타나는지 확인하면 판정]. 위임서에 부분 편집은 Edit로, 전체 재작성은 먼저 전체 읽기로 적는 것은 선택적 권고입니다. 원문이 이 수정의 대상으로 든 것은 앞부분만 본 매우 큰 CLAUDE.md·rules 파일·@-include 파일이고 "in a subdirectory"의 적용 범위는 앞서 적은 대로 모호하므로, 이 권고가 Write의 요청과 겹치는 범위는 판정하지 않습니다. 조항에는 삽입 전(06f15d8f) 기준으로 이 문구가 없습니다(`git grep -n -E '전체 재작성|read it all|edit in place|부분 편집' 06f15d8f -- .claude CLAUDE.md | wc -l` = 0). 2.1.317은 이 주제와 이어지는 변경으로 Read 도구의 "file unchanged since your last Read" 스텁을 없앴습니다(원문: "Removed the Read tool's "file unchanged since your last Read" stub: reading an unchanged file again returns its content").
- CHANGELOG 원문: "Fixed per-directory and `paths:` skills not being found after a Bash `cd` deeper into a git repository"
  (312) Bash로 git 저장소 안쪽 디렉토리로 `cd`한 뒤 디렉토리별 스킬과 `paths:` 스킬을 찾지 못하던 결함이 수정되었습니다. 관측한 범위에서 `paths:` frontmatter를 가진 스킬은 없습니다(`git grep -l -E '^paths:' 0876990f -- '.claude/skills/*/SKILL.md' | wc -l` = 0). 루트가 아닌 하위 디렉토리에 놓인 `.claude/skills`는 `templates/` 밖에서 삽입 전(06f15d8f) 기준으로 관측하지 못했습니다(`git ls-tree -r --name-only 06f15d8f | command grep -E '/\.claude/skills/' | command grep -v '^templates/' | wc -l` = 0). 반면 삽입 전(06f15d8f) 기준으로 `templates/.claude/skills`에는 SKILL.md가 114개 있습니다(`git ls-tree -r --name-only 06f15d8f templates/.claude/skills | command grep -c '/SKILL.md$'` = 114). 이것이 원문의 "디렉토리별 스킬"에 해당하는지는 원문이 정의하지 않아 판정할 수 없습니다. `templates/` 안쪽으로 `cd`한 세션에서 이 수정이 스킬 목록에 영향을 주었는지는 알 수 없습니다 [가설 — `git clone`으로 만든 일회용 git 사본의 `templates/.claude/skills` 아래에 고유 이름의 마커 SKILL.md를 두고, Bash `cd templates`가 세션 cwd로 남은 뒤(R005의 지속 `cd` 금지에 대한 프로브 한정 의도적 예외) 그 스킬이 호출 가능하거나 목록에 나타나는지를 2.1.311과 2.1.312 이상에서 비교하면 판정]. R005에는 "Bash `cd`는 세션 cwd로 남습니다(#1778, #1767)"로 시작하는 조항이 있고(`git grep -n '세션 cwd로 남습니다' 0876990f -- .claude/rules/MAY-optimization.md`의 「Efficiency」 DETAIL 「tool name / rule-deletion-guard / Bash cd (lines 87-91) original wording」 (780be7cd 기준 :89)), 지속 `cd`를 금지하므로 그만큼 노출이 줄어듭니다. 이번 수정은 `cd` 이후의 스킬 탐색 결함이므로 그 조항의 근거를 대체하지 않으며 서브셸 `( cd <dir> && … )` 권고도 그대로 유효합니다. 룰 문안 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed a command with an invalid name stopping all commands from loading, which could leave `claude -p` with no output"
  (312) 이름이 올바르지 않은 커맨드 하나가 모든 커맨드의 로딩을 멈추게 하고 그 결과 `claude -p`가 출력 없이 끝날 수 있던 결함이 수정되었습니다. 원문은 "invalid name"의 규칙을 밝히지 않습니다. 삽입 전(06f15d8f) 기준으로 `.claude/skills`에는 SKILL.md가 114개 있습니다(`git ls-tree -r --name-only 06f15d8f .claude/skills | command grep -c '/SKILL.md$'` = 114). frontmatter `name:` 값은 `git ls-tree -r --name-only 06f15d8f .claude/skills | command grep '/SKILL.md$' | while IFS= read -r p; do git show "06f15d8f:$p" | awk '/^---/{c++} c==1 && /^name:/{print $2; exit}'; done`로 추출하며, 그 출력 114줄 중 22개가 `omcustom:<kebab-case>` 형태이고(출력에 `| command grep -c '^omcustom:[a-z0-9-]*$'`를 붙이면 22) 두 형태(소문자 kebab-case, `omcustom:` 접두)에 모두 맞지 않는 이름은 관측하지 못했습니다(출력에 `| command grep -vcE '^[a-z0-9]+(-[a-z0-9]+)*$|^omcustom:[a-z0-9]+(-[a-z0-9]+)*$'`를 붙이면 0). 콜론이 들어간 이름이 "invalid name"에 해당하는지는 원문으로 판정할 수 없습니다. `omcustom:` 접두 이름이 로딩 실패를 일으키는 형태인지는 판정하지 않았습니다 [가설 — `claude -p`의 init 커맨드 목록에서 22개 `omcustom:` 이름이 로드되는지로 판정]. 2.1.314는 시작 실패 시 종료 코드 0과 무출력으로 끝나던 `claude -p`를 고쳤고(원문: "Fixed `claude -p` exiting with code 0 and no output when startup failed; it now prints the error and exits 1"), 2.1.318은 실패하거나 Claude만 호출할 수 있는 커스텀 슬래시 커맨드가 `claude -p`와 SDK 세션에서 아무것도 출력하지 않던 결함을 고쳤습니다. 둘 다 이 항목을 되돌리는 변경은 아닙니다.

### 훅 · 서브에이전트 compaction · 텔레메트리
- CHANGELOG 원문: "Changed prompt and agent hooks to run at most 24 at a time per session, sub-agents included, plus at most 12 that have waited longer than their event's timeout; a `timeout` under 1 second now counts as 1 second"
  (312) prompt 훅과 agent 훅이 서브에이전트를 포함해 세션당 동시에 최대 24개까지 실행되도록 바뀌었고, 이벤트 타임아웃보다 오래 대기한 것은 24개에 더해 최대 12개가 추가로 실행됩니다. 1초 미만의 `timeout`은 1초로 계산됩니다. 삽입 전(0876990f) 기준 관측한 범위에서 `.claude/settings.json`의 훅 핸들러는 65개였고 그중 `command` 형이 64개, `prompt` 형이 1개였으며 `agent` 형은 없었습니다(`git show 0876990f:.claude/settings.json | jq -c '[.hooks[][]?.hooks[]? | .type] | group_by(.) | map({(.[0]): length}) | add'` = `{"command":64,"prompt":1}`). `prompt` 훅 1개는 `PostCompact` 이벤트에 있었습니다(`git show 0876990f:.claude/settings.json | jq -c '[.hooks | to_entries[] | .key as $k | .value[] | .hooks[] | select(.type=="prompt") | {ev:$k}]'` = `[{"ev":"PostCompact"}]`). 같은 파일의 핸들러에는 `timeout` 키가 없었습니다(`git show 0876990f:.claude/settings.json | jq -c '[.hooks[][]?.hooks[]? | .timeout] | map(select(.!=null))'` = `[]`). 그래서 그 시점의 이 파일 기준으로는 24개 한도에 닿을 수 없었고 1초 미만 `timeout` 보정도 적용 대상이 없었습니다. 에이전트 frontmatter의 `hooks:` 키를 가진 파일도 관측하지 못했습니다(`git grep -c -E '^hooks:' 0876990f -- '.claude/agents/*.md' | wc -l` = 0). 이 측정은 추적되는 `.claude/settings.json`과 에이전트 frontmatter만 봅니다. `templates/` 미러, 추적되지 않는 `.claude/settings.local.json`, 스킬 frontmatter 훅, 플러그인 훅은 범위 밖입니다.
- CHANGELOG 원문: "Changed a subagent's `autoCompactWindow` to lower the window set by `CLAUDE_CODE_AUTO_COMPACT_WINDOW`, where it had no effect before; it still never raises that window"
  (312) 서브에이전트의 `autoCompactWindow`가 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`로 정한 창을 낮추도록 바뀌었습니다. 이전에는 이 조합에서 효과가 없었으며 지금도 창을 키우지는 않습니다. 이 필드는 296에서 추가되었고 이 가이드의 296 절이 다룹니다. 관측한 범위에서 에이전트 파일은 이 필드를 쓰지 않습니다(`git grep -c -E 'autoCompactWindow' 0876990f -- '.claude/agents/*.md' | wc -l` = 0). 환경 변수 `CLAUDE_CODE_AUTO_COMPACT_WINDOW`도 룰·설정·템플릿(`templates/.claude`)에서 삽입 전(06f15d8f) 기준으로 관측하지 못했습니다(`git grep -n 'CLAUDE_CODE_AUTO_COMPACT_WINDOW' 06f15d8f -- .claude CLAUDE.md templates/.claude` 출력 없음). 두 조건이 모두 관측되지 않으므로, 관측한 범위에서 이 변경이 이 저장소의 에이전트에 닿는 경로는 없습니다. 변수는 사용자 셸이나 user-scope settings에서도 올 수 있어 머신별로 다를 수 있습니다 [가설 — 사용자 머신에서 `printenv CLAUDE_CODE_AUTO_COMPACT_WINDOW`와 user-scope settings를 확인하면 판정].
- CHANGELOG 원문: "Fixed the spinner, OpenTelemetry `effort` values and transcripts naming a newly picked effort level during a task before the model applied it; they now show the level in force"
  (312) 작업 도중 새로 고른 effort 수준이 모델에 적용되기 전에 스피너, OpenTelemetry `effort` 값, 트랜스크립트에 먼저 표시되던 결함이 수정되었고, 이제는 실제로 적용 중인 수준을 보여 줍니다. 저장소의 에이전트 정의는 frontmatter `effort:`를 널리 쓰며 49개 파일에 있습니다(`git grep -l -E '^effort:' 0876990f -- '.claude/agents/*.md' | wc -l` = 49). 다만 그 값은 정의 시점의 설정이고 이번 수정은 작업 중 변경의 표시에 관한 것입니다. `monitoring-setup` 스킬은 관측한 범위에서 `effort`를 언급하지 않습니다(`git grep -n -E 'effort' 0876990f -- .claude/skills/monitoring-setup/SKILL.md` 출력 없음). 2.1.312 이전에 기록된 트랜스크립트나 OTel 데이터에서 effort 값이 작업 중 변경 직후의 값으로 앞서 찍혔을 수 있으므로, 그런 기록으로 effort별 비교를 했다면 해석에 주의해야 합니다 [가설 — 작업 중 effort를 바꾼 세션의 기록에서 값이 실제 적용 시점보다 먼저 나타나는지 확인하면 판정]. 후속 릴리즈의 effort 항목(2.1.314의 "Invalid effort level" 재시도, 2.1.316의 `CLAUDE_CODE_SUBAGENT_EFFORT`, 2.1.317의 다른 모델 서브에이전트 effort)은 별개 주제이며 이 항목을 되돌리지 않습니다.
- CHANGELOG 원문: "Changed Claude Code to stop sending the `claude_code.safety_event` OpenTelemetry event"
  (312) Claude Code가 `claude_code.safety_event` OpenTelemetry 이벤트를 더 이상 보내지 않습니다. 이 이벤트는 307에서 추가되었고(이 가이드의 v2.1.307 절, 삽입 전(06f15d8f) 기준 `:2779`~`:2780`), 릴리즈 본문 기준으로 307에 1줄이 있으며 308~311에는 없습니다(`for v in 2.1.307 2.1.308 2.1.309 2.1.310 2.1.311; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body | command grep -c 'safety_event'; done` = 1·0·0·0·0). 이 릴리즈 본문에 1줄이 있고, 전체 CHANGELOG에는 2줄만 있습니다(`gh api -H 'Accept: application/vnd.github.raw' repos/anthropics/claude-code/contents/CHANGELOG.md | command grep -c 'safety_event'` = 2). 따라서 CHANGELOG 기준으로 이 이벤트는 2.1.307~2.1.311에서 전송되었고 2.1.312부터 전송되지 않습니다. 307 절 `:2780`의 단락에는 삽입 전(06f15d8f) 기준으로 가설 표기가 5건 있고(`git show 06f15d8f:guides/claude-code/15-version-compatibility.md | sed -n '2780p' | command grep -o '가설 —' | wc -l`) 그중 3건이 이 이벤트에 관한 것입니다. 첫째는 `monitoring-setup` 절차로 켠 console 출력에 이 이벤트가 나타나는지, 둘째는 dev-server tmux 훅에 대해 이 이벤트가 기록되는지, 셋째는 R010의 2회 trip 계수에 쓸 수 있는지(이벤트 속성에 차단 주체와 에이전트 식별자가 있는지)입니다. 같은 단락의 "이 이벤트는 이 두 훅이 도구 호출을 멈춘 경우를 세는 결정론적 소스 후보입니다"라는 서술도 있습니다. 이벤트가 더는 전송되지 않으므로 그 서술은 2.1.312 이상에서 성립하지 않습니다. `monitoring-setup` 스킬에는 이 이벤트가 없습니다(`git grep -c 'safety_event' 0876990f -- .claude/skills/monitoring-setup/SKILL.md` rc=1). 이 스킬은 메트릭 표(`claude_code.session.count`부터 `claude_code.active_time.total`까지, :167~:173)와 이벤트 표(`claude_code.tool_result`부터 `claude_code.assistant_response`까지, :179~:184)를 두며(`git grep -n -E 'claude_code\.[a-z_]+' 0876990f -- .claude/skills/monitoring-setup/SKILL.md`), 이벤트 표에도 `safety_event`는 없습니다. 저장소에서 `safety_event`가 나오는 파일은 삽입 전(06f15d8f) 기준으로 3개이고 모두 `.md` 문서입니다(`git grep -l 'safety_event' 06f15d8f -- .`: 이 가이드와 `templates/` 미러, `wiki/guides/claude-code.md`). 후속 릴리즈 본문 4건에서 이 이벤트를 다시 도입하는 항목은 관측하지 못했습니다(`for v in 2.1.314 2.1.316 2.1.317 2.1.318; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body | command grep -c 'safety_event'; done` = 0·0·0·0).

### 모델 처리
- CHANGELOG 원문: "Changed automatic model switches after a flagged message to also cover model names Claude Code doesn't recognize, such as custom deployment names; set `CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1` to turn them off"
  (312) flagged 메시지 뒤의 자동 모델 전환이 Claude Code가 인식하지 못하는 모델 이름(예: 사용자 지정 배포 이름)에도 적용되도록 바뀌었으며, `CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK=1`로 끌 수 있습니다. 저장소 에이전트의 `model:` 값은 세 종류입니다(`git grep -h -E '^model:' 0876990f -- '.claude/agents/*.md' | sort | uniq -c`: `claude-sonnet-5-5` 42개, `claude-opus-5-5` 5개, `haiku` 3개). 이 이름들은 R006의 모델 표에 있는 이름입니다(`git grep -n -E '^\| .(haiku|claude-sonnet-5-5|claude-opus-5-5). \|' 0876990f -- .claude/rules/MUST-agent-design.md`의 「Model Specification — 3 Tiers」 › 「Tier 1」 haiku 행(현재는 쉼표 목록) (780be7cd 기준 :37), 「Tier 2」 claude-sonnet-5-5 행(현재는 쉼표 목록) (780be7cd 기준 :52), 「Tier 2」 claude-opus-5-5 행(현재는 쉼표 목록) (780be7cd 기준 :56)). 사용자 지정 배포 이름은 관측한 범위에서 에이전트 파일에 없습니다. 이 환경 변수는 삽입 전(06f15d8f) 기준으로 관측한 범위에서 이 가이드 밖에 나타나지 않습니다(`git grep -c -F CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK 06f15d8f -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음, rc=1). 사용자 지정 이름으로 이 저장소를 쓰는 사용자는 flagged 메시지 뒤 다른 모델로 전환될 수 있고 이는 R006의 모델 핀(`model:` frontmatter) 기대와 어긋날 수 있습니다. 다만 2.1.318에서 "Switch models when a message is flagged"가 "Ask each time"이면 서브에이전트는 전환하지 않고 멈추도록 바뀌었습니다(원문: "Changed subagents to stop instead of switching models when "Switch models when a message is flagged" is set to "Ask each time""). 그래서 서브에이전트의 `model:` 핀이 어긋나는지는 이 설정과 CLI 버전에 따라 갈립니다 [가설 — 사용자 지정 모델 이름 환경에서 flagged 메시지 이후 실제 전환 여부를 2.1.312~2.1.317과 2.1.318 이상의 "Ask each time" 설정에서 각각 확인하면 판정]. 2.1.314는 `--resume`과, 거절 뒤 다른 모델로 바뀐 지점을 지나는 rewind가 인식하지 못하는 모델 이름의 세션을 다른 모델로 옮기던 결함을 고쳤고(원문: "Fixed `--resume`, and rewinding past a switch to another model after a refusal, moving a session on a model name Claude Code doesn't recognize to a different model"), flagged 요청의 다른 모델 재시도 범위도 넓혔습니다. 둘 다 이 항목을 되돌리지 않는 후속 변경입니다.

기타 31건 — 이 저장소 비해당(Claude apps gateway의 `oidc.user_id_claim`, fullscreen "to send now" 클릭 전송, VS Code 확장의 managed settings 조회와 시작 오류 안내·사용 한도 리셋 시각 표시, 터미널 재개 직후 첫 응답 누락, PDF 페이지 읽기 중 정리 작업 충돌, `/model`·`/effort` 캐시 경고와 프롬프트 effort 표시 문구, 대기 중 세션 표시 오판, agent view 입력 복원·shell mode 재진입, vim mode 카운트, `/verify` 설명, WebFetch 오류 문구, Bedrock·Vertex·Foundry·Mantle의 짧은 system prompt 적용 대상 확대, 사용 한도 메시지 문구, 클라우드 세션 이름 출처, 플러그인 MCP 서버의 OTel `mcp_server.name`, `[Cloud sessions]` 6건, `[Remote Control]` 1건, `[Claude Tag]` 4건, `[Code Review]` 1건). 실측: `gh release view v2.1.312 --repo anthropics/claude-code --json body --jq .body | command grep -c '^- '` = 39건 중 위 본문 8건을 다뤘으므로 39 − 8 = 31건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 릴리즈의 본문 8건은 다음과 같습니다. 결함 수정 4건은 하위 디렉토리의 매우 큰 CLAUDE.md·rules·@-include 파일 덮어쓰기, Bash `cd` 이후의 디렉토리별·`paths:` 스킬 탐색, 잘못된 이름의 커맨드 하나가 전체 로딩을 막던 문제, 작업 중 effort 표시입니다. 변경 4건은 prompt·agent 훅 동시 실행 한도와 1초 미만 `timeout` 보정, 서브에이전트 `autoCompactWindow`의 창 하향, `claude_code.safety_event` 이벤트 전송 중단, 인식하지 못하는 모델 이름까지 넓어진 flagged 후 자동 모델 전환입니다. 위 항목별 측정(`git show 0876990f:`·`jq`·`git grep`·`git ls-tree`) 범위에서 추적되는 저장소 설정을 바꿔야 하는 항목은 찾지 못했습니다. 룰 문안 변경 후보도 위 측정 범위에서는 찾지 못했습니다. 이유는 행동 변화를 요구하는 항목이 위 측정에서 관측되지 않았기 때문이며(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄), 룰 예산은 R016 「예산 게이트」의 python3 한 줄로 2026-11-04에 측정한 139,977 / 140,000입니다.
- 후속 실측 후보는 본문 `[가설 —` 7건에 1:1로 대응합니다(`awk '/^## v2\.1\.312 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | command grep -o '\[가설 —' | wc -l` = 7). (1) 앞부분만 읽은 상태(예: Read에 limit을 준 뒤)에서 큰 룰 파일에 Write로 전체 덮어쓰기를 지시해 요청 문구가 나타나는지, 또는 임계 크기가 공개되는지 확인합니다. (2) 앞부분만 읽은 상태로 위임한 편집 1건에서 서브에이전트 세션에 같은 요청이 나타나는지 확인합니다. (3) `git clone`으로 만든 일회용 git 사본의 `templates/.claude/skills` 아래에 고유 이름의 마커 SKILL.md를 두고, Bash `cd templates`가 세션 cwd로 남은 뒤(R005 지속 `cd` 금지의 프로브 한정 예외) 그 스킬이 호출 가능하거나 목록에 나타나는지를 2.1.311과 2.1.312 이상에서 비교합니다. (4) `claude -p`의 init 커맨드 목록에서 22개 `omcustom:` 스킬 이름이 로드되는지 확인합니다. (5) 사용자 머신의 `printenv CLAUDE_CODE_AUTO_COMPACT_WINDOW`와 user-scope settings를 확인합니다. (6) 작업 중 effort를 바꾼 2.1.312 이전 세션 기록에서 값이 실제 적용보다 앞서 찍혔는지 확인합니다. (7) 사용자 지정 모델 이름 환경에서 flagged 메시지 이후 전환을 2.1.312~2.1.317과 2.1.318 이상의 "Ask each time" 설정에서 각각 확인합니다.
- (312) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.314 (2026-10-30)

> Issue: #1892 — Claude Code v2.1.314 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-04)의 최신 릴리즈는 2.1.318입니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 10`의 첫 행 v2.1.318 Latest 2026-11-04T00:01:03Z). 같은 목록에는 v2.1.313과 v2.1.315 릴리즈가 없습니다. 상한 이후 릴리즈 2.1.316, 2.1.317, 2.1.318의 본문(`for v in 2.1.316 2.1.317 2.1.318; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body; done`)을 읽어 이 절이 다루는 항목을 되돌리거나 좁히는 문장을 찾았으며, 이 절의 항목을 철회하는 문장은 관측되지 않았습니다. 다만 후속 릴리즈가 같은 주제를 확장한 항목이 있습니다. 2.1.316 본문은 Bash 도구 셸에서 줄바꿈을 가진 bash alias와 대시로 시작하는 함수 이름이 깨지던 결함을 고쳤고, 2.1.317 본문은 디스크 가득 참이나 quota로 transcript 쓰기를 잃은 `claude -p`가 exit 0으로 끝나던 결함을 같은 방향으로 고쳤습니다. 릴리즈 게시 시각은 2026-10-30T01:06:26Z입니다(`gh release view v2.1.314 -R anthropics/claude-code --json publishedAt`).

상한 이후 릴리즈 본문을 `claude -p`, `--continue`, malformed, `SHELLOPTS`, `/loop`, `~/.claude.json`, regression으로 다시 검색해 이 절과 인접한 후속 변경을 추가로 확인했습니다(`for v in 2.1.316 2.1.317 2.1.318; do gh release view "v$v" -R anthropics/claude-code --json body --jq .body | command grep -n -i -E 'claude -p|--continue|malformed|SHELLOPTS|/loop|claude.json|regression'; done`, 최상위 불릿은 같은 파이프의 `command grep -c '^- '`로 각각 55건, 87건, 84건). 아래 원문은 각 후속 릴리즈 본문에 그대로 있습니다.
- 후속 CHANGELOG 원문 (318): "Fixed `--continue` sometimes losing the earlier conversation after a malformed tool call's retries ran out (regression in 2.1.314)"
  (318) 2.1.314가 도입한 회귀를 명시하는 후속 문장입니다(관측한 범위는 위 검색 명령을 실행한 3개 후속 본문입니다). 2.1.314의 "기타" 항목 중 파싱할 수 없는 도구 호출을 포기한 뒤 마지막 깨진 응답과 재시도 프롬프트가 대화에 남던 결함 수정과 인접하며, `git grep -n -F -e '--continue' 06f15d8f -- .claude/skills .claude/hooks`는 출력이 없었으므로, 관측한 범위(이 명령의 pathspec)에서 `--continue`를 쓰는 절차는 없었습니다.
- 후속 CHANGELOG 원문 (318): "Fixed `claude -p` and Agent SDK sessions reporting success when an API error cut off a reply while a mod hooked `turn.step`"
- 후속 CHANGELOG 원문 (318): "Fixed non-interactive launches replacing a `~/.claude.json` that isn't valid JSON with defaults; the start now fails, says how to restore the file, and leaves it as is (anthropics/claude-code#87551)"
- 후속 CHANGELOG 원문 (318): "Fixed custom slash commands that fail, or that only Claude can invoke, printing nothing in `claude -p` and SDK sessions"
- 후속 CHANGELOG 원문 (316): "Fixed `claude -p` text output sometimes not saying why auto mode stopped a turn when a background agent was still running"
- 후속 CHANGELOG 원문 (316): "Fixed bash scripts started from the Bash tool stopping after their first command when `SHELLOPTS` is exported"
- 후속 CHANGELOG 원문 (317): "Fixed self-paced `/loop` wakeups sometimes not being scheduled when Claude left a field out of its request"
  위 `claude -p` 후속 4건(318 세 건, 316 한 건)은 모두 2.1.314의 `claude -p` 시작 실패 수정(아래 항목)과 같은 비대화형 종료·출력 신뢰성 계열입니다. 316의 `SHELLOPTS`와 317의 `/loop` 항목은 각각 Bash 도구 셸(아래 `which` 항목)과 자율 루프(아래 usage limit 항목)에 인접합니다. `git grep -n -F 'SHELLOPTS' 06f15d8f -- .claude`의 히트는 `stuck-detector.sh:80`의 환경 변수 이름 목록 한 줄이었으며 export 구문은 확인하지 않았습니다. `/fsd` 스킬은 `/loop`를 "self-paced loop (model decides cadence)"로 서술하며 호출 예에 간격 인자가 없습니다(`git grep -n -E 'self-paced|/loop' 06f15d8f -- .claude/skills/fsd/SKILL.md`의 40행, 16행, 235행).

### 권한 · 훅

- CHANGELOG 원문: "Added `permissions.blockWritesOutsideWorkingDirectories`: Write, Edit and NotebookEdit refuse paths outside the working directories in every permission mode"
  (314) `permissions.blockWritesOutsideWorkingDirectories` 설정이 추가되어, Write, Edit, NotebookEdit이 모든 permission mode에서 작업 디렉토리 밖 경로를 거부할 수 있게 되었습니다. R002 File Access 표의 Write 행은 금지 대상으로 "paths outside project"를 적지만 이는 프롬프트 기반 advisory입니다(`git grep -n -E '^\| Write \|' 06f15d8f -- .claude/rules/MUST-permissions.md`, 27행). 이 저장소의 두 settings에는 이 키가 없고(`git grep -c -F blockWritesOutsideWorkingDirectories 06f15d8f -- .claude/settings.json templates/.claude/settings.json .claude/rules` 출력 없음, rc=1) 대응하는 읽기 쪽 키 `blockReadsOutsideWorkingDirectories`는 R002와 R011 버전 노트에서만 관측됩니다(`git grep -n -F blockReadsOutsideWorkingDirectories 06f15d8f -- .claude/settings.json templates/.claude/settings.json .claude/rules`). 추적되는 settings가 이 키를 설정하지 않으므로, 추적되는 settings에서는 이 키에 의한 쓰기 경계 강제가 쓰이지 않습니다. Write/Edit PreToolUse 훅 그룹(`stage-blocker.sh`, 문서 확장자 안내 inline, 도구 카운터 inline, `content-hash-validator.sh`, `schema-validator.sh`)에서 프로젝트 밖 경로 여부를 검사하는 훅은 관측하지 않았습니다(`git show 06f15d8f:.claude/settings.json | jq -r '.hooks.PreToolUse[]|select(.matcher|test("Write|Edit"))|.hooks[].command'`로 5개 그룹을 열거하고, 스크립트 3개에 `for n in stage-blocker content-hash-validator schema-validator; do git show "06f15d8f:.claude/hooks/scripts/$n.sh" | command grep -c -i -E 'outside|working.dir|realpath|\.\./'; done`를 실행해 `stage-blocker`=0, `content-hash-validator`=1, `schema-validator`=1이며 후자 둘은 주석과 ROOT 계산 줄입니다. inline 명령 2개는 jq 필터에 `|select(test("^bash ")|not)`를 더해 같은 grep에 넘겨 0이었습니다). 비-bypass 모드의 일반 권한 프롬프트가 쓰기를 막는지는 이 키와 별개로 측정하지 않았습니다. 이 키를 켜면 프로젝트 밖을 쓰는 정상 절차(예: 스크래치패드 디렉토리 쓰기, `~/.claude/agent-memory/` 같은 user 범위 메모리 쓰기)도 거부될 수 있습니다 [가설 — 스크래치패드와 user 메모리 경로가 "working directories"에 포함되는지는 측정하지 않았으므로, 비운영 settings에서 키를 켜고 해당 경로에 Write를 시도해 판정].
- CHANGELOG 원문: "Fixed hooks matching Bash not running on shell commands started by the Monitor tool; such hooks can block or ask, but not approve or rewrite those commands"
  (314) Bash를 매칭하는 훅이 Monitor 도구가 시작한 셸 명령에서는 실행되지 않던 결함이 수정되었습니다. 이제 그런 훅은 해당 명령을 차단하거나 승인을 요청할 수는 있으나 승인하거나 재작성할 수는 없습니다. 이 저장소의 project settings에서 매처가 정확히 `Bash`인 PreToolUse 그룹은 6개이고 `Write|Edit|Bash`(schema-validator)까지 `test("Bash")`로 세면 7개입니다(`git show 06f15d8f:.claude/settings.json | jq -c '[.hooks.PreToolUse[]|select(.matcher=="Bash")]|length'` = 6, `select(.matcher|test("Bash"))` = 7). 이 중 차단하는 훅은 R021 Hard Block인 `rule-deletion-guard.sh`(`git grep -n 'exit 2' 06f15d8f -- .claude/hooks/scripts/rule-deletion-guard.sh` = 56, 70, 80, 998행)이고, `destructive-git-guard.sh`는 advisory 전용입니다(`git show 06f15d8f:.claude/hooks/scripts/destructive-git-guard.sh | command grep -n -E 'exit [0-9]|Advisory|advisory'`의 4행 "Advisory tier only"와 스크립트 끝의 `exit 0`). 따라서 이전에는 Monitor가 시작한 셸 명령이 `rule-deletion-guard.sh`를 거치지 않았을 수 있고, 이제 차단·승인 요청을 받을 수 있습니다 [가설 — 일회용 저장소(예: 임시 디렉토리에 `git init` 한 사본)에서 Monitor로 `rule-deletion-guard.sh`가 막는 형태의 명령을 시작해 훅 발화 여부를 관측하면 판정]. 또한 advisory(예: `destructive-git-guard.sh`, `bash-cd-advisor.sh`)를 받을 수 있습니다 [가설 — Monitor 시작 명령에서 두 advisory 각각의 출력이 모델에 도달하는지는 미관측; 일회용 저장소(예: 임시 디렉토리에 `git init` 한 사본)에서 Monitor로 지속 `cd` 명령과 파괴적 git 명령을 각각 실행해 additionalContext 도달 여부로 판정]. 훅이 승인·재작성할 수 없다는 제한은 `updatedInput` 재작성이나 allow 결정을 쓰는 훅이 Monitor 명령에는 효력이 없다는 뜻이며, `git grep -n -E 'updatedInput|permissionDecision|"decision"' 06f15d8f -- .claude/hooks/scripts`는 주석 줄 3건(`bash-cd-advisor.sh:30`은 해당 필드를 출력하지 않는다고 적음, `r007-r008-drift-advisor.sh:120`, `user-prompt-preprocessor.sh:28`)만 반환했으므로, 관측한 범위(이 명령의 pathspec)에서 승인·재작성 결정을 코드로 반환하는 훅은 없었습니다.
- CHANGELOG 원문: "Changed hook `if` conditions such as `Monitor(tail *)` to match the Monitor tool's shell commands as `Bash(tail *)` matches Bash's"
  (314) `Monitor(tail *)` 같은 훅 `if` 조건이 `Bash(tail *)`가 Bash 명령을 매칭하는 것과 같은 방식으로 Monitor 도구의 셸 명령을 매칭하도록 바뀌었습니다. 이 저장소의 project settings에는 `if` 필드를 가진 훅이 없고(`git show 06f15d8f:.claude/settings.json | jq -c '[.hooks|to_entries[]|.value[]|.hooks[]|select(has("if"))]|length'` = 0), `Monitor`를 포함하는 훅 매처도 없습니다(`git show 06f15d8f:.claude/settings.json | jq -c '[.hooks|to_entries[]|.value[]|.matcher//""|select(test("Monitor"))]|length'` = 0). `templates/.claude/settings.json`과 `.claude/hooks/hooks.json`에서도 같은 두 명령(경로만 바꿈)이 모두 0이었습니다. 따라서 이 변경이 현재 훅 동작을 바꾸지 않는다고 봅니다. 관측한 범위는 이 세 추적 파일이며 local settings는 확인하지 않았습니다.
- CHANGELOG 원문: "Fixed a PreCompact hook with very large output making compaction fail or repeat; each hook's output is now cut at 10,000 characters"
  (314) 출력이 매우 큰 PreCompact 훅이 compaction을 실패시키거나 반복시키던 결함이 수정되었고, 각 훅의 출력은 이제 10,000자에서 잘립니다. 이 저장소는 PreCompact를 배선하며(`git show 06f15d8f:.claude/settings.json | jq -c '.hooks.PreCompact|length'`=1, 매처 `*`) 핸들러는 `task-state-precompact.sh` 하나입니다(`git show 06f15d8f:.claude/settings.json | jq -c '.hooks.PreCompact'`). 이 스크립트는 task 상태 JSON을 stdout이 아니라 `$STATE_FILE`(`STATE_FILE="/tmp/.claude-task-state-$PPID.json"`, `git grep -n 'STATE_FILE=' 06f15d8f -- .claude/hooks/scripts/task-state-precompact.sh`)에 쓰고, stderr에 `[PreCompact]` 한 줄을 출력하며, 마지막 줄 `cat`으로 stdin JSON을 stdout에 그대로 통과시킵니다(`git show 06f15d8f:.claude/hooks/scripts/task-state-precompact.sh | tail -8`). 따라서 출력 길이는 스크립트 크기(1937바이트)가 아니라 PreCompact 입력 JSON의 길이에 좌우되며, 입력이 10,000자를 넘으면 통과 출력이 잘릴 수 있습니다 [가설 — 긴 `custom_instructions`를 가진 PreCompact 입력으로 훅을 직접 실행해 stdout 길이를 재면 판정]. 10,000자 절단이 stdout과 stderr 중 어디에 적용되는지는 관측하지 않았습니다.

### Bash 도구 · 검색

- CHANGELOG 원문: "Changed the Bash tool's shell to clear any inherited `which` alias or function and to stop passing exported `which`/`unsetenv` functions to commands, so `which` is the system command or zsh builtin"
  (314) Bash 도구의 셸이 상속된 `which` alias나 함수를 지우고, export된 `which`/`unsetenv` 함수를 명령에 넘기지 않도록 바뀌어, `which`가 시스템 명령 또는 zsh 내장이 됩니다. R005 「도구 이름 ≠ 그 프로그램」은 `grep` 등 셸 함수가 실제 프로그램을 가리므로 사용 전 `type <tool>`로 실체를 확인하라고 규정합니다(`git grep -n -F '도구 이름 ≠ 그 프로그램' 06f15d8f -- .claude/rules/MAY-optimization.md`, 87행의 보이는 본문과 92행의 주석 안 상세). 이 변경은 `which` alias·함수와 export된 `which`/`unsetenv` 함수만 대상으로 서술되므로 `grep`·`rm`·`cat`·`ls` 셰이딩에는 근거가 없고, 해당 규정(`type <tool>` 확인, `command grep` 호출)은 그대로 유지합니다. 후속 2.1.316은 Bash 셸에서 줄바꿈을 가진 alias 값과 대시로 시작하는 함수 이름이 깨지던 결함을 따로 고쳤습니다(위 Scope-ceiling 문단).
- CHANGELOG 원문: "macOS: Changed `git grep` in most commands that Claude runs to use the C locale, to avoid a reported memory leak in macOS's regex library on files that aren't valid UTF-8"
  (314) macOS에서 Claude가 실행하는 대부분의 명령 속 `git grep`이 C locale을 쓰도록 바뀌었으며, 유효한 UTF-8이 아닌 파일에서 macOS 정규식 라이브러리의 메모리 누수가 보고된 것을 피하기 위한 변경입니다. R005는 저장소 전수조사 표준을 `git grep`으로 두고(`git grep -n -F 'git grep' 06f15d8f -- .claude/rules/MAY-optimization.md`, 87행) POSIX ERE의 `\b`·`\d`·`\s` 미지원을 별도로 경고합니다(81행). C locale에서는 한글 같은 멀티바이트 문자가 문자 단위가 아닌 바이트 단위로 매칭될 수 있습니다 [가설 — 한글 한 글자를 `.`로 대신하는 패턴 `git grep -c -E '도구 .름' 06f15d8f -- .claude/rules`를 기본 locale과 `LC_ALL=C` 접두로 각각 실행해 매치가 달라지면 판정 — 이 세션 셸에서 기본은 `.claude/rules/MAY-optimization.md` 1개 파일 4건, `LC_ALL=C`는 출력 없음이었습니다. 수동 `LC_ALL=C`가 Claude 내부의 C locale 래핑과 같은지는 Bash 도구로 확인해야 합니다]. 이 저장소의 룰과 가이드는 한글 본문이 많아 한글 패턴 grep이 해당될 수 있으나, 원문의 "most commands"가 어떤 호출을 제외하는지는 원문에 없어 영향 범위를 확정하지 않습니다.

### 비대화형 · 자율 루프

- CHANGELOG 원문: "Fixed `claude -p` exiting with code 0 and no output when startup failed; it now prints the error and exits 1"
  (314) 시작에 실패한 `claude -p`가 exit 0과 무출력으로 끝나던 결함이 수정되어, 이제 오류를 출력하고 exit 1로 종료합니다. `git grep -l -E 'claude -p' 06f15d8f -- .claude .github/workflows | wc -l` = 15개 파일이었고 `.github/workflows` 아래는 0개였습니다. `.claude/hooks/scripts`의 `claude -p` 히트 중 실제 호출은 `playwright-compress.sh:54`뿐이었고(나머지는 측정 주석, `git grep -n -E 'claude -p' 06f15d8f -- .claude/hooks/scripts`), 이 호출은 `summary=$(… claude -p --model haiku … 2>/dev/null) || { printf '%s\n' "$input"; exit 0; }` 형태입니다. 따라서 구버전에서 시작 실패가 exit 0과 무출력으로 끝나면 원문 통과 폴백이 실행되지 않고 빈 요약으로 진행했을 수 있습니다 [가설 — 시작에 실패하는 환경(예: 유효하지 않은 인증)에서 이 훅을 구버전과 2.1.314 이상으로 각각 실행해 폴백 발화 여부로 판정]. `git grep -l -F 'claude -p' 06f15d8f -- .claude`의 나머지 히트(`.claude/rules` 4개 파일, `.claude/skills` 4개 파일, `.claude/settings.json`의 `_comment_defaultMode` 문자열 22행)는 분류하지 않았습니다. 실행 증거의 판단은 R020 「actual outcome ≠ attempt」에 따라 종료 코드와 산출물을 함께 확인해야 하며, 이번 수정은 그 전제를 강화하나 규칙 문안을 바꿀 필요는 관측하지 않았습니다. 후속 2.1.317은 transcript 쓰기 손실 때 `claude -p`가 exit 0으로 끝나던 경우를 같은 방향으로 고쳤습니다.
- CHANGELOG 원문: "Fixed "Continue automatically at usage limit" continuing more than three times without a prompt from you when a task restarted itself between waits (a /goal check-in, a background or scheduled task)"
  (314) "Continue automatically at usage limit"가 대기 사이에 작업이 스스로 재시작하는 경우(/goal 확인, 백그라운드 또는 예약 작업) 사용자 프롬프트 없이 세 번을 넘겨 계속하던 결함이 수정되었습니다. `/fsd` 스킬은 `/goal` 완료 조건을 가진 자율 루프이므로(`.claude/skills/fsd/SKILL.md`의 `/goal "모든 이슈가 처리될 때까지" /loop "/pipeline auto-dev -> /homework"` 줄과 `` `/goal` completion condition`` 항목) 직접 해당할 수 있으나, 같은 파일에서 usage limit를 다루는 문장은 관측되지 않았습니다(`git grep -c -i -E 'usage limit|usage-limit' 06f15d8f -- .claude/skills/fsd/SKILL.md` 출력 없음, rc=1). 이 설정을 켠 환경에서는 `/fsd`가 세 번 계속한 뒤 사용자 프롬프트를 기다리며 멈출 수 있습니다 [가설 — usage limit 도달 상황에서 `/fsd` 실행을 관측해야 판정].

기타 111건 — 이 저장소 비해당(Claude apps gateway, Bedrock·Foundry·Vertex, VSCode, Cloud sessions, Remote Control, Claude Tag, vim 모드, 표 렌더링, `/resume`·`/permissions` UI, bundled skill 문구 등)이며, background diff refresh가 잠시 `.git/index.lock`을 잡아 같은 순간 실행한 git 명령이 실패할 수 있던 결함 수정, `--setting-sources`로 제외한 설정 파일이 일부 설정을 계속 공급하던 수정, 긴 headless/SDK 턴의 subagent 도구 결과 메모리 개선처럼 이 저장소에 영향이 있을 수 있는 항목(파싱 불가 도구 호출을 포기한 뒤 마지막 깨진 응답과 재시도 프롬프트가 대화에 남던 결함 수정 포함)은 본문에서 다루지 않고 영향 판정을 보류합니다 [가설 — 각각 `git` 동시 실행 실패 관측, `--setting-sources` 사용 실행, 다수 subagent 헤드리스 턴의 메모리 측정으로 판정]. 실측: `gh release view v2.1.314 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 119건 중 위 본문 8건을 다뤘으므로 119 − 8 = 111건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 후속 실측 후보(본문 `[가설 —` 표기 8개에 대응, 삽입 후 `awk '/^## v2\.1\.314 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | command grep -o '\[가설 —' | wc -l`로 계수): ① `blockWritesOutsideWorkingDirectories`를 켠 비운영 settings에서 스크래치패드·user 메모리 쓰기 거부 여부, ② Monitor 시작 명령에서 `rule-deletion-guard.sh`·advisory 훅 발화 여부(표기 2개), ③ 대형 PreCompact 입력의 훅 stdout 길이와 10,000자 절단 대상, ④ `LC_ALL=C` 유무에 따른 한글 `git grep` 매치 수, ⑤ 시작 실패 환경에서 `playwright-compress.sh` 폴백 발화, ⑥ usage limit 상황의 `/fsd` 중단, ⑦ 기타 항목(`index.lock`, `--setting-sources`, subagent 메모리) 영향 실측.
- 룰 변경 제안은 없습니다. `permissions.blockWritesOutsideWorkingDirectories`를 R002 쓰기 경계의 플랫폼 강제 수단으로 채택할지는 스크래치패드·user 메모리 경로 거부 여부를 측정한 뒤 별도 결정합니다.
- 이 저장소 settings에 `if` 필드와 Monitor 매처가 도입되기 전까지 `Monitor(...)` 조건 관련 조치는 없습니다.
- (314) 항목 중 `[가설 — …]` 표기는 확정 사실이 아니라 위 후속 실측 후보로 판정할 가설이며, 판정 전에는 룰·훅·설정 변경의 근거로 쓰지 않습니다.

---

## v2.1.316 (2026-10-31)

> Issue: #1893 — Claude Code v2.1.316 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-04)에 이 릴리즈보다 늦은 릴리즈가 있습니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 10`의 첫 행이 `v2.1.318 Latest`이고 그 아래가 v2.1.317, v2.1.316, v2.1.314, v2.1.312, v2.1.311, v2.1.310 순서이며 이 목록에는 v2.1.313과 v2.1.315가 없습니다). 이 절의 항목이 이후 릴리즈에서 롤백되었는지 `gh release view v2.1.317 -R anthropics/claude-code --json body --jq .body`와 `gh release view v2.1.318 -R anthropics/claude-code --json body --jq .body`의 본문 전체를 읽어 확인했습니다. 두 본문에서 이 절의 항목을 되돌리거나 철회한다고 적은 줄은 관측하지 못했습니다. 이 절 항목(아래 `CHANGELOG 원문` 항목) 중 `CLAUDE_CODE_DISABLE_ULTRATHINK`와 서버 관리 설정 항목의 (317) 후속은 해당 항목에 적었고, `CLAUDE_CODE_SUBAGENT_EFFORT`와 서브에이전트 모델 항목에 대한 인접 변경은 다음과 같습니다. (317)은 "Changed subagents and teammates on a different model from the main conversation to use that model's saved effort level or its default, instead of the session's effort level"로 아래 `CLAUDE_CODE_SUBAGENT_EFFORT` 항목과 같은 주제의 후속 조정이고, (318)은 "Changed subagents to stop instead of switching models when "Switch models when a message is flagged" is set to "Ask each time""로 아래 서브에이전트 모델 항목과 같은 주제의 별개 변경입니다. 이들은 이 절 항목의 철회가 아니며, 이 절은 (316) 시점의 동작만 기록합니다. 릴리즈 게시 시각은 2026-10-31T01:01:35Z입니다(`gh release view v2.1.316 -R anthropics/claude-code --json publishedAt`). 이슈 #1893 본문의 CHANGELOG 불릿은 릴리즈 본문과 같았고, 차이는 이슈 쪽에 체크리스트 4줄이 더 있다는 점뿐입니다(`gh issue view 1893 --json body --jq .body | command grep '^- '`가 59줄, 릴리즈 본문의 `command grep -c '^- '`가 55줄이며 두 파일의 `diff`가 가리킨 차이는 체크박스 4줄뿐이었습니다). 이 절에서 "삽입 전(06f15d8f)"의 06f15d8f는 v2.0.9 머지 커밋이며(`git log -1 --format='%h %s' 06f15d8f`), 같은 가이드의 v2.1.311·v2.1.314·v2.1.317 절이 들어가기 전 상태입니다(`git show 06f15d8f:guides/claude-code/15-version-compatibility.md | command grep -c -E '^## v2\.1\.31[147] '` = 0이며, 같은 명령의 0876990f 기준 값은 3입니다).

### 모델 · effort · fast mode

- CHANGELOG 원문: "Deprecated fast mode for Opus 4.8 as of October 30, 2026; it will be removed on November 30, 2026. After removal, fast mode requests on Opus 4.8 return an error and do not fall back to standard Opus 4.8. Migrate to Opus 5.5 to keep the speedup"
  (316) Opus 4.8의 fast mode는 2026-10-30부로 폐기 예고되었고 2026-11-30에 제거됩니다. 제거 이후에는 Opus 4.8에 대한 fast mode 요청이 오류를 반환하며 표준 Opus 4.8로 대체되지 않습니다. 속도 이점을 유지하려면 Opus 5.5로 옮겨야 합니다. 이 저장소에서 관측한 범위는 다음과 같습니다. R006 Tier 2 표에 `claude-opus-4-8` 행이 있고(`git grep -n 'claude-opus-4-8' 1810805d -- .claude/rules/MUST-agent-design.md`의 첫 히트가 「Tier 2」 claude-opus-4-8 행(현재는 쉼표 목록) (1810805d 기준 :54), 행 내용은 "Opus, previous generation; supports xhigh effort"), 같은 파일에 `## Fast Mode` 절이 있으며(`git grep -n '^## Fast Mode' 1810805d -- .claude/rules/MUST-agent-design.md` = 「Fast Mode」 제목 (1810805d 기준 :523)) 그 절은 fast mode가 설정된 모델을 바꾸지 않는다고 서술합니다. 에이전트 frontmatter의 `model:` 값 분포는 `git grep -nE '^model: ' 1810805d -- '.claude/agents/*.md' | sed 's/.*model: //' | sort | uniq -c` 출력이 `claude-opus-5-5` 5건, `claude-sonnet-5-5` 42건, `haiku` 3건이므로 `claude-opus-4-8`을 쓰는 에이전트는 이 출력에 없습니다. 추적되는 프로젝트 settings와 그 `templates/` 미러에는 `fastMode` 키가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "1810805d:$f" | jq -c '{fastMode: has("fastMode")}'; done` = `{"fastMode":false}` 두 줄). `git grep -n -P 'fastMode|/fast\b' 06f15d8f -- .claude/agents .claude/skills .claude/hooks .claude/settings.json templates/.claude/settings.json`는 삽입 전(06f15d8f) 기준 출력이 없었습니다. 이 검색은 `.claude/rules`와 `guides`를 포함하지 않습니다. 한편 `agora` 스킬의 리뷰어 스크립트는 Opus 4.8을 직접 호출합니다(`git show 1810805d:.claude/skills/agora/scripts/reviewers.sh | sed -n 168,169p`의 출력은 `:168` `run_sanitized "$AGORA_TIMEOUT_SECS" "$AGORA_CLAUDE_BIN" \`와 `:169` `-p --model claude-opus-4-8 --enable-auto-mode "$prompt"`이며, 실행 파일은 `$AGORA_CLAUDE_BIN`입니다). 이 호출에 fast mode가 켜지는지는 사용자 settings와 세션 상태에 달려 있어 관측하지 않았습니다 [가설 — 사용자 settings의 `fastMode` 값을 확인하고, agora의 `claude -p` 호출(`reviewers.sh:168-169`)은 `--output-format`이 없어 텍스트 출력이므로 별도 `claude -p --verbose --output-format stream-json` 실행에서 fast mode 활성 여부 필드의 유무를 먼저 확인합니다; 필드가 있으면 그 값으로 판정하고, 없으면 가설을 유지]. 2026-11-30 이후 fast mode가 켜진 환경에서 이 스크립트가 오류를 받을지도 같은 기준으로 봅니다 [가설 — 제거일 이후에 `fastMode`가 켜진 settings로 `AGORA_CLAUDE_BIN`을 실행해 오류 반환 여부를 확인하면 판정].
- CHANGELOG 원문: "Added `CLAUDE_CODE_SUBAGENT_EFFORT` to set the effort level subagents run at when nothing else names one, instead of inheriting the session's"
  (316) 다른 곳에서 effort를 지정하지 않은 서브에이전트가 세션의 effort를 상속하는 대신 쓸 수준을 정하는 환경 변수 `CLAUDE_CODE_SUBAGENT_EFFORT`가 추가되었습니다. 이 저장소의 에이전트 정의는 대부분 frontmatter `effort`를 직접 명시합니다(`git grep -nE '^effort: ' 1810805d -- '.claude/agents/*.md' | sed 's/.*effort: //' | sort | uniq -c` 출력이 `high` 23건, `low` 2건, `medium` 24건으로 합계 49줄이며, 최상위 에이전트 파일은 `git ls-tree --name-only 1810805d .claude/agents/ | command grep -c '\.md$'` = 50개이고, `effort:` 줄이 없는 정의는 `agora-runner.md`입니다. 이 pathspec `'.claude/agents/*.md'`는 `souls/` 하위 파일도 포함하므로 파일 수의 근거로 쓰지 않았습니다). 이 변수가 영향을 주는 대상은 `agora-runner.md`와 frontmatter 없이 호출되는 서브에이전트일 가능성이 있습니다. 다만 effort의 다른 출처도 있습니다. 예컨대 R006 본문의 "Skill `effort` takes precedence over agent `effort` when both specified"(`.claude/rules/MUST-agent-design.md`의 「Skill Frontmatter」 › 「Optional Fields」, 주석 밖 본문 줄; 1810805d 기준 :566), Agent 도구의 `effort` 스폰 파라미터(검토 보고에 근거하며 이 실행에서는 관측하지 않았습니다), (317)의 모델별 저장 effort 변경이 있습니다. 그래서 이 대상 한정은 확정하지 않습니다 [가설 — `CLAUDE_CODE_SUBAGENT_EFFORT`를 설정한 `claude -p` 세션에서 `agora-runner`를 스폰한 뒤 그 서브에이전트 트랜스크립트에 effort를 나타내는 필드가 있는지 먼저 확인하고, 있으면 `effort:`가 있는 에이전트와 비교해 판정]. 삽입 전(06f15d8f) 기준 추적 파일에는 이 변수 이름이 없었습니다(`git grep -n 'CLAUDE_CODE_SUBAGENT_EFFORT' 06f15d8f -- .` 출력 없음). (317)이 이 주제를 이어서 바꾸었으므로(위 Scope-ceiling check) 우선순위 해석은 이 항목만으로 확정하지 않습니다. R006의 v2.1.267 `effort:` 노트는 HTML 주석 안 DETAIL(자동 주입되지 않음)에 있고(`git grep -n -F 'v2.1.267+' 1810805d -- .claude/rules/MUST-agent-design.md`의 히트 `:122`, 직전 주석 시작 `<!--`가 `:121`, 마지막 `-->`가 `:118`로 `:122`는 열린 주석 안; ``git show 1810805d:.claude/rules/MUST-agent-design.md | awk 'NR<=122 && /<!--/{o=NR} NR<=122 && /-->/{c=NR} END{print o, c}'`` 출력 `121 118`), 주석 밖 본문에서 `effort`가 나오는 줄은 `:54 :119 :179 :533 :566`이며(측정 명령 ``git show 1810805d:.claude/rules/MUST-agent-design.md | awk '{l=$0; out=""; while(1){ if(inc){ i=index(l,"-->"); if(!i){l=""; break} l=substr(l,i+3); inc=0 } else { i=index(l,"<!--"); if(!i){out=out l; break} out=out substr(l,1,i-1); l=substr(l,i+4); inc=1 } } if(out ~ /effort/) printf "%d ", NR} END{print ""}'``의 출력이 `54 119 179 533 566`), 스킬과 에이전트의 우선순위 서술은 위 출력의 `:566`(1810805d 기준)이며, 현재는 R006 「Skill Frontmatter」 › 「Optional Fields」에 있습니다. `git grep -n 'SUBAGENT_EFFORT' 1810805d -- .claude/rules`는 rc=1이었으므로 룰 파일 어디에도 이 변수는 나오지 않았습니다.
- CHANGELOG 원문: "Fixed sub-agents that inherited a parent sub-agent's model moving to the main model when a background job or message woke them"
  (316) 부모 서브에이전트의 모델을 상속한 서브에이전트가 백그라운드 작업이나 메시지로 깨어날 때 메인 모델로 바뀌던 결함이 수정되었습니다. 이 저장소 에이전트 정의에는 `model: inherit`가 없습니다(`git grep -n -E '^model: inherit' 1810805d -- '.claude/agents/*.md'` 출력 없음). R010 정책상 서브에이전트는 다른 서브에이전트를 스폰하지 않으므로(`.claude/rules/MUST-orchestrator-coordination.md`의 "Core Rule" 절), 관측한 범위에서 이 저장소의 정책 경로는 이 결함 조건(부모 서브에이전트의 모델 상속)에 해당하지 않습니다. Detection=Yes인 Agent Teams 멤버나 이름 붙인 스폰 경로에서의 동작은 관측하지 않았습니다 [가설 — `TeamCreate`가 가용한 환경에서 멤버의 모델을 깨움 전후로 비교하면 판정]. (318)이 같은 주제의 별개 변경을 넣었다는 점은 위 Scope-ceiling check에 적었습니다.

### Bash 도구의 셸

- CHANGELOG 원문: "Fixed bash aliases with line breaks in their value (except in Git Bash), and functions whose names start with a dash, being garbled or lost in the Bash tool's shell"
  (316) 값에 줄바꿈이 들어간 bash alias(Git Bash 제외)와 이름이 대시로 시작하는 함수가 Bash 도구의 셸에서 깨지거나 사라지던 결함이 수정되었습니다. R005는 이 저장소 Bash의 `grep`이 셸 함수라고 기록합니다(`` git grep -n -F '이 저장소 Bash의 `grep`은 `.gitignore`를 존중하는 셸 함수' 1810805d -- .claude/rules/MAY-optimization.md ``의 히트 줄이 "도구 이름 ≠ 그 프로그램(#1590)" 조항). 이 셰이딩은 사용자 rc 체인의 alias가 아니라 스냅샷이 정의한 함수입니다. 오케스트레이터 실측은 다음과 같습니다. Bash 도구 셸(`ZSH_VERSION`=5.9)에서 `type grep`의 출력이 "grep is a shell function from ~/.claude/shell-snapshots/snapshot-zsh-<id>.sh"였고(경로는 마스킹한 예시이며 `<id>`는 세션별 값), 스냅샷의 `# Aliases` 절에 기록된 `grep` alias(값은 생략)를 `# Shadow find/grep with embedded bfs/ugrep` 블록이 `unalias grep`으로 제거하고 `function grep`을 정의합니다(2026-11-04 이 실행에서 측정: `f=$(command ls -t ~/.claude/shell-snapshots/snapshot-zsh-*.sh | head -1); command grep -n -E '^# (Aliases|Shadow find/grep)|unalias.*grep|^function[[:space:]]+grep|^alias -- grep=' "$f" | cut -c1-60`의 출력이 `7389:# Aliases`, `7562:alias -- grep=…`(alias 값은 생략), `7659:# Shadow find/grep with embedded bfs/ugrep`, `7661:unalias grep 2>/dev/null || true`, `7674:function grep {`이며 줄 번호는 이 실행의 값이고 스냅샷 경로는 `~/.claude/shell-snapshots/snapshot-zsh-<id>.sh`로 마스킹했습니다). 따라서 `grep`은 alias가 아니라 함수이고 이름이 대시로 시작하지도 않아 이 수정이 다루는 결함 조건 밖입니다. 또 원문은 "bash aliases"라고 적지만 이 Bash 도구 셸은 zsh입니다. `rm`·`cat`·`ls`의 셰이딩 방식은 관측하지 않았습니다. 위임 프롬프트의 `command grep` 규약(R005)은 이 수정과 무관하게 유지됩니다.
- CHANGELOG 원문: "Fixed bash scripts started from the Bash tool stopping after their first command when `SHELLOPTS` is exported"
  (316) `SHELLOPTS`가 export된 경우 Bash 도구에서 시작한 bash 스크립트가 첫 명령 뒤에서 멈추던 결함이 수정되었습니다. 추적 코드에서 `SHELLOPTS`는 `.claude/hooks/scripts/stuck-detector.sh`의 환경 변수 대입 감지 `case` 패턴에 한 번 나옵니다(`git grep -n 'SHELLOPTS' 06f15d8f -- .` 출력은 삽입 전(06f15d8f) 기준으로 그 스크립트와 `templates/` 미러 두 줄이며, 둘 다 `:80`). 그 줄은 명령 앞 `NAME=value` 대입이 위험 변수일 때 `false`를 반환하는 목록이고, `SHELLOPTS`를 export하는 코드는 아닙니다. 따라서 관측한 범위(`git grep -n 'SHELLOPTS' 06f15d8f -- .`, 삽입 전 기준)에서 이 저장소가 `SHELLOPTS`를 설정하는 곳은 없습니다. 사용자 셸에서 export한 경우의 영향은 저장소 밖이라 관측하지 않았습니다 [가설 — `printenv SHELLOPTS`가 비어 있지 않은 환경에서 스크립트를 실행해 판정].

### 컨텍스트 · 사고(thinking) · 설정

- CHANGELOG 원문: "Fixed `/model <id>` not warning when the model isn't recognized by this version and auto-compact will assume a 200K context window"
  (316) `/model <id>`로 이 버전이 인식하지 못하는 모델을 고를 때, auto-compact가 200K 컨텍스트 창을 가정하게 된다는 경고가 나오지 않던 결함이 수정되었습니다. R013의 v2.1.223 노트(`git grep -n -F 'v2.1.223+' 1810805d -- .claude/rules/SHOULD-ecomode.md`의 히트 「Context Budget Management」 DETAIL 「## Context Budget Management — Task-type-aware thresholds (…) original wording」 (1810805d 기준 :91))는 미인식 model ID가 가정 컨텍스트 창 안에서 유지된다고 기록하고 임계값이 창 대비 백분율이므로 절대 토큰량이 달라진다고 적습니다. 이 수정은 그 가정이 적용되는 순간을 사용자에게 보이게 하는 변경입니다. 이 저장소 에이전트의 `model:`은 위 분포(`claude-opus-5-5`, `claude-sonnet-5-5`, `haiku`)이며, 이 세 값이 2.1.316에서 인식되는지는 이 실행에서 관측하지 않았습니다 [가설 — 해당 버전에서 `/model claude-sonnet-5-5`를 실행해 경고 유무를 확인하면 판정]. R013 임계값 정의는 바뀌지 않습니다.
- CHANGELOG 원문: "Added `CLAUDE_CODE_DISABLE_ULTRATHINK`, which turns the `ultrathink` keyword off"
  (316) `ultrathink` 키워드를 끄는 환경 변수 `CLAUDE_CODE_DISABLE_ULTRATHINK`가 추가되었습니다. `git grep -n -i 'ultrathink' 06f15d8f -- .claude CLAUDE.md guides`는 삽입 전(06f15d8f) 기준 출력이 없었으므로 관측한 범위에서 이 저장소의 룰·스킬·에이전트·훅·가이드는 이 키워드에 의존하지 않습니다. 삽입 전(06f15d8f) 기준 추적 파일에는 이 변수 이름이 없었습니다(`git grep -n 'CLAUDE_CODE_DISABLE_ULTRATHINK' 06f15d8f -- .` 출력 없음). 같은 릴리즈의 "[VSCode] Changed `ultrathink` to run its turn at `xhigh` effort and show in a rainbow in the chat box, as in the terminal"에 따르면 터미널에서도 이 키워드는 해당 턴을 `xhigh` effort로 실행하게 합니다. 따라서 프롬프트에 이 단어가 들어가면 의도치 않게 effort가 `xhigh`로 오를 수 있고, 이 변수는 그 동작을 끄는 수단입니다. 이 저장소 세션에서 그런 프롬프트가 실제로 쓰였는지는 관측하지 않았습니다 [가설 — 단어를 포함한 프롬프트와 포함하지 않은 프롬프트를 `claude -p --verbose --output-format stream-json`으로 비교 실행하되 그 턴의 effort를 나타내는 필드가 출력에 있는지 먼저 확인하고, 있으면 값이 다른지로 판정]. (317)에는 `[VSCode]` 쪽 후속 수정이 있습니다(`ultrathink`가 telemetry가 꺼진 경우 effort를 올리지 않거나 rainbow를 보이지 않던 결함).
- CHANGELOG 원문: "Changed server-managed settings for Team and Enterprise logins: settings fetched from Anthropic's API now apply without an approval prompt, and a stored copy that doesn't verify is refused"
  (316) Team과 Enterprise 로그인에서 Anthropic API로 받아 오는 서버 관리 설정이 이제 승인 프롬프트 없이 적용되며, 저장된 사본이 검증되지 않으면 거부됩니다. 1810805d 기준 R010은 managed 범위가 유효 permission mode에 미치는 영향을 미측정으로 두었습니다(`git grep -n -i 'managed' 1810805d -- .claude/rules/MUST-orchestrator-coordination.md`의 출력은 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (1810805d 기준 :588), 「Self-Check (MUST)」 DETAIL 「Self-Check (MUST) original wording (pre-#1970 visible text)」 (1810805d 기준 :606 :611 :616), 「Background Agent Permission Mode (`/bg` flow)」 DETAIL 「v2.1.257 defaultMode-ignored note」 (1810805d 기준 :719)이며, 미측정 서술의 근거는 당시 주석 밖 본문 줄 「Universal bypassPermissions」 DETAIL 「Universal bypassPermissions original wording (pre-#1970 visible text)」 (1810805d 기준 :588)과 「Self-Check (MUST)」 DETAIL 「Self-Check (MUST) original wording (pre-#1970 visible text)」 (1810805d 기준 :616)입니다; 주석 제거 후 `managed` 줄 번호는 ``git show 1810805d:.claude/rules/MUST-orchestrator-coordination.md | awk '{l=$0; out=""; while(1){ if(inc){ i=index(l,"-->"); if(!i){l=""; break} l=substr(l,i+3); inc=0 } else { i=index(l,"<!--"); if(!i){out=out l; break} out=out substr(l,1,i-1); l=substr(l,i+4); inc=1 } } if(out ~ /managed/) printf "%d ", NR} END{print ""}'`` 출력 `588 606 611 616`이며 「Background Agent Permission Mode (`/bg` flow)」 DETAIL 「v2.1.257 defaultMode-ignored note」 (1810805d 기준 :719)는 주석 안입니다). 이 저장소 사용자의 로그인 유형은 관측하지 않았습니다 [가설 — `claude auth status`(또는 동등 명령)로 판정]. 서버 관리 설정이 R010 Self-Check의 유효 모드 판정에 영향을 줄 수 있다는 점은 이 변경으로 더 중요해지지만, 룰 문안을 바꿀 근거로는 실측이 필요합니다. 인접 후속으로 (317)에는 "Added a notice in Claude Desktop's Code tab when your organization's remote managed settings haven't loaded for the session, and another once they do"가 있으며, 이 저장소의 CLI 세션과의 관계는 관측하지 않았습니다.

기타 47건 — 항목 문구를 읽고 판단한 범위에서 이 저장소 비해당(Claude apps gateway 설정(pooled budget, `policy_mode: layered`, `guardrail.input_tagging`, 모델 검사), 시스템 교차 인증서 옵션, Vertex·Bedrock의 모델 별칭 대체, 종료 시 셸 명령 잔존 수정, PowerShell 훅 exit code 수정, 압축 응답 네트워크 수정, `claude auth login` gateway 로그인, `--restricted` 업로드, 보이지 않는 문자 프롬프트 처리, auto mode 관련 5건(대괄호 접두 항목 제외, `[VSCode]`의 1건은 뒤의 `[VSCode]`에 포함(`gh release view v2.1.316 -R anthropics/claude-code --json body --jq .body | command grep '^- \[' | command grep -c -i -E 'auto[ -]?mode|AUTO_MODE` = 1, 그 줄은 "- [VSCode] Fixed a conversation coming back in Auto mode…"); `gh release view v2.1.316 -R anthropics/claude-code --json body --jq .body | command grep '^- ' | command grep -v '^- \[' | command grep -c -i -E 'auto[ -]?mode|AUTO_MODE'` = 5), 플러그인 MCP `headersHelper`, SDK `register_repo_root`, Artifact 도구, 음성 hint, Windows Grep·Glob 정지, plan 복원, 터미널 UI 수정, Self-hosted runner 2건(같은 본문에 `command grep -c '^- Self-hosted runner: '` = 2), Windows Git Bash alias, `/code-review`·`/diff`·`/ultrareview`·SSL 메시지 개선, `[VSCode]`, `[Cloud sessions]`, `[Claude Tag]`, `[Code Review]` 항목). 단 auto mode 관련 5건 중 "Fixed `claude -p` text output sometimes not saying why auto mode stopped a turn when a background agent was still running"는 위 `agora` 스크립트가 `-p ... --enable-auto-mode`로 `claude`를 호출하므로(`:169`) 해당 가능성이 있습니다 [가설 — agora 실행 중 백그라운드 에이전트가 남은 상태에서 auto mode가 턴을 멈춘 `-p` 출력을 관측하면 판정]. 이 항목 외에는 해당 사례를 찾지 못했습니다. 실측: `gh release view v2.1.316 -R anthropics/claude-code --json body --jq .body | command grep -c '^- '` = 55건 중 위 `CHANGELOG 원문` 항목 8건(`awk '/^## v2\.1\.316 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | command grep -c '^- CHANGELOG 원문: '` = 8)을 다뤘으므로 55 − 8 = 47건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 절의 `CHANGELOG 원문` 항목은 Opus 4.8 fast mode 폐기, `CLAUDE_CODE_SUBAGENT_EFFORT` 추가, 서브에이전트 모델 상속 수정, bash alias·대시 함수 수정, `SHELLOPTS` export 수정, `/model <id>` 경고 수정, `CLAUDE_CODE_DISABLE_ULTRATHINK` 추가, 서버 관리 설정 적용 방식 변경입니다. 위 항목별 측정(`git grep`·`git show`·`jq`) 범위에서 추적되는 저장소 파일을 바꿔야 하는 항목은 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄).
- 후속 실측 후보(본문 `[가설]` 9개에 대응, `awk '/^## v2\.1\.316 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | grep -o '\[가설 —' | wc -l` = 9): (1) agora 리뷰어가 쓰는 Opus 4.8에 fast mode가 켜지는지, 그리고 2026-11-30 이후 오류를 반환하는지 확인하고 `claude-opus-5-5` 이전 여부를 정합니다(가설 2개). (2) `CLAUDE_CODE_SUBAGENT_EFFORT` 설정 시 `agora-runner`의 effort를 확인합니다. (3) Agent Teams 멤버의 모델이 깨움 전후로 같은지 확인합니다. (4) 사용자 셸의 `SHELLOPTS` 값을 확인합니다. (5) `/model claude-sonnet-5-5` 경고 유무를 확인합니다. (6) `ultrathink` 포함 프롬프트의 effort 변화를 확인합니다. (7) 사용자의 로그인 유형(서버 관리 설정 대상 여부)을 확인합니다. (8) `agora` 실행 중 auto mode 정지 사유가 `-p` 출력에 나오는지 확인합니다.
- 룰 변경 후보(룰 예산이 139,977/140,000(측정식은 R016 「예산 게이트」의 python 한 줄, 2026-11-04 06f15d8f·cb46486f 모두 139,977자; 작업트리 = cb46486f, `git diff --stat 06f15d8f cb46486f -- CLAUDE.md .claude/rules` 출력 없음, `git status --porcelain -- CLAUDE.md .claude/rules` 출력 없음)이어서 이 초안에서는 편집하지 않았습니다): `.claude/rules/MUST-agent-design.md`의 Tier 2 표 `claude-opus-4-8` 행에 "fast mode 2026-11-30 제거" 1줄입니다. 다만 R016 정책상 서사는 가이드에 두므로 이 가이드 절로 충분하다고 판단되면 불필요합니다.
- (316) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.317 (2026-11-03)

> Issue: #1894 — Claude Code v2.1.317 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-04)의 최신 릴리즈는 2.1.318입니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 10`의 첫 행이 `v2.1.318 Latest`, 게시 2026-11-04T00:01:03Z). 이 목록에는 v2.1.313과 v2.1.315 릴리즈가 없습니다. 2.1.318 본문(`gh release view v2.1.318 -R anthropics/claude-code --json body --jq .body`, 본문 87줄)을 키워드 grep에 이어 줄마다 앞 300자까지 읽은 범위에서(300자 뒤는 읽지 않았습니다), 아래 8개 항목 중 되돌리거나 롤백한 것은 관측되지 않았습니다. 이 릴리즈 게시 시각은 2026-11-03T01:25:46Z입니다(`gh release view v2.1.317 -R anthropics/claude-code --json publishedAt`). 2.1.318에서 아래 항목과 인접한 줄은 관측한 범위에서 네 가지입니다. 첫째는 "Changed background subagents to move a shell command to the background after 3 minutes on all providers, so the prompt cache doesn't expire while it runs"로 (317) SendMessage 항목의 실행 중 명령은 중단되지 않고 백그라운드로 이동하는 동작과 같은 영역입니다. 둘째는 "Added an `effort` option to a mod's `$.model.fork`…"로 mod의 기능이며 서브에이전트 기능이 아니고, (317) 모델별 effort 항목과 주제만 가깝습니다. 셋째는 "Changed subagents to stop instead of switching models when "Switch models when a message is flagged" is set to "Ask each time""로 서브에이전트의 모델 전환 영역입니다. 넷째는 "Fixed idle compaction replacing a conversation with a reply that was not a summary"로 (317) compaction 항목과 같은 영역입니다. 2.1.318 자체는 이 이슈의 범위 밖이므로 별도 절로 다루지 않습니다.

### 컨텍스트 · compaction

- CHANGELOG 원문: "Fixed "Prompt is too long" after automatic compaction in sessions whose very large CLAUDE.md changed since it was last sent"
  (317) 매우 큰 CLAUDE.md가 마지막 전송 이후 바뀐 세션에서, 자동 compaction 뒤에 "Prompt is too long"이 나던 결함이 수정되었습니다. 삽입 전(06f15d8f) 기준 이 저장소의 `CLAUDE.md`는 13,846바이트였습니다(`git show 06f15d8f:CLAUDE.md | wc -c` = 13846). 주석을 제외한 `CLAUDE.md` + `.claude/rules/*.md` 합계는 R016 「예산 게이트」의 python3 한 줄을 06f15d8f 블롭에 적용해 139,977자였습니다(한도 140,000). CHANGELOG는 "very large"의 기준을 밝히지 않으므로 이 저장소의 CLAUDE.md가 해당 조건인지는 확정할 수 없습니다 [가설 — CLAUDE.md를 편집한 직후 장기 세션에서 자동 compaction 뒤 "Prompt is too long"이 재현되는지 2.1.317 전후로 비교하면 판정]. R013의 임계값 정의는 바뀌지 않으며, 같은 오류 계열의 관련 수정은 예컨대 이 가이드의 v2.1.310 절 컨텍스트 항목이 기록합니다. 같은 릴리즈의 "Fixed very long conversations losing their earlier summary when compaction had to shorten its own request"도 compaction 주제이므로 아래 기타 절에서 참조만 했습니다.

### 서브에이전트 · 팀 · 메시지

- CHANGELOG 원문: "Fixed agent team teammates in tmux or iTerm2 panes starting in auto mode when the lead session was in manual mode"
  (317) 리드 세션이 수동(manual) 모드일 때 tmux나 iTerm2 pane의 agent team teammate가 auto mode로 시작하던 결함이 수정되었습니다. 이 항목은 리드와 teammate의 mode 불일치(리드는 수동, pane teammate는 auto)입니다. 비교 대상인 R010 「Universal bypassPermissions」(`.claude/rules/MUST-orchestrator-coordination.md`)는 permission mode 상속을 다루지만, 이 결함이 그 상속 서술과 같은 경로인지는 CHANGELOG에 없습니다 [가설 — pane teammate를 리드 수동 모드에서 띄워 실제 mode를 비교하면 판정]. R018은 이 환경에서 비활성이고(`TeamCreate` 부재, R018 Detection) 추적되는 설정에는 `teammateMode`가 없습니다(`git grep -c 'teammateMode' 06f15d8f -- .claude/settings.json templates/.claude/settings.json CLAUDE.md` 출력 없음). 따라서 관측한 범위에서 이 저장소가 pane 기반 teammate를 쓰는 경로는 확인되지 않았습니다. pane teammate를 쓰는 사용자 환경이라면 구버전에서는 리드 모드와 teammate 모드가 달랐을 수 있습니다 [가설 — 사용자 settings의 `teammateMode`와 리드 모드를 확인하면 판정].
- CHANGELOG 원문: "Changed subagents and teammates on a different model from the main conversation to use that model's saved effort level or its default, instead of the session's effort level"
  (317) 메인 대화와 다른 모델에서 도는 서브에이전트와 teammate는 이제 세션의 effort가 아니라 그 모델에 저장된 effort 또는 기본값을 씁니다. 삽입 전(06f15d8f) 기준 이 저장소의 에이전트 파일은 50개였습니다(`git ls-tree --name-only 06f15d8f .claude/agents/ | command grep -c '\.md$'` = 50, 별도로 `souls/` 디렉토리가 있습니다). pathspec `'.claude/agents/*.md'`는 `souls/lang-golang-expert.soul.md`도 포함하므로 `git grep -c '' 06f15d8f -- '.claude/agents/*.md' | wc -l`은 51이고, 51번째가 그 soul 파일입니다. frontmatter `effort:`는 `high` 23개, `medium` 24개, `low` 2개이며(`git grep -h -E '^effort:' 06f15d8f -- '.claude/agents/*.md' | sort | uniq -c`), 50개 중 `effort:` 줄이 없는 최상위 에이전트는 `agora-runner.md` 1개입니다. `model:`은 `claude-sonnet-5-5` 42개, `claude-opus-5-5` 5개, `haiku` 3개로 합계 50이며(`git grep -h -E '^model:' 06f15d8f -- '.claude/agents/*.md' | sort | uniq -c`) 모든 에이전트가 갖고 있습니다. pathspec이 soul 파일을 포함하지만 soul 파일에는 `effort:`·`model:` 줄이 없습니다(`git grep -n -E '^(effort|model):' 06f15d8f -- '.claude/agents/souls/'` 출력 없음, rc=1). 에이전트가 명시한 `effort`와 이 변경의 우선순위는 CHANGELOG가 밝히지 않습니다 [가설 — frontmatter `effort`가 있는 서브에이전트를 메인과 다른 모델로 스폰해 실제 effort를 비교하면 판정]. 우선순위를 확인하기 전에는 메인 세션 effort에 맞춰 위임 비용을 추정하지 않는 편이 안전합니다.
- CHANGELOG 원문: "Changed SendMessage so a message to a running background agent arrives earlier: its running command moves to the background, without being stopped"
  (317) 실행 중인 백그라운드 에이전트에게 보낸 SendMessage가 더 일찍 도착하며, 그 에이전트의 실행 중 명령은 중단되지 않고 백그라운드로 이동합니다. R018은 `SendMessage`를 세션 내 메시징 수단으로 서술하고(`.claude/rules/MUST-agent-teams.md`의 "Intra-session: `SendMessage`" 줄), 같은 규칙은 전달 성공이 완료의 증거가 아니라고 못 박습니다. 이 변경이 바꾸는 것은 도착 시점과 실행 중 명령의 처리 방식이며, 도착이 완료의 증거가 되지는 않습니다. 앞서 적은 2.1.318의 "3분 뒤 셸 명령을 백그라운드로 이동" 변경은 같은 영역을 다루므로 함께 확인합니다. 룰 변경은 필요하지 않습니다.

### 도구 · 스킬

- CHANGELOG 원문: "Removed the Read tool's "file unchanged since your last Read" stub: reading an unchanged file again returns its content"
  (317) 같은 파일을 다시 읽을 때 "file unchanged since your last Read" 스텁이 더는 나오지 않고 내용이 그대로 반환됩니다. 삽입 전(06f15d8f) 기준 관측한 범위에서 이 저장소에는 해당 문구에 의존하는 곳이 없습니다(`git grep -n -E 'unchanged since|file unchanged' 06f15d8f -- .claude guides templates CLAUDE.md` 출력 없음). 같은 파일을 반복해서 읽는 위임은 컨텍스트 토큰을 다시 쓰므로, R013의 컨텍스트 예산 계산은 반복 Read 비용을 스텁 없이 잡아야 합니다 [가설 — 같은 파일을 두 번 읽는 세션의 컨텍스트 증가량을 2.1.317 전후로 비교하면 판정].
- CHANGELOG 원문: "Fixed self-paced `/loop` wakeups sometimes not being scheduled when Claude left a field out of its request"
  (317) 자기 페이싱 `/loop`에서 Claude가 요청의 필드 하나를 빠뜨렸을 때 wakeup이 가끔 예약되지 않던 결함이 수정되었습니다. `/fsd`의 `/loop` 경로는 "self-paced loop (model decides cadence)"로 서술되고(`.claude/skills/fsd/SKILL.md`의 「`/loop` recurrence」 항목), 같은 스킬은 `ScheduleWakeup` 호출을 루프 표현의 한 방법으로 언급합니다(`git grep -n 'ScheduleWakeup' 06f15d8f -- .claude/skills/fsd/SKILL.md` = 163번째 줄 1건). 구버전에서 `/fsd` 루프가 반복 사이에서 조용히 멈췄다면 이 결함이 원인 후보입니다 [가설 — 그런 중단 사례의 `/loop` 요청에 필드 누락이 있었는지 트랜스크립트로 확인하면 판정]. 인라인 실행 경로(「인라인 실행 허용」)는 `/loop`를 거치지 않으므로 이 결함과 무관합니다.
- CHANGELOG 원문: "Fixed Claude treating partial Grep and Glob results as complete when a search hit its time limit"
  (317) 검색이 시간 제한에 걸려 일부만 돌려줬을 때 Claude가 그 결과를 완전한 것으로 취급하던 결함이 수정되었습니다. R002 ‡ 노트(`.claude/rules/MUST-permissions.md`의 「‡ 네이티브 빌드」 줄)는 전용 `Glob`/`Grep`이 없으면 `git grep`·`find`로 대체한다고 서술하는데, 이 수정은 전용 도구 경로에 해당합니다. 오케스트레이터 실측으로, 이 저장소 Bash의 `grep`은 CC 셸 스냅샷의 셸 함수입니다(`type grep` = `grep is a shell function from <home>/.claude/shell-snapshots/snapshot-zsh-<id>.sh`, 경로는 마스킹한 예시). 이 함수가 시간 제한 절단 신호를 어떻게 다루는지는 관측하지 않았습니다 [가설 — 큰 저장소에서 함수 `grep`의 종료 코드와 출력을 `git grep`과 비교하면 판정]. 한편 전용 `Grep`/`Glob`을 쓰는 에이전트(예: frontmatter `tools:`에 명시한 `qa-writer`)의 "0건" 보고는 구버전에서 시간 제한 절단일 수 있었습니다 [가설 — 큰 저장소에서 같은 패턴을 전용 도구와 `git grep`으로 비교해 건수가 다르면 판정]. 룰 변경은 필요하지 않습니다.

### 중첩 `claude -p` 실행

- CHANGELOG 원문: "Added `CLAUDE_CODE_DISABLE_NESTED_SESSION_ID`: set it to `1` on a self-hosted runner to have `claude -p` run inside a session use that session's ID and transcript, as in earlier versions"
  (317) 자체 호스팅 runner에서 `1`로 설정하면 세션 안의 `claude -p`가 그 세션의 ID와 트랜스크립트를 이전 버전처럼 쓰게 하는 `CLAUDE_CODE_DISABLE_NESTED_SESSION_ID`가 추가되었습니다. 같은 릴리즈의 "Fixed `claude -p` run inside a cloud or self-hosted runner session sharing that session's ID: it wrote into the session's transcript, and a restart could resume the wrong conversation"이 바꾼 세션 ID·트랜스크립트 동작을 이 변수가 이전 버전처럼 되돌리는 것으로 읽힙니다(변수 설명이 "use that session's ID and transcript, as in earlier versions"이기 때문입니다). 그 수정은 "cloud or self-hosted runner session"을 대상으로 하고 변수 설명은 "on a self-hosted runner"만 말합니다. 같은 릴리즈의 "Fixed `claude -p` run inside a cloud or self-hosted runner session generating a title of its own and sending it to that session"과 이 변수의 관계는 원문에 없습니다. 이 가이드의 「중첩 `claude -p` 실행」 소절은 삽입 전(06f15d8f) 기준 v2.1.306 절에 있습니다(`git grep -n -E '^### 중첩' 06f15d8f -- guides/claude-code/15-version-compatibility.md` = 2724번째 줄). 이 저장소에서 해당 변수를 쓰는 곳은 삽입 전(06f15d8f) 기준 관측한 범위(`git grep -n 'CLAUDE_CODE_DISABLE_NESTED_SESSION_ID' 06f15d8f -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`)에서 출력 없음(rc=1)이었습니다. 이 명령은 06f15d8f 트리를 검색하므로 untracked 파일은 다루지 못합니다. 이 저장소가 자체 호스팅 runner에서 도는지는 관측하지 않았습니다 [가설 — runner 환경 설정을 확인하면 판정].

기타 79건 — 관측한 범위(릴리즈 본문의 최상위 불릿 87개를 모두 읽음)에서 대부분 이 저장소 비해당(Agent SDK hook callback의 `onFailure: "block"`, `/schedule`·Claude apps gateway·OTel·IdP 그룹 기록 같은 계정·관리자·텔레메트리 기능, Desktop·VSCode·Claude Tag·Cloud sessions·Remote Control·self-hosted runner·Windows 전용 수정, 인증·TLS·MCP 환경 변수 처리 수정, 계정 이메일 전송 확인 검사 등). 다음 항목은 이 저장소와 관련될 수 있어 본문 대신 참조만 합니다(릴리즈 불릿 4건을 (1)~(3)으로 묶었습니다). (1) "Fixed very long conversations losing their earlier summary when compaction had to shorten its own request"는 위 compaction 항목과 같은 주제입니다. (2) "Fixed `claude -p` exiting 0 when a full disk or quota lost its transcript or ~/.claude.json writes; it now prints an error and, in text and json output, exits 1. Full NFS exports may be missed"는 `claude -p`를 호출하는 agora 스크립트(이 노트를 삽입하기 전(06f15d8f) 기준 `.claude/skills/agora/scripts/reviewers.sh:169`, `-p --model claude-opus-4-8 --enable-auto-mode "$prompt"` 줄)에 해당할 수 있고, R020은 종료 코드 확인을 완료 조건으로 둡니다(`.claude/rules/MUST-completion-verification.md`의 Git Operations 행 "check exit code"). 디스크가 가득 찬 상태의 실행은 관측하지 않았습니다 [가설 — 디스크·쿼터가 가득 찬 환경에서 `-p` 실행의 종료 코드를 2.1.317 전후로 비교하면 판정]. (3) `claude -p` 세션 ID 공유 결함과 제목 생성 결함 두 건은 위 중첩 항목에서 참조했습니다. 실측: `gh release view v2.1.317 --repo anthropics/claude-code --json body --jq .body | grep -c '^- '` = 87건 중 위 본문 8건을 다뤘으므로 87 − 8 = 79건입니다. 계수 범위는 해당 릴리즈 노트의 최상위 불릿 줄(`- `로 시작하는 줄)입니다.

**Action items**:
- 이 릴리즈의 본문 8건은 다음과 같습니다. 수정 4건은 큰 CLAUDE.md 변경 뒤 자동 compaction의 "Prompt is too long", pane teammate의 auto mode 시작, 자기 페이싱 `/loop` wakeup 미예약, 부분 Grep·Glob 결과의 완전 취급입니다. 변경 2건은 다른 모델 서브에이전트의 effort와 SendMessage 도착 시점입니다. 제거 1건은 Read의 "file unchanged" 스텁입니다. 추가 1건은 `CLAUDE_CODE_DISABLE_NESTED_SESSION_ID`입니다. 위 항목별 측정(`git show 06f15d8f:`·`git grep`) 범위에서 추적되는 저장소 설정이나 훅을 바꿔야 하는 항목은 찾지 못했습니다(R016: CC 지식은 이 가이드에 두고 룰 파일에는 행동 변화가 필요할 때만 1줄).
- 후속 실측 후보(본문 `[가설]` 10개에 대응, `awk '/^## v2\.1\.317 /{p=1} p && /^\*\*Action items\*\*/{exit} p' guides/claude-code/15-version-compatibility.md | grep -o '\[가설 —' | wc -l` = 10): CLAUDE.md 편집 직후 장기 세션의 compaction, pane teammate의 mode, 다른 모델 서브에이전트의 effort 우선순위, 반복 Read의 컨텍스트 비용, `/fsd` 루프의 조용한 중단, 전용 검색 도구와 `grep` 함수의 시간 제한 처리, runner 환경의 변수 사용, 디스크 가득 참 상황의 `-p` 종료 코드를 확인합니다.
- 룰 변경 후보는 없습니다. 룰 예산이 139,977/140,000이라 순증 편집을 하지 않았습니다.
- (317) 항목 중 `[가설 — …]` 표기는 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

---

## v2.1.318 (2026-11-04)

> Issue: #1908 — Claude Code v2.1.318 compatibility documentation (#1896 항목 3·4 이관분 포함)
> Scope-ceiling check (R017): 조사 시점(2026-11-05)의 최신 릴리즈는 2.1.318입니다(`claude --version`=2.1.318, `npm view @anthropic-ai/claude-code version`=2.1.318, `gh release list -R anthropics/claude-code --limit 5`의 첫 행이 `v2.1.318 Latest`, 게시 2026-11-04T00:01:03Z). 따라서 이 릴리즈보다 늦은 릴리즈는 관측되지 않았고 이 절 항목이 뒤집혔는지 확인할 대상이 없습니다. 반대로 이 릴리즈는 앞선 릴리즈의 수정 하나를 철회합니다(아래 「컨텍스트 · thinking · compaction」). 이 가이드의 v2.1.288 절은 288 시점의 기록으로 남깁니다.
> 이슈-릴리즈 대조: 릴리즈 항목은 84개입니다(`gh release view v2.1.318 -R anthropics/claude-code --json body --jq .body | awk '/^## What.s changed/{p=1;next} /^## /{p=0} p && /^- /' | wc -l` = 84). 이슈 #1908 본문의 `command grep -c '^- '`는 88이고 릴리즈 본문의 같은 명령은 84이며, 두 본문의 불릿을 `diff`로 대조하면 이슈 쪽에 4줄이 더 있었고(88 − 84 = 4, 두 `command grep -c '^- '` 값의 차) 그 4줄은 `## 액션 아이템` 절의 점검 항목이었습니다. 앞 84줄은 글자 단위로 같았으므로 불일치는 관측되지 않았습니다. 릴리즈 본문은 87줄입니다(`command grep -c ''`).
> #1896 항목 3·4 처리: 2026-11-05 사용자 검토 결정 코멘트가 이 항목들을 v2.1.318 절로 이관했으므로 인접한 v2.1.314·v2.1.317 절은 고치지 않고 이 절에서 다룹니다. 삽입 전(7575d3fb) 기준 v2.1.314 절에는 (318) 후속 불릿이 4개 있습니다(`git show 7575d3fb:guides/claude-code/15-version-compatibility.md | command grep -c '^- 후속 CHANGELOG 원문 (318)'` = 4). 그중 `--continue` 회귀, `claude -p`·Agent SDK `turn.step` 성공 보고, `~/.claude.json` 보호, 커스텀 슬래시 명령 출력 항목은 그 절이 이미 인용했고, 이 절은 그중 `turn.step`과 커스텀 슬래시 명령 항목을 다시 인용하면서 저장소 대조를 더하며, `--continue`와 `~/.claude.json` 항목은 v2.1.314 절의 인용으로 갈음합니다.
> 이 절의 기존 저장소 측정은 삽입 전(7575d3fb) 기준이며 `git grep`·`git show`로 그 커밋을 읽었습니다. `git grep`은 HTML 주석 안도 검색하므로 룰 본문에 대한 히트는 주석 안팎을 구분하지 않았습니다.
> 새로 붙인 측정 출력의 기준: v2.0.16 변경 집합 작업 중 HEAD 7960acbd 위의 작업 트리에서 실행했습니다(이 절의 기존 측정은 위와 같이 7575d3fb 기준입니다). 이 가운데 가이드 본문이나 auto-dev.yaml을 경로 범위로 읽는 명령은 auto-dev.yaml 구현 규칙 (a)의 SHA 고정을 완화한 것이며 [해석 — SHA를 붙여 명령을 모두 고치는 것보다 변경이 작아서 택했습니다], 같은 명령을 7960acbd에서 다시 실행한 값은 작업 트리 출력과 같았습니다(`git show 7960acbd:<가이드> | awk …` 기준 idle compaction `299=2 302=1`, Ask each time 3, 커스텀 슬래시 명령 1이고 `git grep -c -E '165 ?s|165초|~165' 7960acbd -- .claude CLAUDE.md`는 1/1/2, `git grep -c -i fallbackModel 7960acbd -- .claude/rules/MUST-agent-design.md`는 2). 이후 편집으로 값이 달라질 수 있습니다.

### 셸 · 백그라운드 서브에이전트

- CHANGELOG 원문: "Changed background subagents to move a shell command to the background after 3 minutes on all providers, so the prompt cache doesn't expire while it runs"
  (318) 백그라운드 서브에이전트의 셸 명령이 모든 provider에서 3분 뒤 백그라운드로 옮겨집니다. 원문은 Bash 도구의 `timeout` 파라미터와의 관계를 적지 않습니다. 이 저장소의 auto-dev.yaml은 `git commit` 위임에 `timeout: 400000`을 요구하며 그 이유로 `.husky/pre-commit`이 전체 테스트를 도는 약 165s(문서 기재값, `git grep -c -E '165 ?s|165초|~165' -- .claude CLAUDE.md` (at 7960acbd) = `.claude/agents/mgr-gitnerd.md:1`, `.claude/skills/fsd/SKILL.md:1`, `.claude/skills/pipeline/workflows/auto-dev.yaml:2`)를 듭니다(`git grep -c -F 'timeout: 400000' 7575d3fb -- .claude/skills/pipeline/workflows/auto-dev.yaml` = 2). 이 저장소의 위임이 백그라운드 서브에이전트로 실행되는지는 측정하지 않았습니다. 관측한 범위(`git grep -n -E '^background:' 7575d3fb -- '.claude/agents/*.md' | wc -l` = 0, `git grep -n 'run_in_background' 7575d3fb -- .claude/skills .claude/agents .claude/rules CLAUDE.md`는 auto-dev.yaml의 ci-check 안내 문장 1건)에서는 에이전트 frontmatter로 백그라운드를 지정한 곳이 없습니다. 3분은 180초이고 문서 기재값 165s보다 15초 큽니다. 다만 pre-commit 시간은 실행마다 달라질 수 있으며, 3분 이동이 foreground 위임에는 적용되는지도 원문에 없습니다 [가설 — 실측이 반대면 반대로 기재: `git commit` 위임은 foreground 서브에이전트라 이 변경의 대상이 아니고 `timeout: 400000` 요구는 그대로 유효합니다. 판정 기준은 `mgr-gitnerd` commit 위임 하나를 `run_in_background`로 실행해 pre-commit이 180초를 넘길 때 명령이 백그라운드로 옮겨지는지 보는 것입니다]. 이 절은 룰 변경을 제안하지 않습니다. 같은 영역의 선행 기록은 이 가이드의 v2.1.285 절(백그라운드 시간 제한)과 v2.1.317 절(SendMessage)입니다(`awk '/^## v2\.1\.285 /{p=1;next} /^## /{p=0} p && /^### 백그라운드 · 시간 제한/' guides/claude-code/15-version-compatibility.md | wc -l` = 1, `awk '/^## v2\.1\.317 /{p=1;next} /^## /{p=0} p && /SendMessage/' guides/claude-code/15-version-compatibility.md | wc -l` = 4). (후속 2026-12-30: 이 저장소의 커밋 위임 절차는 `timeout: 400000` 지정에서 백그라운드 Bash 실행으로 바뀌었습니다. 위의 `165s`와 `timeout: 400000` 서술은 적힌 SHA 시점의 것이며, 2026-12-30 실측 커밋 훅 시간은 574~606초입니다.)

### 컨텍스트 · thinking · compaction

- CHANGELOG 원문: "Removed the 2.1.288 fix that kept the model's earlier thinking when resuming a conversation started on 2.1.286 or earlier; that thinking can now be dropped"
  (318) 2.1.286 이하에서 시작한 대화를 재개할 때 이전 thinking을 유지하던 2.1.288의 수정이 제거되었고, 그 thinking은 이제 버려질 수 있습니다. 이 가이드의 v2.1.288 절에는 이 수정을 기록한 불릿이 있으며(`command grep -n '^- CHANGELOG 원문: "Fixed resuming a conversation started on 2.1.286' guides/claude-code/15-version-compatibility.md`로 찾습니다. 줄 첫머리를 고정했으므로 이 명령을 적은 이 문장은 걸리지 않습니다), 그 불릿은 영향이 확인되지 않은 맥락 정보로 기록되어 있었습니다. 이 철회는 2.1.288 불릿의 서술을 무효로 만드는 것이며, 이 절은 v2.1.288 절의 문장을 고치지 않습니다. 관련 룰은 R020의 (275) 노트이며, 재개된 대화에서 이전 reasoning이 없는 것은 원본에 없었다는 증거가 아니라고 적습니다(`git grep -n -i -e 'earlier thinking' 7575d3fb -- .claude/rules CLAUDE.md`의 히트 1건이 `.claude/rules/MUST-completion-verification.md`). 이 철회는 그 노트의 방향을 약화시키지 않고 오히려 같은 전제를 더 넓은 재개 경로에 적용하게 합니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed idle compaction replacing a conversation with a reply that was not a summary"
  (318) idle compaction이 대화를 요약이 아닌 응답으로 교체하던 결함이 수정되었습니다. 이 가이드의 (299)·(302) 절이 idle compaction 도입과 `/config` 행을 기록합니다(`awk '/^## v2\.1\.299 /{s="299";next} /^## v2\.1\.302 /{s="302";next} /^## /{s=""} /^- CHANGELOG 원문: .*[Ii]dle compaction/ && s{n[s]++} END{print "299="n["299"]+0, "302="n["302"]+0}' guides/claude-code/15-version-compatibility.md` = `299=2 302=1`). 룰 본문에는 idle compaction 서술이 없습니다(`git grep -n -i 'idle compaction' 7575d3fb -- .claude/rules | wc -l` = 0). 따라서 R013 임계값 정의는 바뀌지 않습니다. 2.1.317 이하에서 오래 유휴 상태였던 터미널 세션의 이후 이상 동작을 진단할 때는 이 결함을 후보로 둘 수 있습니다 [가설 — 실측이 반대면 반대로 기재: 판정 기준은 idle compaction 직후 트랜스크립트의 compaction 레코드 본문이 요약 형식인지 보는 것입니다].

### 서브에이전트 · 모델 전환

- CHANGELOG 원문: "Changed subagents to stop instead of switching models when "Switch models when a message is flagged" is set to "Ask each time""
  (318) "Switch models when a message is flagged" 설정이 "Ask each time"이면 서브에이전트가 모델을 바꾸지 않고 멈춥니다. 이 가이드의 v2.1.312 절이 flagged 메시지 뒤 자동 모델 전환을 기록하고 이 변경을 이미 인용합니다(`awk '/^## v2\.1\.312 /{p=1;next} /^## /{p=0} p && /Ask each time/' guides/claude-code/15-version-compatibility.md | wc -l` = 3). 이 저장소의 R006 Fallback Models 절은 `fallbackModel` 설정 기반 failover를 다루며(`git grep -c -i 'fallbackModel' -- .claude/rules/MUST-agent-design.md` = `.claude/rules/MUST-agent-design.md:2`, HTML 주석 안의 1건을 포함한 값입니다), 원문은 이 설정과 `fallbackModel`의 관계를 적지 않습니다. 추적되는 프로젝트 settings의 최상위 키는 `enableAllProjectMcpServers,enabledMcpjsonServers,hooks,outputStyle,permissions,skillOverrides,statusLine`이므로(`git show 7575d3fb:.claude/settings.json | jq -r 'keys|join(",")'`) 관측한 최상위 키 중 이 설정을 담는 것은 없습니다. 중첩 키와 사용자 settings는 보지 않았습니다. 서브에이전트가 이 설정 때문에 멈추면 위임 결과는 미완료이므로 R010·R020에 따라 산출물을 실측해 판정합니다. 룰 변경은 필요하지 않습니다.

### 플러그인 · 워크플로

- CHANGELOG 원문: "Fixed `claude plugin validate` passing a custom-named marketplace file that `claude plugin marketplace add` rejects"
  (318) 사용자 지정 이름의 marketplace 파일을 `claude plugin validate`는 통과시키지만 `claude plugin marketplace add`는 거부하던 결함이 수정되었습니다. R017은 스킬 추가·수정 뒤 `claude plugin validate`를 실행하도록 안내합니다(`.claude/rules/MUST-sync-verification.md`의 「스킬 추가·수정 후 `claude plugin validate`를」 문장, `git grep -c -F 'claude plugin validate' 7575d3fb -- .claude/rules/MUST-sync-verification.md` = 3으로 그 문장을 포함합니다). 경로에 marketplace가 들어간 추적 파일은 관측되지 않았으므로(`git ls-tree -r --name-only 7575d3fb | command grep -ci marketplace` = 0, 파일명 매칭만 대상이며 파일 내용은 보지 않았습니다) 이 결함의 대상 입력은 저장소에 없습니다. 이 수정으로 validate 결과의 해석이 바뀌지는 않습니다.
- CHANGELOG 원문: "Fixed workflows re-running finished agents when resumed after a usage limit"
  (318) usage limit 뒤 재개된 workflow가 이미 끝난 agent를 다시 실행하던 결함이 수정되었습니다. 인접 룰은 R009의 (271) 노트(dynamic workflow가 usage limit에서 일시정지 후 재개)와 R023의 (259) 노트(재개 시 agent 중복 실행 결함)입니다(`git grep -c -F '(271) dynamic workflow는 usage limit' -- .claude/rules/MUST-parallel-execution.md` = 1, `git grep -c -F '(259) 워크플로 실행 재개' -- .claude/rules/SHOULD-verification-ladder.md` = 1). 둘 다 같은 계열의 선행 수정이며, 이 변경은 두 노트의 방향을 바꾸지 않습니다. 이 저장소가 usage limit 뒤 workflow를 재개하는 경로를 쓰는지는 측정하지 않았습니다. 룰 변경은 필요하지 않습니다.

### headless(`claude -p`) · 훅 · 알림

- CHANGELOG 원문: "Fixed a mod's `turn.step` hook making a stopped reply finish as a success in headless runs"
- CHANGELOG 원문: "Fixed `claude -p` and Agent SDK sessions reporting success when an API error cut off a reply while a mod hooked `turn.step`"
  (318) mod의 `turn.step` 훅이 있을 때 headless 실행에서 중단된 응답이 성공으로 끝나거나 API 오류로 끊긴 응답이 성공으로 보고되던 결함 두 건이 수정되었습니다. 이 저장소의 `.claude/rules`·`.claude/skills`·`.claude/hooks`·`.claude/agents`에는 `turn.step`이 없고(`git grep -n -P 'turn\.step' 7575d3fb -- .claude/rules .claude/skills .claude/hooks .claude/agents | wc -l` = 0), 추적되는 settings의 최상위 키 중에도 mod로 보이는 것이 없습니다(위 `jq` 출력, 중첩 키는 보지 않았습니다). 따라서 관측한 범위에서 이 저장소는 mod를 쓰지 않습니다. 같은 오류 계열의 선행 노트는 R020의 "v2.1.199+" 노트(subagent가 API 오류를 성공으로 오보, `git grep -c -E 'v2\.1\.199\+.*API 오류' -- .claude/rules/MUST-completion-verification.md` = 1)이며 "actual outcome ≠ attempt" 원칙은 그대로입니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed custom slash commands that fail, or that only Claude can invoke, printing nothing in `claude -p` and SDK sessions"
  (318) 실패하거나 Claude만 호출할 수 있는 커스텀 슬래시 명령이 `claude -p`와 SDK 세션에서 아무것도 출력하지 않던 결함이 수정되었습니다. v2.1.314 절이 이 문장을 이미 인용합니다(`awk '/^## v2\.1\.314 /{p=1;next} /^## /{p=0} p && /Fixed custom slash commands that fail/' guides/claude-code/15-version-compatibility.md | wc -l` = 1). 이 저장소의 스킬 SKILL.md 114개 중 `user-invocable: false`가 50개이고 `disable-model-invocation: true`가 10개입니다(`git ls-tree -r --name-only 7575d3fb -- .claude/skills | command grep -c '/SKILL\.md$'` = 114, `git grep -h -E '^user-invocable: false' 7575d3fb -- ':(glob).claude/skills/*/SKILL.md' | wc -l` = 50, `git grep -l -E '^disable-model-invocation: true' 7575d3fb -- ':(glob).claude/skills/*/SKILL.md' | wc -l` = 10). "Claude만 호출할 수 있는" 명령이 이 필드와 같은 대상인지는 원문에 없습니다 [가설 — 실측이 반대면 반대로 기재: 같은 대상입니다. 판정 기준은 `user-invocable: false` 스킬 하나를 `claude -p "/<name>"`으로 호출해 2.1.317과 2.1.318의 출력 차이를 보는 것입니다]. `/fsd`는 `claude -p` 경로를 환경 변수 `OMCUSTOM_UNATTENDED=1`로 다루므로(`.claude/skills/fsd/SKILL.md`의 「마커를 미리 만들 수 없는 경로」 문장, `git grep -c -E '마커를 미리 만들 수 없는|OMCUSTOM_UNATTENDED' -- .claude/skills/fsd/SKILL.md` = 1), 빈 출력은 성공의 증거가 아니라는 R020 원칙이 이 경로에 그대로 적용됩니다.
- CHANGELOG 원문: "Fixed the sign-in failure when a stored claude.ai login reaches its time limit: it now says so, and in `claude -p` names `claude auth login` and `claude setup-token`"
  (318) 저장된 claude.ai 로그인이 시간 한도에 이르렀을 때의 로그인 실패 메시지가 그 사실을 말하고, `claude -p`에서는 `claude auth login`과 `claude setup-token`을 안내합니다. 관측한 범위(`git grep -n -P 'claude auth|setup-token|loginExpiresAt|credential_expires_at' 7575d3fb -- .claude .github scripts CLAUDE.md` 출력 없음)에서 저장소에 이 명령을 쓰는 곳은 없습니다. 무인 `claude -p` 실행이 이 만료로 실패할 때 원인이 인증 만료인지 먼저 확인하는 근거가 됩니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed a duplicate notification when Claude left the status field out of a PushNotification call"
  (318) Claude가 PushNotification 호출에서 status 필드를 빠뜨렸을 때 알림이 중복되던 결함이 수정되었습니다. PushNotification은 R002 도구 표에 Tier 3로 나열되어 있으나(`.claude/rules/MUST-permissions.md`의 표 행; `git grep -c -F 'PushNotification' -- .claude/rules/MUST-permissions.md` = `.claude/rules/MUST-permissions.md:1`), 관측한 범위(`git grep -n -l 'PushNotification' 7575d3fb -- .claude/skills .claude/hooks .claude/agents` 출력 없음)에서 스킬·훅·에이전트가 호출하는 곳은 없습니다. 같은 릴리즈의 Setup 훅 항목("Fixed variables a `Setup` hook writes to `CLAUDE_ENV_FILE` not reaching the Bash tool in some cloud sessions")도 관측한 범위에서 대상이 없습니다. 추적되는 settings의 훅 이벤트 키에 `Setup`이 없습니다(`git show 7575d3fb:.claude/settings.json | jq -r '.hooks|keys|join(",")'`의 출력은 `CwdChanged,FileChanged,Notification,PostCompact,PostToolUse,PostToolUseFailure,PreCompact,PreToolUse,SessionStart,Stop,SubagentStart,SubagentStop,TaskCompleted,TaskCreated,TeammateIdle,UserPromptSubmit`).
- CHANGELOG 원문: "[Cloud sessions] Changed connector search results to tell Claude that the search covers only part of the connector directory"
  (318) Cloud sessions에서 connector 검색 결과가 검색이 connector 디렉토리의 일부만 다룬다고 Claude에게 알립니다. 이 저장소의 추적 설정에는 `enabledMcpjsonServers`가 있으나 cloud connector 사용은 측정하지 않았으며, 검색 결과가 일부라는 점은 R020 「Proxy Signal vs Canonical Ground-Truth」의 원칙(부분 관측으로 전체를 단정하지 않음; `git grep -c -F 'Proxy Signal vs Canonical Ground-Truth' -- .claude/rules/MUST-completion-verification.md` = `.claude/rules/MUST-completion-verification.md:1`)과 방향이 같습니다. 룰 변경은 필요하지 않습니다.

기타 항목 — 이 절은 84개 항목 중 위에 인용한 항목만 다루며, 나머지는 릴리즈 본문 87줄을 처음부터 끝까지 읽었으나 이 저장소와의 접점을 측정하지 못한 항목입니다(gateway·self-hosted runner·VSCode·Remote Control 항목이 여기에 속하지만 이 분류는 항목별로 저장소 대조를 하지 않은 판단입니다 [가설 — 실측이 반대면 반대로 기재: 해당 접점이 없습니다. 판정 기준은 해당 항목의 키워드를 `git grep -n -i`로 7575d3fb에서 검색해 히트가 없는지 보는 것입니다]).

**Action items**:
- 룰 변경 후보는 없습니다. 룰 예산이 139,977자이고 한도가 140,000자라 순증 편집을 하지 않았습니다(R016 「예산 게이트」의 python3 한 줄을 7575d3fb 블롭의 `CLAUDE.md`와 `.claude/rules/*.md`에 적용한 합계).
- 후속 실측 후보는 위 `[가설 — …]` 표기에 적었습니다. 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

## v2.1.319 (2026-11-06)

> Issue: #1918 — Claude Code v2.1.319 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-09)의 최신 릴리즈는 2.1.319입니다(`claude --version`=2.1.319 (Claude Code), `npm view @anthropic-ai/claude-code version`=2.1.319, `gh release list -R anthropics/claude-code --limit 5`의 첫 행이 `v2.1.319 Latest`, 게시 2026-11-06T17:04:01Z). 따라서 이 릴리즈보다 늦은 릴리즈는 관측되지 않았고 이 절 항목이 뒤집혔는지 확인할 대상이 없습니다.
> 이슈-릴리즈 대조: 릴리즈 항목은 146개입니다(`gh release view v2.1.319 -R anthropics/claude-code --json body --jq .body | command grep -c '^- '` = 146, 같은 본문 `command grep -c ''` = 149줄). 이슈 #1918 본문의 `gh issue view 1918 --json body --jq .body | command grep -c '^- '`는 150이고, `## What's changed` 절의 불릿만 세면 146입니다(`… | awk '/^## What.s changed/{p=1;next} /^## /{p=0} p && /^- /' | wc -l` = 146). 두 불릿 목록을 파일로 저장해 `diff … | wc -l`로 대조한 값은 0이었고(릴리즈 쪽 목록을 CHANGELOG 절의 `command grep '^- '` 출력과 대조한 값도 0), 150 − 146 = 4줄은 이슈의 `## 액션 아이템` 절의 불릿입니다(`gh issue view 1918 --json body --jq .body | awk '/^## 액션 아이템/{p=1;next} /^## /{p=0} p && /^- /' | wc -l` = 4). 따라서 의미가 바뀐 불일치는 관측되지 않았습니다. 업스트림 CHANGELOG의 2.1.319 절을 잘라낸 파일은 149줄이고 불릿은 146개입니다(`gh api repos/anthropics/claude-code/contents/CHANGELOG.md -H 'Accept: application/vnd.github.raw' | awk -v v="2.1.319" '/^## /{p=($2==v)} p'`로 만든 파일에 `wc -l`, `command grep -c '^- '` 적용).
> 이 절의 저장소 측정은 삽입 전(2fc46acf) 기준이며, `git grep`·`git show`로 그 커밋을 읽었습니다. 이 가이드·templates 미러·wiki 페이지·`wiki/.source-hashes.json`처럼 이 릴리즈 변경이 건드리는 파일을 경로 범위로 읽는 명령은 모두 2fc46acf를 고정했습니다. `git grep`은 HTML 주석 안도 검색하므로 룰 본문 히트는 주석 안팎을 구분하지 않으며, 주석 안은 자동 주입되지 않습니다. 룰 본문의 보이는 텍스트는 `python3 -I`로 `<!--…-->`를 제거한 사본에서 따로 계수했습니다. "출력 없음 / 0건" 주장에는 같은 명령 형태로 히트가 나는 대조 패턴의 결과를 함께 적었습니다.

### 자동 모드 · 권한

- CHANGELOG 원문: "Changed auto mode with telemetry or feature flags off, including behind LLM gateways: calls the server can't check are asked about or denied, with no fallback to the built-in classifier; set `CLAUDE_CODE_AUTO_MODE_SERVER=0` to keep using it (Bedrock, Vertex and Foundry are unchanged)"
  (319) 텔레메트리나 feature flag가 꺼진 환경(LLM gateway 포함)에서 auto mode는 서버가 확인할 수 없는 호출을 묻거나 거부하며 내장 classifier로 되돌아가지 않습니다. 내장 classifier를 계속 쓰려면 `CLAUDE_CODE_AUTO_MODE_SERVER=0`을 설정하며, Bedrock·Vertex·Foundry는 바뀌지 않습니다. 이 가이드의 v2.1.278 절이 같은 환경 변수의 `=0` 선택 해제를 기록하는 불릿을 갖고 있습니다(`git show 2fc46acf:guides/claude-code/15-version-compatibility.md | awk '/^## v2\.1\.278 /{p=1;next} /^## /{p=0} p && /AUTO_MODE_SERVER/' | wc -l` = 1, 대조: 같은 절에서 `/Auto mode server/` 패턴은 2줄). 319는 그 서술을 뒤집지 않고 텔레메트리 꺼짐·gateway 경우의 폴백 제거를 더합니다. 이 저장소에서 이 환경 변수를 쓰는 파일은 그 가이드와 templates 미러뿐이며(`git grep -l -F 'CLAUDE_CODE_AUTO_MODE_SERVER' 2fc46acf -- . | wc -l` = 2, 두 파일 모두 `15-version-compatibility.md`), 룰·스킬·훅·settings에는 쓰이지 않았습니다. 관측한 범위의 사실이며 사용자 shell 환경은 보지 않았습니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed auto mode behind an LLM gateway: `CLAUDE_CODE_AUTO_MODE_SERVER=1` turns on the server-side check even with `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` set; if managed settings set the latter, they must set the `1` too"
  (319) LLM gateway 뒤에서 `CLAUDE_CODE_AUTO_MODE_SERVER=1`은 `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`가 설정돼 있어도 서버 쪽 검사를 켭니다. managed settings가 후자를 설정했다면 `1`도 함께 설정해야 합니다. 위 항목의 `=0` 방향에 `=1` 방향을 더하는 변경입니다. `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`를 참조하는 파일은 관측되지 않았습니다(`git grep -l -F 'CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS' 2fc46acf -- . | wc -l` = 0, 대조: 같은 형태로 `CLAUDE_CODE_AUTO_MODE_SERVER`를 찾으면 2). 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed auto mode so that a project's settings files or a plugin can no longer switch its server-side check back on once you have switched it off outside the project"
  (319) 프로젝트 밖에서 서버 쪽 검사를 끈 뒤에는 프로젝트의 settings 파일이나 plugin이 그것을 다시 켤 수 없습니다. v2.1.278 절 불릿의 `default to the server-side classifier` 서술을 좁히는 변경이며 뒤집지는 않습니다(앵커는 첫 불릿에 적은 v2.1.278 절 `awk` 명령입니다). 추적되는 프로젝트 settings에는 `autoMode` 키가 관측되지 않았습니다(`git show 2fc46acf:.claude/settings.json | jq -c 'has("autoMode"), has("permissions")'` = `false` `true`, 뒤의 `true`가 같은 명령 형태의 대조입니다). 따라서 이 저장소의 추적 설정이 이 변경으로 서버 쪽 검사를 켜던 경로는 관측되지 않았고, 사용자 settings와 plugin은 보지 않았습니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Added `permissions.denyInsteadOfPrompting` setting: a tool call that would wait on a permission prompt is denied and the turn continues, in terminal sessions, subagents and teammates"
  (319) 권한 프롬프트에서 대기하게 될 도구 호출이 거부되고 턴이 계속되는 설정이 추가되었습니다(터미널 세션·서브에이전트·팀원 대상). 이 저장소는 이 설정을 쓰지 않으며(`git grep -l -F 'denyInsteadOfPrompting' 2fc46acf -- . | wc -l` = 0, 대조: `AUTO_MODE_SERVER` 패턴은 2), 추적되는 프로젝트 settings의 `permissions` 키는 `allow`, `_comment_defaultMode`, `defaultMode`입니다(`git show 2fc46acf:.claude/settings.json | python3 -c "import json,sys;print(list(json.load(sys.stdin)['permissions'].keys()))"`). R010 Self-Check의 무인 실행 전 유효 permission mode 실측 목록에 이 설정이 들어가지 않으므로, 이 설정을 쓰는 환경에서는 프롬프트 대신 거부가 일어나는 것을 전제로 진단해야 합니다 [가설 — 실측이 반대면 반대로 기재: 설정한 환경에서 서브에이전트의 권한 대기 호출이 거부 결과로 돌아옵니다. 판정 기준은 `claude -p`로 이 설정을 켜고 프롬프트가 필요한 호출 하나를 실행해 도구 결과가 거부로 반환되는지 보는 것입니다]. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed Monitor's WebSocket watch to follow a rule on every Bash command: a deny refuses it, and under an ask rule an allow on Monitor, bypass mode or auto mode no longer skips the prompt"
  (319) Monitor의 WebSocket 감시가 모든 Bash 명령 규칙을 따르게 되어, deny 규칙이면 거부되고 ask 규칙이 있으면 Monitor 허용·bypass mode·auto mode로도 프롬프트를 건너뛰지 못합니다. R002는 Monitor를 Tier 3로 나열합니다(`git grep -n -F 'Monitor' 2fc46acf -- .claude/rules/MUST-permissions.md`의 첫 히트가 표 행이며 표 행은 주석 밖입니다). 추적되는 프로젝트 settings에는 deny·ask 규칙이 없습니다(`git show 2fc46acf:.claude/settings.json | jq -c '.permissions|keys, (.deny|length), (.ask|length)'` = `["_comment_defaultMode","allow","defaultMode"]` `0` `0`, 키 목록 출력이 대조입니다). 따라서 추적 설정 기준으로는 이 변경의 영향 규칙이 관측되지 않았습니다. 사용자·managed settings는 보지 않았습니다. R002 표는 도구 카탈로그이므로 변경하지 않습니다.

### 서브에이전트 · 백그라운드 에이전트

- CHANGELOG 원문: "Fixed `/clear` killing running commands of background agents, teammates and workflows that keep running, and foreground subagents of background agents and teammates"
  (319) `/clear`가 계속 실행 중이어야 하는 background agent·팀원·workflow의 실행 중 명령과, 그 background agent·팀원의 foreground 서브에이전트를 죽이던 결함이 수정되었습니다. 룰·CLAUDE.md·스킬 본문에는 `/clear` 서술이 관측되지 않았습니다(`git grep -l -F '/clear' 2fc46acf -- .claude/rules CLAUDE.md .claude/skills | wc -l` = 0, 대조: `Fable`로 같은 명령을 실행하면 6). 이 가이드에는 `/clear` 관련 선행 불릿이 있으며 v2.1.277·v2.1.292·v2.1.296 절에 있습니다(`git show 2fc46acf:guides/claude-code/15-version-compatibility.md | awk '/^## /{s=$2} /^- CHANGELOG 원문: .*\/clear/{print s}'`의 출력). 세 불릿의 앞부분을 읽은 범위에서는 `/clear` 뒤의 세션 이어짐·예약 작업·SessionStart 출력이 주제이고 실행 중 프로세스 종료는 보이지 않았으므로(추론), (319)는 그 서술을 바꾸지 않고 다른 면을 더하는 것으로 봅니다. R009·R010의 병렬 위임에서 `/clear`가 위임 결과를 끊었다면 이 결함이 후보이며, 판정은 R020 「Verification-Delegation Non-Termination」(`git grep -c -F 'Verification-Delegation Non-Termination' 2fc46acf -- .claude/rules/MUST-completion-verification.md` = 1) 원칙대로 산출물 실측으로 합니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed subagents being told after compaction to expect a completion notice for background agents they neither started nor took over"
  (319) compaction 뒤 서브에이전트가 자신이 시작하지도 넘겨받지도 않은 background agent의 완료 알림을 기다리라고 안내받던 결함이 수정되었습니다. 룰 본문의 완료 알림 관련 `background agent` 서술은 R010·R020·R009의 HTML 주석 안에서만 관측되었습니다. 삽입 전(2fc46acf) 블롭에서 `<!--…-->`를 제거한 사본의 소문자 `background agent` 계수는 대소문자 구분 기준으로 R010 6→0, R020 6→0, R009 2→0입니다(`git show 2fc46acf:.claude/rules/<파일>.md | python3 -I -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print(t.count('background agent'),v.count('background agent'),t.lower().count('background agent'),v.lower().count('background agent'))"`의 앞 두 값이 대소문자 구분의 원본·보이는 텍스트). 같은 명령의 뒤 두 값인 대소문자 무시 기준은 원본→보이는 텍스트로 R010 9→2, R020 6→0, R009 2→0입니다. R010의 보이는 2건은 제목 `### Background Agent Permission Mode (`/bg` flow)`와 문장 "Background agents (`/bg`, `←←`) keep the current session's permission mode"로 `/bg`의 권한 모드에 관한 서술이며 완료 알림 서술이 아닙니다. 같은 정규식의 대조로 R010 보이는 텍스트에서 `Universal bypassPermissions`는 3, `STOP Protocol`은 1입니다. 즉 관측한 범위에서 완료 알림 관련 서술은 주석 안에 있어 자동 주입되지 않습니다. 따라서 이 수정은 보이는 룰 문장 가운데 완료 알림을 다루는 문장을 바꾸지 않으며, `/bg` 권한 모드 서술과는 주제가 달라 영향이 관측되지 않았습니다(R010 보이는 2건의 주제를 읽은 판단이므로 추론입니다). 완료 판정은 알림이 아니라 산출물 실측이라는 R010·R020 방향과 일치합니다(이것은 추론입니다). 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed a case where a background agent's later report was lost silently: the notification now says it was refused and how to ask for it"
  (319) background agent의 뒤늦은 보고가 조용히 사라지던 경우가 수정되어, 이제 알림이 거부되었다는 사실과 요청 방법을 알려 줍니다. R020은 이 영역의 선행 노트(v2.1.259/261·269·274)를 갖고 있으나 위 계수대로 보이는 텍스트 밖에 있습니다(`git grep -c -F 'background agent' 2fc46acf -- .claude/rules/MUST-completion-verification.md` = 4줄·6회 출현이며, 위 python 명령의 대소문자 무시 보이는 텍스트 계수가 0이므로 4줄 모두 HTML 주석 안이고 그 4줄 가운데 1줄은 RETIRED 주석입니다). 이 수정으로 "보고가 오지 않았다"는 신호의 의미가 구체화됩니다. 알림에 본문이 없을 때 산출물을 실측하는 R009의 결과 수집 문장은 보이는 텍스트에 있고 이 수정으로 바뀌지 않습니다(`git grep -c -F '완료 알림에 보고 본문이 없으면' 2fc46acf -- .claude/rules/MUST-parallel-execution.md` = 1). 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed what Claude is told after safeguards stop a subagent: retry with a narrower prompt or tell you, instead of doing the work itself"
  (319) safeguard가 서브에이전트를 멈춘 뒤 Claude에게 주어지는 안내가 "스스로 일을 하지 말고 더 좁은 프롬프트로 재시도하거나 사용자에게 알리라"로 바뀌었습니다. R010에는 같은 방향의 조항이 있습니다. 「Subagent Scope-Creep STOP Protocol」은 classifier 2회 발동 시 에이전트를 멈추고 더 좁은 범위로 재설계하라고 하며(`git grep -n -F 'Subagent Scope-Creep STOP Protocol' 2fc46acf -- .claude/rules/MUST-orchestrator-coordination.md`의 첫 히트가 제목 줄이고, 보이는 텍스트에서 `STOP Protocol` 1건은 위 계수), 오케스트레이터는 파일을 직접 수정하지 않습니다. 플랫폼 안내와 이 프로젝트 정책이 같은 방향이라는 판단은 추론입니다. 룰 변경은 필요하지 않습니다.

### 훅 · 루프 · headless

- CHANGELOG 원문: "Fixed `claude -p` exiting 0 in auto mode when its actions were refused because no safety check was available: text and JSON output now exit 1"
  (319) auto mode의 `claude -p`가 안전 검사를 쓸 수 없어 동작이 거부됐을 때 0으로 종료하던 결함이 수정되어, 텍스트와 JSON 출력 모두 1로 종료합니다. 관측한 범위의 `claude -p` 사용처는 `.claude/skills` 아래 5개 파일입니다(`git grep -l -F 'claude -p' 2fc46acf -- .github scripts package.json ':(glob).claude/skills/**'` = agora, fsd, model-escalation, pipeline의 auto-dev.yaml, playwright-compress 스킬의 SKILL.md, 대조: 같은 경로 형태로 `.github`에서 `bun`을 찾으면 14파일). 훅에서는 `playwright-compress.sh`가 실제로 호출하며(`git grep -n -F 'claude -p --model haiku' 2fc46acf -- .claude/hooks/scripts/playwright-compress.sh`), 그 호출은 `|| {` 폴백 블록을 가지며 블록은 원본 입력을 그대로 출력하고 `exit 0`으로 끝납니다(`git show 2fc46acf:.claude/hooks/scripts/playwright-compress.sh | sed -n '48,64p'`에서 읽음, 주석 "Fallback: return original on failure", `command grep -n -F '|| {'`가 54줄 호출 다음 블록의 시작을 가리키고, 파일 전체에서 `exit 0`을 포함한 줄은 4줄입니다 — `git show 2fc46acf:.claude/hooks/scripts/playwright-compress.sh | command grep -c -F 'exit 0'` = 4, `command grep -n -F 'exit 0'`의 줄 번호는 11, 13, 47, 57이며 폴백 블록 안의 줄은 그중 57번 하나). 따라서 비정상 종료 코드가 폴백 경로를 타는 구조는 관측되었습니다. 이 호출이 auto mode에서 도는지는 측정하지 않았습니다 [가설 — 실측이 반대면 반대로 기재: auto mode에서 돌지 않으므로 이 변경의 영향이 없습니다. 판정 기준은 훅이 호출하는 `claude -p`의 init `permissionMode`를 `--output-format json` 실행 한 번으로 확인하는 것입니다]. R010 Self-Check 1의 "유효 permission mode 실측" 이유가 하나 늘어납니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed self-paced `/loop` to end when a turn finishes without rescheduling, instead of scheduling a fallback wakeup; set `CLAUDE_CODE_LOOP_KEEPALIVE=1` to keep the old behavior"
  (319) self-paced `/loop`은 턴이 재예약 없이 끝나면 fallback wakeup을 잡지 않고 종료하며, 이전 동작은 `CLAUDE_CODE_LOOP_KEEPALIVE=1`로 유지합니다. 이 가이드의 선행 `/loop` 불릿은 v2.1.281·284·290·292·293·295·304·317 절에 있습니다(`git show 2fc46acf:guides/claude-code/15-version-compatibility.md | awk '/^## /{s=$2} /^- CHANGELOG 원문: .*\/loop/{print s}' | sort -u | tr '\n' ' '`의 출력). 그 불릿들은 fallback wakeup 존재를 전제로 읽히지 않으며 이 변경이 문장을 뒤집는 곳은 관측되지 않았습니다 (이것은 불릿을 읽은 추론입니다). `/fsd`는 `/loop`을 필수 호출이 아닌 한 방법으로 다루고 인라인 반복도 허용합니다(`git grep -c -F '/loop' 2fc46acf -- .claude/skills/fsd/SKILL.md` = 7줄, `-i -e wakeup -e ScheduleWakeup`은 1줄, 해당 줄은 "`/goal`·`/loop`(ScheduleWakeup) 호출은 루프를 표현하는 한 방법일 뿐 필수 호출이 아니며"로 시작하는 문단). `CLAUDE_CODE_LOOP_KEEPALIVE`를 참조하는 파일은 관측되지 않았습니다(`git grep -l -F 'CLAUDE_CODE_LOOP_KEEPALIVE' 2fc46acf -- . | wc -l` = 0, 대조는 위 `AUTO_MODE_SERVER` 2). `/loop`로 구동되는 `/fsd`가 턴 끝에 다음 반복을 예약하지 않으면 루프가 끝난다는 것이 새 동작이므로, 중단을 관측하면 먼저 그 예약 호출이 있었는지 본 뒤 원인을 추정해야 합니다 [가설 — 실측이 반대면 반대로 기재: `/fsd`의 `/loop` 경로가 매 턴 재예약을 하므로 영향이 없습니다. 판정 기준은 `/fsd`를 `/loop` 경로로 두 반복 돌려 마지막 턴이 재예약 호출로 끝나는지 트랜스크립트에서 보는 것입니다]. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Changed PostToolUse hooks to run, with up to 10 seconds to finish, on tool calls that finish after a new message interrupts the turn"
  (319) 새 메시지가 턴을 인터럽트한 뒤 끝나는 도구 호출에도 PostToolUse 훅이 최대 10초 안에 끝나는 조건으로 실행됩니다. 추적되는 프로젝트 settings에서 PostToolUse에 등록된 훅 명령은 17개입니다(`git show 2fc46acf:.claude/settings.json | jq '[.hooks.PostToolUse[]?.hooks[]?]|length'` = 17, 대조: 같은 형태의 PreToolUse는 15). 17개 가운데 `timeout` 필드를 명시한 것은 관측되지 않았습니다(`jq '[.hooks.PostToolUse[].hooks[]|(.timeout // "unset")]|group_by(.)|map({(.[0]|tostring):length})|add'` = `{"unset":17}`, 대조 PreToolUse도 `{"unset":15}`). 이 훅들이 10초 안에 끝나는지는 측정하지 않았습니다. 인터럽트 뒤에도 PostToolUse 훅이 실행되므로 어드바이저리·원장 훅의 출력이 인터럽트된 턴 뒤에도 나타날 수 있습니다 [가설 — 실측이 반대면 반대로 기재: 17개 훅은 모두 10초 안에 끝나 영향이 없습니다. 판정 기준은 PostToolUse에 등록된 훅 하나를 인터럽트 상황에서 실행해 종료 시간과 출력 도달 여부를 보는 것입니다]. 룰 변경은 필요하지 않습니다.

기타 항목 — 이 절은 146개 릴리즈 항목 가운데 위 12개 불릿만 `CHANGELOG 원문`으로 인용했으므로 기타는 146 − 12 = 134개입니다(인용한 개수: `awk '/^## v2\.1\.319 /{p=1;next} /^## /{p=0} p && /^- CHANGELOG 원문:/' guides/claude-code/15-version-compatibility.md | wc -l` = 12, 릴리즈 항목: 위 이슈-릴리즈 대조의 `command grep -c '^- '` = 146). 항목 1–73과 74–146을 나눈 스크리닝 표 2개로 146개 항목을 훑었고, 삽입 전(2fc46acf) 기준으로 접점을 측정한 항목은 다음과 같으며 모두 룰 변경 후보가 아닙니다. 접점이 있어도 영향이 낮아 짧게만 적습니다. (a) `/loop` 확인 메시지의 cloud 컨테이너 안내(17): `/fsd`는 `/loop`을 7줄에서 언급하나 cloud·container 단어는 관측되지 않았습니다(`git grep -c -F -e 'container' -e 'cloud' 2fc46acf -- .claude/skills/fsd/SKILL.md`의 종료 코드 1, 대조 `/loop`은 7). (b) `autoMode`가 큰 경우의 설명(32): `autoMode`는 R002·R001 룰과 `13-cli-flags.md`에 언급되고(`git grep -l -F 'autoMode' 2fc46acf -- .claude/rules guides/claude-code/13-cli-flags.md` = MUST-permissions.md, MUST-safety.md, 13-cli-flags.md) 추적 settings에는 `autoMode` 키가 없습니다(위 `has("autoMode")` = false). (c) Bash deny·ask 규칙의 따옴표 단어 누락(33): 추적 settings의 deny·ask는 비어 있고(`jq -c '[.permissions.deny,.permissions.ask]'` = `[null,null]`), 선행 불릿은 v2.1.289·v2.1.290·v2.1.314 절에 있습니다(`awk '/^## /{s=$2} /^- CHANGELOG 원문: .*(Bash|bash).*(deny|ask)/{print s}'`의 출력 `v2.1.289 v2.1.289 v2.1.290 v2.1.314`). (d) 서브에이전트 hand-back 보고의 내부 표지(34): `user-prompt-preprocessor.sh`가 `Subagent hand-back` 표지를 필터에 가지며(`git grep -c -F 'Subagent hand-back' 2fc46acf -- .claude/hooks/scripts/user-prompt-preprocessor.sh` = 1) 표시 전용 수정이라 훅 정규식에는 영향이 없을 것으로 봅니다(추론). (e) `CLAUDE_CODE_RESUME_INTERRUPTED_TURN`(38): 이 환경 변수는 가이드와 미러 두 파일에만 나타납니다(`git grep -l -F 'CLAUDE_CODE_RESUME_INTERRUPTED_TURN' 2fc46acf -- .`의 출력이 `guides/claude-code/15-version-compatibility.md`와 그 templates 미러 2줄). (f) `claude plugin eval` 경고 문구(50): 룰 중 MUST-agent-design.md와 SHOULD-verification-ladder.md에 언급됩니다(`git grep -l -F 'claude plugin eval' 2fc46acf -- .claude/rules`, 주석 안일 수 있음). (g) OpenTelemetry `claude_code.session.count`(61): `monitoring-setup` 스킬 표에 "CLI sessions started" 행이 있습니다(`git grep -n -F 'claude_code.session.count' 2fc46acf -- .claude/skills`). (h) `sed`·환경 변수 접두사 우회 수정(78·80): R002에 Bash 권한 검사 하드닝 노트가 1건 있습니다(`git grep -c -F 'Bash 권한 검사 하드닝' 2fc46acf -- .claude/rules/MUST-permissions.md` = 1). 그 1줄은 HTML 주석 안에 있어 자동 주입되지 않으며 보이는 텍스트에서는 0입니다(`git show 2fc46acf:.claude/rules/MUST-permissions.md | python3 -I -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print(t.count('Bash 권한 검사 하드닝'),v.count('Bash 권한 검사 하드닝'))"` = `1 0`, 대조: 같은 정규식으로 보이는 텍스트의 대소문자를 무시한 `permission` 계수(`.lower().count('permission')`)는 12). (i) 중첩 skill 로딩(114): 추적 settings에 `sandbox` 키가 관측되지 않았고(`jq -c 'has("sandbox")'` = false, 대조 `has("permissions")` = true) `templates/.claude/skills`와 `.claude/skills` 아래 SKILL.md는 각각 114개입니다(`git ls-tree -r --name-only 2fc46acf | command grep -c '^templates/\.claude/skills/.*SKILL\.md$'`와 `'^\.claude/skills/.*SKILL\.md$'`). 환경 변수 `CLAUDE_CODE_DISABLE_MCP_TASK_BACKGROUND`(항목 4)·`CLAUDE_CODE_DISABLE_FEATURE_FLAGS`(항목 7)·`CLAUDE_CODE_DISABLE_MCP_TASKS`(항목 107)를 참조하는 파일과 `mcp__claude_ai` 이름(항목 81)을 쓰는 파일은 관측되지 않았습니다(각각 `git grep -l -F '<이름>' 2fc46acf -- . | wc -l` = 0, 대조 `CLAUDE_CODE_AUTO_MODE_SERVER` = 2). 추적 settings에는 `PermissionRequest` 훅이 없고(`jq -r '.hooks|has("PermissionRequest"), has("PostToolUse")'` = false, true) (항목 73), 평범한 `timeout N 명령` 래퍼는 훅·스킬·워크플로에서 관측되지 않았습니다(`git grep -n -P '(^|[ (])timeout [0-9]+ ' 2fc46acf -- .claude/hooks .claude/skills ':(glob).github/**' | wc -l` = 0, 대조: `git grep -n -P 'timeout:? ' 2fc46acf -- .claude/hooks .claude/skills ':(glob).github/**' | wc -l` = 91이며 같은 패턴을 `.claude/skills`만 범위로 하면 89) (항목 56). 추적 settings의 deny·ask가 비어 있어 항목 111도 대상 규칙이 없습니다. 나머지 항목(항목 3, 16, 23, 29, 35, 39, 43, 104, 113, 141 등)은 저장소 접점을 측정하지 않았습니다 [가설 — 실측이 반대면 반대로 기재: 접점이 없습니다. 판정 기준은 해당 항목의 키워드를 `git grep -n -F`로 2fc46acf에서 검색해 히트가 없는지, 그리고 같은 형태의 대조 패턴이 히트하는지 보는 것입니다]. gateway·self-hosted runner·VSCode·cloud sessions·Claude Tag·Chrome 확장 항목은 항목별 저장소 대조를 하지 않은 분류입니다.

**Action items**:
- 룰 변경 후보는 없습니다. 룰 예산이 139,985자이고 한도가 140,000자라 순증 편집을 하지 않았습니다(R016 「예산 게이트」의 python3 한 줄을 2fc46acf 블롭의 `CLAUDE.md`와 `.claude/rules/*.md`에 적용한 합계가 139985이고, 작업 트리에 같은 한 줄을 적용한 합계도 139985이며 `git diff --stat 2fc46acf -- CLAUDE.md .claude/rules`는 출력이 비어 있었습니다).
- 후속 실측 후보는 위 `[가설 — …]` 표기에 적었습니다. 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

## v2.1.321 (2026-11-09)

> Issue: #1953 — Claude Code v2.1.321 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-11)의 최신 릴리즈는 2.1.322입니다(`claude --version`=2.1.322 (Claude Code), `npm view @anthropic-ai/claude-code version`=2.1.322). 이 절과 아래 v2.1.322 절만 다루며 2.1.322보다 늦은 릴리즈는 관측되지 않았습니다.
> 이슈 본문의 `## What's changed` 절 불릿은 118개이며, 인용은 파일로 저장한 `gh issue view 1953` 출력에서 스크립트로 추출했습니다(수기 입력 없음).
> 이 절의 저장소 측정은 기준 커밋 f5a68b7c의 `git grep`·`git show`입니다. `git grep`은 HTML 주석 안도 검색하므로 룰 본문 히트는 주석 안팎을 구분하지 않습니다.

### 모델

- CHANGELOG 원문: "Added Claude Fable 5.2 (`claude-fable-5-2`), now the default Fable model — 1M context, $8/$40 per Mtok with $0.20/Mtok cache reads"
  (321) Claude Fable 5.2(`claude-fable-5-2`)가 추가되어 기본 Fable 모델이 되었으며 1M 컨텍스트, Mtok당 $8/$40(캐시 읽기 $0.20/Mtok)입니다. f5a68b7c의 R006 Tier-2 표는 `claude-fable-5-1`을 v2.1.257부터의 기본 Fable 모델로 적고 있어(`git grep -n -F 'claude-fable-5-1' f5a68b7c -- .claude/rules/MUST-agent-design.md`의 첫 히트 58행) 이 노트와 기본값 서술이 어긋납니다. `guides/multi-model-routing/README.md` 45행에도 같은 서술이 있으며 둘 다 이 가이드 절의 편집 범위 밖입니다. 16 문서에는 5.1을 기본으로 부르는 문장이 없었고(`git grep -n -F -e 'fable-5-1' -e 'Fable 5.1' f5a68b7c -- guides/claude-code/16-fable5-prompting.md | wc -l` = 0) 개요에 5.2 기본값 문장을 추가했습니다.
- CHANGELOG 원문: "Changed saved Fable 5.1 model picks to move to `fable`: on Pro and Max plans at once, on Team and Enterprise plans once your organization allows it; use `/model claude-fable-5-1` to switch back"
  (321) 저장된 Fable 5.1 모델 선택이 `fable`로 옮겨지며(Pro·Max는 즉시, Team·Enterprise는 조직이 허용한 뒤) `/model claude-fable-5-1`로 되돌릴 수 있습니다. 이 문장은 저장된 모델 선택에 관한 것이며 에이전트 frontmatter `model:` 핀의 처리는 원문에 없습니다. 이 저장소 `.claude/agents`에서 `claude-fable-5-1` 핀을 가진 파일은 0개입니다(`git grep -l -F 'claude-fable-5-1' f5a68b7c -- .claude/agents | wc -l`).
- CHANGELOG 원문: "Fixed fast mode losing replies, switching models or retrying for minutes when fast serving is rate-limited, overloaded or failing; it now tries standard speed on the same model first"
  (321) 빠른 모드가 rate limit·과부하·실패일 때 응답을 잃거나 모델을 바꾸거나 수 분간 재시도하던 결함이 수정되어, 같은 모델의 표준 속도를 먼저 시도합니다. R006 Fast Mode 절은 "does NOT switch models" 서술을 갖고 있어(`git grep -c -F 'does NOT switch models' f5a68b7c -- .claude/rules/MUST-agent-design.md` = 1, 대조: `Fast Mode`는 5줄) 이 수정은 그 서술과 같은 방향입니다. 룰 변경은 필요하지 않습니다.

### Bash 도구 · 권한

- CHANGELOG 원문: "Fixed Bash commands sometimes running in the wrong folder when Claude sent several at once and an earlier one changed folders"
  (321) 여러 Bash 명령을 한꺼번에 보냈을 때 앞선 명령이 폴더를 바꾸면 뒤 명령이 엉뚱한 폴더에서 실행되던 결함이 수정되었습니다. R005의 지속 `cd` 금지 조항(#1778)은 보이는 텍스트에 있으며(`git grep -c -F '#1778' f5a68b7c -- .claude/rules/MAY-optimization.md` = 1) 절대 경로·서브셸 규범은 훅 명령·상대 경로 스크립트 축에서도 필요하므로 이 수정으로 바뀌지 않습니다 (이것은 조항 문장을 읽은 추론입니다). 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed deny rules and protected-file prompts not applying to the file that a `cp` or `mv` into a directory writes"
  (321) `cp`·`mv`를 디렉터리로 실행할 때 실제로 쓰이는 파일에 deny 규칙과 보호 파일 프롬프트가 적용되지 않던 결함이 수정되었습니다. 추적되는 프로젝트 settings의 `permissions`는 키 목록·deny 개수·ask 개수가 `[["_comment_defaultMode","allow","defaultMode"],0,0]`로 deny·ask 규칙이 없어(`git show f5a68b7c:.claude/settings.json | jq -c '[(.permissions|keys), (.permissions.deny|length), (.permissions.ask|length)]'`) 이 저장소의 추적 설정 기준으로는 영향 규칙이 관측되지 않았습니다. 사용자·managed settings는 보지 않았습니다.
- CHANGELOG 원문: "Changed `cp` and `mv` spelled by a path, such as `/bin/cp`, to get the same path checks as `cp` and `mv`"
  (321) `/bin/cp`처럼 경로로 쓴 `cp`·`mv`도 일반 `cp`·`mv`와 같은 경로 검사를 받습니다. 위 항목과 같은 측정(추적 settings에 deny·ask 규칙 없음)이 적용되며 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed `/config` showing Manual as the default permission mode when new sessions start in auto mode; pressing Space on "Auto (default)" now saves Don't Ask, not Plan"
  (321) 새 세션이 auto mode로 시작하는데도 `/config`가 기본 permission mode를 Manual로 표시하던 결함이 수정되었고, "Auto (default)"에서 Space를 누르면 Plan이 아니라 Don't Ask가 저장됩니다. R010 Self-Check 1은 유효 모드를 `/config` 표시가 아니라 `jq -r '.permissions.defaultMode // "unset"'` 세 파일 실측과 실행 플래그로 정하므로(`git grep -c -F 'permissions.defaultMode // "unset"' f5a68b7c -- .claude/rules/MUST-orchestrator-coordination.md` = 1) 이 표시 수정은 그 절차를 바꾸지 않습니다. 원문은 표시와 저장값에 관한 서술이며 유효 모드 결정 로직의 변경은 서술하지 않습니다.

### 서브에이전트 · 백그라운드 에이전트

- CHANGELOG 원문: "Fixed auto mode losing a background subagent's report that had started a turn when the conversation was compacted before Claude answered it"
  (321) compaction이 Claude의 응답보다 먼저 일어나면 턴을 시작시킨 background 서브에이전트의 보고가 사라지던 auto mode 결함이 수정되었습니다. R009의 결과 수집 문장("완료 알림에 보고 본문이 없으면…")은 보이는 텍스트에 있고(`git grep -c -F '완료 알림에 보고 본문이 없으면' f5a68b7c -- .claude/rules/MUST-parallel-execution.md` = 1) 이 수정으로 바뀌지 않습니다. 이 저장소의 세션에서 이 결함이 발생했는지는 측정하지 않았습니다. 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Improved auto mode in headless sessions, the desktop app and VS Code: reports from background subagents that wait together are answered in one model call, as in the terminal"
  (321) headless 세션·데스크톱 앱·VS Code의 auto mode에서 함께 대기하는 background 서브에이전트 보고가 터미널처럼 한 번의 모델 호출로 처리됩니다. R009의 결과 수집 서술(위 항목)과 충돌하지 않습니다.
- CHANGELOG 원문: "Fixed one request carrying far more background agent reports than intended after Claude was stopped while several were waiting"
  (321) 여러 보고가 대기하는 중 Claude가 멈췄을 때 한 요청이 의도보다 훨씬 많은 background 에이전트 보고를 싣던 결함이 수정되었습니다. 이 결함이 R013 ecomode의 컨텍스트 압박 진단에 영향을 줬는지는 측정하지 않았습니다.

### 훅

- CHANGELOG 원문: "Fixed a large hook output pointing Claude to a file that held another hook's output from the same tool call"
  (321) 큰 훅 출력이 같은 도구 호출의 다른 훅 출력이 담긴 파일을 가리키던 결함이 수정되었습니다. 추적되는 프로젝트 settings의 PreToolUse 훅 명령은 15개로 같은 도구 호출에 여러 훅이 붙을 수 있는 구성입니다(`git show f5a68b7c:.claude/settings.json | jq '[.hooks.PreToolUse[]?.hooks[]?]|length'`). 큰 훅 출력이 실제로 발생했는지는 측정하지 않았습니다. R021 어드바이저리 모델은 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed a PreToolUse hook's `ask` being lost when another hook's `defer` finished first and could not be honored"
  (321) 한 훅의 `defer`가 먼저 끝나 지킬 수 없을 때 다른 훅의 PreToolUse `ask`가 사라지던 결함이 수정되었습니다. 이 저장소 훅 스크립트에서 `ask` 또는 `defer` 단어를 쓰는 파일은 0개입니다(`git grep -l -P '\b(ask|defer)\b' f5a68b7c -- .claude/hooks | wc -l`, 대조: `permissionDecision`은 1개 파일이며 주석 줄). 이 저장소의 훅은 어드바이저리 위주여서 영향 경로는 관측되지 않았습니다. 릴리즈 노트에서 이 항목보다 앞에 있는 "Fixed apps that embed Claude Code getting their own PreToolUse hook's `ask` reason…" 항목은 두 훅이 모두 `ask`할 때 어느 훅의 `ask` 사유가 전달되는지에 관한 수정으로, 위 `ask` 유실 수정과 같은 결함인지는 원문에 서술이 없습니다. [추론] 둘 다 PreToolUse `ask` 처리와 관련되므로 같은 측정(`ask`/`defer`를 쓰는 훅 스크립트 수)을 적용했으며, 이 관계는 원문이 아니라 항목 제목을 읽은 판단입니다.

### 컨텍스트 · 워크플로

- CHANGELOG 원문: "Changed background command notifications and TaskStop results to show Claude only the start and end of a command over 1,000 characters, which saves context"
  (321) background 명령 알림과 TaskStop 결과가 1,000자를 넘는 명령은 시작과 끝만 Claude에게 보여 컨텍스트를 아낍니다. R013의 v2.1.261+ 노트(`SHOULD-ecomode.md` 97행)는 `bashOutputMaxChars`를 기본으로 올리지 않고 독립적인 exit-code 조회를 우선하라고 하므로, 이 변경 아래에서는 중간 출력 줄에 기대는 pass/fail 판정이 더 취약해집니다 (이것은 조항과 원문을 읽은 추론입니다). 룰 변경은 필요하지 않습니다.
- CHANGELOG 원문: "Fixed Claude not being told when you stop or pause a running workflow, so it no longer says the workflow is still running"
  (321) 사용자가 실행 중인 워크플로를 멈추거나 일시정지해도 Claude가 계속 실행 중이라고 말하던 결함이 수정되었습니다. 워크플로 완료 판정은 R020 ground-truth 실측이 소유하며 이 수정은 그 원칙을 바꾸지 않습니다.

### 스킬 탐색 · 세션 시작

- CHANGELOG 원문: "Fixed project skills, commands and agents staying missing after their folder was removed and came back mid-session, such as with `git stash`, including after entering a worktree"
  (321) 세션 도중 폴더가 제거됐다가 `git stash` 등으로 돌아온 뒤에도 프로젝트 skills·commands·agents가 사라진 채 남던 결함이 수정되었습니다(worktree 진입 후 포함). R001은 `git stash`를 비파괴 대안으로 권합니다(`git grep -c -F 'git stash' f5a68b7c -- .claude/rules/MUST-safety.md` = 4줄). 이 수정은 그 권고를 바꾸지 않으며 stash 뒤 스킬 목록이 비어 보이면 구버전 증상일 수 있습니다 [가설 — 실측이 반대면 반대로 기재: 이 저장소에서 stash 뒤 스킬 누락이 관측된 적이 없습니다. 판정 기준은 `git stash` 직후 같은 세션에서 `/omcustom:lists`가 스킬을 모두 보이는지 보는 것입니다].
- CHANGELOG 원문: "Changed nested skill loading: `.claude/skills` folders inside `~/.claude/plugins` no longer load when Claude works on files there"
  (321) `~/.claude/plugins` 안의 `.claude/skills` 폴더는 Claude가 그곳의 파일을 다룰 때 더 이상 로드되지 않습니다. `CLAUDE.md`와 `.claude/rules`에서 `.claude/plugins`를 참조하는 파일은 0개입니다(`git grep -l -F '.claude/plugins' f5a68b7c -- CLAUDE.md .claude/rules | wc -l`, 대조: `~/.claude/`는 4파일). 영향 경로는 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed the git status given to Claude at session start reading as clean when git status failed; it now reads as unavailable"
  (321) 세션 시작 시 Claude에게 주어지는 git status가 실패했을 때 clean으로 읽히던 결함이 수정되어 이제 unavailable로 읽힙니다. R001·R017의 `git status` 실측 절차는 세션 시작 스냅샷에 의존하지 않으므로 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed the git status given to Claude at session start showing the first listed file as staged when its changes were not staged"
  (321) 세션 시작 git status에서 첫 파일이 staged가 아닌데도 staged로 보이던 결함이 수정되었습니다. 위 항목과 같은 이유로 룰 변경은 필요하지 않습니다.

### 기타 항목

이 릴리즈는 118개 항목이고 위에서 18개를 `CHANGELOG 원문`으로 인용했으므로 기타는 118 − 18 = 100개입니다. 기타 항목은 이슈 본문을 읽었으나 이 저장소의 룰·스킬·훅과의 접점을 항목별로 `git grep`하지 않았습니다(원격 제어·VS Code·gateway·Windows·플러그인 마켓플레이스 항목 포함, `claude -p`의 30분/10분 안내 문구·headless의 `.claude/skills` 변경 감시·`grep -r foo "$PWD/src"` 권한 프롬프트 항목은 읽었지만 인용하지 않았습니다) [가설 — 실측이 반대면 반대로 기재: 접점이 없습니다. 판정 기준은 항목의 키워드를 f5a68b7c에서 `git grep -n -i`로 검색해 히트가 없는지 보는 것입니다].

**Action items**:
- 룰 변경 후보는 R006 Tier-2 표의 `claude-fable-5-2` 행(기본 Fable 모델 서술 갱신)뿐이며 이 가이드 절의 편집 범위 밖입니다. 이 절의 서술은 기준 커밋 f5a68b7c 상태이며, R006은 같은 릴리즈(v2.0.23)에서 갱신되어 Tier-2 표에 `claude-fable-5-2` 행이 추가되고 `claude-fable-5-1`이 이전 세대로 표시되었습니다. 그 밖의 인용 항목은 룰 변경이 필요하지 않다고 판단했습니다(근거는 항목별 서술).
- 후속 실측 후보는 위 `[가설 — …]` 표기에 적었습니다. 판정 기준을 충족하는 측정이 이루어지기 전에는 결론으로 쓰지 않습니다.

## v2.1.322 (2026-11-10)

> Issue: #1952 — Claude Code v2.1.322 compatibility documentation
> Scope-ceiling check (R017): 조사 시점(2026-11-11)의 최신 릴리즈는 2.1.322입니다(`claude --version`=2.1.322 (Claude Code), `npm view @anthropic-ai/claude-code version`=2.1.322). 이 릴리즈보다 늦은 릴리즈는 관측되지 않았습니다.
> 이슈 본문의 `## What's changed` 절 불릿은 1개입니다.

- CHANGELOG 원문: "Added fast mode on Vertex in the global, us and eu regions, falling back to standard speed if Vertex refuses it"
  (322) Vertex의 global·us·eu 리전에서 빠른 모드가 추가되었고 Vertex가 거부하면 표준 속도로 되돌립니다. 이 저장소의 settings·hooks·src·package.json에서 Vertex를 참조하는 파일은 0개입니다(`git grep -l -i -F 'vertex' f5a68b7c -- .claude/settings.json .claude/hooks src package.json | wc -l`, 대조: R006에서 `Fast Mode`는 5줄). 영향 없음, 룰 변경은 필요하지 않습니다.

**Action items**: 없음.

## v2.1.323 (2026-11-12)

> Issue: #1969 — Claude Code v2.1.323 compatibility documentation
> (323) 이슈 본문 `## What's changed` 불릿과 릴리즈 본문 불릿은 294개로 완전히 일치합니다(`.claude/outputs/sessions/2026-11-14/cc-note-compare-2.1.323.md`의 비교 결과, 릴리즈 본문 계수 `gh release view v2.1.323 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` = 294). 게시 시각은 `gh release view v2.1.323 -R anthropics/claude-code --json publishedAt --jq .publishedAt` = 2026-11-12T22:12:13Z입니다.
> (323) 스코프 상한 확인: `gh release view v2.1.324 -R anthropics/claude-code`는 종료 코드 1, "release not found"였습니다(비교 결과 파일 기록). 그보다 늦은 릴리즈는 이 절에서 조사하지 않았습니다.
> (323) 이 절의 저장소 측정은 삽입 전(22f30c72) 기준이며 명령은 `git grep <pattern> 22f30c72 -- <pathspec>` 형식입니다. 22f30c72는 `git log -1 --format='%h %s' 22f30c72` = "22f30c72 Merge pull request #1967 from baekenough/release/v2.0.25"입니다. `git grep`은 HTML 주석 안도 검색하므로, 자동 주입 텍스트에 관한 주장은 주석을 제거한 텍스트로 계수했다고 따로 적었습니다.

### 컨텍스트 창

- CHANGELOG 원문: "Changed the context window assumed for a model ID that Claude Code doesn't recognize from 200K to 1M; use `/autocompact` to compact earlier, or `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` to keep 200K"
  (323) Claude Code가 인식하지 못하는 model ID에 가정하는 컨텍스트 창이 200K에서 1M으로 바뀌었고, 더 일찍 compact하려면 `/autocompact`를, 200K를 유지하려면 `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`을 씁니다. 22f30c72의 R013 가시 본문(주석 제거)에는 "미인식 model ID도 가정 컨텍스트 창 내로 유지됩니다(`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`로 복원)"를 포함한 v2.1.223 노트가 있습니다(`git show 22f30c72:.claude/rules/SHOULD-ecomode.md`를 `re.sub(r'<!--.*?-->','',…,flags=re.S)`로 주석 제거 후 `UNKNOWN_MODEL` 포함 줄 추출 — 1줄) (v2.0.26에서는 이 노트가 R013 DETAIL 주석으로 이동했습니다). 그 "가정 컨텍스트 창"의 크기가 이 릴리즈에서 1M이 되었으므로, 미인식 ID에서 R013 백분율 임계값이 가리키는 절대 토큰량은 이 변경 전보다 5배가 됩니다(200K→1M 산술). 이 저장소 에이전트가 쓰는 full ID(R006 Tier-2 표)가 CC에 인식되는지는 측정하지 않았습니다 [가설 — 인식되므로 이 변경의 영향이 없습니다. 판정 기준은 해당 ID 세션의 `/context` 창 크기 표시입니다]. v2.0.26 작업 트리(미커밋)에서 R013 가시 본문은 "임계값은 창 대비 백분율이므로 절대 토큰량은 창 크기 설정에 따라 달라집니다" 방향으로 재구성 중이며, 그 문장은 이 변경과 같은 방향입니다(작업 트리 수치는 주장하지 않습니다).
- CHANGELOG 원문: "Changed sessions on other vendors' models with a smaller window: once full, they can fail every turn until `/clear`, so set `CLAUDE_CODE_DISABLE_1M_CONTEXT=1` before they fill"
  (323) 창이 더 작은 다른 벤더 모델의 세션은 가득 차면 `/clear` 전까지 매 턴 실패할 수 있으므로 차기 전에 `CLAUDE_CODE_DISABLE_1M_CONTEXT=1`을 설정하라는 변경입니다. `CLAUDE_CODE_DISABLE_1M_CONTEXT`를 언급하는 파일은 22f30c72에서 9개입니다(`git grep -l -F CLAUDE_CODE_DISABLE_1M_CONTEXT 22f30c72 -- . | wc -l`). 이 저장소가 다른 벤더 모델로 세션을 실행하는지는 측정하지 않았습니다 [가설].

### permission mode

- CHANGELOG 원문: "Fixed `--permission-mode auto` or a settings `defaultMode: auto` starting in a mode that could allow more when auto mode was unavailable. It now starts in Manual mode, which asks first"
  (323) auto mode를 쓸 수 없을 때 `--permission-mode auto` 또는 settings `defaultMode: auto`가 더 많이 허용할 수 있는 모드로 시작하던 결함이 수정되어, 이제 먼저 묻는 Manual 모드로 시작합니다. 오늘(2026-11-14) 라이브 파일 측정에서 user scope는 `auto`, project·local은 `bypassPermissions`였습니다(`jq -r '.permissions.defaultMode // "unset"' ~/.claude/settings.json .claude/settings.json .claude/settings.local.json` = `auto` / `bypassPermissions` / `bypassPermissions`; 추적 파일은 `git show 22f30c72:.claude/settings.json | jq -r .permissions.defaultMode` = `bypassPermissions`). R010 「Universal bypassPermissions」는 이 조합(user=`auto`, project·local=`bypassPermissions`)이 `claude -p`에서 `default`로 귀결된다고 기록하므로(2.1.289 실측, 22f30c72 기준), 이 수정은 user `auto`가 실제로 유효해지는 실행(예: 실행 플래그 `--permission-mode auto`)에서만 관측될 것입니다 [가설 — 2.1.323에서 재측정하지 않았습니다. 판정 기준은 `claude -p` init `permissionMode`]. R010 「Self-Check (MUST)」 1항의 "유효 모드가 bypassPermissions가 아니면 프롬프트 발생을 전제로 계획합니다"는 이 변경과 같은 방향이며, auto 불가 시 Manual로 떨어지면 프롬프트가 발생할 수 있다는 점만 새로 생깁니다(아래 규칙 반영 판정).

### Bash 권한 검사

- CHANGELOG 원문: "Fixed a case where Bash permission checks judged an `rm` from the wrong folder and skipped the dangerous-removal prompt under bypass permissions or a Bash allow rule"
  (323) Bash 권한 검사가 `rm`을 엉뚱한 폴더 기준으로 판정해 bypass 또는 Bash allow 규칙 아래에서 위험 삭제 프롬프트를 건너뛰던 결함이 수정되었습니다. 22f30c72의 추적 settings allow 규칙 17개 중 Bash 규칙은 14개이며 그중 `Bash(rm:*)`가 있습니다(`git show 22f30c72:.claude/settings.json | jq -r '.permissions.allow[]' | grep -n -F 'Bash('` 출력 10번째 줄). 따라서 이 수정 이후에는 이 저장소에서도 위험 삭제 프롬프트가 나타날 수 있습니다 [가설 — 프롬프트 발생은 관측하지 않았습니다]. R001의 "삭제 명령이 안전 래퍼로 해석되면 래퍼를 쓰거나 보고" 규범과 R005의 지속 `cd` 금지는 이 수정과 같은 방향이며 바뀌지 않습니다.
- CHANGELOG 원문: "Fixed Bash allow rules with an attached wildcard, such as `Bash(ls*)`, skipping the permission prompt in some cases; a rule that names a variable, such as `Bash(NODE_ENV*)`, now asks"
  (323) `Bash(ls*)`처럼 와일드카드를 붙여 쓴 allow 규칙이 일부 경우 프롬프트를 건너뛰던 결함이 수정되었고 `Bash(NODE_ENV*)`처럼 변수를 지명한 규칙은 이제 묻습니다. 추적 settings의 Bash allow 규칙은 모두 `:*` 접미 형태입니다(관측한 범위: python `re.match(r'^Bash\([^ :)]*\*', r)` 적중 0개 / 항목 17개, 대조: `r.endswith(':*)')` 14개). 이 형태가 "attached wildcard"에 해당하는지는 원문에 정의가 없습니다 [가설 — 해당하지 않습니다]. 사용자·managed settings는 보지 않았습니다.
- CHANGELOG 원문: "Added a start-up warning for Bash allow rules with a `*` in a variable's value, such as `Bash(PORT=* npm run dev)`"
  (323) 변수 값에 `*`가 든 Bash allow 규칙에 시작 경고가 추가되었습니다. 추적 settings에서 `Bash(<이름>=` 형태 규칙은 관측한 범위(python `re.match(r'^Bash\([A-Za-z_]+=', r)` 적중 0개 / 항목 17개, 대조: 같은 목록의 `Bash(` 시작 규칙 14개)에서 적중하지 않았습니다.
- CHANGELOG 원문: "Fixed Bash deny and ask rules missing some commands run through `sudo`, `env` and similar wrappers"
  (323) `sudo`·`env` 같은 래퍼로 실행한 일부 명령을 Bash deny·ask 규칙이 놓치던 결함이 수정되었습니다. 추적 settings는 deny·ask 규칙 개수가 0·0입니다(`git show 22f30c72:.claude/settings.json | jq -c '[(.permissions.deny|length),(.permissions.ask|length)]'`, null 길이는 0). 추적 설정 기준으로 영향 규칙이 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed Bash allow rules written with combined `sudo` flags skipping the permission prompt in some cases"
  (323) 결합된 `sudo` 플래그로 쓴 Bash allow 규칙이 일부 경우 프롬프트를 건너뛰던 결함이 수정되었습니다. 추적 allow 규칙에서 `sudo` 문자열 적중은 0개입니다(`… | jq -r '.permissions.allow[]?' | grep -c -i 'sudo'` = 0, 대조: 같은 목록 Bash 규칙 14개). R001은 `sudo`를 금지 명령으로 둡니다.
- CHANGELOG 원문: "Fixed Bash permission prompts offering "don't ask again" for commands that write to sensitive paths such as `.git` or `.claude`, where the saved rule did not stop the next prompt"
  (323) `.git`·`.claude` 같은 민감 경로에 쓰는 명령에 저장해도 효과가 없는 "don't ask again"을 제안하던 결함이 수정되었습니다. 추적 settings에는 `Edit(.claude/**)`·`Edit(templates/.claude/**)`·`Edit(.claude/outputs/**)` 세 Edit 규칙이 있습니다(`… | jq -r '.permissions.allow[]'`에서 `Bash(`로 시작하지 않는 항목, python 필터 출력). R015 「Advisory 한계」의 "allow 규칙으로는 safety-classifier 차단이 해소되지 않습니다"와 같은 계열의 사실이며, 저장 규칙이 다음 프롬프트를 막지 못하는 경로가 있다는 점은 R002 Sensitive Path 서술(22f30c72 기준, `bypassPermissions`에서 프롬프트 없음)의 범위 밖입니다 [가설 — bypass 밖 세션에서 `.claude` 쓰기 Bash 명령이 저장 규칙과 무관하게 매번 묻는지는 관측하지 않았습니다].
- CHANGELOG 원문: "Changed "don't ask again" so an allow rule that looks like it holds a secret, or would be saved to a `settings.local.json` that git tracks, lasts for the session only and isn't saved"
  (323) 비밀값처럼 보이거나 git이 추적하는 `settings.local.json`에 저장될 allow 규칙은 세션 동안만 유지되고 저장되지 않습니다. 이 저장소의 `.claude/settings.local.json`은 추적되지 않고 무시 대상입니다(`git ls-files --error-unmatch .claude/settings.local.json` → "did not match any file(s) known to git", `git check-ignore -v --no-index .claude/settings.local.json` → `.gitignore:40:.claude/*`). 추적 파일 조건의 영향은 관측되지 않았습니다.
- CHANGELOG 원문: "Improved Bash permission checks: some commands that could run differently from how they were checked now ask for permission"
  (323) 검사한 방식과 다르게 실행될 수 있는 일부 명령이 이제 권한을 묻습니다. 어떤 명령이 해당하는지는 원문에 없으므로, 무인 실행에서 새 프롬프트가 생길 수 있다는 점만 R010 Self-Check 1(유효 모드 실측) 범위에서 유의합니다 [가설].

### 훅

- CHANGELOG 원문: "Changed what happens when a tool's permission check fails with an error after a `PreToolUse` hook returned "allow": Claude Code now decides the call as if no hook had answered"
  (323) `PreToolUse` 훅이 "allow"를 반환한 뒤 도구 권한 검사가 오류로 실패하면 이제 훅이 답하지 않은 것처럼 판정합니다. 22f30c72의 `.claude/hooks`에서 `permissionDecision` 적중은 `bash-cd-advisor.sh:30`의 주석 1줄입니다(`git grep -n -F permissionDecision 22f30c72 -- .claude/hooks`, 그 줄은 "permissionDecision/decision 필드를 출력하지 않고"). v2.0.26 작업 트리(미커밋)의 새 PreToolUse 훅 `context-pack-injector.sh`(untracked)의 적중도 주석 1줄("`permissionDecision`/`decision` 필드를 내지 않고", `grep -n -F permissionDecision .claude/hooks/scripts/context-pack-injector.sh`)입니다. 관측한 범위에서 "allow"를 반환하는 훅 코드가 적중하지 않았으므로 영향 경로는 관측되지 않았습니다 [가설 — `"allow"` 문자열 직접 출력은 별도로 계수하지 않았습니다].
- CHANGELOG 원문: "Changed what happens when a tool's permission check fails on input that a `PermissionRequest` hook rewrote: Claude Code now asks again, or refuses the call where nobody can answer"
  (323) `PermissionRequest` 훅이 다시 쓴 입력에서 권한 검사가 실패하면 다시 묻거나, 답할 사람이 없으면 호출을 거부합니다. 추적 settings의 훅 이벤트 키 16종에 `PermissionRequest`는 없습니다(`git show 22f30c72:.claude/settings.json | jq -c '.hooks|keys'` 계열 출력 — PreToolUse·SessionStart·UserPromptSubmit·SubagentStart·SubagentStop·CwdChanged·FileChanged·Notification·TeammateIdle·TaskCreated·TaskCompleted·PreCompact·PostCompact·PostToolUse·Stop·PostToolUseFailure). 영향 경로는 관측되지 않았습니다.
- CHANGELOG 원문: "Fixed `PreCompact`, `PostCompact` and post-compaction `SessionStart` hooks not receiving `agent_id` and `agent_type` when a subagent compacts"
  (323) 서브에이전트가 compact할 때 `PreCompact`·`PostCompact`·compaction 후 `SessionStart` 훅이 `agent_id`·`agent_type`을 받지 못하던 결함이 수정되었습니다. v2.0.51 이전의 추적 settings에서(PostCompact 훅은 v2.0.51에서 제거) 이 이벤트의 훅은 PreCompact 1개(`task-state-precompact.sh`), PostCompact 1개, SessionStart 7개입니다(`jq -c '.hooks|to_entries|map({(.key):([.value[]?.hooks[]?]|length)})|add'`). `agent_id`를 언급하는 훅 스크립트는 4개이며(`git grep -l -F agent_id 22f30c72 -- .claude/hooks` — r007-r008-drift-advisor·session-env-check·subagent-failure-advisor·task-outcome-recorder), compaction 재주입 경로인 `claude-md-reinject.sh`와 `task-state-precompact.sh`는 `agent_id|agent_type` 적중 0줄입니다(`git grep -n -E 'agent_id|agent_type' 22f30c72 -- <두 파일> | wc -l` = 0, 대조: 같은 두 파일 `subagent_type` 0줄). `session-env-check.sh`의 적중은 stdin 형상 주석(48행)입니다. R021의 서브에이전트 침묵 규약(`agent_id` 존재 시 exit 0, 22f30c72 기준)은 compaction 경로 훅에 배선되어 있지 않으므로, 이 수정으로 서브에이전트 compaction 시 `claude-md-reinject.sh`가 메인과 같은 재주입을 하는지가 바뀌지는 않습니다 [가설 — 서브에이전트 compaction 실행은 관측하지 않았습니다].

### 서브에이전트 · safeguards

- CHANGELOG 원문: "Changed what Claude is told after safeguards stop a forked skill or a workflow agent: retry with a narrower prompt or tell you, instead of doing the work itself"
  (323) safeguards가 forked skill이나 workflow agent를 멈춘 뒤 Claude가 받는 안내가 "직접 작업" 대신 "더 좁은 프롬프트로 재시도하거나 사용자에게 알림"으로 바뀌었습니다. 이 방향은 R010 「Subagent Scope-Creep STOP Protocol」("redesign the task with a narrower, pre-decomposed scope", `git grep -n -F 'trips the safety classifier' 22f30c72 -- .claude/rules/MUST-orchestrator-coordination.md` → 262행)과 같고, 오케스트레이터 직접 실행 금지(R010 Core Rule)와도 같은 방향입니다. `context: fork` frontmatter 스킬은 10개입니다(`git grep -l -P '^context:\s*fork' 22f30c72 -- ':(glob).claude/skills/*/SKILL.md' | wc -l`). 룰 변경은 필요하지 않다고 판단했습니다.
- CHANGELOG 원문: "Fixed Claude being told that automatic model switching is off when safeguards stopped a subagent whose model had no other model to switch to"
  (323) 전환할 다른 모델이 없는 서브에이전트를 safeguards가 멈췄을 때 자동 모델 전환이 꺼져 있다고 잘못 안내하던 결함이 수정되었습니다. 이 저장소 세션에서 이 안내가 나타났는지는 측정하지 않았습니다(not observed). 원인 진단 시 그 안내를 설정 사실로 받아들이지 않는다는 R020 「원인 분석도 완료 보고와 같은 등급의 검증 대상」과 같은 방향입니다.

### Agent Teams · 세션 간 메시지

- CHANGELOG 원문: "Changed split-pane agent teammates to check that requests come from their team lead: one that outlives its lead has its asks refused, and plan approvals must be re-sent after `/clear` or `/resume`"
  (323) split-pane teammate가 요청이 team lead에게서 왔는지 확인하며, lead보다 오래 남은 teammate의 요청은 거부되고 `/clear`·`/resume` 뒤에는 plan 승인을 다시 보내야 합니다. R018은 `TeamCreate` 부재로 이 환경에서 휴면이지만 이름 붙인 `Agent` 스폰이 암묵 팀의 teammate가 된다고 기록하므로(R018 Detection 표), 세션 종료 시 teammate 정리 규약(메모리 `feedback_session_end_teammate_cleanup`)의 중요성은 이 변경으로 줄지 않습니다 [가설 — split-pane 실행은 관측하지 않았습니다].
- CHANGELOG 원문: "Changed how many messages each of your sessions on the same machine can send the others without a prompt from you, from about 20 to 100,000"
  (323) 같은 머신의 세션들이 사용자 프롬프트 없이 서로 보낼 수 있는 메시지 수가 약 20에서 100,000으로 늘었습니다. R018 「Scope」는 세션 간 전달 성공이 승인 채널도 완료 증거도 아니라고 하며, 그 서술은 이 상한 변경과 무관하게 유지됩니다. 세션 간 메시지 상한이 사실상 사라지므로 자동 루프 간 무한 핑퐁을 막는 플랫폼 측 멈춤이 약해집니다 [가설].

### 플러그인 · 상태줄 설정

- CHANGELOG 원문: "Added `engines["claude-code"]` to `plugin.json`: plugins outside their stated Claude Code version range are not installed, updated or loaded, and install and update pick the newest version that fits"
  (323) `plugin.json`에 `engines["claude-code"]`가 추가되어 명시 범위 밖의 플러그인은 설치·갱신·로드되지 않습니다. 22f30c72 트리에서 `plugin.json` 파일과 `.claude-plugin/` 경로는 적중하지 않았습니다(`git ls-tree -r --name-only 22f30c72 | grep -E '(^|/)plugin\.json$|marketplace\.json$'` 출력 없음, `grep -c -E '(^|/)\.claude-plugin/'` = 0; 대조: `plugin.json` 문자열은 가이드 2파일에만 적중). `engines` 적중 6파일은 `package.json`의 npm engines와 스크립트·스킬 본문입니다(`git grep -l -F engines 22f30c72 -- .`). 이 저장소가 배포하는 것은 플러그인이 아니라 npm 패키지이므로 영향은 관측되지 않았습니다.
- CHANGELOG 원문: "Added type checking of a plugin's TypeScript hooks module to `claude plugin validate`; each finding is a warning, and `--strict` fails on it"
  (323) `claude plugin validate`가 플러그인 TypeScript hooks 모듈을 타입 검사하며 발견은 경고이고 `--strict`에서 실패합니다. R017은 스킬 추가·수정 후 `claude plugin validate`를 개수 대조와 함께 실행하라고 하지만(`.claude/rules/MUST-sync-verification.md`), 이 저장소 훅은 셸 스크립트이고 플러그인 매니페스트가 위 측정에서 적중하지 않았으므로 이 타입 검사가 적용될 표면은 관측되지 않았습니다.
- CHANGELOG 원문: "Deprecated a plugin's `agent` setting: it still applies, and now warns at startup, in `claude plugin list` and in `claude plugin validate`"
  (323) 플러그인 `agent` 설정이 deprecated되어 여전히 적용되지만 시작 시·`claude plugin list`·`claude plugin validate`에서 경고합니다. 위 측정대로 22f30c72에 플러그인 매니페스트가 적중하지 않아 영향 조건이 관측되지 않았습니다.
- CHANGELOG 원문: "Removed the `subagentStatusLine` setting: subagent rows always use the default look, and settings files that still hold the key load as before"
  (323) `subagentStatusLine` 설정이 제거되었습니다. 22f30c72에서 `subagentStatusLine` 적중은 가이드 2파일(`guides/`·`templates/guides/`의 15-version-compatibility.md, 2.1.293 노트)뿐입니다(`git grep -l -F subagentStatusLine 22f30c72 -- .` = 2, 대조: `-i` 2). 이 저장소 상태줄은 `statusLine` 키입니다(`git show 22f30c72:.claude/settings.json | jq -c '.statusLine|keys'`). R012 영향은 관측되지 않았습니다.

### 세션 저장 · 정리

- CHANGELOG 원문: "Fixed long tool results staying on disk after a session run with `--no-session-persistence`; they are now removed on normal exit, Ctrl+C or SIGTERM"
  (323) `--no-session-persistence`로 실행한 세션의 긴 도구 결과가 디스크에 남던 결함이 수정되어 정상 종료·Ctrl+C·SIGTERM 시 삭제됩니다. 이 세션(2026-11-14, CC 2.1.325 환경)의 오케스트레이터 프로브는 `--no-session-persistence`에서도 서브에이전트 메타가 `~/.claude/projects` 아래 남는 것을 관측했습니다(오케스트레이터 전달 관측이며 이 writer가 재현하지 않았습니다). 원문은 "long tool results"만 다루므로, 그 관측이 이 수정의 범위 밖인지, 별개 결함인지는 [가설]입니다 — 판정 기준은 같은 프로브에서 남은 파일이 도구 결과 파일인지 서브에이전트 메타 파일인지 구분하는 것입니다.
- CHANGELOG 원문: "Fixed temporary files of a session that had changed directory being left behind when the session expired under `cleanupPeriodDays`"
  (323) 디렉터리를 바꾼 세션의 임시 파일이 `cleanupPeriodDays` 만료 시 남던 결함이 수정되었습니다. `cleanupPeriodDays`는 22f30c72에서 R011(`.claude/rules/SHOULD-memory-integration.md`)과 그 템플릿 미러·가이드·위키 등 6파일에 적중합니다(`git grep -l -F cleanupPeriodDays 22f30c72 -- .`). R005의 지속 `cd` 금지(#1778)는 이 수정과 같은 방향이며 바뀌지 않습니다.

### sandbox

- CHANGELOG 원문: "Fixed a case where the Bash sandbox could switch off during a session"
  (323) Bash sandbox가 세션 도중 꺼질 수 있던 결함이 수정되었습니다. 추적 settings의 `sandbox` 키는 `null`입니다(`git show 22f30c72:.claude/settings.json | jq -r '.sandbox|type'` = null). 사용자·managed settings는 보지 않았으므로 이 저장소 세션의 sandbox 사용 여부는 [가설]입니다.
- CHANGELOG 원문: "Changed the sandbox on macOS and Linux: `git worktree add`, `move` and `remove` now fail read-only, as do commits in a worktree the session wasn't started in or given, even one inside the project"
  (323) macOS·Linux sandbox에서 `git worktree add`·`move`·`remove`와 세션이 시작되지 않았거나 받지 않은 worktree의 커밋이 read-only로 실패합니다. 위 측정대로 추적 settings에서 sandbox가 설정되지 않았으므로 영향은 sandbox를 켠 실행에 한정됩니다 [가설]. sandbox를 켠 환경에서 mgr-gitnerd의 worktree 작업이 실패하면 R010 「품질 게이트 우회 금지」·R001 원칙대로 우회하지 않고 보고합니다.

### MCP · 도구 검색

- CHANGELOG 원문: "Changed project (`.mcp.json`) MCP server approvals to match the server's exact name; an approval entry written in another spelling now asks again"
  (323) 프로젝트 `.mcp.json` MCP 서버 승인이 서버의 정확한 이름과 맞아야 하며 다른 표기의 승인 항목은 다시 묻습니다. 22f30c72의 `.mcp.json`은 추적되며 서버 키는 `["eraser"]`입니다(`git show 22f30c72:.mcp.json | jq -c '.mcpServers|keys'`). 사용자 측 승인 항목의 표기는 측정하지 않았으므로 재승인 프롬프트 발생 여부는 [가설]입니다.
- CHANGELOG 원문: "Improved `ToolSearch` to say when a tool Claude searched for by its short name is already available, instead of only reporting no match"
  (323) `ToolSearch`가 짧은 이름으로 찾은 도구가 이미 사용 가능하면 그렇다고 알려 줍니다. R018 「멤버 도구 부재 시 대체 규약」은 `SendMessage` 부재를 전제하지 말고 `ToolSearch`로 먼저 로드를 시도하라고 하며, 이 개선은 그 절차에서 "no match"를 부재로 오판할 여지를 줄이는 같은 방향의 변경입니다. 룰 변경은 필요하지 않다고 판단했습니다.

### 기타 항목

(323) 그 밖의 266건은 이 저장소 구성과 무관하다고 판단했습니다(계수 구간: 릴리즈 본문 `- ` 줄 전체 294개; 계수 명령: 이 절의 `CHANGELOG 원문` 인용 28개를 한 줄 1인용 파일로 모아 `python3 -c` 차집합 — 294 − 28 = 266). 기타 항목(원격 제어·VS Code·Claude Code on the web·Claude Tag·OpenTelemetry·Windows·로그인·mods 항목 포함)은 본문을 읽었으나 항목별로 `git grep`하지 않았습니다 [가설 — 실측이 반대면 반대로 기재: 접점이 없습니다. 판정 기준은 항목의 키워드를 22f30c72에서 `git grep -n -i`로 검색해 히트가 없는지 보는 것입니다].

### 규칙 반영 판정

- (323) R010 「Universal bypassPermissions」 Self-Check 1: 규칙 변경 없음. 현행 문장이 이미 "유효 모드가 bypassPermissions가 아니면 프롬프트 발생을 전제로 계획합니다"를 요구하므로, auto를 쓸 수 없을 때 Manual로 시작하는 경우도 포함됩니다.
- (323) R013: 규칙 변경 없음. R013 「Context Budget Management」 가시 문장이 이미 일반형("창 크기 설정에 따라 달라집니다 — 창 크기를 먼저 확인")입니다. 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책).

**Action items**: (323) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않습니다. 그 밖의 인용 항목은 룰 변경이 필요하지 않다고 판단했습니다(근거는 항목별 서술).

## v2.1.325 (2026-11-13)

> Issue: #1973 — Claude Code v2.1.325 compatibility documentation
> (325) 이 절의 저장소 측정은 삽입 전(22f30c72, `22f30c72 Merge pull request #1967 from baekenough/release/v2.0.25`) 기준이며 명령은 `git grep <pattern> 22f30c72 -- <pathspec>` 형식입니다. (325)
> (325) v2.1.324는 릴리즈가 없습니다(`gh release view v2.1.324 -R anthropics/claude-code` rc 1). (325)
> (325) 이슈 #1973은 이 절을 작성한 뒤인 2026-11-14T14:10:05Z에 생성되었습니다(`gh issue view 1973 --json createdAt --jq .createdAt`; 이 절을 넣은 커밋의 시각은 `git log -1 --format=%cI 0e030500` = 2026-11-14T19:03:02+09:00). (325)
> (325) 이슈의 `## What's changed` 항목과 릴리즈 항목은 139건 = 139건으로 일치합니다(`.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.325.md`, 릴리즈 측은 `command grep -c '^- ' .claude/outputs/sessions/2026-11-23/cc-release-body-2.1.325.md` 재계수). (325)

### 예약 실행·/loop와 권한 흐름

- CHANGELOG 원문: "Changed scheduled tasks and `/loop` to ask before running a skill that declares `allowed-tools` or hooks; add `Skill(name)` to `permissions.allow` to run it unattended"
  (325) 예약 작업과 `/loop`가 `allowed-tools` 또는 hooks를 선언한 skill을 실행하기 전에 확인을 요구하며, 무인 실행하려면 `Skill(name)`을 `permissions.allow`에 추가해야 합니다. 저장소 측정(`.claude/skills/*/SKILL.md` 프론트매터 정규식 `^allowed-tools:`·`^hooks:`, 삽입 전(22f30c72) `git ls-tree`+`git show` python 파싱): SKILL.md 114개 중 `allowed-tools` 보유 2개(`diagram-design`, `profile`), `hooks` 보유 0개입니다. 대조: 대소문자 무시·`allowed_tools`/`allowed tools` 변형 정규식에서도 같은 2개와 0개였습니다. `/fsd`가 `/loop`을 쓰는 경로(`git grep -n -P '/loop|allowed-tools' 22f30c72 -- .claude/skills/fsd/SKILL.md`)는 `/loop "/pipeline auto-dev -> /homework"` 형태이며, 위 2개 목록에 `fsd`·`pipeline`·`homework`가 포함되지 않았으므로 이 변경으로 `/fsd` 경로가 새 확인을 받을 가능성은 관측한 범위(위 프론트매터 파싱)에서는 낮습니다. 다만 서브 스킬이 호출 시 로드하는 스킬의 프론트매터는 이 측정에 포함되지 않았습니다 [가설]. (325)
- CHANGELOG 원문: "Changed "Always allow" in Desktop, IDE and SDK hosts: a rule alone is offered only when saving it would allow that command again, so a scheduled task that relied on one can now wait for you"
  (325) Desktop·IDE·SDK 호스트의 "Always allow"가 규칙 저장으로 같은 명령이 다시 허용될 때만 규칙 단독으로 제시되어, 이에 의존하던 예약 작업이 사용자 입력을 기다릴 수 있습니다. 저장소 영향은 측정하지 않았습니다 [가설: 이 저장소의 `/fsd`는 `claude -p`·인라인 실행 경로가 주이므로 호스트 UI 변경의 직접 영향은 작습니다]. (325)
- CHANGELOG 원문: "Fixed a slash command's `allowed-tools` grants applying to background agents woken during or after its turn"
  (325) 슬래시 명령의 `allowed-tools` 허용이 그 턴 중 또는 이후에 깨어난 백그라운드 에이전트에 적용되던 결함이 수정되었습니다. `allowed-tools` 보유 skill은 위 측정(22f30c72 기준)의 2개(`diagram-design`, `profile`)였으며, 이 저장소에서 해당 skill이 백그라운드 에이전트를 깨우는 경로는 측정하지 않았습니다 [가설: 영향 경로 없음]. (325)

### 컨텍스트 창 (R013)

- CHANGELOG 원문: "Changed `CLAUDE_CODE_MAX_CONTEXT_TOKENS` to also set the context window of unrecognized model IDs that start with `claude-`, such as a gateway's `claude-sonnet-latest`"
  (325) `CLAUDE_CODE_MAX_CONTEXT_TOKENS`가 `claude-`로 시작하는 미인식 모델 ID(예: 게이트웨이의 `claude-sonnet-latest`)의 컨텍스트 창도 설정합니다. 측정: `git grep -c -i -P 'max[_ -]?context[_ -]?tokens' 22f30c72 -- .`는 일치 파일 0개였습니다(대소문자 무시, 구분자 변형 포함). 따라서 이 저장소 본문은 이 환경 변수를 아직 다루지 않습니다. R013의 임계값은 창 대비 백분율이며 `git grep -n -F '창 대비' 22f30c72 -- .claude/rules/SHOULD-ecomode.md`는 91행(v2.1.223+ 노트) 1건에서 적중했습니다. 그 노트는 `CLAUDE_CODE_DISABLE_1M_CONTEXT`와 `CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT`만 다루므로, 창 크기를 정하는 환경 변수 목록에 이 변수를 더하는 1줄 반영 후보였으나 현행 가시 문장이 일반형이므로 반영하지 않습니다(아래 규칙 반영 판정). 이번 릴리즈의 v2.0.26 작업 트리(미커밋)에서 R013 본문이 재구성 중이므로 최종 문안은 그 상태를 읽고 정해야 합니다. (325)

### 스킬·플러그인 로딩

- CHANGELOG 원문: "Changed nested skill loading: `.claude/skills` folders in `--plugin-dir` plugins no longer load from a session started above them; start Claude Code in the plugin folder instead"
  (325) `--plugin-dir` 플러그인의 `.claude/skills`는 그 위 디렉토리에서 시작한 세션에서는 더 이상 로드되지 않으며 플러그인 폴더에서 시작해야 합니다. 측정: `git grep -c -i -F 'plugin-dir' 22f30c72 -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `guides/claude-code/15-version-compatibility.md`와 `templates/guides/claude-code/15-version-compatibility.md`에서만 각 2건(버전 노트 언급)이고, 관측한 범위(위 pathspec)에서 `.claude/`·`src/`·`templates/.claude`의 실행 경로에는 일치가 없었습니다. 따라서 이 저장소 자체의 skill 로딩은 `--plugin-dir`에 의존하지 않는 것으로 관측했습니다. (325)

### worktree·sandbox

- CHANGELOG 원문: "Changed EnterWorktree to refuse a `WorktreeCreate` hook path that goes through a symlink inside the project; have the hook print the real path"
  (325) `EnterWorktree`가 프로젝트 내부 symlink를 거치는 `WorktreeCreate` 훅 경로를 거부합니다(훅이 실제 경로를 출력해야 함). 측정: `git grep -c -F 'WorktreeCreate' 22f30c72 -- .claude/hooks/hooks.json .claude/settings.json`은 일치 파일이 없었고, `.claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'` 범위에서는 `.claude/rules/MUST-agent-design.md` 2건, 그 templates 사본 2건, 가이드 15번 문서와 그 templates 사본 각 4건에서 적중했습니다(모두 문서 서술). 관측한 범위(위 pathspec)에서 이 저장소는 `WorktreeCreate` 훅 스크립트를 배선하지 않았습니다. (325)
- CHANGELOG 원문: "Changed worktree isolation: an isolated worktree session or agent is now refused `git bisect run`, `git maintenance register|start` and `scalar`'s set-up commands, and is told what still works"
  (325) 격리 worktree 세션·에이전트에서 `git bisect run`, `git maintenance register|start`, `scalar` 설정 명령이 거부됩니다. 측정: `git grep -c -i -P 'git\s+bisect' 22f30c72 -- .`는 일치 파일 0개였습니다(대조: 위 python/`-P` 계수, 공백 변형 `\s+` 포함). (325)
- CHANGELOG 원문: "Changed the sandbox to refuse sandboxed writes to `.claude` settings, skills, agents, commands and hooks in added directories, as it does in the launch folder"
  (325) sandbox가 추가 디렉토리(added directories)의 `.claude` settings·skills·agents·commands·hooks 쓰기를 시작 폴더와 같이 거부합니다. 이 저장소의 에이전트·스킬 작업 대부분은 시작 폴더 안 `.claude/`를 대상으로 하므로 직접 영향은 관측하지 않았으나, `--add-dir`로 추가한 외부 프로젝트의 `.claude/`를 편집하는 위임은 sandbox 사용 시 거부될 수 있습니다 [가설]. `--add-dir` 언급은 `git grep -c -F -e '--add-dir' 22f30c72 -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`에서 4개 파일, 6건이었습니다. (325)
- CHANGELOG 원문: "Changed sandboxed Bash commands to follow the normal permission flow by default; set `sandbox.autoAllowBashIfSandboxed: true` to keep running them without prompts"
  (325) sandbox된 Bash 명령이 기본값에서 일반 권한 흐름을 따르며, 프롬프트 없이 실행하려면 `sandbox.autoAllowBashIfSandboxed: true`를 설정해야 합니다. 측정: `.claude/settings.json`(삽입 전(22f30c72) `git show` + python JSON 파싱)의 `sandbox` 키는 None이었고, `git grep -c -i -P 'auto[_ -]?allow[_ -]?bash' 22f30c72 -- .`는 일치 파일 0개였습니다. 따라서 이 저장소 설정은 sandbox를 켜지 않은 것으로 관측했으며(관측한 범위: 프로젝트 `.claude/settings.json`; 사용자·managed 설정은 측정하지 않음) 영향은 사용자·managed 설정에 sandbox를 켠 환경에 한정됩니다 [가설]. (325)
- CHANGELOG 원문: "Changed read-only git commands to ask first in a repository that isn't the project's or one you trusted; name it with `--add-dir`, not the `additionalDirectories` setting, to run them without prompts"
  (325) 프로젝트가 아니거나 신뢰하지 않은 저장소에서 읽기 전용 git 명령이 먼저 확인을 요구하며, 프롬프트 없이 실행하려면 `additionalDirectories` 설정이 아니라 `--add-dir`로 지정해야 합니다. 측정: `git grep -c -i -P 'additional[_ -]?directories' 22f30c72 -- .`는 일치 파일 0개였습니다. 외부 저장소를 읽는 위임이 새 확인을 받을 수 있습니다 [가설]. (325)
- CHANGELOG 원문: "Changed `-p` and SDK runs in a worktree or submodule mounted into a container to apply `.claude/settings.local.json` allow rules only once the folder is trusted"
  (325) 컨테이너에 마운트된 worktree·submodule의 `-p`·SDK 실행은 폴더가 신뢰된 뒤에야 `.claude/settings.local.json` allow 규칙을 적용합니다. 측정: 삽입 전(22f30c72)에서 `git ls-tree 22f30c72 .claude/settings.local.json`은 출력이 없었으므로 이 파일은 추적되지 않습니다(관측한 범위: 위 명령). 무인 `claude -p` 실행이 이 파일의 allow에 의존하는 경우는 R010 「Universal bypassPermissions」 Self-Check 1의 실측 절차로 확인해야 합니다 [가설]. (325)

### deny/ask 규칙 적용 범위 수정

- CHANGELOG 원문: "Fixed relative deny and ask permission rules (e.g. `Read(./.env)`) no longer covering the project after a `cd`; they now also apply in added directories"
  (325) 상대 경로 deny/ask 규칙이 `cd` 후 프로젝트를 덮지 못하던 결함이 수정되었고 추가 디렉토리에도 적용됩니다. 측정: `.claude/settings.json`(삽입 전(22f30c72))의 `permissions` 키는 `allow`(17개 항목)와 `defaultMode`(와 주석 키 `_comment_defaultMode`)뿐이며 `deny`·`ask`는 None이었습니다(관측한 범위: 위 python JSON 파싱, `.claude/settings.local.json`은 추적되지 않음). 따라서 이 저장소에서 이 수정으로 달라지는 프로젝트 deny/ask 규칙은 관측하지 않았습니다. 이 저장소의 Bash `cd` 지속 금지 규칙(R005 #1778)은 이 수정과 별개 사안입니다. (325)
- CHANGELOG 원문: "Fixed some deny and ask rules not applying to certain Bash commands"
  (325) 일부 Bash 명령에 deny/ask 규칙이 적용되지 않던 결함이 수정되었습니다. 위 측정대로 프로젝트 `deny`·`ask`는 None이므로 프로젝트 설정 경로의 영향은 관측하지 않았고, 사용자·managed 설정은 측정하지 않았습니다. (325)
- CHANGELOG 원문: "Fixed a gap in Bash permission checks where some compound commands could run without asking; these now ask for permission"
  (325) 일부 복합 명령이 확인 없이 실행되던 Bash 권한 검사 틈이 수정되어 이제 확인을 요구합니다. `&&`·`;`·파이프를 쓰는 위임 명령이 새 확인을 받을 수 있으므로 무인 실행의 프롬프트 증가 가능성을 [가설]로 둡니다. (325)
- CHANGELOG 원문: "Fixed a case where a Bash allow rule could run a different program than the one it names"
  (325) Bash allow 규칙이 이름과 다른 프로그램을 실행할 수 있던 경우가 수정되었습니다. 프로젝트 `allow`는 17개 항목이며(위 python JSON 파싱), 개별 항목과의 상호작용은 측정하지 않았습니다 [가설]. (325)
- CHANGELOG 원문: "Fixed a case where a committed `.claude/settings.local.json` could be treated as the user's own when Claude Code was started in certain subfolders of a repository"
  (325) 커밋된 `.claude/settings.local.json`이 저장소의 일부 하위 폴더에서 시작할 때 사용자 소유로 취급될 수 있던 결함이 수정되었습니다. 삽입 전(22f30c72)에서 이 파일은 추적되지 않으므로(`git ls-tree 22f30c72 .claude/settings.local.json` 출력 없음) 직접 영향은 관측하지 않았습니다. (325)
- CHANGELOG 원문: "Fixed deny and ask permission rules starting with `mcp__plugin_*_` missing a plugin's MCP server or tool spelled in another letter case"
  (325) `mcp__plugin_*_`로 시작하는 deny/ask 규칙이 다른 대소문자로 표기된 플러그인 MCP 서버·도구를 놓치던 결함이 수정되었습니다. 프로젝트 `deny`·`ask`가 None이므로 영향은 관측하지 않았습니다. (325)

### scratchpad 지시

- CHANGELOG 원문: "Changed Claude's instructions to keep files you'll want out of its temporary scratchpad folder, which can be cleared"
  (325) Claude의 지시가 보존하려는 파일을 비워질 수 있는 임시 scratchpad 폴더 밖에 두도록 바뀌었습니다. 측정: `git grep -c -i -F 'scratchpad' 22f30c72 -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 9개 파일, 26건이며, 적중에는 `.claude/rules/MUST-agent-design.md` 451행(산출물은 `.claude/outputs/sessions/…`에 저장)과 `.claude/skills/pipeline/workflows/auto-dev.yaml`(scratchpad 경로를 하드코딩하지 말고 고유 경로 사용)이 있습니다. 삽입 전(22f30c72) 기준 이 저장소의 임시 파일 지침은 scratchpad를 쓰되 보존 산출물은 별도 경로에 두는 방향과 충돌하지 않는 것으로 관측했으나, 위임서의 "scratchpad에 두십시오" 지시가 보존 대상 파일에까지 적용되는 경우는 측정하지 않았습니다 [가설]. (325)

### 서브에이전트

- CHANGELOG 원문: "Fixed subagents with their own model being moved to the plan-mode model when the model setting is `opusplan` or `haiku`"
  (325) 자체 모델을 가진 서브에이전트가 모델 설정이 `opusplan` 또는 `haiku`일 때 plan-mode 모델로 옮겨지던 결함이 수정되었습니다. R006 Tier 1에 `opusplan`·`haiku`가 별칭으로 정의되어 있어 에이전트 프론트매터 `model:`의 실행 모델 해석과 관련되나, 본 저장소 측정은 하지 않았습니다 [가설]. (325)
- CHANGELOG 원문: "Improved subagents cut off at the output token limit: they are now asked for the whole answer again, more briefly, instead of returning only its end"
  (325) 출력 토큰 한도에서 잘린 서브에이전트에게 전체 답을 더 간결하게 다시 요청합니다. R020 「maxTurns 절단 실증」의 turn 한도 절단과 다른 축(출력 토큰)이므로, 절단 진단 시 두 축을 구분해야 합니다 [가설: 이 저장소 위임의 절단 사례 중 출력 토큰 한도 비율은 측정하지 않음]. (325)
- CHANGELOG 원문: "Fixed a session sometimes going back to an earlier permission mode after a subagent's plan was approved"
  (325) 서브에이전트의 plan이 승인된 뒤 세션이 이전 permission mode로 되돌아가던 결함이 수정되었습니다. R010 「Universal bypassPermissions」 Self-Check의 유효 모드 실측은 그대로 유지합니다. (325)

### 기타 항목

- 이 릴리즈 본문의 `- ` 줄 전체는 139건이며(계수 구간: `gh release view v2.1.325 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 항목은 21건이므로 그 밖의 항목은 118건입니다(139 - 21 = 118). 나머지는 보안·인증(OAuth, 아티팩트, 클라우드), VS Code·Desktop·Windows·Linux 표시·UI, MCP 연결 안정화, OpenTelemetry, 플러그인 마켓플레이스, Remote Control 항목이며 이 저장소 측정 대상이 아닙니다 [가설: 직접 영향 경로 미관측]. (325)

### 규칙 반영 판정

- (325) R013 `CLAUDE_CODE_MAX_CONTEXT_TOKENS`: 규칙 변경 없음. R013 「Context Budget Management」 가시 문장이 이미 일반형("창 크기 설정에 따라 달라집니다 — 창 크기를 먼저 확인")이며, 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책).
- (325) fsd `SKILL.md` `/loop` 주석: 변경 없음. 22f30c72 실측에서 `allowed-tools` 보유 skill은 2개(`diagram-design`, `profile`), `hooks` 보유 skill은 0개이고 `fsd`·`pipeline`·`homework`는 해당하지 않으므로 주석을 추가하지 않습니다.

**Action items**: (325) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않습니다.

## v2.1.326 (2026-11-16)

> Issue: #1974 — Claude Code v2.1.326 compatibility documentation
> (326) 이슈 본문 `## What's changed` 불릿과 릴리즈 본문 불릿은 367개로 일치합니다(`.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.326.md`의 비교 결과, 릴리즈 본문 계수 `gh release view v2.1.326 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` = 367). 게시 시각은 `gh release view v2.1.326 -R anthropics/claude-code --json publishedAt --jq .publishedAt` = 2026-11-16T22:11:05Z입니다(비교 결과 파일 기록). (326)
> (326) 스코프 상한 확인: `gh release view v2.1.327 -R anthropics/claude-code --json tagName`은 rc 0, `{"tagName":"v2.1.327"}`였으므로(비교 결과 파일 기록) v2.1.327 이후 릴리즈는 각자의 절에서 다루며 이 절은 v2.1.326 본문만 다룹니다. (326)
> (326) 이 절의 저장소 측정은 삽입 전(94328efb) 기준이며 명령은 `git grep <pattern> 94328efb -- <pathspec>` 또는 `git show 94328efb:<path>` 형식입니다. 94328efb는 `git log -1 --format='%h %s' 94328efb` = "94328efb Merge pull request #1971 from baekenough/release/v2.0.26"입니다. `git grep`은 HTML 주석 안도 검색하므로, 자동 주입 텍스트에 관한 주장에는 가시 본문 여부를 따로 적었습니다. (326)

### 권한 모드·auto mode

- CHANGELOG 원문: "Changed some tool calls in bypass permissions mode to ask for approval, or be denied where no one can be asked"
  (326) bypass permissions mode에서도 일부 도구 호출이 승인을 요구하며, 물어볼 사람이 없는 곳에서는 거부됩니다. 측정: `git grep -h -P '^permissionMode:' 94328efb -- .claude/agents | sort | uniq -c` = "49 permissionMode: bypassPermissions"였습니다. 따라서 이 저장소 에이전트 49개가 bypassPermissions 프론트매터를 선언하지만, 이 릴리즈부터 그 모드가 무프롬프트 실행을 보장하지 않습니다. 무인 실행에서 어떤 호출이 새로 거부되는지는 측정하지 않았습니다 [가설: 판정 기준은 무인 `/fsd` 실행 로그의 거부·승인 대기 발생 여부입니다]. (326)
- CHANGELOG 원문: "Improved Bash permission checks: some commands now ask first, or are refused where no one can answer"
  (326) Bash 권한 검사가 개선되어 일부 명령은 먼저 확인을 요구하고, 응답할 사람이 없는 곳에서는 거부됩니다. 무인 위임의 Bash 명령이 새로 거부될 수 있습니다 [가설: 판정 기준은 위와 같습니다]. (326)
- CHANGELOG 원문: "Changed the Bash permission check to ask about some commands with very long values it can't finish checking, or to refuse them where a deny rule may apply or no one can answer"
  (326) Bash 권한 검사가 끝까지 검사하지 못하는 매우 긴 값의 명령에 확인을 요구하며, deny 규칙이 적용될 수 있거나 응답할 사람이 없는 곳에서는 거부합니다. 긴 인자를 셸에 직접 넣는 위임은 이 경로에 걸릴 수 있으므로, 긴 데이터는 Write로 파일에 쓰는 기존 관행(R005 rule-deletion-guard 문단)이 같은 방향입니다 [가설: 이 저장소 명령의 인자 길이 분포는 측정하지 않았습니다]. (326)
- CHANGELOG 원문: "Changed some `cp` and `mv` commands to ask first"
  (326) 일부 `cp`·`mv` 명령이 먼저 확인을 요구합니다. 측정: `git show 94328efb:.claude/settings.json`을 python JSON 파싱한 `permissions.allow`는 17개 항목이며 그중 `Bash(cp:*)`가 있고 `mv`를 이름으로 가진 항목은 위 17개 열거에 없습니다. allow 규칙이 이 새 확인을 억제하는지는 측정하지 않았습니다 [가설]. (326)
- CHANGELOG 원문: "Changed auto mode to ignore some wildcard shell allow rules, such as ones that name no program or that start with `$HOME`, so the safety check decides those commands"
  (326) auto mode가 프로그램을 명시하지 않거나 `$HOME`으로 시작하는 규칙 같은 일부 와일드카드 셸 allow 규칙을 무시하고, 그 명령은 안전 검사가 판정합니다. 측정: 위 python JSON 파싱으로 열거한 17개 allow 항목은 `Bash(bun run:*)`·`Bash(gh:*)`·`Bash(git:*)` 등 14개 `Bash(<program>:*)`와 3개 `Edit(...)`이며(14 + 3 = 17), 예시 두 형태에 한해 프로그램이 없거나 `$HOME`으로 시작하는 항목은 이 17개 열거에 없습니다. (326)
- CHANGELOG 원문: "Changed terminal and VS Code sessions with no mode set to start in auto mode, not Manual mode, when your organization's policy hasn't loaded"
  (326) 모드가 설정되지 않은 터미널·VS Code 세션은 조직 정책이 로드되지 않았을 때 Manual mode가 아니라 auto mode로 시작합니다. 측정: 94328efb의 `.claude/settings.json` `permissions.defaultMode`는 `bypassPermissions`(위 python JSON 파싱)이지만, R010 Self-Check 1 가시 본문(`git grep -n -F '무시되어' 94328efb -- .claude/rules/MUST-orchestrator-coordination.md`의 589행; 607행 적중은 597~619행 HTML 주석 안이며 주석 제거 텍스트의 적중은 1줄)은 project 범위의 `bypassPermissions`가 CC 2.1.257+에서 무시된다고 적습니다. 그 결과 이 저장소 세션이 "no mode set"으로 취급되는지는 측정하지 않았습니다 [가설: 판정 기준은 세션 시작 시 표시되는 permission mode입니다]. (326)
- CHANGELOG 원문: "Improved the message in non-interactive runs and background agents when a permission check fails with an error, so it names the cause"
  (326) 비대화형 실행과 백그라운드 에이전트에서 권한 검사가 오류로 실패할 때 메시지가 원인을 밝히도록 개선되었습니다. 무인 실행 실패 진단(R020 「Failure/Interrupt Report ≠ Actual Failure」)에 쓸 수 있는 1차 증거가 늘어납니다 [가설]. (326)
- CHANGELOG 원문: "Changed Claude's file tools to refuse writes to Claude Code's sign-in files, such as `.credentials.json`"
  (326) Claude의 파일 도구가 `.credentials.json` 같은 Claude Code 로그인 파일 쓰기를 거부합니다. 측정: `git grep -c -i -P 'credentials\.json' 94328efb -- .claude CLAUDE.md`는 `.claude/rules/MUST-safety.md` 2건과 `.claude/skills/docker-best-practices/SKILL.md` 1건이며, 그 줄은 진단 금지 서술과 Docker 예시였습니다. 관측한 범위(위 명령)에서 이 저장소는 그 파일을 쓰는 경로를 두지 않았습니다. (326)

### 훅

- CHANGELOG 원문: "Changed a hook's `"decision": "block"` to hold in more cases, so a hook that always prints one may start blocking calls"
  (326) 훅의 `"decision": "block"`이 더 많은 경우에 유지되므로, 항상 그 값을 출력하는 훅은 호출을 막기 시작할 수 있습니다. 측정: `git grep -n -i -P 'decision' 94328efb -- .claude/hooks`는 10줄이었고, 그 출력을 python으로 주석 줄(`^\S+:\d+:\s*#`)을 제외해 거른 결과 0줄이었습니다. `git grep -c -i -P 'decision' 94328efb -- .claude/settings.json`은 일치 파일이 없었습니다(rc 1). 주석 중 `decision`과 `block`을 함께 적은 4줄(3개 파일 `fail-axis-cause-advisor.sh`, `r007-r008-drift-advisor.sh`, `user-prompt-preprocessor.sh`; `git grep -n -i -P 'decision.{0,20}block|block.{0,40}decision' 94328efb -- .claude/hooks`)은 `decision: block`을 쓰지 않는 이유를 적은 것입니다. 관측한 범위(위 두 명령)에서 이 저장소 훅은 `decision`을 출력하지 않으므로 이 변경의 직접 영향은 관측하지 않았습니다. (326)
- CHANGELOG 원문: "Improved how a PreToolUse hook's `updatedInput` is kept when more than one hook answers a tool call; the rewrite now runs in more cases"
  (326) 여러 훅이 한 도구 호출에 응답할 때 PreToolUse 훅의 `updatedInput`이 유지되는 방식이 개선되어, 재작성이 더 많은 경우에 실행됩니다. 측정: `git grep -c -i -P 'updated[_ -]?input' 94328efb -- .claude/settings.json .claude/hooks`는 일치 파일이 없었습니다(rc 1, 대소문자 무시·구분자 변형 포함). 양성 대조로 `git grep -l -F 'additionalContext' 94328efb -- .claude/hooks | wc -l`은 14였습니다. (326)
- CHANGELOG 원문: "Improved the error when a PreToolUse hook exits 127, saying its check may not have run"
  (326) PreToolUse 훅이 127로 종료할 때 그 검사가 실행되지 않았을 수 있다고 알리도록 오류가 개선되었습니다. 측정: `git show 94328efb:.claude/settings.json | command grep -c 'jq '`는 17줄이며, 인라인 훅 명령이 `jq`에 의존합니다. `jq`가 없는 환경에서는 그 훅이 127로 끝나 R021의 advisory·차단이 조용히 빠질 수 있었고, 이제 그 사실이 표시됩니다 [가설: 판정 기준은 `jq`를 PATH에서 뺀 세션의 훅 오류 표시입니다]. (326)
- CHANGELOG 원문: "Fixed a crashed Node or Python hook showing only the first line of its stack trace; the error is now shown, and Ctrl+O shows up to 10,000 characters of the output"
  (326) 충돌한 Node·Python 훅이 스택 트레이스 첫 줄만 보여 주던 결함이 수정되었습니다. 측정: `git grep -l -P '^#!.*(node|python)' 94328efb -- .claude/hooks | wc -l`은 0이었고, 양성 대조 `git grep -l -P '^#!.*(bash|sh)' 94328efb -- .claude/hooks | wc -l`은 44였습니다. `bun` 실행 훅 명령 2개(위 python JSON 파싱의 명령 문자열 계수)가 이 수정에 해당하는지는 측정하지 않았습니다 [가설]. (326)
- CHANGELOG 원문: "Changed HTTP hooks to ignore `Content-Length` and `Transfer-Encoding` in their `headers` setting; the request's length comes from its body"
  (326) HTTP 훅이 `headers` 설정의 `Content-Length`·`Transfer-Encoding`을 무시하고 요청 길이를 본문에서 정합니다. 측정: `git grep -c -i -P '"type"\s*:\s*"http"' 94328efb -- .claude/settings.json .claude/hooks/hooks.json`은 일치 파일이 없었고(rc 1), 양성 대조 `git grep -c -P '"type"\s*:\s*"command"' 94328efb -- .claude/settings.json .claude/hooks/hooks.json`은 `hooks.json` 67, `settings.json` 68이었습니다. 관측한 범위(위 명령)에서 이 저장소는 HTTP 훅을 배선하지 않았습니다. (326)

### 서브에이전트·백그라운드 에이전트

- CHANGELOG 원문: "Fixed the main conversation of a terminal session waiting in silence for a background subagent that another subagent had messaged: it's now told which agent the subagent reports to"
  (326) 다른 서브에이전트가 메시지를 보낸 백그라운드 서브에이전트를 메인 대화가 말없이 기다리던 결함이 수정되어, 이제 그 서브에이전트가 어느 에이전트에 보고하는지 알립니다. R010은 서브에이전트의 서브에이전트 생성을 금지하지만 `SendMessage`는 R002 Tier 5에 남아 있으므로, 서브에이전트 간 메시지 경로가 쓰인 세션에서는 이 수정이 R009 「Result Aggregation」의 "완료 알림에 보고 본문이 없음" 상황을 줄일 수 있습니다 [가설]. (326)
- CHANGELOG 원문: "Fixed background agents being told you refused their tool call when a session ended by Ctrl+C twice at the exit dialog, or after an interface crash"
  (326) 종료 대화상자에서 Ctrl+C를 두 번 눌러 세션이 끝나거나 인터페이스가 충돌한 뒤, 백그라운드 에이전트가 사용자가 도구 호출을 거부했다고 전달받던 결함이 수정되었습니다. 이전 버전의 백그라운드 에이전트 "사용자 거부" 보고는 실제 거부가 아니었을 수 있습니다 [가설: R020 「Failure/Interrupt Report ≠ Actual Failure」에 따라 ground-truth로 판정합니다]. (326)
- CHANGELOG 원문: "Improved CPU use when more than 20 subagents are running: token counts of background agents whose transcript isn't open now update every 5 seconds"
  (326) 서브에이전트 20개 초과 실행 시 CPU 사용이 개선되어, 트랜스크립트가 열리지 않은 백그라운드 에이전트의 토큰 수는 5초마다 갱신됩니다. R009 가시 본문(`git grep -n -F 'hard cap 5' 94328efb -- .claude/rules/MUST-parallel-execution.md` 227행)은 동시 실행 상한을 5로 두므로 이 조건에 이르지 않는다고 판단합니다 [가설: 세션 누적 백그라운드 에이전트 수는 측정하지 않았습니다]. (326)
- CHANGELOG 원문: "Changed subagents isolated in a worktree to refuse, in any repository, some git commands in Bash that can rewrite branches shared with your checkout; sessions are not affected"
  (326) worktree로 격리된 서브에이전트는 어느 저장소에서든 체크아웃과 공유하는 브랜치를 다시 쓸 수 있는 일부 git 명령을 Bash에서 거부하며, 세션은 영향을 받지 않습니다. 측정: `git grep -c -i -P 'isolation["\x27]?\s*[:=]\s*["\x27]?worktree' 94328efb -- .claude/skills .claude/agents`는 일치 파일이 없었고(rc 1), 양성 대조 `git grep -c -i -P 'isolation["\x27]?\s*[:=]\s*["\x27]?(worktree|sandbox)' 94328efb -- .claude/agents`는 `sec-codeql-expert.md` 1건(`isolation: sandbox`)이었습니다. 관측한 범위(위 명령)에서 이 저장소 에이전트·스킬은 worktree 격리 서브에이전트를 선언하지 않으며, 원문의 "sessions are not affected"에 따라 `omcustom-auto-improve`의 `EnterWorktree`는 세션 경로라 이 변경의 대상이 아닙니다(`git grep -n -P 'EnterWorktree' 94328efb -- .claude/skills/omcustom-auto-improve/SKILL.md` 59행). 호출 시점에 Agent `isolation: "worktree"`를 넘기는 위임은 이 측정에 포함되지 않았습니다 [가설]. (326)
- CHANGELOG 원문: "Changed `ExitWorktree` to refuse removing a worktree while a background subagent or shell command may still be running in it, unless Claude passes `discard_changes`"
  (326) `ExitWorktree`는 백그라운드 서브에이전트나 셸 명령이 그 worktree에서 아직 실행 중일 수 있으면, Claude가 `discard_changes`를 넘기지 않는 한 worktree 제거를 거부합니다. 측정: `git grep -n -F 'ExitWorktree' 94328efb -- .claude/skills/omcustom-auto-improve/SKILL.md`는 84행(`reject` → `ExitWorktree(remove)`)과 93행(`ExitWorktree(action: "keep")`)이었습니다. 따라서 `reject` 경로에서 백그라운드 작업이 남아 있으면 제거가 거부될 수 있고, 같은 스킬 117행에는 `EnterWorktree` 실패 행이 있고(`git grep -n -P 'EnterWorktree' 94328efb -- .claude/skills/omcustom-auto-improve/SKILL.md`), `git grep -n -F 'ExitWorktree' 94328efb -- .claude/skills/omcustom-auto-improve/SKILL.md`의 적중은 위 2줄입니다 [가설: `ExitWorktree` 거부 처리 행의 필요성은 실제 거부 관측으로 판정합니다]. (326)
- CHANGELOG 원문: "Changed the card for approving a subagent's plan to two choices, "Yes, and switch to default (ask each time) for this session" and "No", chosen with the arrow keys and Enter (typed text moves to No)"
  (326) 서브에이전트 plan 승인 카드가 "Yes, and switch to default (ask each time) for this session"과 "No" 두 선택지로 바뀌었습니다. 승인하면 세션이 default 모드로 바뀌므로, 승인 뒤 무인 실행은 프롬프트 발생을 전제로 해야 합니다(R010 Self-Check 1). 측정: 위 `permissionMode` 계수에서 `plan` 값은 나오지 않았으므로(출력 1종, bypassPermissions 49) 이 저장소 에이전트 프론트매터는 plan 모드를 선언하지 않습니다. (326)
- CHANGELOG 원문: "Fixed subagents whose `disallowedTools` lists `Artifact` still being offered artifact tools in some cloud sessions"
  (326) `disallowedTools`에 `Artifact`를 넣은 서브에이전트가 일부 클라우드 세션에서 artifact 도구를 계속 제공받던 결함이 수정되었습니다. 측정: `git grep -n -P '^disallowedTools:' 94328efb -- .claude/agents`는 6줄이며 값은 `[Bash]` 5개와 `[Bash, Write, Edit]` 1개(5 + 1 = 6)였으므로, 이 6줄에 `Artifact`는 없습니다. (326)

### 스킬·에이전트 로딩

- CHANGELOG 원문: "Fixed a first skill, command or agent created during a session not being found right away"
  (326) 세션 중 처음 만든 skill·command·agent가 바로 발견되지 않던 결함이 수정되었습니다. 이 저장소의 동적 에이전트 생성 흐름(`git grep -n -F '새 에이전트 생성 후 즉시 사용' 94328efb -- CLAUDE.md`)이 이 경로에 직접 해당하므로, 이전 버전에서 `mgr-creator`가 만든 새 에이전트를 같은 세션에서 바로 쓰지 못한 관측은 이 결함이었을 수 있습니다 [가설: 판정 기준은 v2.1.326+에서 생성 직후 Agent 호출의 `subagent_type` 해석 성공 여부입니다]. (326)
- CHANGELOG 원문: "Fixed the `/` menu, `/skills` and `/plugin` repeating rows and losing the cursor when two skills or commands in one place share a name"
  (326) 한 위치의 skill·command 두 개가 이름을 공유할 때 `/` 메뉴·`/skills`·`/plugin`이 행을 반복하고 커서를 잃던 결함이 수정되었습니다. 측정: `git ls-tree -r --name-only 94328efb -- .claude/skills`에서 `.claude/skills/<dir>/SKILL.md` 114개를 골라 `git show`로 프론트매터 `name:`을 python 파싱한 결과, 114개 모두 `name:`이 있고 중복 이름은 0개였습니다(빈 집합). (326)

### 설정 파일

- CHANGELOG 원문: "Fixed a settings file saved with an error mid-session being skipped silently; a warning now names the file"
  (326) 세션 도중 오류가 있는 채로 저장된 설정 파일이 조용히 건너뛰어지던 결함이 수정되어, 이제 경고가 그 파일을 밝힙니다. R021 가시 본문(`git grep -n -F 'sync:hooks' 94328efb -- .claude/rules/MUST-enforcement-policy.md` 43행)은 `bun run sync:hooks`로 `.claude/settings.json`을 재생성한다고 적으므로, 세션 도중 재생성이 잘못된 JSON을 만들면 이전에는 훅 배선이 조용히 빠졌을 수 있습니다 [가설: 재생성 결과의 JSON 오류 발생은 관측하지 않았습니다]. (326)

### worktree·sandbox

- CHANGELOG 원문: "Changed sandboxed commands on macOS, Linux and WSL to no longer write to some sensitive home folders by default; some can be allowed with `sandbox.filesystem.allowWrite` in user or managed settings"
  (326) macOS·Linux·WSL의 sandbox 명령이 기본값에서 일부 민감한 홈 폴더에 더 이상 쓰지 않으며, 일부는 user·managed 설정의 `sandbox.filesystem.allowWrite`로 허용할 수 있습니다. 측정: 94328efb의 `.claude/settings.json`(python JSON 파싱)의 `sandbox` 키는 None이었습니다(관측한 범위: 프로젝트 설정, user·managed 설정은 측정하지 않음). 이 저장소의 임시 파일 규칙(위임서의 "`$HOME` 아래 금지")과 같은 방향입니다. (326)
- CHANGELOG 원문: "Changed the Bash sandbox to ask before some lines that set environment variables when auto-allow is off; unattended runs can refuse them"
  (326) auto-allow가 꺼져 있으면 Bash sandbox가 환경 변수를 설정하는 일부 줄 앞에서 확인을 요구하며, 무인 실행은 이를 거부할 수 있습니다. 위 측정대로 프로젝트 설정의 `sandbox`는 None이므로 영향은 user·managed 설정에서 sandbox를 켠 환경에 한정됩니다 [가설]. (326)
- CHANGELOG 원문: "Changed worktree creation, `/teleport` and IDE checkouts to run git with a stricter `PATH`; a git filter or helper may need its full path"
  (326) worktree 생성·`/teleport`·IDE 체크아웃이 더 엄격한 `PATH`로 git을 실행하므로 git filter·helper는 전체 경로가 필요할 수 있습니다. 측정: `git show 94328efb:.gitattributes`는 "fatal: path '.gitattributes' does not exist in '94328efb'"였으므로 저장소가 추적하는 git filter 설정은 관측하지 않았습니다(사용자 git config의 helper는 측정하지 않음). (326)

### Bash 도구 동작

- CHANGELOG 원문: "Fixed `grep` in the Bash tool silently skipping some text files"
  (326) Bash 도구의 `grep`이 일부 텍스트 파일을 조용히 건너뛰던 결함이 수정되었습니다. R005 가시 본문(`git grep -n -F '셸 함수' 94328efb -- .claude/rules/MAY-optimization.md` 129행)은 `grep`이 셸 함수이므로 전수조사에 `git grep`을 쓰라고 적고, 이 실행 환경의 `type grep`은 "grep is a shell function from ~/.claude/shell-snapshots/snapshot-zsh-<id>.sh"였습니다(경로는 마스킹했습니다). 이전 버전의 셸 `grep` 계수 0건은 이 결함 때문이었을 수 있으며, `git grep` 표준은 그대로 유지합니다 [가설]. (326)
- CHANGELOG 원문: "Fixed long command output ending mid-line in the expanded view with no sign it was cut; it now names the saved file"
  (326) 긴 명령 출력이 펼친 보기에서 잘린 표시 없이 줄 중간에서 끝나던 결함이 수정되어, 이제 저장된 파일을 밝힙니다. R013 가시 본문(`git grep -n -F 'bashOutputMaxChars' 94328efb -- .claude/rules/SHOULD-ecomode.md` 120행)의 "pass/fail 라인이 잘리는 검증" 진단에 절단 위치를 알려 주는 증거가 생깁니다 [가설]. (326)

### 컨텍스트·compaction

- CHANGELOG 원문: "Changed automatic compaction in plan mode to use the model answering you, such as Opus with `opusplan`, so it can cost more"
  (326) plan mode의 자동 compaction이 응답하는 모델(예: `opusplan`의 Opus)을 쓰므로 비용이 늘 수 있습니다. 측정: `git grep -h -P '^model:' 94328efb -- .claude/agents | sort | uniq -c`는 `claude-opus-5-5` 5, `claude-sonnet-5-5` 42, `haiku` 3(5 + 42 + 3 = 50)이며 `opusplan`은 이 출력에 없었습니다. 메인 세션의 model 설정은 측정하지 않았습니다 [가설]. (326)

### `claude -p`·무인 실행

- CHANGELOG 원문: "Fixed `claude -p` showing nothing in the terminal while it retried an overloaded or failing API request, or when it failed with its text output redirected or captured"
  (326) `claude -p`가 과부하·실패 API 요청을 재시도하는 동안, 또는 텍스트 출력이 리디렉션·캡처된 채 실패할 때 터미널에 아무것도 보여 주지 않던 결함이 수정되었습니다. 측정: `git grep -l -P 'claude\s+-p\b' 94328efb -- .claude/skills .claude/agents .claude/hooks ':(glob)scripts/**' ':(glob)src/**' | wc -l`은 18이었고, 대소문자 무시·`--print` 변형(`git grep -l -i -P 'claude[\s-]+-p\b|claude --print' 94328efb -- .claude/skills .claude/agents .claude/hooks ':(glob)scripts/**' ':(glob)src/**' | wc -l`)도 18이었습니다. 이전 버전의 무인 실행 "무출력 정지"는 재시도 중이었을 수 있으므로 R004 「Recovery」대로 ground-truth로 판정합니다 [가설]. (326)

### API 요청

- CHANGELOG 원문: "Fixed an error when `max_tokens` exceeded the model's limit: Claude Code now retries the request with the maximum the Anthropic API reports"
  (326) `max_tokens`가 모델 한도를 넘을 때의 오류가 수정되어, 이제 Anthropic API가 보고한 최대값으로 요청을 재시도합니다. 측정: `git grep -n -F CLAUDE_CODE_MAX_OUTPUT_TOKENS 94328efb -- .claude CLAUDE.md`의 적중은 `.claude/rules/MAY-optimization.md` 178행 1줄이며 그 줄은 RETIRED HTML 주석 안이어서, 주석을 제거한 가시 계수(python `re.sub(r'<!--.*?-->','',t,flags=re.S)` 후 `count`)는 0이었습니다. 관측한 범위(위 명령)에서 이 저장소의 가시 규칙은 출력 토큰 한도를 설정하지 않으므로 직접 영향은 관측하지 않았습니다(제거는 v2.1.329, 되돌림은 v2.1.330 절의 `max_tokens` 항목). (326)

### statusline

- CHANGELOG 원문: "Fixed a custom status line keeping its old width, folder and session name after a terminal resize, `/cd` or `/rename` (anthropics/claude-code#107291)"
  (326) 사용자 정의 status line이 터미널 크기 변경·`/cd`·`/rename` 뒤에도 이전 너비·폴더·세션 이름을 유지하던 결함이 수정되었습니다. 측정: 94328efb의 `.claude/settings.json` `statusLine`은 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/statusline.sh"`, `refreshInterval` 10이며, `git show 94328efb:.claude/statusline.sh`의 99행은 stdin JSON의 `.workspace.current_dir`를 읽습니다. 따라서 `/cd` 뒤 프로젝트 이름 표시가 이 수정의 영향을 받습니다 [가설: 판정 기준은 `/cd` 후 상태줄 프로젝트 이름입니다]. (326)

### Monitor·/loop

- CHANGELOG 원문: "Improved Monitor: when a watch expires with no events and its command wrote to stderr, Claude is now told so and told which file holds the output"
  (326) Monitor watch가 이벤트 없이 만료되고 그 명령이 stderr에 썼으면, 이제 Claude에게 그 사실과 출력 파일이 전달됩니다. 측정: `git grep -l -P '\bMonitor\b' 94328efb -- .claude/skills .claude/agents | wc -l`은 7이었습니다. 이 파일들의 Monitor 사용 방식은 측정하지 않았습니다 [가설]. (326)
- CHANGELOG 원문: "Fixed Esc over typed text cancelling a pending `/loop`"
  (326) 입력한 텍스트 위의 Esc가 대기 중인 `/loop`을 취소하던 결함이 수정되었습니다. 측정: `git grep -c -F '/loop' 94328efb -- .claude/skills/fsd/SKILL.md`는 7이었으므로 `/fsd`의 `/loop` 경로가 이 수정에 해당합니다. 이전 버전에서 `/loop`이 사라진 관측은 이 결함이었을 수 있습니다 [가설]. (326)

### 기타 항목

- (326) 이 릴리즈 본문의 `- ` 줄 전체는 367건이며(계수 구간: `gh release view v2.1.326 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 항목은 34건(권한 8, 훅 5, 서브에이전트 7, 로딩 2, 설정 1, worktree·sandbox 3, Bash 2, compaction 1, `claude -p` 1, API 요청 1, statusline 1, Monitor·/loop 2; 8 + 5 + 7 + 2 + 1 + 3 + 2 + 1 + 1 + 1 + 1 + 2 = 34)이므로 그 밖의 항목은 333건입니다(367 - 34 = 333). 나머지는 Code Mode·mods, 로그인·인증·개인정보 설정, 로그인 파일에 닿는 Bash 명령 확인, MCP 연결·UI, Remote Control·클라우드·self-hosted runner, 아티팩트, 그 밖의 sandbox·PowerShell 세부, 전체 화면·렌더링·키 입력 UI, `/rewind`·`/resume`·`/plugin`·`/permissions` 화면, OpenTelemetry, VS Code·Desktop 항목 등입니다(범주는 예시이며 전수가 아닙니다) [가설: 직접 영향 경로 미관측]. (326)

### 규칙 반영 판정

- (326) R010 「Universal bypassPermissions」(bypass mode의 일부 호출 확인·거부): v2.0.27에서 R010 「Universal bypassPermissions」 Self-Check 1에 이 항목을 1문장으로 반영했습니다. bypassPermissions에서도 확인·거부가 생기는 현행 동작(위 「권한 모드·auto mode」 첫 두 항목)은 무인 실행 계획을 바꾸므로 R016 버전노트 보존정책의 "현재 행동을 바꾸는 규범" 1줄에 해당합니다. (326)
- (326) R021 훅 `decision`·`updatedInput`: 규칙 변경 없음. 위 측정에서 이 저장소 훅은 `decision`·`updatedInput`을 출력하지 않았습니다. (326)
- (326) R005 `grep` 셸 함수 문장: 규칙 변경 없음. `git grep` 표준이 이 수정과 무관하게 유효합니다. (326)
- (326) `omcustom-auto-improve` `ExitWorktree` 거부: 스킬 변경 없음. 실제 거부를 관측하지 않았으므로 오류 처리 행 추가는 관측 뒤에 판단합니다. (326)

**Action items**: (326) 위 「규칙 반영 판정」대로 이 릴리즈에서는 R010 Self-Check 1의 1문장 외에 규칙·스킬 파일을 고치지 않으며, 다음 무인 `/fsd` 실행에서 bypass mode 확인·거부 발생 여부를 관측합니다.

## v2.1.327 (2026-11-17)

> Issue: #1975 — Claude Code v2.1.327 compatibility documentation
> (327) 이슈 본문의 `- ` 항목 173개와 릴리즈 본문의 `- ` 항목 173개를 대조한 결과 불일치는 0건이었습니다(대조 결과 파일 `.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.327.md`, 릴리즈 계수 명령 `gh release view v2.1.327 -R anthropics/claude-code --json body --jq .body | grep -c '^- '`의 출력 173). (327) publishedAt은 2026-11-17T23:17:45Z입니다(명령 `gh release view v2.1.327 -R anthropics/claude-code --json publishedAt`).
> (327) 이 절의 스코프 상한은 v2.1.327이며 v2.1.328 릴리즈가 존재합니다(`gh release view v2.1.328 -R anthropics/claude-code --json tagName`의 출력 `{"tagName":"v2.1.328"}`). (327) 그 이후 릴리즈는 각자의 절에서 다룹니다.
> (327) 이 절의 저장소 측정은 삽입 전(94328efb, `git log -1 --format='%h %s' 94328efb` = `94328efb Merge pull request #1971 from baekenough/release/v2.0.26`) 기준이며 명령은 `git grep <pattern> 94328efb -- <pathspec>` 또는 `git show 94328efb:<path>` 형식입니다.

### 권한 모드·auto mode

- CHANGELOG 원문: "Changed auto mode to ignore more allow rules that run any package, like `Bash(pnpm dlx *)`, and path or version forms of ones it already ignored (`/usr/bin/npm run:*`); the safety check decides those"
  (327) auto mode가 `Bash(pnpm dlx *)`처럼 임의의 패키지를 실행하는 allow 규칙과, 이미 무시하던 규칙의 경로·버전 형태(`/usr/bin/npm run:*`)를 더 많이 무시하며 그 명령은 안전 검사가 판정합니다. (327) 측정(`git show 94328efb:.claude/settings.json` 후 python JSON 파싱, `d['permissions']['allow']`): allow 항목은 17개이며 `Bash(bun run:*)`, `Bash(bun test:*)`, `Bash(bun add:*)`, `Bash(gh:*)`, `Bash(git:*)`, `Bash(ls:*)`, `Bash(wc:*)`, `Bash(mkdir:*)`, `Bash(cp:*)`, `Bash(rm:*)`, `Bash(python3:*)`, `Bash(cat:*)`, `Bash(sed:*)`, `Bash(chmod:*)`, `Edit(.claude/**)`, `Edit(templates/.claude/**)`, `Edit(.claude/outputs/**)`입니다(14 + 3 = 17). (327) 관측한 범위(같은 파싱의 `re.search(r'npx|bunx|dlx|pnpm|yarn|uvx|pipx|npm', x, re.I)`)에서 패키지 러너 형태의 항목은 일치하지 않았고, 대조로 `'Bash(gh:*)' in allow`는 True였습니다. (327) `Bash(bun run:*)`와 `Bash(bun add:*)`가 "패키지를 실행하는 규칙"에 해당하는지는 측정하지 않았습니다 [가설: 해당하면 auto mode 세션에서 안전 검사로 넘어가며, 판정 기준은 auto mode 세션에서 `bun run` 호출이 프롬프트를 받는지 여부].
- CHANGELOG 원문: "Changed `permissions.blockReadsOutsideWorkingDirectories` to ask about more Bash commands in bypass and auto modes, and to deny some in auto mode"
  (327) `permissions.blockReadsOutsideWorkingDirectories` 설정이 bypass·auto 모드에서 더 많은 Bash 명령에 대해 확인을 요구하고, auto 모드에서는 일부를 거부합니다. (327) 측정: 같은 파싱에서 `permissions` 키는 `allow`, `_comment_defaultMode`, `defaultMode` 세 개이며 `blockReadsOutsideWorkingDirectories`는 키에 없었습니다. (327) 문서 쪽은 `git grep -c -i -P 'block[_ -]?reads[_ -]?outside' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`가 `.claude/rules/MUST-permissions.md` 3건, `.claude/rules/SHOULD-memory-integration.md` 2건, `guides/claude-code/15-version-compatibility.md` 4건과 `templates/` 사본 3개 파일(각각 3건, 2건, 4건)에서 적중했습니다. (327) 주석을 제거한 CLAUDE.md 1개와 `.claude/rules/*.md` 23개(합계 24개 파일, `git ls-tree --name-only 94328efb .claude/rules/ | command grep -c '\.md$'` = 23)의 가시 텍스트(python `re.sub(r'<!--.*?-->','',t,flags=re.S)` 후 `re.I` 계수)에서는 같은 패턴이 0건이었으며(대조: 같은 스크립트의 `SendMessage` 가시 계수는 15건), 규칙 파일의 적중은 자동 주입되지 않는 HTML 주석 안입니다. (327) 따라서 이 설정은 프로젝트 설정에서 켜지 않은 것으로 관측했고, 사용자·managed 설정은 측정하지 않았습니다 [가설: 켠 환경에서 위임 에이전트의 외부 경로 읽기가 새 확인을 받을 수 있음].
- CHANGELOG 원문: "Changed `permissions.blockReadsOutsideWorkingDirectories` to refuse more Bash commands that name a path under a Read or Edit deny rule, where it used to ask"
  (327) 같은 설정이 Read 또는 Edit deny 규칙에 걸린 경로를 가리키는 Bash 명령을 이전의 확인 대신 더 많이 거부합니다. (327) 프로젝트 `permissions`에 `deny`와 `ask` 키는 없었으므로(같은 파싱의 `d['permissions'].get('deny')`, `.get('ask')` 출력 None, None) 프로젝트 설정 경로의 영향은 관측하지 않았습니다.
- CHANGELOG 원문: "Changed path checks to refuse some symbolic links"
  (327) 경로 검사가 일부 심볼릭 링크를 거부합니다. (327) 이 저장소의 `allow` 중 경로 규칙은 `Edit(.claude/**)`, `Edit(templates/.claude/**)`, `Edit(.claude/outputs/**)` 3개입니다(위 파싱). (327) 측정: `git ls-tree -r 94328efb -- .claude templates/.claude | awk '$1=="120000"' | wc -l`의 출력은 0이었고(대조: 같은 형식에서 `$1=="100644"`는 `.claude`만 226개, 저장소 전체 `git ls-tree -r 94328efb | awk '$1=="120000"' | wc -l`은 1이며 그 항목은 `docs/plans/refs/latest`), 따라서 관측한 범위(위 명령)에서 이 경로 규칙 아래의 심볼릭 링크는 없었습니다.
- CHANGELOG 원문: "Changed what counts as inside a working directory, so some paths now ask for permission"
  (327) 작업 디렉토리 안으로 치는 범위가 바뀌어 일부 경로가 이제 권한 확인을 요구합니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: 무인 실행에서 프롬프트가 늘 수 있으며 판정 기준은 위 심볼릭 링크 항목과 같은 경로 집합에서의 프롬프트 발생 여부].
- CHANGELOG 원문: "Changed Bash commands whose variables expand to very long text to be denied, with a message that says to use shorter values or a file"
  (327) 변수가 매우 긴 텍스트로 확장되는 Bash 명령이 거부되며 더 짧은 값이나 파일을 쓰라는 메시지가 표시됩니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: 위임서 본문을 셸 변수로 넘기는 스크립트가 있으면 영향을 받으며, 판정 기준은 해당 스크립트의 변수 확장 길이 측정].
- CHANGELOG 원문: "Changed auto mode's notice about falling back to billed classifier requests to say that an upcoming release removes the fallback; each action it would have checked will be asked about or denied"
  (327) auto mode의 청구 분류기 요청 대체 안내가, 앞으로의 릴리즈에서 그 대체가 제거되며 분류기가 검사했을 각 작업은 확인을 요구하거나 거부된다고 알리도록 바뀌었습니다. (327) 같은 파싱에서 프로젝트 `permissions.defaultMode`는 `bypassPermissions`였으며, R010은 프로젝트 `bypassPermissions`가 CC 2.1.257+에서 무시된다고 기재하므로 무인 실행의 유효 모드는 R010 Self-Check 1의 실측 절차로 확인해야 합니다. (327) auto mode를 쓰는 세션에서 이 제거가 위임 흐름에 미치는 영향은 측정하지 않았습니다 [가설: 판정 기준은 제거 릴리즈의 CHANGELOG 원문].
- CHANGELOG 원문: "Changed `ExitWorktree` to ask before removing a worktree that may hold unsaved work; refused in don't-ask mode or with nobody to answer, unless an allow rule, auto or bypass permissions mode allows it"
  (327) `ExitWorktree`가 저장되지 않은 작업이 있을 수 있는 worktree를 제거하기 전에 확인을 요구하며, don't-ask 모드나 답할 사람이 없는 경우에는 allow 규칙, auto 모드 또는 bypass 모드가 허용하지 않는 한 거부됩니다. (327) 측정: `git grep -c -i -F 'ExitWorktree' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/rules/MUST-permissions.md`, `.claude/skills/omcustom-auto-improve/SKILL.md`, `guides/git-worktree-workflow/README.md`, `guides/worktree-lifecycle/README.md`와 `templates/` 사본 4개를 합쳐 8개 파일에서 각 2건이었습니다. (327) 에이전트 프론트매터는 `git ls-tree --name-only 94328efb .claude/agents/`와 `git show 94328efb:<파일>` 파싱(`^permissionMode:\s*(\S+)`)에서 50개 중 49개가 `permissionMode: bypassPermissions`이고 `.claude/agents/agora-runner.md`는 키가 없었으므로, 49개 에이전트의 위임 실행은 인용문의 "bypass permissions mode allows it" 조건에 해당할 수 있습니다 [가설: 판정 기준은 위임 실행에서 `ExitWorktree` 호출이 프롬프트·거부를 받는지 여부].

### 서브에이전트·백그라운드 에이전트

- CHANGELOG 원문: "Changed a subagent resumed by a sibling's message to follow the session's permission settings; it may now ask, or be refused where nobody can answer"
  (327) 형제 에이전트의 메시지로 재개된 서브에이전트가 세션의 권한 설정을 따르게 되었으며, 이제 확인을 요구하거나 답할 사람이 없는 곳에서는 거부될 수 있습니다. (327) 측정: 에이전트 50개 중 49개가 `permissionMode: bypassPermissions`이고 `agora-runner`는 키가 없었습니다(위 `git ls-tree`+`git show` 파싱). (327) 재개 시 프론트매터 `permissionMode`와 세션 설정 중 어느 쪽이 적용되는지는 측정하지 않았습니다 [가설: 판정 기준은 `SendMessage`로 재개한 서브에이전트의 프롬프트 발생 여부와 R010 Self-Check 1의 유효 모드 실측값].
- CHANGELOG 원문: "Changed subagents launched without a model to stay on the model they started on when resumed, including after `/model`"
  (327) 모델 없이 시작한 서브에이전트는 재개될 때 `/model` 이후에도 처음 시작한 모델을 유지합니다. (327) 측정(위 파싱, `^model:\s*(\S+)`): 에이전트 50개 중 50개가 `model:` 키를 가졌고 값은 `claude-sonnet-5-5` 42개, `claude-opus-5-5` 5개, `haiku` 3개입니다(42 + 5 + 3 = 50). (327) 프론트매터 모델을 가진 에이전트가 "모델 없이 시작한" 경우에 해당하는지는 측정하지 않았습니다 [가설: 해당하지 않으면 영향 경로 없음].
- CHANGELOG 원문: "Fixed a finished subagent resuming on the model and effort of a sibling subagent that messaged it"
  (327) 끝난 서브에이전트가 자신에게 메시지를 보낸 형제 서브에이전트의 모델과 effort로 재개되던 결함이 수정되었습니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: `SendMessage`로 완료된 에이전트를 재개하는 경로의 위임이 있을 때만 관련되며, 판정 기준은 위임 기록에서 재개 후 모델 불일치 사례의 유무].
- CHANGELOG 원문: "Changed the first subagent on a model to wait up to 1.5 seconds (10 in `claude -p`) for that model's settings from Anthropic, instead of starting without them"
  (327) 한 모델의 첫 서브에이전트가 Anthropic의 그 모델 설정을 최대 1.5초(`claude -p`에서는 10초) 기다린 뒤 시작합니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: 시작 지연은 최대 이 시간으로 한정되며 판정 기준은 첫 위임의 시작 지연 실측].
- CHANGELOG 원문: "Changed restarted background subagents, and turns that start by themselves, to wait for plugins to load"
  (327) 재시작된 백그라운드 서브에이전트와 스스로 시작하는 턴이 플러그인 로딩을 기다립니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: 플러그인 제공 스킬·에이전트를 쓰는 경로에서 초기 누락이 줄어듭니다].
- CHANGELOG 원문: "Fixed the main conversation not being told a background agent had finished when the subagent that started it ended by itself without reading the result, outside auto mode"
  (327) 백그라운드 에이전트를 시작한 서브에이전트가 결과를 읽지 않고 스스로 끝났을 때 auto mode 밖에서 메인 대화가 그 완료를 통보받지 못하던 결함이 수정되었습니다. (327) 측정: `git grep -c -F 'run_in_background' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/settings.json` 2건, `.claude/hooks/hooks.json` 2건, `.claude/skills/pipeline/workflows/auto-dev.yaml` 1건, `src/core/hooks-settings.ts` 2건을 포함해 10개 파일에서 적중했습니다(`templates/` 사본과 가이드 15번 문서 포함). (327) 서브에이전트가 백그라운드 에이전트를 시작하는 경로는 측정하지 않았습니다 [가설: R010이 서브에이전트의 서브에이전트 생성을 금지하므로 영향 경로가 없으며, 판정 기준은 위 적중 파일에서 `run_in_background`를 쓰는 주체가 서브에이전트인지 여부].
- CHANGELOG 원문: "Fixed Claude reporting a background agent as still running when it had waited 30 seconds or more on a permission prompt in the desktop app, on the web and in the SDK"
  (327) 백그라운드 에이전트가 데스크톱 앱·웹·SDK에서 권한 프롬프트를 30초 이상 기다렸을 때 Claude가 여전히 실행 중이라고 보고하던 결함이 수정되었습니다. (327) 이 저장소의 기본 실행 경로는 터미널 CLI이므로 직접 영향은 측정하지 않았습니다 [가설: 직접 영향 경로 미관측].
- CHANGELOG 원문: "Fixed Claude not being told in auto mode when a background agent's reply to a follow-up message was dropped, and reduced repeat wake-ups there from agents waiting on background commands"
  (327) auto mode에서 백그라운드 에이전트가 후속 메시지에 한 응답이 버려졌을 때 Claude가 통보받지 못하던 결함이 수정되었고, 백그라운드 명령을 기다리는 에이전트로 인한 반복 깨움이 줄었습니다. (327) auto mode 사용 여부와 무관하게 저장소 측정은 하지 않았습니다 [가설: 판정 기준은 auto mode 세션의 백그라운드 위임 로그].
- CHANGELOG 원문: "Improved subagent answers that hit the output token limit twice: they now more often come back whole or say up front that they are partial"
  (327) 출력 토큰 한도에 두 번 걸린 서브에이전트의 답이 이제 더 자주 완전한 형태로 돌아오거나 부분 답임을 앞에서 알립니다. (327) 이는 R020 「maxTurns 절단 실증」이 다루는 절단 판정과 같은 계열입니다. (327) 절단 보고는 계속 ground-truth로 판정해야 하며 이 개선은 판정 의무를 바꾸지 않습니다.
- CHANGELOG 원문: "Improved long replies on unrecognized models: a reply cut at 32,000 output tokens now continues with a limit of 128,000"
  (327) 인식되지 않는 모델의 긴 응답이 32,000 출력 토큰에서 잘리면 이제 128,000 한도로 이어집니다. (327) 측정: `git grep -c -F 'CLAUDE_CODE_MAX_OUTPUT_TOKENS' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/rules/MAY-optimization.md`와 `templates/.claude/rules/MAY-optimization.md`에서 각 1건이었습니다(178행 RETIRED HTML 주석 안, 가시 본문 0). (327) 에이전트 프론트매터 모델 값이 위 3종이므로 인식되지 않는 모델 ID의 사용은 관측하지 않았으나 게이트웨이 경유 환경은 측정하지 않았습니다 [가설: 직접 영향 경로 미관측].
- CHANGELOG 원문: "Improved the reminder about a completed subagent after compaction: if Claude can't read the agent's output file, it is now told to ask the agent with `SendMessage`"
  (327) 압축 후 완료된 서브에이전트에 대한 알림이 개선되어, Claude가 에이전트의 출력 파일을 읽을 수 없으면 `SendMessage`로 에이전트에게 묻도록 안내받습니다. (327) 측정: 주석을 제거한 CLAUDE.md 1개와 `.claude/rules/*.md` 23개(합계 24개 파일)에서 `SendMessage` 가시 텍스트는 15건이며 `.claude/rules/MUST-agent-teams.md` 9건, `.claude/rules/MUST-permissions.md` 3건, `.claude/rules/MUST-orchestrator-coordination.md` 1건, `.claude/rules/MUST-parallel-execution.md` 1건, CLAUDE.md 1건입니다(9 + 3 + 1 + 1 + 1 = 15). (327) R009 「Result Aggregation」은 이미 `SendMessage`로 재요청하는 결과 회수 절차를 두므로 플랫폼 안내와 방향이 같습니다.
- CHANGELOG 원문: "Fixed in-process agent teammates on a different model from the lead compacting at the lead's context limit and on the wrong model; they now use their own limit and model, at that model's rate"
  (327) 리드와 다른 모델을 쓰는 in-process 에이전트 팀원이 리드의 컨텍스트 한도와 잘못된 모델로 압축되던 결함이 수정되어, 이제 자신의 한도와 모델로 그 모델 요율에 맞춰 압축됩니다. (327) 이 저장소에서 R018은 `TeamCreate`가 도구 목록에 없어 비활성이라고 CLAUDE.md에 기재되어 있으며 이 측정은 하지 않았습니다 [가설: 직접 영향 경로 미관측, 판정 기준은 도구 목록의 `TeamCreate` 등록 여부].

### 훅

- CHANGELOG 원문: "Fixed failing hooks showing nothing: SubagentStop in background agents, SessionEnd at `/clear` and `/resume`, and CwdChanged and FileChanged in fullscreen"
  (327) 실패한 훅이 아무것도 표시하지 않던 결함이 수정되어, 백그라운드 에이전트의 SubagentStop, `/clear`와 `/resume` 시점의 SessionEnd, 전체 화면의 CwdChanged와 FileChanged 실패가 표시됩니다. (327) 측정(`git show 94328efb:.claude/settings.json` 파싱, `d['hooks']`): SubagentStop은 matcher `*` 그룹 1개에 명령 4개(`task-outcome-recorder.sh`, `stall-detection-advisor.sh`, `auto-continue-guard.sh`, `r007-r008-drift-advisor.sh`), CwdChanged는 1개(`cwd-change-detector.sh`), FileChanged는 1개(`file-change-validator.sh`, matcher `CLAUDE.md|bun.lock|yarn.lock|Cargo.lock|poetry.lock|package-lock.json|pnpm-lock.yaml`)였고, `'SessionEnd' in d['hooks']`는 False였습니다(대조: 같은 키 목록에 `SubagentStop` 포함). (327) 따라서 관측한 범위(위 파싱)에서 SessionEnd는 settings.json에 배선되지 않았습니다. (327) SubagentStop의 4개 명령과 CwdChanged·FileChanged 훅은 이 변경으로 실패가 보이게 될 수 있습니다 [가설: 판정 기준은 이 훅들이 실패하는 세션에서 실패 표시가 나타나는지 여부].
- CHANGELOG 원문: "Fixed a Stop hook that failed to run being shown as having reported a problem"
  (327) 실행에 실패한 Stop 훅이 문제를 보고한 것처럼 표시되던 결함이 수정되었습니다. (327) 측정(같은 파싱, v2.0.51 이전; `feedback-collector.sh`·`skill-extractor-analyzer.sh`·`auto-dev-token-summary.sh`·`stop-console-audit.sh`는 v2.0.51에서 제거): `Stop`은 matcher `*` 그룹 6개이고 각 그룹에 명령 1개입니다(`stop-console-audit.sh`, `eval-core-batch-save.sh`, `feedback-collector.sh`, `session-reflection.sh`, `skill-extractor-analyzer.sh`, `auto-dev-token-summary.sh`).
- CHANGELOG 원문: "Fixed Claude getting a long managed PostToolUse hook output twice when a mod added context to the tool call"
  (327) mod가 도구 호출에 컨텍스트를 더했을 때 Claude가 긴 managed PostToolUse 훅 출력을 두 번 받던 결함이 수정되었습니다. (327) 측정(같은 파싱): 프로젝트 `PostToolUse`는 17개 그룹입니다. (327) managed 설정과 mod 사용은 측정하지 않았습니다 [가설: 직접 영향 경로 미관측].
- CHANGELOG 원문: "Added a list in `/status` of broken agent, skill, command and output style files, keybinding errors, an unavailable sandbox, ignored permission settings and hook matchers that never match"
  (327) `/status`에 깨진 에이전트·스킬·명령·output style 파일, 키바인딩 오류, 사용할 수 없는 sandbox, 무시된 권한 설정, 일치하지 않는 훅 matcher의 목록이 추가되었습니다. (327) 측정: 같은 파싱에서 `PostToolUse` matcher 중 `mcp__`를 포함하는 것은 `mcp__playwright__.*|mcp__claude-in-chrome__.*` 1개이고, `git show 94328efb:.mcp.json` 파싱의 `mcpServers` 키는 `eraser` 1개(type `http`)였습니다. (327) 따라서 관측한 범위(위 `.mcp.json` 파싱)에서 그 matcher와 일치하는 서버 이름은 없었습니다 [가설: 플러그인이 제공하는 서버가 있으면 일치하며, 판정 기준은 `/status` 목록에 이 matcher가 나타나는지 여부]. (327) 이 목록은 R023 Tier 1 결정론적 검증에 쓸 수 있는 후보입니다.
- CHANGELOG 원문: "[VSCode] Fixed the permission prompt not showing the reason that a PreToolUse hook gives when it asks for confirmation (anthropics/claude-code#85950)"
  (327) VS Code에서 PreToolUse 훅이 확인을 요구할 때 권한 프롬프트가 훅이 준 사유를 표시하지 않던 결함이 수정되었습니다. (327) 측정: `git grep -n -F 'permissionDecision' 94328efb -- ':(glob).claude/hooks/scripts/**'`의 적중은 `.claude/hooks/scripts/bash-cd-advisor.sh` 30행과 `.claude/hooks/scripts/context-pack-injector.sh` 45행의 2건이며 두 줄 모두 해당 필드를 출력하지 않는다는 취지의 주석입니다. (327) `git grep -n -F 'permissionDecision' 94328efb -- .claude/settings.json .claude/hooks/hooks.json src`는 일치가 없었습니다(rc 1). (327) 관측한 범위(위 두 명령)에서 확인을 요구하는 PreToolUse 훅은 없었습니다.

### 스킬·플러그인·`--agents`

- CHANGELOG 원문: "Fixed agents passed with `--agents` being lost once plugins loaded or reloaded"
  (327) `--agents`로 넘긴 에이전트가 플러그인이 로드되거나 다시 로드되면 사라지던 결함이 수정되었습니다. (327) 측정: `git grep -c -F -e '--agents' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/rules/MUST-agent-design.md` 1건, `.claude/skills/help/SKILL.md` 3건, `guides/claude-code/13-cli-flags.md` 1건, `guides/claude-code/15-version-compatibility.md` 2건, `src/cli/index.ts` 1건과 `templates/` 사본 4개 파일이었습니다. (327) 관측한 범위(위 명령)에서 `.claude/hooks/scripts`의 실행 스크립트에는 적중이 없었고 위 적중은 문서 서술이 주입니다 [가설: `src/cli/index.ts`는 이 CLI 자체의 옵션일 수 있어 CC의 `--agents` 사용으로 보지 않음].
- CHANGELOG 원문: "Fixed a plugin's agent being dropped when resuming a session from the `--resume` picker"
  (327) `--resume` 선택기로 세션을 재개할 때 플러그인의 에이전트가 사라지던 결함이 수정되었습니다. (327) 이 저장소의 에이전트는 프로젝트 `.claude/agents/`의 50개 파일(`git ls-tree --name-only 94328efb .claude/agents/`를 파싱한 `.md` 계수)이며 플러그인 제공 에이전트의 사용은 측정하지 않았습니다 [가설: 직접 영향 경로 미관측].
- CHANGELOG 원문: "Fixed the `/` menu listing a row for each skill of the same name, though every row ran the first"
  (327) `/` 메뉴가 같은 이름의 스킬마다 행을 나열하지만 모든 행이 첫 번째를 실행하던 결함이 수정되었습니다. (327) 측정(`git ls-tree -r --name-only 94328efb .claude/skills`의 `^\.claude/skills/[^/]+/SKILL\.md$` 필터 후 `git show` 프론트매터 `^name:\s*(\S+)` 파싱): SKILL.md 114개에서 이름 114개가 추출되었고 이름 없음 0개, 중복 이름 목록은 비어 있었습니다. (327) 플러그인 스킬과의 이름 충돌은 측정하지 않았습니다 [가설: 판정 기준은 `/` 메뉴의 같은 이름 행 유무].
- CHANGELOG 원문: "Changed `claude plugin eval` to keep its deny rules over a plugin's permission hook, and to flag calls the hook let through"
  (327) `claude plugin eval`이 플러그인의 권한 훅보다 자신의 deny 규칙을 우선하고, 훅이 통과시킨 호출을 표시합니다. (327) 측정: `git grep -c -F 'plugin eval' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/rules/MUST-agent-design.md` 2건, `.claude/rules/SHOULD-verification-ladder.md` 1건, `guides/claude-code/15-version-compatibility.md` 3건과 `templates/` 사본 3개 파일에서 적중했습니다. (327) 이 저장소의 검증 사다리가 이 명령을 참조하므로 R023 Tier 1 판정 결과가 달라질 수 있는지는 측정하지 않았습니다 [가설: 판정 기준은 `claude plugin eval` 실행 결과의 변화].

### worktree·sandbox·Bash

- CHANGELOG 원문: "Improved the speed of a session's first Bash command: shell start-up files may now run before it's approved, even if it's refused; set `CLAUDE_CODE_DISABLE_SHELL_HEAD_START=1` to turn this off"
  (327) 세션의 첫 Bash 명령이 빨라지는 대신, 셸 시작 파일이 명령이 거부되더라도 승인 전에 실행될 수 있으며 `CLAUDE_CODE_DISABLE_SHELL_HEAD_START=1`로 끌 수 있습니다. (327) 측정: `git grep -l -F 'CLAUDE_CODE_DISABLE_SHELL_HEAD_START' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 일치 파일이 없었고(대조: `git grep -l -F 'run_in_background'`는 같은 pathspec에서 10개 파일), 대소문자 무시와 구분자 변형(`git grep -l -i -P 'shell[_ -]?head[_ -]?start'`)도 같은 결과였습니다. (327) 이 저장소의 `.claude/settings.json` `env` 키는 없었습니다(파싱 `d.get('env')` 출력 None). (327) 셸 시작 파일의 부작용이 PreToolUse 훅 차단과 어떻게 맞물리는지는 측정하지 않았습니다 [가설: 판정 기준은 거부된 첫 Bash 명령에서 `~/.zshrc` 등의 실행 여부].
- CHANGELOG 원문: "Improved sandboxed shell commands: Claude now sees when a command exempt from the sandbox stayed in it because its permission check relied on the sandbox"
  (327) sandbox에서 제외된 명령이 권한 검사가 sandbox에 의존했기 때문에 sandbox 안에 남은 경우를 이제 Claude가 알 수 있습니다. (327) 측정: `.claude/settings.json`의 `sandbox` 키는 None이었습니다(파싱 `d.get('sandbox')`). (327) 관측한 범위(프로젝트 설정)에서 sandbox를 켜지 않았으며 사용자·managed 설정은 측정하지 않았습니다.
- CHANGELOG 원문: "Improved the refusal for shell commands with no `rm` that the dangerous `rm` check can't parse, so Claude can resend harmless ones in plain syntax instead of giving up"
  (327) `rm`이 없는데도 위험한 `rm` 검사가 파싱하지 못하는 셸 명령에 대한 거부 안내가 개선되어, Claude가 포기하는 대신 무해한 명령을 평이한 문법으로 다시 보낼 수 있습니다. (327) 프로젝트 `allow`에는 `Bash(rm:*)`가 포함되어 있습니다(위 파싱). (327) R005는 분석 불가 구문에서 `rule-deletion-guard`가 차단하는 별도 훅 규칙을 기재하며, 이 CC 플랫폼 검사와 그 훅의 상호작용은 측정하지 않았습니다 [가설: 판정 기준은 `eval`·`$(…)` 포함 명령에서 두 거부 메시지가 겹치는지 여부].
- CHANGELOG 원문: "Changed `--worktree` with a relative `--add-dir` beside the launch folder to give the Bash sandbox that folder, not one beside the worktree"
  (327) 시작 폴더 옆의 상대 `--add-dir`와 함께 쓰는 `--worktree`가 worktree 옆 폴더가 아니라 그 폴더를 Bash sandbox에 줍니다. (327) 측정: `git grep -c -F -e '--worktree' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `.claude/hooks/scripts/destructive-git-guard.sh` 1건, `guides/claude-code/13-cli-flags.md` 1건, `guides/claude-code/15-version-compatibility.md` 6건과 `templates/` 사본 3개 파일로 6개 파일이었고 `.claude/skills`와 `src`에는 적중이 없었으며, `--add-dir`는 같은 pathspec에서 `.claude/rules/MUST-agent-design.md` 1건, `guides/claude-code/15-version-compatibility.md` 5건과 `templates/` 사본 2개 파일입니다. (327) 위 sandbox 측정(`sandbox` 키 None)과 함께 이 저장소의 직접 영향은 관측하지 않았습니다.
- CHANGELOG 원문: "Changed some `--worktree` starts with a relative `--add-dir` above the launch folder, such as `..`, to give the Bash sandbox, and a `--bg` session, only the worktree"
  (327) 시작 폴더 위를 가리키는 상대 `--add-dir`(예: `..`)와 함께 시작하는 일부 `--worktree`는 Bash sandbox와 `--bg` 세션에 worktree만 줍니다. (327) 측정과 판단은 바로 위 항목과 같습니다(`--worktree` 적중 6개 파일, `sandbox` 키 None).

### `claude -p`·무인 실행

- CHANGELOG 원문: "Fixed `claude -p` hanging before its first request when the fetch of a model's settings stalled, such as at a proxy; it now goes on without them after 10 seconds"
  (327) 프록시처럼 모델 설정 가져오기가 멈출 때 `claude -p`가 첫 요청 전에 멈추던 결함이 수정되어, 이제 10초 뒤 그 설정 없이 진행합니다. (327) 측정: `git grep -c -F 'claude -p' 94328efb -- ':(glob).claude/skills/**' ':(glob).claude/hooks/scripts/**' src package.json .github`의 적중 파일은 훅 스크립트 13개와 스킬 5개(`agora`, `fsd`, `model-escalation`, `pipeline/workflows`, `playwright-compress`)이며 합계 18개입니다(13 + 5 = 18). (327) 스킬 쪽 적중은 `fsd` SKILL.md의 무인 마커 설명과 `playwright-compress` SKILL.md의 `claude -p --model haiku` 호출 서술을 포함합니다. (327) 훅 스크립트 적중 중 `.claude/hooks/scripts/destructive-git-guard.sh` 5행은 `claude -p` 프로브를 인용한 주석이며, 다른 12개 스크립트의 적중 줄은 열어 보지 않았습니다 [가설: 판정 기준은 해당 줄이 실제 호출인지 주석인지].

### 설정·MCP·CLAUDE.md

- CHANGELOG 원문: "Fixed `claude mcp add` and `claude mcp remove` with project scope deleting other top-level keys from `.mcp.json`, such as `$schema` or another tool's `servers`"
  (327) project scope의 `claude mcp add`와 `claude mcp remove`가 `.mcp.json`의 `$schema`나 다른 도구의 `servers` 같은 다른 최상위 키를 지우던 결함이 수정되었습니다. (327) 측정: `git ls-tree 94328efb .mcp.json`은 추적 파일 1개를 보였고(대조: `git ls-tree 94328efb package.json`도 출력), `git show 94328efb:.mcp.json` 파싱의 최상위 키는 `['mcpServers']` 하나였습니다. (327) 따라서 현재 삭제될 다른 최상위 키는 관측하지 않았습니다.
- CHANGELOG 원문: "Changed `claude mcp add --scope project` to stop, instead of overwriting the file, when `.mcp.json` lists its servers at the top level with no `mcpServers` key"
  (327) `claude mcp add --scope project`가 `.mcp.json`이 `mcpServers` 키 없이 서버를 최상위에 나열한 경우 파일을 덮어쓰지 않고 멈춥니다. (327) 위 파싱에서 이 저장소 `.mcp.json`은 `mcpServers` 키를 가지므로 이 조건에 해당하지 않습니다.
- CHANGELOG 원문: "Fixed `claudeMdExcludes` patterns on Windows not matching a path whose drive letter is written in the other case"
  (327) Windows에서 `claudeMdExcludes` 패턴이 드라이브 문자를 다른 대소문자로 쓴 경로와 일치하지 않던 결함이 수정되었습니다. (327) 측정: `git grep -l -i -F 'claudeMdExcludes' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 일치 파일이 없었고 변형 `git grep -l -i -P 'claude[_ -]?md[_ -]?excludes'`도 같았습니다(대조 `git grep -l -F 'SubagentStop'`는 37개 파일). (327) 이 저장소 기본 환경은 Darwin이므로 직접 영향은 관측하지 않았습니다.
- CHANGELOG 원문: "Fixed `/statusline` writing to `~/.claude/settings.json` when `CLAUDE_CONFIG_DIR` points to another folder"
  (327) `CLAUDE_CONFIG_DIR`가 다른 폴더를 가리킬 때 `/statusline`이 `~/.claude/settings.json`에 쓰던 결함이 수정되었습니다. (327) 측정: `git grep -l -i -P 'claude[_ -]?config[_ -]?dir' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 일치 파일이 없었으며(대조: `git grep -l -F 'SubagentStop'`는 같은 pathspec에서 37개 파일), 프로젝트 `statusLine`은 `type: command`, `command: bash "${CLAUDE_PROJECT_DIR:-.}/.claude/statusline.sh"`, `refreshInterval: 10`으로 설정되어 있습니다(파싱 `d['statusLine']`).
- CHANGELOG 원문: "Fixed `/model` listing the wrong models in some terminal sessions when a project's `.claude/settings.json` sets `ANTHROPIC_BASE_URL` to an LLM gateway"
  (327) 프로젝트 `.claude/settings.json`이 `ANTHROPIC_BASE_URL`을 LLM 게이트웨이로 설정할 때 일부 터미널 세션에서 `/model`이 잘못된 모델을 나열하던 결함이 수정되었습니다. (327) 측정: 프로젝트 `.claude/settings.json`의 `env` 키는 None이므로 이 저장소는 그 변수를 설정하지 않았습니다(파싱 `d.get('env')`). (327) `git grep -c -F 'ANTHROPIC_BASE_URL' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`의 적중은 규칙 3개 파일(`.claude/rules/MAY-optimization.md` 1건, `.claude/rules/MUST-orchestrator-coordination.md` 2건, `.claude/rules/MUST-safety.md` 1건)과 가이드 15번 문서 10건 및 `templates/` 사본입니다. (327) 적중 줄은 열어 보지 않았습니다 [가설: 서술 텍스트이며, 판정 기준은 적중 줄이 설정 값을 지정하는지 여부].

### 압축·도구 동작

- CHANGELOG 원문: "Fixed a compaction right after a reply cut at the output token limit losing that reply's tool call and its result"
  (327) 출력 토큰 한도에서 잘린 응답 직후의 압축이 그 응답의 도구 호출과 결과를 잃던 결함이 수정되었습니다. (327) 측정(`d['hooks']` 키): `PreCompact`와 `PostCompact`가 각각 배선되어 있었습니다(키 목록에 포함; `PostCompact`는 v2.0.51에서 제거). (327) 압축 후 재주입 경로는 R021이 `SessionStart`(matcher `compact`)로 기재하며 이 결함 수정과의 관계는 측정하지 않았습니다 [가설: 직접 영향 경로 미관측].
- CHANGELOG 원문: "Fixed Edit refusing with "File has not been read yet" after a compaction on unchanged files outside the project that Claude had already read in full"
  (327) Claude가 이미 전체를 읽은 프로젝트 밖의 변경되지 않은 파일에 대해 압축 후 Edit이 "File has not been read yet"으로 거부하던 결함이 수정되었습니다. (327) 저장소 영향은 측정하지 않았습니다 [가설: 외부 프로젝트 위임 세션에서만 관련되며 판정 기준은 압축 후 Edit 거부 사례의 유무].
- CHANGELOG 원문: "Fixed Grep repeating or skipping results when paging with `head_limit` and `offset`; content and count results are now sorted by file path"
  (327) `head_limit`와 `offset`으로 나눠 가져올 때 Grep이 결과를 반복하거나 건너뛰던 결함이 수정되었고, 내용·개수 결과가 이제 파일 경로 순으로 정렬됩니다. (327) 측정: `git grep -l -F 'head_limit' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 일치 파일이 없었고 변형 `git grep -l -i -P 'head[_ -]?limit'`도 같았습니다(대조: `git grep -l -F 'run_in_background'`는 10개 파일). (327) 관측한 범위(위 명령)에서 이 저장소의 지침은 Grep 페이징 인자를 다루지 않습니다.
- CHANGELOG 원문: "Changed prompt history to leave out most launch prompts of sessions that another Claude Code session started, such as `claude --bg` run by Claude"
  (327) 다른 Claude Code 세션이 시작한 세션의 시작 프롬프트(예: Claude가 실행한 `claude --bg`)가 프롬프트 기록에서 대부분 빠집니다. (327) 측정: `git grep -c -F 'claude --bg' 94328efb -- .claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`는 `guides/claude-code/15-version-compatibility.md`와 `templates/guides/claude-code/15-version-compatibility.md`에서 각 9건이었고 실행 경로의 적중은 없었습니다.

### 기타 항목

- (327) 이 릴리즈 본문의 `- ` 줄 전체는 173건이며(계수 구간: `gh release view v2.1.327 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `gh release view v2.1.327 -R anthropics/claude-code --json body --jq .body | grep -c '^- '`의 출력 173), 이 절이 위에서 다룬 항목은 44건이므로 그 밖의 항목은 129건입니다(173 - 44 = 129). (327) 다룬 항목은 이 절의 `- CHANGELOG 원문:` 줄 계수로 자체 확인합니다(권한 모드·auto mode 8, 서브에이전트·백그라운드 에이전트 12, 훅 5, 스킬·플러그인·`--agents` 4, worktree·sandbox·Bash 5, `claude -p`·무인 실행 1, 설정·MCP·CLAUDE.md 5, 압축·도구 동작 4; 8 + 12 + 5 + 4 + 5 + 1 + 5 + 4 = 44). (327) 나머지는 Remote Control·클라우드·자체 호스팅 러너, 아티팩트, 터미널 렌더링·키 입력·UI 수정, VS Code 확장, Windows·PowerShell, 대화·세션 복원 안정화, `/plugin`·`/mcp` 화면, OAuth·로그인·청구 항목 등입니다(범주는 예시이며 전수가 아닙니다) [가설: 직접 영향 경로 미관측].

### 규칙 반영 판정

- (327) auto mode allow 규칙 무시 확대와 `blockReadsOutsideWorkingDirectories` 변경: 규칙 변경 없음. (327) 프로젝트 `allow`에 패키지 러너 형태가 없고 `permissions`에 `blockReadsOutsideWorkingDirectories`가 없으며, R010 Self-Check 1의 유효 모드 실측이 이미 무인 실행의 전제로 규정되어 있고 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책).
- (327) 서브에이전트 재개 시 권한·모델 변경: 규칙 변경 없음. (327) R010 「Universal bypassPermissions」가 프롬프트를 부모 유효 모드와 frontmatter `permissionMode`로 진단하도록 이미 규정하며, 재개 경로의 동작은 측정하지 않았으므로 [가설] 판정 기준 충족 전에는 행동을 바꾸지 않습니다.
- (327) 실패한 훅의 표시 개선: 규칙 변경 없음. (327) 행동 변화는 표시 가시성이며 에이전트가 따를 새 규범은 아닙니다.
- (327) `ExitWorktree` 확인 요구: 규칙 변경 없음. (327) R002는 이미 `ExitWorktree`를 Tier 3로 기재하며, 위임 실행의 프롬프트 발생 여부는 측정하지 않았습니다 [가설].
- (327) `SendMessage`로 완료 에이전트에 묻도록 한 안내: 규칙 변경 없음. (327) R009 「Result Aggregation」의 결과 회수 절차와 방향이 같습니다.

**Action items**: (327) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않으며, [가설]로 남긴 항목은 해당 판정 기준을 충족하는 실측이 생길 때 다음 절에서 다룹니다.

## v2.1.328 (2026-11-19)

> Issue: #1976 — Claude Code v2.1.328 compatibility documentation
> (328) 이슈 본문의 `- ` 항목 수와 릴리즈 본문의 `- ` 항목 수는 각각 144건으로 일치하며 불일치는 0건입니다(출처: `.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.328.md`, 이슈 측 수치는 그 파일의 기록을 인용했고 재계수하지 않았습니다). (328) 릴리즈 측은 `gh release view v2.1.328 -R anthropics/claude-code --json body --jq .body | grep -c '^- '`가 144였고, 게시 시각은 `gh release view v2.1.328 -R anthropics/claude-code --json publishedAt --jq .publishedAt`의 `2026-11-19T01:14:04Z`입니다. (328)
> (328) 이 절의 범위 상한은 v2.1.328입니다. (328) v2.1.329 릴리즈가 존재하므로(비교 파일의 `gh release view v2.1.329 -R anthropics/claude-code --json tagName` 기록) 그 이후 변경은 각 버전의 자체 절이 다룹니다. (328)
> (328) 이 절의 저장소 측정은 삽입 전(94328efb, `git log -1 --format='%h %s' 94328efb` 출력 `94328efb Merge pull request #1971 from baekenough/release/v2.0.26`) 기준이며 명령은 `git grep <pattern> 94328efb -- <pathspec>` 또는 `git show 94328efb:<path>` 형식입니다. (328) 이 절에서 표준 pathspec은 `.claude CLAUDE.md guides ':(glob)src/**' ':(glob)templates/**'`이며 이하 `<PS>`로 적습니다. (328)

### 권한·permission mode·auto mode

- CHANGELOG 원문: "Added auto mode for Claude Opus 4.6 and Sonnet 4.6 on Amazon Bedrock, Google Cloud's Agent Platform, Microsoft Foundry and Claude apps gateway; interactive sessions with no permission mode start in it"
  (328) Amazon Bedrock, Google Cloud Agent Platform, Microsoft Foundry, Claude apps gateway에서 Opus 4.6·Sonnet 4.6용 auto mode가 추가되었고, 권한 모드가 지정되지 않은 대화형 세션은 auto mode로 시작합니다. (328) 측정: `git show 94328efb:.claude/settings.json`을 python JSON으로 파싱하면 최상위 키는 `enableAllProjectMcpServers`, `hooks`, `outputStyle`, `permissions`, `skillOverrides`, `statusLine`이며 `permissions.defaultMode`는 `bypassPermissions`입니다. (328) 이 값은 CC 2.1.257+에서 프로젝트 범위에서는 무시되므로(R010 「Universal bypassPermissions」 Self-Check 1) 실제 시작 모드는 사용자·managed 설정과 실행 플래그가 정합니다. (328) 이 저장소의 실행 환경이 위 제공자인지는 측정하지 않았습니다 [가설: Anthropic API 환경이면 해당 없음; 판정 기준: R010 Self-Check 1의 `jq` 실측과 제공자 환경 변수 확인]. (328)
- CHANGELOG 원문: "Changed plan mode and Bash prompts for Opus 4.6 and Sonnet 4.6 on third-party providers to use and offer auto mode, as on newer models; `disableAutoMode` turns both off"
  (328) Opus 4.6·Sonnet 4.6의 제3자 제공자용 plan mode와 Bash 프롬프트가 더 새로운 모델처럼 auto mode를 사용·제안하도록 바뀌었으며 `disableAutoMode`가 둘 다 끕니다. (328) 측정: `git grep -n -i -F 'disableAutoMode' 94328efb -- .claude wiki`는 `.claude/rules/MUST-permissions.md` 172행과 `wiki/rules/r002.md` 87행의 2줄에서 적중했습니다. (328) 앞 파일의 적중은 HTML 주석 안이어서 주석 제거 텍스트(python `re.sub(r'<!--.*?-->','',t,flags=re.S)` 적용 후 `re.findall`)의 가시 일치는 0건이었으므로, 자동 주입되는 `MUST-permissions.md` 본문은 이 설정을 담고 있지 않습니다. (328) 영향은 위 항목과 같은 판정 기준으로 둡니다 [가설: 제3자 제공자 환경에 한정]. (328)
- CHANGELOG 원문: "Fixed auto mode failing every turn outside Claude Desktop with `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS` set behind a gateway rejecting betas, on Bedrock, Agent Platform, Foundry or Claude apps gateway"
  (328) `CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS`가 설정된 채 베타를 거부하는 게이트웨이 뒤에서, Claude Desktop 밖의 auto mode가 매 턴 실패하던 결함이 수정되었습니다. (328) 측정: `git grep -c -F 'DISABLE_EXPERIMENTAL_BETAS' 94328efb -- <PS>`는 `guides/claude-code/15-version-compatibility.md`와 `templates/guides/claude-code/15-version-compatibility.md`에서 각 2건이며, 관측한 범위(위 명령)에서 `.claude/`와 `src/`의 실행 경로에는 일치가 없었습니다. (328)

### 훅

- CHANGELOG 원문: "Added `"onFailure": "block"` for `mcp_tool` hooks, as for command and HTTP hooks: a hook whose call fails blocks the action"
  (328) `mcp_tool` 훅에도 command·HTTP 훅처럼 `"onFailure": "block"`을 쓸 수 있게 되어, 호출이 실패한 훅이 해당 동작을 차단합니다. (328) 측정: `git show 94328efb:.claude/settings.json` python 파싱에서 `hooks.*[].hooks[].type` 집합은 `['command', 'prompt']`이므로 `mcp_tool` 유형 훅은 배선되지 않았습니다. (328) `.claude/hooks/hooks.json` 576행의 `mcp_tool` 일치는 훅 유형이 아니라 matcher 식(`mcp_tool_name matches "mcp__playwright__.*" || …`)입니다. (328) `git grep -c -F 'onFailure' 94328efb -- <PS>`는 가이드 15번 문서와 그 템플릿 사본에서 각 4건이었고(대조: `-i -F`는 6개 파일, 추가 4개는 `.claude/skills/java-best-practices/SKILL.md`, `guides/java/modern-java.md`와 각 템플릿 사본), 실행 경로에는 일치가 없었습니다. (328) 명령 형태 대조: `git grep -c -F '"type": "command"' 94328efb -- .claude/settings.json .claude/hooks/hooks.json`은 hooks.json 67건, settings.json 68건이었습니다. (328)
- CHANGELOG 원문: "Added `CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME`, which lets a host stop `claude -p --resume` and `--continue` from running a tool call that a hook deferred"
  (328) `CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME`으로 호스트가 `claude -p --resume`과 `--continue`가 훅이 보류(defer)한 도구 호출을 실행하지 못하게 막을 수 있습니다. (328) 측정: `git grep -c -F 'CLAUDE_CODE_DISABLE_DEFERRED_TOOL_RESUME' 94328efb -- <PS>`는 0개 파일이며 `-i -F`와 `-i -P 'disable[ _-]?deferred[ _-]?tool[ _-]?resume'`도 0개 파일이었습니다. (328) `git grep -c -F -e '--resume' 94328efb -- .claude/hooks .claude/skills ':(glob)src/**'`도 0개 파일이고 `--continue`도 같았으며(대조: 같은 pathspec의 `git grep -c -F 'claude -p'`는 18개 파일), 훅 결정값 보류의 사용은 `git grep -n -i -F 'defer' 94328efb -- .claude/hooks .claude/settings.json`이 `.claude/hooks/scripts/stuck-detector.sh` 68행 주석(영문 "defers", 다른 의미) 1줄만 적중시킨 관측 범위에서 없었습니다. (328) [가설: 보류 훅이 없으므로 영향 없음; 판정 기준: 훅이 `defer` 결정을 반환하는 경로가 생기는 시점에 재측정]. (328)
- CHANGELOG 원문: "Changed managed `PostToolUse` hooks to no longer fire for calls refused before they ran: no log entry, rewrite, block or stop there; `PostToolBatch` gets most, not marked as refused"
  (328) managed `PostToolUse` 훅이 실행되기 전에 거부된 호출에는 더 이상 발화하지 않아 로그 기록·재작성·차단·중지가 일어나지 않으며, `PostToolBatch`는 대부분을 받되 거부 표시 없이 받습니다. (328) 측정: `git show 94328efb:.claude/settings.json` python 파싱에서 `PostToolUse` matcher 항목은 17개, 그 안의 훅은 17개이고 모두 프로젝트 설정입니다. (328) managed 설정에서 `PostToolUse`를 배선한 환경은 측정하지 않았습니다 [가설: 이 변경의 직접 대상은 managed 설정이므로 프로젝트 훅 17개는 해당 없음; 판정 기준: managed 설정의 `PostToolUse` 배선 실측]. (328)
- CHANGELOG 원문: "Changed a shell command rewritten by a PermissionRequest hook to a sandbox-excluded command to run outside the sandbox"
  (328) PermissionRequest 훅이 셸 명령을 sandbox 제외 명령으로 다시 쓰면 그 명령이 sandbox 밖에서 실행되도록 바뀌었습니다. (328) 측정: python 파싱에서 `'PermissionRequest' in d['hooks']`는 False, `'PostToolUse' in d['hooks']`(대조)는 True이며, `git grep -c -i -F -e 'PermissionRequest' 94328efb -- .claude/settings.json .claude/hooks ':(glob)src/**'`는 0개 파일이었습니다(대조: 같은 pathspec의 `git grep -c -F PostToolUse`는 19개 파일). (328) 따라서 관측한 범위(위 명령)에서 이 저장소는 PermissionRequest 훅을 배선하지 않았습니다. (328)
- CHANGELOG 원문: "Fixed agent hooks running past their timeout while compacting after a request was refused as too large"
  (328) 요청이 너무 크다고 거부된 뒤 compaction 중에 agent 훅이 타임아웃을 넘겨 실행되던 결함이 수정되었습니다. (328) 측정: 위 python 파싱의 `settings.json` 훅 유형 집합이 `['command', 'prompt']`이고 `git grep -c -F '"type": "agent"' 94328efb -- .claude/settings.json .claude/hooks/hooks.json ':(glob)src/**'`가 0개 파일(rc 1)이었으므로, 관측한 범위(위 두 측정)에서 agent 유형 훅은 배선되지 않았습니다. (328) 공백 없는 `"type":"agent"` 표기는 grep으로 측정하지 않았고 python 파싱이 이를 대신합니다. (328)
- CHANGELOG 원문: "Fixed `/goal` removing a skill's Stop hook, or ending early on another hook's result, when both had the same wording"
  (328) 두 훅의 문구가 같을 때 `/goal`이 skill의 Stop 훅을 제거하거나 다른 훅의 결과에 일찍 끝나던 결함이 수정되었습니다. (328) 측정: `git ls-tree -r --name-only 94328efb -- .claude/skills`의 `/SKILL.md` 114개를 python으로 프론트매터 파싱한 결과 `^hooks:` 보유는 0개였습니다(대조: 같은 파싱의 `allowed-tools` 변형 정규식은 2개 적중). (328) `.claude/skills/fsd/SKILL.md` 16행은 `/goal "모든 이슈가 처리될 때까지" /loop "/pipeline auto-dev -> /homework"` 형태로 `/goal`을 씁니다. (328) 따라서 skill 정의의 Stop 훅이 제거되는 경로는 관측한 범위(위 파싱)에 없으나, 프로젝트 `settings.json`의 Stop 훅(python 파싱 6개)이 서로 같은 문구일 때의 조기 종료는 측정하지 않았습니다 [가설: 훅 결과 문구가 동일한 경우만 해당; 판정 기준: `/goal` 사용 세션에서 Stop 훅 출력 문구 중복 여부 실측]. (328)
- CHANGELOG 원문: "Changed Code Mode to no longer run UserPromptSubmit hooks, managed ones included, on scripts' output; to redact that output, use a PostToolUse hook with `updatedToolOutput`"
  (328) Code Mode가 스크립트 출력에 대해 UserPromptSubmit 훅(managed 포함)을 더 이상 실행하지 않으며, 그 출력을 가리려면 `updatedToolOutput`을 쓰는 PostToolUse 훅을 써야 합니다. (328) 측정: `git grep -c -i -P 'code[ _-]?mode' 94328efb -- <PS>`는 0개 파일이고 `-F 'Code Mode'`와 `-i -F 'Code Mode'`도 0개 파일이었으며 `updatedToolOutput`(`-F`, `-i -F`, `-i -P 'updated[ _-]?tool[ _-]?output'`)도 모두 0개 파일이었습니다. (328) 프로젝트 `UserPromptSubmit` 훅은 python 파싱으로 4개이며 `user-prompt-preprocessor.sh`, `r007-r008-drift-advisor.sh`, `session-autofix-prompt.sh`, `fail-axis-cause-advisor.sh`입니다. (328) [가설: Code Mode를 쓰지 않으므로 영향 없음; 판정 기준: Code Mode 사용 세션에서 R007/R008 advisor 계수 확인]. (328)

### 서브에이전트·Agent·백그라운드

- CHANGELOG 원문: "Fixed effort being turned off for a subagent's model for the session if Bedrock, Google Cloud's Agent Platform or Foundry refused its progress summary's effort setting (regression in 2.1.327)"
  (328) 2.1.327에서 생긴 회귀가 수정되어, Bedrock·Google Cloud Agent Platform·Foundry가 서브에이전트 진행 요약의 effort 설정을 거부해도 그 서브에이전트 모델의 effort가 세션 동안 꺼지지 않습니다. (328) 측정: `git ls-tree -r --name-only 94328efb -- .claude/agents` 중 `.md` 파일 51개(에이전트 50 + `souls/lang-golang-expert.soul.md` 1)를 python으로 프론트매터 파싱한 결과 `effort:` 보유는 49개였습니다. (328) 해당 제공자 환경인지는 측정하지 않았습니다 [가설: Anthropic API 환경이면 해당 없음; 판정 기준: 위 auto mode 항목과 같은 제공자 확인]. (328)
- CHANGELOG 원문: "Fixed the model saying background agents were still running after an SDK interrupt had stopped them"
  (328) SDK 인터럽트가 백그라운드 에이전트를 멈춘 뒤에도 모델이 그것들이 아직 실행 중이라고 말하던 결함이 수정되었습니다. (328) 측정: 위 51개 `.md` 프론트매터 파싱에서 `background:` 키 보유는 0개였습니다(파싱한 키는 `effort`, `hooks`, `isolation`, `background`, `permissionMode`, `memory`, `maxTurns`이며 `effort` 49, `permissionMode` 49, `memory` 48, `isolation` 1이 적중했습니다). (328) [가설: 이 저장소의 SDK 인터럽트 경로는 사용하지 않으므로 영향 없음; 판정 기준: SDK 호스트 경유 세션 존재 여부 확인]. (328)
- CHANGELOG 원문: "Changed subagents in `claude -p`, the Agent SDK, desktop and VS Code to wait for their own subagents by default when `CLAUDE_CODE_FORK_SUBAGENT=0` is set"
  (328) `CLAUDE_CODE_FORK_SUBAGENT=0`이 설정되면 `claude -p`, Agent SDK, 데스크톱, VS Code의 서브에이전트가 기본적으로 자신의 서브에이전트를 기다리도록 바뀌었습니다. (328) 측정: `git grep -c -F 'CLAUDE_CODE_FORK_SUBAGENT' 94328efb -- <PS>`는 가이드 15번 문서와 그 템플릿 사본에서 각 3건(2개 파일)이며 `-i -F`와 `-i -P 'fork[ _-]?subagent'`도 2개 파일로 같았습니다. (328) 관측한 범위(위 명령)에서 `.claude/`와 `src/`의 실행 경로는 이 변수를 쓰지 않습니다. (328) 사용자 환경의 이 변수 값은 측정하지 않았습니다 [가설: 미설정이면 영향 없음; 판정 기준: 무인 실행 환경의 `env` 실측]. (328)
- CHANGELOG 원문: "Changed `claude -p` with `CLAUDE_CODE_FORK_SUBAGENT=0` to count a background subagent and those it waits for against one 10-minute wait; raise `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS` for longer chains"
  (328) `CLAUDE_CODE_FORK_SUBAGENT=0`인 `claude -p`는 백그라운드 서브에이전트와 그것이 기다리는 서브에이전트를 하나의 10분 대기에 함께 세며, 더 긴 체인에는 `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS`를 올려야 합니다. (328) 측정: `git grep -c -F 'CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS' 94328efb -- <PS>`는 0개 파일이며 `-i -F`와 `-i -P 'print[ _-]?bg[ _-]?wait'`도 0개 파일이었습니다(대조: 위 `CLAUDE_CODE_FORK_SUBAGENT` 명령은 같은 pathspec에서 2개 파일 적중). (328) [가설: 이 변수가 미설정인 환경이면 영향 없음; 판정 기준: `/fsd` 무인 `claude -p` 실행 환경의 `env` 실측]. (328)
- CHANGELOG 원문: "Improved starting several in-process teammates at once: far fewer now fail with "Lock file is already being held""
  (328) 여러 in-process 팀원을 동시에 시작할 때 "Lock file is already being held" 오류로 실패하는 경우가 크게 줄었습니다. (328) 측정: `git grep -c -F 'in-process' 94328efb -- .claude/rules/MUST-agent-teams.md`는 3건이고 `git grep -c -F 'Lock file is already' 94328efb -- <PS>`는 0개 파일이었습니다(`-i -F`와 `-i -P 'lock[ _-]?file[ _-]?is[ _-]?already'`도 0개 파일). (328) CLAUDE.md 「Agent Teams」 서술상 `TeamCreate`는 현행 환경에서 도구 목록에 미등록이어서 R018은 비활성입니다(이 절에서 재측정하지 않았습니다). (328) [가설: 팀원 스폰 경로가 비활성이므로 영향 없음; 판정 기준: `TeamCreate`가 도구 목록에 등록되는 시점의 실측]. (328)
- CHANGELOG 원문: "Changed `/list-agents` to show its list to you alone; Claude lists sessions itself when needed"
  (328) `/list-agents`가 목록을 사용자에게만 보여주도록 바뀌었으며, 필요할 때 Claude는 스스로 세션을 나열합니다. (328) 측정: `git grep -c -F '/list-agents' 94328efb -- <PS>`는 0개 파일이었고 `-i -F`와 `-i -P '/list[ _-]?agents'`도 0개 파일이었습니다(대조: `git grep -c -F '/loop' 94328efb -- <PS>`는 6개 파일). (328) 따라서 관측한 범위(위 명령)에서 이 저장소는 이 명령에 의존하지 않습니다. (328)

### 컨텍스트 창·compaction

- CHANGELOG 원문: "Fixed automatic compaction reusing the session's earlier system prompt instead of rebuilding it the way `/compact` does"
  (328) 자동 compaction이 `/compact`처럼 시스템 프롬프트를 다시 만들지 않고 세션의 이전 시스템 프롬프트를 재사용하던 결함이 수정되었습니다. (328) 측정: python 파싱에서 `.claude/settings.json`의 `PreCompact` 훅은 command 1개(`task-state-precompact.sh`), `PostCompact` 훅은 prompt 1개(`Context compacted. RULES ACTIVE.`로 시작)였습니다(v2.0.51에서 제거). (328) R021은 압축 후 재주입의 보장 경로를 `SessionStart`(matcher `compact`)로 두고 PostCompact를 효과 미보장으로 서술합니다. (328) 자동 compaction 직후의 규칙·CLAUDE.md 로드가 이 수정으로 달라지는지는 측정하지 않았습니다 [가설: 시스템 프롬프트 재구성이 압축 후 지시 유지에 유리할 수 있음; 판정 기준: 자동 compaction 직후 첫 응답의 R007 헤더 유지 여부를 transcript에서 실측]. (328)

### 예약 실행·/loop

- CHANGELOG 원문: "Fixed saving a scheduled task erasing the project's other saved tasks when the scheduled tasks file can't be read, on third-party providers or with telemetry or feature flags turned off"
  (328) 예약 작업 파일을 읽을 수 없을 때, 제3자 제공자이거나 telemetry·feature flag를 끈 환경에서 예약 작업 하나를 저장하면 프로젝트의 다른 저장된 작업이 지워지던 결함이 수정되었습니다. (328) 측정: `git ls-tree --name-only 94328efb .claude/scheduled_tasks.json | wc -l`은 0이고 `git ls-tree -r --name-only 94328efb | grep -c -i -E 'scheduled_tasks'`도 0이었습니다(대조: 같은 `git ls-tree -r --name-only 94328efb | grep -c -F '.claude/settings.json'`는 2). (328) `git show 94328efb:.gitignore | grep -n -i 'scheduled'`는 일치가 없었습니다. (328) `/loop`는 `git grep -c -F '/loop' 94328efb -- .claude/skills/fsd/SKILL.md`가 7건입니다. (328) 로컬에 미추적 상태로 존재하는 예약 작업 파일은 측정하지 않았습니다 [가설: `/fsd`의 `/loop`는 세션 범위여서 파일 영향이 작음; 판정 기준: 로컬 `.claude/scheduled_tasks.json` 존재 여부 `command ls -la` 확인]. (328)
- CHANGELOG 원문: "Fixed a scheduled task with a typo in the project's scheduled tasks file being deleted the next time that file was saved"
  (328) 프로젝트 예약 작업 파일에 오타가 있는 예약 작업이 그 파일의 다음 저장 때 삭제되던 결함이 수정되었습니다. (328) 위 항목과 같은 측정(`git ls-tree` 결과 추적 파일 0개)을 따르며 영향 판정도 위 [가설]과 같은 기준으로 둡니다. (328)

### Bash·sandbox

- CHANGELOG 원문: "Fixed Bash commands in zsh stopping with a "not found" error at a word that starts with `=`, such as `echo ====` or `[ a == b ]`; `=cmd` no longer expands to a command's path"
  (328) zsh의 Bash 명령이 `echo ====`나 `[ a == b ]`처럼 `=`로 시작하는 단어에서 "not found" 오류로 멈추던 결함이 수정되었고, `=cmd`가 더 이상 명령 경로로 확장되지 않습니다. (328) 측정: `git grep -c -F '=cmd' 94328efb -- .claude/rules CLAUDE.md`는 `.claude/rules/MAY-optimization.md` 1건뿐이며(관측한 범위: 그 명령) 주석 제거 텍스트의 가시 일치도 1건입니다. (328) 이 줄이 R005의 zsh `=` 시작 단어 서술입니다. (328) 프로브: 이 도구 셸(`ZSH_VERSION`=5.9)에서 `echo ====; [ a == b ]`를 실행하자 `====`가 출력되고 `[ a == b ]`는 오류 없이 종료 코드 1(거짓)이었으며 `claude --version`은 `2.1.330 (Claude Code)`였습니다. (328) 실행 중인 세션의 CC 버전이 이 출력과 같다는 점은 확인하지 않았습니다 [가설: 현재 세션이 2.1.328 이상이어서 수정이 반영됨; 판정 기준: 세션 시작 로그의 버전 확인]. (328)
- CHANGELOG 원문: "Fixed the Bash sandbox on Linux renaming `.git/HEAD` after each command when the branch name is not valid UTF-8"
  (328) 브랜치 이름이 유효한 UTF-8이 아닐 때 Linux의 Bash sandbox가 명령마다 `.git/HEAD`의 이름을 바꾸던 결함이 수정되었습니다. (328) 측정: python 파싱에서 `'sandbox' in d`(`.claude/settings.json`)는 False였고 `git grep -c -i -F -e 'sandbox' 94328efb -- .claude/settings.json .claude/hooks ':(glob)src/**'`는 0개 파일이었습니다. (328) [가설: Linux에서 sandbox를 켠 환경에 한정되며 이 저장소의 브랜치명은 ASCII이므로 영향 없음; 판정 기준: 그 환경에서 `git branch --list`의 이름 인코딩 확인]. (328)
- CHANGELOG 원문: "Changed how a sandbox that can't start is reported, unless `sandbox.failIfUnavailable` is set: the next sandboxed Bash command is refused and says that the sandbox is off for the session"
  (328) `sandbox.failIfUnavailable`이 설정되지 않은 경우, 시작할 수 없는 sandbox의 보고 방식이 바뀌어 다음 sandbox Bash 명령이 거부되며 그 세션에서 sandbox가 꺼져 있음을 알려줍니다. (328) 측정: `git grep -c -F 'failIfUnavailable' 94328efb -- <PS>`는 0개 파일이고 `-i -F`는 6개 파일(`.claude/rules/MUST-agent-design.md`, `guides/harness-engineering/README.md`, `guides/middleware-patterns/README.md`와 각 템플릿 사본)이었습니다. (328) 그중 확인한 3줄(`.claude/rules/MUST-agent-design.md` 205행, `guides/harness-engineering/README.md` 105·333행)은 `sandboxFailIfUnavailable` 철자이며 변경 문구의 `sandbox.failIfUnavailable`과 다릅니다. (328) 두 이름이 같은 설정인지는 확인하지 않았습니다 [가설: 별개의 에이전트 프론트매터 필드 표기일 수 있음; 판정 기준: 공식 설정 문서의 키 이름 대조]. (328)

### MCP

- CHANGELOG 원문: "Fixed MCP tools whose input schema starts with `anyOf`, `oneOf` or `allOf` going missing on third-party providers or with telemetry or feature flags turned off"
  (328) 제3자 제공자이거나 telemetry·feature flag를 끈 환경에서 입력 스키마가 `anyOf`, `oneOf`, `allOf`로 시작하는 MCP 도구가 사라지던 결함이 수정되었습니다. (328) 측정: `git show 94328efb:.mcp.json`의 `mcpServers`는 `eraser` 1개(type `http`)이고 `.claude/settings.json`에는 `enableAllProjectMcpServers`가 1건입니다(`git grep -c -F 'enableAllProjectMcpServers' 94328efb -- .claude/settings.json`). (328) `eraser` 서버 도구의 입력 스키마 형태는 측정하지 않았습니다 [가설: 해당 환경에서만 영향; 판정 기준: 해당 환경에서 `eraser` 도구 목록 실측]. (328)
- CHANGELOG 원문: "Fixed an MCP tool with an invalid input schema failing requests on third-party providers or with telemetry or feature flags turned off; the tool is now left out and Claude is told why"
  (328) 제3자 제공자이거나 telemetry·feature flag를 끈 환경에서 입력 스키마가 잘못된 MCP 도구가 요청을 실패시키던 결함이 수정되어, 그 도구는 제외되고 Claude가 이유를 전달받습니다. (328) 측정은 위 항목의 `.mcp.json` 서버 1개(`eraser`)와 같으며 스키마 유효성은 측정하지 않았습니다 [가설: 위 항목과 같은 판정 기준]. (328)
- CHANGELOG 원문: "Changed `deniedMcpServers` entries of the form `claude.ai <name>` to apply to that connector in cloud and self-hosted runner sessions too"
  (328) `claude.ai <name>` 형식의 `deniedMcpServers` 항목이 클라우드와 self-hosted runner 세션에서도 그 커넥터에 적용되도록 바뀌었습니다. (328) 측정: `git grep -c -i -P 'denied[_ -]?mcp[_ -]?servers' 94328efb -- <PS>`는 가이드 15번 문서와 그 템플릿 사본에서 각 1건(2개 파일)이며, `git grep -c -i -F 'deniedMcpServers' 94328efb -- .claude/settings.json .mcp.json`은 일치가 없었습니다(rc 1). (328) 관측한 범위(위 명령)에서 프로젝트 설정은 이 키를 쓰지 않습니다. (328)

### claude -p·SDK·무인 실행

- CHANGELOG 원문: "Improved `claude -p` text output to say on stderr when a message from another session is held or dropped, and how to allow it"
  (328) `claude -p` 텍스트 출력이 다른 세션의 메시지가 보류되거나 버려질 때 stderr로 그 사실과 허용 방법을 알려줍니다. (328) 측정: `git grep -c -F 'claude -p' 94328efb -- .claude/hooks .claude/skills ':(glob)src/**'`는 18개 파일에서 적중했고, `.claude/skills/fsd/SKILL.md` 134행은 마커를 미리 만들 수 없는 `claude -p`·예약 실행 경로에 `OMCUSTOM_UNATTENDED=1`을 대체로 둡니다. (328) 교차 세션 메시지 사용은 측정하지 않았습니다 [가설: 이 저장소의 무인 실행은 다른 세션 메시지에 의존하지 않음; 판정 기준: `SendMessage` 사용 경로 실측]. (328)
- CHANGELOG 원문: "Improved `claude -p` and SDK sessions to fetch managed-settings plugins that have their own git repository, in the background, for a later session"
  (328) `claude -p`와 SDK 세션이 자체 git 저장소를 가진 managed-settings 플러그인을 백그라운드에서 가져와 이후 세션에 쓰도록 개선되었습니다. (328) 측정: `git grep -c -i -P 'enabled[ _-]?plugins|known[ _-]?marketplaces' 94328efb -- .claude/settings.json .claude/hooks/hooks.json`은 일치가 없었습니다(rc 1). (328) 관측한 범위(위 명령)에서 프로젝트 설정은 플러그인을 선언하지 않으며 managed 설정은 측정하지 않았습니다. (328)
- CHANGELOG 원문: "Improved how soon managed-settings plugins from a git marketplace load on a fresh machine in `claude -p`, SDK and Claude Desktop sessions; a short run may exit up to 30 seconds later"
  (328) 새 머신의 `claude -p`, SDK, Claude Desktop 세션에서 git 마켓플레이스의 managed-settings 플러그인이 더 빨리 로드되도록 개선되었으며, 짧은 실행은 최대 30초 늦게 종료될 수 있습니다. (328) 위 항목과 같은 측정을 따릅니다. (328) `claude -p` 호출부(위 18개 파일)의 타임아웃 값은 측정하지 않았습니다 [가설: 30초 이내 타임아웃을 두는 호출부만 영향; 판정 기준: 18개 파일의 `claude -p` 호출 timeout 실측]. (328)
- CHANGELOG 원문: "Fixed `CLAUDE_STREAM_IDLE_TIMEOUT_MS` not lengthening the 5-minute connection limit on gateways, custom base URLs and cloud providers"
  (328) 게이트웨이, 사용자 지정 base URL, 클라우드 제공자에서 `CLAUDE_STREAM_IDLE_TIMEOUT_MS`가 5분 연결 제한을 늘리지 못하던 결함이 수정되었습니다. (328) 측정: `git grep -c -F 'CLAUDE_STREAM_IDLE_TIMEOUT_MS' 94328efb -- <PS>`는 0개 파일이며 `-i -F`와 `-i -P 'stream[ _-]?idle[ _-]?timeout'`도 0개 파일이었습니다(대조: `CLAUDE_CODE_FORK_SUBAGENT` 명령은 같은 pathspec에서 2개 파일 적중). (328) 따라서 관측한 범위(위 명령)에서 이 저장소는 이 변수를 쓰지 않습니다. (328)

### 스킬·슬래시 명령

- CHANGELOG 원문: "Changed `/code-review` on most models to report only bugs and CLAUDE.md violations; run `/simplify` for reuse, simplification and efficiency cleanups"
  (328) 대부분의 모델에서 `/code-review`가 버그와 CLAUDE.md 위반만 보고하도록 바뀌었으며, 재사용·단순화·효율 정리는 `/simplify`로 실행해야 합니다. (328) 측정: `git grep -n -F '/code-review' 94328efb -- .claude CLAUDE.md ':(glob)src/**'`는 2줄이며 `.claude/rules/SHOULD-verification-ladder.md` 55행(v2.1.232+ 노트)과 `.claude/skills/crg-integration/SKILL.md` 154행입니다. (328) 뒤의 줄은 `tirth8205/code-review-graph` URL이어서 CC 명령이 아닙니다. (328) 앞 줄은 HTML 주석 안이어서 주석 제거 텍스트의 가시 일치는 `/code-review` 0건, `/simplify` 0건이었으므로(같은 python 방법), 자동 주입되는 R023 본문은 `/code-review`의 보고 범위에 의존하지 않습니다. (328) 다만 `git grep -c -F '/simplify' 94328efb -- <PS>`는 가이드 15번 문서와 그 템플릿 사본의 12건씩뿐이어서 `.claude/skills`에는 `/simplify` 호출 경로가 없습니다(관측한 범위: 그 명령). (328)
- CHANGELOG 원문: "Changed `/code-review` to mark each finding Important, Pre-existing or Nit on most models, and to end each summary with a suggested fix; a clean review's list now reads "Code review found no issues.""
  (328) 대부분의 모델에서 `/code-review`가 각 발견을 Important, Pre-existing, Nit로 표시하고 요약을 제안된 수정으로 끝내며, 문제가 없는 리뷰의 목록은 "Code review found no issues."로 표시됩니다. (328) 위 항목의 측정과 같으며, 이 표기를 파싱하는 저장소 코드는 `git grep -c -F 'Code review found' 94328efb -- .claude/hooks ':(glob)src/**'`가 0개 파일이어서 관측한 범위(그 명령)에서 없습니다. (328)

### 기타 항목

- (328) 이 릴리즈 본문의 `- ` 줄 전체는 144건이며(계수 구간: `gh release view v2.1.328 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `grep -c '^- '`; 로컬 본문 파일 `.claude/outputs/sessions/2026-11-23/cc-release-body-2.1.328.md`에 같은 명령을 적용해도 144건), 이 절이 위에서 다룬 항목은 31건(권한 3 + 훅 7 + 서브에이전트 6 + compaction 1 + 예약 2 + Bash·sandbox 3 + MCP 3 + `claude -p`·SDK 4 + 스킬·명령 2 = 31; 인용 31줄이 릴리즈 본문의 서로 다른 31개 `- ` 줄과 전체 줄 일치함을 `grep -n -x -F -f`로 확인)이므로 그 밖의 항목은 113건입니다(144 - 31 = 113). (328) 나머지는 self-hosted runner, Code Mode 개별 수정, Remote Control·클라우드 세션, 터미널 입력·렌더링·키 처리, `/plugin`·`/usage` 등 TUI 수정, VS Code·Desktop, OpenTelemetry, Windows·Linux 플랫폼, 크래시 수정, `/bug`·`/export` 등 보조 명령 항목이며 이 저장소 측정 대상이 아닙니다 [가설: 직접 영향 경로 미관측]. (328)

### 규칙 반영 판정

- (328) R005 zsh `=` 시작 단어(`MAY-optimization.md`): v2.0.27에서 그 문장을 같은 자리에서 좁혔습니다. (328) 94328efb의 그 문장은 조건 없는 현재형 사실 진술인데, CC 2.1.330 Bash 도구에서 `echo ====`는 `====`를 출력하고 rc=0이었고 `zsh -c 'echo ===='`는 `zsh:1: === not found`를 출력했으므로(2026-11-23 오케스트레이터 측정) CC ≥ 2.1.328 Bash 도구에서는 거짓입니다.
- (328) R002/R010 auto mode·`disableAutoMode`: 규칙 변경 없음. (328) 가시 규칙 본문에 `disableAutoMode` 서술이 없고(주석 제거 텍스트 0건) 영향이 제3자 제공자 환경 한정 [가설]이며, R010 Self-Check 1의 유효 모드 실측 절차가 이미 일반형입니다.
- (328) R023 `/code-review` 변경: 규칙 변경 없음. (328) 가시 본문이 `/code-review`와 `/simplify`를 담고 있지 않습니다(주석 제거 텍스트 0건).
- (328) R021 압축 후 재주입: 규칙 변경 없음. (328) 보장 경로가 `SessionStart`(compact)라는 현행 서술은 자동 compaction 수정으로 바뀌지 않으며, 효과는 미측정 [가설]입니다.
- (328) `/fsd`의 `/loop`·예약 작업 저장 수정: 스킬 변경 없음. (328) 추적 파일 0개이며 영향 경로는 미측정 [가설]입니다.
- (328) CLAUDE.md: 변경 없음. (328) 위 R005 항목 외에 이 릴리즈로 에이전트가 지금 행동을 바꿔야 하는 항목은 관측하지 못했습니다(관측한 범위: 위 측정).

**Action items**: (328) 위 「규칙 반영 판정」대로 이 릴리즈에서는 R005의 1문장 외에 규칙·스킬·CLAUDE.md를 고치지 않으며, [가설]로 둔 항목은 판정 기준을 실측한 뒤 후속 이슈에서 다룹니다.

## v2.1.329 (2026-11-19)

> Issue: #1977 — Claude Code v2.1.329 compatibility documentation
> (329) 이슈 본문 `## What's changed` 불릿과 릴리즈 본문 불릿은 130개로 완전히 일치합니다(`.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.329.md`의 비교 결과, 릴리즈 본문 계수 `gh release view v2.1.329 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` = 130). (329) 게시 시각은 `gh release view v2.1.329 -R anthropics/claude-code --json publishedAt --jq .publishedAt` = 2026-11-19T22:14:41Z입니다. (329)
> (329) 스코프 상한 확인: `gh release view v2.1.330 -R anthropics/claude-code --json tagName`은 `{"tagName":"v2.1.330"}`를 반환했으므로 v2.1.330이 존재합니다. (329) 그보다 늦은 릴리즈는 각자의 절에서 다룹니다. (329)
> (329) 이 절의 저장소 측정은 삽입 전(94328efb) 기준이며 명령은 `git grep <pattern> 94328efb -- <pathspec>` 또는 `git show 94328efb:<path>` 형식입니다. (329) 94328efb는 `git log -1 --format='%h %s' 94328efb` = "94328efb Merge pull request #1971 from baekenough/release/v2.0.26"입니다. (329) `git grep`은 HTML 주석 안도 검색하므로, 자동 주입 텍스트에 관한 주장은 주석을 제거한 텍스트(`re.sub(r'<!--.*?-->','',t,flags=re.S)`)로 계수했다고 따로 적었습니다. (329)

### 훅과 trust

- CHANGELOG 원문: "Added a trust dialog warning that says where a folder's hooks are declared"
  (329) 폴더의 훅이 어디에 선언되어 있는지 알려 주는 경고가 trust 대화상자에 추가되었습니다. (329) 94328efb의 추적 `.claude/settings.json`에는 훅이 68개 선언되어 있습니다(`git show 94328efb:.claude/settings.json | jq '[.hooks[][]?.hooks[]?] | length'` = 68, 유형별 `jq -c '[.hooks[][]?.hooks[]?|.type]|group_by(.)|map({(.[0]):length})|add'` = `{"command":67,"prompt":1}`, 67 + 1 = 68). (329) 이 저장소를 새로 열면 이 경고가 훅 선언 위치로 `.claude/settings.json`을 가리킬 것입니다 [가설 — 대화형 첫 실행에서 관측하지 않았습니다. 판정 기준: 새 클론에서 `claude`를 처음 열 때의 trust 대화상자 문구]. (329)
- CHANGELOG 원문: "Added a warning in the conversation, in Claude Desktop and other non-interactive hosts, when hooks in managed settings fail to load"
  (329) Claude Desktop과 다른 비대화형 호스트에서, managed settings의 훅이 로드에 실패하면 대화 안에 경고가 표시되도록 추가되었습니다. (329) 이 저장소의 managed settings는 측정하지 않았습니다 [가설 — 영향이 없습니다. 판정 기준: managed settings 파일의 존재 여부(메타데이터 `command ls -la` 확인)와 그 안의 `hooks` 키]. (329)
- CHANGELOG 원문: "Changed Code Mode so a PreToolUse hook that errors no longer refuses a script's tool call, as outside Code Mode; set `"onFailure": "block"` on a command, HTTP or MCP tool hook that must refuse"
  (329) Code Mode에서 오류를 낸 PreToolUse 훅이 더 이상 스크립트의 도구 호출을 거부하지 않으며(Code Mode 밖과 같은 동작), 반드시 거부해야 하는 훅에는 `"onFailure": "block"`을 설정해야 합니다. (329) 94328efb의 추적 settings에는 PreToolUse 훅이 17개 있고(`git show 94328efb:.claude/settings.json | jq '[.hooks.PreToolUse[]?.hooks[]?]|length'` = 17), `onFailure` 문자열은 이 파일에 없습니다(`git grep -c -F onFailure 94328efb -- .claude/settings.json` 일치 0개, 대소문자·구분자 변형 `git grep -c -i -P 'on[ _-]?failure' 94328efb -- .claude/settings.json`도 0개, 대조 `git grep -c -F SubagentStop 94328efb -- .claude/settings.json` = 2줄). (329) `Code Mode` 언급은 관측한 범위(`git grep -c -i -P 'code[ _-]?mode' 94328efb -- .`)에서 일치 파일이 0개이므로 이 저장소가 Code Mode를 다루는 경로는 관측하지 않았습니다(`git grep -c -i -P 'claude[ _-]?code' 94328efb -- CLAUDE.md` = 6줄로 같은 형태의 명령이 일치함을 대조). (329)
- CHANGELOG 원문: "Changed Stop and SubagentStop hooks to list a Monitor's script as `monitor`, not `shell`, in `background_tasks`"
  (329) Stop과 SubagentStop 훅이 받는 `background_tasks`에서 Monitor의 스크립트가 `shell`이 아니라 `monitor`로 표기됩니다. (329) 94328efb의 settings에는 Stop 훅 6개와 SubagentStop 훅 4개가 있습니다(`jq '[.hooks.Stop[]?.hooks[]?]|length'` = 6, `jq '[.hooks.SubagentStop[]?.hooks[]?]|length'` = 4). (329) `background_tasks`를 포함한 파일은 `.claude/hooks` 아래 3개이며(`git grep -l -F background_tasks 94328efb -- .claude/hooks | wc -l` = 3, 대소문자·구분자 변형 `-i -P 'background[ _-]?tasks'`도 3, 대조 `git grep -l -F SubagentStop 94328efb -- .claude/hooks | wc -l` = 8), 그중 `session-reflection.sh`만 이 값을 처리합니다. (329) 그 처리 구간 두 곳은 `.status`로 running·pending·in_progress 항목을 고르며(`git grep -c -P 'select\(\.status\??\s*==\s*"running"' 94328efb -- .claude/hooks/scripts/session-reflection.sh` = 2줄), 구간 안의 `.type`·`.kind` 참조는 0개입니다(구간 문자열을 python `re.findall(r'\.(type|kind)\b',…)`로 계수, `.status` 참조는 같은 구간에서 3개와 4개로 대조). (329) 나머지 두 파일(`subagent-failure-advisor.sh`, `task-outcome-recorder.sh`)의 일치는 `#`로 시작하는 주석 줄입니다. (329) 세 파일에서 `monitor`를 대소문자 무시로 찾은 결과는 0건이었으므로(`git grep -c -i -P 'monitor' 94328efb -- <세 파일>` rc=1) 표기 변경이 이 훅들의 판정을 바꿀 경로는 관측하지 않았습니다. (329) 다만 Monitor 항목의 `status` 값이 어떻게 표기되는지는 측정하지 않았습니다 [가설 — dangling 계수에 변화가 없습니다. 판정 기준: Monitor 실행 중 SubagentStop 페이로드의 `background_tasks[].status`]. (329)

### 예약 실행·/loop·/tasks

- CHANGELOG 원문: "Added this session's scheduled tasks, `/loop` wakeups, the goal and this conversation's forks to `/tasks`; x stops one after asking"
  (329) 이 세션의 예약 작업, `/loop` 깨움, goal, 이 대화의 fork가 `/tasks`에 추가되었고 x 키는 확인 후 하나를 중지합니다. (329) `/tasks`는 94328efb에서 `.claude`·`CLAUDE.md`·`src`를 합쳐 한 파일에서만 일치하며(`git grep -c -i -P '/tasks\b' 94328efb -- .claude CLAUDE.md ':(glob)src/**'` = `.claude/rules/SHOULD-hud-statusline.md` 1줄), 주석을 제거하면 가시 본문 일치는 0입니다(python 계수: 원문 1, 가시 0). (329) 따라서 이 변경이 규칙의 가시 지시를 바꾸지는 않습니다. (329)
- CHANGELOG 원문: "Changed saved scheduled tasks: in new signed-in sessions, most saved by earlier versions need scheduling again, though `--resume` of their own session still runs them"
  (329) 새로 로그인한 세션에서는 이전 버전이 저장한 예약 작업 대부분을 다시 예약해야 하고, 그 작업을 만든 세션을 `--resume`하면 계속 실행됩니다. (329) `/fsd`의 루프 경로는 `/loop`·`CronCreate`·`ScheduleWakeup`을 쓰는 줄이 7개입니다(`git grep -n -P '/loop|CronCreate|ScheduleWakeup' 94328efb -- .claude/skills/fsd/SKILL.md | wc -l` = 7, 대조 `git grep -c -i -F loop 94328efb -- .claude/skills/fsd/SKILL.md` = 20줄). (329) 그 SKILL.md에는 무인(`claude -p`, 예약 실행) 세션에서 `/goal`·`/loop`를 권장하는 문장이 있고(`git grep -c -F -e 'claude -p' 94328efb -- .claude/skills/fsd/SKILL.md` = 2줄), 추적 settings의 allow 규칙 17개에 `Cron`·`Schedule` 규칙은 없습니다(`jq -r '.permissions.allow[]' | command grep -c -i -E 'Cron|Schedule'` = 0, 대조 같은 목록의 `command grep -c -F 'Bash('` = 14, 목록 길이 `jq '.permissions.allow|length'` = 17). (329) 무인 세션이 저장된 예약 작업(`CronCreate`)에 의존하는지는 관측하지 않았습니다 [가설 — `/fsd`의 반복은 `ScheduleWakeup` 기반이라 영향이 없습니다. 판정 기준: 새 로그인 세션에서 `/tasks`에 이전 예약 작업이 보이는지]. (329)
- CHANGELOG 원문: "Changed 'Exit and stop tasks' to end this session's scheduled tasks so they don't run again on resume, unless you exit while Claude is responding"
  (329) "Exit and stop tasks"가 이 세션의 예약 작업을 종료해 재개 시 다시 실행되지 않게 하며, Claude가 응답하는 중에 종료하면 예외입니다. (329) 이 문구는 94328efb에서 관측한 범위(`git grep -c -i -P 'exit[ _-]?(and|&)[ _-]?stop' 94328efb -- .claude CLAUDE.md` rc=1, 일치 0개)에 없습니다. (329) 무인 `/fsd` 세션을 응답 중에 종료한 뒤 `--resume`하면 예약 작업이 남아 있을 수 있습니다 [가설 — 관측하지 않았습니다. 판정 기준: 응답 중 종료 후 `--resume`한 세션의 `/tasks` 목록]. (329)
- CHANGELOG 원문: "Changed the `/tasks` header and the footer's background count to one number covering shells, monitors, MCP calls, agents, workflows and scheduled tasks"
  (329) `/tasks` 머리글과 푸터의 백그라운드 개수가 shell, monitor, MCP 호출, 에이전트, 워크플로, 예약 작업을 합친 하나의 숫자로 바뀌었습니다. (329) 이 저장소의 상태줄은 `.claude/statusline.sh`를 `refreshInterval` 10으로 실행하며(`git show 94328efb:.claude/settings.json | jq -c '.statusLine'`), 그 스크립트 본문에서 `background`·`tasks` 문자열은 0건입니다(`git show 94328efb:.claude/statusline.sh | command grep -c -i -E 'background|tasks'` = 0). (329) 상태줄이 CC의 백그라운드 개수 필드를 읽는지는 문자열 검색으로만 확인했습니다 [가설 — 읽지 않습니다. 판정 기준: CC가 상태줄 스크립트의 stdin으로 넘기는 JSON에서 이 스크립트가 참조하는 필드 목록]. (329)

### 서브에이전트·백그라운드·teammate

- CHANGELOG 원문: "Fixed a background agent running on when it was stopped while it was being resumed"
  (329) 재개되는 중에 중지된 백그라운드 에이전트가 계속 실행되던 결함이 수정되었습니다. (329) 94328efb의 SubagentStop 훅 4개(위 계수)가 이 경로에서 종료 이벤트를 몇 번 받는지는 측정하지 않았습니다 [가설 — 영향 경로를 관측하지 않았습니다. 판정 기준: 중지 직후 재개한 에이전트에서 SubagentStop 발화 횟수]. (329)
- CHANGELOG 원문: "Fixed the Agent tool's `effort` parameter being ignored for named teammates in agent teams"
  (329) agent teams에서 이름이 있는 teammate에 Agent 도구의 `effort` 매개변수가 무시되던 결함이 수정되었습니다. (329) R018 가시 본문(주석 제거)에서 `effort`는 0개이고 `TeamCreate`는 7개입니다(python `re.findall('effort',v,re.I)`와 `v.count('TeamCreate')`, 대조 `git grep -c -i -P 'team[ _-]?create' 94328efb -- .claude/rules/MUST-agent-teams.md CLAUDE.md` = 35줄과 2줄은 주석 포함 계수). (329) 에이전트 정의의 `effort:` 프론트매터는 `.md` 50개 중 49개에 있습니다(`git grep -l -P '^effort:' 94328efb -- ':(glob).claude/agents/*.md' | wc -l` = 49, `git ls-tree --name-only 94328efb .claude/agents/ | grep -c '\.md$'` = 50). (329) Agent Teams는 `TeamCreate`가 도구 목록에 있을 때만 활성이므로 이 수정의 직접 영향은 활성 판정이 Yes인 세션에 한정됩니다 [가설 — 현행 세션에서는 비활성입니다. 판정 기준: 세션의 도구 목록에서 `TeamCreate` 존재 여부]. (329)
- CHANGELOG 원문: "Changed some teammate panes to start through /bin/sh, so they may not read shell start-up files"
  (329) 일부 teammate 창이 `/bin/sh`로 시작되어 셸 시작 파일을 읽지 않을 수 있습니다. (329) R018 가시 본문(주석 제거)에서 `teammateMode`와 `tmux`는 각각 0개입니다(python `v.count('teammateMode')`, `re.findall('tmux',v,re.I)`; 주석 포함 계수는 `git grep -c -F teammateMode 94328efb -- .claude/rules` = 1줄, `-i -P 'teammate[ _-]?mode'` = 2줄). (329) Stop·SubagentStop 훅 10개의 명령은 모두 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/` 로 시작합니다(`jq -r '(.hooks.Stop[]?.hooks[]?, .hooks.SubagentStop[]?.hooks[]?)|.command // .type' | grep -c -F 'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/'` = 10). (329) 나머지 훅 58개의 시작 파일 의존은 측정하지 않았습니다(68 - 10 = 58) [가설 — 판정 기준: 훅 명령 68개 중 셸 별칭·함수를 쓰는 명령의 유무]. (329)

### 컨텍스트 창·compaction

- CHANGELOG 원문: "Fixed sessions started from a pre-warmed process ignoring the `autoCompactWindow` setting in the project's `.claude/settings.json`"
  (329) 미리 데워 둔 프로세스에서 시작한 세션이 프로젝트 `.claude/settings.json`의 `autoCompactWindow` 설정을 무시하던 결함이 수정되었습니다. (329) 94328efb의 추적 settings 최상위 키는 6개이며(`jq -c 'keys'` = `["enableAllProjectMcpServers","hooks","outputStyle","permissions","skillOverrides","statusLine"]`) `autoCompactWindow`는 없습니다(`git grep -c -F autoCompactWindow 94328efb -- .claude/settings.json templates/.claude/settings.json` rc=1). (329) 이 문자열은 전체 트리에서 가이드·위키 문서 3개에만 있습니다(관측한 범위: `git grep -c -F autoCompactWindow 94328efb -- .` = `guides/claude-code/15-version-compatibility.md` 6줄, `templates/guides/claude-code/15-version-compatibility.md` 6줄, `wiki/guides/claude-code.md` 2줄). (329) 따라서 관측한 범위(추적 `.claude/settings.json`, `templates/.claude/settings.json`)에서 이 저장소의 프로젝트 설정은 영향을 받지 않습니다. (329)
- CHANGELOG 원문: "Fixed `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` staying in effect in a running session after it is removed from settings.json"
  (329) settings.json에서 `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`를 제거해도 실행 중인 세션에서 계속 적용되던 결함이 수정되었습니다. (329) 이 변수는 94328efb 전체 트리에서 일치 0개이고(`git grep -c -F CLAUDE_AUTOCOMPACT_PCT_OVERRIDE 94328efb -- .` rc=1, 변형 `git grep -c -i -P 'AUTOCOMPACT[ _-]?PCT' 94328efb -- .` rc=1), 추적 settings에는 `env` 키가 없습니다(`jq -c 'has("env")'` = false). (329) R013의 임계값 서술은 가시 본문에서 "창 대비" 1회이며(`SHOULD-ecomode.md`를 python으로 주석 제거 후 `v.count('창 대비')` = 1) 이 변수를 전제하지 않습니다. (329) 사용자 settings는 측정하지 않았습니다 [가설 — 이 변수를 쓰지 않습니다. 판정 기준: `jq '.env' ~/.claude/settings.json`]. (329)
- CHANGELOG 원문: "Removed 2.1.326's automatic retry at the limit named in a `max_tokens` error; behind a gateway whose model takes fewer output tokens, set `CLAUDE_CODE_MAX_OUTPUT_TOKENS` to that limit"
  (329) 2.1.326이 도입한 `max_tokens` 오류의 한도에 맞춘 자동 재시도(v2.1.326 절의 `max_tokens` 항목)가 제거되었으며, 출력 토큰이 더 적은 모델을 쓰는 게이트웨이 뒤에서는 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`를 그 한도로 설정해야 합니다. (329) 이 제거는 v2.1.330에서 되돌려졌습니다(v2.1.330 절의 `max_tokens` 항목). (329) 2.1.330 이상에서 이 설정이 여전히 필요한지는 원문이 말하지 않습니다 [가설: 자동 재시도 복원으로 불요; 판정 기준: 게이트웨이 뒤 `max_tokens` 초과 시 재시도 관측]. (329) 94328efb에서 이 변수는 `.claude/rules/MAY-optimization.md`의 은퇴(RETIRED) HTML 주석 1줄에만 있고 가시 본문 일치는 0입니다(`git grep -c -F CLAUDE_CODE_MAX_OUTPUT_TOKENS 94328efb -- .claude CLAUDE.md` = 그 1줄, python 주석 제거 가시 0). (329) `.claude/skills/token-efficiency-audit/SKILL.md`의 `CLAUDE_CODE_FILE_READ_MAX_OUTPUT_TOKENS`는 다른 변수입니다(`git grep -c -F CLAUDE_CODE_MAX_OUTPUT_TOKENS 94328efb -- .claude/skills/token-efficiency-audit/SKILL.md` rc=1). (329) 이 저장소가 출력 토큰이 더 적은 모델의 게이트웨이를 쓰는지는 측정하지 않았습니다 [가설 — 쓰지 않습니다. 판정 기준: `ANTHROPIC_BASE_URL` 설정 유무]. (329)

### 스킬·슬래시 명령

- CHANGELOG 원문: "Fixed a new skills, commands or agents folder being missed when `--add-dir` names the working directory or Claude Code starts in the home folder"
  (329) `--add-dir`가 작업 디렉토리를 가리키거나 홈 폴더에서 시작할 때 새로 생긴 skills·commands·agents 폴더를 놓치던 결함이 수정되었습니다. (329) 94328efb에서 `--add-dir`는 `.claude/skills` 아래 파일에 없고(`git grep -c -F -e '--add-dir' 94328efb -- ':(glob).claude/skills/**' | wc -l` = 0) `.claude/rules/MUST-agent-design.md`에 1줄 있으나 주석 제거 후 가시 0입니다(python 원문 1, 가시 0). (329) 따라서 이 저장소의 지시는 이 로딩 경로에 의존하지 않습니다. (329)
- CHANGELOG 원문: "Changed `/code-review` with no target on most models to review the whole branch against the default branch, and fixed it losing the diff on multi-commit branches"
  (329) 대상 없는 `/code-review`가 대부분의 모델에서 기본 브랜치 대비 브랜치 전체를 리뷰하도록 바뀌었고, 다중 커밋 브랜치에서 diff를 잃던 결함이 수정되었습니다. (329) 이 저장소에는 `code-review`라는 이름의 skill이 없고(`git ls-tree --name-only 94328efb .claude/skills/ | grep -i -c 'code-review'` = 0, skill 디렉토리 114개 `git ls-tree -d --name-only 94328efb .claude/skills/ | wc -l`), `/code-review`는 `.claude/rules/SHOULD-verification-ladder.md`의 HTML 주석 1줄(v2.1.232+ 노트)과 `crg-integration/SKILL.md`의 저장소 URL 1줄에만 있습니다(`git grep -c -F -e '/code-review' 94328efb -- .claude CLAUDE.md` = 2개 파일 각 1줄, 주석 제거 후 규칙 파일 가시 0). (329) 가시 지시가 대상 없는 `/code-review`의 범위를 전제하지 않으므로 규칙 변경이 필요한 경로는 관측하지 않았습니다. (329)

### permission mode·auto mode

- CHANGELOG 원문: "Fixed auto mode asking for manual approval to `rm` a symlink that points outside the working directory or at itself"
  (329) 작업 디렉토리 밖이나 자기 자신을 가리키는 symlink를 `rm`할 때 auto mode가 수동 승인을 요구하던 결함이 수정되었습니다. (329) R001 가시 본문에서 `symlink`는 0개입니다(python 주석 제거 계수 원문 5, 가시 0). (329) R001의 삭제 규범(래퍼 사용, 대상 열거)은 symlink 처리와 무관하므로 이 수정과 충돌하지 않습니다 [가설 — 판정 기준: R001 가시 본문의 삭제 관련 문장이 symlink를 따로 규정하는지]. (329)
- CHANGELOG 원문: "Fixed `/auto-mode-setup` ignoring recent auto mode denials when it scans a project for rules to suggest; it may now offer allow rules from them, and you review each before it's saved"
  (329) `/auto-mode-setup`이 규칙을 제안하려고 프로젝트를 훑을 때 최근 auto mode 거부를 무시하던 결함이 수정되어, 이제 그 거부에서 allow 규칙을 제안할 수 있으며 저장 전에 하나씩 검토합니다. (329) `/auto-mode-setup`은 94328efb에서 일치 0개입니다(`git grep -c -i -P 'auto[ _-]?mode[ _-]?setup' 94328efb -- .claude CLAUDE.md ':(glob)src/**'` rc=1, 대조 `git grep -l -i -F 'auto mode' 94328efb -- .claude | wc -l` = 9개 파일). (329) R015의 allow 규칙과 safety classifier 차단의 구분(allow 규칙은 classifier 차단을 해소하지 않습니다)은 이 기능이 제안하는 allow 규칙에도 같은 방향으로 적용됩니다 [가설 — 판정 기준: 제안된 규칙이 classifier 차단 사례에 효력을 갖는지 사용자가 확인]. (329)
- CHANGELOG 원문: "Changed auto mode to run `git status` less often so most requests wait less in large repositories; a git command that discards changes may be blocked until the working tree is checked"
  (329) auto mode가 `git status`를 덜 자주 실행해 큰 저장소에서 대부분의 요청이 덜 기다리며, 변경을 버리는 git 명령은 작업 트리를 확인하기 전까지 차단될 수 있습니다. (329) R001 가시 본문에서 `git status`가 나오는 줄은 2줄이며(python 원문 4, 가시 2) 모두 파괴적 git 명령 전 확인 지시입니다(`git reset --hard <ref>` 행과 Blast-Radius 열거 문단). (329) 이 규범은 변경과 같은 방향이며, 위임서가 `git status` 출력을 먼저 싣는 현행 관행이 차단을 줄일 것입니다 [가설 — 판정 기준: 변경을 버리는 git 명령 위임이 classifier에 걸리는 빈도]. (329)
- CHANGELOG 원문: "Fixed a false "Couldn't save this change" warning after adding a permission rule or directory in a subfolder or worktree whose own `.claude/settings.local.json` is unreadable or malformed"
  (329) 하위 폴더나 worktree에서 권한 규칙·디렉토리를 추가한 뒤, 그곳의 `.claude/settings.local.json`이 읽을 수 없거나 형식이 깨졌을 때 나오던 거짓 "저장 실패" 경고가 수정되었습니다. (329) 이 저장소의 `.claude/settings.local.json`은 추적되지 않고(`git ls-tree 94328efb .claude/settings.local.json | wc -l` = 0) `.gitignore` 40행의 `.claude/*` 패턴으로 무시됩니다(`git show 94328efb:.gitignore | sed -n 40p` = `.claude/*`). (329) worktree 위임에서 이 경고를 본 사례는 관측하지 않았습니다 [가설 — 판정 기준: worktree에서 권한 규칙 추가 직후 경고 문구]. (329)

### sandbox·상태줄·MCP

- CHANGELOG 원문: "Fixed `/sandbox` on Linux listing `allowUnixSockets` entries as allowed: they don't open those sockets there, and `/sandbox` now says so"
  (329) Linux의 `/sandbox`가 `allowUnixSockets` 항목을 허용된 것으로 나열하던 결함이 수정되었으며, 그 항목은 Linux에서 소켓을 열지 않고 `/sandbox`가 이제 그렇게 표시합니다. (329) 94328efb의 추적 settings에는 `sandbox` 키가 없고(`jq -c '.sandbox // "none"'` = `"none"`) `allowUnixSockets`는 전체 트리에서 일치 0개입니다(`git grep -c -F allowUnixSockets 94328efb -- .` rc=1, 변형 `git grep -c -i -P 'allow[ _-]?unix[ _-]?sockets' 94328efb -- .` rc=1, 대조 `git grep -c -i -F sandbox 94328efb -- .claude/rules/MUST-safety.md` = 8줄). (329) 사용자·managed settings의 sandbox는 측정하지 않았습니다. (329)
- CHANGELOG 원문: "Fixed a status line script that prints without end freezing the prompt and using gigabytes of memory"
  (329) 끝없이 출력하는 상태줄 스크립트가 프롬프트를 멈추고 수 GB 메모리를 쓰던 결함이 수정되었습니다. (329) 94328efb의 상태줄은 `bash "${CLAUDE_PROJECT_DIR:-.}/.claude/statusline.sh"`이고(`jq -c '.statusLine'`), 이 스크립트는 509줄이며(`git show 94328efb:.claude/statusline.sh | wc -l`) 줄 시작 `while`은 1개(`command grep -n -E '^[[:space:]]*while([[:space:]]|$)'` = 225번째 줄 `while IFS= read -r line; do`)이고 `until`·`while true`·`while :`는 0개입니다(`command grep -c -E '^[[:space:]]*(until([[:space:]]|$)|while[[:space:]]+(true|:))'` = 0). (329) 입력을 줄 단위로 읽는 반복이어서 끝없는 출력 경로는 관측하지 않았습니다 [가설 — 판정 기준: 그 반복의 입력이 유한한지 스크립트 본문 확인]. (329)
- CHANGELOG 원문: "Fixed Claude not being told that a connected MCP server's tools could not be loaded, and taking it for a server with no tools, in sessions with tool search"
  (329) tool search를 쓰는 세션에서 연결된 MCP 서버의 도구를 불러오지 못했을 때 Claude가 그 사실을 전달받지 못하고 도구가 없는 서버로 받아들이던 결함이 수정되었습니다. (329) 94328efb의 `.mcp.json`은 서버 1개(`eraser`)를 선언하며(`git show 94328efb:.mcp.json | jq -c '.mcpServers|keys'` = `["eraser"]`, 서버 키는 `type`·`url`), R002는 `ToolSearch`를 7줄에서 다룹니다(`git grep -c -F ToolSearch 94328efb -- .claude/rules/MUST-permissions.md` = 7). (329) 이 저장소 세션에서 해당 오류가 발생한 사례는 측정하지 않았습니다 [가설 — 판정 기준: `eraser` 서버 연결 실패 시 Claude가 "도구 로드 실패"를 안내하는지]. (329)

### 기타 항목

- 이 릴리즈 본문의 `- ` 줄 전체는 130건이며(계수 구간: `gh release view v2.1.329 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 항목은 23건이므로(훅과 trust 4건, 예약 실행 4건, 서브에이전트 3건, 컨텍스트 창 3건, 스킬 2건, permission·auto mode 4건, sandbox·상태줄·MCP 3건; 4 + 4 + 3 + 3 + 2 + 4 + 3 = 23) 그 밖의 항목은 107건입니다(130 - 23 = 107). (329) 나머지는 Code Mode 세부 수정(메모리·스크립트·MCP 호출 처리), 로그인·Keychain·사용량 크레딧, `/teleport`·Remote Control·클라우드 세션, self-hosted runner, IDE diff·`/terminal-setup`·터미널 표시, VS Code 확장(`[VSCode]` 접두 항목), 게이트웨이·컴퓨터 사용(computer use)·Windows 항목입니다 [가설: 직접 영향 경로 미관측]. (329)

### 규칙 반영 판정

- (329) 훅·trust 경고(trust 대화상자, managed settings 훅 로드 실패, Code Mode PreToolUse 오류, `background_tasks` 표기): 규칙 변경 없음. (329) 이 저장소는 Code Mode를 다루지 않고 Stop·SubagentStop 훅 10개 중 `background_tasks`를 처리하는 `session-reflection.sh`(Stop)는 `.status`만 읽으며, 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책). (329)
- (329) 예약 작업·`/loop`·`/tasks`·"Exit and stop tasks": 규칙 변경 없음. (329) `/fsd` SKILL.md 163행이 `/loop`를 "`/goal`·`/loop`(ScheduleWakeup)"로 오케스트레이터가 모는 루프의 한 표현으로 서술하고(`` git grep -n -F '`/goal`·`/loop`(ScheduleWakeup)' 94328efb -- .claude/skills/fsd/SKILL.md ``), 40행이 "self-paced loop"로 서술하며(`git grep -n -F 'self-paced loop' 94328efb -- .claude/skills/fsd/SKILL.md`), 가시 규칙이 `/tasks` 표시를 전제하지 않습니다. (329)
- (329) Agent tool `effort`·teammate 창 `/bin/sh`: 규칙 변경 없음. (329) R018은 Agent Teams가 활성일 때만 적용되며 가시 본문이 `effort`·`teammateMode`를 다루지 않습니다. (329)
- (329) `autoCompactWindow`·`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE`: 규칙 변경 없음. (329) R013 가시 문장이 이미 창 대비 백분율의 일반형입니다. (329)
- (329) `CLAUDE_CODE_MAX_OUTPUT_TOKENS` 재시도 제거: 규칙 변경 없음. (329) 이 변수의 가시 규칙 문장이 없고 게이트웨이 사용은 이 저장소 범위 밖입니다 [가설]. (329)
- (329) auto mode 항목(symlink `rm`, `/auto-mode-setup`, `git status`): 규칙 변경 없음. (329) R001의 `git status` 확인 규범이 변경과 같은 방향이며 R015의 allow·classifier 구분은 그대로 유효합니다. (329)
- (329) `/code-review`·`--add-dir`·sandbox·상태줄·MCP: 규칙 변경 없음. (329) 관련 가시 문장이 없거나(0개) 이 저장소 설정에 해당 키가 없습니다. (329)

**Action items**: (329) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않으며, 가설 태그가 붙은 항목은 해당 판정 기준을 관측했을 때만 재판정합니다. (329)

## v2.1.330 (2026-11-20)

> Issue: #1978 — Claude Code v2.1.330 compatibility documentation
> (330) 이슈 #1978의 `- ` 줄 142건과 릴리즈 본문의 `- ` 줄 142건이 일치했으며 불일치는 0건이었습니다(비교 파일 `.claude/outputs/sessions/2026-11-23/cc-note-compare-2.1.330.md`, 2026-11-23 재계수: `gh release view v2.1.330 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 142). (330)
> (330) 게시 시각은 `gh release view v2.1.330 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-11-20T22:32:56Z`입니다. (330)
> (330) 2026-11-23 측정에서 `gh release view v2.1.331 -R anthropics/claude-code --json tagName`은 rc 1, 출력 `release not found`였고 `npm view @anthropic-ai/claude-code version`은 rc 0, 출력 `2.1.330`이었으므로 이 절은 v2.1.330이 최신인 상태를 기준으로 합니다. (330)
> (330) 이 절의 저장소 측정은 모두 삽입 전(94328efb, `git log -1 --format='%h %s' 94328efb` 출력 `94328efb Merge pull request #1971 from baekenough/release/v2.0.26`) 기준이며 명령은 `git grep <pattern> 94328efb -- <pathspec>` 또는 `git show 94328efb:<path>` 형식입니다. (330)

### 예약 실행·무인 실행 (`/loop`, `claude -p`, SessionStart)

- CHANGELOG 원문: "Changed recurring scheduled tasks and `/loop` to run up to 30 days instead of 7 while their session keeps running, and say when they end; tasks made before this release still end at 7 days"
  (330) 반복 예약 작업과 `/loop`가 세션이 유지되는 동안 7일 대신 최대 30일까지 실행되고 종료 시점을 알려 주도록 바뀌었으며, 이 릴리즈 이전에 만든 작업은 계속 7일에 끝납니다. (330) 측정: `git grep -n -P '/loop' 94328efb -- .claude/skills/fsd/SKILL.md`는 7줄(16, 19, 40, 163, 173, 235, 265행)에서 적중했고 40행은 "self-paced loop (model decides cadence)"입니다. (330) `git grep -c -i -P '7[ -]?d(ays?)?\b|7일|30[ -]?d' 94328efb -- .claude/skills/fsd/SKILL.md`와 `git grep -c -i -P '30[ -]?일|30[ -]?days' 94328efb -- .claude/skills/fsd/SKILL.md`는 모두 일치 없음(rc 1)이었으므로, 관측한 범위(위 두 명령)에서 이 스킬 본문은 반복 한도 일수를 서술하지 않습니다. (330) 대조로 같은 파일의 `git grep -c -i -P 'ScheduleWakeup|CronCreate' 94328efb -- .claude/skills/fsd/SKILL.md`는 1줄 적중했습니다. (330) 이 변경이 자기 페이싱(ScheduleWakeup) 루프에도 적용되는지는 측정하지 않았습니다 [가설: 판정 기준 — 7일을 넘기는 /fsd 세션에서 루프 종료 안내가 나타나는지 관측]. (330)
- CHANGELOG 원문: "Fixed environment variables written by a SessionStart hook being lost with `claude -p --continue`"
  (330) SessionStart 훅이 기록한 환경 변수가 `claude -p --continue`에서 사라지던 결함이 수정되었습니다. (330) 측정: `git grep -l -i -P 'claude_env_file' 94328efb -- .claude`는 일치 없음(rc 1)이었고, 변형 `git grep -c -i -P 'env[_ -]?file' 94328efb -- .claude CLAUDE.md`는 `.claude/skills/docker-best-practices/SKILL.md`와 `.claude/skills/vercel-deploy/SKILL.md`에서 각 1줄이며 훅 파일이 아닙니다. (330) 양성 대조로 `git grep -c -F '"SessionStart"' 94328efb -- .claude/settings.json`은 1줄 적중했습니다. (330) 따라서 관측한 범위(위 `.claude` pathspec)에서 `CLAUDE_ENV_FILE`로 환경 변수를 쓰는 SessionStart 훅은 확인되지 않았습니다. (330)
- CHANGELOG 원문: "Fixed `claude -p` exiting 0 with no message when its output went to a file on a full disk: it now prints an error and exits 1, though a full NFS export may go unnoticed"
  (330) 출력이 가득 찬 디스크의 파일로 가던 `claude -p`가 메시지 없이 종료 코드 0으로 끝나던 결함이 수정되어, 이제 오류를 출력하고 종료 코드 1로 끝나며 가득 찬 NFS 내보내기는 감지되지 않을 수 있습니다. (330) 측정: `git grep -n -F 'claude -p --model haiku' 94328efb -- .claude/hooks/scripts/playwright-compress.sh templates/.claude/hooks/scripts/playwright-compress.sh`는 두 파일 모두 54행 1건이며 `summary=$(echo "$tool_output" | claude -p --model haiku ... 2>/dev/null) || {` 형태입니다. (330) 이 호출은 파일 리다이렉트가 아니라 명령 치환으로 출력을 받으므로 이번 수정이 겨냥한 "파일로 향한 출력"에는 해당하지 않는 것으로 읽었으나 이는 줄 판독에 근거한 판단입니다 [가설: 판정 기준 — 해당 훅이 디스크 가득 참 상태에서 종료 코드를 바꾸는지 재현]. (330) `git grep -n -P 'claude\s+-p\b' 94328efb -- ':(glob).github/**' ':(glob)scripts/**' ':(glob)src/**' ':(glob)templates/.claude/**'`의 출력은 29줄이며(`| wc -l`) 모두 `templates/.claude/**`에서 나왔고, 코드 줄인 `playwright-compress.sh` 54행 1줄 외의 나머지 적중 줄은 주석·문서 서술로 읽었으며 줄별 분류는 눈으로 한 판독입니다. (330) 이 pathspec은 원본 `.claude/**`와 `infra/**`를 포함하지 않았으며, `infra/hada-scout/scout-runner.sh` 109행(`git grep -n -P 'claude\s+-p\b' 94328efb -- infra`)도 명령 치환(`output=$(timeout … claude -p \`)으로 출력을 받습니다. (330) 원본 쪽은 `git grep -n -P 'claude\s+-p\b' 94328efb -- ':(glob).claude/**' | wc -l`이 30줄이며, 같은 명령의 출력과 `':(glob)templates/.claude/**'` 출력을 경로 접두를 떼고 `diff`한 차이는 `.claude/settings.json` 22행의 `_comment_defaultMode` 주석 키 1줄뿐이었습니다. (330)

### 삭제 명령 승인 (R001)

- CHANGELOG 원문: "Changed more `rm` commands aimed at the root, home, a top-level folder or the working folder to ask for approval; where nobody can answer, they're refused"
  (330) 루트, 홈, 최상위 폴더, 작업 폴더를 겨냥한 `rm` 명령이 더 많이 승인을 요구하도록 바뀌었고, 답할 사람이 없는 곳에서는 거부됩니다. (330) 측정: `git grep -n -F 'broad deletes' 94328efb -- .claude/rules/MUST-safety.md`는 17행(가시)과 27행(20–29행 HTML 주석 안)에서 적중했으며 두 줄 모두 R001 금지 목록 문장입니다(주석 구간은 `git show 94328efb:.claude/rules/MUST-safety.md`에 python `re.finditer(r'<!--.*?-->',t,flags=re.S)`를 적용한 결과). (330) `git grep -l -F 'rule-deletion-guard' 94328efb -- .claude/hooks/scripts`는 `.claude/hooks/scripts/rule-deletion-guard.sh` 1개 파일을 출력했습니다. (330) R001이 이미 광범위 삭제를 금지하므로 규범은 바뀌지 않으며, 무인 루프의 정리 단계가 거부될 가능성은 측정하지 않았습니다 [가설: 판정 기준 — 무인 실행 로그에서 작업 폴더 대상 삭제가 거부된 사례 1건 관측]. (330)

### worktree

- CHANGELOG 원문: "Fixed `ExitWorktree` and the worktree exit dialog deleting a worktree that another running Claude Code session was working in"
  (330) `ExitWorktree`와 worktree 종료 대화상자가, 다른 Claude Code 세션이 실행 중 작업하던 worktree를 삭제하던 결함이 수정되었습니다. (330) 측정: `git grep -n -F 'ExitWorktree' 94328efb -- .claude/skills/omcustom-auto-improve/SKILL.md`는 84행(`reject` 시 `ExitWorktree(remove)`)과 93행(`ExitWorktree(action: "keep")`)에서 적중했고, 변형 `git grep -c -i -P 'exit[_ -]?worktree' 94328efb -- .claude/rules .claude/skills .claude/agents CLAUDE.md`는 `.claude/rules/MUST-permissions.md` 2줄과 같은 스킬 2줄뿐이었습니다(관측한 범위: 위 pathspec). (330) 같은 worktree를 다른 세션이 쓰는 경우가 이 스킬에 있는지는 측정하지 않았습니다 [가설: 영향 경로 작음, 판정 기준 — auto-improve 병렬 세션이 한 worktree를 공유하는 사례 관측]. (330)

### 백그라운드 에이전트·permission mode

- CHANGELOG 원문: "Fixed a stopped background subagent sometimes not staying stopped"
  (330) 중지한 백그라운드 서브에이전트가 가끔 중지 상태로 남지 않던 결함이 수정되었습니다. (330) 측정: `git grep -c -i -P 'run[_ -]in[_ -]background|background[_ -]agent' 94328efb -- .claude/rules .claude/skills .claude/agents`는 9개 파일(`MUST-agent-design.md` 3, `MUST-enforcement-policy.md` 2, `MUST-orchestrator-coordination.md` 14, `MUST-parallel-execution.md` 1, `SHOULD-hud-statusline.md` 2, `SHOULD-memory-integration.md` 1, `SHOULD-verification-ladder.md` 4, `omcustom-loop/SKILL.md` 2, `pipeline/workflows/auto-dev.yaml` 1줄)에서 적중했고, 리터럴 `git grep -n -F 'run_in_background' 94328efb -- .claude/rules .claude/skills .claude/agents`는 `auto-dev.yaml` 1934행 1건이었습니다. (330) 중지한 에이전트가 재가동된 사례는 측정하지 않았습니다 [가설: 판정 기준 — 중지한 에이전트의 재가동 로그 1건]. (330)
- CHANGELOG 원문: "Fixed Claude still waiting for a background agent that was stopped just as it finished, in sessions run by an app or the SDK"
  (330) 앱 또는 SDK가 실행하는 세션에서 끝나는 순간 중지된 백그라운드 에이전트를 Claude가 계속 기다리던 결함이 수정되었습니다. (330) 이 저장소의 실행 경로가 앱·SDK 세션인지는 측정하지 않았습니다 [가설: 직접 영향 경로 미관측, 판정 기준 — 앱·SDK 세션에서 서브에이전트 완료 대기 정체가 관측되는지]. (330)
- CHANGELOG 원문: "Fixed background sessions sometimes waking in their previous permission mode after approving a plan"
  (330) 플랜 승인 뒤 백그라운드 세션이 가끔 이전 permission mode로 깨어나던 결함이 수정되었습니다. (330) 측정: `git grep -c -i -F 'bypassPermissions' 94328efb -- .claude/rules/MUST-orchestrator-coordination.md`는 40줄 적중이므로 R010 「Universal bypassPermissions」의 유효 모드 실측 절차는 문서에 존재하며, 이 수정은 그 절차(무인 실행 전 유효 모드 실측)를 대체하지 않습니다. (330)

### 서브에이전트·모델·MCP

- CHANGELOG 원문: "Fixed an MCP server that subagents declare being shut down when one of them finished, while other subagents or the session were still using it"
  (330) 서브에이전트가 선언한 MCP 서버가, 그중 하나가 끝났을 때 다른 서브에이전트나 세션이 아직 쓰는 중인데도 종료되던 결함이 수정되었습니다. (330) 측정: 삽입 전(94328efb) `.claude/agents/*.md` 50개(`git ls-tree --name-only 94328efb .claude/agents/ | grep -c '\.md$'` 출력 50)를 `git show` + python 정규식 `^mcpServers\s*:`(대소문자 무시)로 파싱했을 때 프론트매터에 `mcpServers`를 선언한 에이전트는 0개였습니다. (330) 대조: `git grep -c -F 'mcpServers' 94328efb -- .claude/agents .claude/skills`는 `infra-aws-expert.md`(86행 본문 안내문), `crg-integration/SKILL.md`, `semble-integration/SKILL.md` 각 1줄이며 `infra-aws-expert.md` 프론트매터에는 해당 키가 없었습니다. (330) 따라서 관측한 범위(위 두 측정)에서 서브에이전트 선언 MCP 서버 경로는 쓰이지 않습니다. (330)
- CHANGELOG 원문: "Fixed a subagent's own subagents and forks running on the plan-mode model in plan mode under `opusplan` or `haiku`"
  (330) `opusplan` 또는 `haiku` 설정의 plan mode에서 서브에이전트가 시작한 자체 서브에이전트와 포크가 plan-mode 모델로 실행되던 결함이 수정되었습니다. (330) 측정: `git grep -n -F 'Subagents MUST NOT spawn other subagents' 94328efb -- .claude/rules/MUST-orchestrator-coordination.md`는 7, 97, 1089행 3건이므로 프로젝트 정책상 서브에이전트가 서브에이전트를 시작하는 경로는 쓰지 않습니다(R018 Agent Teams 예외의 활성 여부는 이 절에서 측정하지 않았습니다). (330) `git grep -c -P '^model:\s*haiku\s*$' 94328efb -- .claude/agents/mgr-supplier.md .claude/agents/sys-naggy.md .claude/agents/tracker-checkpoint.md`는 3개 파일 각 1줄이었습니다. (330) 영향은 정책상 작을 것으로 봅니다 [가설: 판정 기준 — Agent Teams 활성 환경에서 멤버가 서브에이전트를 시작하는 사례 관측]. (330)
- CHANGELOG 원문: "Changed skills that Claude runs with a `model` setting, other than `context: fork` skills, to leave subagents, forks, compaction and `/recap` on the session's model"
  (330) Claude가 `model` 설정이 있는 스킬을 실행할 때 `context: fork` 스킬을 제외하고는 서브에이전트, 포크, 압축, `/recap`이 세션의 모델을 유지하도록 바뀌었습니다. (330) 측정: 삽입 전(94328efb) SKILL.md는 114개(`git ls-tree --name-only 94328efb .claude/skills/ | wc -l` 출력 114)이며 `git grep -c -P '^model:' 94328efb -- ':(glob).claude/skills/*/SKILL.md'`와 대소문자·공백 변형 `git grep -c -i -P '^model\s*:' 94328efb -- ':(glob).claude/skills/*/SKILL.md'`는 모두 일치 없음(변형은 `| wc -l` 출력 0)이었습니다. (330) 양성 대조로 `git grep -c -P '^context:\s*fork' 94328efb -- ':(glob).claude/skills/*/SKILL.md'`는 10개 파일에서 적중했습니다. (330) 따라서 관측한 범위(위 pathspec의 프론트매터 줄)에서 `model:`을 선언한 스킬이 없어 이 변경의 대상이 없습니다. (330)
- CHANGELOG 원문: "Changed a subagent's model fallback to carry over: agents with no model and forks it then starts run on the fallback, and the agents they start use its Bedrock region"
  (330) 서브에이전트의 모델 폴백이 이어지도록 바뀌어, 그 서브에이전트가 이후 시작하는 모델 미지정 에이전트와 포크가 폴백 모델로 실행되고 그들이 시작하는 에이전트는 그 Bedrock 리전을 쓰게 됩니다. (330) 측정: `git grep -c -P '^model:' 94328efb -- ':(glob).claude/agents/*.md'`의 출력 줄 수는 `| wc -l`로 50이었고 에이전트 파일은 50개이므로, 관측한 범위(위 pathspec 프론트매터 줄)에서 모델을 지정하지 않은 에이전트는 0개입니다. (330) 모델 미지정 에이전트가 없으므로 이 변경의 직접 영향은 관측하지 않았습니다. (330)

### 훅·설정·지시 파일 로딩

- CHANGELOG 원문: "Changed prompt hooks to accept model aliases such as `haiku` or `sonnet` in their `model` field"
  (330) prompt 훅의 `model` 필드가 `haiku`나 `sonnet` 같은 모델 별칭을 받도록 바뀌었습니다. (330) 측정: `git show 94328efb:.claude/settings.json | jq -c '[.hooks[][]?.hooks[]?|.type]|group_by(.)|map({(.[0]):length})|add'` 출력은 `{"command":67,"prompt":1}`, 같은 입력의 `jq -c '[.hooks[][]?.hooks[]?|select(.type=="prompt")|.model]'` 출력은 `[null]`이어서 hooks 핸들러 중 prompt 훅은 1개이고 그 `model` 필드는 지정되지 않았습니다. (330) 대조: `git grep -c -P '"type":\s*"prompt"' 94328efb -- .claude/settings.json`은 1줄, `"type":\s*"command"`는 68줄이며 jq 계수 값 67과의 차이 1은 `statusLine`의 `type: command`입니다(같은 입력의 `jq -r '.statusLine.type'` 출력 `command`). (330) 이 저장소에는 별칭을 쓰는 prompt 훅이 아직 없습니다 [가설: 판정 기준 — 해당 prompt 훅의 현재 실행 모델과 비용을 실측한 뒤 별칭 지정 여부 결정]. (330)
- CHANGELOG 원문: "Fixed the choice between two user or project agent files declaring the same name depending on the order the file search listed them"
  (330) 같은 name을 선언한 사용자 또는 프로젝트 에이전트 파일 두 개 중 어느 쪽이 선택되는지가 파일 검색이 나열한 순서에 좌우되던 결함이 수정되었습니다. (330) 측정: `git grep -h -P '^name:' 94328efb -- ':(glob).claude/agents/*.md' | wc -l`는 50, 같은 출력에 `| sort | uniq -d | wc -l`를 붙이면 0이므로 관측한 범위(`.claude/agents/*.md` 프론트매터 `^name:`)에서 중복 name은 없습니다. (330) 사용자 수준 `~/.claude/agents`와의 중복은 측정하지 않았습니다 [가설: 판정 기준 — 사용자 에이전트 디렉토리의 name 목록 대조]. (330)
- CHANGELOG 원문: "Fixed link reference definitions being dropped from CLAUDE.md and memory files that contain an HTML comment"
  (330) HTML 주석을 포함한 CLAUDE.md와 메모리 파일에서 링크 참조 정의가 사라지던 결함이 수정되었습니다. (330) 측정: `git grep -c -P '^\[[^\]]+\]:\s' 94328efb -- CLAUDE.md`와 들여쓰기 변형 `git grep -c -P '^\s*\[[^\]]+\]:\s*\S' 94328efb -- CLAUDE.md`는 모두 일치 없음(rc 1)이었습니다. (330) 양성 대조로 `git grep -c -P '^\|' 94328efb -- CLAUDE.md`는 113줄, `git grep -c -F '<!--' 94328efb -- CLAUDE.md`는 7줄 적중이었고, `git grep`은 HTML 주석 안도 검색하므로 0건은 주석 밖 정의도 없다는 뜻입니다. (330) 따라서 관측한 범위(CLAUDE.md)에서 링크 참조 정의를 쓰는 곳은 없습니다. (330) `git grep -n -P '^\[[^\]]+\]:\s' 94328efb -- .claude/rules/MUST-enforcement-policy.md`는 12, 14, 18행 3건이며 모두 각주 정의 `[^postcompact]:`이고 링크 참조 정의가 아닙니다. (330) 각주 정의가 같은 결함의 영향을 받는지와 메모리 파일은 측정하지 않았습니다 [가설: 판정 기준 — HTML 주석이 있는 파일에서 각주 정의가 컨텍스트에 남는지 확인]. (330)
- CHANGELOG 원문: "Changed `deniedMcpServers` name entries to hide only the named claude.ai connector, not others at its URL; to block them all, deny its exact URL"
  (330) `deniedMcpServers`의 이름 항목이 같은 URL의 다른 커넥터가 아니라 이름이 지정된 claude.ai 커넥터만 숨기도록 바뀌었으며, 모두 막으려면 정확한 URL을 거부해야 합니다. (330) 측정: `git grep -c -i -P 'denied[_ -]?mcp' 94328efb -- .claude CLAUDE.md`는 일치 없음(rc 1)이었고, 양성 대조 `git grep -c -F 'mcpServers' 94328efb -- .claude/rules CLAUDE.md`는 `MUST-agent-design.md` 3줄, `MUST-orchestrator-coordination.md` 2줄 적중이었습니다. (330) 관측한 범위(위 pathspec)에서 프로젝트 설정·문서는 이 설정을 쓰지 않으며 사용자·managed 설정은 측정하지 않았습니다. (330)

### API 요청

- CHANGELOG 원문: "Reverted 2.1.329's removal of the automatic retry when `max_tokens` exceeds a model's or gateway's limit"
  (330) `max_tokens`가 모델이나 게이트웨이의 한도를 넘을 때의 자동 재시도를 2.1.329가 제거했던 변경이 되돌려졌습니다(도입은 v2.1.326, 제거는 v2.1.329 절의 `max_tokens` 항목). (330) 관측한 범위(`git grep -n -F CLAUDE_CODE_MAX_OUTPUT_TOKENS 94328efb -- .claude CLAUDE.md`, 적중은 `.claude/rules/MAY-optimization.md` 178행 RETIRED HTML 주석 1줄이며 python `re.sub(r'<!--.*?-->','',t,flags=re.S)` 후 가시 계수 0)에서 이 저장소의 가시 규칙은 출력 토큰 한도를 설정하지 않으므로 직접 영향은 관측하지 않았습니다. (330)

### 기타 항목

- (330) 이 릴리즈 본문의 `- ` 줄 전체는 142건이며(계수 구간: `gh release view v2.1.330 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 항목은 17건(`/loop` 30일, SessionStart 환경 변수, `claude -p` 종료 코드, `rm` 승인, `ExitWorktree`, 중지된 백그라운드 서브에이전트, 앱·SDK 백그라운드 대기, 플랜 승인 후 permission mode, 서브에이전트 선언 MCP 서버, `opusplan`·`haiku` plan-mode 모델, 스킬 `model` 설정, 서브에이전트 모델 폴백, prompt 훅 모델 별칭, 동일 name 에이전트 선택, 링크 참조 정의, `deniedMcpServers`, `max_tokens` 자동 재시도 복원)이므로 그 밖의 항목은 125건입니다(142 - 17 = 125). (330) 나머지는 Enterprise 로그인·인증 흐름, easel 차트 mod, self-hosted runner, VS Code 확장, Code Mode, Remote Control, 플러그인 CLI·마켓플레이스, LSP·Grep·Read 도구 수정, `/config`·`/resume`·`/stats` 등 UI·표시, Windows·Linux 성능, Bedrock·Google Cloud 모델 처리 항목이며 이 저장소 측정 대상이 아닙니다 [가설: 직접 영향 경로 미관측]. (330)

### 규칙 반영 판정

- (330) R001 `rm` 승인 확대: 규칙 변경 없음. R001 금지 목록이 이미 광범위 삭제를 금지하고(`git grep -n -F 'broad deletes' 94328efb -- .claude/rules/MUST-safety.md` 17행), 플랫폼 승인 층이 추가된 것이며 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책).
- (330) fsd `SKILL.md` `/loop` 한도: 변경 없음. 위 측정대로 스킬 본문이 일수 한도를 서술하지 않으므로 고칠 문구가 없습니다.
- (330) R006 모델·스킬 `model` 설정: 규칙 변경 없음. 위 측정대로 `model:`을 선언한 스킬이 없고 모델 미지정 에이전트도 없으므로 규범을 바꿀 사유가 없습니다.
- (330) R010 permission mode 실측 절차: 규칙 변경 없음. 플랜 승인 후 mode 복귀 수정은 기존 Self-Check 1의 유효 모드 실측을 대체하지 않습니다.
- (330) CLAUDE.md 및 skill: 변경 없음. 링크 참조 정의·`deniedMcpServers`·prompt 훅 별칭 모두 관측한 범위에서 사용처가 없습니다.

**Action items**: (330) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙·스킬·CLAUDE.md를 고치지 않으며, [가설]로 남긴 항목은 판정 기준 관측 시에만 재검토합니다. (330)

## v2.1.331 (2026-11-23)

> Issue: #2002 — Claude Code v2.1.331 compatibility documentation
> (331) 이슈 #2002의 `## What's changed` 아래 `- ` 줄 135건과 릴리즈 본문의 `- ` 줄 135건이 같은 순서로 일치했습니다(비교 파일 `.claude/outputs/sessions/2026-11-26/cc-note-compare-2.1.331.md`의 분류 exact 135, differs 0, missing-in-issue 0, extra-in-issue 0; 2026-11-26 재계수 `gh release view v2.1.331 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 135). (331)
> (331) 게시 시각은 `gh release view v2.1.331 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-11-23T21:34:41Z`입니다. (331)
> (331) 스코프 상한: 2026-11-26 측정에서 `gh release list -R anthropics/claude-code --limit 3 --json tagName,publishedAt`의 첫 항목은 `v2.1.332`(`2026-11-25T01:32:14Z`)였고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.332`였습니다. (331) v2.1.332는 바로 아래 절에서 다룹니다. (331)
> (331) 이 절의 저장소 측정은 삽입 전(286cf590) 기준이며 명령은 `git grep <pattern> 286cf590 -- <pathspec>` 또는 `git show 286cf590:<path>` 형식입니다. (331) 286cf590은 `git log -1 --format='%h %s' 286cf590` 출력 "286cf590 Merge pull request #2000 from baekenough/release/v2.0.29"입니다. (331) `git grep`은 HTML 주석 안도 검색하므로, 가시 본문 계수는 python `re.sub(r'<!--.*?-->','',t,flags=re.S)`로 주석을 제거한 뒤 따로 적었습니다. (331)

### 훅 (PermissionDenied, PermissionRequest, Stop·SubagentStop)

- CHANGELOG 원문: "Changed what a `PermissionDenied` hook's `retry: true` tells Claude: make the refused call again only if you asked for that call"
  (331) `PermissionDenied` 훅의 `retry: true`가 Claude에게 전하는 내용이 바뀌어, 거부된 호출을 Claude가 직접 요청했던 경우에 한해 그 호출을 다시 하라고 알립니다. (331) 추적 `.claude/settings.json`의 훅 이벤트 키는 16개이고(`git show 286cf590:.claude/settings.json | jq '.hooks|keys|length'` = 16, 같은 jq를 `git show 286cf590:templates/.claude/settings.json`에 적용해도 16), `PermissionDenied`는 두 settings 파일에서 일치하지 않습니다(`git grep -c -F PermissionDenied 286cf590 -- .claude/settings.json templates/.claude/settings.json` rc=1, 대소문자·구분자 변형 `git grep -c -i -P 'permission[ _-]?denied' 286cf590 -- .claude/settings.json templates/.claude/settings.json` rc=1, 대조 `git grep -c -F SubagentStop 286cf590 -- .claude/settings.json` = 2줄). (331) 따라서 관측한 범위(추적 settings 두 파일; 사용자·managed settings는 측정하지 않았습니다)에서 이 변경이 닿는 배선된 훅은 확인되지 않았습니다. (331) 문서 쪽에서는 `ARCHITECTURE.md` 614행과 `ARCHITECTURE_ko.md` 567행이 이 훅의 `{retry: true}` 응답을 "R006 documented"(한국어판 "R006 문서화")로 적지만, R006에서 `retry`가 일치하는 줄은 `fallbackModel` 노트인 129행 1줄입니다(`git grep -n -i -F retry 286cf590 -- .claude/rules/MUST-agent-design.md`). (331) R006의 `PermissionDenied` 언급 3회는 HTML 주석 안에 있습니다(`git show 286cf590:.claude/rules/MUST-agent-design.md`에 위 python 주석 제거를 적용한 계수: 원문 3, 가시 0; 대소문자·구분자 변형 `re.findall(r"permission[ _-]?denied",…,re.I)`도 원문 3, 가시 0). (331) 이 불일치는 이번 릴리즈 이전부터 있던 것이며 이 절에서는 고치지 않습니다. (331)
- CHANGELOG 원문: "Fixed PermissionRequest hooks not saving `Skill(name:*)` allow rules outside local settings"
  (331) PermissionRequest 훅이 local settings 밖에는 `Skill(name:*)` allow 규칙을 저장하지 못하던 결함이 수정되었습니다. (331) 추적 settings에는 `PermissionRequest` 훅 키가 없고(`git show 286cf590:.claude/settings.json | jq '.hooks|has("PermissionRequest")'` = false, 변형 `git grep -c -i -P 'permission[ _-]?request' 286cf590 -- .claude/settings.json templates/.claude/settings.json` rc=1), allow 규칙 17개 중 `Skill(` 규칙은 0개입니다(`git show 286cf590:.claude/settings.json | jq -r '.permissions.allow[]' | command grep -c -F 'Skill('` = 0, 변형 `git grep -c -i -P 'skill\(' 286cf590 -- .claude/settings.json` rc=1, 대조 같은 목록의 `command grep -c -F 'Bash('` = 14, 목록 길이 `jq '.permissions.allow|length'` = 17). (331) 관측한 범위(추적 `.claude/settings.json`)에서 이 수정이 닿는 경로는 확인되지 않았습니다. (331)
- CHANGELOG 원문: "Fixed Stop hooks that read the transcript missing the last reply in Claude Desktop; SubagentStop hooks now wait for it too"
  (331) Claude Desktop에서 transcript를 읽는 Stop 훅이 마지막 응답을 놓치던 결함이 수정되었고, SubagentStop 훅도 이제 그 응답을 기다립니다. (331) 추적 settings에는 Stop 훅 6개와 SubagentStop 훅 4개가 있습니다(`git show 286cf590:.claude/settings.json | jq '[.hooks.Stop[]?.hooks[]?]|length'` = 6, 같은 입력의 `jq '[.hooks.SubagentStop[]?.hooks[]?]|length'` = 4). (331) SubagentStop 훅 4개 중 `transcript_path`를 읽는 스크립트는 `r007-r008-drift-advisor.sh`(5줄)와 `task-outcome-recorder.sh`(2줄)이며, 나머지 두 스크립트 `stall-detection-advisor.sh`와 `auto-continue-guard.sh`는 0줄입니다(스크립트마다 `git show 286cf590:.claude/hooks/scripts/<script>.sh | command grep -c -F transcript_path`, 대소문자·구분자 변형 `command grep -c -i -E 'transcript[ _-]?path'`도 두 스크립트에서 0줄). (331) Stop 훅 6개 중 transcript를 읽는 스크립트는 `session-reflection.sh`이고 `session_id`로 경로를 조립합니다(`git show 286cf590:.claude/hooks/scripts/session-reflection.sh | command grep -n -F 'TRANSCRIPT_PATH="${TRANSCRIPT_BASE}/${session_id}.jsonl"'` = 99행). (331) 다른 Stop 스크립트 5개는 `transcript`를 대소문자 무시로 찾아도 0줄입니다(스크립트마다 `git show 286cf590:.claude/hooks/scripts/<script>.sh | command grep -c -i transcript`; 대상 `stop-console-audit.sh`, `eval-core-batch-save.sh`, `feedback-collector.sh`, `skill-extractor-analyzer.sh`, `auto-dev-token-summary.sh`). (331) 원문은 Stop 훅 결함을 Claude Desktop에서 서술하며 SubagentStop 대기가 터미널 CLI에도 적용되는지는 밝히지 않으므로, 이 저장소의 advisor 계수가 바뀌는지는 측정하지 않았습니다 [가설 — 영향이 없습니다. 판정 기준: 같은 작업을 2.1.330과 2.1.331 CLI에서 실행해 `r007-r008-drift-advisor.sh`의 계수 비교]. (331)

### compaction

- CHANGELOG 원문: "Fixed /compact and auto-compact sometimes losing part of the conversation summary when the summary quoted certain XML tags"
  (331) 요약이 특정 XML 태그를 인용할 때 `/compact`와 auto-compact가 가끔 대화 요약 일부를 잃던 결함이 수정되었습니다. (331) 이 저장소는 압축 뒤 재주입을 SessionStart(matcher `compact`)에 배선했으며 그 핸들러는 2개입니다(`git show 286cf590:.claude/settings.json | jq -c '[.hooks.SessionStart[]?|select(.matcher=="compact")|.hooks[]?|.command]'` 출력의 `claude-md-reinject.sh`와 `context-pack-injector.sh --reset`). (331) 재주입은 요약이 아니라 파일 본문을 다시 넣으므로, 이 결함은 재주입되는 규칙 본문이 아니라 요약에 담긴 작업 맥락에 닿았을 것입니다 [가설 — 판정 기준: XML 태그를 인용한 요약이 생긴 2.1.330 세션의 압축 전후 대조]. (331)

### 기타 항목

- (331) 이 릴리즈 본문의 `- ` 줄 전체는 135건이며(계수 구간: `gh release view v2.1.331 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2002의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 4건(`PermissionDenied` `retry`, PermissionRequest `Skill(name:*)`, Stop·SubagentStop transcript, `/compact` XML 태그)이므로 그 밖의 줄은 131건입니다(135 - 4 = 131). (331) 나머지는 Code Mode, VS Code 확장(`[VSCode]` 접두 줄), Windows, Claude apps gateway, 플러그인, 음성 받아쓰기, 화면 표시 수정이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (331)

### 규칙 반영 판정

- (331) `PermissionDenied` `retry` 의미 변경: 규칙을 바꾸지 않습니다. (331) 이 저장소는 이 훅을 배선하지 않았고 R006의 언급은 HTML 주석 안에 있으며, 서사는 이 가이드가 맡습니다(R016 버전노트 보존정책). (331) ARCHITECTURE 두 파일의 "R006 documented" 서술과 R006 본문의 불일치는 이번 릴리즈 범위 밖이므로 고치지 않습니다. (331)
- (331) PermissionRequest `Skill(name:*)`, Stop·SubagentStop transcript: 규칙을 바꾸지 않습니다. (331) 배선된 PermissionRequest 훅이 관측한 범위에서 확인되지 않았고, transcript를 읽는 훅의 CLI 영향은 위 [가설]의 판정 기준을 관측했을 때 재판정합니다. (331)
- (331) `/compact` XML 태그: 규칙을 바꾸지 않습니다. (331) R021의 재주입 경로(SessionStart matcher `compact`)는 이 수정과 관계없이 그대로 유효합니다. (331)

**Action items**: (331) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않으며, [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (331)

## v2.1.332 (2026-11-25)

> Issue: #2003 — Claude Code v2.1.332 compatibility documentation
> (332) 이슈 #2003의 `## What's changed` 아래 `- ` 줄 150건과 릴리즈 본문의 `- ` 줄 150건이 일치했습니다(비교 파일 `.claude/outputs/sessions/2026-11-26/cc-note-compare-2.1.332.md`의 분류 exact 150, differs 0, missing-in-issue 0, extra-in-issue 0; 2026-11-26 재계수 `gh release view v2.1.332 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 150). (332)
> (332) 게시 시각은 `gh release view v2.1.332 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-11-25T01:32:14Z`입니다. (332)
> (332) 스코프 상한: 2026-11-26 측정에서 `gh release list -R anthropics/claude-code --limit 3 --json tagName,publishedAt`의 첫 항목이 `v2.1.332`였고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.332`, `claude --version` 출력은 `2.1.332 (Claude Code)`였으므로 이 절은 v2.1.332가 최신인 상태를 기준으로 합니다. (332)
> (332) 이 절의 저장소 측정은 삽입 전(286cf590) 기준이며 명령은 `git grep <pattern> 286cf590 -- <pathspec>` 또는 `git show 286cf590:<path>` 형식입니다. (332) 286cf590은 `git log -1 --format='%h %s' 286cf590` 출력 "286cf590 Merge pull request #2000 from baekenough/release/v2.0.29"입니다. (332) 가시 본문 계수는 v2.1.331 절과 같은 python 주석 제거 뒤에 셌습니다. (332)

### 훅 이벤트 `PreSkillShellCommand`

- CHANGELOG 원문: "Added a `PreSkillShellCommand` hook event that can refuse a skill or command's inline shell commands as it loads; on 2.1.331 and older, a settings file naming it opens a dialog at start"
  (332) 스킬이나 명령이 로드될 때 그 인라인 셸 명령을 거부할 수 있는 `PreSkillShellCommand` 훅 이벤트가 추가되었으며, 2.1.331 이하에서는 이 이벤트 이름을 적은 settings 파일이 시작 시 대화상자를 엽니다. (332) 이 이름은 286cf590의 추적 파일에서 일치하지 않습니다(`git grep -c -i -F PreSkillShellCommand 286cf590 -- .` rc=1, 구분자 변형 `git grep -c -i -P 'pre[ _-]?skill[ _-]?shell' 286cf590 -- .` rc=1, 대조 `git grep -c -F SessionStart 286cf590 -- .claude/rules/MUST-agent-design.md` = 8줄). (332) 인라인 셸 구문 `` !`<command>` ``은 관측한 범위(`` git grep -l -P '!`[^`]+`' 286cf590 -- ':(glob).claude/skills/**' | wc -l `` = 0, 펜스 형식 `` git grep -c -P '^\s*```!' 286cf590 -- ':(glob).claude/skills/**' `` rc=1)에서 스킬 파일에 나오지 않습니다. (332) 고정 문자열 `` git grep -l -F '!`' 286cf590 -- ':(glob).claude/skills/**' ``가 찾는 2개 파일(`fsd/SKILL.md` 189행, `omcustom-release-notes/SKILL.md` 172행)은 산문 속 `` `!` `` 표기입니다. (332) 286cf590의 `.claude` 하위 디렉토리 8개(`git ls-tree -d --name-only 286cf590 .claude/`)에 `commands`는 없으며(같은 출력의 `command grep -c -i -E 'command'` = 0), 사용자 수준 스킬과 플러그인 스킬은 측정하지 않았습니다. (332) 따라서 이 이벤트를 배선해도 이 저장소의 스킬 로딩에서 거부할 인라인 셸은 관측하지 않았습니다. (332)
  (332) R006 「Hook Event Types」의 DETAIL 열거는 이 릴리즈에서 33개에서 34개로 고쳤고(`PreSkillShellCommand (v2.1.332+)` 추가), 2.1.331 이하의 시작 대화상자 때문에 배선 전에 설치된 CC 버전을 확인하라는 문장 1개를 가시 본문에 넣었습니다. (332) 그 문장이 로드되는 범위는 R006 `paths:`의 `.claude/agents/**`, `.claude/skills/**`, `.claude/hooks/**`, `.claude/output-styles/**`와 templates 미러 세 경로입니다(`git show 286cf590:.claude/rules/MUST-agent-design.md | sed -n '2,9p'`). (332) 따라서 `.claude/hooks/hooks.json`을 편집할 때는 R006이 로드되지만, `.claude/settings.json`을 직접 편집할 때 `paths:`로 로드되는 규칙은 R012이고 R006은 로드되지 않습니다(`git show 286cf590:.claude/rules/SHOULD-hud-statusline.md | sed -n '1,8p'`). (332) 그 경로의 주의는 이 가이드 절이 맡습니다. (332)

### worktree와 지시 파일 전송

- CHANGELOG 원문: "Fixed CLAUDE.md and rules files being sent to the model a second time, in most cases, after a session moves into a worktree under `.claude/worktrees` with EnterWorktree or is resumed there"
  (332) EnterWorktree로 `.claude/worktrees` 아래 worktree로 옮기거나 그곳에서 재개한 세션에서 CLAUDE.md와 rules 파일이 모델에 두 번째로 전송되던 결함이 대부분의 경우에 수정되었습니다. (332) `EnterWorktree`는 22개 추적 파일에서 일치하고(`git grep -l -F EnterWorktree 286cf590 -- . | wc -l` = 22, 대소문자·구분자 변형 `git grep -l -i -P 'enter[ _-]?worktree' 286cf590 -- . | wc -l` = 22), 그중 `.claude/rules`·`.claude/skills`·`.claude/agents`·`CLAUDE.md` 아래 파일은 4개입니다(`git grep -l -F EnterWorktree 286cf590 -- .claude/rules .claude/skills .claude/agents CLAUDE.md` = `MUST-agent-design.md`, `MUST-parallel-execution.md`, `MUST-permissions.md`, `omcustom-auto-improve/SKILL.md`). (332) 경로 문자열 `.claude/worktrees`는 관측한 범위에서 일치하지 않습니다(`git grep -c -i -P 'claude/work[ _-]?trees' 286cf590 -- .gitignore .claude CLAUDE.md` rc=1, 대조 `git grep -n -F worktree 286cf590 -- .gitignore` = 71행 주석과 72행 `.worktrees/`). (332) 2.1.331 이하의 worktree 세션에서 규칙 이중 전송이 R013 컨텍스트 예산 측정에 섞였는지는 측정하지 않았습니다 [가설 — 판정 기준: worktree 세션의 `InstructionsLoaded` 발화 횟수를 2.1.331과 2.1.332에서 비교]. (332)

### 스킬 이름·OpenTelemetry·자격 증명 형식

- CHANGELOG 원문: "Changed `computer-use` to a reserved skill name on Macs with computer use on: your own skill or command of that name stops loading, and a start-up notice says to rename it"
  (332) computer use가 켜진 Mac에서 `computer-use`가 예약 스킬 이름이 되어, 같은 이름의 사용자 스킬이나 명령은 로드되지 않고 시작 알림이 이름을 바꾸라고 안내합니다. (332) 286cf590의 skill 디렉토리 114개 중 이름에 `computer`가 들어간 디렉토리는 0개입니다(`git ls-tree -d --name-only 286cf590 .claude/skills/ | command grep -c -i -E 'computer'` = 0, 디렉토리 수 `git ls-tree -d --name-only 286cf590 .claude/skills/ | wc -l` = 114, 대조 같은 목록의 `command grep -c -i -E 'review'` = 3). (332) 대소문자·구분자 변형 `git grep -c -i -P 'computer[ _-]?use' 286cf590 -- .claude CLAUDE.md`도 rc=1이므로, 관측한 범위(추적 `.claude/skills` 디렉토리 이름과 `.claude`·`CLAUDE.md` 본문; 사용자 수준 스킬은 측정하지 않았습니다)에서 이름 충돌은 확인되지 않았습니다. (332)
- CHANGELOG 원문: "Changed the default OpenTelemetry `service.name` of desktop Code tab sessions to `claude-code-desktop`; update filters keyed on `claude-code`, or set `OTEL_SERVICE_NAME` to keep the old name"
  (332) desktop Code 탭 세션의 OpenTelemetry 기본 `service.name`이 `claude-code-desktop`으로 바뀌었으며, `claude-code`를 키로 쓰는 필터를 고치거나, 이전 이름을 유지하려면 `OTEL_SERVICE_NAME`을 설정하라고 안내합니다. (332) `monitoring-setup` 스킬은 217행에서 `OTEL_RESOURCE_ATTRIBUTES`에 `service.name=claude-code`를 명시합니다(`git grep -n -F 'service.name' 286cf590 -- .claude templates/.claude` = 원본과 templates 사본의 각 217행). (332) `OTEL_SERVICE_NAME`은 추적 파일에서 일치하지 않습니다(`git grep -c -i -P 'otel[ _-]?service[ _-]?name' 286cf590 -- .` rc=1, 대조 `git grep -c -i -P 'service[._ -]?name' 286cf590 -- .claude/skills/monitoring-setup/SKILL.md` = 1줄). (332) 원문은 해결책으로 `OTEL_SERVICE_NAME`을 들고 `OTEL_RESOURCE_ATTRIBUTES`의 `service.name`은 언급하지 않으므로, 그 명시 속성이 desktop Code 탭의 새 기본값보다 우선하는지는 측정하지 않았습니다 [가설 — 우선합니다. 판정 기준: desktop Code 탭 세션에서 이 설정으로 내보낸 span의 `service.name`]. (332) 이 스킬은 보호 경로(`.claude/skills/*/SKILL.md`, R010)이므로 이 절에서 고치지 않습니다. (332)
- CHANGELOG 원문: "Self-hosted runner: Changed `CLAUDE_CODE_OAUTH_TOKEN`: its prefix can now end in `oat02-` as well as `oat01-`. Update proxy rules and log scrubbers that match `oat01-`, and mask the whole value"
  (332) self-hosted runner의 `CLAUDE_CODE_OAUTH_TOKEN` 접두사가 `oat01-`과 함께 `oat02-`로도 끝날 수 있게 되었으며, `oat01-`에 맞춘 프록시 규칙과 로그 스크러버를 고치고 값 전체를 가려야 합니다. (332) 접두사 문자열은 추적 파일에서 일치하지 않습니다(`git grep -c -F oat01 286cf590 -- .` rc=1, 변형 `git grep -c -i -P 'oat0[0-9]' 286cf590 -- .` rc=1, 대조 `git grep -l -F CLAUDE_CODE_OAUTH_TOKEN 286cf590 -- .` = `.claude/rules/MUST-permissions.md`, 그 templates 사본, `wiki/rules/r002.md`의 3개 파일). (332) R002의 그 언급은 HTML 주석 안의 1회이며(python 주석 제거 계수: 원문 1, 가시 0; 대소문자·구분자 변형 `re.findall(r"oauth[ _-]?token",…,re.I)`는 원문 2, 가시 0), 접두사를 검사하는 훅이나 스크러버는 관측한 범위(위 `oat0[0-9]` 명령)에서 확인되지 않았습니다. (332)

### permission 규칙·훅 출력·PreToolUse ask

- CHANGELOG 원문: "Improved `/permissions` to refuse a rule that would be skipped at the next start, such as `rm -rf` with no tool name, and to show the reason"
  (332) 다음 시작 때 건너뛰게 될 규칙(예: 도구명이 없는 `rm -rf`)을 `/permissions`가 거부하고 그 이유를 보여 주도록 개선되었습니다. (332) 추적 settings의 `permissions` 키는 `_comment_defaultMode`, `allow`, `defaultMode` 3개이고(`git show 286cf590:.claude/settings.json | jq -c '.permissions|keys'`), allow 규칙 17개는 각각 도구명으로 시작합니다(같은 입력의 `jq -r '.permissions.allow[]' | command grep -c -v -E '^[A-Za-z_]+(\(|$)'` = 0, 대조 같은 목록의 `command grep -c -F 'Bash('` = 14). (332) `rm` 규칙은 도구명이 있는 `Bash(rm:*)` 1개입니다(같은 목록의 `command grep -c -F 'Bash(rm:'` = 1). (332) 따라서 관측한 범위(추적 `.claude/settings.json`)에서 이 개선이 거부할 규칙은 확인되지 않았습니다. (332)
- CHANGELOG 원문: "Fixed freezes and runaway memory use in most cases while a hook prints output without end"
  (332) 훅이 끝없이 출력하는 동안의 멈춤과 메모리 폭주가 대부분의 경우에 수정되었습니다. (332) 이 저장소의 훅 스크립트가 끝없이 출력하는 경로는 측정하지 않았습니다 [가설 — 그런 경로가 관측되지 않습니다. 판정 기준: `.claude/hooks/scripts`의 반복 구문이 유한한 입력을 읽는지 스크립트별 확인]. (332)
- CHANGELOG 원문: "Fixed a freeze and context overflow when a hook blocks or fails during a turn, or after `/compact`, with a very large log; text over about 50,000 characters is now shortened"
  (332) 턴 중이나 `/compact` 뒤에 훅이 매우 큰 로그와 함께 차단하거나 실패할 때의 멈춤과 컨텍스트 넘침이 수정되었으며, 약 50,000자를 넘는 텍스트는 이제 줄여집니다. (332) 줄 시작 `exit 2`가 있는 훅 스크립트는 5개입니다(`git grep -l -P '^\s*exit 2\b' 286cf590 -- .claude/hooks/scripts` = `context-budget-advisor.sh`, `cost-cap-advisor.sh`, `rule-deletion-guard.sh`, `stage-blocker.sh`, `stuck-detector.sh`; 줄 중간의 `exit 2`는 이 명령이 세지 않습니다). (332) 이 스크립트들의 차단 메시지 길이는 측정하지 않았습니다 [가설 — 50,000자에 이르지 않습니다. 판정 기준: 각 차단 경로의 stderr 길이]. (332)
- CHANGELOG 원문: "Fixed a PreToolUse hook's reason for asking not showing on terminal Read, Grep, Glob, Edit and Write prompts (anthropics/claude-code#102892, anthropics/claude-code#105343)"
  (332) 터미널의 Read, Grep, Glob, Edit, Write 승인 프롬프트에서 PreToolUse 훅이 승인을 묻는 이유가 표시되지 않던 결함이 수정되었습니다. (332) `.claude/hooks` 아래에서 `"ask"` 결정 문자열은 일치하지 않습니다(`git grep -c -F '"ask"' 286cf590 -- .claude/hooks` rc=1, 따옴표·대소문자 변형 `` git grep -c -i -P "['\"]ask['\"]" 286cf590 -- .claude/hooks `` rc=1). (332) 대조로 `git grep -n -i -P 'permissionDecision' 286cf590 -- .claude/hooks`는 2줄(`bash-cd-advisor.sh` 30행, `context-pack-injector.sh` 45행)이며 두 줄 다 그 필드를 내지 않는다는 주석입니다. (332) 단어 경계 변형 `git grep -n -i -P '\bask\b' 286cf590 -- .claude/hooks/scripts`는 `rule-deletion-guard.sh` 77행과 961행의 2줄이며 두 줄 다 stderr 안내문 "Ask the user"입니다. (332) 관측한 범위(위 세 명령; settings의 prompt 훅 1개는 세지 않았습니다)에서 ask를 반환하는 훅은 확인되지 않았습니다. (332)

### Task 도구

- CHANGELOG 원문: "Fixed task ids being reused and deleted tasks coming back when several tasks were deleted or updated at once, and TaskGet listing completed tasks as blockers"
  (332) 여러 작업을 한꺼번에 삭제하거나 갱신할 때 작업 id가 재사용되고 삭제한 작업이 되살아나던 결함과, TaskGet이 완료된 작업을 blocker로 나열하던 결함이 수정되었습니다. (332) R002는 `TaskGet`을 현행 기본 실행 환경의 미등록 도구로 분류합니다(`git grep -n -F TaskGet 286cf590 -- .claude/rules/MUST-permissions.md`의 115행 「미등록」 행; python 주석 제거 계수는 원문 5회, 가시 2회). (332) 이 절을 작성한 에이전트의 도구 목록에도 `TaskGet`은 없었습니다. (332) 규칙이 이 도구 호출을 의무화하지 않으므로 직접 영향 경로는 관측하지 않았습니다. (332)

### 기타 항목

- (332) 이 릴리즈 본문의 `- ` 줄 전체는 150건이며(계수 구간: `gh release view v2.1.332 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2003의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 10건(`PreSkillShellCommand`, EnterWorktree 이중 전송, `computer-use` 예약 이름, OpenTelemetry `service.name`, `oat02-` 접두사, `/permissions` 거부, 끝없는 훅 출력, 50,000자 축약, PreToolUse ask 이유, TaskGet)이므로 그 밖의 줄은 140건입니다(150 - 10 = 140). (332) 나머지는 Bedrock·Foundry·Agent Platform 모델 별칭과 기본 모델, MCP 서버 스킬(beta), Code Mode, Remote Control, computer use 세부, 음성 받아쓰기, self-hosted runner, OpenTelemetry 이벤트 추가, VS Code 확장(`[VSCode]` 접두 줄) 수정이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (332)

### 규칙 반영 판정

- (332) `PreSkillShellCommand`: R006 DETAIL 열거를 33개에서 34개로 고쳐 `PreSkillShellCommand (v2.1.332+)`를 덧붙였고, `## Hook Event Types` 가시 본문에 배선 전 설치 버전을 확인하라는 문장 1개를 넣었습니다. (332) 다음 세 곳은 바꾸지 않습니다. (332) 첫째, R006 「문서 시차 노트」의 "33종 중" 문장은 실측일 2026-08-29을 단 관측 기록입니다. (332) 둘째, 이 가이드 「규칙 본문에서 이전한 버전 서사 (v2.0.26)」 절의 "33개 이벤트 타입" 문장은 그 절 머리말이 "서사는 기록 시점의 관측이며"라고 밝힌 기록 시점 서술입니다. (332) 셋째, R006 DETAIL의 Hook Event Types Full Reference 표는 전수 목록이 아니므로 행을 더하지 않습니다(삽입 전(286cf590) 기준 표 행 21개 ``git show 286cf590:.claude/rules/MUST-agent-design.md | awk '/^\| Event \| Trigger/{p=1;next} p&&/^\|---/{next} p&&/^\| `/{n++;next} p{print n; exit}'``, 열거 이름 33개 `git show 286cf590:.claude/rules/MUST-agent-design.md | command grep -E '^33 event types supported:' | sed -e 's/^33 event types supported: //' -e 's/\. 4 handler.*//' | tr ',' '\n' | wc -l`). (332)
- (332) worktree 이중 전송, `computer-use`, `oat02-`, `/permissions`, 훅 출력, PreToolUse ask, TaskGet: 규칙을 바꾸지 않습니다. (332) 관측한 범위에서 해당 설정·이름·문자열의 사용처가 확인되지 않았거나, 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (332)
- (332) OpenTelemetry `service.name`: `monitoring-setup` 스킬을 고치지 않습니다. (332) 명시 속성의 우선 여부는 위 [가설]의 판정 기준으로 확인한 뒤 재판정합니다. (332)

**Action items**: (332) R006 두 사본(원본과 templates)의 이벤트 열거와 주의 문장은 이 릴리즈에서 고쳤으며, `wiki/rules/r006.md` 반영은 위키 동기화 단계가 맡습니다. (332) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (332)

## v2.1.333 (2026-11-30)

> Issue: #2014 — Claude Code v2.1.333 compatibility documentation
> (333) 이슈 #2014의 `## What's changed` 아래 `- ` 줄 268건과 릴리즈 본문의 `- ` 줄 268건이 같은 순서로 일치했습니다(비교 파일 `.claude/outputs/sessions/2026-12-02/cc-note-compare-2.1.333.md`의 분류 exact 268, differs 0, missing-in-issue 0, extra-in-issue 0; 2026-12-02 재계수 `gh release view v2.1.333 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 268). (333)
> (333) 게시 시각은 `gh release view v2.1.333 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-11-30T22:30:49Z`입니다. (333)
> (333) 스코프 상한: 2026-12-02 측정에서 `gh release list -R anthropics/claude-code --limit 3 --json tagName,publishedAt`의 첫 항목은 `v2.1.334`(`2026-12-01T22:12:28Z`)였고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.334`였습니다. (333) v2.1.334는 바로 아래 절에서 다룹니다. (333)
> (333) 이 절의 저장소 측정은 삽입 전(500fe0f7) 기준이며 명령은 `git grep <pattern> 500fe0f7 -- <pathspec>` 또는 `git show 500fe0f7:<path>` 형식입니다. (333) 500fe0f7은 `git log -1 --format='%h %s' 500fe0f7` 출력 "500fe0f7e Merge pull request #2015 from baekenough/release/v2.0.31"입니다. (333) 가시 본문 계수는 python `re.sub(r'<!--.*?-->','',t,flags=re.S)`로 주석을 제거한 뒤 셌습니다. (333)

### 훅 (asyncRewake, FileChanged, 대형 출력)

- CHANGELOG 원문: "Fixed an `asyncRewake` hook that keeps exiting quickly with code 2 waking Claude in an endless loop; wakes now stop after 8 in a row (`CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` changes it)"
  (333) 빠르게 코드 2로 끝나는 `asyncRewake` 훅이 Claude를 끝없이 깨우던 결함이 수정되어, 연속 8회 뒤 깨움이 멈추고 `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP`으로 그 상한을 바꿉니다. (333) 추적 파일에서 `asyncRewake`는 `fsd`와 `omcustom-loop` 스킬 각 1줄(및 templates 사본)에 나오며 둘 다 "`asyncRewake`가 구성되지 않았다"는 서술입니다(`git grep -c -i -E asyncRewake 500fe0f7 -- .claude templates`는 이 4개 파일 외에 이 가이드의 templates 사본 `templates/guides/claude-code/15-version-compatibility.md`의 2줄도 셉니다, `git grep -n -i asyncRewake 500fe0f7 -- .claude/skills`의 `fsd/SKILL.md:245`, `omcustom-loop/SKILL.md:34`). (333) 이 가이드의 328행은 Stop 훅의 연속 8회 차단 상한과 같은 환경 변수를 이미 적고 있습니다(`git grep -n -i -E 'STOP_HOOK_BLOCK_CAP|asyncRewake' 500fe0f7 -- guides/claude-code/15-version-compatibility.md`). (333) 따라서 이 변경이 닿는 배선된 `asyncRewake` 훅은 관측한 범위(추적 `.claude`와 templates)에서 확인되지 않았습니다. (333)
- CHANGELOG 원문: "Fixed `FileChanged` hooks firing for only one file when several watched files in the same folder did not exist at startup"
  (333) 같은 폴더의 감시 파일 여러 개가 시작 시 없었을 때 `FileChanged` 훅이 한 파일에 대해서만 발화하던 결함이 수정되었습니다. (333) 추적 settings에는 `FileChanged` 훅이 1개이며 matcher는 `CLAUDE.md|bun.lock|yarn.lock|Cargo.lock|poetry.lock|package-lock.json|pnpm-lock.yaml`이고 명령은 `file-change-validator.sh`입니다(`git show 500fe0f7:.claude/settings.json | jq -c '.hooks.FileChanged'`, `git grep -c -F FileChanged 500fe0f7 -- .claude/settings.json templates/.claude/settings.json` = 각 1). (333) 이 스크립트는 `file_path` 하나를 읽어 stderr 안내를 내는 형태이고(`git show 500fe0f7:.claude/hooks/scripts/file-change-validator.sh | command grep -n file_path`), 이 저장소의 감시 대상 중 `CLAUDE.md`와 `package-lock.json` 등은 저장소 루트에 함께 있으므로 "여러 파일이 시작 시 없는" 상황은 락 파일이 없는 프로젝트에서 생길 수 있습니다 [가설 — 판정 기준: 락 파일이 없는 프로젝트에서 여러 감시 파일을 만들었을 때의 발화 횟수를 2.1.332와 2.1.333에서 비교]. (333)
- CHANGELOG 원문: "Fixed high CPU use from file watching: an idle session when files could not be looked at, and `FileChanged` hooks on a folder created after startup or a missing path in a busy folder"
  (333) 파일을 볼 수 없을 때의 유휴 세션, 시작 뒤 만들어진 폴더나 바쁜 폴더의 없는 경로에 건 `FileChanged` 훅에서 CPU 사용이 치솟던 결함이 수정되었습니다. (333) 위 측정과 같은 이유로 이 저장소의 `FileChanged` matcher는 파일 이름 목록이며 폴더 감시가 아니므로 그 경로는 관측하지 않았습니다. (333) 같은 영역의 후속 수정은 v2.1.334 절의 `CwdChanged`·`FileChanged` 항목에서 다룹니다. (333)

### 서브에이전트와 effort, MCP, 워크플로

- CHANGELOG 원문: "Fixed subagents reporting the main conversation's effort level to hooks and shell commands after a model fallback"
  (333) 모델 폴백 뒤 서브에이전트가 훅과 셸 명령에 메인 대화의 effort 수준을 알리던 결함이 수정되었습니다. (333) `.claude/hooks` 아래에서 `effort`가 일치하는 스크립트는 4개(`git-delegation-guard.sh` 2줄, `r007-r008-drift-advisor.sh`, `subagent-failure-advisor.sh`, `task-outcome-recorder.sh` 각 1줄; `git grep -c -i -E effort 500fe0f7 -- .claude/hooks`)이지만, 훅 입력의 effort 필드를 읽는 형태(`CLAUDE_EFFORT`, `effort_level`, `.effort`)는 0건입니다(`git grep -n -E 'CLAUDE_EFFORT|effort_level|\.effort' 500fe0f7 -- .claude/hooks` 출력 없음). (333) 관측한 범위에서 이 수정이 닿는 훅 입력 소비 경로는 확인되지 않았습니다. (333)
- CHANGELOG 원문: "Fixed a subagent's own MCP server getting the tool descriptions of another MCP server with the same name"
  (333) 서브에이전트가 자체로 가진 MCP 서버가 같은 이름의 다른 MCP 서버의 도구 설명을 받던 결함이 수정되었습니다. (333) 이 저장소는 루트 `.mcp.json`을 추적하며(`git ls-tree --name-only 500fe0f7 | command grep -F -x .mcp.json` rc=0) 에이전트 정의의 `mcpServers:` 사용은 서브에이전트 R010 「Agent Capability Pre-Check」가 확인 대상으로 둡니다. (333) 동명 서버가 프로젝트와 에이전트에 동시에 있는 구성은 500fe0f7에서 관측되지 않았습니다(`git grep -n -A3 -E '^mcpServers:' 500fe0f7 -- .claude/agents` 출력 없음, rc=1; `git show 500fe0f7:.mcp.json | jq -c '.mcpServers|keys'` = `["eraser"]`). (333)
- CHANGELOG 원문: "Fixed agent team inboxes that can't be read or written: messages being lost during a write, and a teammate repeating turns without end"
  (333) 읽거나 쓸 수 없는 agent team inbox에서 쓰는 동안 메시지가 사라지고 팀원이 턴을 끝없이 반복하던 결함이 수정되었습니다. (333) R018은 `TeamCreate` 부재로 비활성입니다(R002 「Todo/Task 도구 기본 제거」, `git grep -c -i -E inbox 500fe0f7 -- .claude/rules`의 `MUST-agent-teams.md` 4줄). (333) 규칙이 이 경로를 의무화하지 않으므로 직접 영향 경로는 관측하지 않았습니다. (333)
- CHANGELOG 원문: "Added the ability for Claude to stop one running agent of a workflow while the others continue"
  (333) Claude가 워크플로에서 실행 중인 에이전트 하나만 멈추고 나머지는 계속 돌릴 수 있게 되었습니다. (333) Workflow 도구를 가리키는 규칙은 `MUST-parallel-execution.md`, `MUST-permissions.md`, `MUST-tool-identification.md`의 각 1줄입니다(`git grep -c -i -E 'Workflow tool|workflows?\(' 500fe0f7 -- .claude/rules CLAUDE.md`). (333) R009의 "정체(2x+) 에이전트는 취소하지 말고 독립 후속 작업을 즉시 스폰" 절은 규범을 바꾸지 않으며, 부분 중지는 가능성이 늘어난 것이지 규칙이 요구하는 동작이 아닙니다. (333)

### 규칙·스킬 파일 (CRLF 헤더)

- CHANGELOG 원문: "Fixed rules, skills, commands, agents and output styles with Windows line endings ignoring their header (paths, name) when it held an unquoted colon or glob (anthropics/claude-code#80890)"
  (333) Windows 줄바꿈(CRLF)을 쓰는 rules, skills, commands, agents, output styles가 따옴표 없는 콜론이나 glob이 든 헤더(paths, name)를 무시하던 결함이 수정되었습니다. (333) 추적 `.claude/rules`, `.claude/skills`, `.claude/agents`, `.claude/output-styles`에서 줄 끝 `\r`이 있는 파일은 0개입니다(`git grep -c -P '\r$' 500fe0f7 -- .claude/rules .claude/skills .claude/agents .claude/output-styles | wc -l` = 0). (333) 이 저장소의 `paths:` 값은 따옴표로 감싼 YAML 목록이고(`git grep -h -A3 -E '^paths:' 500fe0f7 -- .claude/rules/MUST-agent-design.md`) Windows 체크아웃에서 줄바꿈이 변환되는 경우는 측정하지 않았습니다. (333) 따라서 관측한 범위(Darwin 작업트리의 추적 파일)에서 이 수정이 닿는 파일은 확인되지 않았습니다. (333)

### 컨텍스트와 도구 호출

- CHANGELOG 원문: "Fixed the first prompt, subagents and `-p` waiting up to 10 minutes when `git status` is very slow or stalls; Claude now continues after 30 seconds"
  (333) `git status`가 매우 느리거나 멈출 때 첫 프롬프트, 서브에이전트, `-p`가 최대 10분 기다리던 결함이 수정되어 30초 뒤 계속 진행합니다. (333) 이 저장소는 compaction 뒤 시스템 컨텍스트의 git status 표시를 R017 「Pre-Branch Freshness Gate」 DETAIL(v2.1.269 노트)이 다루며, 그 규범은 상태변경 위임 직전의 브랜치·HEAD 재실측이고 이 수정과 관계없이 유지됩니다. (333) 30초 이후 진행한 세션의 git status 컨텍스트가 비어 있을 수 있는지는 원문이 밝히지 않으므로 측정하지 않았습니다 [가설 — 판정 기준: 느린 `git status`를 가진 저장소에서 시작한 세션의 첫 프롬프트 컨텍스트]. (333)
- CHANGELOG 원문: "Changed compaction so that uploaded files, downloads and saved tool results are no longer re-attached afterwards; Claude can read them again when it needs them"
  (333) 압축 뒤 업로드 파일, 다운로드, 저장된 도구 결과가 더 이상 다시 첨부되지 않으며 Claude는 필요하면 다시 읽을 수 있습니다. (333) 이 저장소의 압축 뒤 재주입 경로는 SessionStart(matcher `compact`)이며 재주입 대상은 CLAUDE.md와 컨텍스트 팩 마커 초기화입니다(R021 「Enforcement Tiers」; `git show 500fe0f7:.claude/settings.json | jq -c '[.hooks.SessionStart[]?|select(.matcher=="compact")|.hooks[]?|.command]'`). (333) 재주입은 파일 본문이 아니라 규칙 파일이므로 이 변경이 그 경로에 닿는다는 근거는 관측하지 않았습니다. (333) 대화에 첨부했던 산출물을 압축 뒤 다시 읽어야 하는 위임서는 파일 경로를 위임서에 적어 두어야 합니다 [가설 — 판정 기준: 첨부 파일이 있는 세션의 압축 전후 대조]. (333)
- CHANGELOG 원문: "Fixed `/rewind` deleting a file that was missing when an edit of it failed and was later put back"
  (333) 편집이 실패했을 때 없던 파일이 나중에 다시 놓였는데 `/rewind`가 그 파일을 삭제하던 결함이 수정되었습니다. (333) 추적 규칙에서 `rewind`는 `MAY-optimization.md`와 `MUST-agent-design.md`에 나오며(`git grep -l -i -F rewind 500fe0f7 -- .claude/rules .claude/skills .claude/hooks CLAUDE.md`) 둘 다 이 동작을 규범으로 삼지 않습니다. (333) 따라서 규칙을 바꿀 근거는 관측하지 않았습니다. (333)

### CLI 플래그와 plugin validate

- CHANGELOG 원문: "Changed `--allowedTools` and `--tools` to stop the launch on some lists given as several values; put the list in one value, such as `--allowedTools "Read,Edit,Write"`"
  (333) `--allowedTools`와 `--tools`는 여러 값으로 나누어 준 일부 목록에서 실행을 멈추도록 바뀌었고, 목록은 `--allowedTools "Read,Edit,Write"`처럼 한 값으로 넣어야 합니다. (333) 추적 파일에서 `--allowedTools`와 `--tools`가 일치하는 곳은 `MUST-permissions.md` 2줄(42행은 「Tool Permission Tiers」 DETAIL 안 ‡의 `--tools` 서술, 223행은 v2.1.246/248 `--restricted` 노트이며 둘 다 500fe0f7 기준 HTML 주석 안)뿐이며 스크립트·워크플로의 CLI 호출은 없습니다(`git grep -n -E '\-\-allowedTools|\-\-tools' 500fe0f7 -- .claude .github/workflows`). (333) agora 스킬의 `claude -p` 호출은 500fe0f7에서 `-p --model claude-opus-4-8 --enable-auto-mode "$prompt"` 형태이며 `--tools`는 쓰지 않습니다(`git show 500fe0f7:.claude/skills/agora/scripts/reviewers.sh | sed -n '166,170p'`). (333) 이 항목은 agora 게이트(`--tools ""`, 한 값으로 비운 목록 뒤에 다른 옵션이 이어지는 구성)를 짤 때 인자 형태의 근거가 됩니다. (333)
- CHANGELOG 원문: "Added a `Runs` list to `claude plugin validate` for the commands and servers that a plugin's or marketplace's own files name"
  (333) `claude plugin validate`에 플러그인이나 마켓플레이스 자신의 파일이 이름 붙인 명령과 서버를 보여 주는 `Runs` 목록이 추가되었습니다. (333) 추적 규칙에서 `plugin validate`는 `MAY-optimization.md` 2줄, `MUST-enforcement-policy.md` 1줄, `MUST-sync-verification.md` 4줄이며(`git grep -c -F 'plugin validate' 500fe0f7 -- .claude/rules .claude/skills`) 규범은 종료 코드(`--json`이면 `.success`)이고 출력 필드가 아닙니다. (333) `Runs` 목록은 새 출력 필드이므로 R017의 개수 대조 문장(`provides`·`contents`는 스킬 개수가 아님)과 충돌하지 않습니다. (333)

### 기타 항목

- (333) 이 릴리즈 본문의 `- ` 줄 전체는 268건이며(계수 구간: `gh release view v2.1.333 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2014의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 13건(`asyncRewake`, `FileChanged` 2건, effort, 서브에이전트 MCP 설명, team inbox, 워크플로 에이전트 중지, CRLF 헤더, 느린 `git status`, compaction 재첨부, `/rewind`, `--allowedTools`·`--tools`, `Runs` 목록)이므로 그 밖의 줄은 255건입니다(268 - 13 = 255). (333) 나머지는 mod API(`$.…` 계열)와 `/plugin` 화면, 메모리·CPU 개선, Windows, Remote Control, Claude Desktop, VS Code 확장(`[VSCode]` 접두 78줄)이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (333)

### 규칙 반영 판정

- (333) `asyncRewake` 상한, `FileChanged`, effort, MCP 설명, team inbox, 워크플로 중지, CRLF 헤더, `git status`, compaction 재첨부, `/rewind`: 규칙을 바꾸지 않습니다. (333) 관측한 범위에서 해당 설정·필드·파일의 사용처가 확인되지 않았거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (333)
- (333) `--allowedTools`·`--tools`: 규칙을 바꾸지 않습니다. (333) 규칙 파일에는 CLI 호출이 없고, 인자 형태는 agora 게이트 작업(L3)의 구현 근거로만 쓰입니다. (333)
- (333) `plugin validate` `Runs`: 규칙을 바꾸지 않습니다. (333) R017의 종료 코드 게이트와 개수 대조 문장은 그대로 유효합니다. (333)

**Action items**: (333) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않으며, [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (333)

## v2.1.334 (2026-12-01)

> Issue: #2013 — Claude Code v2.1.334 compatibility documentation
> (334) 이슈 #2013의 `## What's changed` 아래 `- ` 줄 283건과 릴리즈 본문의 `- ` 줄 283건이 같은 순서로 일치했습니다(비교 파일 `.claude/outputs/sessions/2026-12-02/cc-note-compare-2.1.334.md`의 분류 exact 283, differs 0, missing-in-issue 0, extra-in-issue 0; 2026-12-02 재계수 `gh release view v2.1.334 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 283). (334)
> (334) 게시 시각은 `gh release view v2.1.334 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-01T22:12:28Z`입니다. (334)
> (334) 스코프 상한: 2026-12-02 측정에서 `gh release list -R anthropics/claude-code --limit 3 --json tagName,publishedAt`의 첫 항목이 `v2.1.334`였고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.334`였으므로 이 절은 v2.1.334가 최신인 상태를 기준으로 합니다. (334)
> (334) 이 절의 저장소 측정은 삽입 전(500fe0f7) 기준이며 명령은 v2.1.333 절과 같은 형식입니다. (334) 가시 본문 계수는 v2.1.333 절과 같은 python 주석 제거 뒤에 셌습니다. (334)

### 컨텍스트 창과 compaction

- CHANGELOG 원문: "Changed auto-compact's per-model auto setting to near 400K on most current 1M models, `-p` and SDK runs too (rolling out; on now with third-party providers or telemetry off); see `/autocompact`"
  (334) auto-compact의 모델별 auto 설정이 대부분의 현행 1M 모델에서 400K 근처로 바뀌었고 `-p`와 SDK 실행에도 적용되며, 단계적으로 배포 중이고 서드파티 제공자나 telemetry를 끈 환경에서는 이미 켜져 있습니다. (334) R013의 가시 본문은 임계값이 창 대비 백분율이라 "창 크기를 먼저 확인하라"고 하며 auto-compact 창 수치는 이 가이드를 가리킵니다(`git show 500fe0f7:.claude/rules/SHOULD-ecomode.md`에 python 주석 제거를 적용한 계수: `auto-compact` 가시 1회, `400K` 원문·가시 0회). (334) Opus·Fable 세션도 1M 한도 직전에 compact된다고 적은 v2.1.260 노트는 R013의 HTML 주석 안에만 있습니다(같은 계수: `v2.1.260+` 원문 1, 가시 0). (334) 따라서 가시 규범은 바뀌지 않고, 이 가이드의 이전 절이 적은 1M 창 auto-compact 시점 서술(v2.1.251·260 계열, R013에서 옮긴 원문은 아래 「규칙 본문에서 이전한 버전 서사」의 「R013 — SHOULD-ecomode.md」 소절)이 이 설정 아래에서는 사실과 다를 수 있습니다 [가설 — 판정 기준: 1M 모델 세션에서 compact가 일어난 시점의 토큰 수를 롤아웃 전후로 대조, `/autocompact` 출력]. (334) R013의 작업 유형별 백분율 임계값은 창 대비이므로 창이 400K로 잡히면 같은 백분율이 더 작은 절대 토큰량이 됩니다. (334)
- CHANGELOG 원문: "Fixed /compact and auto-compact sometimes keeping the model's draft notes in front of the conversation summary"
  (334) `/compact`와 auto-compact가 가끔 모델의 초안 노트를 대화 요약 앞에 남기던 결함이 수정되었습니다. (334) 압축 뒤 재주입 경로(SessionStart matcher `compact`)는 이 수정과 관계없이 유효합니다(v2.1.331 절의 같은 측정). (334)
- CHANGELOG 원문: "Fixed the reason being left out when an Agent SDK `PreCompact` callback hook blocks a compaction"
  (334) Agent SDK `PreCompact` 콜백 훅이 압축을 막을 때 그 이유가 빠지던 결함이 수정되었습니다. (334) 추적 settings의 `PreCompact` 훅은 `task-state-precompact.sh` 1개이고(`git show 500fe0f7:.claude/settings.json | jq -r '.hooks.PreCompact[]?.hooks[]?.command'`) 이 스크립트에는 `reason|decision|block`이 일치하는 줄이 0줄입니다(`git show 500fe0f7:.claude/hooks/scripts/task-state-precompact.sh | command grep -c -i -E 'reason|decision|block'` = 0). (334) 원문은 SDK 콜백 훅을 말하므로 settings 훅에는 닿지 않습니다. (334)

### Grep·Glob·paths

- CHANGELOG 원문: "Changed Grep to apply fewer ignore files in some sessions, so it can show files that they used to hide"
  (334) 일부 세션에서 Grep이 적용하는 ignore 파일이 줄어, 이전에는 가려지던 파일이 보일 수 있습니다. (334) 이 저장소는 전수조사에 `git grep`을 쓰도록 정했고(R005 「도구 이름 ≠ 그 프로그램(#1590)」) 전용 Grep 도구는 frontmatter `tools:`에 명시한 에이전트에만 제공됩니다(R002 ‡). (334) 어떤 세션에서 ignore 파일이 몇 개 줄어드는지 원문이 밝히지 않아 R010·R017이 의존하는 검색 결과 집합이 바뀌는지는 측정하지 않았습니다 [가설 — 판정 기준: `.gitignore` 대상 파일을 포함한 저장소에서 같은 패턴의 Grep 결과를 2.1.333과 2.1.334에서 비교]. (334) 확인된 범위는 `git grep`이 tracked 파일만 본다는 R017 「Count Sync」의 기존 경고뿐입니다. (334)
- CHANGELOG 원문: "Fixed Glob and Grep finding nothing for a pattern that starts with `./`, and Grep for a list with a brace pattern, such as `*.{ts,tsx},*.js`"
  (334) `./`로 시작하는 패턴에서 Glob과 Grep이 아무것도 찾지 못하던 결함과, `*.{ts,tsx},*.js`처럼 중괄호 패턴이 든 목록에서 Grep이 찾지 못하던 결함이 수정되었습니다. (334) 이 저장소의 에이전트 위임서는 `git grep`·`find`를 쓰라고 하며(R005 `#1307`), 전용 Glob/Grep 호출 패턴은 측정하지 않았습니다. (334)
- CHANGELOG 원문: "Fixed nested braces in a rule's or skill's `paths` (such as `src/{a,b/{c,d}}/*.ts`) expanding wrongly, so some of the files they name never matched"
  (334) 규칙이나 스킬의 `paths`에 든 중첩 중괄호(예 `src/{a,b/{c,d}}/*.ts`)가 잘못 전개되어 이름 붙인 파일 일부가 매칭되지 않던 결함이 수정되었습니다. (334) 추적 `.claude/rules`와 `.claude/skills`에서 `paths:` 값에 `{` 또는 `}`가 든 줄은 0줄입니다(`git grep -n -E '^\s*(paths:|-\s*"?[^ ]*[{}])' 500fe0f7 -- .claude/rules .claude/skills | command grep -c '[{}]'` = 0, 대조 `git grep -c -P '^paths:' 500fe0f7 -- .claude/rules`는 8개 규칙 파일). (334) 이 저장소의 `paths:` 값은 `**` glob 목록이므로 중첩 중괄호 문제는 관측한 범위에서 발생하지 않습니다. (334)
- CHANGELOG 원문: "Fixed skills not reloading when their folder is located under a `.git` directory"
  (334) 폴더가 `.git` 디렉토리 아래에 있는 스킬이 다시 로드되지 않던 결함이 수정되었습니다. (334) 이 저장소의 스킬은 `.claude/skills` 아래에 있으며 `.git` 아래에 두지 않습니다. (334) 관측한 범위에서 닿는 경로는 없습니다. (334)

### worktree, `/cd`, CwdChanged·FileChanged

- CHANGELOG 원문: "Fixed worktrees starting from the wrong branch or local HEAD after Claude moved into another repository, and with `--worktree` in some bare repositories whose default branch isn't `main`"
  (334) Claude가 다른 저장소로 옮긴 뒤, 그리고 기본 브랜치가 `main`이 아닌 일부 bare 저장소에서 `--worktree`로 시작한 worktree가 잘못된 브랜치나 로컬 HEAD에서 시작하던 결함이 수정되었습니다. (334) 이 저장소의 기본 브랜치는 `develop`입니다(`git symbolic-ref refs/remotes/origin/HEAD` = `refs/remotes/origin/develop`, 2026-12-07 로컬 클론 관측). (334) 규칙은 worktree 격리를 에이전트 `isolation`·EnterWorktree 문맥에서만 다룹니다(`git grep -c -i -F worktree 500fe0f7 -- .claude/rules CLAUDE.md`는 `MUST-agent-design.md` 5줄, `MUST-agent-teams.md` 1줄, `MUST-orchestrator-coordination.md` 2줄, `MUST-parallel-execution.md` 3줄, `MUST-permissions.md` 3줄, `MUST-safety.md` 3줄). (334) 이 저장소는 bare 저장소가 아니므로 측정한 구성에서 이 결함이 닿는 경로는 확인되지 않았습니다. (334) R017 「게이트는 분기 시점 1회가 아니라 상태변경 위임마다」는 공유 워크트리의 브랜치 이동을 다루며 이 수정과 관계없이 유지됩니다. (334)
- CHANGELOG 원문: "Fixed resuming an unchanged worktree dropping an unpushed commit that only its branch still had"
  (334) 변경이 없는 worktree를 재개할 때 그 브랜치에만 남아 있던 푸시되지 않은 커밋이 사라지던 결함이 수정되었습니다. (334) R001 「Destructive Git Commands」의 복구 힌트는 `git reflog`이며 이 수정은 그 규범을 바꾸지 않습니다. (334) 관측한 범위에서 닿는 규칙 문안은 없습니다. (334)
- CHANGELOG 원문: "Fixed `/cd` not loading the new folder's CLAUDE.md after entering and leaving a worktree"
  (334) worktree에 들어갔다 나온 뒤 `/cd`가 새 폴더의 CLAUDE.md를 로드하지 않던 결함이 수정되었습니다. (334) 이 저장소는 `CwdChanged` 훅 1개(`cwd-change-detector.sh`, matcher `*`)를 배선했습니다(`git show 500fe0f7:.claude/settings.json | jq -c '.hooks.CwdChanged'`). (334) R010 「Session Continuity」의 "압축 뒤 CLAUDE.md를 다시 읽는다"는 규범은 `/cd`와 별개이며 바뀌지 않습니다. (334)
- CHANGELOG 원문: "Fixed `CwdChanged` and `FileChanged` hooks: `watchPaths` from HTTP hooks being ignored, and a slower hook from an earlier `cd` replacing the paths of a later one"
  (334) HTTP 훅의 `watchPaths`가 무시되던 결함과, 이전 `cd`의 느린 훅이 나중 `cd`의 경로를 덮어쓰던 결함이 수정되었습니다. (334) 이 저장소의 `CwdChanged`·`FileChanged` 훅은 모두 `command` 타입이며(위 jq 출력) HTTP 훅은 settings에 없으므로 첫 결함의 경로는 확인되지 않았습니다. (334) 둘째 결함은 `cwd-change-detector.sh`가 `watchPaths`를 출력하지 않는 한 닿지 않습니다(`git grep -c -F watchPaths 500fe0f7 -- .claude/hooks` rc=1). (334) 앞 릴리즈의 `FileChanged` 수정은 v2.1.333 절에 있습니다. (334)
- CHANGELOG 원문: "Fixed a plugin's SessionStart hook being skipped in terminal and background sessions when the plugin finished loading after the session started; a mod on that event can now hear it twice"
  (334) 세션이 시작된 뒤에 플러그인 로딩이 끝나면 그 플러그인의 SessionStart 훅이 터미널과 백그라운드 세션에서 건너뛰어지던 결함이 수정되었고, 그 이벤트의 mod는 두 번 들을 수 있습니다. (334) 이 저장소의 SessionStart 훅은 추적 settings의 1개 이벤트 키에 있으며(`git grep -c -F SessionStart 500fe0f7 -- .claude/settings.json` = 1) 플러그인이 아니라 settings 훅입니다. (334) R021의 재주입 경로(SessionStart matcher `compact`)는 settings 훅이므로 이 수정과 관계없이 유효합니다. (334)

### TaskCompleted, managed PostToolUse, Bash

- CHANGELOG 원문: "Fixed teammates and TaskCompleted hooks getting a task's old subject or description when the same update changes it"
  (334) 같은 갱신이 작업의 제목이나 설명을 바꿀 때 팀원과 TaskCompleted 훅이 이전 제목·설명을 받던 결함이 수정되었습니다. (334) 추적 settings에는 `TaskCompleted` 훅 1개(matcher `*`)가 있고 인라인 셸이 `.task_id`와 `.result`만 읽습니다(`git show 500fe0f7:.claude/settings.json | jq -r '.hooks.TaskCompleted[]?.hooks[]?.command'`). (334) subject·description을 읽지 않으므로 이 저장소의 출력은 바뀌지 않습니다. (334)
- CHANGELOG 원문: "Changed managed `PostToolUse` hooks so that when a tool can't use a rewrite, Claude gets an error that says so; return the tool's own output shape to keep the rewrite"
  (334) managed `PostToolUse` 훅이 도구가 쓸 수 없는 재작성을 내면 Claude가 그렇게 알리는 오류를 받으며, 재작성을 유지하려면 도구 자신의 출력 형태를 돌려주라고 안내합니다. (334) 추적 settings의 `PostToolUse` 훅은 17개이고(`git show 500fe0f7:.claude/settings.json | jq -c '[.hooks.PostToolUse[]?.hooks[]?.command]|length'`) managed settings 파일은 추적되지 않습니다(`git ls-tree -r --name-only 500fe0f7 | command grep -i -c managed` = 1이며, 그 한 경로는 `git ls-tree -r --name-only 500fe0f7 | command grep -i managed` = `tests/unit/cli/list-managed.test.ts`로 settings 파일이 아닙니다). (334) 이 저장소 훅은 `additionalContext` 경고를 내는 advisory 형태이고 도구 출력을 재작성하는 형태는 측정하지 않았습니다 [가설 — 재작성 훅이 없습니다. 판정 기준: PostToolUse 스크립트 17개의 출력 JSON 필드 스윕, `updatedToolOutput` 계열 필드 grep]. (334)
- CHANGELOG 원문: "Fixed Bash reporting a failure when a grep, rg, diff or git diff with a variable set before it, such as `LC_ALL=C grep`, finds no match, except after `&&`"
  (334) `LC_ALL=C grep`처럼 변수를 앞에 둔 grep, rg, diff, git diff가 일치를 찾지 못할 때 Bash가 실패로 보고하던 결함이 수정되었으며 `&&` 뒤는 예외입니다. (334) 변수 접두 형태는 `command` 접두까지 포함해 세면 추적 `.claude`·`.github`·`templates`·`scripts`·`src`에서 한 곳이며 그 `templates/` 사본까지 2줄입니다(`git grep -n -E 'LC_ALL=[A-Za-z_.0-9]+ +(command +)?(grep|rg|diff|git diff)' 500fe0f7 -- .claude .github templates scripts src` 출력은 `.claude/skills/agora/scripts/anonymize.sh:266`과 `templates/.claude/skills/agora/scripts/anonymize.sh:266`의 `if LC_ALL=C command grep -Eiq "$AGORA_BANNED_PATTERNS" "$file"; then`). (334) 이 줄은 스크립트 본문의 `if` 조건 안에서 실행되므로 Bash 도구가 실행하는 명령 줄이 아니며, 이 가이드 v2.1.309 절도 같은 줄을 스크립트 본문으로 분류합니다. (334) 그 밖의 스크립트 코드 줄에서 `LC_ALL`은 `export LC_ALL=C` 한 곳(`.claude/hooks/scripts/context-pack-injector.sh:124`와 그 `templates/` 사본)과 awk·tr·sort·sed 앞의 접두 형태로 쓰이며(`git grep -n -E 'LC_ALL=' 500fe0f7 -- .claude templates scripts src`와 `git grep -n -i -E LC_ALL 500fe0f7 -- .github`의 출력 가운데 주석과 `.md` 문서를 뺀 줄), 대조 `git grep -l -i -E LC_ALL 500fe0f7 -- .claude .github`는 `.claude` 6개 파일(`hooks/scripts` 5개, `skills` 1개)과 `.github` 2개 파일입니다. (334) `src`에서는 `src/i18n/index.ts:16`이 `process.env.LC_ALL`을 읽으며(`git grep -n -F 'process.env.LC_ALL' 500fe0f7 -- src`), 이는 셸 대입이 아니라 TypeScript의 환경 변수 읽기이므로 위 `LC_ALL=` 검색에 걸리지 않고 이 수정과도 관계가 없습니다. (334) 따라서 Bash 도구 명령으로서 이 수정이 닿는 호출은 관측하지 않았습니다. (334) R005의 "파이프 뒤 `$?`" 규범(검증은 단독 실행)은 이 수정과 관계없이 유지됩니다. (334)
- CHANGELOG 원문: "Fixed files that start with a UTF-8 byte-order mark being misread: `.mcp.json` in `/team-onboarding`, custom themes, a plugin's `.lsp.json` and `claude gateway`'s managed settings"
  (334) UTF-8 BOM으로 시작하는 파일이 잘못 읽히던 결함이 수정되었으며 대상은 `/team-onboarding`의 `.mcp.json`, 사용자 지정 테마, 플러그인의 `.lsp.json`, `claude gateway`의 managed settings입니다. (334) 추적 루트 `.mcp.json`의 첫 3바이트는 `7b 0a 20`이며 BOM(`ef bb bf`)이 아닙니다(`git show 500fe0f7:.mcp.json | head -c3 | od -An -tx1`). (334) 따라서 이 수정이 닿는 BOM 파일은 관측한 범위에서 없습니다. (334)

### 서브에이전트와 Code Mode

- CHANGELOG 원문: "Fixed subagents in Code Mode failing again in 2.1.333 with "Agent stalled" and losing their command when a script ran for more than 10 minutes"
  (334) Code Mode의 서브에이전트가 2.1.333에서 다시 "Agent stalled"로 실패하고 스크립트가 10분을 넘게 돌면 명령을 잃던 결함이 수정되었습니다. (334) 원문이 "in 2.1.333"이라고 밝히므로 이 결함은 v2.1.333에서 재발한 회귀이고 v2.1.334가 수정했습니다. (334) 추적 `.claude`와 `CLAUDE.md`에서 Code Mode를 가리키는 파일은 0개입니다(`git grep -c -i 'code mode' 500fe0f7 -- .claude CLAUDE.md | wc -l` = 0). (334) 이 회귀 관계는 아래 「되돌림·회귀 짝」 표에 있습니다. (334)

### 되돌림·회귀 짝 (v2.1.333 – v2.1.334)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.333 | v2.1.334 | v2.1.334 본문 "Fixed subagents in Code Mode failing again in 2.1.333 with "Agent stalled" and losing their command when a script ran for more than 10 minutes" | 원문이 2.1.333의 재발이라고 밝힌 회귀 1건 |

(334) 두 릴리즈 본문에서 `revert|rolled back|restor`를 대소문자 무시로 센 결과는 v2.1.333이 1줄(`[VSCode]` 메모리 항목의 "restoring"), v2.1.334가 1줄(`--continue`의 "restoring")이며 둘 다 되돌림 표기가 아닙니다. (334) `Removed`로 시작하는 불릿은 v2.1.333이 0건, v2.1.334가 1건(`[Claude Tag]` Slack 앱 답변 제거)이며 하네스와 무관합니다. (334) `failing again|again in 2.1|regress` 계열은 v2.1.334에서 위 1건뿐입니다. (334) v2.1.333의 `--allowedTools`·`--tools` 변경(1줄)에 대응하는 v2.1.334 항목은 없습니다(`allowedTools|--tools` 계수: v2.1.333 1줄, v2.1.334 0줄). (334) v2.1.333의 `FileChanged` 수정 2건과 v2.1.334의 `CwdChanged`·`FileChanged` 수정은 같은 훅 영역의 후속 수정이지만 원문이 회귀라고 밝히지 않으므로 짝으로 세지 않습니다. (334) 따라서 되돌림·회귀 짝은 1건입니다. (334)

### 기타 항목

- (334) 이 릴리즈 본문의 `- ` 줄 전체는 283건이며(계수 구간: `gh release view v2.1.334 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2013의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 17건(auto-compact 400K, `/compact` 초안 노트, `PreCompact` 이유, Grep ignore 파일, Glob·Grep `./`와 중괄호, `paths` 중첩 중괄호, 스킬 `.git` 아래 reload, worktree 시작점, worktree 재개, `/cd` CLAUDE.md, `CwdChanged`·`FileChanged`, 플러그인 SessionStart, TaskCompleted, managed `PostToolUse`, `LC_ALL=C grep`, BOM, Code Mode 서브에이전트 회귀)이므로 그 밖의 줄은 266건입니다(283 - 17 = 266). (334) 나머지는 `/model` 검색 상자, Vim 모드, Code Mode 세부, `/design-sync`, 플러그인, Windows, 게이트웨이, `[Claude Code on the web]`, `[Remote Control]`, `[Claude Tag]`, `[Code Review]`, VS Code 확장(`[VSCode]` 접두 64줄) 수정이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (334)

### 규칙 반영 판정

- (334) auto-compact 400K: R013 가시 본문은 창 크기를 먼저 확인하라고 규정하므로 규칙을 바꾸지 않습니다. (334) 이 가이드의 이전 절이 적은 1M 창 auto-compact 시점(v2.1.251·260 계열, 아래 「R013 — SHOULD-ecomode.md」 소절의 v2.1.251+·v2.1.260+ 노트 포함)은 기록 시점의 관측이며 위 [가설]의 판정 기준을 관측했을 때 재판정합니다. (334)
- (334) Grep ignore 파일, Glob·Grep 패턴, `paths` 중첩 중괄호, 스킬 reload: 규칙을 바꾸지 않습니다. (334) 관측한 범위에서 사용처가 확인되지 않았거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (334)
- (334) worktree, `/cd`, `CwdChanged`·`FileChanged`, 플러그인 SessionStart, TaskCompleted, managed `PostToolUse`, `LC_ALL=C grep`, BOM, `PreCompact`, Code Mode: 규칙을 바꾸지 않습니다. (334) 측정한 현행 동작(command 타입 훅, 인라인 셸이 읽는 필드, BOM 없음, 변수 접두 grep 0건)이 이 수정의 영향을 받지 않습니다. (334)

**Action items**: (334) 위 「규칙 반영 판정」대로 이 릴리즈에서는 규칙 파일을 고치지 않으며, [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (334)

## v2.1.335 (2026-12-03)

> Issue: #2025 — Claude Code v2.1.335 compatibility documentation
> (335) 이슈 #2025의 `## What's changed` 아래 `- ` 줄 125건과 릴리즈 본문의 `- ` 줄 125건이 같은 순서로 일치했습니다(2026-12-07 python 줄 단위 비교: 순서 일치 125, 집합 차이 0; 재계수 `gh release view v2.1.335 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 125). (335)
> (335) 게시 시각은 `gh release view v2.1.335 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-03T00:17:36Z`입니다. (335)
> (335) 스코프 상한: 2026-12-07 측정에서 `gh release list -R anthropics/claude-code --limit 5`의 첫 항목은 `v2.1.337`(`2026-12-04T19:25:32Z`)이었고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.337`이었습니다. (335) v2.1.336과 v2.1.337은 바로 아래 두 절에서 다루며, 두 릴리즈 본문에 v2.1.335 항목을 되돌린다는 표기는 없습니다(아래 각 절의 「되돌림·회귀 짝」). (335)
> (335) 이 절의 저장소 측정은 삽입 전(a9ee9700) 기준이며 명령은 `git grep <pattern> a9ee9700 -- <pathspec>` 또는 `git show a9ee9700:<path>` 형식입니다. (335) a9ee9700은 `git log -1 --format='%h %s' a9ee9700` 출력 "a9ee9700c Merge pull request #2019 from baekenough/release/v2.0.32"입니다. (335) 가시 본문 판정은 v2.1.333 절과 같은 주석 제거 방식으로 했습니다. (335)

### 훅과 클라우드 세션 (`Interrupt`, `.claude/skills` 플러그인)

- CHANGELOG 원문: "Added an `Interrupt` hook event that fires when a turn is interrupted and says whether a person, another session or the system stopped it"
  (335) 턴이 중단될 때 발화하고 사람, 다른 세션, 시스템 중 누가 멈췄는지 알려 주는 `Interrupt` 훅 이벤트가 추가되었습니다. (335) 추적 settings와 훅 배선 파일 네 개(`.claude/settings.json`, `.claude/hooks/hooks.json`과 두 `templates/` 사본)는 모두 이벤트 키 16개를 두며 `Interrupt` 키는 없습니다(`for f in .claude/settings.json .claude/hooks/hooks.json templates/.claude/settings.json templates/.claude/hooks/hooks.json; do git show "a9ee9700:$f" | jq -c '{n: (.hooks|keys|length), interrupt: (.hooks|has("Interrupt"))}'; done` 출력 네 줄 모두 `{"n":16,"interrupt":false}`). (335) 따라서 이 이벤트는 이 저장소에 배선되어 있지 않으며, 중단 원인을 기록하는 훅을 새로 둘지는 이 절의 범위가 아닙니다. (335)
- CHANGELOG 원문: "Added support for cloud sessions loading the plugins and mods in a repository's `.claude/skills`; a hook that reaches out of its plugin's folder with `../` fails there and can block shell commands"
  (335) 클라우드 세션이 저장소 `.claude/skills`의 플러그인과 mod를 로드하게 되었고, 그 플러그인 폴더 밖을 `../`로 가리키는 훅은 거기서 실패하며 셸 명령을 막을 수 있습니다. (335) 이 저장소의 `.claude/skills` 아래에는 `hooks:` 키를 가진 파일이 없고(`git grep -n -E '^[[:space:]]*hooks:' a9ee9700 -- .claude/skills` 출력 없음, rc=1) 플러그인 매니페스트 경로도 없습니다(`git ls-tree -r --name-only a9ee9700 .claude/skills | command grep -c -E 'plugin\.json$|\.claude-plugin/'` = 0). (335) 관측한 범위에서 `../`로 나가는 스킬 훅은 확인되지 않았습니다. (335)

### `/claude-api` 감사와 컨텍스트 오류

- CHANGELOG 원문: "Added `/claude-api harness-audit` to find agent harness code written for older models (loop limits, sub-agents, context management, injected reminders, session-start code) and propose fixes as a diff"
  (335) 예전 모델용으로 쓴 에이전트 하네스 코드(루프 한도, 서브에이전트, 컨텍스트 관리, 주입 알림, 세션 시작 코드)를 찾아 diff로 고칠 점을 제안하는 `/claude-api harness-audit`가 추가되었습니다. (335) 이 저장소의 규칙은 원문이 예로 든 범주 가운데 서브에이전트 위임(R010 「Core Rule」)과 세션 시작 재주입(R021 「Enforcement Tiers」)을 두지만, 이 명령은 이 절에서 실행하지 않았습니다. (335) 이 저장소에서 `harness-audit` 문자열은 v1.1.5–13 이력 표의 한 줄(`ARCHITECTURE.md`)에만 나오며 이 명령과 무관한 서술이고, 같은 검색의 다른 한 줄은 위키의 별개 명령 `/doctor prompt-audit` 서술입니다(`git grep -n -i -E 'harness-audit|prompt-audit' a9ee9700 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'`). (335) 이 명령이 이 저장소의 훅·스킬에서 무엇을 찾는지는 실행해 보아야 압니다 [가설 — 판정 기준: 2.1.335 이상에서 `/claude-api harness-audit`를 실행한 diff 제안]. (335)
- CHANGELOG 원문: "Improved `/claude-api prompt-audit`: it now flags broad ask-first rules, always-delegate instructions and "treat earlier answers as done" lines, and keeps stop-early guidance the model needs"
  (335) `/claude-api prompt-audit`가 넓은 사전 확인 규칙, 항상 위임하라는 지시, "이전 답을 끝난 것으로 보라"는 줄을 지적하고 모델에 필요한 조기 중단 안내는 남기도록 개선되었습니다. (335) R010의 가시 본문은 오케스트레이터가 파일을 직접 쓰지 않고 모든 파일 수정을 서브에이전트에 위임하라고 규정합니다(`git grep -n -F 'MUST NEVER directly write' a9ee9700 -- .claude/rules/MUST-orchestrator-coordination.md`의 19행, 같은 문장의 99행은 HTML 주석 안). (335) 이 문장은 원문이 말하는 "always-delegate instructions"에 해당할 수 있으나, 이 저장소에서 위임은 역할 분리를 위한 의도된 설계이므로 지적이 나오더라도 그것만으로 규칙을 바꾸지 않습니다. (335) 이 명령은 이 절에서 실행하지 않았습니다 [가설 — 판정 기준: 2.1.335 이상에서 `/claude-api prompt-audit`가 R010 「Core Rule」을 지적하는지 확인]. (335)
- CHANGELOG 원문: "Improved the "Autocompact is thrashing" error to name instruction files such as CLAUDE.md when they take up more of the context than anything else"
  (335) "Autocompact is thrashing" 오류가 CLAUDE.md 같은 지시 파일이 컨텍스트에서 가장 큰 부분을 차지할 때 그 파일을 이름으로 알려 주도록 개선되었습니다. (335) 삽입 전(a9ee9700) 기준 `CLAUDE.md`는 16,744바이트이고(`git cat-file -s a9ee9700:CLAUDE.md`), R016 「예산 게이트」의 python 한 줄을 a9ee9700 블롭에 적용하면 상시 로드분은 46,404자, 전체는 69,184자입니다(경고 한도는 각각 50,000자와 120,000자). (335) 이 저장소의 룰·스킬·훅은 이 오류 문구를 참조하지 않습니다(`git grep -n -i thrashing a9ee9700 -- .claude CLAUDE.md` 출력 없음, rc=1). (335) 이 오류가 이 저장소 세션에서 지시 파일을 지목하는지는 관측하지 않았습니다 [가설 — 판정 기준: 이 오류가 난 세션의 오류 문구에 나온 파일 이름]. (335)

### 샌드박스와 `/rewind`

- CHANGELOG 원문: "Fixed "nice(5) failed: operation not permitted" printed for each background job of a zsh command in the macOS sandbox"
  (335) macOS 샌드박스에서 zsh 명령의 백그라운드 작업마다 "nice(5) failed: operation not permitted"가 출력되던 결함이 수정되었습니다. (335) 추적 settings와 그 `templates/` 사본에는 `sandbox` 키가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "a9ee9700:$f" | jq 'has("sandbox")'; done` = `false`, `false`). (335) 따라서 추적 설정으로는 이 결함의 조건(샌드박스 켜짐)이 만들어지지 않으며, 사용자·local 범위의 샌드박스 설정은 관측하지 않았습니다. (335)
- CHANGELOG 원문: "Fixed `/rewind` leaving out the row of a stopped `context: fork` skill when a message was queued as you pressed Esc, so its edits counted under the prompt before"
  (335) Esc를 누를 때 메시지가 대기열에 있었으면 `/rewind`가 멈춘 `context: fork` 스킬의 행을 빠뜨려 그 편집이 이전 프롬프트에 묶이던 결함이 수정되었습니다. (335) 삽입 전(a9ee9700) 기준 `context: fork`를 선언한 스킬은 10개입니다(`git grep -l -E '^context: fork' a9ee9700 -- '.claude/skills/*/SKILL.md' | wc -l` = 10). (335) 이 스킬들을 Esc로 멈춘 뒤 `/rewind`로 되돌린 경우 2.1.335 이전에는 그 편집이 잘못된 행에 묶였을 수 있습니다 [가설 — 판정 기준: 대기 메시지가 있는 상태에서 fork 스킬을 멈추고 `/rewind` 목록을 2.1.334와 2.1.335에서 비교]. (335)

### 되돌림·회귀 짝 (v2.1.334 – v2.1.335)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| — | — | — | v2.1.335 본문에 회귀·되돌림 표기 없음 | 0건 |

(335) v2.1.335 본문에서 `revert|rolled back|restor`를 대소문자 무시로 센 결과는 1줄(Artifact 도구 항목의 "restored")이며 되돌림 표기가 아닙니다. (335) `failing again|again in 2.1|regress` 계열은 0줄이고 `Removed`로 시작하는 불릿도 0건입니다. (335) 따라서 이 릴리즈 안의 되돌림·회귀 짝은 0건이며, v2.1.335가 원인인 회귀 1건은 v2.1.336 절의 짝 표에 있습니다. (335)

### 기타 항목

- (335) 이 릴리즈 본문의 `- ` 줄 전체는 125건이며(계수 구간: `gh release view v2.1.335 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2025의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 7건(`Interrupt` 훅, 클라우드 세션의 `.claude/skills` 플러그인, `harness-audit`, `prompt-audit`, thrashing 오류의 지시 파일 표시, nice(5) 메시지, `/rewind`의 fork 스킬 행)이므로 그 밖의 줄은 118건입니다(125 - 7 = 118). (335) 나머지는 `claude mcp add --web`, 인자 Tab 완성, click to view, mod API, Windows, Artifact 도구, computer use, Remote Control, 클라우드·self-hosted runner, VS Code 확장(`[VSCode]` 접두 36줄) 항목이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (335)

### 규칙 반영 판정

- (335) `Interrupt` 훅, 클라우드 세션의 스킬 플러그인, nice(5), `/rewind` fork 스킬 행: 규칙을 바꾸지 않습니다. (335) 측정한 현행 배선(이벤트 키 16개 중 `Interrupt` 없음, 스킬 훅 0건, `sandbox` 키 없음)이 이 변경의 영향을 받지 않습니다. (335)
- (335) `harness-audit`, `prompt-audit`, thrashing 오류: 규칙을 바꾸지 않습니다. (335) 두 감사 명령은 실행하지 않았고, R010의 위임 규정은 의도된 설계이므로 감사 결과가 나와도 그 결과만으로 바꾸지 않습니다. (335)

**Action items**: (335) 이슈 #2025의 체크리스트 4항목 처분입니다. (335) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (335) "에이전트 정의 갱신"은 해당 없음입니다(위 측정에서 에이전트 frontmatter를 바꿔야 하는 항목이 없습니다). (335) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.337인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (335) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 없습니다). (335) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (335)

## v2.1.336 (2026-12-03)

> Issue: #2026 — Claude Code v2.1.336 compatibility documentation
> (336) 이슈 #2026의 `## What's changed` 아래 `- ` 줄 182건과 릴리즈 본문의 `- ` 줄 182건이 같은 순서로 일치했습니다(2026-12-07 python 줄 단위 비교: 순서 일치 182, 집합 차이 0; 재계수 `gh release view v2.1.336 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 182). (336)
> (336) 게시 시각은 `gh release view v2.1.336 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-03T20:16:11Z`입니다. (336)
> (336) 스코프 상한은 v2.1.335 절과 같은 2026-12-07 측정(최신 `v2.1.337`, npm `2.1.337`)이며 v2.1.337은 바로 아래 절에서 다룹니다. (336)
> (336) 이 절의 저장소 측정은 삽입 전(a9ee9700) 기준이며 명령 형식은 v2.1.335 절과 같습니다. (336)

### 상태줄 (`used_percentage`)

- CHANGELOG 원문: "Fixed the status line's `used_percentage` and `remaining_percentage` to count against the auto-compact window, like `/context`; for the full window, use `total_input_tokens / context_window_size`"
  (336) 상태줄의 `used_percentage`와 `remaining_percentage`가 `/context`처럼 auto-compact 창을 기준으로 계산되도록 수정되었고, 전체 창 기준 값은 `total_input_tokens / context_window_size`로 구하라고 안내합니다. (336) 이번 릴리즈 변경 전(a9ee9700)의 `.claude/statusline.sh`는 CTX%를 `.context_window.used`와 `.context_window.total`이 있으면 그 비율로, 없으면 `used_percentage`로, 둘 다 없으면 0으로 계산했습니다(`git show a9ee9700:.claude/statusline.sh | sed -n 100p`). (336) 이번 릴리즈(v2.0.33)는 쓰이지 않던 `.context_window.used`·`.context_window.total` 분기를 지워 CTX%를 `used_percentage`(없으면 0)로 계산하게 했고, R012와 R013에 2.1.336+ 기준을 적은 문장을 1줄씩 넣었습니다. (336) 따라서 2.1.336 이상에서 CTX%의 60%·80% 색상은 auto-compact 창 대비 비율이며, R013의 백분율 임계값을 상태줄 CTX%로 읽으면 2.1.336 이상에서는 auto-compact 창 대비 값이 됩니다. (336)

### 스킬·플러그인 (`disable-model-invocation`, `bin/`)

- CHANGELOG 원문: "Fixed skills with `disable-model-invocation: true` being refused in the terminal when you ask for them in a message sent while Claude is working"
  (336) `disable-model-invocation: true`인 스킬을 Claude가 작업하는 동안 보낸 메시지로 요청하면 터미널에서 거부되던 결함이 수정되었습니다. (336) 삽입 전(a9ee9700) 기준 이 값을 선언한 스킬은 10개입니다(`git grep -l -E '^disable-model-invocation: true' a9ee9700 -- '.claude/skills/*/SKILL.md' | wc -l` = 10). (336) 2.1.336 이전에는 이 스킬들을 작업 중에 보낸 메시지로 부르면 거부되었을 수 있습니다 [가설 — 판정 기준: 작업 중에 이 스킬 하나를 부르는 메시지를 보내 2.1.335와 2.1.336의 결과를 비교]. (336)
- CHANGELOG 원문: "Added a `claude plugin validate` warning for a plugin with files in its `bin/` folder, which claude.ai refuses; `--strict` now fails on such a plugin"
  (336) `bin/` 폴더에 파일이 있는 플러그인에 `claude plugin validate`가 경고하고(claude.ai가 거부하므로) `--strict`는 실패하도록 바뀌었습니다. (336) 이 저장소에는 플러그인 매니페스트 경로가 없고(`git ls-tree -r --name-only a9ee9700 | command grep -c -E '(^|/)\.claude-plugin/'` = 0) 최상위 `bin` 디렉토리도 없습니다(`git ls-tree -d --name-only a9ee9700 bin` 출력 없음). (336) 따라서 R017이 규정한 `claude plugin validate` 실행에서 이 경고가 나올 플러그인은 관측한 범위에 없습니다. (336) 이 경고와 `--strict` 실패는 v2.1.346에서 참고(note)로 바뀌었습니다(v2.1.346 절의 「되돌림·회귀 짝」 표 1번). (336/346)

### 세션 재시작·대기 (`/goal`, `git status`, 재시도 watchdog)

- CHANGELOG 원문: "Fixed a background session repeating work after a restart: a turn you stopped with Esc, a prompt you took back with Esc, or a turn that ended on purpose, such as a `/goal` at its Stop-hook limit"
  (336) 재시작 뒤 백그라운드 세션이 Esc로 멈춘 턴, Esc로 거둔 프롬프트, Stop 훅 한도에 이른 `/goal`처럼 의도적으로 끝난 턴의 작업을 되풀이하던 결함이 수정되었습니다. (336) `/fsd` 스킬은 `/goal`을 10줄에서 언급하며(`git grep -c -F '/goal' a9ee9700 -- .claude/skills/fsd/SKILL.md` = 10) 루프를 `/goal`·`/loop`로 표현하는 경로를 둡니다. (336) 2.1.336 이전에 백그라운드로 돌린 `/fsd`가 Stop 훅 한도에서 끝난 뒤 재시작되었다면 끝난 반복을 다시 실행했을 수 있습니다 [가설 — 판정 기준: Stop 훅 한도로 끝난 백그라운드 `/fsd` 세션을 재시작해 반복 재실행 여부를 확인]. (336)
- CHANGELOG 원문: "Fixed subagents and `/clear` each waiting 30 seconds before their first request in folders where `git status` is very slow"
  (336) `git status`가 매우 느린 폴더에서 서브에이전트와 `/clear`가 첫 요청 전에 각각 30초씩 기다리던 결함이 수정되었습니다. (336) 이 저장소는 모든 파일 수정을 서브에이전트에 위임하므로(R010 「Core Rule」, 위 v2.1.335 절의 측정) 서브에이전트 시작이 잦지만, 이 저장소의 `git status`가 30초를 넘는 경우는 관측하지 않았습니다. (336) 같은 계열의 앞선 수정은 v2.1.333 절의 느린 `git status` 항목에 있습니다. (336)
- CHANGELOG 원문: "Added `CLAUDE_CODE_RETRY_WATCHDOG_MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS` so unattended retry mode can end a subagent's wait at some usage limits instead of sleeping until they reset"
  (336) 무인 재시도 모드가 일부 사용량 한도에서 서브에이전트의 대기를 한도가 풀릴 때까지 자는 대신 끝낼 수 있게 하는 `CLAUDE_CODE_RETRY_WATCHDOG_MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS`가 추가되었습니다. (336) 이 저장소의 추적 파일은 이 변수를 쓰지 않습니다(`git grep -n -F 'MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS' a9ee9700 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음, rc=1). (336) 무인 `/fsd` 실행에서 이 변수를 쓸지는 사용자 환경 설정의 몫이며 규칙은 이를 요구하지 않습니다. (336)

### auto mode와 회귀 수정

- CHANGELOG 원문: "Changed auto mode to review more Bash and PowerShell commands"
  (336) auto mode가 더 많은 Bash와 PowerShell 명령을 검토하도록 바뀌었습니다. (336) 추적 project settings의 `defaultMode`는 `bypassPermissions`이며(`git show a9ee9700:.claude/settings.json | jq -r '.permissions.defaultMode // "unset"'` = `bypassPermissions`), R010 「Universal bypassPermissions」 Self-Check 1은 project 범위의 이 값이 2.1.257+에서 무시된다고 규정합니다. (336) 이 저장소 세션의 유효 모드는 이 절에서 실측하지 않았습니다. (336) 따라서 auto mode로 실행되는 세션에서는 이전보다 더 많은 명령이 검토 대상이 되며, 무인 실행에서 거부가 나면 R010 Self-Check 1대로 다른 경로로 재시도하지 않고 보고합니다. (336)
- CHANGELOG 원문: "Fixed a rare case where a session stopped answering prompts without showing an error (regression in 2.1.335)"
  (336) 세션이 오류를 보이지 않고 프롬프트에 답하지 않게 되던 드문 경우가 수정되었으며, 원문은 이를 2.1.335의 회귀라고 밝힙니다. (336) 이 회귀 관계는 아래 「되돌림·회귀 짝」 표에 있습니다. (336) 2.1.335에서 응답 없이 멈춘 세션이 있었다면 이 결함이 원인 후보입니다 [가설 — 판정 기준: 2.1.335 세션의 트랜스크립트에서 오류 없는 무응답 구간 확인]. (336)

### 되돌림·회귀 짝 (v2.1.335 – v2.1.336)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.335 | v2.1.336 | v2.1.336 본문 "Fixed a rare case where a session stopped answering prompts without showing an error (regression in 2.1.335)" | 원문이 2.1.335의 회귀라고 밝힌 1건 |

(336) v2.1.336 본문에서 `revert|rolled back|restor`를 대소문자 무시로 센 결과는 0줄이고 `Removed`로 시작하는 불릿도 0건입니다. (336) `failing again|again in 2.1|regress` 계열은 위 1건뿐입니다. (336) "2.1.335's long-command, path-hint and working-folder Bash fixes"를 다른 요금제에도 적용한다는 Windows 항목은 적용 범위를 넓힌 것이고 회귀가 아니므로 짝으로 세지 않습니다. (336) 따라서 되돌림·회귀 짝은 1건입니다. (336)

### 기타 항목

- (336) 이 릴리즈 본문의 `- ` 줄 전체는 182건이며(계수 구간: `gh release view v2.1.336 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2026의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 8건(상태줄 `used_percentage`, `disable-model-invocation`, 플러그인 `bin/`, 백그라운드 세션 재실행과 `/goal`, 느린 `git status`의 30초 대기, `MAX_SUBAGENT_MODEL_LIMIT_WAIT_MS`, auto mode 검토 확대, 2.1.335 회귀)이므로 그 밖의 줄은 174건입니다(182 - 8 = 174). (336) 나머지는 Enterprise Admin Console, Bedrock·Mantle, Remote Control, mod API, Windows, computer use, 플러그인 명령, VS Code 확장(`[VSCode]` 접두 83줄)과 `[Claude Code on the web]`(5줄) 항목이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (336)

### 규칙 반영 판정

- (336) 상태줄 `used_percentage`: 이번 릴리즈의 상태줄 정리와 R012·R013 각 1줄이 이 변경을 반영합니다. (336) 이 절은 그 근거를 기록하며 규칙 파일을 따로 고치지 않습니다. (336)
- (336) `disable-model-invocation`, 플러그인 `bin/`, 백그라운드 재실행, 느린 `git status`, 재시도 watchdog 변수, auto mode 검토 확대, 2.1.335 회귀: 규칙을 바꾸지 않습니다. (336) 측정한 현행 배선이 이 변경의 영향을 받지 않거나, 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (336)

**Action items**: (336) 이슈 #2026의 체크리스트 4항목 처분입니다. (336) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (336) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 없습니다). (336) "현재 버전과의 호환성 테스트"는 상태줄 변경의 시험을 포함해 이번 릴리즈의 검증 단계(전체 `bun test`)가 맡습니다. (336) "CLAUDE.md 갱신"은 해당 없음입니다. (336)

## v2.1.337 (2026-12-04)

> Issue: #2027 — Claude Code v2.1.337 compatibility documentation
> (337) 이슈 #2027의 `## What's changed` 아래 `- ` 줄 120건과 릴리즈 본문의 `- ` 줄 120건이 같은 순서로 일치했습니다(2026-12-07 python 줄 단위 비교: 순서 일치 120, 집합 차이 0; 재계수 `gh release view v2.1.337 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 120). (337)
> (337) 게시 시각은 `gh release view v2.1.337 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-04T19:25:32Z`입니다. (337)
> (337) 스코프 상한: 2026-12-07 측정에서 `gh release list -R anthropics/claude-code --limit 5`의 첫 항목이 `v2.1.337`이었고 `npm view @anthropic-ai/claude-code version`과 `claude --version`의 출력이 각각 `2.1.337`, `2.1.337 (Claude Code)`였으므로 이 절은 v2.1.337이 최신인 상태를 기준으로 합니다. (337) 2026-12-07 측정 이후 게시되어 2026-12-14에 확인한 v2.1.339, v2.1.340, v2.1.341, v2.1.345, v2.1.346(게시일은 아래 각 절의 제목)은 바로 아래 다섯 절에서 다룹니다. (337) v2.1.339 본문은 v2.1.337의 수정 1건을 되돌렸다고 밝힙니다(v2.1.339 절의 「되돌림·회귀 짝」). (337/339)
> (337) 이 절의 저장소 측정은 삽입 전(a9ee9700) 기준이며 명령 형식은 v2.1.335 절과 같습니다. (337)

### auto mode 판정 실패 처리 (승인 요청, `claude -p` 종료 코드)

- CHANGELOG 원문: "Fixed auto mode refusing actions in VS Code, the desktop app's Code tab and background agents when its safety check can't run: Claude now asks you to approve most of them"
  (337) auto mode의 안전 검사를 실행할 수 없을 때 VS Code, 데스크톱 앱 Code 탭, 백그라운드 에이전트에서 동작을 거부하던 결함이 수정되어, 이제 대부분은 승인을 요청합니다. (337) R010 「Universal bypassPermissions」 Self-Check 1의 가시 본문은 CC 2.1.326+에서 bypassPermissions에서도 일부 호출이 승인을 묻거나 응답할 사람이 없으면 거부된다고 적고 무인 실행의 거부는 다른 경로로 재시도하지 않고 보고하라고 규정합니다(`git grep -n -F '2.1.326+' a9ee9700 -- .claude/rules/MUST-orchestrator-coordination.md`의 598행). (337) 이 변경으로 백그라운드 에이전트에서는 거부 대신 승인 요청이 늘 수 있으며, 응답할 사람이 없는 실행에서 그 요청이 어떻게 끝나는지는 원문이 밝히지 않습니다 [가설 — 판정 기준: 안전 검사를 쓸 수 없는 환경의 백그라운드 에이전트에서 승인 요청의 결과를 관측]. (337) 거부를 보고하고 다른 경로로 재시도하지 않는다는 Self-Check 1의 규범은 이 변경과 관계없이 유지됩니다. (337)
- CHANGELOG 원문: "Changed `claude -p` and SDK runs to end with `is_error: true` and exit 1 when auto mode could not check an action; set `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1` to opt out"
  (337) auto mode가 동작을 검사하지 못했을 때 `claude -p`와 SDK 실행이 `is_error: true`와 종료 코드 1로 끝나도록 바뀌었고, `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR=1`로 끌 수 있습니다. (337) 이 저장소의 `claude -p` 호출 중 agora 스킬의 두 스크립트는 `--tools ""`와 `--strict-mcp-config`로 도구와 MCP 서버 없이 실행합니다(`git grep -n -F -e '--tools "" --strict-mcp-config' a9ee9700 -- .claude/skills/agora/scripts` 출력 3줄 가운데 코드 줄은 `judge.sh:317`과 `reviewers.sh:256`이고 `reviewers.sh:16`은 주석). (337) 도구가 없으면 auto mode가 검사할 동작도 없으므로 이 두 호출은 이 변경의 조건에 들지 않는다고 봅니다 [가설 — 판정 기준: 안전 검사를 쓸 수 없는 환경에서 두 스크립트의 claude 슬롯 종료 코드]. (337) 추적 파일은 `CLAUDE_CODE_DISABLE_UNCHECKED_ACTIONS_ERROR`를 쓰지 않습니다(`git grep -n -F 'UNCHECKED_ACTIONS' a9ee9700 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음, rc=1). (337)

### CLI 플래그 회귀 (`--allowedTools`·`--tools`)

- CHANGELOG 원문: "Fixed launches stopping when `--allowedTools` or `--tools` held an old tool name or a bare `*`, and the resume command printed at exit being refused for some lists (regression in 2.1.333)"
  (337) `--allowedTools`나 `--tools`에 옛 도구 이름이나 맨 `*`가 들어 있으면 실행이 멈추고 종료 때 출력되는 재개 명령이 일부 목록에서 거부되던 결함이 수정되었으며, 원문은 이를 2.1.333의 회귀라고 밝힙니다. (337) agora 스크립트의 `--tools` 값은 빈 문자열 하나이며 옛 도구 이름이나 맨 `*`가 아닙니다(위 `git grep` 출력). (337) `judge.sh`의 203–205행 주석도 2.1.333부터 여러 값으로 나눈 `--tools` 목록이 실행을 멈출 수 있다는 점과 `--tools ""`가 한 값이라는 점을 적습니다(`git show a9ee9700:.claude/skills/agora/scripts/judge.sh | sed -n 203,205p`). (337) 따라서 이 회귀의 조건은 이 저장소의 호출에서 관측되지 않았습니다. (337) v2.1.333 절의 `--allowedTools`·`--tools` 항목이 이 회귀의 원인 변경이며 짝은 아래 표에 있습니다. (337)

### 스킬 frontmatter와 알림 (`background:`, Notification 훅)

- CHANGELOG 원문: "Added "Run in background" for a running skill in Desktop, cloud and Remote Control sessions, except on third-party providers; `background: false` in its frontmatter keeps it in the conversation"
  (337) 서드파티 제공자를 뺀 Desktop, 클라우드, Remote Control 세션에서 실행 중인 스킬에 "Run in background"가 추가되었고, frontmatter `background: false`는 스킬을 대화 안에 둡니다. (337) 삽입 전(a9ee9700) 기준 `background:` 키를 선언한 스킬은 없습니다(`git grep -l -E '^background:' a9ee9700 -- '.claude/skills/*/SKILL.md'` 출력 없음, rc=1). (337) R006 「Skill Frontmatter」의 선택 필드 목록에도 이 키는 없으며(`git show a9ee9700:.claude/rules/MUST-agent-design.md | sed -n 527p`), 이 절은 규칙 문안을 고치지 않습니다. (337)
- CHANGELOG 원문: "Fixed the "Claude is waiting for your input" notification firing while a background subagent waits on its own command or monitor (anthropics/claude-code#98373)"
  (337) 백그라운드 서브에이전트가 자기 명령이나 monitor를 기다리는 동안 "Claude is waiting for your input" 알림이 발화하던 결함이 수정되었습니다. (337) 추적 settings에는 matcher `*`의 Notification 훅 1개가 있으며 이 훅은 알림의 `.message`를 stderr에 `[Hook] Notification:` 접두로 쓰고 입력을 그대로 내보냅니다(`git show a9ee9700:.claude/settings.json | jq -c '[.hooks.Notification[]? | {matcher, cmd: [.hooks[]?.command]}]'`). (337) 따라서 2.1.337 이전에는 백그라운드 서브에이전트의 대기마다 이 훅이 불필요한 알림 줄을 남겼을 수 있습니다 [가설 — 판정 기준: 명령을 기다리는 백그라운드 서브에이전트가 있는 세션의 Notification 훅 출력 횟수를 2.1.336과 2.1.337에서 비교]. (337)

### 백그라운드·예약·compaction·worktree

- CHANGELOG 원문: "Fixed background subagents that had stopped to wait on a Monitor watch not waking in the terminal when the watch ended"
  (337) Monitor 감시를 기다리려고 멈춘 백그라운드 서브에이전트가 감시가 끝나도 터미널에서 깨어나지 않던 결함이 수정되었습니다. (337) R002의 가시 Tier 3 행은 `Monitor`를 도구로 나열합니다(`git grep -n -w -F Monitor a9ee9700 -- .claude/rules/MUST-permissions.md`의 17행). (337) 백그라운드 서브에이전트에게 Monitor 대기를 지시하는 스킬 절차는 이 절에서 찾지 않았습니다. (337)
- CHANGELOG 원문: "Fixed `/loop` and other session-only scheduled tasks running twice after forking a session that is still open"
  (337) 아직 열려 있는 세션을 fork한 뒤 `/loop`와 그 밖의 세션 전용 예약 작업이 두 번 실행되던 결함이 수정되었습니다. (337) `/fsd` 스킬은 `/loop`를 7줄에서 언급합니다(`git grep -c -F '/loop' a9ee9700 -- .claude/skills/fsd/SKILL.md` = 7). (337) 2.1.337 이전에 `/loop`로 돌던 `/fsd` 세션을 fork했다면 반복이 두 번 실행되었을 수 있습니다 [가설 — 판정 기준: `/loop`가 걸린 세션을 fork한 뒤 예약 실행 횟수 확인]. (337)
- CHANGELOG 원문: "Fixed Claude losing the git branch and status after a compaction in folders where `git status` is slow"
  (337) `git status`가 느린 폴더에서 compaction 뒤 Claude가 git 브랜치와 상태를 잃던 결함이 수정되었습니다. (337) R017 「Pre-Branch Freshness Gate」 DETAIL의 v2.1.269/271 노트는 compaction 뒤 시스템 컨텍스트의 git status를 다루며(`git grep -n -F 'v2.1.269/271+' a9ee9700 -- .claude/rules/MUST-sync-verification.md`의 217행), 그 규범은 상태변경 위임 직전마다 브랜치와 HEAD를 다시 측정하라는 것입니다. (337) 이 규범은 시스템 컨텍스트의 git 표시에 기대지 않으므로 이 수정과 관계없이 유지됩니다. (337)
- CHANGELOG 원문: "Fixed worktree sessions and subagents refusing commands that name a path or branch such as `tests/eval` or `x/source`"
  (337) worktree 세션과 서브에이전트가 `tests/eval`이나 `x/source`처럼 경로나 브랜치를 이름에 담은 명령을 거부하던 결함이 수정되었습니다. (337) 삽입 전(a9ee9700) 기준 추적 경로 가운데 경로 성분이 정확히 `eval`이나 `source`인 것은 없습니다(`git ls-tree -r --name-only a9ee9700 | command grep -c -E '(^|/)(eval|source)(/|$)'` = 0). (337) worktree 격리 절차는 `omcustom-auto-improve` 스킬의 `EnterWorktree` 단계입니다(`git grep -n -F EnterWorktree a9ee9700 -- .claude/skills/omcustom-auto-improve/SKILL.md`의 59행). (337) 원문의 두 예가 어떤 공통 조건으로 거부되었는지 밝히지 않으므로 이 저장소의 다른 경로가 해당했는지는 판정하지 않았습니다 [가설 — 판정 기준: worktree 세션에서 `packages/eval-core` 같은 경로를 이름에 담은 명령을 2.1.336과 2.1.337에서 실행]. (337)

### 되돌림·회귀 짝 (v2.1.333 – v2.1.337)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.333 | v2.1.337 | v2.1.337 본문 "Fixed launches stopping when `--allowedTools` or `--tools` held an old tool name or a bare `*`, and the resume command printed at exit being refused for some lists (regression in 2.1.333)" | 원문이 2.1.333의 회귀라고 밝힌 1건 |

(337) v2.1.337 본문에서 `revert|rolled back|restor`를 대소문자 무시로 센 결과는 0줄입니다. (337) `Removed`로 시작하는 불릿은 1건(`[VSCode]` 권한 카드의 프로젝트 밖 읽기 경고 제거)이며 하네스와 무관합니다. (337) `failing again|again in 2.1|regress` 계열은 위 1건뿐이고 `allowedTools|--tools` 계수는 v2.1.335 0줄, v2.1.336 0줄, v2.1.337 1줄입니다. (337) 따라서 되돌림·회귀 짝은 1건입니다. (337)

### 기타 항목

- (337) 이 릴리즈 본문의 `- ` 줄 전체는 120건이며(계수 구간: `gh release view v2.1.337 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2027의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 9건(auto mode 승인 요청, `claude -p` 종료 코드, `--allowedTools`·`--tools` 회귀, 스킬 `background:`, 대기 알림, Monitor 대기 서브에이전트, `/loop` 두 번 실행, compaction 뒤 git 상태, worktree 경로 거부)이므로 그 밖의 줄은 111건입니다(120 - 9 = 111). (337) 나머지는 mod API, `/plugin`, Remote Control, 클라우드·self-hosted runner, Windows, computer use, 화면 표시, VS Code 확장(`[VSCode]` 접두 26줄) 항목이며 직접 영향 경로는 관측하지 않았습니다 [가설]. (337)

### 규칙 반영 판정

- (337) auto mode 승인 요청과 `claude -p` 종료 코드: 규칙을 바꾸지 않습니다. (337) R010 Self-Check 1은 이미 2.1.326+의 승인 요청·거부를 전제로 보고를 요구하며, agora의 `claude -p` 호출은 도구 없이 실행되어 [가설]의 판정 기준을 관측했을 때 재판정합니다. (337)
- (337) `--allowedTools`·`--tools` 회귀, 스킬 `background:`, 대기 알림, Monitor, `/loop`, compaction 뒤 git 상태, worktree 경로: 규칙을 바꾸지 않습니다. (337) 측정한 현행 호출과 배선이 이 변경의 조건에 들지 않거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (337)

**Action items**: (337) 이슈 #2027의 체크리스트 4항목 처분입니다. (337) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (337) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 없습니다). (337) "현재 버전과의 호환성 테스트"는 설치된 CLI가 2.1.337인 환경의 이번 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (337) "CLAUDE.md 갱신"은 해당 없음입니다. (337) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (337)

## v2.1.339 (2026-12-07)

> Issue: #2058 — Claude Code v2.1.339
> (339) 이슈 #2058의 `## What's changed` 아래 `- ` 줄 123건과 릴리즈 본문의 `- ` 줄 123건이 같은 순서로 일치했습니다(2026-12-14 비교 결과 파일 `.claude/outputs/sessions/2026-12-14/cc-note-compare-2.1.339.md`의 기록: 순서 일치 123, 집합 차이 0; 재계수 `gh release view v2.1.339 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 123). (339)
> (339) 게시 시각은 `gh release view v2.1.339 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-07T21:23:46Z`입니다. (339)
> (339) 스코프 상한: 2026-12-14 측정에서 `gh release list -R anthropics/claude-code --limit 8`의 첫 항목은 `v2.1.346`(`2026-12-11T19:54:56Z`)이었고 `npm view @anthropic-ai/claude-code version` 출력은 `2.1.346`, `claude --version` 출력은 `2.1.346 (Claude Code)`였습니다. (339/346) 2.1.338, 2.1.342, 2.1.343, 2.1.344는 `gh release view v<버전> -R anthropics/claude-code --json tagName`이 네 버전 모두 `release not found`를 출력했으므로 이 가이드의 이번 다섯 절(v2.1.339, v2.1.340, v2.1.341, v2.1.345, v2.1.346)에서 다루지 않습니다. (339)
> (339) 이 절의 저장소 측정은 삽입 전(4fa90f97) 기준이며 명령은 `git grep <pattern> 4fa90f97 -- <pathspec>` 또는 `git show 4fa90f97:<path>` 형식입니다. (339) 4fa90f97은 `git log -1 --format='%h %s' 4fa90f97` 출력 "4fa90f976 Merge pull request #2056 from baekenough/release/v2.0.36"입니다. (339)

### auto mode 안전 검사와 훅 (`updatedInput`, 승인 요청, 읽기 확인 제거)

- CHANGELOG 원문: "Added a warning that auto mode's built-in safety check is ending, in sessions that connect to Anthropic directly or through a gateway and don't get the server-side check that replaces it"
- CHANGELOG 원문: "Added a warning about what will change for hooks that edit tool input after auto mode's built-in safety check ends, for sessions that connect to Anthropic directly or through a gateway"
  (339) Anthropic에 직접 또는 게이트웨이로 연결하면서 대체 서버 측 검사를 받지 못하는 세션에는 auto mode 내장 안전 검사가 끝난다는 경고가 추가되었고, 안전 검사가 끝난 뒤 도구 입력을 고치는 훅에 무엇이 달라지는지 알리는 경고도 추가되었습니다. (339) 관측한 범위(`git grep -n -F updatedInput 4fa90f97 -- .claude/hooks .claude/settings.json templates/.claude/hooks templates/.claude/settings.json` 출력 없음, rc=1; 대소문자 무시와 공백·밑줄·하이픈 변형 `git grep -n -i -E 'updated[ _-]?input' 4fa90f97 -- .claude/hooks .claude/settings.json templates/.claude/hooks templates/.claude/settings.json`도 출력 없음)에서 도구 입력을 고치는 훅은 확인되지 않았습니다. (339) 이 두 명령은 `.claude/skills`와 `.claude/agents`의 frontmatter 훅과 사용자·local settings를 보지 않으므로 그곳의 훅은 판정하지 않았습니다. (339)
- CHANGELOG 원문: "Changed auto mode to ask you in more cases, instead of refusing, when its safety check can't run: about actions, and about new hosts that sandboxed commands try to reach"
- CHANGELOG 원문: "Removed auto mode's one-time question before its first read outside the working directories; `permissions.blockReadsOutsideWorkingDirectories` still blocks such reads"
  (339) auto mode는 안전 검사를 실행할 수 없을 때 동작과 샌드박스 명령이 닿으려는 새 호스트에 대해 거부하는 대신 더 많은 경우에 사용자에게 묻도록 바뀌었습니다. (339) 작업 디렉토리 밖을 처음 읽기 전에 한 번 묻던 질문은 제거되었으나, `permissions.blockReadsOutsideWorkingDirectories`는 계속 그런 읽기를 막습니다. (339) 이 키는 추적 settings에 없습니다(`git grep -c -i blockReads 4fa90f97 -- .claude/settings.json templates/.claude/settings.json` 출력 없음, rc=1). (339) R002 본문의 언급은 HTML 주석 안에만 있습니다(`git show 4fa90f97:.claude/rules/MUST-permissions.md | python3 -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print(t.count('blockReadsOutsideWorkingDirectories'),v.count('blockReadsOutsideWorkingDirectories'))"` 출력 `3 0`, 앞이 주석 포함 횟수이고 뒤가 주석 제거 뒤 횟수). (339) R010 「Universal bypassPermissions」 Self-Check 1은 무인 실행에서 거부가 나면 다른 경로로 재시도하지 않고 보고하라고 규정하며, 이 변경으로 거부 대신 승인 요청이 늘 수 있으나 응답할 사람이 없는 실행에서 그 요청이 어떻게 끝나는지는 원문이 밝히지 않습니다 [가설 — 판정 기준: 안전 검사를 쓸 수 없는 환경의 백그라운드 에이전트에서 승인 요청의 결과를 관측]. (339) 위 v2.1.337 절의 auto mode 항목이 같은 계열의 앞선 변경입니다. (339)

### 질문 화면과 서브에이전트 모델 (`AskUserQuestion`)

- CHANGELOG 원문: "Removed option previews and the "Chat about this" row from Claude's questions in the terminal"
- CHANGELOG 원문: "Improved Claude's multiple-choice questions: type on any option to answer in your own words, and Esc moves what you typed to the prompt"
  (339) 터미널의 Claude 질문에서 옵션 미리보기와 "Chat about this" 행이 제거되었고, 객관식 질문은 어느 옵션에서든 입력해 자기 말로 답할 수 있으며 Esc는 입력한 내용을 프롬프트로 옮깁니다. (339) 추적 파일에서 "Chat about this" 문자열은 확인되지 않았습니다(`git grep -n -i -E 'chat[ -]about[ -]this' 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음). (339) `AskUserQuestion`을 언급하는 스킬 파일은 2개(`omcustom-feedback`, `post-release-followup`)이며(`git grep -l -F AskUserQuestion 4fa90f97 -- ':(glob).claude/skills/**'`), 두 파일을 포함한 `.claude/skills` 아래에서 `preview` 단어는 20줄에 나옵니다(`git grep -n -i -w preview 4fa90f97 -- ':(glob).claude/skills/**' | wc -l`). (339) 이 20줄이 `AskUserQuestion` 옵션 미리보기를 가리키는지는 판별하지 않았습니다 [가설 — 판정 기준: 그 두 파일에서 `preview`가 나오는 줄의 맥락]. (339) R008 「Required-Parameter Completeness Check」가 요구하는 `questions` 배열 완비는 이 변경과 관계없이 유지됩니다. (339)
- CHANGELOG 원문: "Improved subagent launches: Claude is now less likely to pick a costlier model than your session's without being asked"
  (339) 서브에이전트를 시작할 때 요청하지 않았는데 세션의 모델보다 비싼 모델을 고를 가능성이 줄어들도록 개선되었습니다. (339) 이 저장소에서 `model:` 키를 선언한 에이전트 정의 파일은 50개이며(`git grep -l -E '^model:' 4fa90f97 -- ':(glob).claude/agents/*.md' | wc -l` = 50), 값은 `claude-opus-5-5` 5개, `claude-sonnet-5-5` 42개, `haiku` 3개입니다(`git grep -h -E '^model:' 4fa90f97 -- ':(glob).claude/agents/*.md' | sed 's/^[^:]*://' | sort | uniq -c`). (339) R009 「Agent Tool Requirements」는 `model`을 비용 최적화용으로 지정하라고 규정합니다. (339) 이 변경이 `model`을 생략한 Agent 호출의 선택에만 닿는지는 원문이 밝히지 않습니다 [가설 — 판정 기준: `model` 생략 호출의 실제 모델을 2.1.337과 2.1.339에서 비교]. (339)

### worktree·훅 입력·HTTP 훅·CLAUDE.md 로딩

- CHANGELOG 원문: "Fixed worktrees being removed although work had just been saved in them, a workflow was running in them, or the session was launched in them"
  (339) 방금 저장한 작업이 있거나 워크플로가 실행 중이거나 세션이 시작된 worktree가 제거되던 결함이 수정되었습니다. (339) `omcustom-auto-improve` 스킬은 `EnterWorktree` 도구로 `auto-improve-{YYYYMMDD}` worktree를 만듭니다(`git grep -n -F EnterWorktree 4fa90f97 -- .claude/skills/omcustom-auto-improve/SKILL.md` 3줄: Step 4 본문, 격리 표, 실패 행). (339) 이 스킬로 만든 worktree가 2.1.339 이전에 제거된 사례는 관측하지 않았습니다 [가설 — 판정 기준: 저장 직후의 auto-improve worktree 존재를 2.1.337과 2.1.339에서 비교]. (339)
- CHANGELOG 원문: "Fixed Stop hooks receiving an earlier turn's reply in `last_assistant_message` when a turn ended with no text"
  (339) turn이 텍스트 없이 끝났을 때 Stop 훅이 앞선 turn의 답을 `last_assistant_message`로 받던 결함이 수정되었습니다. (339) `last_assistant_message`를 포함한 파일은 훅 스크립트 2개(`subagent-failure-advisor.sh`, `task-outcome-recorder.sh`)입니다(`git grep -l -F last_assistant_message 4fa90f97 -- .claude/hooks .claude/statusline.sh .claude/settings.json` 출력 2줄). (339) `Stop` 이벤트에 배선된 스크립트 6개는 `stop-console-audit.sh`, `eval-core-batch-save.sh`, `feedback-collector.sh`, `session-reflection.sh`, `skill-extractor-analyzer.sh`, `auto-dev-token-summary.sh`이며(`git show 4fa90f97:.claude/settings.json | jq -r '.hooks.Stop[].hooks[].command'`) 위 2개와 겹치지 않습니다. (339) `task-outcome-recorder.sh`는 `SubagentStop`에, `subagent-failure-advisor.sh`는 `PostToolUseFailure`에 배선되어 있어(`git show 4fa90f97:.claude/settings.json | jq -r '.hooks|to_entries[]|select(.value|tostring|contains("task-outcome-recorder"))|.key'` 출력 `SubagentStop`, 같은 명령의 `subagent-failure-advisor` 판은 `PostToolUseFailure`) 이 수정의 조건인 Stop 훅에는 해당하지 않는다고 봅니다 [가설 — 판정 기준: 원문이 `SubagentStop` 훅도 포함하는지 확인]. (339)
- CHANGELOG 원문: "Changed how HTTP hooks are sent behind a company proxy with the Bash sandbox on; list each hook's host in `sandbox.network.allowedDomains`"
  (339) 회사 프록시 뒤에서 Bash 샌드박스가 켜진 채 HTTP 훅을 보내는 방식이 바뀌었으며 각 훅의 호스트를 `sandbox.network.allowedDomains`에 적어야 합니다. (339) 추적 settings 2개에서 `type`이 `http`인 항목, `url` 키를 가진 객체, `sandbox` 키는 모두 0개입니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "4fa90f97:$f" | jq -c '{http: ([.. | objects | select(.type?=="http")] | length), url: ([.. | objects | select(has("url"))] | length), sandbox: has("sandbox")}'; done` 출력 두 줄 모두 `{"http":0,"url":0,"sandbox":false}`). (339) 따라서 추적 설정으로는 이 변경의 조건이 만들어지지 않으며 사용자·local 범위는 관측하지 않았습니다. (339)
- CHANGELOG 원문: "Fixed `CLAUDE.md` imports of Markdown files not loading when a comma or period follows, and `@agent-name` mentions being ignored when a period follows"
  (339) `CLAUDE.md`의 Markdown import가 뒤에 쉼표나 마침표가 올 때 로드되지 않던 결함과 `@agent-name` 멘션이 뒤에 마침표가 올 때 무시되던 결함이 수정되었습니다. (339) 루트 `CLAUDE.md`에는 골뱅이 문자로 시작하는 토큰이 없습니다(`git grep -n -P '(?<![\w@/])@[A-Za-z][\w./~-]*' 4fa90f97 -- CLAUDE.md` 출력 없음). (339) R015가 안내하는 멘션 형식은 `{agent-name}` 앞에 골뱅이를 붙인 것이며 해당 줄은 2줄입니다(`git grep -n -P '\x40\{agent-name\}' 4fa90f97 -- CLAUDE.md ':(glob).claude/rules/*.md'`, 모두 `MUST-intent-transparency.md`). (339) 규칙 파일에서 `@이름` 바로 뒤에 마침표가 오는 줄은 0줄입니다(`git grep -n -P '@[a-z][a-z0-9]*(-[a-z0-9]+)+\.(\s|$)' 4fa90f97 -- CLAUDE.md ':(glob).claude/rules/*.md' | wc -l`). (339) 사용자가 입력창에 마침표를 붙여 쓴 멘션은 저장소 파일이 아니므로 판정하지 않았습니다. (339)

### 되돌림·회귀 짝 (v2.1.337 – v2.1.339)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.337 | v2.1.339 | v2.1.339 본문 "Reverted the 2.1.337 fix for repeated refused requests in cloud sessions at a usage limit, because it could make Claude start again after you pressed Stop" | 원문이 2.1.337의 수정을 되돌렸다고 밝힌 1건 |
| 2 | 미표기 | v2.1.339 | v2.1.339 본문 "Removed auto mode's one-time question before its first read outside the working directories; `permissions.blockReadsOutsideWorkingDirectories` still blocks such reads" | 행동 제거, 되돌림 아님 |
| 3 | 미표기 | v2.1.339 | v2.1.339 본문 "Removed option previews and the "Chat about this" row from Claude's questions in the terminal" | 행동 제거, 되돌림 아님 |

(339) 1번이 되돌린 v2.1.337 항목은 원문이 항목을 직접 지목하지 않으며, v2.1.337 본문에서 같은 주제를 다루는 줄은 "Fixed cloud sessions at a usage limit sending a refused request for every new notification" 한 줄입니다(`gh release view v2.1.337 -R anthropics/claude-code --json body --jq .body | grep -n -i -E 'refused|usage limit'`의 출력 가운데 사용량 한도 항목). (339) 그 줄이 되돌려진 항목이라는 판정은 원문이 지목하지 않았으므로 [가설 — 판정 기준: 2.1.339 이후 같은 증상의 재발 여부와 원문 이슈 기록]입니다. (339) v2.1.337 절이 다룬 9건(그 절 「기타 항목」의 괄호 목록)에는 이 줄이 들어 있지 않으며 이 줄은 그 절의 「기타 항목」 111건에 속합니다. (339) v2.1.339 본문(`gh release view v2.1.339 -R anthropics/claude-code --json body --jq .body`)에서 `grep -c -i -E 'revert|roll(ed)?[ -]?back|restor'`로 센 결과는 1줄(1번)이고 `grep -c '^- Removed'`로 센 `Removed`로 시작하는 불릿은 2건(2번, 3번)이며 `grep -c -i regress`는 0줄입니다. (339) `grep -c -i removed`로 센 결과는 4줄이며 나머지 2줄은 worktree가 제거되던 결함과 `[VSCode]` 항목의 업데이트가 버전을 지운 결함이므로 행동 제거가 아니라 결함 서술입니다. (339) `grep -n -E '2\.1\.[0-9]{3}'`으로 센 결과는 2줄이며 하나는 1번이고 다른 하나는 `[Remote Control]` 항목의 요구 버전 안내(v2.1.334 이상)이므로 짝이 아닙니다. (339) `grep -c -i -w again`으로 센 결과는 4줄이며 1번만 되돌림이고 나머지 3줄은 "don't ask again" 대화상자 문구, `/btw`의 캐시 비용 결함, Windows worktree 항목의 MCP 서버 재등록 안내입니다. (339) 1번이 되돌린 수정의 증상(Stop을 누른 뒤 Claude가 다시 시작함)은 이후 릴리즈 본문의 "Claude sometimes starting again just after you press Stop in a cloud session"(v2.1.340), "Claude starting again by itself after you press Stop all tasks"(v2.1.341), "running an old message again after you press Stop"(v2.1.346)으로 계속 나옵니다. (339/340/341/346) 이 세 줄은 각 절의 「기타 항목」 줄 수에 속하며 그 절이 다룬 줄이 아닙니다. (339/340/341/346) 따라서 되돌림 짝은 1건, 행동 제거는 2건입니다. (339)

### 기타 항목

- (339) 이 릴리즈 본문의 `- ` 줄 전체는 123건이며(계수 구간: `gh release view v2.1.339 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2058의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 12건(auto mode 안전 검사 종료 경고, 도구 입력 훅 경고, auto mode 승인 요청 확대, 읽기 확인 제거, 옵션 미리보기 제거, 객관식 질문 개선, 서브에이전트 모델 선택, worktree 제거 결함, Stop 훅의 `last_assistant_message`, HTTP 훅 프록시, `CLAUDE.md` import와 멘션, v2.1.337 수정 되돌림)이므로 그 밖의 줄은 111건입니다(123 - 12 = 111). (339) 나머지에는 `[VSCode]` 접두 42줄, `[Claude Code on the web]` 7줄, `Self-hosted runner:` 7줄, `Windows:` 3줄, `Mods:` 2줄, `[Remote Control]` 1줄, `[Claude Tag]` 1줄(접두별 계수 명령은 `gh release view v2.1.339 -R anthropics/claude-code --json body --jq .body | grep -c '^- \[VSCode\]'` 형식이며 접두만 `'^- \[Claude Code on the web\]'`, `'^- Self-hosted runner'`, `'^- Windows'`, `'^- Mods'`, `'^- \[Remote Control\]'`, `'^- \[Claude Tag\]'`, `'^- Gateway'`로 바꿉니다)과 계정·조직 전환 안내, Bedrock·Vertex·Foundry 모델 목록, 입력·화면·플러그인 항목이 있으며 직접 영향 경로는 관측하지 않았습니다 [가설]. (339)

### 규칙 반영 판정

- (339) auto mode 승인 요청과 읽기 확인 제거: 규칙을 바꾸지 않습니다. (339) R010 Self-Check 1은 이미 승인 요청과 거부를 전제로 보고를 요구하며, `blockReadsOutsideWorkingDirectories`는 추적 settings에 없습니다. (339)
- (339) 도구 입력 훅 경고, 질문 화면, 서브에이전트 모델, worktree, Stop 훅, HTTP 훅, `CLAUDE.md` import: 규칙을 바꾸지 않습니다. (339) 측정한 현행 배선이 이 변경의 조건에 들지 않거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (339)

**Action items**: (339) 이슈 #2058의 체크리스트 4항목 처분입니다. (339) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (339) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (339) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.346인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (339) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (339) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (339)

## v2.1.340 (2026-12-08)

> Issue: #2060 — Claude Code v2.1.340
> (340) 이슈 #2060의 `## What's changed` 아래 `- ` 줄 75건과 릴리즈 본문의 `- ` 줄 75건이 같은 순서로 일치했습니다(2026-12-14 비교 결과 파일 `.claude/outputs/sessions/2026-12-14/cc-note-compare-2.1.340.md`의 기록: 순서 일치 75, 집합 차이 0; 재계수 `gh release view v2.1.340 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 75). (340)
> (340) 게시 시각은 `gh release view v2.1.340 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-08T22:05:51Z`입니다. (340)
> (340) 스코프 상한은 위 v2.1.339 절과 같은 2026-12-14 측정(최신 `v2.1.346`, npm `2.1.346`)입니다. (340/346)
> (340) 이 절의 저장소 측정은 삽입 전(4fa90f97) 기준이며 명령 형식은 위 v2.1.339 절과 같습니다. (340)

### 플러그인 회귀와 권한 모드 (accept edits `mv`, auto mode MCP 브라우저)

- CHANGELOG 원문: "Fixed some plugins being turned off by an update (regression in 2.1.339)"
  (340) 업데이트가 일부 플러그인을 꺼 버리던 결함이 수정되었으며, 원문은 이를 2.1.339의 회귀라고 밝힙니다. (340) 이 회귀 관계는 아래 「되돌림·회귀 짝」 표에 있습니다. (340) 루트 `CLAUDE.md`의 가시 본문은 필수 플러그인 5종(`superpowers` 포함)을 안내하며(`git grep -c -F '필수 5종' 4fa90f97 -- CLAUDE.md` = 1줄), `superpowers`는 주석 포함 9회, 가시 본문 2회 나옵니다(`git show 4fa90f97:CLAUDE.md | python3 -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print(t.count('superpowers'),v.count('superpowers'))"` 출력 `9 2`, 앞이 주석 포함 횟수). (340) 2.1.339에서 필수 플러그인이 꺼진 세션이 있었다면 이 결함이 원인 후보이며 이 절에서 관측하지 않았습니다 [가설 — 판정 기준: 2.1.339 세션의 `/plugin` 목록에서 필수 플러그인 5종의 활성 여부]. (340)
- CHANGELOG 원문: "Changed accept edits mode to ask before every `mv`; headless, background and scheduled runs in that mode now need an allow rule such as `Bash(mv *)`"
  (340) accept edits 모드가 모든 `mv` 앞에서 묻도록 바뀌었으며, 이 모드의 headless·백그라운드·예약 실행에는 `Bash(mv *)` 같은 allow 규칙이 필요합니다. (340) 추적 `.claude/settings.json`의 `permissions.allow` 항목 중 `mv`를 포함하는 것은 0개이고(`git show 4fa90f97:.claude/settings.json | jq '[.permissions.allow[]? | select(test("mv";"i"))] | length'` = 0), `deny`와 `ask` 항목도 0개입니다(`git show 4fa90f97:.claude/settings.json | jq -c '{deny:(.permissions.deny|length), ask:(.permissions.ask|length)}'` = `{"deny":0,"ask":0}`). (340) project `defaultMode`는 `bypassPermissions`이며 CC 2.1.257+에서 project 범위의 이 값은 무시되므로(R010 「Universal bypassPermissions」 Self-Check 1) accept edits 모드로 도는 무인 실행이 있는지는 유효 모드를 실측해야 판정할 수 있고 이 절에서는 실측하지 않았습니다. (340) 이 저장소의 어느 절차가 `mv`를 실행하는지는 이 절에서 판별하지 않았습니다 [가설 — 판정 기준: accept edits 모드로 도는 무인 `/fsd` 실행에서 `mv` 승인 요청의 발생 여부]. (340)
- CHANGELOG 원문: "Changed auto mode to block browser and simulator actions from MCP servers, such as Playwright clicks, when its safety check flags them, even if a rule allows them"
  (340) auto mode가 안전 검사가 지적한 MCP 서버의 브라우저·시뮬레이터 동작(Playwright 클릭 등)을 규칙이 허용해도 막도록 바뀌었습니다. (340) 이 저장소의 `.claude/settings.json`에는 `mcp__playwright__.*|mcp__claude-in-chrome__.*`에 걸리는 PostToolUse 훅이 1개 있으며 Playwright·Chrome MCP 출력을 Haiku 요약으로 압축합니다(`git grep -n -F 'mcp__playwright__' 4fa90f97 -- .claude/settings.json` 출력 1줄). (340) `playwright`(대소문자 무시)를 언급하는 스킬·에이전트·settings 파일은 4개입니다(`git grep -l -i playwright 4fa90f97 -- .claude/skills .claude/agents .claude/settings.json`: `qa-engineer.md`, `settings.json`, `playwright-compress/SKILL.md`, `stack-diagram-integration/SKILL.md`). (340) 이 훅은 도구 출력을 압축할 뿐 동작을 허용하는 규칙이 아니므로 위 변경의 직접 대상은 아니라고 봅니다 [가설 — 판정 기준: auto mode에서 Playwright MCP 클릭이 안전 검사로 막히는지 관측]. (340)
- CHANGELOG 원문: "Fixed auto mode refusing many actions that one of your hooks had changed"
  (340) 훅이 바꾼 동작을 auto mode가 대량으로 거부하던 결함이 수정되었습니다. (340) 위 v2.1.339 절에서 측정한 대로 관측한 범위(`git grep -n -F updatedInput 4fa90f97 -- .claude/hooks .claude/settings.json templates/.claude/hooks templates/.claude/settings.json` 출력 없음, rc=1)에서 이 저장소의 훅은 도구 입력을 고치지 않으므로 이 결함의 조건에 들지 않는다고 봅니다 [가설 — 판정 기준: 도구 입력을 바꾸는 훅을 두는 경우의 auto mode 거부 여부]. (340)

### 스킬 frontmatter 한도와 서브에이전트·훅 수정

- CHANGELOG 원문: "Changed skills, commands, and agents from a project or plugin to not load if the frontmatter at the top of their file is over 64 KB; `/status` names the file"
  (340) 프로젝트나 플러그인의 스킬·커맨드·에이전트는 파일 맨 위 frontmatter가 64 KB를 넘으면 로드되지 않으며 `/status`가 그 파일을 알려 줍니다. (340) 삽입 전(4fa90f97) 기준 에이전트 정의(`.claude/agents` 바로 아래 `.md`)와 `SKILL.md` 165개 가운데 frontmatter가 가장 큰 파일은 `.claude/agents/db-alembic-expert.md`의 627바이트입니다(`python3 -c "import re,subprocess as s;C='4fa90f97';fs=[f for f in s.check_output(['git','ls-tree','-r','--name-only',C,'.claude/agents','.claude/skills'],text=True).split('\n') if re.search(r'^\.claude/agents/[^/]+\.md$|/SKILL\.md$',f)];m=lambda f:len(re.match(rb'---\n.*?\n---\n',s.check_output(['git','show',C+':'+f]),re.S).group(0));print(len(fs),max(m(f) for f in fs))"` 출력 `165 627`, 앞이 파일 수, 뒤가 가장 큰 frontmatter의 바이트 수). (340) 627바이트는 64 KB 한도에 한참 못 미칩니다. (340) 이 명령은 추적 파일만 세며 사용자 범위의 스킬은 보지 않습니다. (340)
- CHANGELOG 원문: "Fixed messages to a running subagent being refused in organizations that turn on the security-guidance plugin"
  (340) security-guidance 플러그인을 켠 조직에서 실행 중인 서브에이전트로 보내는 메시지가 거부되던 결함이 수정되었습니다. (340) `SendMessage`를 언급하는 규칙·스킬 파일은 11개입니다(`git grep -l -F SendMessage 4fa90f97 -- .claude/rules .claude/skills | wc -l`). (340) 이 저장소 작업자의 조직이 그 플러그인을 켰는지는 관측하지 않았습니다 [가설 — 판정 기준: `/plugin` 목록의 security-guidance 활성 여부]. (340)
- CHANGELOG 원문: "Fixed HTTP hooks at `localhost` being refused on some computers, and SessionStart hooks' output not reaching Claude after you edit an earlier message in the desktop app"
  (340) `localhost`의 HTTP 훅이 일부 컴퓨터에서 거부되던 결함과, 데스크톱 앱에서 앞선 메시지를 편집한 뒤 SessionStart 훅의 출력이 Claude에 닿지 않던 결함이 수정되었습니다. (340) 추적 settings의 HTTP 훅은 0개이고(위 v2.1.339 절의 같은 `jq` 명령 출력 `http` = 0) `SessionStart` 훅 명령은 8개입니다(`git show 4fa90f97:.claude/settings.json | jq '[.hooks.SessionStart[]?.hooks[]?] | length'` = 8). (340) 데스크톱 앱 사용 여부는 관측하지 않았으므로 두 번째 결함의 조건은 판정하지 않았습니다. (340)

### 되돌림·회귀 짝 (v2.1.339 – v2.1.340)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.339 | v2.1.340 | v2.1.340 본문 "Fixed some plugins being turned off by an update (regression in 2.1.339)" | 원문이 2.1.339의 회귀라고 밝힌 1건 |

(340) v2.1.340 본문(`gh release view v2.1.340 -R anthropics/claude-code --json body --jq .body`)에서 `grep -c -i -E 'revert|roll(ed)?[ -]?back|restor'`로 센 결과는 0줄이고 `grep -c '^- Removed'`로 센 `Removed`로 시작하는 불릿도 0건입니다. (340) `grep -c -i regress`로 센 결과는 위 1줄이며 `grep -c -i remov`로 센 결과는 0줄입니다. (340) `grep -n -E '2\.1\.[0-9]{3}'`으로 센 결과는 2줄이며 하나는 위 1번이고 다른 하나는 `[Remote Control]` 항목의 요구 버전 안내(v2.1.326 이상)이므로 짝이 아닙니다. (340) `grep -c -i -w again`으로 센 결과는 2줄이며 하나는 위 v2.1.339 절이 짚은 Stop 뒤 재시작 연쇄("Claude sometimes starting again just after you press Stop in a cloud session")이고 다른 하나는 `[Claude Tag]`의 설정 스크립트 반복 실행 결함입니다. (339/340) 이 릴리즈의 Windows 백슬래시 변경("Changed how Bash commands treat backslashes, to match Git Bash")은 v2.1.341 본문이 "since 2.1.340 it isn't needed"로 다시 언급하며 되돌림이 아니라 후속 안내입니다. (340/341) 따라서 되돌림·회귀 짝은 1건입니다. (340) 이 회귀의 원인인 2.1.339 본문 항목은 원문이 지목하지 않았습니다. (340)

### 기타 항목

- (340) 이 릴리즈 본문의 `- ` 줄 전체는 75건이며(계수 구간: `gh release view v2.1.340 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2060의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 7건(플러그인 꺼짐 회귀, accept edits `mv`, auto mode MCP 브라우저 차단, auto mode 훅 변경 거부, frontmatter 64 KB 한도, 서브에이전트 메시지 거부, localhost HTTP 훅과 SessionStart 출력)이므로 그 밖의 줄은 68건입니다(75 - 7 = 68). (340) 나머지에는 `[VSCode]` 접두 6줄, `[Claude Code on the web]` 9줄, `Gateway:` 3줄, `Windows:` 4줄, `Self-hosted runner:` 2줄, `[Remote Control]` 3줄, `[Claude Tag]` 3줄(접두별 계수 명령은 `gh release view v2.1.340 -R anthropics/claude-code --json body --jq .body | grep -c '^- \[VSCode\]'` 형식이며 접두만 `'^- \[Claude Code on the web\]'`, `'^- Self-hosted runner'`, `'^- Windows'`, `'^- Mods'`, `'^- \[Remote Control\]'`, `'^- \[Claude Tag\]'`, `'^- Gateway'`로 바꿉니다)과 로그인·managed settings·MCP·화면 항목이 있으며 직접 영향 경로는 관측하지 않았습니다 [가설]. (340)

### 규칙 반영 판정

- (340) 플러그인 꺼짐 회귀, accept edits `mv`, auto mode MCP 브라우저 차단·훅 변경 거부, frontmatter 한도, 서브에이전트 메시지, HTTP 훅: 규칙을 바꾸지 않습니다. (340) 측정한 현행 배선이 이 변경의 조건에 들지 않거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (340)

**Action items**: (340) 이슈 #2060의 체크리스트 4항목 처분입니다. (340) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (340) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (340) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.346인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (340) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (340) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (340)

## v2.1.341 (2026-12-09)

> Issue: #2059 — Claude Code v2.1.341
> (341) 이슈 #2059의 `## What's changed` 아래 `- ` 줄 90건과 릴리즈 본문의 `- ` 줄 90건이 같은 순서로 일치했습니다(2026-12-14 비교 결과 파일 `.claude/outputs/sessions/2026-12-14/cc-note-compare-2.1.341.md`의 기록: 순서 일치 90, 집합 차이 0; 재계수 `gh release view v2.1.341 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 90). (341)
> (341) 게시 시각은 `gh release view v2.1.341 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-09T20:25:55Z`입니다. (341)
> (341) 스코프 상한은 위 v2.1.339 절과 같은 2026-12-14 측정(최신 `v2.1.346`, npm `2.1.346`)입니다. (341/346)
> (341) 이 절의 저장소 측정은 삽입 전(4fa90f97) 기준이며 명령 형식은 위 v2.1.339 절과 같습니다. (341)

### 기본 모드·샌드박스·폴더 신뢰·계정 (`defaultMode`, `sandbox.credentials.preset`)

- CHANGELOG 원문: "Fixed sessions starting in auto mode when `"defaultMode": "default"` is at the top level of your managed or user settings; they now start in manual mode"
  (341) 관리형 또는 사용자 settings 최상위에 `"defaultMode": "default"`가 있을 때 세션이 auto mode로 시작하던 결함이 수정되어 이제 manual mode로 시작합니다. (341) 이 저장소의 추적 project settings는 `defaultMode`를 최상위가 아니라 `permissions.defaultMode`에 `bypassPermissions` 값으로 두며(`git show 4fa90f97:.claude/settings.json | jq -c '{allow: (.permissions.allow|length), defaultMode: .permissions.defaultMode, top_defaultMode: .defaultMode}'` 출력의 `defaultMode`가 `bypassPermissions`, `top_defaultMode`가 `null`), `templates/.claude/settings.json`에는 두 위치 모두 키가 없습니다(`git show 4fa90f97:templates/.claude/settings.json | jq -c '{top: .defaultMode, perm: .permissions.defaultMode}'` 출력 `{"top":null,"perm":null}`). (341) 사용자 settings의 최상위 `defaultMode` 값은 관측하지 않았으므로 이 결함이 작업자 세션에 닿았는지는 판정하지 않았습니다 [가설 — 판정 기준: 사용자 settings 최상위 `defaultMode` 값과 2.1.340 이하 세션의 시작 모드]. (341) R010 Self-Check 1의 유효 모드 실측 절차는 이 변경과 관계없이 유지됩니다. (341)
- CHANGELOG 원문: "Changed sandboxed commands to no longer read saved SSH, cloud and similar logins by default; allow one with `sandbox.filesystem.allowRead`, or all with `sandbox.credentials.preset` set to `"none"`"
  (341) 샌드박스 명령이 저장된 SSH·클라우드 로그인을 기본으로 읽지 않게 바뀌었으며, 하나를 허용하려면 `sandbox.filesystem.allowRead`를, 전부 허용하려면 `sandbox.credentials.preset`을 `"none"`으로 둡니다. (341) 추적 settings 2개에는 `sandbox` 키가 없습니다(`for f in .claude/settings.json templates/.claude/settings.json; do git show "4fa90f97:$f" | jq 'has("sandbox")'; done` 출력 `false`, `false`; `git grep -c -i sandbox 4fa90f97 -- .claude/settings.json templates/.claude/settings.json` 출력 없음, rc=1). (341) 따라서 추적 설정으로는 샌드박스가 켜지지 않으며 사용자·managed 범위의 샌드박스 설정은 관측하지 않았습니다. (341) v2.1.345 절의 표 2번이 이 변경의 Claude Desktop 관리자용 예외를 되돌린 것으로 추정됩니다(문구 대응에 의한 추정이며 근거는 그 표 행에 있습니다). (341/345)
- CHANGELOG 원문: "Changed demo mode (`IS_DEMO`) and background sessions to ask for folder trust; to skip it, set `projects["<path>"].hasTrustDialogAccepted` to `true` in `~/.claude.json` (use `/` in Windows paths)"
- CHANGELOG 원문: "Changed Claude to ask before it uses a worktree of another repository, such as a submodule, that you haven't trusted"
  (341) 데모 모드와 백그라운드 세션이 폴더 신뢰를 묻도록 바뀌었고, 신뢰하지 않은 다른 저장소(서브모듈 등)의 worktree를 쓰기 전에도 묻습니다. (341) `EnterWorktree`를 호출하는 스킬·에이전트 파일은 관측한 범위(`git grep -l -F EnterWorktree 4fa90f97 -- .claude/skills .claude/agents` 출력 1줄)에서 `omcustom-auto-improve/SKILL.md` 한 곳이며, 이 스킬의 worktree는 같은 저장소의 것이라 둘째 항목의 "다른 저장소" 조건에는 들지 않는다고 봅니다 [가설 — 판정 기준: auto-improve worktree 진입 때 신뢰 질문의 발생 여부]. (341) 실행 중 Agent 호출의 `isolation: "worktree"`와 사용자가 직접 만든 worktree는 이 명령의 범위 밖이어서 판정하지 않았습니다. (341) 백그라운드로 도는 `/fsd` 세션은 첫 실행에서 폴더 신뢰 질문을 받을 수 있으며 응답할 사람이 없으면 R010 Self-Check 1대로 보고합니다. (341)
- CHANGELOG 원문: "Changed `claude -p` to stop before continuing another account's or API key's session (rolling out). `--allow-account-switch` or `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1` lets it continue"
  (341) `claude -p`가 다른 계정이나 API 키의 세션을 이어가기 전에 멈추도록 바뀌었고(점진 배포 중) `--allow-account-switch` 또는 `CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG=1`로 계속할 수 있습니다. (341) `.github`, `scripts`, `.claude/skills`, `.claude/hooks`, `src`, `package.json`에서 세션을 이어가는 `--resume`·`--continue`·`claude -c`·`claude -r`는 0줄이며(`git grep -n -P -e '--resume\b|--continue\b|claude\s+-[cr]\b' 4fa90f97 -- .github scripts .claude/skills .claude/hooks src package.json | wc -l`; 같은 pathspec에서 `claude -p`를 포함한 파일은 18개로 이 범위가 호출 파일을 실제로 포함합니다: `git grep -l -P 'claude\s+-p\b' 4fa90f97 -- .github scripts .claude/skills .claude/hooks src package.json | wc -l`), 두 안내 문구의 대소문자 무시·변형 검색도 0줄입니다(`git grep -n -i -E 'allow[ _-]?account|account[ _-]?dialog|account[ _-]?switch' 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md' | wc -l`). (341) 관측한 범위에서 `claude -p`로 다른 계정의 세션을 이어가는 호출은 확인되지 않았으며, 위 pathspec 밖의 파일과 사용자 환경의 호출은 판정하지 않았습니다. (341)

### compaction·`settings.json`·키 힌트

- CHANGELOG 원문: "Fixed compaction failing in conversations with many large images, and some turns that read many large files ending with "Autocompact is thrashing""
  (341) 큰 이미지가 많은 대화에서 compaction이 실패하던 결함과, 큰 파일을 많이 읽은 일부 turn이 "Autocompact is thrashing"으로 끝나던 결함이 수정되었습니다. (341) `.claude`와 루트 `CLAUDE.md`에서 `thrash`는 대소문자 무시로 0줄입니다(`git grep -n -i thrash 4fa90f97 -- .claude CLAUDE.md | wc -l`). (341) 같은 오류의 앞선 개선은 v2.1.335 절의 thrashing 항목입니다. (341)
- CHANGELOG 원문: "Improved compaction speed: `/compact`, auto-compact and `/rewind` now write the summary directly, without a draft first"
  (341) `/compact`, auto-compact, `/rewind`가 초안 없이 요약을 바로 쓰도록 개선되었습니다. (341) 이 저장소는 `PreCompact` 훅 명령 1개와 `PostCompact` 훅 명령 1개를 배선합니다(`git show 4fa90f97:.claude/settings.json | jq -c '.hooks | map_values([.[]?.hooks[]?] | length)'` 출력의 `PreCompact`와 `PostCompact`가 각각 1). (341) 요약 작성 방식의 변화가 이 두 훅의 입력에 닿는지는 원문이 밝히지 않습니다 [가설 — 판정 기준: 2.1.341에서 두 훅이 받는 입력 필드를 2.1.340과 비교]. (341)
- CHANGELOG 원문: "Fixed Claude Code sometimes undoing another program's edit to `settings.json`, and deleting mistyped permission rules before it could warn you about them"
  (341) Claude Code가 다른 프로그램이 한 `settings.json` 편집을 되돌리던 결함과, 잘못 입력한 권한 규칙을 경고하기 전에 지우던 결함이 수정되었습니다. (341) 이 저장소에서 `bun run sync:hooks`가 `scripts/sync-hooks-settings.ts`로 `.claude/settings.json`을 다시 생성하며(`git grep -n -F 'sync:hooks' 4fa90f97 -- package.json` 출력 1줄, R021 「Enforcement Tiers」가 편집 뒤 실행을 요구), 이것이 Claude Code 밖의 프로그램이 `settings.json`을 쓰는 경로입니다. (341) 세션 중 `sync:hooks` 뒤에 Claude Code가 그 편집을 되돌린 사례는 관측하지 않았습니다 [가설 — 판정 기준: 세션 중 `bun run sync:hooks` 실행 뒤 `.claude/settings.json`의 diff 유지 여부를 2.1.340과 2.1.341에서 비교]. (341)
- CHANGELOG 원문: "Changed key hints in dialogs to lower case, such as `enter to confirm`; update any scripts that look for the old text"
  (341) 대화상자의 키 힌트가 `enter to confirm`처럼 소문자로 바뀌었으며 옛 문구를 찾는 스크립트는 고쳐야 합니다. (341) 훅·스크립트·테스트·스킬에서 이 문구들을 찾는 줄은 0줄입니다(`git grep -n -i -E 'enter to confirm|esc to (cancel|exit)' 4fa90f97 -- .claude/hooks scripts tests .claude/skills | wc -l`, 대소문자 무시이므로 새 문구와 옛 문구를 함께 셉니다). (341) 화면 출력을 다른 문구로 긁는 스크립트는 이 명령으로 판별되지 않습니다. (341)

### 되돌림·회귀 짝 (v2.1.340 – v2.1.341)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.340 | v2.1.341 | v2.1.341 본문 "Fixed Vertex requests being refused since 2.1.340 when your credential file names your own token service; if they still are, set `CLAUDE_CODE_GOOGLE_CREDENTIAL_HOSTS` to its host in the environment" | 원문이 2.1.340부터의 거부를 고쳤다고 밝힌 1건(원문에 "regression" 표기는 없음) |

(341) 1번의 `CLAUDE_CODE_GOOGLE_CREDENTIAL_HOSTS`는 추적 파일에 없습니다(`git grep -n -i -F CLAUDE_CODE_GOOGLE_CREDENTIAL_HOSTS 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음, rc=1). (341) 이 저장소 작업자가 Vertex를 쓰는지는 관측하지 않았습니다. (341) v2.1.341 본문(`gh release view v2.1.341 -R anthropics/claude-code --json body --jq .body`)에서 `grep -c -i -E 'revert|roll(ed)?[ -]?back|restor'`로 센 결과는 0줄이고 `grep -c '^- Removed'`로 센 `Removed`로 시작하는 불릿도 0건이며 `grep -c -i regress`도 0줄입니다. (341) `grep -c -i removed`로 센 결과는 2줄이며 하나는 rewind가 지운 메시지가 돌아오던 결함, 다른 하나는 Claude Desktop이 지운 `desktop` 설정을 다루는 Gateway 항목이므로 행동 제거가 아닙니다. (341) `grep -c -i 'no longer'`로 센 결과는 1줄(위 샌드박스 항목)입니다. (341) 같은 릴리즈의 macOS managed preferences `Settings` 키 변경은 v2.1.345 본문이 2.1.341 이전 동작으로 돌아간다고 밝혔고(v2.1.345 절의 표 1번), 위 샌드박스 항목은 v2.1.345의 Claude Desktop 관리자 항목이 한 경우에 한해 되돌린 것으로 추정됩니다(표 2번, 문구 대응에 의한 추정이므로 [가설 — 판정 기준: 원문 이슈 기록과 v2.1.341 본문 Desktop 관리자 두 줄과의 대응 확인]). (341/345) `grep -n -E '2\.1\.[0-9]{3}'`으로 센 결과는 2줄이며 하나는 위 표의 1번이고 다른 하나는 Windows `PreToolUse` 훅 안내("since 2.1.340 it isn't needed")로, v2.1.340의 Windows 백슬래시 변경을 가리키는 후속 안내이며 되돌림이 아닙니다. (340/341) `grep -c -i -w again`으로 센 결과는 5줄이며 하나는 Stop 뒤 재시작 연쇄("Claude starting again by itself after you press Stop all tasks")이고 나머지 4줄은 로그인·승인·신뢰 질문이 다시 나오던 결함입니다. (341) 이 연쇄는 위 v2.1.339 절이 짚은 되돌림 뒤의 수정이며 v2.1.346 본문 "running an old message again after you press Stop"으로 이어집니다. (339/341/346) 따라서 이 릴리즈 안의 되돌림·회귀 짝은 1건입니다. (341)

### 기타 항목

- (341) 이 릴리즈 본문의 `- ` 줄 전체는 90건이며(계수 구간: `gh release view v2.1.341 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2059의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 10건(최상위 `defaultMode`, compaction 실패와 thrashing, `settings.json` 되돌림, Vertex 거부, compaction 속도, 샌드박스 로그인 읽기, 폴더 신뢰, 다른 저장소 worktree, `claude -p` 계정 전환, 키 힌트)이므로 그 밖의 줄은 80건입니다(90 - 10 = 80). (341) 나머지에는 `[VSCode]` 접두 13줄, `[Claude Code on the web]` 4줄, `Self-hosted runner:` 8줄, `Windows:` 4줄, `[Remote Control]` 2줄, `Gateway:` 1줄, `[Claude Tag]` 1줄(접두별 계수 명령은 `gh release view v2.1.341 -R anthropics/claude-code --json body --jq .body | grep -c '^- \[VSCode\]'` 형식이며 접두만 `'^- \[Claude Code on the web\]'`, `'^- Self-hosted runner'`, `'^- Windows'`, `'^- Mods'`, `'^- \[Remote Control\]'`, `'^- \[Claude Tag\]'`, `'^- Gateway'`로 바꿉니다)과 MCP 로그인·desktop 앱·화면·플러그인 항목이 있으며 직접 영향 경로는 관측하지 않았습니다 [가설]. (341)

### 규칙 반영 판정

- (341) 최상위 `defaultMode`, 샌드박스 로그인, 폴더 신뢰, `claude -p` 계정 전환, compaction, `settings.json` 편집, 키 힌트, Vertex: 규칙을 바꾸지 않습니다. (341) 추적 설정에 해당 키가 없거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (341)

**Action items**: (341) 이슈 #2059의 체크리스트 4항목 처분입니다. (341) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (341) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (341) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.346인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (341) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (341) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (341)

## v2.1.345 (2026-12-10)

> Issue: #2061 — Claude Code v2.1.345
> (345) 이슈 #2061의 `## What's changed` 아래 `- ` 줄 105건과 릴리즈 본문의 `- ` 줄 105건이 같은 순서로 일치했습니다(2026-12-14 비교 결과 파일 `.claude/outputs/sessions/2026-12-14/cc-note-compare-2.1.345.md`의 기록: 순서 일치 105, 집합 차이 0; 재계수 `gh release view v2.1.345 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 105). (345)
> (345) 게시 시각은 `gh release view v2.1.345 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-10T22:04:55Z`입니다. (345)
> (345) 스코프 상한은 위 v2.1.339 절과 같은 2026-12-14 측정(최신 `v2.1.346`, npm `2.1.346`)이며 v2.1.346은 바로 아래 절에서 다룹니다. (345/346)
> (345) 이 절의 저장소 측정은 삽입 전(4fa90f97) 기준이며 명령 형식은 위 v2.1.339 절과 같습니다. (345)

### auto mode와 샌드박스 (`autoAllowBashIfSandboxed`, 훅 승인, 관리형 `sandbox`)

- CHANGELOG 원문: "Changed auto mode to ignore approvals from hooks of skills, commands and agents; hooks in your settings and plugins can still approve"
- CHANGELOG 원문: "Changed auto mode to check sandboxed Bash commands like any other: `sandbox.autoAllowBashIfSandboxed` no longer approves them, and an ask rule on all of `Bash` asks for them too"
  (345) auto mode는 스킬·커맨드·에이전트가 가진 훅의 승인을 무시하되 settings와 플러그인의 훅은 계속 승인할 수 있고, 샌드박스된 Bash 명령도 다른 명령처럼 검사하며, `sandbox.autoAllowBashIfSandboxed`는 이를 더 이상 승인하지 않고 `Bash` 전체에 건 ask 규칙은 이 명령에도 묻습니다. (345) 스킬·에이전트 frontmatter의 `hooks:` 키는 0줄입니다(`git grep -n -i -E '^[[:space:]]*hooks[[:space:]]*:' 4fa90f97 -- ':(glob).claude/skills/*/SKILL.md' ':(glob).claude/agents/*.md'` 출력 없음, rc=1; 대소문자 무시 포함). (345) `.claude` 바로 아래 추적 항목은 `agents`, `config`, `hooks`, `output-styles`, `profiles`, `rules`, `schemas`, `settings.json`, `skills`, `statusline.sh`이며(`git ls-tree --name-only 4fa90f97 .claude/`) `commands` 디렉토리는 없습니다. (345) `autoAllowBashIfSandboxed`는 추적 파일에 없습니다(`git grep -n -i -E 'auto[ _-]?allow[ _-]?bash' 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md'` 출력 없음, 대소문자 무시와 공백·밑줄·하이픈 변형 포함). (345) 추적 settings에는 `sandbox` 키도 없으므로(위 v2.1.341 절 측정) 추적 설정으로는 이 변경의 조건이 만들어지지 않습니다. (345)
- CHANGELOG 원문: "Changed (breaking, since 2.1.283) managed `sandbox` settings that hold an invalid value: they're no longer ignored, and can restrict commands or stop startup. `claude doctor` lists most such values"
  (345) 잘못된 값을 가진 관리형 `sandbox` 설정이 더 이상 무시되지 않고 명령을 제한하거나 시작을 멈출 수 있게 바뀌었으며(원문이 2.1.283 이후의 breaking 변경이라고 표기), `claude doctor`가 그런 값 대부분을 보여 줍니다. (345) 이 가이드의 `## v2.1.283 (2026-09-25)` 절이 2.1.283을 다룹니다. (345) 이 저장소 작업자의 managed 설정은 관측하지 않았으므로 이 변경의 조건에 드는지는 판정하지 않았습니다 [가설 — 판정 기준: managed `sandbox` 설정 유무와 `claude doctor` 출력]. (345)

### 훅과 세션 (`$CLAUDE_PROJECT_DIR`, 비동기 훅, 질문 뒤 동작)

- CHANGELOG 원문: "Added `model` and `context_window.context_window_size` to what tool, permission and Stop hooks receive"
  (345) 도구·권한·Stop 훅이 받는 입력에 `model`과 `context_window.context_window_size`가 추가되었습니다. (345) `context_window_size`를 포함한 줄은 2줄이며 모두 `.claude/statusline.sh`입니다(`git grep -n -F context_window_size 4fa90f97 -- .claude/hooks .claude/statusline.sh`). (345) 훅 스크립트가 이 필드를 읽는 줄은 이 명령의 범위에서 0줄입니다. (345)
- CHANGELOG 원문: "Fixed background hooks failing silently: you now see when one fails, and Claude gets the message of an `async` hook that exits with code 2"
- CHANGELOG 원문: "Fixed hooks in a project's settings getting the wrong `$CLAUDE_PROJECT_DIR` after `/cd`, and a CLAUDE.md that a `SessionStart` hook creates not being read"
  (345) 백그라운드 훅이 조용히 실패하던 결함이 수정되어 이제 실패가 보이고 종료 코드 2로 끝나는 `async` 훅의 메시지를 Claude가 받으며, `/cd` 뒤 프로젝트 settings 훅의 `$CLAUDE_PROJECT_DIR`가 잘못되던 결함과 `SessionStart` 훅이 만든 CLAUDE.md가 읽히지 않던 결함도 수정되었습니다. (345) 추적 settings와 훅 배선 파일에서 `async` 키는 0개입니다(`git show 4fa90f97:.claude/settings.json | jq '[.. | objects | select(.async?==true)] | length'` = 0; `git grep -c -i '"async"' 4fa90f97 -- .claude/settings.json templates/.claude/settings.json .claude/hooks/hooks.json` 출력 없음, rc=1). (345) `.claude/settings.json`에서 `CLAUDE_PROJECT_DIR`가 나오는 줄은 51줄이며(`git grep -c -F CLAUDE_PROJECT_DIR 4fa90f97 -- .claude/settings.json`) `CwdChanged` 훅 명령은 1개입니다(`git show 4fa90f97:.claude/settings.json | jq -c '.hooks | map_values([.[]?.hooks[]?] | length)'` 출력의 `CwdChanged` = 1). (345) 따라서 `/cd`를 쓴 세션에서 2.1.345 이전에는 이 변수가 잘못 풀렸을 수 있으나 그런 사례는 관측하지 않았습니다 [가설 — 판정 기준: `/cd` 뒤 세션에서 훅 명령의 `$CLAUDE_PROJECT_DIR` 값을 2.1.344 이하와 비교]. (345) `SessionStart` 훅 8개가 CLAUDE.md를 만드는지는 이 절에서 판별하지 않았습니다. (345)
- CHANGELOG 원문: "Changed what happens after Claude asks you a question: other actions that it had planned in the same reply no longer run, and Claude decides again with your answer"
  (345) Claude가 질문한 뒤 같은 답변에서 계획했던 다른 동작은 더 이상 실행되지 않고 Claude가 사용자의 답으로 다시 결정합니다. (345) R008 「Required-Parameter Completeness Check」(`git grep -n -F 'Required-Parameter Completeness Check' 4fa90f97 -- .claude/rules/MUST-tool-identification.md`의 `### ` 제목 줄)는 `AskUserQuestion` 호출 앞의 접두와 `questions` 완비를 요구합니다. (345) 질문과 같은 답변에 묶어 둔 후속 도구 호출은 이 변경 뒤 실행되지 않을 수 있으므로 질문 호출은 다른 도구 호출과 한 메시지에 묶지 않는 편이 안전합니다 [가설 — 판정 기준: 질문과 병렬 도구 호출을 한 답변에 둔 세션의 실행 여부]. (345)

### worktree·서브에이전트·스킬 저장

- CHANGELOG 원문: "Fixed worktree sessions and subagents refusing ordinary Bash commands, such as loops and `source`"
- CHANGELOG 원문: "Fixed Bash commands of parallel subagents waiting, sometimes for minutes, in repositories where `git status` is slow"
- CHANGELOG 원문: "Fixed subagents' worktrees staying locked after their background work ended, or being deleted when a message arrived as the subagent finished"
  (345) worktree 세션과 서브에이전트가 루프와 `source` 같은 평범한 Bash 명령을 거부하던 결함, `git status`가 느린 저장소에서 병렬 서브에이전트의 Bash 명령이 때로 몇 분씩 기다리던 결함, 서브에이전트의 worktree가 백그라운드 작업이 끝난 뒤에도 잠겨 있거나 서브에이전트가 끝날 때 메시지가 오면 지워지던 결함이 수정되었습니다. (345) 같은 계열의 앞선 수정은 v2.1.337 절의 worktree 경로 거부 항목과 v2.1.336 절의 느린 `git status` 항목입니다. (345) `EnterWorktree`를 호출하는 스킬·에이전트 파일은 관측한 범위(`git grep -l -F EnterWorktree 4fa90f97 -- .claude/skills .claude/agents` 출력 1줄)에서 `omcustom-auto-improve/SKILL.md` 한 곳이며, 실행 중 Agent 호출의 `isolation: "worktree"`와 사용자가 직접 만든 worktree는 이 명령의 범위 밖입니다. (345) R009 「Execution Rules」는 최대 5개 동시 에이전트를 규정하며(`git grep -n -F '최대 5 동시' 4fa90f97 -- .claude/rules/MUST-parallel-execution.md` 출력 1줄) 병렬 서브에이전트가 Bash 호출을 늘리므로 영향 후보이나, 이 저장소의 `git status`가 느린 경우는 관측하지 않았습니다 [가설 — 판정 기준: 병렬 서브에이전트 Bash 호출의 대기 시간을 2.1.344 이하와 비교]. (345)
- CHANGELOG 원문: "Fixed "Unknown skill" errors when Claude calls a skill it just saved with Write or Edit in an existing skills folder"
  (345) 기존 skills 폴더에 Write나 Edit으로 방금 저장한 스킬을 Claude가 호출할 때 나던 "Unknown skill" 오류가 수정되었습니다. (345) 스킬 파일은 `mgr-creator`가 만들며(R010 「Protected Paths」, `git cat-file -e 4fa90f97:.claude/agents/mgr-creator.md` rc=0), 만든 직후 같은 세션에서 호출이 실패한 사례는 관측하지 않았습니다 [가설 — 판정 기준: 스킬을 새로 만든 같은 세션에서 그 스킬을 호출한 결과를 2.1.344 이하와 비교]. (345)

### 자동 메모리와 명령 이름

- CHANGELOG 원문: "Fixed Claude still saving memories in an open conversation after you turn auto-memory off"
- CHANGELOG 원문: "Changed auto memory: Claude can again act on a go-ahead that you asked it to remember, such as "always push after you commit", without asking each time"
  (345) 자동 메모리를 끈 뒤에도 열린 대화에서 Claude가 메모리를 저장하던 결함이 수정되었고, "커밋한 뒤 항상 push"처럼 기억해 두라고 한 허가를 Claude가 매번 묻지 않고 다시 따를 수 있게 바뀌었습니다. (345) 이 저장소에서 `memory:` 값을 `project`, `user`, `local` 중 하나로 선언한 에이전트 정의 파일은 48개입니다(`git grep -l -E '^memory: (project|user|local)$' 4fa90f97 -- ':(glob).claude/agents/*.md' | wc -l` = 48). (345) R015 「Destructive Operation Approval Persistence (Generalized)」는 같은 세션·브랜치에서 승인한 범주와 대상의 반복을 다루고, R017은 모든 `git push` 앞에 `mgr-sauron:watch` PASS를 요구하므로 기억된 허가가 push 게이트를 대신하지 못합니다. (345) R015 파일(`.claude/rules/MUST-intent-transparency.md`)에서 자동 메모리 관련 낱말은 가시 본문에 없습니다(`git show 4fa90f97:.claude/rules/MUST-intent-transparency.md | python3 -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print([(w,t.count(w),v.count(w)) for w in ('memory','메모리','기억','remember')])"` 출력 `[('memory', 2, 0), ('메모리', 0, 0), ('기억', 0, 0), ('remember', 0, 0)]`, 각 쌍은 낱말, 주석 포함 횟수, 가시 횟수 순서). (345) 가시 본문에서 가까운 조항은 「User Directive Persistence — Named preferences persist all session」이며 세션 안의 지시 지속을 다루므로, 세션을 넘어 기억된 허가를 어떻게 다루는지는 문안에 적혀 있지 않고 아래 「규칙 반영 판정」의 규칙 후보로 남깁니다. (345)
- CHANGELOG 원문: "Changed `/release-notes` to `/changelog`, which shows what's new since your last update and can be searched; the old name still works"
  (345) `/release-notes`가 검색할 수 있는 `/changelog`로 바뀌었고 옛 이름도 계속 동작합니다. (345) `.claude/rules`와 `.claude/skills`에서 `/release-notes`를 포함한 줄은 3줄이며(`git grep -n -F '/release-notes' 4fa90f97 -- .claude/rules .claude/skills`) 하나는 `SHOULD-hud-statusline.md`의 은퇴 주석이고 둘은 스킬 이름 `omcustom-release-notes`가 든 줄(`omcustom-release-notes/SKILL.md`, `auto-dev.yaml`)입니다. (345) 옛 이름이 계속 동작하므로 고칠 필요가 없습니다. (345) 저장소 전체에서 `/release-notes`를 포함한 추적 파일은 9개이며(`git grep -l -F '/release-notes' 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md' | wc -l`) 위 3개 파일 밖의 6개 파일은 분류하지 않았습니다. (345)

### 되돌림·회귀 짝 (v2.1.341 – v2.1.345, 2.1.283 대비 breaking 포함)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.341 | v2.1.345 | v2.1.345 본문 "Changed macOS managed preferences profiles: `cleanupPeriodDays` and `desktopSessionCleanupPeriodDays` under `Settings` are ignored again, as before 2.1.341. Set them outside `Settings`" ↔ v2.1.341 본문 "Fixed settings in a macOS managed preferences profile being ignored when they're under a `Settings` key; a `cleanupPeriodDays` there now deletes older conversations" | 원문이 2.1.341 이전 동작으로 돌아간다고 밝힌 1건 |
| 2 | v2.1.341(추정) | v2.1.345 | v2.1.345 본문 "Changed for Claude Desktop admins: when only `allowedWorkspaceFolders` turns the sandbox on, sandboxed commands in the Code tab can again read saved SSH and cloud logins" ↔ v2.1.341 본문 "Changed sandboxed commands to no longer read saved SSH, cloud and similar logins by default; allow one with `sandbox.filesystem.allowRead`, or all with `sandbox.credentials.preset` set to `"none"`", "Changed for Claude Desktop admins: hiding saved logins is paused in Desktop, except with telemetry off, or on third-party providers where Claude Code's own settings turn on the sandbox", "Changed for Claude Desktop admins: to keep access, set `sandbox.credentials.preset` to `"none"` in managed settings; without `parentSettingsBehavior: "merge"`, any setting there turns the sandbox off" | v2.1.345 본문이 이전 릴리즈를 지목하지 않고 "again"만 쓰므로 위 341 세 줄과의 문구 대응에 의한 추정입니다 [가설 — 판정 기준: 원문 이슈 기록과 세 줄의 대응 확인]. 한 경우(Desktop에서 `allowedWorkspaceFolders`만 샌드박스를 켤 때)의 부분 되돌림 후보 1건 |
| 3 | 미표기 | v2.1.345 | v2.1.345 본문 "Changed auto memory: Claude can again act on a go-ahead that you asked it to remember, such as "always push after you commit", without asking each time" | "again"만 있고 원인 릴리즈 미표기 |
| 4 | 미표기 | v2.1.345 | v2.1.345 본문 "Changed computer use on macOS: when you type a new prompt, Claude can again use the apps that you allowed in the last 24 hours" | "again"만 있고 원인 릴리즈 미표기 |
| 5 | v2.1.283 | v2.1.345 | v2.1.345 본문 "Changed (breaking, since 2.1.283) managed `sandbox` settings that hold an invalid value: they're no longer ignored, and can restrict commands or stop startup. `claude doctor` lists most such values" | 2.1.283 이후의 breaking 변경, 되돌림 아님(관리형 설정) |
| 6 | v2.1.283 | v2.1.345 | v2.1.345 본문 "Self-hosted runner: Changed (breaking, in 2.1.283) a wrapper's `--system-prompt` or `--append-system-prompt` text to add to the server's prompt. To replace it, use the flag's `-file` form" | 2.1.283의 breaking 변경을 안내, 되돌림 아님(자체 호스팅 러너) |
| 7 | v2.1.283 | v2.1.345 | v2.1.345 본문 "Self-hosted runner: Changed (breaking, since 2.1.283) Anthropic-managed git behind a proxy that inspects TLS: set `GIT_SSL_CAINFO` to its CA file, since `GIT_SSL_NO_VERIFY` may no longer be enough" | 2.1.283 이후의 breaking 변경, 되돌림 아님(자체 호스팅 러너) |

(345) v2.1.345 본문(`gh release view v2.1.345 -R anthropics/claude-code --json body --jq .body`)에서 `grep -c -i -E 'revert|roll(ed)?[ -]?back|restor'`로 센 결과는 0줄이고 `grep -c '^- Removed'`로 센 `Removed`로 시작하는 불릿도 0건이며 `grep -c -i regress`도 0줄입니다. (345) `grep -c -i -w again`으로 센 결과는 7줄이며 3, 4번과 1, 2번을 뺀 나머지 3줄은 기능 서술("Agents that had finished don't run again"), 화면 문구("don't ask again"), 질문 뒤 재결정("decides again")이므로 되돌림이 아닙니다. (345) `grep -c -E '(since|in) 2\.1\.283'`으로 센 결과는 3줄(5, 6, 7번)입니다. (345) 2.1.283 대비 breaking 항목은 2.1.283부터 2.1.345까지의 어느 릴리즈에서 바뀌었는지 원문이 밝히지 않으므로 원인 릴리즈를 v2.1.283로만 적었습니다. (345) 이 저장소 작업자가 자체 호스팅 러너를 쓰는지는 관측하지 않았습니다. (345) `grep -n -E '2\.1\.[0-9]{3}'`으로 센 결과는 8줄이며 1, 5, 6, 7번이 4줄이고 나머지 4줄은 npm 설치 버전 안내(2.1.197) 1줄과 요구 버전 안내 3줄(v2.1.339 이상 1줄, v2.1.340 이상 2줄)이므로 짝이 아닙니다. (345) 따라서 되돌림 짝은 원문이 이전 릴리즈를 밝힌 명시 1건(1번)과 문구 대응에 의한 추정 1건(2번)이며 원인 미표기의 복귀 서술이 2건(3, 4번), 2.1.283 대비 breaking 안내가 3건(5, 6, 7번)입니다. (345) 이 표가 인용한 v2.1.341 본문 네 줄 가운데 샌드박스 일반 항목은 위 v2.1.341 절이 다룬 줄이고 `Settings` 키 줄과 Desktop 관리자용 두 줄은 그 절의 「기타 항목」 80건에 속합니다. (341/345)

### 기타 항목

- (345) 이 릴리즈 본문의 `- ` 줄 전체는 105건이며(계수 구간: `gh release view v2.1.345 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2061의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 19건(훅 입력 필드, 비동기·백그라운드 훅, `$CLAUDE_PROJECT_DIR`와 SessionStart CLAUDE.md, worktree 서브에이전트 Bash 거부, 병렬 서브에이전트 대기, 서브에이전트 worktree 잠김, Unknown skill, 자동 메모리 저장, 질문 뒤 동작, 자동 메모리 허가 복귀, `/changelog`, auto mode 훅 승인, auto mode 샌드박스 Bash, macOS managed preferences 복귀, computer use 복귀, 관리형 `sandbox` breaking, Desktop 샌드박스 복귀, 러너 `--system-prompt` breaking, 러너 TLS git breaking)이므로 그 밖의 줄은 86건입니다(105 - 19 = 86). (345) 나머지에는 `[VSCode]` 접두 10줄, `[Claude Code on the web]` 7줄, `Self-hosted runner:` 14줄 중 위 2건을 뺀 12줄, `Windows:` 3줄, `[Remote Control]` 1줄, `[Claude Tag]` 1줄(접두별 계수 명령은 `gh release view v2.1.345 -R anthropics/claude-code --json body --jq .body | grep -c '^- \[VSCode\]'` 형식이며 접두만 `'^- \[Claude Code on the web\]'`, `'^- Self-hosted runner'`, `'^- Windows'`, `'^- Mods'`, `'^- \[Remote Control\]'`, `'^- \[Claude Tag\]'`, `'^- Gateway'`로 바꿉니다)과 로그인·모델 전환·플러그인·MCP·화면·OpenTelemetry 항목이 있으며 직접 영향 경로는 관측하지 않았습니다 [가설]. (345)

### 규칙 반영 판정

- (345) auto mode 훅 승인과 샌드박스 Bash, 관리형 `sandbox`, 훅 입력 필드, 비동기 훅, `$CLAUDE_PROJECT_DIR`, 질문 뒤 동작, worktree·서브에이전트, Unknown skill, `/changelog`: 규칙을 바꾸지 않습니다. (345) 측정한 현행 배선(스킬·에이전트 훅 0줄, `sandbox` 키 없음, `async` 키 0개)이 이 변경의 조건에 들지 않거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (345)
- (345) 규칙 후보(이 위임에서는 규칙을 고치지 않았습니다): R015 「Destructive Operation Approval Persistence (Generalized)」에 자동 메모리에 기억된 허가가 같은 세션·브랜치의 승인 지속과 별개이며 R017의 push 게이트를 대체하지 못한다는 한 줄을 둘지 사용자 결정이 필요합니다. (345) 근거 원문은 위 「자동 메모리와 명령 이름」의 "Changed auto memory: Claude can again act on a go-ahead that you asked it to remember, such as "always push after you commit", without asking each time"입니다. (345)

**Action items**: (345) 이슈 #2061의 체크리스트 4항목 처분입니다. (345) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (345) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (345) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.346인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (345) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (345) [가설]로 남긴 항목과 규칙 후보는 판정 기준을 관측하거나 사용자 결정을 받았을 때만 재판정합니다. (345)

## v2.1.346 (2026-12-11)

> Issue: #2064 — Claude Code v2.1.346
> (346) 이슈 #2064의 `## What's changed` 아래 `- ` 줄 83건과 릴리즈 본문의 `- ` 줄 83건이 같은 순서로 일치했습니다(2026-12-14 비교 결과 파일 `.claude/outputs/sessions/2026-12-14/cc-note-compare-2.1.346.md`의 기록: 순서 일치 83, 집합 차이 0; 재계수 `gh release view v2.1.346 -R anthropics/claude-code --json body --jq .body | grep -c '^- '` 출력 83). (346)
> (346) 게시 시각은 `gh release view v2.1.346 -R anthropics/claude-code --json publishedAt --jq .publishedAt` 출력 `2026-12-11T19:54:56Z`입니다. (346)
> (346) 스코프 상한: 위 v2.1.339 절의 2026-12-14 측정에서 `gh release list -R anthropics/claude-code --limit 8`의 첫 항목이 `v2.1.346`이었고 `npm view @anthropic-ai/claude-code version` 출력도 `2.1.346`이었으므로 이 절은 v2.1.346이 최신인 상태를 기준으로 하며 이후 릴리즈는 다루지 않습니다. (346)
> (346) 이 절의 저장소 측정은 삽입 전(4fa90f97) 기준이며 명령 형식은 위 v2.1.339 절과 같습니다. (346)

### 플러그인 검증과 auto mode의 훅 스크립트 검사 (`claude plugin validate`, `PreToolUse`)

- CHANGELOG 원문: "Changed `claude plugin validate` to report files in a plugin's `bin/` folder as a note, not a warning, so `--strict` no longer fails on them"
  (346) `claude plugin validate`가 플러그인 `bin/` 폴더의 파일을 경고가 아니라 참고(note)로 보고하므로 `--strict`가 그 파일 때문에 더 이상 실패하지 않습니다. (346) 위 v2.1.336 절이 다룬 `bin/` 파일에 대한 경고와 `--strict` 실패 변경이 이 항목으로 바뀌었으며 짝은 아래 표 1번에 있습니다. (346) R017 가시 본문에는 `--strict`가 없습니다(`git show 4fa90f97:.claude/rules/MUST-sync-verification.md | python3 -c "import re,sys;t=sys.stdin.read();v=re.sub(r'<!--.*?-->','',t,flags=re.S);print(t.count('--strict'),v.count('--strict'),t.count('plugin validate'),v.count('plugin validate'))"` 출력 `1 0 5 1`, 앞에서부터 `--strict` 주석 포함, `--strict` 가시, `plugin validate` 주석 포함, `plugin validate` 가시 횟수). (346) `--strict`가 나오는 1회는 HTML 주석 안의 v2.1.330 실측 노트이며 "`--strict` 유무와 무관했습니다"라는 서술이라 이 변경과 모순되지 않습니다. (346) 이 저장소에는 최상위 `bin` 디렉토리가 없고(`git ls-tree -d --name-only 4fa90f97 bin` 출력 없음) 플러그인 매니페스트 경로도 없습니다(`git ls-tree -r --name-only 4fa90f97 | command grep -c -i -E '(^|/)\.claude-plugin/|(^|/)plugin\.json$'` = 0). (346) 따라서 R017의 `claude plugin validate` 실행에서 `bin/` 관련 출력이 나올 조건이 관측한 범위에 없으며 규칙을 바꾸지 않습니다. (346)
- CHANGELOG 원문: "Changed auto mode to check Claude's edits to scripts that your `PreToolUse` and `PermissionRequest` hooks run"
  (346) auto mode가 `PreToolUse`와 `PermissionRequest` 훅이 실행하는 스크립트에 대한 Claude의 편집을 검사하도록 바뀌었습니다. (346) 이 저장소의 `PreToolUse` 훅 명령은 17개이고(`git show 4fa90f97:.claude/settings.json | jq '[.hooks.PreToolUse[]?.hooks[]?] | length'` = 17), `PermissionRequest` 이벤트 키는 없습니다(`git show 4fa90f97:.claude/settings.json | jq -c '[.hooks.PermissionRequest]'` 출력 `[null]`). (346) `.claude/hooks/scripts` 아래 파일은 44개이고 모두 `.sh`로 끝납니다(`git ls-tree --name-only 4fa90f97 .claude/hooks/scripts/ | wc -l` = 44, `git ls-tree --name-only 4fa90f97 .claude/hooks/scripts/ | grep -c '\.sh$'` = 44). (346) R010 「Protected Paths」는 `.claude/hooks/`를 `mgr-creator` 대상에서 제외하고 별도의 명시적 사용자 승인을 요구하므로, auto mode에서 이 스크립트 편집이 추가 검사를 받으면 승인 요청이 늘 수 있습니다 [가설 — 판정 기준: auto mode에서 `.claude/hooks/scripts` 파일 편집 때 추가 질문이 발생하는지 관측]. (346)

### `context: fork`·`AGENTS.md`·Monitor·`UserPromptSubmit`

- CHANGELOG 원문: "Fixed skills with `context: fork` reporting only success when their agent hit `maxTurns`, or when `general-purpose` ran because their agent wasn't loaded"
  (346) `context: fork` 스킬이 자신의 에이전트가 `maxTurns`에 닿았거나 에이전트가 로드되지 않아 `general-purpose`가 실행된 경우에도 성공만 보고하던 결함이 수정되었습니다. (346) 삽입 전 기준 `context: fork`를 선언한 스킬은 10개(`dag-orchestration`, `de-lead-routing`, `deep-plan`, `dev-lead-routing`, `professor-triage`, `qa-lead-routing`, `roundtable-debate`, `secretary-routing`, `task-decomposition`, `worker-reviewer-pipeline`)이고(`git grep -l -E '^context: fork' 4fa90f97 -- ':(glob).claude/skills/*/SKILL.md' | wc -l` = 10) 이 10개 파일에서 `agent:` 키 줄은 각각 0줄입니다(`for f in $(git grep -l -E '^context: fork' 4fa90f97 -- ':(glob).claude/skills/*/SKILL.md' | sed 's/^4fa90f97://'); do git show "4fa90f97:$f" | grep -c -E '^agent:'; done` 출력 `0`이 열 줄). (346) 에이전트 정의의 `maxTurns`는 대소문자 무시와 공백·밑줄·하이픈 변형까지 0줄입니다(`git grep -n -i -E 'max[ _-]?turns' 4fa90f97 -- ':(glob).claude/agents/*.md' | wc -l` = 0). (346) `agent:` 키 없는 fork 스킬이 어느 에이전트로 실행되는지는 원문이 밝히지 않으므로 이 수정의 두 조건과의 관계는 판정하지 않았습니다 [가설 — 판정 기준: fork 스킬 실행 때 실제로 도는 에이전트 이름과 성공 보고의 정확성]. (346)
- CHANGELOG 원문: "Fixed Claude not getting a folder's `AGENTS.md` after you `/cd` into it, and `InstructionsLoaded` hooks not firing for a subfolder's `AGENTS.md` when Claude reads a file there"
  (346) `/cd`로 들어간 폴더의 `AGENTS.md`를 Claude가 받지 못하던 결함과, 하위 폴더의 `AGENTS.md`가 있는 곳의 파일을 읽을 때 `InstructionsLoaded` 훅이 발화하지 않던 결함이 수정되었습니다. (346) 추적 파일 가운데 이름이 정확히 `AGENTS.md`인 것은 0개이고(`git ls-tree -r --name-only 4fa90f97 | command grep -c -E '(^|/)AGENTS\.md$'`), 대소문자를 무시하면 `docs/reference/agents.md`와 `wiki/Agents.md` 2개가 걸리지만 지시 파일이 아닌 문서입니다(`git ls-tree -r --name-only 4fa90f97 | command grep -c -i -E '(^|/)agents\.md$'` = 2). (346) 추적 settings와 훅에서 `InstructionsLoaded`는 대소문자 무시로 0줄입니다(`git grep -n -i -E 'instructions[ _-]?loaded' 4fa90f97 -- .claude/settings.json .claude/hooks` 출력 없음, rc=1). (346) 이 명령들은 추적 파일만 봅니다. (346) 작업트리에는 gitignored 루트 `AGENTS.md`가 있습니다(`git grep -n -F 'AGENTS.md' 4fa90f97 -- .gitignore` 출력 `4fa90f97:.gitignore:69:AGENTS.md`; 작업트리 기준 측정 `git check-ignore -v AGENTS.md` 출력 `.gitignore:69:AGENTS.md`와 경로 `AGENTS.md`를 탭으로 구분한 한 줄, `test -e AGENTS.md` rc=0; 파일 내용은 읽지 않았습니다). (346) 이 파일이 `/cd` 뒤 Claude에게 전달되는지와 사용자 범위 `AGENTS.md`는 판정하지 않았습니다 [가설 — 판정 기준: 2.1.346에서 `/cd` 뒤 지시 로딩 출력]. (346)
- CHANGELOG 원문: "Fixed subagents ending early, without a result, after they start a Monitor, and sometimes losing their task when they're resumed"
  (346) 서브에이전트가 Monitor를 시작한 뒤 결과 없이 일찍 끝나던 결함과 재개될 때 작업을 잃기도 하던 결함이 수정되었습니다. (346) `Monitor`를 단어로 포함한 스킬·에이전트 파일은 7개이며(`git grep -l -w Monitor 4fa90f97 -- .claude/skills .claude/agents | wc -l` = 7) `sys-naggy.md`, `claude-native`, `secretary-routing`, `postgres-best-practices`, `redis-best-practices`, `snowflake-best-practices`, `supabase-postgres-best-practices`입니다. (346) 이 가운데 서브에이전트에게 Monitor 시작을 지시하는 절차가 있는지는 판별하지 않았습니다 [가설 — 판정 기준: 7개 파일에서 Monitor를 서브에이전트에 지시하는 줄]. (346) 위 v2.1.337 절의 Monitor 항목이 같은 계열의 앞선 수정입니다. (346)
- CHANGELOG 원문: "Fixed built-in commands such as `/plan` and `/goal` running twice when a new message interrupts a `UserPromptSubmit` hook"
  (346) 새 메시지가 `UserPromptSubmit` 훅을 중단시킬 때 `/plan`과 `/goal` 같은 내장 명령이 두 번 실행되던 결함이 수정되었습니다. (346) 이 저장소는 `UserPromptSubmit` 훅 명령 4개를 배선하고(`git show 4fa90f97:.claude/settings.json | jq -c '.hooks | map_values([.[]?.hooks[]?] | length)'` 출력의 `UserPromptSubmit` = 4) `/fsd` 스킬은 `/goal`을 10줄에서 언급합니다(`git grep -c -F '/goal' 4fa90f97 -- .claude/skills/fsd/SKILL.md` = 10, 위 v2.1.336 절의 같은 측정). (346) 두 번 실행된 사례는 관측하지 않았습니다 [가설 — 판정 기준: `UserPromptSubmit` 훅 실행 중 새 메시지를 보낸 세션에서 `/goal` 실행 횟수]. (346)

### `CLAUDE.md` 크기·`claude mcp get`·백그라운드 세션 worktree

- CHANGELOG 원문: "Fixed long conversations failing with "Prompt is too long" after a large `CLAUDE.md` changes, and summaries being cut off at the end when the model reaches its output limit"
  (346) 큰 `CLAUDE.md`가 바뀐 뒤 긴 대화가 "Prompt is too long"으로 실패하던 결함과, 모델이 출력 한도에 닿을 때 요약이 끝에서 잘리던 결함이 수정되었습니다. (346) 삽입 전 `CLAUDE.md`는 16,744바이트입니다(`git cat-file -s 4fa90f97:CLAUDE.md`, v2.1.335 절 측정과 같은 값). (346) 이 값이 원문의 "large"에 드는지는 원문이 기준을 밝히지 않아 판정하지 않았습니다. (346)
- CHANGELOG 원문: "Changed `claude mcp get` to hide secret header and environment values, such as `Authorization` tokens; scripts that read them now get `[REDACTED]`"
  (346) `claude mcp get`이 `Authorization` 같은 비밀 헤더와 환경 값을 숨기도록 바뀌어 그 값을 읽는 스크립트는 `[REDACTED]`를 받습니다. (346) 추적 파일에서 `mcp get`은 대소문자 무시와 공백·하이픈 변형을 포함해 0줄입니다(`git grep -n -i -E 'mcp[ -]get' 4fa90f97 -- . ':!guides/claude-code/15-version-compatibility.md' ':!templates/guides/claude-code/15-version-compatibility.md' | wc -l`). (346)
- CHANGELOG 원문: "Fixed deleting a background session in `claude agents` also deleting a worktree that another session uses, with its uncommitted changes"
  (346) `claude agents`에서 백그라운드 세션을 지울 때 다른 세션이 쓰는 worktree가 미커밋 변경과 함께 지워지던 결함이 수정되었습니다. (346) `EnterWorktree`를 호출하는 스킬·에이전트 파일은 관측한 범위(`git grep -l -F EnterWorktree 4fa90f97 -- .claude/skills .claude/agents` 출력 1줄)에서 `omcustom-auto-improve/SKILL.md` 한 곳이며, 실행 중 Agent 호출의 `isolation: "worktree"`와 사용자가 직접 만든 worktree는 이 명령의 범위 밖입니다. (346) 두 세션이 같은 worktree를 공유하는 경우는 관측하지 않았습니다 [가설 — 판정 기준: 백그라운드 세션 삭제 뒤 같은 worktree를 쓰는 다른 세션의 변경 보존 여부]. (346)

### 되돌림·회귀 짝 (v2.1.336 – v2.1.346)

| 순번 | 원인 릴리즈 | 수정 릴리즈 | 원문 근거 | 판정 |
|---|---|---|---|---|
| 1 | v2.1.336 | v2.1.346 | v2.1.346 본문 "Changed `claude plugin validate` to report files in a plugin's `bin/` folder as a note, not a warning, so `--strict` no longer fails on them" ↔ v2.1.336 본문 "Added a `claude plugin validate` warning for a plugin with files in its `bin/` folder, which claude.ai refuses; `--strict` now fails on such a plugin" | v2.1.336의 경고와 `--strict` 실패를 참고(note) 보고로 바꾸어 `--strict`가 그 파일 때문에 더 이상 실패하지 않게 한 1건, 원문이 "되돌림"이라 쓰지는 않음 |

(346) v2.1.346 본문(`gh release view v2.1.346 -R anthropics/claude-code --json body --jq .body`)에서 `grep -c -i -E 'revert|roll(ed)?[ -]?back|restor'`로 센 결과는 1줄이며 `[VSCode]` 항목의 "reverting files"로 Rewind 결함 서술이므로 되돌림이 아닙니다. (346) `grep -c '^- Removed'`로 센 `Removed`로 시작하는 불릿은 0건이고 `grep -c -i regress`는 0줄이며 `grep -c -i 'no longer'`는 1줄(위 1번)입니다. (346) 위 v2.1.336 절의 `bin/` 항목은 이 표 1번으로 바뀌었으므로 그 절의 "`--strict`는 실패하도록" 문장은 v2.1.336 시점의 서술입니다. (346) `grep -n -E '2\.1\.[0-9]{3}'`으로 센 결과는 0줄입니다. (346) `grep -c -i -w again`으로 센 결과는 4줄이며 하나는 Stop 뒤 재실행 연쇄("running an old message again after you press Stop")이고 나머지 3줄은 키체인 재로그인, Remote Control 대화 재열기, 러너 세션의 원래 브랜치 재시작 결함이므로 되돌림이 아닙니다. (346) 이 Stop 연쇄는 위 v2.1.339 절이 짚은 되돌림 뒤 v2.1.340과 v2.1.341 본문의 같은 증상 수정에 이어 이 릴리즈에서도 나옵니다. (339/340/341/346) 따라서 되돌림·변경 짝은 1건입니다. (346)

### 기타 항목

- (346) 이 릴리즈 본문의 `- ` 줄 전체는 83건이며(계수 구간: `gh release view v2.1.346 -R anthropics/claude-code --json body --jq .body`의 `- ` 줄 전체, 이슈 #2064의 `## What's changed` 아래 불릿과 같은 집합; 계수 명령 `grep -c '^- '`), 이 절이 위에서 다룬 것은 9건(`plugin validate`의 `bin/`, auto mode의 훅 스크립트 검사, `context: fork` 보고, `AGENTS.md`와 `InstructionsLoaded`, Monitor 서브에이전트, `UserPromptSubmit` 중단 시 내장 명령, 큰 `CLAUDE.md`, `claude mcp get`, 백그라운드 세션 삭제 시 worktree)이므로 그 밖의 줄은 74건입니다(83 - 9 = 74). (346) 나머지에는 `[VSCode]` 접두 16줄, `Self-hosted runner:` 5줄, `Windows:` 3줄(접두별 계수 명령은 `gh release view v2.1.346 -R anthropics/claude-code --json body --jq .body | grep -c '^- \[VSCode\]'` 형식이며 접두만 `'^- \[Claude Code on the web\]'`, `'^- Self-hosted runner'`, `'^- Windows'`, `'^- Mods'`, `'^- \[Remote Control\]'`, `'^- \[Claude Tag\]'`, `'^- Gateway'`로 바꿉니다)과 OpenTelemetry, 샌드박스, 플러그인 설치, `/rewind`, 입력·화면, Bedrock·Vertex 항목이 있으며 직접 영향 경로는 관측하지 않았습니다 [가설]. (346)

### 규칙 반영 판정

- (346) `claude plugin validate`의 `bin/` 변경: 규칙을 바꾸지 않습니다. (346) R017 가시 본문에는 `--strict`가 없고 이 저장소에는 `bin/`을 가진 플러그인이 없습니다. (346)
- (346) auto mode의 훅 스크립트 검사, `context: fork`, `AGENTS.md`, Monitor, `UserPromptSubmit`, `CLAUDE.md` 크기, `claude mcp get`, worktree 삭제: 규칙을 바꾸지 않습니다. (346) 측정한 현행 배선이 이 변경의 조건에 들지 않거나 위 [가설]의 판정 기준을 관측했을 때 재판정할 항목입니다. (346)

**Action items**: (346) 이슈 #2064의 체크리스트 4항목 처분입니다. (346) "영향도 관점에서 릴리즈 노트 검토"는 이 절로 끝냈습니다. (346) "에이전트 정의 갱신"은 해당 없음입니다(에이전트 frontmatter를 바꿔야 하는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (346) "현재 버전과의 호환성 테스트"는 이 절에서 하지 않았고 설치된 CLI가 2.1.346인 환경의 릴리즈 검증 단계(전체 `bun test`)가 맡습니다. (346) "CLAUDE.md 갱신"은 해당 없음입니다(CLAUDE.md가 다루는 명령·구조에 닿는 항목이 이 절의 관측 범위에서 확인되지 않았습니다). (346) [가설]로 남긴 항목은 판정 기준을 관측했을 때만 재판정합니다. (346)

## v2.1.347 (2026-12-14)

> Issue: #2074 — Claude Code v2.1.347
> (347) 이슈 #2074의 게시 시각은 `2026-12-14T19:55:28Z`이고, 이 절은 저장한 이슈 본문의 변경 내역 109건과 사전 분석을 기준으로 합니다. (347)
> (347) 서브에이전트 Markdown 쓰기는 CC 2.1.351에서 2026-12-17에 직접 측정했고, 나머지 저장소 인용은 사전 분석(`69569ada` 기준)을 따릅니다. (347)

### 서브에이전트의 Markdown 결과 파일 (측정 완료)

- CHANGELOG 원문: "Fixed subagents being unable to write `.md` files whose names start with report, summary, findings or analysis (anthropics/claude-code#44657, anthropics/claude-code#81475)"
  (347) 이름이 report, summary, findings, analysis로 시작하는 `.md` 파일을 서브에이전트가 쓰지 못하던 문제가 수정되었습니다. (347) 2026-12-17에 CC 2.1.351에서 서브에이전트의 Write 도구로 `report-probe.md`, `summary-probe.md`, `findings-probe.md`, `analysis-probe.md`를 만들었고 네 쓰기가 모두 성공했으며 `ls -la`로 각각 6바이트를 확인했습니다. (347) 따라서 #1858(CC 2.1.296/2.1.310)의 거부는 2.1.347+에서 해소된 것으로 보며, R006 「Artifact Output Convention」과 `contexts/delegation.md`의 텍스트 반환 안내는 구버전 전용 폴백으로 고쳤습니다(#1858 이력 참조는 유지). (347) 오케스트레이터가 파일 산출물을 자체 `ls -la`로 확인하는 절차는 그대로입니다. (347)

### Bash 허용 규칙과 삭제 검사

- CHANGELOG 원문: "Changed (breaking) Bash allow rules such as `Bash(rm *)` and `Bash(sed *)` to no longer cover those commands when `xargs` runs them: they now ask, or are refused in `claude -p`"
  (347) `xargs`가 실행하는 프로그램에는 그 프로그램의 Bash 허용 규칙이 적용되지 않아 승인을 묻거나 `claude -p`에서 거부됩니다. (347) 이 저장소는 `Bash(rm:*)`과 `Bash(sed:*)` 허용을 두지만 `xargs`로 rm/sed를 실행하는 훅·스킬 스크립트 패턴은 사전 분석에서 0건이었습니다. (347) 허용 규칙의 범위를 넓히지 않습니다. (347)
- CHANGELOG 원문: "Added a check on macOS, Linux and WSL that refuses to `rm` your home folder, the whole disk or a top-level system folder, even in a script; not on self-hosted runners or with a temporary config folder"
  (347) 홈, 디스크 전체, 최상위 시스템 폴더에 대한 `rm`을 스크립트 안에서도 거부하는 검사가 추가되었고 자체 호스팅 러너와 임시 설정 폴더 사용 시에는 적용되지 않습니다. (347) R001의 광범위한 삭제 금지와 첫 차단 시 중단 절차를 유지합니다. (347)

### 스킬·명령의 위치 인자와 압축 직후 지시

- CHANGELOG 원문: "Fixed prices such as `$20` in skills and commands being overwritten by arguments; `$N` is now one digit, so use `$ARGUMENTS[10]` for later ones (anthropics/claude-code#87109)"
  (347) `$N`은 한 자리만 치환하므로 `$20` 같은 가격이 인자로 바뀌지 않으며, 두 자리 이상은 `$ARGUMENTS[10]`처럼 씁니다. (347)
- CHANGELOG 원문: "Changed a `$N` written after one or two capitals, such as `ID$1`, to stay as written in skills and commands; use `$ARGUMENTS[1]` instead"
  (347) 대문자 한두 자 바로 뒤의 `$N`은 그대로 남습니다. (347) 스킬 셸 코드가 쓰는 `${1}` 형태가 이 변경 뒤에도 유지되는지는 실행 검증하지 않았습니다 [가설]. (347)
- CHANGELOG 원문: "Fixed Claude being told to carry on with its last task and ask you nothing after `/compact`, or when a compaction runs just before your new prompt"
  (347) 압축 직후 질문 없이 이전 작업을 계속하라고 지시하던 문제가 수정되었습니다. (347) 압축 뒤 `CLAUDE.md` 재확인과 `SessionStart(compact)` 재주입은 유지하며 불명확한 요청은 R003에 따라 처리합니다. (347)

### 기타 항목

- (347) 이 절이 인용한 6건 외 변경 내역의 판정은 #2074 사전 분석을 따르며, 코드 변경이 필요한 항목은 위 Markdown 쓰기 문구 정정뿐이었습니다. (347)

**Action items**: (347) 에이전트 정의와 `CLAUDE.md`를 바꿀 근거는 확인되지 않았습니다. (347) 호환성 테스트와 셸 인자 `$N` 재측정은 이 절에서 하지 않았습니다. (347)

## v2.1.348 (2026-12-15)

> Issue: #2088 — Claude Code v2.1.348
> (348) 이슈 #2088의 게시 시각은 `2026-12-15T20:07:02Z`이고, 이 절은 저장한 이슈 본문의 변경 내역 104건을 기준으로 합니다. (348)

### 훅 입력과 관측

- CHANGELOG 원문: "Added `attachments` to the input of `UserPromptSubmit` hooks: the images and documents sent with the prompt, with a file path for each image"
  (348) `UserPromptSubmit` 훅 입력에 프롬프트와 함께 보낸 이미지·문서가 `attachments`로 추가되며 이미지마다 파일 경로가 제공됩니다. (348) R006의 훅 입력 참조표에는 `user_input`만 있었으므로 이 저장소 전처리기가 먼저 읽는 `prompt`, 대체 키 `user_input`, 새 필드 `attachments`(2.1.348+)를 함께 적었습니다(문서 변경만). (348) 첨부 경로가 훅 출력에 그대로 노출되지 않는지는 별도 확인 대상입니다. (348)
- CHANGELOG 원문: "Added a warning on stderr when `claude -p` continues although a managed hook couldn't run, timed out or returned invalid JSON (on Windows, only with text output in a terminal)"
  (348) 관리형 훅의 실행 실패·시간 초과·잘못된 JSON에도 `claude -p`가 계속되면 stderr에 경고합니다. (348) 하위 호출의 stderr를 버리고 실패 시 원본을 돌려주는 브라우저 출력 압축 훅처럼 경고와 성공이 함께 올 수 있는 경로는 별도로 검증합니다. (348)
- CHANGELOG 원문: "Changed OpenTelemetry cost, token and API request data, when you're signed in to Claude, to name third-party plugins and their skills; to keep those names out, set `OTEL_LOG_TOOL_DETAILS=0`"
  (348) Claude에 로그인한 경우 비용·토큰·API 요청 데이터에 외부 플러그인과 그 스킬 이름이 포함되며, 제외하려면 `OTEL_LOG_TOOL_DETAILS=0`을 설정합니다. (348) `monitoring-setup` 스킬의 `OTEL_LOG_TOOL_DETAILS` 설명에 이 동작과 해제 방법을 한 문장으로 추가했고 기본값은 바꾸지 않았습니다. (348)

### 상태줄의 프로세스 정리와 `gh` 호출

- CHANGELOG 원문: "Fixed stopping a status line, hook, or shell command on macOS and Linux sometimes terminating an unrelated process that had been given the same process ID"
  (348) macOS·Linux에서 상태줄·훅·셸 명령을 중단할 때 같은 PID를 재할당받은 무관한 프로세스를 종료하던 문제가 수정되었습니다. (348) 이 저장소의 `.claude/statusline.sh`의 `timeout` 부재 폴백도 같은 위험을 안고 있었습니다. 폴백에는 bash 3.2 런타임 문법 오류(`&;`)와 취소되지 않는 PID 감시 타이머가 있었고, v2.0.40에서 프로세스 그룹 단위 perl 래퍼로 교체했습니다. (348) 따라서 이 릴리즈의 플랫폼 수정과 저장소 자체 폴백 수정은 별개이며 서로를 대체하지 않습니다. (348)
- CHANGELOG 원문: "Fixed Claude Code signing you out of the GitHub CLI (`gh` 2.103+) by stopping a `gh` call while it renewed your token; with `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB` on Linux, also update to `gh` 2.104+"
  (348) 토큰 갱신 중인 `gh` 2.103+ 호출을 Claude Code가 중단해 로그아웃시키던 문제가 수정되었으며, Linux에서 `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB`을 쓰면 `gh`도 2.104+로 갱신해야 합니다. (348) 이 저장소의 상태줄은 현재 브랜치의 PR 캐시가 빗나가면 `gh pr view`를 호출하고 2초 뒤 SIGTERM, 0.3초 유예 뒤 SIGKILL로 중단합니다. (348) 이 중단이 토큰 갱신을 끊을 수 있는지는 측정하지 않았습니다 [가설 — 판정 기준: 갱신 중인 `gh`에 대역으로 같은 중단을 가했을 때의 인증 상태]. (348)
- CHANGELOG 원문: "Linux: Fixed `pkill -f` ending the Bash command that ran it, and `pgrep -f` finding that command's own shell"
  (348) Linux에서 `pgrep -f`가 호출 셸을 세거나 `pkill -f`가 호출 명령을 끝내던 문제가 수정되었습니다. (348) 잔여 프로세스 수를 `pgrep -f <패턴> | wc -l`로 확인하는 기존 절차는 유지합니다. (348)

### 기타 항목

- (348) 변경 내역 104건 중 이 절이 인용한 것은 위 5건이며, 나머지는 입력·화면, 게이트웨이, 자체 호스팅 러너, VS Code, 웹, Remote Control, Claude Tag 항목으로 저장소 구현을 바꿀 근거를 확인하지 않았습니다. (348)

**Action items**: (348) 에이전트 정의와 `CLAUDE.md`를 바꿀 근거는 확인되지 않았습니다. (348) 관리형 환경의 경고·인증·프로세스 종료 재현은 하지 않았습니다. (348)

## v2.1.349 (2026-12-16)

> Issue: #2100 — Claude Code v2.1.349
> (349) GitHub Release 게시 시각은 `2026-12-16T18:15:07Z`이고, 이 절은 Release 본문의 변경 내역 87건과 독립 Codex 영향 조사를 기준으로 합니다. (349) 이 절의 판단은 릴리스 노트와 `release/v2.0.41` 브랜치 저장소의 정적 대조에 근거하며, 호스트 재현은 포함하지 않습니다. (349)

### 훅 입력과 배경으로 옮겨간 명령 (R021·R020)

- CHANGELOG 원문: "Changed `PostToolUse` hooks to get little or no output from a command with `sleep` that moves to the background; `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` avoids this but turns off all background tasks"
  (349) `sleep`이 든 명령이 배경으로 옮겨가면 `PostToolUse` 훅은 출력을 거의 또는 전혀 받지 못합니다. (349) `.claude/hooks/scripts/audit-log.sh`(53–66행)는 `tool_response.is_error`·`tool_response.interrupted`·`tool_output.is_error`가 모두 없으면 결과를 `success`로 기록하므로, 이 경우의 성공 기록은 작업 종료를 뜻하지 않습니다. (349) 훅은 바꾸지 않았고 배경 작업 전체를 끄는 설정도 권하지 않으며, 완료 판정은 R020에 따라 실제 산출물로 합니다. (349)
- CHANGELOG 원문: "Changed commands with a long `sleep` to run instead of being blocked, now on every provider; they move to the background at their timeout, or when you send a message"
  (349) 긴 `sleep` 명령이 모든 공급자에서 차단되지 않고 실행되며 시간 초과나 새 메시지 때 배경으로 옮겨갑니다. (349) herdr 사용 규칙인 `.claude/skills/herdr-delegate/SKILL.md` 32행 "ONE `hc wait` per tool call: no loops, `sleep` or polling inside your own tool call"은 그대로 유지합니다. (349)
- CHANGELOG 원문: "Fixed `-p` and SDK sessions losing a tool call when a `PreToolUse` hook deferred several in one response; the first stays deferred, and Claude is told to retry the others"
  (349) 한 응답에서 여러 호출을 보류한 `PreToolUse` 훅 때문에 `-p`·SDK 세션이 호출을 잃던 문제가 수정되었습니다. (349) `b95cf76b` 기준(v2.0.51에서 `cost-cap-advisor.sh`를 제거하기 전) `.claude/hooks/scripts/`에서 `defer`는 주석 2건(`cost-cap-advisor.sh` 271행, `stuck-detector.sh` 68행)뿐이고 권한 결정으로 반환하는 훅은 없으므로 이 저장소에는 해당하지 않습니다. (349)
- CHANGELOG 원문: "Fixed a skill with `context: fork` sometimes returning "Skill execution completed" or "Command completed" instead of its last text in `-p`, SDK, VS Code, desktop app and cloud sessions"
  (349) `-p`·SDK·VS Code·데스크톱 앱·클라우드 세션에서 `context: fork` 스킬이 간혹 마지막 텍스트 대신 일반 완료 문구를 돌려주던 문제가 수정되었습니다. (349) 이 저장소에서 frontmatter에 `context: fork`를 둔 스킬은 10개입니다(`dag-orchestration`, `de-lead-routing`, `deep-plan`, `dev-lead-routing`, `professor-triage`, `qa-lead-routing`, `roundtable-debate`, `secretary-routing`, `task-decomposition`, `worker-reviewer-pipeline`). (349) 구버전의 위 다섯 환경에서 이 스킬들이 내용 없이 완료만 보고하면 결과 누락으로 보고 다시 확인합니다. (349)

### 서브에이전트와 배경 에이전트 (R009·R010·R020)

- CHANGELOG 원문: "Changed the default limit on subagents running at once in a session from 20 to 64, or 32 with 4 GB of memory or less; set `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS` to choose another"
  (349) 세션의 동시 서브에이전트 기본 상한이 20에서 64(메모리 4GB 이하는 32)로 바뀌었고 `CLAUDE_CODE_MAX_CONCURRENT_SUBAGENTS`로 바꿀 수 있습니다. (349) 플랫폼 상한과 별개로 R009의 "최대 5 동시(기본 4, hard cap 5)"(`.claude/rules/MUST-parallel-execution.md` 227행)는 바꾸지 않습니다. (349)
- CHANGELOG 원문: "Fixed Ctrl+C at an idle prompt stopping background agents for good: Claude can now resume them when you ask, also after `claude --resume`"
  (349) 유휴 프롬프트의 Ctrl+C가 배경 에이전트를 영구 정지시키던 문제가 수정되어 요청하면 `claude --resume` 뒤에도 재개할 수 있습니다. (349) CC 내부 배경 에이전트의 재개이며 herdr 자식 터미널의 수명과는 무관합니다. (349)
- CHANGELOG 원문: "Fixed subagents losing a very large starting prompt to auto-compaction, and a `/login` to another account resetting a 400K auto-compact window to 1M"
  (349) 아주 큰 시작 프롬프트를 자동 압축으로 잃던 서브에이전트 문제와 다른 계정 `/login` 시 400K 자동 압축 창이 1M으로 초기화되던 문제가 수정되었습니다. (349) 위임서 크기 기준은 바꾸지 않습니다. (349)
- CHANGELOG 원문: "Fixed subagents being unable to stop the background agents they started"
  (349) 서브에이전트가 자신이 시작한 배경 에이전트를 멈추지 못하던 문제가 수정되었습니다. (349) R010은 서브에이전트의 서브에이전트 생성을 정책으로 금지하므로 이 수정이 그 금지를 바꾸지 않습니다. (349)
- CHANGELOG 원문: "Improved auto mode, when connected to Anthropic directly, to also ask you about a command it blocked in a subagent, once the subagent has finished"
  (349) Anthropic 직접 연결의 auto mode는 서브에이전트 안에서 차단한 명령을 서브에이전트 종료 뒤 사용자에게 물을 수 있습니다. (349) 같은 서브에이전트가 안전 분류기에 2회 걸리면 중단하고 범위를 재설계하는 R010 「Subagent Scope-Creep STOP Protocol」은 그대로입니다. (349)
- CHANGELOG 원문: "Improved cloud, `-p` and Agent SDK sessions: when a background command reaches its two-hour limit, Claude can now keep waiting for a long job, or resume it"
  (349) 클라우드·`-p`·Agent SDK 세션에서 배경 명령이 2시간 한도에 닿아도 계속 기다리거나 재개할 수 있습니다. (349) 재개 전에는 기존 작업의 실제 상태를 먼저 확인합니다. (349)
- CHANGELOG 원문: "Fixed a resumed session sometimes running a command or edit again after Claude Code was killed or crashed in the middle of a reply: Claude is now told that it may have run already"
  (349) 응답 도중 종료·충돌 후 재개한 세션이 명령·편집을 다시 실행하던 문제가 수정되어 이미 실행됐을 수 있다는 안내를 받습니다. (349) 이 안내가 오면 R020 「Failure/Interrupt Report ≠ Actual Failure」에 따라 파일·프로세스 상태를 먼저 확인한 뒤 재실행 여부를 정합니다. (349)

### 권한과 샌드박스 (R001·R002)

- CHANGELOG 원문: "Fixed Bash commands over 10,000 characters being blocked or asked about because a quoted heredoc, such as a commit message, mentions a command in your `deny` or `ask` rules (regression in 2.1.347)"
  (349) 1만 자를 넘는 Bash 명령의 인용 heredoc(커밋 메시지 등)이 `deny`·`ask` 규칙의 명령을 언급해 차단·질문되던 2.1.347 회귀가 수정되었습니다. (349) 저장소 자체 `rule-deletion-guard`의 분석 불가 구문 차단(R005)은 별개 검사이므로 그대로입니다. (349)
- CHANGELOG 원문: "Fixed auto mode and plan mode asking about ordinary shell commands when `permissions.blockReadsOutsideWorkingDirectories` is on. Auto mode's classifier now decides; `Read` still refuses outside files"
  (349) `permissions.blockReadsOutsideWorkingDirectories`가 켜져 있을 때 auto mode와 plan mode가 일반 셸 명령에 질문하던 문제가 수정되었습니다. (349) auto mode에서는 분류기가 판단하며, `Read`는 계속 외부 파일을 거부합니다. (349) `.claude/settings.json`에는 이 키가 없습니다. (349)
- CHANGELOG 원문: "Fixed sandboxed Monitor tool commands always asking for permission when `sandbox.autoAllowBashIfSandboxed` is on. They now follow Bash's permission rules, and can still ask in a few cases"
  (349) 샌드박스 자동 허용 시 Monitor 명령은 Bash 권한 규칙을 따르며 일부 경우 여전히 질문합니다. (349) R002의 Tier 분류는 저장소 정책이므로 바꾸지 않습니다. (349)
- CHANGELOG 원문: "Changed the sandbox's network prompt: a command to a site you haven't allowed now fails at once; a card asks after the turn. `Ctrl+X O` allows it this session, `Ctrl+X Y` always, and Claude retries"
  (349) 허용하지 않은 사이트로 가는 샌드박스 명령은 즉시 실패하고 턴 뒤에 승인 카드가 뜹니다. (349) 무인 실행에서는 응답할 사람이 없을 수 있으므로 실패를 다른 경로로 재시도하지 않고 보고합니다(R010 Self-Check 1). (349)
- CHANGELOG 원문: "Changed sandboxed sessions on macOS and Linux to run shell startup files in an empty folder: project-only aliases and functions don't load, nor variables in Claude Desktop (set `env` in settings)"
  (349) macOS·Linux 샌드박스 세션은 셸 시작 파일을 빈 폴더에서 실행하므로 프로젝트 전용 별칭·함수가 로드되지 않습니다. (349) R005는 셸 함수 등으로 명령의 실제 구현이 달라질 수 있어 `type <tool>`로 확인하라고 하며(이 저장소 Bash의 `grep`은 셸 함수), 샌드박스 안에서는 그 확인 결과가 달라질 수 있으므로 측정 환경을 함께 적습니다. (349)
- CHANGELOG 원문: "Changed sandboxed sessions to ask before a Bash command that sets a variable runs outside the sandbox, or refuse it in `claude -p`, if your shell reads a startup file like `.zshenv` for every command"
  (349) 명령마다 `.zshenv` 같은 시작 파일을 읽는 셸에서는 변수를 설정하는 Bash 명령을 샌드박스 밖에서 실행하기 전에 묻고 `claude -p`에서는 거부합니다. (349) 아래 352의 세션 초기 변수 설정 회귀 수정에는 이 조건의 철회가 명시되지 않았습니다. (352)
- CHANGELOG 원문: "Changed Claude's `git status`, `diff` and `log` to ask first, except in auto mode, where you trust only a folder inside the repository; trust its top folder, or use `--add-dir ~` if it's your home"
  (349) 저장소 안의 하위 폴더만 신뢰하면 auto mode 밖에서는 `git status`·`diff`·`log`도 먼저 묻습니다. (349) 프로젝트 allow 규칙만으로 무인 git 조회의 성공을 단정하지 않습니다. (349)
- CHANGELOG 원문: "Fixed skills and agents not loading from trusted folders listed in `permissions.additionalDirectories` in `.claude/settings.local.json`"
  (349) `.claude/settings.local.json`의 `permissions.additionalDirectories`에 적은 신뢰 폴더에서 스킬·에이전트가 로드되지 않던 문제가 수정되었습니다. (349) 이 저장소의 `.claude/settings.json`에는 `additionalDirectories`가 없습니다. (349)

### `/goal`, OpenTelemetry, 플러그인, 설정 경로

- CHANGELOG 원문: "Fixed `--fork-session` copies working on the original session's `/goal` while the original is still open; the goal now stays with the original, and you can set one in the copy"
  (349) 원본이 열려 있는 동안 `--fork-session` 사본이 원본의 `/goal`을 이어받던 문제가 수정되어 목표는 원본에 남고 사본에는 따로 설정할 수 있습니다. (349) `/fsd`의 네이티브 `/goal` 표현(`.claude/skills/fsd/SKILL.md` 16행 `/goal "모든 이슈가 처리될 때까지"`)을 분기 세션에서 이어받는다고 가정하지 않습니다. (349)
- CHANGELOG 원문: "Fixed OpenTelemetry `api_request` events missing for stopped and retried replies, billed auto mode checks, background requests and startup checks; `request_status` marks a reply that ended early"
  (349) 중단·재시도 응답, 과금되는 auto mode 검사, 배경·시작 요청의 `api_request` 이벤트가 추가되고 `request_status`가 조기 종료 응답을 표시합니다. (349) `.claude/skills/monitoring-setup/SKILL.md` 180행의 `claude_code.api_request` 행은 이 수정 전후로 이벤트 수가 달라질 수 있습니다. (349)
- CHANGELOG 원문: "Fixed `cost_usd` on an OpenTelemetry `api_request` event including earlier tries; each try now has its own event, so add up every event for a total"
  (349) `api_request`의 `cost_usd`가 시도별 이벤트로 나뉘었으므로 총액은 모든 이벤트를 더해 구합니다. (349) 상태줄은 상태줄 입력의 `.cost.total_cost_usd`를 읽으므로(`.claude/statusline.sh` 97행) OTel 이벤트의 이 변경과 무관합니다. (349)
- CHANGELOG 원문: "Fixed OpenTelemetry metrics leaving out background requests and replies cut off at a Claude apps gateway, and `llm_request` spans leaving out the tokens of retried, failed and stopped replies"
  (349) 배경 요청과 Claude apps gateway에서 끊긴 응답이 OpenTelemetry 지표에서 빠지던 문제와, 재시도·실패·중단 응답의 토큰이 `llm_request` span에서 빠지던 문제가 수정되었습니다. (349) 이 수정 전후의 OTel 집계값은 같은 기준으로 비교하지 않습니다. (349)
- CHANGELOG 원문: "Changed interactive sessions to stop loading uninstalled plugins from a project's `enabledPlugins` when its `extraKnownMarketplaces` are set up. Install them, or run `/reload-plugins`"
  (349) 프로젝트에 `extraKnownMarketplaces`가 있으면 대화형 세션은 프로젝트 `enabledPlugins`의 미설치 플러그인을 로드하지 않습니다. (349) 메모로만 남깁니다. `.claude/skills/profile/SKILL.md` 84행 "IMPORTANT: Restart this Claude Code session for plugin changes to take effect."의 재시작 안내는 설치되지 않은 플러그인을 재시작만으로 활성화하지 못할 수 있으며, 스킬 문구는 바꾸지 않았습니다. (349)
- CHANGELOG 원문: "Changed startup to stop downloading a plugin from your own `enabledPlugins` when only the project declares its marketplace or the project sets custom environment variables; run `claude plugin install`"
  (349) 마켓플레이스를 프로젝트만 선언했거나 프로젝트가 사용자 지정 환경 변수를 설정하면 사용자 `enabledPlugins`의 플러그인도 시작 시 내려받지 않으며 `claude plugin install`이 필요합니다. (349) `profile` 스킬은 `~/.claude/settings.json`의 `enabledPlugins`를 편집하므로(73–74행) 이 조건에서는 설치 여부를 따로 확인합니다(메모만, 스킬 변경 없음). (349)
- CHANGELOG 원문: "[VSCode] Added a one-time notice when `~/.claude/CLAUDE.md` no longer loads because `CLAUDE_CONFIG_DIR` is set"
  (349) VS Code는 `CLAUDE_CONFIG_DIR` 때문에 `~/.claude/CLAUDE.md`가 로드되지 않을 때 한 번 알립니다. (349) 이 알림은 VS Code에 한정된 안내입니다. (349) `CLAUDE_CONFIG_DIR`을 설정한 환경에서는 사용자 설정 파일의 실제 경로를 따로 확인하며, 그 폴더에 파일이 있는지는 단정하지 않습니다. (349) 관련 판단은 아래 352 절에 함께 적었습니다. (349)
- CHANGELOG 원문: "Linux: Fixed `pgrep -f X` loops never ending, and `kill $(pgrep -f X)` ending Claude Code, in `claude -p "Run X"`, on systems whose `pgrep` has `--ignore-ancestors`"
  (349) `pgrep`에 `--ignore-ancestors`가 있는 Linux의 `claude -p`에서 `pgrep -f` 루프가 끝나지 않거나 `kill $(pgrep -f X)`가 Claude Code를 끝내던 문제가 수정되었습니다. (349) 348의 `pgrep -f` 자기 매칭 수정과 별개이며, 잔여 프로세스를 `pgrep -f <패턴> | wc -l`로 세는 절차(R011 Session-End Self-Check)는 그대로입니다. (349)

### 기타 항목

- (349) 변경 내역 87건 중 이 절이 인용한 것은 위 27건입니다. (349) 나머지 60건에는 MCP 서버 이벤트 구독, 샌드박스에서 큰따옴표 별칭의 `$PWD` 처리, `claude plugin test`·`claude plugin validate` 검사, 훅이 보류한 호출의 `claude -p --resume` 처리, 샌드박스 `allowRead`·`allowWrite` 경로 끝 공백 처리와 화면·입력, IDE·VS Code, 공급자별 모델, 클라우드·웹, Remote Control, Design, 자체 호스팅 러너, Windows 항목 등이 포함됩니다. (349) 이 절은 이 항목들에서 저장소 구현을 바꿀 근거를 확인하지 않았습니다. (349)

**Action items**: (349) 349 대응으로 추가 변경한 에이전트 정의, 규칙, 훅, `CLAUDE.md`는 없습니다. (349) 같은 저장소 릴리스(`release/v2.0.41`)의 R010 「Common Violations」 호스트 단계 위임 문장(#2089)과 herdr-delegate 스킬 변경(SKILL.md: #2089·#2083·#2102, 프롬프트 템플릿: #2089·#2102)은 이 CC 릴리스와 무관한 별도 작업입니다. (349) 배경 전환 시 `PostToolUse` 입력과 샌드박스 셸 동작에 대한 판단은 릴리스 노트와 정적 대조에 한정되며 호스트 재현은 포함하지 않습니다. (349)

## v2.1.350–v2.1.351 (2026-12-16)

> Issues: #2099 — Claude Code v2.1.350, #2098 — Claude Code v2.1.351
> (350) 2.1.350의 GitHub Release 게시 시각은 `2026-12-16T19:45:09Z`, (351) 2.1.351은 `2026-12-16T23:15:14Z`입니다. (351)

- CHANGELOG 원문: "Bug fixes and reliability improvements"
  (350) 2.1.350과 (351) 2.1.351의 변경 내역은 위 한 줄뿐이고 구체적인 변경이 적혀 있지 않습니다. (351) 따라서 이 저장소에 대한 영향은 기록하지 않습니다. (350)(351)

## v2.1.352 (2026-12-17)

> Issue: #2105 — Claude Code v2.1.352
> (352) GitHub Release 게시 시각은 `2026-12-17T18:35:15Z`이고, 이 절은 Release 본문의 변경 내역 112건과 독립 Codex 영향 조사를 기준으로 합니다. (352) 이 절의 판단은 릴리스 노트와 `release/v2.0.41` 브랜치 저장소의 정적 대조에 근거하며, 호스트 재현은 포함하지 않습니다. (352)

### 사용자 설정 경로 `CLAUDE_CONFIG_DIR` (R010)

- CHANGELOG 원문: "Added a warning at startup when `CLAUDE_CONFIG_DIR` starts with `~`: it isn't expanded, so each project gets its own config folder"
  (352) `CLAUDE_CONFIG_DIR`이 `~`로 시작하면 확장되지 않아 프로젝트마다 설정 폴더가 생기므로 시작 시 경고가 추가되었습니다. (352) R010 Self-Check 1은 사용자 설정을 `jq -r '.permissions.defaultMode // "unset"' ~/.claude/settings.json .claude/settings.json .claude/settings.local.json`으로 측정하며(`.claude/rules/MUST-orchestrator-coordination.md` 600행), 이 릴리스 대응으로 그 측정 명령은 변경하지 않았습니다. (352) `CLAUDE_CONFIG_DIR`이 지정되어 있으면 측정할 때 실제 적용되는 사용자 설정 경로를 함께 확인합니다. (352) 선두 `~`는 자동 확장되지 않습니다. (352) 352가 추가한 것은 선두 `~`에 대한 경고뿐입니다. (352)

### `claude -p` 결과와 브라우저 출력 압축 훅

- CHANGELOG 원문: "Fixed `claude -p` results holding only the last part of Claude's answer, or nothing when the reply ends in thinking (anthropics/claude-code#117290, anthropics/claude-code#117229)"
  (352) `claude -p` 결과에 답의 마지막 부분만 담기거나 thinking으로 끝나면 비던 문제가 수정되었습니다. (352) `.claude/hooks/scripts/playwright-compress.sh`는 출력이 3,000자 미만이면 원본을 그대로 돌려주고(43–48행), 3,000자 이상이면 54행에서 `claude -p --model haiku`로 요약을 시도해 호출이 실패할 때 원본을 돌려줍니다(54–58행). (352) 구버전에서 호출이 성공 종료와 함께 빈 요약을 내면, 보존할 `ref=` 값이 있을 때는 빠진 참조 목록만 붙고(60–75행) 없을 때는 빈 값이 그대로 압축 결과로 전달될 수 있었습니다(77–81행). (352) 훅 변경은 별도 사용자 승인이 필요하므로 이 릴리스 대응으로 훅은 바꾸지 않았습니다. (352)

### 훅 입력과 배경으로 옮겨간 명령 (R021·R020)

- CHANGELOG 원문: "Changed commands over a minute old to move to the background when a subagent has a message, on Bedrock, Vertex and Foundry, or with telemetry off (not in `claude -p` or on self-hosted runners)"
  (352) Bedrock·Vertex·Foundry 또는 텔레메트리를 끈 환경에서는 서브에이전트에 메시지가 오면 1분 넘은 명령이 배경으로 옮겨가며, `claude -p`와 자체 호스팅 러너는 제외됩니다. (352)
- CHANGELOG 원문: "Changed `PostToolUse` hooks to see an empty success, with no output, for a command moved this way; `CLAUDE_CODE_DISABLE_BACKGROUND_TASKS=1` avoids this but turns off all background tasks"
  (352) 이렇게 옮겨간 명령에 대해 `PostToolUse` 훅은 출력 없는 성공을 받습니다. (352) 349의 `sleep` 배경 전환과 같이 `audit-log.sh`의 `success` 기록을 작업 종료로 읽지 않으며 훅은 바꾸지 않았습니다. (352)
- CHANGELOG 원문: "Fixed built-in tool calls being refused when a `PreToolUse` hook in managed settings returned `updatedInput` with a field the tool doesn't have"
  (352) 관리형 설정의 `PreToolUse` 훅이 도구에 없는 필드를 `updatedInput`으로 돌려줄 때 내장 도구 호출이 거부되던 문제가 수정되었습니다. (352) `.claude/hooks/`와 `.claude/settings.json`에는 `updatedInput`이 없으므로 이 저장소 훅에는 해당하지 않습니다. (352)

### 권한 규칙과 셸 (R001·R002)

- CHANGELOG 원문: "Added support in settings files for deny and ask rules on one parameter of an MCP tool, such as `mcp__github__create_pull_request(repo:acme*)`"
  (352) 설정 파일에서 MCP 도구의 매개변수 하나에 deny·ask 규칙을 걸 수 있습니다. (352) 원문은 deny·ask만 말하므로 allow 규칙에도 적용된다고 쓰지 않습니다. (352)
- CHANGELOG 원문: "Changed auto mode to block a recursive delete that its safety check flags even if an ask rule covers it, where you can allow a blocked command; the rule's prompt opens once you allow a retry"
  (352) 차단된 명령을 사용자가 허용할 수 있는 환경에서 auto mode는 안전 검사가 표시한 재귀 삭제를 ask 규칙이 있어도 먼저 차단하고, 사용자가 재시도를 허용한 뒤에 ask 규칙의 질문을 엽니다. (352) 승인된 비가역 삭제가 1회 차단되면 다른 경로로 재시도하지 않고 `!` 명령을 제시하는 R001 절차는 그대로입니다. (352)
- CHANGELOG 원문: "Fixed Claude not seeing why a command was flagged after you answer No to a dangerous `rm`, or to auto mode's prompt after repeated blocks, on Opus 5.5 and later models"
  (352) Opus 5.5 이상 모델에서, 위험한 `rm` 질문이나 auto mode의 반복 차단 뒤 질문에 No로 답한 다음 Claude가 그 명령이 위험으로 표시된 이유를 보지 못하던 문제가 수정되었습니다. (352) 차단 대응 기준은 바꾸지 않습니다. (352)
- CHANGELOG 원문: "Fixed Bash commands that set a shell variable, such as `X=1; ls`, briefly asking for permission (or being refused with `-p`) early in a session (regression in 2.1.333)"
  (352) 세션 초기에 `X=1; ls` 같은 변수 설정 명령이 잠시 승인을 묻거나 `-p`에서 거부되던 2.1.333 회귀가 수정되었습니다. (352) 349의 `.zshenv` 조건 질문은 이 수정과 조건이 다르며, 352 원문에는 그 조건의 철회가 언급되지 않았습니다. (352)
- CHANGELOG 원문: "Fixed git commands asking every time below a home folder that is a git repository: the prompt now names a command that lets you trust that repository and end the questions (regression in 2.1.349)"
  (352) 홈 폴더가 git 저장소일 때 그 아래의 git 명령이 매번 묻던 349 회귀가 수정되어 프롬프트가 저장소를 신뢰하는 명령을 알려 줍니다. (352) 신뢰를 자동으로 부여하지 않습니다. (352)
- CHANGELOG 원문: "Added `sandbox.network.allowLocalPorts` to let sandboxed commands on macOS connect to specific localhost ports"
  (352) macOS 샌드박스 명령이 특정 localhost 포트에 연결하도록 `sandbox.network.allowLocalPorts`가 추가되었습니다. (352) `.claude/settings.json`에는 `sandbox` 설정이 없으며 포트를 일괄 허용하지 않습니다. (352)

### 서브에이전트, 배경 에이전트, Workflow (R009·R010·R020)

- CHANGELOG 원문: "Fixed background subagents in the desktop app, VS Code, `claude -p` and the SDK not resuming, after their command or Monitor finished, until the main conversation's first turn ended"
  (352) 데스크톱 앱·VS Code·`claude -p`·SDK에서 명령이나 Monitor가 끝난 배경 서브에이전트가 메인 대화의 첫 턴이 끝날 때까지 재개되지 않던 문제가 수정되었습니다. (352) 완료 알림에 본문이 없으면 한 턴 기다린 뒤 산출물을 실측하는 R009 「Result Aggregation」은 그대로입니다. (352)
- CHANGELOG 원문: "Fixed a subagent refusing to continue after Claude stopped it, because it was told you had rejected its command"
  (352) Claude가 멈춘 서브에이전트가 사용자가 명령을 거절했다고 안내받아 계속을 거부하던 문제가 수정되었습니다. (352) 정책상 STOP한 에이전트를 다시 돌릴 근거로 쓰지 않습니다(R010). (352)
- CHANGELOG 원문: "Fixed programs started by a stopped subagent staying alive, and a subagent's result getting lost after another agent messaged it, on Bedrock, Vertex and Foundry, or with telemetry off"
  (352) Bedrock·Vertex·Foundry 또는 텔레메트리를 끈 환경에서 멈춘 서브에이전트가 띄운 프로그램이 남거나 다른 에이전트의 메시지 뒤 결과가 사라지던 문제가 수정되었습니다. (352) 잔여 프로세스와 산출물은 계속 직접 확인합니다. (352)
- CHANGELOG 원문: "Fixed a stopped teammate still running its queued tool calls"
  (352) 멈춘 팀원이 대기 중인 도구 호출을 계속 실행하던 문제가 수정되었습니다. (352) 현행 환경에서 R018은 비활성이므로 기록만 합니다. (352)
- CHANGELOG 원문: "Improved auto mode on Bedrock, Vertex, Foundry and gateways: the safety check of a subagent's actions now reads your recent messages"
  (352) Bedrock·Vertex·Foundry·게이트웨이의 auto mode는 서브에이전트 동작의 안전 검사에 최근 사용자 메시지를 반영합니다. (352) 위임서의 허용·금지 작업 명시(R010 「Pre-Delegation Privileged-Scope Boundary」)는 그대로입니다. (352)
- CHANGELOG 원문: "Fixed workflow agents starting over from the beginning after a usage limit reset, or when you resumed the workflow; they can now continue from where they stopped"
  (352) 사용 한도 초기화나 재개 뒤 workflow 에이전트가 처음부터 다시 시작하던 문제가 수정되었습니다. (352) 재개된 단계가 이미 한 작업은 산출물로 확인합니다. (352)
- CHANGELOG 원문: "Fixed Claude being told that a command or edit was rejected when you pressed Esc after it had started, which could make it do the work twice"
  (352) 시작된 명령·편집 뒤 Esc를 누르면 거절된 것으로 안내되어 작업이 두 번 실행될 수 있던 문제가 수정되었습니다. (352) 인터럽트 뒤에는 R020에 따라 이미 실행된 결과를 먼저 확인합니다. (352)
- CHANGELOG 원문: "Fixed headless, SDK and cloud sessions losing their earlier conversation on resume, for example after an empty message or a background job's report"
  (352) 빈 메시지나 배경 작업 보고 뒤 재개한 헤드리스·SDK·클라우드 세션이 이전 대화를 잃던 문제가 수정되었습니다. (352) 압축 뒤 지침 재주입(`SessionStart` compact)과는 별개입니다. (352)

### `/goal`·`/loop`와 plan mode

- CHANGELOG 원문: "Fixed `/goal` running past a turn limit such as "or stop after 20 turns", or stopping short of it"
  (352) `/goal`이 "or stop after 20 turns" 같은 턴 한도를 넘기거나 못 미쳐 멈추던 문제가 수정되었습니다. (352) 20턴은 원문의 예시이며 `/fsd`의 `/goal` 표현(`.claude/skills/fsd/SKILL.md` 16행)에는 턴 한도가 없습니다. (352)
- CHANGELOG 원문: "Fixed wake-ups that Claude schedules for itself often running as a `/loop` that nobody started"
  (352) Claude가 스스로 예약한 wake-up이 아무도 시작하지 않은 `/loop`로 실행되던 문제가 수정되었습니다. (352) `/fsd`는 `/goal`·`/loop`(ScheduleWakeup)를 선택적 표현으로 두고 인라인 실행도 허용하므로(`.claude/skills/fsd/SKILL.md` 166행) 스킬은 바꾸지 않습니다. (352)
- CHANGELOG 원문: "Fixed the first turn after `/goal`, a `!` command or an MCP prompt starting without plan mode's instructions"
  (352) `/goal`, `!` 명령, MCP 프롬프트 다음 첫 턴이 plan mode 지시 없이 시작되던 문제가 수정되었습니다. (352)

### OpenTelemetry와 자동 메모리 (R011)

- CHANGELOG 원문: "Added `OTEL_LOG_TOOL_NAMES` to log MCP, skill and plugin names, without tool inputs, in OpenTelemetry's tool, `skill_activated` and `plugin_loaded` events"
  (352) `OTEL_LOG_TOOL_NAMES`로 도구·`skill_activated`·`plugin_loaded` 이벤트에 입력 없이 MCP·스킬·플러그인 이름을 남길 수 있습니다. (352) `.claude/skills/monitoring-setup/SKILL.md` 226행의 `OTEL_LOG_TOOL_DETAILS`(348)와는 다른 변수이며 스킬의 기본값은 바꾸지 않았습니다. (352)
- CHANGELOG 원문: "Fixed Claude still saving memories in a conversation resumed with auto-memory turned off by `CLAUDE_CODE_DISABLE_AUTO_MEMORY` or `--safe-mode`"
  (352) `CLAUDE_CODE_DISABLE_AUTO_MEMORY`나 `--safe-mode`로 자동 메모리를 끈 대화를 재개하면 메모리가 계속 저장되던 문제가 수정되었습니다. (352) 이 저장소의 에이전트 `memory:` 스코프 설정은 바꾸지 않습니다. (352)

### 기타 항목

- (352) 변경 내역 112건 중 이 절이 인용한 것은 위 24건입니다. (352) 나머지 88건에는 Linux·WSL에서 워크트리를 제거할 때 그 안에 마운트된 디스크·폴더의 파일이 지워지던 문제의 수정, `/mcp`의 승인 대기·거부된 `.mcp.json` 서버 표시, macOS·Linux 샌드박스에서 Node `fetch`·`https`의 `NODE_USE_ENV_PROXY=1` 재시도 안내, 실험적 `CLAUDE_CODE_ENABLE_XAA` 로그인 제거와 화면·입력, IDE·VS Code, 인증·계정, 공급자·게이트웨이 모델, 클라우드·웹, Remote Control, Claude Tag, 자체 호스팅 러너, Windows 항목 등이 포함됩니다. (352) 워크트리 제거 항목은 `.claude/skills/omcustom-auto-improve/SKILL.md` 84행의 `ExitWorktree(remove)` 경로와 접점이 있으나, 수정 대상이 Linux·WSL이고 접점이 곧 필수 변경은 아니므로 스킬 변경 근거로 보지 않습니다. (352) 이 절은 나머지 항목에서도 저장소 구현을 바꿀 근거를 확인하지 않았습니다. (352)

**Action items**: (352) 352 대응으로 추가 변경한 에이전트 정의, 규칙, 훅, 스킬, `CLAUDE.md`는 없습니다. (352) 같은 작업 트리의 R010 「Common Violations」 호스트 단계 위임 문장(#2089)과 herdr-delegate 스킬 변경(SKILL.md: #2089·#2083·#2102, 프롬프트 템플릿: #2089·#2102)은 이 CC 릴리스와 무관한 별도 작업입니다. (352) `CLAUDE_CONFIG_DIR` 설정 환경과 `claude -p` 빈 응답에 대한 판단은 릴리스 노트와 정적 대조에 한정되며 호스트 재현은 포함하지 않습니다. (352)

## v2.1.353 (2026-12-18)

> Issue: #2107 — Claude Code v2.1.353
> (353) 게시 시각은 `2026-12-18T20:34:55Z`이고, 이 절은 CHANGELOG의 변경 내역 137건과 독립 Codex 영향 조사를 기준으로 합니다. (353) 이 절의 판단은 릴리스 노트와 `release/v2.0.42` 브랜치 저장소의 정적 대조에 근거하며, 호스트 재현은 포함하지 않습니다. (353) 354가 되돌리거나 바꾼 항목은 해당 설명의 마지막 문장에 밝혔고, 현행 동작은 아래 v2.1.354 절의 「되돌림·회귀 짝」을 따릅니다. (354)

### 훅 (R006·R021)

- CHANGELOG 원문: "Fixed `SubagentStop` hooks being unable to block a subagent that reports through `SubagentHandback` (up to `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` times); `last_assistant_message` now holds that report"
  (353) `SubagentHandback`으로 보고하는 서브에이전트를 `SubagentStop` 훅이 `CLAUDE_CODE_STOP_HOOK_BLOCK_CAP` 횟수까지 차단할 수 있게 되었고, `last_assistant_message`에 그 보고가 담깁니다. (353) 이 저장소의 `SubagentStop` 훅 네 개(`.claude/settings.json` 336–359행)는 차단하지 않는 advisory이며, `last_assistant_message`를 읽는 것은 `.claude/hooks/scripts/task-outcome-recorder.sh`(66행, 93행)뿐입니다. (353) 이 훅은 오류 신호가 없으면 결과를 `success`로 기록하므로(117–118행) 보고 본문이 들어와도 작업 성공의 근거가 되지 않습니다. (353) 구조화 출력에 대한 부분은 354에서 변경되었습니다. (354)
- CHANGELOG 원문: "Fixed `FileChanged` hooks no longer firing for their `matcher` files after a Bash command ended in a folder outside the project"
  (353) Bash 명령이 프로젝트 밖 폴더에서 끝난 뒤 `FileChanged` 훅이 `matcher` 파일에 대해 발화하지 않던 문제가 수정되었습니다. (353) `b95cf76b` 기준(이 훅은 v2.0.51에서 제거) 이 저장소는 `CLAUDE.md`와 lock 파일을 `FileChanged`로 감시했으므로(`.claude/settings.json` 372–380행) 구버전에서는 그 조건 뒤 경고가 없었다는 사실을 변경이 없었다는 근거로 쓰지 않습니다. (353)
- CHANGELOG 원문: "Changed `disableAllHooks`, `disableSkillShellExecution` and `"skipWebFetchPreflight": false` in user settings to win over a project's `.claude/settings.json`, but not over `settings.local.json`"
  (353) 사용자 설정의 `disableAllHooks`, `disableSkillShellExecution`, `"skipWebFetchPreflight": false`는 프로젝트 `.claude/settings.json`보다 우선하지만 `settings.local.json`보다는 우선하지 않습니다. (353) 이 저장소의 `.claude/settings.json`에는 세 키가 없습니다. (353) 이 세 키에 한정된 변경이므로 R010 Self-Check 1의 `permissions.defaultMode` 우선순위(local > project > user)는 바꾸지 않습니다. (353)
- CHANGELOG 원문: "Changed `mcp_tool` hooks to block the action they guard in some cases when their server's connection or session is lost; set `"onFailure": "continue"` on the hook to let the action go ahead"
  (353) `mcp_tool` 훅은 서버의 연결이나 세션이 끊긴 일부 경우에 보호 대상 동작을 차단하며, `"onFailure": "continue"`를 설정하면 통과시킵니다. (353) 이 저장소의 `.claude/settings.json`에는 `mcp_tool` 훅이 없습니다. (353) 이 동작은 354에서 변경되었습니다. (354)

### `claude -p`와 SDK 결과

- CHANGELOG 원문: "Added `earlier_results` to `claude -p --output-format json`: the answers of earlier turns, when background work starts another turn"
  (353) 배경 작업이 새 턴을 시작하면 `claude -p --output-format json` 출력의 `earlier_results`에 앞선 턴의 답이 담깁니다. (353) 이 저장소가 `claude -p`를 호출하는 `packages/serve/src/lib/server/claude-cli.ts`(40·86·117·174행)와 `.claude/hooks/scripts/playwright-compress.sh`(54행)는 이 출력 형식을 지정하지 않으므로 바꾸지 않습니다(`claude-cli.ts`는 v2.0.55에서 web UI와 함께 제거되었습니다). (353)
- CHANGELOG 원문: "Fixed `claude -p` and the SDK returning an empty result when a reply switched to a fallback model partway through"
  (353) 응답 도중 대체 모델로 바뀐 경우 `claude -p`와 SDK가 빈 결과를 돌려주던 문제가 수정되었습니다. (353) 위 두 호출부는 텍스트 결과를 쓰므로 구버전에서는 이 조건의 빈 결과를 정상 답으로 읽지 않습니다. (353)
- CHANGELOG 원문: "Fixed `structured_output` missing from `claude -p --output-format json --json-schema` when background work or another session's message started a later turn"
  (353) 배경 작업이나 다른 세션의 메시지가 뒤 턴을 시작했을 때 `claude -p --output-format json --json-schema` 결과에서 `structured_output`이 빠지던 문제가 수정되었습니다. (353) `.claude`, `.github`, `packages`, `src`, `scripts`의 코드·설정에서 `--json-schema`를 쓰는 호출부는 찾지 못했습니다. (353)

### 서브에이전트와 배경 작업 (R009·R010·R018·R020)

- CHANGELOG 원문: "Fixed subagents starting in an empty folder after the folder Claude Code was started in is renamed or removed (regression in 2.1.348)"
  (353) Claude Code를 시작한 폴더의 이름이 바뀌거나 삭제된 뒤 서브에이전트가 빈 폴더에서 시작하던 2.1.348 회귀가 수정되었습니다. (353) 348–352에서 이 조건의 "파일이 없다"는 서브에이전트 보고는 실제 경로를 확인한 뒤 판정합니다. (353)
- CHANGELOG 원문: "Fixed Claude missing finished background commands and agent results when you stop background agents with Ctrl+X Ctrl+K"
  (353) Ctrl+X Ctrl+K로 배경 에이전트를 멈출 때 이미 끝난 배경 명령과 에이전트 결과를 Claude가 놓치던 문제가 수정되었습니다. (353) 정지 뒤에는 R020에 따라 산출물을 직접 확인합니다. (353)
- CHANGELOG 원문: "Fixed Claude being told you refused every queued tool call when you said No to one, and, in the desktop app and VS Code, that you refused a running call when you denied another"
  (353) 대기 중인 도구 호출 하나에 No로 답하면 모든 대기 호출을 거부했다고 Claude에 전달되던 문제가 수정되었습니다. (353) 데스크톱 앱과 VS Code에서는 다른 호출을 거부했을 때 실행 중인 호출까지 거부했다고 전달되던 문제도 함께 수정되었습니다. (353)
- CHANGELOG 원문: "Agent teams: Fixed `TaskUpdate` not warning when an agent claims a task that is still blocked (anthropics/claude-code#101029)"
  (353) Agent Teams에서 아직 차단된 작업을 에이전트가 맡을 때 `TaskUpdate`가 경고하지 않던 문제가 수정되었습니다. (353) 현행 환경에서 R018은 비활성이므로 기록만 합니다. (353)
- CHANGELOG 원문: "Fixed a queued message, a background task's report or an active `/goal` restarting work you had stopped, on Bedrock, Vertex and Foundry, or with telemetry off"
  (353) Bedrock·Vertex·Foundry 또는 텔레메트리를 끈 환경에서 대기 메시지, 배경 작업 보고, 활성 `/goal`이 사용자가 멈춘 작업을 다시 시작하던 문제가 수정되었습니다. (353) `/fsd`는 `/goal` 표현을 담고 있으므로(`.claude/skills/fsd/SKILL.md` 16행) 구버전의 해당 환경에서는 중지 뒤 상태를 확인합니다. (353)

### worktree와 메모리 (R011)

- CHANGELOG 원문: "Fixed a subagent with `memory` and `isolation: worktree` leaving an empty memory folder in the parent session's directory (anthropics/claude-code#103308)"
  (353) `memory`와 `isolation: worktree`를 함께 쓰는 서브에이전트가 부모 세션 디렉터리에 빈 메모리 폴더를 남기던 문제가 수정되었습니다. (353) 이 저장소의 에이전트 중 `isolation`을 선언한 것은 `isolation: sandbox`인 `sec-codeql-expert`(8행)뿐이므로 이 조합에 해당하는 에이전트는 없습니다. (353)
- CHANGELOG 원문: "Fixed background sessions being unable to edit files in a git repository with no commits; they now edit the folder directly until the first commit"
  (353) 커밋이 없는 git 저장소에서 배경 세션이 파일을 편집하지 못하던 문제가 수정되어, 첫 커밋 전까지는 폴더를 직접 편집합니다. (353) 새 저장소의 배경 세션은 첫 커밋 전에는 worktree로 격리된다고 가정하지 않습니다. (353)
- CHANGELOG 원문: "Fixed `claude purge` deleting memory and other files shared with a similarly named project (it now leaves and lists them), and skipping some subfolders' sessions"
  (353) `claude purge`가 이름이 비슷한 프로젝트와 공유하는 메모리 등의 파일을 지우던 문제와 일부 하위 폴더의 세션을 건너뛰던 문제가 수정되었습니다. (353) 이제 공유 파일은 남기고 목록으로 보여 줍니다. (353)

### 권한과 auto mode (R001·R002)

- CHANGELOG 원문: "Fixed `find` commands in the Bash tool that use both `-prune` and `-delete` deleting files in the pruned folder (macOS and Linux); such commands are now refused"
  (353) macOS·Linux의 Bash 도구에서 `-prune`과 `-delete`를 함께 쓴 `find` 명령이 제외하려던 폴더의 파일까지 지우던 문제가 수정되어, 이런 명령은 이제 거부됩니다. (353) `.claude`, `.github`, `packages`, `src`, `scripts`에서 `-prune` 뒤에 `-delete`를 같은 줄에 쓴 명령은 찾지 못했습니다. (353)
- CHANGELOG 원문: "Improved the prompt after auto mode blocks a command: it shows Claude's description of the command, and comes up only when auto mode gives a reason for the block"
  (353) auto mode가 명령을 차단한 뒤의 질문은 Claude의 명령 설명을 보여 주며, auto mode가 차단 이유를 제시할 때만 나타납니다. (353) 질문이 뜨지 않았다는 사실을 차단이 없었다는 근거로 쓰지 않습니다. (353)
- CHANGELOG 원문: "Changed auto mode to show Claude the block rules from your settings (`permissions.deny`, `autoMode.soft_deny`, `autoMode.hard_deny`), on every provider, so it runs into them less often"
  (353) auto mode는 모든 공급자에서 설정의 차단 규칙(`permissions.deny`, `autoMode.soft_deny`, `autoMode.hard_deny`)을 Claude에게 보여 줍니다. (353) 이 저장소의 `.claude/settings.json`에는 `permissions.deny`와 `autoMode`가 없습니다. (353)
- CHANGELOG 원문: "Changed MCP sign-ins from a link that Claude gives you: after you finish in your browser, Claude Code asks you to confirm, with No selected; sessions that can't ask are sent to `/mcp`"
  (353) Claude가 준 링크로 MCP에 로그인하면 브라우저에서 마친 뒤 Claude Code가 No가 선택된 상태로 확인을 묻고, 질문할 수 없는 세션은 `/mcp`로 안내합니다. (353) 두 번째 질문은 354에서 없어졌습니다. (354)

### 컨텍스트·압축 (R013)

- CHANGELOG 원문: "Fixed idle compaction repeating after every pause, while freeing almost nothing, in sessions with many tools or large instruction files"
  (353) 도구가 많거나 지시 파일이 큰 세션에서 유휴 압축이 멈출 때마다 반복되면서 거의 아무것도 비우지 못하던 문제가 수정되었습니다. (353) 이 저장소는 상시 로드 규칙이 15개이지만 이 조건에 해당했는지는 측정하지 않았습니다. (353)
- CHANGELOG 원문: "Improved auto-compact on Bedrock, Vertex and Foundry, and with telemetry off: it no longer starts too late with code or non-English text, and Claude reads messages sent during it right after"
  (353) Bedrock·Vertex·Foundry와 텔레메트리를 끈 환경에서 자동 압축이 코드나 비영어 텍스트에 대해 너무 늦게 시작하지 않고, 압축 중 보낸 메시지를 직후에 읽습니다. (353) R013의 작업 유형별 임계값은 바꾸지 않습니다. (353)

### 도구 동작과 검증 (R017·R020)

- CHANGELOG 원문: "Fixed tool calls that Claude put after a short `sleep` or Playwright's `browser_wait_for` running before the wait ended, which could show Claude a stale page or file"
  (353) 짧은 `sleep`이나 Playwright의 `browser_wait_for` 뒤에 둔 도구 호출이 대기가 끝나기 전에 실행되어 Claude가 오래된 페이지나 파일을 볼 수 있던 문제가 수정되었습니다. (353) 구버전에서 이런 대기 직후 읽은 결과로 완료를 판정했다면 다시 읽습니다. (353)
- CHANGELOG 원문: "Fixed Grep and Glob answering "No files found" when the session's folder, or a network or WSL folder given as `path`, doesn't exist"
  (353) 세션 폴더가 없거나 `path`로 준 네트워크·WSL 폴더가 없을 때 Grep과 Glob이 "No files found"로 답하던 문제가 수정되었습니다. (353) 구버전에서 이 조건의 0건은 부재의 증거로 쓰지 않습니다. (353)
- CHANGELOG 원문: "Changed web fetches to show as a single tool call, without a subagent row under the prompt or a separate "Message from @web-fetch" line"
  (353) 웹 가져오기가 서브에이전트 행이나 별도의 "Message from @web-fetch" 줄 없이 도구 호출 하나로 표시됩니다. (353) 화면 표시의 변경이며 `/research`의 출처 태깅 절차(`.claude/skills/research/SKILL.md` 205행)는 그대로입니다. (353)
- CHANGELOG 원문: "Fixed `claude plugin validate --strict` passing a `commands`, `outputStyles` or `workflows` file in `plugin.json` that never loads because of its extension (anthropics/claude-code#114158)"
  (353) `plugin.json`의 `commands`, `outputStyles`, `workflows` 파일이 확장자 때문에 로드되지 않는데도 `claude plugin validate --strict`가 통과시키던 문제가 수정되었습니다. (353) R017이 요구하는 `claude plugin validate`는 스킬 frontmatter 파싱 게이트이므로 절차를 바꾸지 않습니다. (353)

### 자체 호스팅 러너

- CHANGELOG 원문: "Self-hosted runner: Changed (breaking) git reads without workspace trust to fail on a split index, which `git update-index --no-split-index` undoes, and to refuse to search submodules"
  (353) 자체 호스팅 러너에서 워크스페이스 신뢰가 없으면 split index의 git 읽기가 실패하고 서브모듈 검색을 거부합니다. (353) `git update-index --no-split-index`로 split index를 해제할 수 있습니다. (353) 이 중 git 읽기 실패는 354에서 변경되었습니다. (354)

### 기타 항목

- (353) 변경 내역 137건 중 이 절이 인용한 것은 위 26건입니다. (353) 나머지 111건에는 MCP 서버 스킬의 정식 제공, HTTP MCP 서버 재연결과 중복 호출 수정, `/rewind` 복원 수정, 샌드박스 네트워크 질문의 표시와 규칙 삭제 반영, 관리형 `sandbox` 값 오류의 macOS 회귀(2.1.352) 수정, `ANTHROPIC_AUTH_TOKEN`과 사용자 지정 `ANTHROPIC_BASE_URL`을 함께 쓸 때의 `x-api-key` 변경, 화면·입력, 접근성, 플러그인, 인증·계정, VS Code, 웹, Remote Control, Code Review, Windows 항목 등이 포함됩니다. (353) 이 절은 이 항목들에서 저장소 구현을 바꿀 근거를 확인하지 않았습니다. (353)

**Action items**: (353) 353 대응으로 변경한 에이전트 정의, 훅, 스킬, `CLAUDE.md`는 없습니다. (353) R006의 훅 이벤트 참조표(HTML 주석)에서 세 행을 이 저장소의 훅 스크립트와 테스트에 기록된 입력 필드에 맞게 고쳤습니다. (353) `SubagentStop`은 `model`·`result`를 빼고 `agent_id`·`last_assistant_message`(선택)를 적었고, `PostToolUse`는 `tool`·`tool_output`을 `tool_name`·`tool_response`로, `PreToolUse`는 `tool`을 `tool_name`으로 바꿨습니다. (353) 이는 353이 만든 차이가 아니라 이전부터 있던 불일치입니다. (353) 호스트 재현은 하지 않았습니다. (353)

## v2.1.354 (2026-12-21)

> Issue: #2122 — Claude Code v2.1.354
> (354) GitHub Release 게시 시각은 `2026-12-21T19:35:06Z`이고, 이 절은 CHANGELOG의 변경 내역 160건과 독립 Codex 영향 조사를 기준으로 합니다. (354) 작성 시점에는 대응 이슈가 없었고, 이후 #2122가 생성되었습니다. (354) 이 절의 판단은 릴리스 노트와 `release/v2.0.42` 브랜치 저장소의 정적 대조에 근거하며, 호스트 재현은 포함하지 않습니다. (354)

### Opus 5.6·Sonnet 5.6과 모델 선택 (R006)

(354) Enterprise, Bedrock Mantle, EU·일본·호주의 Bedrock, Claude apps gateway, Microsoft Foundry, 데이터 보존에 관한 제한과 5.5로 되돌리는 방법은 `guides/multi-model-routing/README.md`의 "Claude 5.6 Availability and Rollback"에 있으므로 여기서 반복하지 않습니다. (354) 그 절에 없는 두 제한(`CLAUDE_CODE_EXTRA_BODY`의 thinking 값, 할당량 부재)은 아래에 적습니다. (354)

- CHANGELOG 원문: "Added Claude Opus 5.6 (`claude-opus-5-6`), now the default Opus model on most plans and providers — 1M context, $4/$20 per Mtok"
  (354) Claude Opus 5.6(`claude-opus-5-6`)이 추가되어 대부분의 요금제와 공급자에서 기본 Opus 모델이 되었습니다. (354) 컨텍스트는 1M, 가격은 Mtok당 $4/$20입니다. (354)
- CHANGELOG 원문: "Added Claude Sonnet 5.6 (`claude-sonnet-5-6`), now the default Sonnet model on most plans and providers — 1M context, $2/$10 per Mtok"
  (354) Claude Sonnet 5.6(`claude-sonnet-5-6`)이 추가되어 대부분의 요금제와 공급자에서 기본 Sonnet 모델이 되었습니다. (354) 컨텍스트는 1M, 가격은 Mtok당 $2/$10입니다. (354)
- CHANGELOG 원문: "Changed Opus 5.5 and Sonnet 5.5 picks saved to your account to move to 5.6 (on Enterprise, once an admin allows it); model IDs in settings stay. To go back, use `/model claude-opus-5-5`"
  (354) 계정에 저장한 Opus 5.5·Sonnet 5.5 선택은 5.6으로 옮겨지고(Enterprise는 관리자가 허용한 뒤), 설정에 적은 모델 ID는 그대로입니다. (354) Opus를 되돌리려면 `/model claude-opus-5-5`를 씁니다. (354) 이 저장소의 에이전트 49개 중 Sonnet·Opus를 쓰는 46개는 frontmatter에 전체 ID를 적으므로 자동 이전에 기대지 않고 핀을 직접 바꿨습니다. (354)
- CHANGELOG 원문: "Changed effort to start at medium on Opus 5.6 and Sonnet 5.6: a level or auto-compact window you saved for Opus 5.5 or Sonnet 5.5 doesn't carry over. Set it again with `/effort` or `/autocompact`"
  (354) Opus 5.6과 Sonnet 5.6의 effort는 medium에서 시작하고, Opus 5.5·Sonnet 5.5용으로 저장한 effort나 자동 압축 창은 이어지지 않으므로 `/effort`나 `/autocompact`로 다시 설정합니다. (354) 이 저장소의 에이전트 49개는 모두 frontmatter에 `effort`를 선언합니다. (354) 선언한 값이 5.6에서 어떻게 적용되는지는 원문에 없고 측정하지 않았습니다. (354)
- CHANGELOG 원문: "Changed (breaking) `sonnet`: Sonnet 5.6 gives an error if `CLAUDE_CODE_EXTRA_BODY` sets thinking to `disabled` or `between_tools`; drop that setting, or pin Sonnet 5.5, which accepts `between_tools`"
  (354) `CLAUDE_CODE_EXTRA_BODY`가 thinking을 `disabled`나 `between_tools`로 설정하면 Sonnet 5.6은 오류를 냅니다(breaking). (354) 그 설정을 빼거나 `between_tools`를 받는 Sonnet 5.5로 고정합니다. (354) 이 저장소의 설정·코드에서 `CLAUDE_CODE_EXTRA_BODY`는 찾지 못했지만, 사용자 환경에 이 값이 있으면 Sonnet 5.6으로 고정한 에이전트 41개가 영향을 받을 수 있습니다. (354)
- CHANGELOG 원문: "Changed Opus and Sonnet to 5.6 on Google Cloud's Agent Platform and most Bedrock regions. With no quota, requests fail or hang: set `ANTHROPIC_DEFAULT_OPUS_MODEL` and `ANTHROPIC_DEFAULT_SONNET_MODEL`"
  (354) Google Cloud의 Agent Platform과 대부분의 Bedrock 리전에서 Opus와 Sonnet이 5.6으로 바뀌었고, 할당량이 없으면 요청이 실패하거나 멈춥니다. (354) 원문의 대처는 `ANTHROPIC_DEFAULT_OPUS_MODEL`과 `ANTHROPIC_DEFAULT_SONNET_MODEL` 설정이며, 자체 호스팅 러너 밖에서 이 변수가 전체 ID로 고정한 에이전트에도 적용되는지는 원문에 없습니다. (354)
- CHANGELOG 원문: "Self-hosted runner: Those two variables don't cover a session sent `claude-opus-5-6` by name. If your gateway lacks it, add it, or set `"fallbackModel": ["claude-opus-5-5"]` in the runner's settings"
  (354) 자체 호스팅 러너에서 `ANTHROPIC_DEFAULT_OPUS_MODEL`과 `ANTHROPIC_DEFAULT_SONNET_MODEL`은 `claude-opus-5-6`을 이름으로 지정해 보낸 세션에는 적용되지 않습니다. (354) 게이트웨이에 이 모델이 없으면 추가하거나 러너 설정에 `"fallbackModel": ["claude-opus-5-5"]`를 둡니다. (354) 원문은 자체 호스팅 러너의 세션만 말하므로 다른 환경이나 서브에이전트의 frontmatter 핀으로 넓혀 읽지 않습니다. (354)
- CHANGELOG 원문: "Changed `sonnet` and `opusplan` to Sonnet 5.6 in most Bedrock regions (was 4.5) and on Claude Platform on AWS (was 4.6), which turns the to-do list off; `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` keeps it"
  (354) `sonnet`과 `opusplan`은 대부분의 Bedrock 리전(이전 4.5)과 Claude Platform on AWS(이전 4.6)에서 Sonnet 5.6이 되며, 이에 따라 할 일 목록이 꺼집니다. (354) `CLAUDE_CODE_ENABLE_TODO_TOOLS=1`로 유지할 수 있지만 R002 「Todo/Task 도구 기본 제거」는 이 설정을 전제하지 않으므로 규칙은 그대로입니다. (354)
- CHANGELOG 원문: "Changed terminal and VS Code sessions moved to Sonnet 5.6 on Amazon Bedrock to start in auto mode if no mode is set; set `disableAutoMode` to `"disable"` to stop it"
  (354) Amazon Bedrock에서 Sonnet 5.6으로 옮겨진 터미널·VS Code 세션은 모드가 설정되어 있지 않으면 auto mode로 시작하며, `disableAutoMode`를 `"disable"`로 설정하면 막을 수 있습니다. (354) R010 Self-Check 1의 유효 모드 실측은 그대로 필요합니다. (354)
- CHANGELOG 원문: "Changed `enforceAvailableModels` to keep the previous default model when the list allows it but not the new one, instead of taking the first entry"
  (354) `enforceAvailableModels`는 허용 목록이 새 기본 모델은 허용하지 않고 이전 기본 모델은 허용할 때, 목록의 첫 항목이 아니라 이전 기본 모델을 유지합니다. (354) 첫 허용 모델로 돌아간다고만 적었던 R006의 v2.1.175 노트(HTML 주석)에 이 예외를 추가했습니다. (354)

### fast mode (R006)

- CHANGELOG 원문: "Changed new sessions with fast mode on, in the terminal and VS Code, to stay on Opus 5.5 where Opus 5.6 can't run fast; pick Opus 5.6 in the model menu to switch"
  (354) 터미널과 VS Code에서 fast mode를 켠 새 세션은 Opus 5.6을 빠르게 실행할 수 없는 곳에서는 Opus 5.5에 머물며, 모델 메뉴에서 Opus 5.6을 골라 바꿀 수 있습니다. (354)
- CHANGELOG 원문: "Changed `/fast` in the terminal on Google Cloud's Agent Platform to switch to Opus 5.6 where it can run fast"
  (354) Google Cloud의 Agent Platform에서 터미널의 `/fast`는 Opus 5.6을 빠르게 실행할 수 있는 곳이면 Opus 5.6으로 전환합니다. (354)
- CHANGELOG 원문: "Changed `"fastMode": true` in `--settings`, which Opus 5.5 ignored on Google Cloud's Agent Platform, to run Opus 5.6 fast there at double the price (`global`, `us` and `eu` regions; no notice in `-p`)"
  (354) Google Cloud의 Agent Platform에서 Opus 5.5가 무시하던 `--settings`의 `"fastMode": true`는 이제 `global`·`us`·`eu` 리전에서 Opus 5.6을 두 배 가격으로 빠르게 실행하며, `-p`에서는 알림이 없습니다. (354) 위 세 항목 때문에 fast mode가 모델을 바꾸지 않는다고 단정한 `guides/multi-model-routing/README.md` 「Fast Mode Interaction」과 R006 「Fast Mode」를 고쳤습니다. (354) 이 저장소의 `.claude/settings.json`에는 `fastMode`가 없습니다. (354)
- CHANGELOG 원문: "Fixed fast mode staying on for the rest of the turn and in subagents after it was switched off"
  (354) fast mode를 끈 뒤에도 그 턴의 나머지와 서브에이전트에서 켜져 있던 문제가 수정되었습니다. (354)

### 훅 (R006·R021)

- CHANGELOG 원문: "Changed managed `PostToolUse` hooks: a failed tool call now stays an error when they rewrite its output, so they can't turn it into a success"
  (354) 관리형 `PostToolUse` 훅이 실패한 도구 호출의 출력을 다시 써도 그 호출은 오류로 남습니다. (354) 이 저장소에서 출력을 다시 쓰는 `.claude/hooks/scripts/playwright-compress.sh`(80–81행)는 프로젝트 설정의 훅이므로 원문이 말하는 관리형 훅이 아닙니다. (354)
- CHANGELOG 원문: "Fixed SessionStart, Setup, CwdChanged and FileChanged hooks being skipped when the config folder is read-only"
  (354) 설정 폴더가 읽기 전용일 때 SessionStart, Setup, CwdChanged, FileChanged 훅이 건너뛰어지던 문제가 수정되었습니다. (354) `b95cf76b` 기준 이 저장소는 그중 `SessionStart`(195행), `CwdChanged`(360행), `FileChanged`(372행)를 `.claude/settings.json`에 배선했고(`CwdChanged`·`FileChanged` 훅은 v2.0.51에서 제거) 압축 뒤 규칙 재주입도 `SessionStart`에 의존합니다(R021). (354) 구버전을 읽기 전용 설정 폴더로 실행한 환경에서는 이 재주입을 전제하지 않습니다. (354)
- CHANGELOG 원문: "Fixed prompt hooks giving no verdict behind a gateway that doesn't serve the default model yet: they now also try the older model that the conversation falls back to"
  (354) 기본 모델을 아직 제공하지 않는 게이트웨이 뒤에서 prompt 훅이 판정을 내지 못하던 문제가 수정되어, 대화가 대체로 쓰는 이전 모델도 시도합니다. (354) `b95cf76b` 기준 이 저장소의 prompt 유형 훅은 `PostCompact` 하나였습니다(`.claude/settings.json` 444–448행). 이 이벤트에서는 prompt 훅이 실행되지 않아(2.1.358 실측) v2.0.51에서 제거했습니다. (354)

### 되돌림·회귀 짝 (v2.1.353 – v2.1.354)

(354) 현행 동작은 모두 354 쪽입니다. (354) 아래 여섯 항목 중 `mcp_tool` 훅의 재시도, MCP 로그인, split index는 바뀌기 전 동작을 적은 353 원문을 위 v2.1.353 절에 인용했습니다. (354) 나머지 셋은 직접 대응하는 353 항목이 없습니다: `SubagentStop`의 구조화 출력(353 원문은 `SubagentHandback` 보고만 말합니다), `mcp_tool` 훅의 건너뜀 수정, `--json-schema`의 콘텐츠 필터 회귀입니다. (354)

- CHANGELOG 원문: "Reverted letting `SubagentStop` hooks block structured output or read it in `last_assistant_message` (added in 2.1.353); use a `PreToolUse` hook on `StructuredOutput`"
  (354) `SubagentStop` 훅이 구조화 출력을 차단하거나 `last_assistant_message`에서 읽게 한 353의 변경이 되돌려졌고, 대신 `StructuredOutput`에 대한 `PreToolUse` 훅을 쓰라고 안내합니다. (354) 되돌림은 구조화 출력에 관한 것이며, 353이 추가한 `SubagentHandback` 보고의 차단·열람까지 철회한다는 문구는 없습니다. (354) 이 저장소의 `SubagentStop` 훅은 차단하지 않고 `StructuredOutput`을 다루는 훅도 없으므로 바꾸지 않습니다. (354)
- CHANGELOG 원문: "Changed `mcp_tool` hooks to retry, so they may run twice, instead of blocking when their server restarts or its connection keeps dropping; set `"onFailure": "block"` to block if the retry fails"
  (354) 서버가 재시작하거나 연결이 계속 끊길 때 `mcp_tool` 훅은 353처럼 차단하는 대신 재시도하므로 두 번 실행될 수 있고, 재시도까지 실패했을 때 차단하려면 `"onFailure": "block"`을 설정합니다. (354)
- CHANGELOG 원문: "Fixed `mcp_tool` hooks sometimes being skipped just after their MCP server's session expired, mainly in `claude -p` and the SDK, and staying off after a remote HTTPS server had refused connections; set `"onFailure": "block"` to block the action when the hook gives no answer"
  (354) MCP 서버 세션이 만료된 직후 `mcp_tool` 훅이 때때로 건너뛰어지던 문제(주로 `claude -p`와 SDK)와 원격 HTTPS 서버가 연결을 거부한 뒤 계속 꺼져 있던 문제가 수정되었습니다. (354) 훅이 답을 주지 않을 때 동작을 차단하려면 `"onFailure": "block"`을 설정합니다. (354) 이 저장소에는 `mcp_tool` 훅이 없지만, 도입한다면 두 번 실행되어도 안전한 도구만 쓰고 `onFailure`를 명시합니다. (354)
- CHANGELOG 원문: "Changed MCP sign-ins that Claude starts to finish from your browser again, without the second question in Claude Code that 2.1.353 added"
  (354) Claude가 시작한 MCP 로그인은 353이 추가한 Claude Code의 두 번째 질문 없이 다시 브라우저에서 끝납니다. (354)
- CHANGELOG 원문: "Fixed `claude -p --json-schema` and workflow agents with a schema reporting success when the content filter stopped the reply (regression in 2.1.353)"
  (354) 콘텐츠 필터가 응답을 멈췄을 때 `claude -p --json-schema`와 스키마를 쓰는 workflow 에이전트가 성공으로 보고하던 2.1.353 회귀가 수정되었습니다. (354) 353에는 대응하는 변경 항목이 없습니다. (354) 353에서 이 조합의 성공 보고는 결과 내용까지 확인합니다. (354)
- CHANGELOG 원문: "Self-hosted runner: Fixed `git status`, `git diff` and other git reads failing without workspace trust on a split index, unless `index.sparse` is in use too (regression in 2.1.353)"
  (354) 자체 호스팅 러너에서 워크스페이스 신뢰가 없을 때 split index의 `git status`·`git diff` 등 git 읽기가 실패하던 2.1.353 회귀가 수정되었으며, `index.sparse`도 함께 쓰는 경우는 제외됩니다. (354) 353의 서브모듈 검색 거부를 되돌렸다는 문구는 없습니다. (354)

### 서브에이전트와 worktree (R009·R010)

- CHANGELOG 원문: "Fixed subagents limited to Read, Grep and Glob receiving your recent messages in auto mode (regression in 2.1.347)"
  (354) auto mode에서 도구가 Read·Grep·Glob으로 제한된 서브에이전트가 사용자의 최근 메시지를 받던 2.1.347 회귀가 수정되었습니다. (354) 이 저장소에서는 `mgr-supplier`(`.claude/agents/mgr-supplier.md` 14–17행)가 이 도구 구성입니다. (354) 352의 안전 검사가 최근 메시지를 읽는 변경과는 다른 항목입니다. (354)
- CHANGELOG 원문: "Fixed a background subagent with its own worktree editing your main checkout if it had changed nothing yet and was resumed after a usage limit or its turn limit"
  (354) 자체 worktree를 가진 배경 서브에이전트가 아직 아무것도 바꾸지 않은 상태에서 사용 한도나 턴 한도 뒤 재개되면 메인 체크아웃을 편집하던 문제가 수정되었습니다. (354) 구버전에서 이렇게 재개한 뒤에는 메인 체크아웃의 `git status`를 확인합니다. (354)
- CHANGELOG 원문: "Fixed worktrees and branches of finished agents sometimes being left behind when several agents end at the same time"
  (354) 여러 에이전트가 동시에 끝날 때 끝난 에이전트의 worktree와 브랜치가 때때로 남던 문제가 수정되었습니다. (354) `guides/git-worktree-workflow/README.md` 98행의 자동 정리 설명은 구버전의 이 조건에서 보장되지 않습니다. (354)
- CHANGELOG 원문: "Improved subagents resumed after your plan's usage limit: they're now told that files may have changed, so they're less likely to overwrite edits you made during the wait"
  (354) 요금제 사용 한도 뒤 재개된 서브에이전트는 파일이 바뀌었을 수 있다는 안내를 받아, 대기 중 사용자가 한 편집을 덮어쓸 가능성이 줄었습니다. (354) 가능성을 줄이는 개선이므로 재개 뒤 변경 내용은 계속 직접 확인합니다. (354)
- CHANGELOG 원문: "Fixed Claude asking you to approve entering a worktree, then failing with "Cannot enter an existing worktree", in sessions that started outside a git repository"
  (354) git 저장소 밖에서 시작한 세션에서 worktree 진입 승인을 받은 뒤 "Cannot enter an existing worktree"로 실패하던 문제가 수정되었습니다. (354) `omcustom-auto-improve`는 `EnterWorktree` 실패 시 보고하고 끝내므로(`.claude/skills/omcustom-auto-improve/SKILL.md` 117행) 절차는 그대로입니다. (354)

### `claude -p`와 `/goal`·`/loop`

- CHANGELOG 원문: "Fixed `claude -p` sometimes exiting before a background subagent reported back, when its Monitor or background command ended or it got a message just as it finished"
  (354) 배경 서브에이전트의 Monitor나 배경 명령이 끝나거나 서브에이전트가 끝나는 순간 메시지를 받았을 때, 그 보고 전에 `claude -p`가 때때로 종료되던 문제가 수정되었습니다. (354) `/fsd`는 `claude -p` 무인 실행을 지원하므로(`.claude/skills/fsd/SKILL.md` 177행) 구버전에서는 종료 자체를 위임 완료로 읽지 않습니다. (354)
- CHANGELOG 원문: "Fixed `claude -p` exiting 1 with "No messages returned from query" when a usage-limit update arrived after the result (anthropics/claude-code#103253)"
  (354) 결과 뒤에 사용 한도 갱신이 도착하면 `claude -p`가 "No messages returned from query"와 함께 종료 코드 1로 끝나던 문제가 수정되었습니다. (354) 구버전에서 이 문구의 종료 코드 1은 결과가 이미 나왔는지 확인한 뒤 판정합니다. (354)
- CHANGELOG 원문: "Fixed `claude -p --json-schema` returning no structured output when `--agent` names an agent with a `tools` list"
  (354) `--agent`가 `tools` 목록이 있는 에이전트를 가리킬 때 `claude -p --json-schema`가 구조화 출력을 돌려주지 않던 문제가 수정되었습니다. (354)
- CHANGELOG 원문: "Fixed reminders and `/loop` running twice when a session is open in two windows: they now run once, in the window you last wrote in"
  (354) 세션을 두 창에서 열었을 때 알림과 `/loop`가 두 번 실행되던 문제가 수정되어, 마지막으로 입력한 창에서 한 번만 실행됩니다. (354)
- CHANGELOG 원문: "Fixed Claude sometimes starting again by itself while a `/goal` is active: within a minute after you press Esc, or at a check-in after a usage limit resets when you've turned off auto-continue"
  (354) `/goal`이 활성인 동안 Esc를 누른 뒤 1분 안에, 또는 자동 계속을 끈 상태에서 사용 한도가 초기화된 뒤의 점검 때 Claude가 때때로 스스로 다시 시작하던 문제가 수정되었습니다. (354)
- CHANGELOG 원문: "Improved `/goal`: it takes up to 8,000 characters, up from 4,000, Claude stops sooner once the goal is met, and it says when only a limit such as "or stop after 20 turns" ended the goal"
  (354) `/goal`은 최대 8,000자(이전 4,000자)를 받고, 목표를 이루면 더 빨리 멈추며, "or stop after 20 turns" 같은 한도만으로 끝났을 때 그 사실을 알립니다. (354) 한도로 끝난 것은 목표 달성이 아니며, `/fsd`의 `/goal` 표현(`.claude/skills/fsd/SKILL.md` 16행)은 바꾸지 않습니다. (354)

### 자동 메모리 (R011)

- CHANGELOG 원문: "Added a start-up warning and a `/status` line when auto memory's `MEMORY.md` is over its 200-line or 25KB load limit"
  (354) 자동 메모리의 `MEMORY.md`가 200줄 또는 25KB 로드 한도를 넘으면 시작 경고와 `/status` 줄이 표시됩니다. (354) 새로 생긴 것은 경고와 표시이며, 원문은 한도 자체가 이 버전에서 생겼다고 말하지 않습니다. (354) 200줄만 적었던 R011의 로드 문장과 `guides/middleware-patterns/README.md`의 표 한 칸에 자동 메모리의 25KB 한도를 추가했고, R011의 유지 목표와 예산도 200줄·25KB로 맞췄습니다. (354) 에이전트 `memory:` 스코프의 `MEMORY.md`에도 25KB 한도가 적용되는지는 측정하지 않았습니다. (354)

### 기타 항목

- (354) 변경 내역 160건 중 이 절이 인용한 것은 위 35건입니다. (354) 나머지 125건에는 위에서 가이드로 안내한 5.6 제한, Google Cloud Agent Platform의 5.6 리전 설정, 클라우드 공급자에서 스킬·명령의 모델 별칭 해석, Linux·macOS에서 홈 폴더 경로에 백슬래시가 있을 때 npm 업데이트가 실패하던 2.1.353 회귀 수정, `/code-review --base <branch>`의 2.1.349 회귀 수정, `sandbox.filesystem.ask` 추가, 상세 베타 추적의 `OTEL_LOG_ASSISTANT_RESPONSES=0` 동작 변경, `/usage` Stats 집계 수정, `/doctor prompt-audit`의 저장 메모리 검사와 화면·입력, 인증·계정, 커넥터 파일 전송, Remote Control, 자체 호스팅 러너, VS Code, Windows 항목 등이 포함됩니다. (354) 이 절은 이 항목들에서 저장소 구현을 바꿀 근거를 확인하지 않았습니다. (354)

**Action items**: (354) 354 대응으로 이 릴리스(`release/v2.0.42`)에서 바꾼 것은 다음과 같습니다. (354)

- (354) 에이전트 핀: 49개 중 46개를 5.6으로 옮겼습니다(Sonnet 41개, Opus 5개, templates 미러 포함). (354) 나머지 3개는 `haiku` 별칭이라 바꾸지 않았습니다. (354)
- (354) 코드의 모델 ID: `.github/scripts/validate-docs.ts`의 기본 모델과 `packages/serve`의 에이전트 생성기·생성 프롬프트·에이전트 화면에 5.6을 반영했습니다. (354)
- (354) 문서의 모델 ID: `mgr-creator`의 새 에이전트 기본값, R006의 Tier 2 목록, R013의 자동 압축 창 주석, `guides/multi-model-routing/README.md`, `guides/claude-code/`의 03·06·13·16번 문서와 이 문서의 도입부 및 R006 이전 서사 표를 갱신했습니다. (354)
- (354) 규칙 정정: R011의 `MEMORY.md` 한도, R006의 fast mode·기본 effort·`enforceAvailableModels` 설명을 고쳤습니다. (354)
- (354) 같은 릴리스의 herdr-delegate 변경(#2110, #2102)은 이 CC 릴리스와 무관한 별도 작업입니다. (354) 훅과 `CLAUDE.md`는 354 대응으로 바꾸지 않았습니다. (354)
- (354) 5.6 모델의 실제 가용성, 할당량, effort 적용은 호스트에서 재현하지 않았습니다. (354)

## v2.1.355–v2.1.357 (2026-12-22 – 2026-12-23)

> Issues: #2121 — Claude Code v2.1.355, #2124 — Claude Code v2.1.356, #2123 — Claude Code v2.1.357
> (355) 2.1.355의 GitHub Release 게시 시각은 `2026-12-22T05:55:45Z`, (356) 2.1.356은 `2026-12-22T18:45:18Z`, (357) 2.1.357은 `2026-12-23T03:05:04Z`입니다. (357)

- CHANGELOG 원문: "Bug fixes and reliability improvements"
  (355) 2.1.355, (356) 2.1.356, (357) 2.1.357의 Release 본문에 적힌 변경 항목은 각각 위 한 줄입니다(`gh api repos/anthropics/claude-code/releases/tags/v2.1.355 --jq .body`, 356·357도 같은 형식). (355)(356)(357) 구체적인 변경이 적혀 있지 않으므로 이 릴리즈들은 저장소에 필요한 조치가 없습니다. (355)(356)(357)

## v2.1.358 (2026-12-24)

> Issue: #2126 — Claude Code v2.1.358
> (358) GitHub Release 게시 시각은 `2026-12-24T03:55:01Z`입니다. (358)

- CHANGELOG 원문: "Windows: Improved auto mode to check an `rm` in Git Bash whose target isn't written out, such as `cd out && rm -rf *`, instead of asking or refusing"
  (358) Windows의 auto mode는 Git Bash에서 `cd out && rm -rf *`처럼 대상이 적혀 있지 않은 `rm`을 만나면 묻거나 거부하는 대신 검사하도록 개선되었습니다. (358) 원문이 Windows의 Git Bash에 한정하므로 다른 환경으로 넓혀 읽지 않으며, 이 릴리즈는 저장소에 필요한 조치가 없습니다. (358)

## 규칙 본문에서 이전한 버전 서사 (v2.0.26)

이 절은 v2.0.26에서 규칙 본문(세션에 자동 주입되는 파일)에서 빼낸 Claude Code 버전 서사를 규칙별로 보존한 것이며, 규칙에는 현행 규범만 남았습니다. 일부 버전 노트는 규칙 파일 안의 HTML 주석(DETAIL/ARCHIVED)에 그대로 남아 있으므로 이 절에 없는 노트가 있을 수 있습니다. 서사는 기록 시점의 관측이며, 그 안의 줄 번호 앵커(HEAD L...)는 기록 시점 기준(commit-pinned)입니다.

### R002 — MUST-permissions.md

### R002 「Todo/Task 도구 기본 제거」 측정 서사 (원문)

**실측 (2026-08-15) + CHANGELOG v2.1.277**: 이 저장소 실행 환경(`claude-opus-5[1m]`/`claude-sonnet-5`)의 실제 tools 배열 기준.

이 표(2026-08-15, `claude-opus-5[1m]`/`claude-sonnet-5`)는 2026-10-06 재측정 `claude-opus-5-5` 메인에서도 같았다 — haiku 팀원 1건은 `ToolSearch`로 `TaskCreate`/`TaskList`/`TaskUpdate`/`TaskGet`을 로드했고 sonnet-5-5 팀원 1건은 불가였으며, `TeamCreate`/`TeamDelete`는 측정한 셋 모두 불가였다(CC 2.1.289 실측).

`CLAUDE_CODE_ENABLE_TODO_TOOLS=1`은 환경 설정 사안이므로 규칙이 전제하지 않습니다. (R002 「Todo/Task 도구 기본 제거」)

### R002 ‡ 원문 상세

(CHANGELOG 2.1.117: "the `Glob` and `Grep` tools are replaced by embedded `bfs` and `ugrep` available through the Bash tool"; 2.1.162: "explicitly listing Grep/Glob now provides the dedicated search tools on native builds with embedded search"). 실측(CC 2.1.289, 2026-10-05): frontmatter `tools:`에 Grep/Glob을 명시한 `qa-writer`는 전용 `Grep`/`Glob`을 받았고(Bash 없음), 명시 목록이 없는 메인 세션에는 없었다 — frontmatter 명시가 `--tools` 명시와 같은 효과라는 일반화는 이 1건에 근거한 추정이다. (R002 ‡)

### R003 — SHOULD-interaction.md

### R003 버전 노트 (원문)

> **v2.1.237+**: CC 내장 "Concise" output style이 추가됐다(`/config` > Output style에서 선택) — 결과를 먼저 제시하고 preamble·narration을 생략하며 작업 철저성은 유지한다. 위 표의 프로젝트-정의 `concise` 스타일과 이름이 겹치지만 별개다 — 이 저장소는 `korean-engineer` 커스텀 output style을 상시 활성화하므로(세션 레벨), 내장 "Concise"를 별도로 선택하지 않는다. (R003 「Output Styles」)

> **v2.1.238+**: custom/project/plugin output style이 **세션 도중 default voice로 드리프트**하던 결함이 수정되었습니다. 이 저장소는 `korean-engineer` 커스텀 output style을 상시 활성화하므로 직접 해당합니다 — 세션이 길어지면 격식체(R000 합쇼체)가 조용히 기본 voice로 돌아갈 수 있었다는 뜻입니다. **회고적 함의**: 구버전에서는 세션 길이에 비례해 스타일 드리프트 위험이 있었으므로, 과거 세션에서 관측된 R000 합쇼체 이탈(feedback_honorific_register_drift 등)을 전부 모델의 규칙 위반으로만 귀속할 수 없습니다 — 일부 구간은 플랫폼 드리프트가 원인이었을 수 있습니다. **다만 이것을 면책으로 쓰지 않습니다**: R000 준수 의무는 그대로이며, 이는 과거 관측의 재해석 근거일 뿐 향후 이탈을 정당화하지 않습니다. (R003 「Session-Level Style Enforcement」)

> **v2.1.269+**: `/output-style [name]`이 output style을 목록 조회·전환할 수 있게 되었으며, Remote Control과 cloud/headless 세션에서도 동작합니다. 이 저장소의 `korean-engineer` 커스텀 스타일을 세션 도중 `/output-style korean-engineer`로 재선택·재확인할 수 있게 되어, 위 v2.1.238-era 드리프트에 대한 직접 구제 수단이 생겼습니다 — `-p`/cloud 실행에서는 스타일이 실제로 활성 상태인지를 기본값에 의존하지 않고 보장하는 방법이기도 합니다. 참고로 (271) `--resume`/`/teleport` 관련 결함 수정은 R011 소관이므로 여기서 중복 서술하지 않습니다. (R003 「Session-Level Style Enforcement」)

### R003 Session-Level Style Enforcement 레이어 표 (원문 요약)

R003=스타일 선택 기준(prompt-based, advisory), R013 Ecomode=컨텍스트 압박 시 concise 강제(dynamic), Output Styles=세션 전체 기본 어조/포맷(static). (R003 「Session-Level Style Enforcement」)

### R004 — SHOULD-error-handling.md

> **v2.1.246+**: 비대화형 세션(`-p`, SDK, 클라우드 세션)에서 서버 오류·연결 끊김·정체로 중간에 끊긴 응답을 이제 **자동으로 이어서 완료**한다 — 이전에는 오류로 종료됐다. `/fsd` 등 무인 자율 루프의 신뢰성에 직접 영향 — 구버전에서는 네트워크 일시 장애가 자율 루프 전체를 조기 종료시킬 수 있었다. 위 표의 "Retryable" 재시도 전략이 이제 이 경로에서는 플랫폼이 자동 수행하므로, 무인 루프 중단을 관측했을 때 "재시도 로직 부재"로 오진하기 전에 이 자동-이어짐 경계(오류 종류·세션 종류)를 먼저 확인한다.

> **v2.1.257+**: v2.1.246의 자동 이어감이 **서브에이전트**로 확장되어, 절전·연결 끊김·서버 오류로 mid-stream 절단된 서브에이전트 응답이 불완전 종료 대신 자동으로 이어집니다. 위 Retryable 재시도 전략이 서브에이전트 경로에서도 플랫폼이 수행하므로, 위임 에이전트의 중간 종료를 진단할 때 네트워크 절단 축은 후순위로 두고 R020 「maxTurns 절단 실증」의 turn 한도를 먼저 확인합니다(R020 해당 노트 cross-ref).

### R006 — MUST-agent-design.md

- Tier-2 table rows (R006 「Model Specification — 3 Tiers」):
  - `claude-haiku-4-5` Haiku, previous generation; fast, cheap tasks
  - `claude-haiku-5-5` Default Haiku model on the Anthropic API (v2.1.293+); 1M context
  - `claude-sonnet-5` Native 1M context; previous-generation Sonnet (v2.1.197+; on the Anthropic API, `claude-sonnet-5-5` replaced it as the default Sonnet model, v2.1.284+)
  - `claude-sonnet-5-5` Previous-generation Sonnet (default Sonnet model on the Anthropic API from v2.1.284 until Sonnet 5.6); 1M context, $2/$10 per Mtok, $0.10/Mtok cache reads in CC cost figures (v2.1.296; was $0.20)
  - `claude-sonnet-5-6` Default Sonnet model on most plans and providers (v2.1.354+); 1M context, $2/$10 per Mtok; effort starts at medium
  - `claude-opus-4-6` Opus, previous generation
  - `claude-opus-4-8` Opus, previous generation; supports xhigh effort
  - `claude-opus-5` Opus, previous generation (GA); native 1M context, fast mode at $10/$50 per Mtok
  - `claude-opus-5-5` Opus, previous generation (GA; default Opus model from v2.1.280 until Opus 5.6; still the default on Enterprise plans for now, per v2.1.354); 1M context, $4/$20 per Mtok, $0.20/Mtok cache reads
  - `claude-opus-5-6` Default Opus model on most plans and providers (v2.1.354+); 1M context, $4/$20 per Mtok; effort starts at medium
  - `claude-fable-5` Mythos-class; tier above Opus 4.8 at GA (access via CC v2.1.170+)
  - `claude-fable-5-1` Mythos-class; Fable 5.1, previous generation; 1M context
  - `claude-fable-5-2` Mythos-class; Fable 5.2, now the default Fable model (v2.1.321+); 1M context, $8/$40 per Mtok with $0.20/Mtok cache reads
- Full IDs ... Writing the full ID directly pins the agent regardless of future CC default changes. (R006 「Model Specification — 3 Tiers」)
- Key optional fields: `memory`, `effort`, `skills`, `soul`, `isolation`, `background`, `maxTurns`, `maxTokens`, `mcpServers`, `hooks`, `permissionMode`, `disallowedTools`, `limitations`, `domain`, `disableSkillShellExecution`, `experimental.cacheTtl` (v2.1.248+). Supported since CC v2.1.63+. See full optional frontmatter via Read tool. (R006 「Optional Frontmatter」)
- Settings-level 가용성/과부하 failover — per-agent `model:` frontmatter와는 별개이며 `model-escalation` 스킬을 보완합니다. (R006 「Fallback Models」; kept as DETAIL in the rule file)
- 33개 이벤트 타입, 4개 핸들러 타입(command/prompt/http/agent) 지원 — 전체 목록·트리거·데이터는 Read 도구로 확인. Agent frontmatter `hooks:`는 `--agent`로 실행되는 main-thread agent에서도 발화합니다(서브에이전트 한정 아님). (R006 「Hook Event Types」 / 「Main-Thread Agent Hooks (v2.1.116+)」)
- Memory: When enabled: first 200 lines of MEMORY.md loaded into system prompt. `soul: true` ... personality/style. (R006 「Memory Scopes」「Soul Identity」)
- Fast Mode: Activated via `/fast` or `fastMode` setting. See activation, effort interaction, and default effort change details via Read tool. (R006 「Fast Mode」)
- Skill Scope table: `core` Universal development tools (deployed Yes); `harness` Agent/skill/rule maintenance (Yes); `package` Package-specific (npm publish, etc.) (No). (R006 「Skill Scope」)
- Naming: Agent file `kebab-case.md` e.g. `fe-vercel-agent.md`; Skill dir `kebab-case/` e.g. `react-best-practices/`; Skill file UPPERCASE `SKILL.md`. (R006 「Naming」)

### R007 — MUST-agent-identification.md

- v1.1.58 session transcript measurement: of 22 responses, 3 had tool_use only with no text block, all of them turns right after a notification. (R007 「빈 응답 금지 (Empty-Response Prohibition)」, #1646)
- Origin: #1507 (long autonomous release loop: status-line bracket replaced the agent-id bracket). (R007 「Status-Line Bracket ≠ Agent Identification Header」)
- Origin: #1553 ②: in the 2026-07-30 session, 5 of 7 R007 header omissions started with a `★ Insight` block. (R007 「Insight/분석 블록 선행 ≠ 헤더 면제」)

### R008 — MUST-tool-identification.md

- Measured (1008 cases): the ratio of absent text blocks rose sharply from CC 2.1.251 onward; root cause `[가설]` unconfirmed. (R008 「announce와 헤더는 narration이 아니라 visible text 블록으로」)

### R010 — MUST-orchestrator-coordination.md

From R010 「Universal bypassPermissions」 (verbatim):

| CC version | Per-call `mode: "bypassPermissions"` |
|------------|---------------------------------------|
| < 2.1.212 (min supported 2.1.121) | **Required** — the Agent tool's default `acceptEdits` overrides frontmatter `permissionMode` and causes prompts during unattended runs |
| ≥ 2.1.212 | Ignored — 2.1.212 CHANGELOG (#1497): "Deprecated the Task tool's `mode` parameter (now ignored); subagents inherit the parent session's permission mode by default". The frontmatter override comes from the Agent tool schema observed on CC 2.1.289 (`claude --version`), not from the 2.1.212 entry: "Deprecated; ignored. Subagents inherit the parent session's permission mode; agent-definition frontmatter may override it." The docs (sub-agents "Permission modes", 2026-12-31) limit this: frontmatter `permissionMode` is used only when the main conversation is in `default` or `dontAsk`; in `bypassPermissions`, `acceptEdits`, `auto` and `plan` the parent mode wins; and `bypassPermissions` in an agent never raises the mode (that exception requires v2.1.267+). |

Keep passing `mode` on every Agent call for compatibility (harmless on 2.1.212+), but never treat its presence as evidence of unattended execution. On 2.1.212+ the inherited parent mode comes from the `permissions.defaultMode` settings (managed, local, project, user) or a launch flag such as `--permission-mode`. Since 2.1.257 the `bypassPermissions` value is narrower: project (`.claude/settings.json`) and local (`.claude/settings.local.json`) `defaultMode: "bypassPermissions"` is ignored, like `"auto"` (2.1.257 CHANGELOG), and an ignored project/local `bypassPermissions` is dropped, so that scope resolves to `default` and overrides a non-bypass user value (user `plan`/`auto`/`acceptEdits` → `default`), whereas with user `bypassPermissions` the result stays `bypassPermissions` (no ignore WARN observed); other values there (measured: `default`, `acceptEdits`; `auto` is ignored per the same CHANGELOG entry, unmeasured `[가설]`; `plan`/`dontAsk` unmeasured) still apply and override the user value, with precedence local > project > user (a project `"default"` overrides a user `auto`/`bypassPermissions`; an absent key leaves the user value in effect) — measured via `claude -p` init `permissionMode` (#1828 comments 5997497206 (E1–E8) / 5998595610 (C0–C9), CC 2.1.289, 2026-10-06). `[가설]` (unobserved): interactive TTY sessions (the 2026-09-02 DETAIL record below, user=auto + project·local=bypass → "auto mode is active", is not reconciled with the `-p` result; a launch flag such as an alias's `--enable-auto-mode` is only a hypothesis), whether `default` actually prompts, managed policy/`--settings` scopes, other CC versions, subagent inheritance. Bypass can still be granted elsewhere, e.g. user or managed settings, `--permission-mode`, or `--dangerously-skip-permissions` (`claude --help` on 2.1.289: "Bypass all permission checks.") (#1644).

From R010 「Self-Check (MUST)」 item 1 (verbatim):

1. **유효 permission mode 실측** — CC ≥ 2.1.212: 부모 모드는 `permissions.defaultMode`(managed·local·
   project·user 범위)와 실행 플래그(`--permission-mode` 등)가 정한다. 2.1.257+에서 무시되는 것은
   project/local의 `bypassPermissions` 값(CHANGELOG상 `auto`도, 미측정 `[가설]`)이며 그 범위의 다른 값(예: 사용자가 project에 둔 `"default"`)은
   여전히 원천이다(위 문단). 세 파일을 함께 실측한다 —
   `jq -r '.permissions.defaultMode // "unset"' ~/.claude/settings.json .claude/settings.json .claude/settings.local.json`
   (출력 순서 user·project·local) — managed 설정과 실행 플래그도 원천이므로 별도로 확인한다. 범위 간
   우선순위는 local > project > user이며 project의 `"default"`는 user의 `auto`/`bypassPermissions`를 덮는다
   (#1828 comments 5997497206 (E1–E8) / 5998595610 (C0–C9), CC 2.1.289, 2026-10-06, `claude -p` init `permissionMode` 실측). 키가 없으면 user 값이 유지되고,
   project/local `bypassPermissions`는 무시되어 그 범위는 `default`로 귀결되고 bypass가 아닌 user 값
   (`plan`/`auto`/`acceptEdits`)을 덮는다; user가 `bypassPermissions`이면 결과는 `bypassPermissions`다.
   TTY 세션(2026-09-02 DETAIL 기록과 미조정)·`default`의 실제 프롬프트 여부·managed/`--settings`·다른 버전·
   서브에이전트 상속은 `[가설]` — 미관측.
   대상 에이전트 frontmatter `permissionMode`는 부모 모드가 `default`·`dontAsk`일 때만 적용되고 `bypassPermissions`로 올리지는
   못한다(공식 문서 2026-12-31). 이전 판은 "부모 모드를 덮어쓸 수 있다"고 적었다 — 근거는 CHANGELOG 항목이 아니라
   CC 2.1.289에서 관측한 Agent tool 스키마("agent-definition frontmatter may override it")다. 이 구간에서
   per-call `mode` 값은 무인 실행의 증거가 아니다(R020 "actual outcome ≠ attempt").
   CC < 2.1.212: per-call `mode`가 서브에이전트 모드를 정한다 — 생략하면 기본값 `acceptEdits`가
   frontmatter `permissionMode`를 덮어쓴다(위 버전 표). 어느 구간이든 유효 모드가
   bypassPermissions 가 아니면 프롬프트 발생을 전제로 계획한다.

From R010 「Universal bypassPermissions」, its former Common Violation subsection, now kept only in the DETAIL comment 「Common Violation original wording」 (verbatim):

```
❌ WRONG (CC < 2.1.212): Agent call without mode → acceptEdits default, prompts mid-run
❌ WRONG (CC ≥ 2.1.212): Prompt appears → assume a missing mode is the cause
✓ CORRECT: Always pass mode, and diagnose 2.1.212+ prompts via the parent's effective mode
   and the agent's frontmatter permissionMode
```

From R010 「Background Agent Permission Mode (`/bg` flow)」 (verbatim):

Background agents (`/bg`, `←←`) keep the current session's permission mode (v2.1.141+); Agent tool calls still follow the CC-version table at the top of 「Universal bypassPermissions」 (per-call `mode` required below 2.1.212, ignored from 2.1.212).

From R010 「Known Limitations (Active Cache)」 row 2, Limitation cell (verbatim):

No Bash, so every search path is the dedicated `Grep`/`Glob` listed in their `tools:` (`sys-naggy` lists `Grep` only). Measured 2026-10-05 on CC 2.1.289: a spawned `qa-writer` received `Read`, `Write`, `Edit`, `Grep`, `Glob` — consistent with 2.1.162 ("explicitly listing Grep/Glob now provides the dedicated search tools on native builds with embedded search"); the main session, which has no explicit list, lacks them (2.1.117). The other five were not spawned to measure

From the former R010 section on sensitive path handling (pre-CC v2.1.121), now folded into 「Universal bypassPermissions」 and kept only in the DETAIL comment 「Sensitive Path Handling (Historical: pre-CC v2.1.121) original wording」 (verbatim):

Current CC versions (>=2.1.121): direct Write/Edit/Bash on `.claude/**` paths are permitted when the effective permission mode is `bypassPermissions`. The `/tmp/*.sh` script wrapping pattern previously required is no longer necessary. Catastrophic operations (e.g., `rm -rf /`) remain blocked by independent safety guards.

### R012 — SHOULD-hud-statusline.md

- > **v2.1.260+**: 상태줄의 `prompt_cache` 필드(및 `/cost`)가 이제 prompt-cache miss의 **가능성 있는 원인**을 함께 보여줍니다 — 예: 도구 정의나 시스템 프롬프트가 변경됨, TTL을 넘겨 유휴 상태였음. `.claude/statusline.sh`를 확장해 캐시 상태를 노출하려면 이 필드가 캐시 hit/miss 상태의 결정론적 소스입니다 — 함께 표시되는 원인은 플랫폼의 추정 후보이지 확정 원인이 아닙니다. cross-ref R013(context budget), R009(v2.1.229 prefix stagger — 병렬 배치에서 "도구 정의 변경됨"이 원인으로 뜨면 stagger의 캐시 재사용 이득이 소실됐다는 뜻입니다). (R012 「Statusline API (Command-based)」 — HEAD 줄 65; 규칙 본문에는 규범 1줄 "`prompt_cache` 필드는 상태줄 캐시 hit/miss의 결정론적 소스이며 표시되는 원인은 추정 후보입니다."만 남김)

### R013 — SHOULD-ecomode.md

> **v2.1.238+**: 장시간 대화형 세션에서 subagent tool 결과가 최근 표시 윈도우를 벗어나면 이제 메모리에서 해제되는 unbounded memory growth 결함이 수정되었습니다. 구버전 장기 세션(`/fsd` 등 자율 루프 포함)에서는 subagent tool 결과가 무한 누적되어 컨텍스트/메모리 예산 관리가 왜곡될 수 있었습니다 — 위 Context Budget Management의 task-type 임계값 계산이 이 결함으로 인해 부정확했을 가능성을 회고적으로 시사합니다.

> **v2.1.223+**: `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 native 1M 창을 가진 **모든** Claude 모델을 auto-compaction으로 200K에 유지하도록 확대되었고(이전에는 고정 모델 목록), 미인식 model ID도 가정 컨텍스트 창 내로 유지됩니다(`CLAUDE_CODE_DISABLE_UNKNOWN_MODEL_WINDOW_ENFORCEMENT=1`로 복원). 위 임계값은 **창 대비 백분율**이므로 절대 토큰량은 이 env 설정에 따라 5배까지 달라집니다 — 1M 전제로 예산을 잡기 전 env 설정 여부를 확인합니다(cross-ref R006).

> **v2.1.251+**: Sonnet 5의 기본 auto-compact 창이 **전체 1M 컨텍스트로 변경**되어, 1M 창 세션이 이제 ~934K가 아니라 ~967K 토큰에서 auto-compact됩니다. 위 `CLAUDE_CODE_DISABLE_1M_CONTEXT` 노트와 **직접 상호작용**합니다 — 그 env가 **설정된 환경**에서는 여전히 200K로 강제 유지되지만, **비활성 환경**(기본값)에서는 이번 변경으로 실효 auto-compact 임계값 자체가 상향됩니다. 위 임계값 표의 백분율 계산은 env 설정 여부에 더해 이 CC 버전 여부까지 함께 확인해야 절대 토큰량이 정확합니다. **현재 정정**: 이 노트는 Sonnet 5에 대한 CHANGELOG 항목("Changed Sonnet 5's default auto-compact window to its full 1M context")에 근거하며 실측이 아닙니다. 이 저장소 에이전트는 이제 `claude-sonnet-5-5`로 실행되지만(#1755), 동일한 auto-compact 지점이 5.5에도 적용되는지는 CHANGELOG에 명시되어 있지 않으므로 의존하기 전에 실측합니다.

> **v2.1.260+**: 1M 컨텍스트를 가진 모델의 auto-compact 시점이 확대되어, Opus·Fable 세션도 이제 1M 토큰 한도 직전에 compact되고 매우 큰 컨텍스트에서의 recovery compaction이 더 이상 10분 타임아웃으로 실패하지 않습니다 — 위 v2.1.251 Sonnet 5 노트를 Opus/Fable 계열로 확장하는 것이므로, `CLAUDE_CODE_DISABLE_1M_CONTEXT`가 설정되지 않은 한 이 섹션의 백분율 임계값은 이제 세 모델군 전체에서 절대 토큰량 ~1M에 대응합니다. 같은 릴리즈에서 `/cost`와 statusline의 `prompt_cache` 필드가 prompt-cache miss의 **가능성 있는 원인**(도구 정의·시스템 프롬프트 변경, TTL 경과 idle)을 표시하도록 개선되어, 이 규칙이 다루는 캐시 관련 비용 이상 징후를 진단할 때 그 원인 후보를 출발점으로 삼을 수 있습니다 — 후보이지 확정 원인이 아니므로 R020 Proxy Signal 원칙대로 실측으로 확정합니다(cross-ref R012 statusline).

> **v2.1.261+**: 컨텍스트 비용 진단 도구 2종이 추가되었습니다. `/skill-doctor`는 로드된 스킬 중 사용되지 않는 것과 그 컨텍스트 비용을 표시해 가지치기 대상을 알려줍니다 — 이 저장소의 114개 스킬 열거 블록과 `profile` 스킬의 플러그인 세트 전환에 직접 관련됩니다. `bashOutputMaxChars`/`taskOutputMaxChars` 설정은 command·background-task 출력이 파일로 저장되기 전 모델에 인라인 전달되는 상한을 올릴 수 있습니다(최대 128K자). **v2.1.277+**: `taskOutputMaxChars`는 `TaskOutput` 도구 제거로 더 이상 효과가 없습니다(상세는 `guides/claude-code/15-version-compatibility.md`). 지침: `bashOutputMaxChars`는 기본값으로 올리지 않습니다 — 이 규칙의 압축 원칙(파일 목록 → 개수, 오류 트레이스 → 앞/뒤 줄)이 작은 인라인 출력을 선호하므로, pass/fail 라인이 잘리는 특정 검증에 한해서만 올리고 그 외에는 독립적인 exit-code 조회(R005 #1492)를 우선합니다.

### R016 — MUST-continuous-improvement.md

R016: DETAIL: 구 정책(v1.1.50, 상대폭 기준선) — 원 헤딩 "### 버전노트 보존정책" — v1.1.77에서 위 정책으로 대체(RETIRED, #1717)
- 규칙 내 CC 버전노트(`> **v2.1.NNN+**:`)는 최근 2-3개 마이너 릴리즈(현행 기준 v2.1.230 이상)만 visible 유지한다.
- 그 이하 버전노트는 HTML-comment화(무손실 중간 단계) 하거나 `guides/claude-code/15-version-compatibility.md`로 이관한다.
- `claude-native` 스킬이 생성하는 버전 추적 이슈를 규칙에 반영할 때, 최신만 visible로 두고 구버전은 즉시 은닉한다.
- **기준선은 고정 상수가 아니라 최신 CC 대비 상대 폭으로 유지한다**: 기준선 v2.1.212가 설정될 당시 CC 최신은 v2.1.233이었으므로 보존 폭은 약 21 patch였다. 이번 상향(v1.1.50, `claude --version` = `npm view @anthropic-ai/claude-code version` 실측 = v2.1.251) 시점에 같은 폭을 유지하려면 기준선이 v2.1.230이어야 한다 — 기준선 갱신 시 "최신 실측값 − 약 20 patch"로 재계산할 것.

폐지 사유: 상대폭 재계산은 매 릴리즈 반복 비용을 낳았고, `/memory` 경고(#1717 실측)가 근본 한계를 드러냈다 — 24개 instruction 파일이 308.8k자로 CC 150k자 한도를 초과했다. 새 정책은 임계값 대신 목적지(가이드 vs 1줄)로 통제한다.

### R018 — MUST-agent-teams.md

 ARCHIVED CC version note (historical):
> **v2.1.202+**: `/config`에 "Dynamic workflow size" 설정 추가(small/medium/large agent 수 — advisory 가이드) — R018 Agent Teams 규모 판단 신호. 상세는 R009 (MUST-parallel-execution.md) cross-ref.

 DETAIL: Scope cross-session version notes (v2.1.224/225, v2.1.229/232), original wording
> **v2.1.224/225+**: CC 네이티브 `SendMessage`가 **cross-session으로 확장**되었습니다(다른 머신 포함, macOS/Linux) — `ListAgents`로 대상을 열거하고 `crossSessionInbound` / `dialogExpiry` 설정으로 수신·만료를 제어합니다. 위 표의 "Cross-session = claude-peers-mcp 전용" 구분은 이제 **유일한 수단이 아니며**, 브로커 없이 네이티브 경로를 쓸 수 있습니다. 다만 위 Cross-Session Relay Authority Hardening(v2.1.166)의 권한 비전파 원칙은 네이티브 경로에도 동일하게 적용됩니다 — cross-session 메시지는 조율 신호이지 승인 채널이 아닙니다. (225) cross-session 메시지가 headless 세션·기동 중에 **고지도 만료도 없이 대기**하던 결함이 수정되었으므로, 구버전에서 "응답 없음"은 미수신이 아니라 무기한 대기였을 수 있습니다.

> **v2.1.229/232+**: 네이티브 cross-session 경로의 대상 지정이 쉬워졌습니다 — (229) `ListAgents`가 끊긴 Remote Control 세션을 `offline`, 클라우드 세션을 `cloud`로 표시하므로 **열거 결과에 있다는 사실만으로 도달 가능하다고 가정하지 않습니다**(구버전에서는 살아있는 세션과 끊긴 세션이 구분 없이 나열되어 무응답 원인을 판별할 수 없었습니다). (232) 프롬프트에 `@`로 다른 세션을 이름으로 멘션하면 `SendMessage`가 그 세션에 직접 도달하고, bare name이 **살아있는 세션 1개와 정확히 일치하면 ref 확인 없이 전달**됩니다 — 같은 머신의 세션 이름은 중복 시 `name-word-word` 변형으로 유일성이 보장되므로 이름 기반 전달이 결정론적입니다. 전달 성공은 여전히 조율 신호일 뿐이며, 아래 Member Completion Verification의 ground-truth 원칙과 v2.1.166 권한 비전파 원칙은 그대로 적용됩니다. 또한 (232) interactive session의 background 기본 실행은 **non-teammate 스폰에 한정**되므로 Teams member에는 적용되지 않습니다 — 아래 stall handling의 2분 휴리스틱을 background 지연과 혼동하지 않습니다(cross-ref R010).

 ARCHIVED CC version note (historical):
> **v2.1.166+**: Messages relayed via `SendMessage` from other Claude sessions no longer carry user authority — receivers refuse relayed permission requests, and auto mode blocks them. A relayed message cannot escalate privilege on the receiving session.

 DETAIL: Relay hardening v2.1.222 note, original wording
> **v2.1.222+**: auto mode 안전성 개선 — 다른 agent session으로 `SendMessage`가 보내는 메시지가 dispatch 전에 permission classifier로 평가됩니다. v2.1.166의 relay authority hardening이 **수신** 경로를 막았다면, 이번 변경은 **발신** 경로를 게이트합니다. 따라서 SendMessage 전송 자체를 조율 성공의 증거로 삼지 말고, 아래 Member Completion Verification의 결정론적 ground-truth로 확인합니다. classifier가 2회 걸리면 R010 Subagent Scope-Creep STOP Protocol을 적용해 재전송 대신 범위를 재설계합니다.

 ARCHIVED CC version note (historical):
> **v2.1.183+**: Fixed tmux teammate panes failing to launch when the shell has slow rc-file initialization — a slow `.zshrc`/`.bashrc` no longer prevents Agent Teams teammate panes from launching in tmux. Also fixed WebSearch returning empty results in subagents: a subagent (including a Teams member) using WebSearch now returns results instead of silently empty.

 DETAIL: SendMessage/Teams reliability and maxTurns version notes (v2.1.222~274), original wording
> **v2.1.224+**: `SendMessage`가 **teammate inbox 쓰기에 실패해도 "Message sent"로 보고**하던 결함이 수정되어, 이제 실패가 오류로 보고됩니다. 위 표의 "SendMessage report = Low reliability"가 **전송 자체에도** 해당했다는 실증입니다 — 구버전에서는 "Message sent"가 수신은커녕 기록 성공조차 보장하지 않았습니다. 수정 후에도 전송 성공은 **수신자가 작업을 수행했다는 증거가 아니므로**, 위 표의 결정론적 ground-truth 확인은 그대로 유지합니다.

> **v2.1.222+**: `SendMessage`가 긴 summary를 문자 수 제한으로 거부하던 동작이 **절단(truncate)**으로 변경되어 전송이 실패하지 않습니다. 전송 실패가 사라진 대신 **조용한 절단**이라는 새 실패 모드가 생겼으므로, 위 표의 "SendMessage report = Low reliability" 원칙이 오히려 강화됩니다. 긴 보고가 필요하면 SendMessage 본문 대신 아티팩트 파일 경로 전달(R006 Artifact Channel Protocol)로 대체합니다.

> **★★ v2.1.246+**: `maxTurns` 한도에 도달해 멈춘 서브에이전트의 결과가 이제 **partial로 표시**되고 `SendMessage`로 이어가라는 힌트가 붙습니다 — **이전에는 완료된 것처럼 보였습니다.**
>
> **확정된 것 (v1.1.50 세션 실측)**: `maxTurns` 절단은 R020 「Verification-Delegation Non-Termination」이 누적 14회로 기록한 "서브에이전트가 판정 없이 turn을 종료" 증상의 **실재하는 원인 중 하나**다 — 더 이상 가설이 아니다. v1.1.50 릴리즈 세션에서 오케스트레이터가 4개 그룹을 병렬 위임했고, 그중 **3개 그룹이 20턴 `maxTurns` 한도로 절단**되어 통지에 `stopped at its 20-turn limit (partial result)`이 명시됐다:
> - 한 건은 문장 중간에서 절단(진행도 불명 — 실측 필요).
> - 다른 한 건은 "Templates 미러를 동기화합니다" 직후 절단 — 오케스트레이터는 이 문구로 **미실행**을 추정했으나, 재개 후 실측 결과 작업은 **이미 완료돼 있었다**. 절단 위치(마지막 출력 문장)로부터 진행도를 추론하는 것 자체가 불가능함을 재확인한 사례다 — R020 「Verification-Delegation Non-Termination」의 "증상만으로 결과를 넘겨짚지 않는다" 원칙이 관측한 세 방향 중 "(c) 실제가 보고보다 앞섬"의 재현.
> - 세 번째 건은 "Now R020 — three items. Let's find suitable locations."라는 **다음 작업 예고 직후** 절단 — 착수 여부조차 미실측 상태로 끊겼다.
>
> **v2.1.246 이전이었다면 이 partial 표시가 없어 세 건 모두 완료 보고로 읽혔을 것이다.**
>
> **확정되지 않은 것**: R020이 기록한 과거 14회 각각이 이 원인이었는지는 미검증이다 — 사례별 귀속은 turn 수·소요 시간을 `maxTurns` 한도와 대조하는 별도 검증이 필요하다.
>
> **행동 함의**: 이 원인은 R020의 clause 강화("판정 없이 종료하지 말라")가 14회 내내 실패했던 이유를 설명한다 — **절단 주체가 에이전트의 판단이 아니라 플랫폼의 turn 한도이면, 에이전트를 향한 지시는 애초에 닿지 않는다.** 대칭적으로 R020 「위임 경계를 Phase 개수로 설계」(단일 목표로 분할)가 효과적이었던 이유도 설명된다 — 작업이 작으면 `maxTurns` 안에서 자연히 끝나기 때문이지, 에이전트가 더 순종적이어서가 아니다.
>
> **낮추지 말 것**: 원인이 확정됐다고 해서 위 표의 결정론적 ground-truth 검증 원칙을 낮추지 않는다 — 절단이 아닌 원인(위임 경계 미분할, 에이전트 자체 판단 종료)도 계속 존재한다. 또한 **partial 표시는 v2.1.246 이상에서만 나타나므로**, 그 이전 버전에서 관측된 mid-step 종료 사례를 재해석할 때는 이 신호 자체가 부재했다는 것을 전제로 한다 — "partial 표시가 없었다"가 "maxTurns 절단이 아니었다"의 증거는 아니다.

> **v2.1.251+**: Agent Teams 팀원의 최종 답변이 팀 리드에 도달하지 못하던 결함이 수정되어, 이제 idle notification에 실려 도착합니다(이전에는 내용 없는 "available" 알림만 떴습니다). 위 v2.1.224 "SendMessage teammate inbox 쓰기 실패 시에도 Message sent로 보고" 수정의 **후속 실증**입니다 — 구버전에서는 팀원이 정상 완료해도 리드가 그 답변을 못 받을 수 있었으므로, "결정론적 ground-truth로 확인"이라는 위 표의 원칙이 이 시점 이전 세션에서는 특히 중요했습니다.

> **v2.1.234+**: `/config`의 "Default teammate model" 설정이 **제거**되어, agent-team teammate는 이제 spawn이 모델을 지정하지 않는 한 **leader의 모델**을 사용합니다. 이전에는 teammate 모델을 전역 설정값으로 지정할 수 있었으므로, 과거 세션의 "teammate가 어떤 모델로 실행됐는지" 서술은 이 변경 이전 버전 기준일 수 있습니다.

> **v2.1.257+**: 세 건이 함께 수정되었습니다. (a) leader의 mailbox 쓰기가 잠시 잠긴 사이 teammate permission request가 **두 번 응답**되던 결함 수정 — v2.1.224/251 SendMessage·inbox 신뢰성 계열의 연장이며, 구버전에서 승인이 2회 적용된 흔적은 이중 승인 의도의 증거가 아닙니다. (b) tmux/iTerm2 pane의 teammate가 shutdown 확인 후에도 열려 있던 결함 수정 — 위 Lifecycle의 `TeamDelete` 이후 pane 잔존은 더 이상 정상이 아닙니다. (c) `/fork`가 원 대화의 prompt cache를 새 background 세션에서 유지하도록 개선(worktree briefing이 system-prompt 변경 대신 메시지로 도착) — R009 fork 컨텍스트 상속 노트의 비용 각도. 이 저장소는 `TeamCreate` 미등록으로 R018이 dormant이므로 (a)(b)는 기록용, (c)는 fork 사용 시 즉시 해당합니다.

> **v2.1.260+**: `SendMessage`/teams 신뢰성 계열에서 세 건이 추가로 수정되었습니다 — 다른 에이전트를 `SendMessage`로 resume한 서브에이전트가 그 에이전트의 완료 알림을 받지 못하고(알림이 대신 main conversation으로 갔습니다), in-process teammate의 트랜스크립트가 긴 API 재시도 대기(`CLAUDE_CODE_RETRY_WATCHDOG` 등) 중 재시도 알림에 실제 메시지가 덮여 유실되거나 비어 보였으며, background로 이동한 세션이 `ListAgents`에 동일 이름의 "interactive" 유령 쌍둥이로 **두 번** 나타나 뷰어 쪽이 `SendMessage` 전달을 받는 문제가 있었습니다 — 위 v2.1.229 `ListAgents` 노트("열거됐다고 도달 가능하다고 가정하지 않는다")를 확장합니다: 나열된 이름이 단일 실제 대상이라는 보장조차 없었습니다. 결론은 그대로입니다 — 결정론적 ground-truth만이 완료 증거입니다.

> **v2.1.261+**: 다른 머신의 OFFLINE Remote Control 세션으로 `SendMessage`를 보내면 전송됨으로 읽혔으나, 이제 그 머신이 재연결될 때까지 전달이 큐잉된다는 결과를 반환합니다 — v2.1.224 inbox 쓰기 실패·v2.1.251 최종 답변 유실에 이은 이 계열의 세 번째 사례이며, 구버전의 "Message sent"는 상대가 온라인이라는 보장조차 아니었습니다. 같은 릴리즈에서 in-process agent-team teammate가 두 번째 턴에 첫 턴의 도구·스킬 announcement를 재전송해 요청 prefix가 바뀌고 prompt cache를 놓치던 결함도 수정되었고, (265) teammate·resumed 서브에이전트가 `SubagentStart` 훅 컨텍스트와 preloaded skill을 prompt prefix 밖으로 이동시키던 결함도 수정되었습니다. 이 저장소의 R018은 `TeamCreate` 부재로 dormant이므로, 이 노트는 cross-session `SendMessage` 경로에 한해 기록합니다.

> **v2.1.268/271+**: (268) 신뢰하지 않은 폴더의 동일 이름 agent 파일에서 tools나 system prompt를 물려받은 채 respawn되던 in-process teammate 결함이 수정되었습니다 — agent 정의에 대한 trust boundary이며 R001과 교차합니다. 같은 릴리즈에서 `claude remote-control`로 서빙되는 Remote Control 세션이 `ListAgents`에 세션 제목 대신 생성된 이름으로 표시되던 결함도 수정되었습니다. (271) 수신 세션의 permission-mode 정책에 의해 보류된 cross-session 메시지가 흔적 없이 사라지던 결함이 수정되어, 이제 headless 발신자는 전달 통지를 받고 `SendMessage` 결과가 더 이상 "읽힘"을 함의하지 않습니다 — v2.1.224/251/260/261 SendMessage 신뢰성 계열에 "전달됨 ≠ 읽힘"이 명시적으로 추가됩니다. 같은 릴리즈에서 `claude mcp serve`가 30초마다 진행 업데이트를 보내 장시간 무음 도구 호출이 idle 타임아웃으로 중단되지 않도록 개선되었습니다.

> **v2.1.273/274+**: (273) 최종 스트리밍 응답에 토큰 사용량이나 model id가 빠졌을 때 서브에이전트/백그라운드 에이전트가 FAILED로 보고되고 결과가 전달되지 않던 결함이 수정되었습니다(R020 「Failure/Interrupt Report ≠ Actual Failure」cross-ref). (274) 서브에이전트가 메인 세션에 보낸 메시지가 relaunch 후 Claude Desktop 트랜스크립트에서 사라지던 결함이 수정되었고, headless/SDK 세션이 완료된 background task마다 개별 모델 호출을 하던 것이 이미 큐잉된 완료건은 한 번의 호출로 응답하도록 바뀌었습니다(R009 fan-out의 비용 각도). (273) `/tui`가 이미 완료된 agent-team teammate 때문에 재시작을 거부하던 결함도 수정되었습니다. 결론은 그대로입니다 — 결정론적 ground-truth만이 완료 증거이며, 이 수정들은 잘못된 "failed"/"idle" 신호를 줄일 뿐 검증을 대체하지 않습니다.

 ARCHIVED CC version note (historical):
> **CC v2.1.162+**: `claude agents --json` now includes a `waitingFor` field showing what a waiting session is blocked on (e.g. a permission prompt). Use it as an additional deterministic ground-truth signal — a member with a non-empty `waitingFor` is blocked on input (needs unblocking), NOT silently stalled (reassign per stall handling below). This distinguishes the two failure modes the verification is meant to separate.

> **CC v2.1.169+**: `claude agents --json` now includes blocked and just-dispatched background sessions (previously omitted), adds `--all` to include completed sessions, and adds `id` and `state` fields. This strengthens the deterministic ground-truth for member completion verification — `state` distinguishes blocked/running/completed directly, and `--all` confirms a member actually completed (rather than just disappearing from the active list). Use `--all` + `state` as the ground-truth signal instead of inferring completion from a member's absence.

> **v2.1.198+**: Agent Teams에서 teammate가 API 오류로 죽으면 이제 lead에 "failed"를 보고하고, stuck teammate에게 메시지를 보내면 즉시 wake시켜 retry하게 합니다. 이는 v2.1.169 `state` 필드 기반 deterministic ground-truth를 보강하지만, SendMessage report 자체는 여전히 low-reliability 신호로 취급한다(위 표의 원칙 불변).

> **v2.1.199+**: subagent가 rate limit/server error로 잘리면 partial work를 parent에 반환하며, subagent가 API 오류(usage limit reached 등)를 성공 결과로 오보하던 문제가 수정되어 이제 오류를 parent agent에 정확히 보고합니다. 플랫폼이 false-success 자가보고를 줄였으나, deterministic ground-truth(`git status`/`grep`/validation scripts) 검증 원칙은 여전히 유효하다.

 ARCHIVED CC version note (historical):
> **v2.1.186+**: Added the `teammateMode: "iterm2"` setting (warns when auto mode cannot find the `it2` CLI), and added status filtering (press `f`) to the `/workflows` agent detail view. Relevant to Agent Teams teammate launch configuration (cf. v2.1.183 tmux teammate-pane fix).

### R020 — MUST-completion-verification.md

### Failure/Interrupt Report ≠ Actual Failure — visible table rows (HEAD L528-532)

| 증상 | 실제 상태 | 확인 수단 |
|------|-----------|-----------|
| **v2.1.246+**: 매우 큰 기존 파일을 덮어쓴 뒤 Write 도구가 "Out of memory"를 보고하거나 오래 멈춤 | **파일 자체는 정상적으로 쓰여 있었다** | 도구의 실패 보고 대신 파일 내용/크기를 직접 재확인 |
| **v2.1.246+**: 헤드리스/원격 세션에서 수신 메시지로 인터럽트된 MCP 도구 호출이 "출력 없이 완료됨"으로 보고됨(v2.1.246 이전) | 실제로는 **인터럽트**됐다 — 정상 완료가 아니었다 | v2.1.246+는 명시적 interrupted 에러로 보고하도록 수정됨; 구버전 세션의 "빈 출력 완료"는 무음 인터럽트였을 수 있음 |
| **v2.1.246+**: 실행 중 인터럽트된 셸 명령이 "Ran 1 shell command"로만 표시(잘렸다는 표시 없음, v2.1.246 이전) | 명령이 **완주하지 못했다** | 출력 완결성을 별도로 확인(예상 출력 패턴 대조) 없이 "실행됨"만으로 성공 단정 금지 |

Visible intro (HEAD L526): 위 항목들은 대체로 "성공 보고 ≠ 실제 성공"을 다루지만, **역방향**도 동일하게 검증 대상이다 — "실패/중단 보고"를 받았을 때도 ground-truth를 확인하기 전에는 실제로 실패했다고 단정하지 않는다.

### v2.1.257 버전노트 (HEAD L186-188, DETAIL)

> **v2.1.257+**: 서브에이전트가 컴퓨터 절전·연결 끊김·서버 오류로 응답이 mid-stream 절단될 때 불완전 응답으로 그대로 종료하던 동작이 **자동 이어감**으로 수정되었습니다. 즉 "판정 없이 종료" 증상의 원인 축 중 **네트워크/서버 절단 축은 v2.1.257부터 소멸**하며, 남는 실재 원인은 `maxTurns` 한도(위 실증)·위임 경계 미분할·에이전트 자체 판단 종료·훅 피드백 잠식(8항)입니다. 따라서 v2.1.257+ 환경에서 mid-step 종료를 관측하면 네트워크 절단을 원인 후보에서 먼저 제외하고 `maxTurns` partial 표시 유무를 확인합니다 — 단 원인 축 하나가 사라졌다고 ground-truth 실측 원칙을 낮추지 않습니다. 같은 릴리즈에서 턴을 백그라운드로 보낼 때(`←`/Ctrl+B) 실행 중이던 도구가 거부된 것으로 처리되던 결함도 수정되어, 구버전 background 세션의 "도구 거부됨" 기록은 실제 거부의 증거가 아닐 수 있습니다.

### v2.1.199 / v2.1.200 (HEAD L192-196, unlabeled comment)

> **v2.1.199+**: subagent가 API 오류(usage limit reached 등)를 성공 결과로 오보하던 문제가 수정되어 이제 오류가 parent agent에 정확히 보고됩니다. 플랫폼 수정으로 false-success 자가보고 빈도는 줄지만, "actual outcome ≠ attempt" ground-truth 검증 원칙(R020 Core Rule)은 여전히 유지된다 — subagent 보고를 그대로 신뢰하지 말고 `git status`/`grep`/validation script로 재확인한다.

> **v2.1.200+**: rate limit으로 어떤 텍스트 출력도 내기 전에 잘린 subagent가 이전에는 빈 결과(empty result)를 반환하던 것을 clean failure로 반환하도록 수정되었습니다 — v2.1.199 partial-work 반환에 이어, 출력 이전 rate-limit 차단 시 조용한 빈 결과 대신 명시적 실패를 parent에 보고합니다. 플랫폼이 false-success/silent-empty 자가보고를 추가로 줄였으나, "actual outcome ≠ attempt" ground-truth 검증 원칙(R020 Core Rule)은 여전히 유지됩니다 — subagent 보고를 그대로 신뢰하지 말고 git status/grep/validation script로 재확인합니다.

### RETIRED v2.1.211 (HEAD L198)

RETIRED (은퇴 릴리즈 v1.1.45, 보존 기준 v2.1.212 미만): > **v2.1.211+**: CC의 background agent 결과 보고가 개선되어, Claude가 아직 실행 중인 agent의 상태를 그대로 보고하고 **결과를 지어내지 않고 실제 완료를 기다립니다**(previously fabricated results). v2.1.199/200(false-success·silent-empty 자가보고 감소)에 이은 플랫폼 개선으로 오케스트레이터의 fabricated-completion 리스크를 추가로 낮추지만, "actual outcome ≠ attempt" ground-truth 검증 원칙(Core Rule)은 여전히 유지됩니다 — subagent/background agent 보고를 그대로 신뢰하지 말고 `git status`/`grep`/validation script로 재확인합니다.

### v2.1.252/257/258 버전노트 (HEAD L534-536, DETAIL)

> **v2.1.252/257/258+**: 실패/중단 관련 보고 무결성 결함 3건이 추가로 수정되었습니다. (252) 매우 큰 실패 출력(디스크 풀 상태의 git 오류 등)을 실은 background task 알림이 대화를 API 요청 크기 한도 밖으로 밀어내던 결함 — R021 v2.1.247 훅 출력 폭주 계열의 background task 각도이며, 구버전에서 "Prompt is too long"으로 세션이 멈춘 것은 작업 자체의 실패가 아니라 실패 **알림의 크기** 때문일 수 있었습니다. (257) `claude -p`가 모델이 armed한 Monitor가 아직 도는 중인데도 최종 결과 약 5초 뒤 종료하던 결함이 수정되어, 이제 감시가 발화하거나 타임아웃될 때까지 대기합니다 — 무인 `-p` 실행에서 Monitor 결과 부재는 이제 "감시 미발화"로 해석하며 "조기 종료"로 오판하지 않습니다. (258) 원격·예약 세션이 재전송된 permission approval을 적용하지 못한 뒤 "user messages must have non-empty content"로 실패하던 결함이 수정되었습니다 — R010 v2.1.234 "background subagent 승인·거부가 드롭될 수 있던 결함" 계열의 원격 세션 각도이며, 구버전 `/schedule`·remote 세션의 이 오류 문구는 프롬프트 자체의 결함이 아니라 승인 채널의 결함이었습니다.

### v2.1.234 버전노트 (HEAD L538-540, DETAIL)

> **v2.1.234+**: print/SDK 모드에서 SIGTERM 수신 시 더 이상 interrupted turn이나 synthetic tool denial을 기록하지 않는다(명령은 여전히 종료되고 프로세스는 exit code 143). 무인 실행(`-p` 모드) 강제 종료 후 트랜스크립트를 완료 판정 근거로 쓸 때, v2.1.234+에서는 SIGTERM에 의한 중단이 트랜스크립트 상에 "interrupted"로 남지 않는다는 점을 전제해야 한다 — 트랜스크립트가 깨끗해 보여도 실제로는 SIGTERM으로 잘렸을 수 있다.

### v2.1.259/261 버전노트 (HEAD L546-548, DETAIL)

> **v2.1.259/261+**: "정지 보고 ≠ 실제 정지" 결함 3건이 수정되었습니다. (259) Stop이 remote-control 세션의 background agent·workflow를 실제로 멈추지 못했던 결함 — 이제 kill된 task는 프로세스가 종료될 때까지 계속 표시되고 재정지 가능합니다. (261) SDK·cloud 세션이 첫 프롬프트 직후, turn이 시작하기 전에 도착한 Stop/interrupt를 무시하고 turn을 끝까지 실행하던 결함이 수정되었습니다. (261) 터미널 진행 표시(iTerm2, Ghostty, ConEmu)가 background workflow/agent가 아직 실행 중인데도 세션을 완료된 것으로 표시하던 결함이 수정되었습니다. 세 건 모두 이 섹션 원칙의 **역방향 쌍둥이**입니다 — "정지됨"/"완료됨" 신호도 ground-truth가 아니므로, 인터럽트가 실제로 적용됐다고 단정하기 전에 프로세스/run 상태(`gh run list`, task 패널, `pgrep`)로 확인합니다. 같은 릴리즈에서 (259) 이전 정지 실행이 종료 중인 상태에서 workflow run을 재개하면 그 에이전트들이 **중복 실행**될 수 있던 결함도 수정되었습니다(cross-ref R023 Workflow resume).

### v2.1.265/267 버전노트 (HEAD L550-552, DETAIL)

> **v2.1.265/267+**: (265) 이전 프로세스가 도구 실행 중 죽은 뒤 재개하면 마지막 프롬프트를 더 이상 재작성하지 않고, 중단된 도구 호출을 유지하며 **interrupted로 명시 표시**합니다 — 위 v2.1.246 행(인터럽트된 셸 명령이 단순 "실행됨"으로만 표시)의 연장선으로, 이 경로에서는 이제 트랜스크립트에 명시적 interrupted 마커가 남으므로 v2.1.265+에서는 그 부재가 유의미한 증거지만 구버전에서는 아닙니다. (267) `/compact` 또는 다른 슬래시 커맨드 직후 `-p --resume`으로 재개할 때 가짜 "Continue from where you left off." turn이 더 이상 삽입되지 않습니다 — `/fsd` 류 `-p` 루프에서 이런 turn을 사용자 입력으로 오인할 수 있었던 경로와 관련됩니다(R015: 이것은 지시가 아닙니다). 또한 큰 세션(트랜스크립트 5MB 초과)을 재개할 때 병렬 도구 호출과 그 훅 출력이 재로드된 대화에서 누락되던 결함도 수정되었습니다(cross-ref R021) — 회고적 트랜스크립트 계수(「Self-Violation Counting Is Also Diagnosis」)에서, 구버전으로 재개된 5MB 초과 세션은 도구 호출이 유실됐을 수 있으므로 그런 트랜스크립트의 계수는 **하한값**으로 취급합니다.

### v2.1.269 버전노트 (HEAD L554-556, DETAIL)

> **v2.1.269+**: 원격·헤드리스 세션이 background agent가 아직 실행 중인데도 "waiting for your input"을 보고하던 결함이 수정되었습니다(`CLAUDE_CODE_BG_TASKS_REPORT_RUNNING=0`으로 구동작 복원 가능) — 구버전 `-p`/원격 실행에서 idle 보고는 백그라운드 작업 완료의 증거가 아니었습니다. 같은 릴리즈에서 compaction 이후 Claude에 전달되는 git status가 세션 시작 시점이 아니라 **현재** 상태로 바뀌었습니다 — R017 「게이트는 분기 시점 1회가 아니라 상태변경 위임마다」와 직접 교차: v2.1.269 이전에는 compaction 후 오케스트레이터가 stale git 스냅샷으로 추론할 수 있었으므로, compaction 직후 HEAD/브랜치 재실측은 선택이 아니었습니다. 또한 (269) `/goal` 실행이 API 오류·네트워크 끊김·토큰 한도 후 무음으로 멈추던 결함이 수정되어, 이제 backoff로 재시도하거나 중단 사유를 명시합니다 — `/goal`을 감싸는 `/fsd`에도 해당합니다.

### v2.1.273 버전노트 (HEAD L558-560, DETAIL)

> **v2.1.273+**: 서브에이전트/백그라운드 에이전트가 스트리밍 최종 응답에 토큰 사용량이 빠졌거나 model id가 없을 때 **FAILED로 보고되고 결과가 전달되지 않던** 결함이 수정되었습니다 — 작업은 완료됐으나 전달만 실패한, 이 섹션이 다루는 "실패 보고 ≠ 실제 실패"의 정확한 사례입니다. 같은 릴리즈에서 SDK와 `--output-format stream-json` 출력이, 실행 도중(예: `CLAUDE_AUTO_BACKGROUND_TASKS`로) background로 이동한 서브에이전트의 남은 메시지와 최종 보고를 누락하던 결함도 수정되었고, context meter와 auto-compact가 advisor 도구 턴을 실제 크기의 약 2배로 계상해 auto-compact가 실제 창의 절반 지점에서 발동하던 결함도 수정되었습니다(cross-ref R013). 위 v2.1.246 `maxTurns` partial 표시와 함께, 이들은 「위임 경계를 Phase 개수로 설계」가 다루는 "판정 없이 종료" 증상의 추가 플랫폼 원인입니다 — 위 Core Rule의 ground-truth 원칙은 그대로 유지됩니다.

### v2.1.274 버전노트 (HEAD L562-564, DETAIL)

> **v2.1.274+**: background agent 알림이, 에이전트가 여전히 자신의 백그라운드 작업을 기다리며 재개 예정인데도 "실행 중인 백그라운드 작업 없음"으로 보고하던 결함이 수정되었습니다. 재개된 background agent가 인터럽트된 도구 배치 중 하나가 메시지와 함께 승인됐을 때 배치의 절반을 유실하던 결함도 수정되었습니다. "unexpected tool_use_id" 400 오류를 끝없이 재시도하며 멈추던 세션도 수정되어, 손상된 트랜스크립트는 가능하면 자가 복구하고 그렇지 않으면 `/rewind` 힌트가 붙은 명확한 오류로 루프를 끝냅니다. compaction을 거친 세션을 `--continue`/`--resume`으로 재개할 때 활성 `/goal`이 유실되던 결함과, 훅 기반 세션(활성 `/goal`)이 2차 overflow에서 compaction 대신 "Prompt is too long"으로 종료되던 결함도 모두 수정되었습니다 — `/goal`을 감싸는 `/fsd`에서, 구버전의 재개 후 goal 유실은 수렴 신호가 아니라 플랫폼 결함이었습니다. 같은 릴리즈에서 서브에이전트의 진행 요약이 폭주하는 다단락 응답으로 대체되던 결함도 수정되었습니다.

### v2.1.275 버전노트 (HEAD L566-568, DETAIL)

> **v2.1.275+**: (275) CHANGELOG 원문: "Fixed self-hosted runners with `--drain-wait-sec` losing the final result of a turn that finished during a SIGTERM drain; the runner now waits briefly for the turn to be reported." 위 v2.1.234 SIGTERM 노트의 runner 각도 확장이며, 275 이전 drain 중 종료된 턴의 결과 부재는 미완료의 증거가 아니었습니다. (275) CHANGELOG 원문: "Fixed `--resume` and `--continue` dropping a conversation's earlier thinking when a built-in tool it started with has since been switched off by a server-side flag." 재개된 대화에서 이전 reasoning 부재는 원본 부재의 증거가 아니며, R021 「Enforcement Tiers」의 5번째 각도("발화 ≠ 재개 후 보존")와 같은 계열입니다(cross-ref R021). (275) CHANGELOG 원문: "Changed hosted sessions to keep an unanswered permission prompt up after a container restart, instead of asking again." hosted 세션에서 컨테이너 재시작 후 "재요청 없음"은 승인이 적용됐다는 뜻이 아니라 프롬프트가 유지된 것이므로, 승인 여부는 ground-truth로 확인해야 합니다(R010 v2.1.234 승인 드롭 노트 계열).

### R023 — SHOULD-verification-ladder.md

R023: DETAIL: v2.1.232 background-agent note, original wording
> **v2.1.232+**: `/code-review`가 high·xhigh·max effort에서도 **background agent로 실행**됩니다(다른 레벨과 동일). 즉 Tier 3 검증 호출의 반환은 착수 신호이지 검증 결과가 아니므로, 다음 tier 진행이나 통과 판정 전에 background agent의 실제 완료와 결과를 실측합니다 — 구버전에서는 고effort 레벨만 전경 실행이라 "반환 = 결과"가 성립했고, 그 전제로 ladder를 진행하면 미완료 검증을 통과로 오판합니다(R020 "attempt ≠ outcome", cross-ref R010 non-teammate background 기본 실행).

R023: DETAIL: Workflow Script Sanity Check version notes (v2.1.223~274), original wording
> **v2.1.223+**: workflow script가 동적 `import()`로 workflow 샌드박스 **밖의 코드를 실행**할 수 있던 결함이 수정되었습니다. 위 표의 체크는 프롬프트 조립·문법·런타임 계열을 다루지만 **샌드박스 탈출은 다루지 않았고**, 구버전에서는 `node --check` 통과 + 프롬프트 정상 조립 상태에서도 스크립트가 경계 밖 코드를 끌어올 수 있었습니다. 외부에서 받은 workflow script를 실행하기 전 동적 `import()` 사용 여부를 grep으로 확인합니다(Tier-1 결정론 검사).

> **v2.1.259/260+**: Workflow 도구 견고성 수정 3건입니다. (259) 워크플로 실행 재개 시 직전 stop된 실행의 프로세스가 아직 종료 중이면 그 agent들이 **중복 실행**될 수 있던 결함이 수정되었습니다 — 구버전에서는 `resumeFromRunId`를 stop 직후 바로 호출하는 것이 안전하지 않았으므로, stop → 프로세스 종료 확인 → resume 순서를 지킵니다. (260) Workflow `agent({schema})`가 이제 **충족 불가능한 JSON Schema를 사전 거부**하고, 재시도 한도 초과 에러에 마지막 검증 실패 내용을 포함합니다 — 플랫폼이 스스로 수행하는 Tier-1 결정론 사전 점검이며, 위 표의 sanity-check 항목에 "충족 불가능한 schema는 어떤 agent도 실행되기 전에 거부됨"을 추가로 간주할 수 있습니다. (260) 장시간 context compaction이 진행 중인 Workflow subagent가 "stalled"로 재시작되던 결함이 수정되었습니다 — R009 Adaptive Parallel Splitting과 교차 참조: compaction 대기는 stall이 아닙니다.

> **v2.1.267+**: auto mode에서 **큰 출력 스키마**를 가진 Workflow `agent()` 호출이 safety classifier의 검토 대신 **거부**되던 결함이 수정되었습니다. 구버전에서 큰 스키마 `agent()` 호출의 거부는 classifier 판정이 아니라 플랫폼 크기 제약의 산물이었으므로, R010 Subagent Scope-Creep STOP Protocol의 trip 횟수에 계상하지 않습니다. 또한 (261) `bashOutputMaxChars`/`taskOutputMaxChars` 설정(최대 128K자)이 신설되어 명령/백그라운드 작업 출력이 파일로 저장되기 전 모델에 인라인으로 도달하는 양을 조정합니다 — Tier-1 검증 스크립트의 출력이 파일로 잘려 pass/fail 라인이 유실될 때 관련됩니다; 한도를 올리기보다 exit code를 단독으로 읽는 방식(R005 #1492)을 우선합니다.

> **v2.1.269+**: `claude plugin eval`이 플러그인의 eval suite를 Claude Code 자체로 실행해 점수화·재현 가능한 결과(JSON + HTML 리포트)를 냅니다 — 이 ladder에 스킬 품질 검증을 위한 새 Tier-1/2 도구가 추가된 것입니다(cross-ref `skill-creator`, R006). `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS`(1~256)가 신설되어 Workflow 도구의 실행당 동시 agent 한도를 조정할 수 있게 되었습니다 — 플랫폼 상한은 이제 설정 가능하지만, 이 저장소의 R009 정책 상한(동시 5, soft 4)은 그대로 적용됩니다. `--output-format stream-json`의 `permission_denials`가 경로 스코프 deny 규칙에 걸린 Read/Edit/Write 호출도 이제 포함합니다 — 구버전 `-p` 검증 실행에서는 이런 거부가 denial 계측에서 누락됐을 수 있습니다. `bashEditDiffEnabled`가 Bash 명령이 변경한 파일의 diff를 Bash 도구 결과에 함께 실어, 셸을 통한 편집을 Tier-1 결정론적으로 사후 점검할 수 있게 합니다.

> **v2.1.271/274+**: (271) `claude plugin install`/`update`에 `--accept-command <sha256>`이 추가되어, `-y`(blanket yes) 대신 이전 `--json` 실행이 표시한 명령을 정확히 그 sha256으로만 승인할 수 있습니다 — 콘텐츠 주소화된 결정론적(Tier 1) 승인이 blanket yes보다 우선됩니다. dynamic workflow가 usage limit에 도달하면 이제 agent를 드롭하는 대신 **일시정지 후 한도 리셋 시 재개**합니다(cross-ref 위 「Workflow Script Sanity Check」의 resume 관련 항목). (274) Monitor 도구 통지가 스크립트의 최종 출력과 exit을 **하나의 통지**로 묶어 전달합니다(모델 턴 절약). `CLAUDE_CODE_MCP_STARTUP_WAIT_MS`가 신설되어 첫 non-interactive 턴이 연결 중인 MCP 서버를 기다리는 시간을 제한합니다(`0`=대기 안 함) — Tier-1 검증용 `-p` 실행이 MCP 기동으로 지연되지 않아야 할 때 관련됩니다.

## Known Platform Issues & Workarounds

### Agent tool malformed parsing on long / special-character prompts (#1241)

**Symptom**: The Agent (subagent dispatch) tool intermittently fails to parse delegation prompts when they are very long or contain heavy special characters (backticks, consecutive colons, shell-variable syntax), reporting the tool call as `malformed`. This is a Claude Code platform-level serialization issue, not an oh-my-customcode defect.

**Workarounds** (already aligned with existing rules):
- Pre-decompose oversized delegations: when a delegated prompt exceeds ~5000 tokens or spans 3+ unrelated domains, split into parallel domain-scoped agents (R009 giant-prompt anti-pattern).
- In delegation prompts, prefer plain prose over heavy literal blocks; avoid long fenced code with backticks and consecutive `::` sequences where a plain description suffices.
- For unavoidable large payloads, hand off via an artifact file path (R006 Artifact Channel Protocol) instead of inlining the content in the prompt.

> Issue: #1241 — Agent tool malformed-parsing workaround (platform bug; mitigations documented)

---

## References

- #967 — Claude Code v2.1.117 release note
- #968 — Claude Code v2.1.118 release note
- #969 — Claude Code v2.1.119 release note
- #1126 — Claude Code v2.1.139 신규 명령 문서화
- #1134 — Claude Code v2.1.140 release note
- #1137 — Claude Code v2.1.141 compatibility documentation
- #1158 — Claude Code v2.1.142 compatibility documentation
- #1166 — CC v2.1.143 compatibility documentation
- #1147 — .gitignore nested .md pattern limitation note
- #1187 — Claude Code v2.1.144 compatibility documentation
- #1191 — Claude Code v2.1.145 compatibility documentation
- #1205 — Claude Code v2.1.146 compatibility documentation
- #1216 — Claude Code v2.1.147 compatibility documentation
- #1218 — Claude Code v2.1.148 compatibility documentation
- #1219 — Claude Code v2.1.149 compatibility documentation
- #1220 — Claude Code v2.1.150 compatibility documentation
- #1241 — Agent tool malformed-parsing workaround
- #1242 — Claude Code v2.1.152 compatibility documentation
- #1243 — Claude Code v2.1.153 compatibility documentation
- #1244 — Claude Code v2.1.154 compatibility documentation
- #1245 — Claude Code v2.1.156 compatibility documentation
- #1276 — Claude Code v2.1.159 compatibility documentation
- #1280 — Claude Code v2.1.160 compatibility documentation
- #1713 — Claude Code v2.1.278 compatibility documentation
- #1714 — Claude Code v2.1.277 compatibility documentation
- #1716 — Claude Code v2.1.280 compatibility documentation
- #1717 — 컨텍스트 예산 초과 대응: CC 버전 노트 이관 정책 전환(룰 → 가이드)
- #1731 — Claude Code v2.1.281 compatibility documentation
- #1746 — Claude Code v2.1.282 compatibility documentation
- #1747 — Claude Code v2.1.283 compatibility documentation
- #1755 — Claude Code v2.1.284 compatibility documentation
- #1764 — Claude Code v2.1.285 compatibility documentation
- #1765 — Claude Code v2.1.286 compatibility documentation
- #1766 — Claude Code v2.1.287 compatibility documentation
- #1790 — Claude Code v2.1.288 compatibility documentation
- #1791 — Claude Code v2.1.289 compatibility documentation
- #1845 — Claude Code v2.1.290 compatibility documentation
- #1844 — Claude Code v2.1.291 compatibility documentation
- #1847 — Claude Code v2.1.292 compatibility documentation
- #1849 — Claude Code v2.1.293 compatibility documentation
- #1848 — Claude Code v2.1.294 compatibility documentation
- #1850 — Claude Code v2.1.295 compatibility documentation
- #1851 — Claude Code v2.1.296 compatibility documentation
- #1861 — Claude Code v2.1.299 compatibility documentation
- #1862 — Claude Code v2.1.300 compatibility documentation
- #1863 — Claude Code v2.1.301 compatibility documentation
- #1864 — Claude Code v2.1.302 compatibility documentation
- #1865 — Claude Code v2.1.303 compatibility documentation
- #1866 — Claude Code v2.1.304 compatibility documentation
- #1868 — Claude Code v2.1.305 compatibility documentation
- #1867 — Claude Code v2.1.306 compatibility documentation
- #1870 — Claude Code v2.1.307 compatibility documentation
- #1869 — Claude Code v2.1.308 compatibility documentation
- #1871 — Claude Code v2.1.309 compatibility documentation
- #1872 — Claude Code v2.1.310 compatibility documentation
- #1890 — Claude Code v2.1.311 compatibility documentation
- #1891 — Claude Code v2.1.312 compatibility documentation
- #1892 — Claude Code v2.1.314 compatibility documentation
- #1893 — Claude Code v2.1.316 compatibility documentation
- #1894 — Claude Code v2.1.317 compatibility documentation
- #1908 — Claude Code v2.1.318 compatibility documentation
- #1918 — Claude Code v2.1.319 compatibility documentation
- #1953 — Claude Code v2.1.321 compatibility documentation
- #1952 — Claude Code v2.1.322 compatibility documentation
- #1969 — Claude Code v2.1.323 compatibility documentation
- #1973 — Claude Code v2.1.325 compatibility documentation
- #1974 — Claude Code v2.1.326 compatibility documentation
- #1975 — Claude Code v2.1.327 compatibility documentation
- #1976 — Claude Code v2.1.328 compatibility documentation
- #1977 — Claude Code v2.1.329 compatibility documentation
- #1978 — Claude Code v2.1.330 compatibility documentation
- `.claude/skills/claude-native/` — auto-generation source
- `.claude/rules/SHOULD-hud-statusline.md` — R012 statusline integration
- `.claude/rules/MUST-agent-design.md` — R006 agent frontmatter spec
- `.claude/rules/MUST-orchestrator-coordination.md` — R010 bypassPermissions + /bg flow
- `guides/claude-code/14-token-efficiency.md` — token efficiency guide (관련: plugin details 활용)
