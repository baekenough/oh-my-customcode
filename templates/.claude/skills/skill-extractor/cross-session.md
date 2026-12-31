# skill-extractor --days N: 여러 세션의 실패 패턴

`skill-extractor/SKILL.md`가 `--days`로 호출될 때 읽는 절차입니다. 여러 세션의 transcript에서 _instinct_ (실패 학습 + 대응 본능) 패턴을 채굴해 skill candidate를 제안합니다. 이 절차를 실행하는 훅이나 스케줄은 없습니다.

`SKILL.md`의 「Selection Discipline (evidence-gated)」과 「Safety」는 여기에도 적용됩니다. 그 절의 "success"는 여기서 레코드를 읽고 확인한 반복 횟수를 뜻합니다.

## 옵션

```
--days <n>         분석할 transcript 범위 (일 단위, 기본: 14)
--min-repeat, -r   instinct 후보 최소 반복 횟수 (기본: 3)
--dry-run, -d      후보 목록만 출력, 파일 미생성, mgr-creator 위임 없음
--cluster-only     클러스터링 결과만 출력, SKILL.md 제안 없음
```

## 입력

```
~/.claude/projects/*/<uuid>.jsonl     # Claude Code 메인 세션 transcript (<uuid>/subagents/ 제외)
.claude/agent-memory*/<agent>/feedback_*.md       # 에이전트별 누적 feedback memory (보조)
~/.claude/projects/<slug>/memory/feedback_*.md    # 프로젝트 auto memory (보조)
```

transcript 파일이 없을 경우: `"분석 가능한 transcript 없음 (--days 범위 내)"` 보고 후 종료.

## 워크플로우

### Phase 1: Transcript 스캔

```bash
# 분석 대상 수집
DAYS='<--days 값, 기본 14>'
case "$DAYS" in '' | *[!0-9]*) echo 'DAYS must be a whole number' >&2; exit 1 ;; esac
# BSD (macOS) date first, then GNU (Linux) date. Keep the space before the time:
# with "T" the BSD find on macOS moves the cut-off by hours.
SINCE=$(date -v-"${DAYS}"d '+%Y-%m-%d 00:00:00' 2>/dev/null || date -d "${DAYS} days ago" '+%Y-%m-%d 00:00:00') \
  || { echo 'cannot calculate the start date' >&2; exit 1; }
# Main sessions of every project (<slug>/<uuid>.jsonl; subagent files sit deeper)
find ~/.claude/projects -mindepth 2 -maxdepth 2 -name '????????-????-????-????-????????????.jsonl' \
  -newermt "$SINCE"
```

transcript에는 `error`, `correction`, `feedback`, `retry` 유형의 레코드가 없습니다. 실제로 있는 실패한 도구 호출과 사용자가 입력한 문장의 목록을 transcript마다 한 번씩 만듭니다. transcript에는 비밀번호, 키, 개인 정보가 있을 수 있으므로 목록은 원문을 출력하지 않습니다:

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

열은 줄 번호, 시각, 종류(`tool_error` 또는 `user_text`), 도구와 종료 코드 또는 신호 단어, 길이, 같은 문장이 처음 나온 줄(숫자는 무시)입니다. 행을 다음 기준으로 분류합니다:
- 오류 발생: `tool_error` 행
- 사용자 수정 지시와 부정 피드백: `user_text` 행 중 앞 작업을 바로잡거나 거부하는 것. 신호 단어는 단서일 뿐이므로 앞뒤 레코드를 읽고 판단합니다
- 동일 작업 재시도: `same as line`이 붙은 `tool_error` 행. 앞뒤 레코드에서 같은 작업인지 확인합니다

레코드는 다음 명령으로 한 줄씩 읽습니다:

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

transcript를 Read, `cat`, 가리지 않은 `jq`로 출력하지 않습니다. 이 명령은 자격 증명을 가리키는 단어가 있는 줄과 그다음 줄, 주소·URL·긴 코드가 있는 줄을 통째로 빼고 뺐다고 표시합니다. 그래도 값이 보이면 옮겨 적지 않습니다 (R001). 클러스터의 예시도 원문 인용이 아니라 요약으로 적습니다.

### Phase 2: 패턴 클러스터링

추출된 이벤트를 `(domain, action_verb, error_class)` 튜플로 그룹화:

```
Cluster: (agent-delegation, spawn, unverified-permission-mode)
  → sessions: [s1, s3, s7], count: 4
  → first_seen: 2026-05-01, last_seen: 2026-05-15
  → example_corrections: ["무인 실행 전 유효 권한 모드 미확인", "per-call mode 값을 무인 실행 증거로 간주"]
```

필터링 기준:
- `count >= --min-repeat` (기본: 3)
- `last_seen` >= 7일 이내 (오래된 패턴 제외)
- 기존 skill과 80% 이상 키워드 겹침 → 새 skill 대신 기존 skill 업데이트 제안

### Phase 3: Instinct 후보 생성

각 클러스터를 "instinct 후보"로 명명:

```
instinct: verify-permission-mode-before-unattended
  근거: 4회 반복 (2주), 무인 실행 전 유효 권한 모드 미확인
  대응 패턴: 무인 실행 전 유효 권한 모드 실측(R010 Self-Check 1)
  제안 자산: 기존 R010 강화 OR 신규 guard skill
```

**분류 기준**:

| 패턴 성격 | 권장 자산 |
|-----------|----------|
| 동일 실수 반복 (행동 교정) | feedback memory 강화 |
| 워크플로우 절차 누락 | 기존 skill 섹션 추가 |
| 명확한 재사용 루틴 | 신규 SKILL.md 제안 |
| 규칙 미준수 (R007~R022) | 해당 rule 자가 체크 섹션 강화 제안 |

### Phase 4: 사용자 제시

```
[skill-extractor] {N}개 instinct 후보 발견 (최근 {DAYS}일, {M}개 세션)

  1. [high] verify-permission-mode-before-unattended
     반복: 4회 | 마지막: 2026-05-15 | 도메인: agent-delegation
     대응 본능: 무인 실행 전 유효 모드 실측 → skill 후보: permission-mode-guard

  2. [medium] transcript-scan-format-mismatch
     반복: 3회 | 마지막: 2026-05-10 | 도메인: memory
     대응 본능: JSONL 파싱 전 format 버전 체크

생성할 항목 선택 [1-N], "all", 또는 "skip":
```

### Phase 5: Skill Candidate 생성 (승인 시)

mgr-creator에 위임:
- 후보 이름 및 설명
- 클러스터 데이터 (반복 횟수, 예시 수정 사항)
- 분류 결과 (신규 skill / 기존 확장 / rule 강화)
- 기존 skill과의 겹침 경고

사용자 승인 없이 위임하지 않습니다. skill을 자동으로 만들지 않고, 항상 사용자 확인 후 mgr-creator에 위임합니다.

## 아티팩트 출력

```
.claude/outputs/sessions/{YYYY-MM-DD}/skill-extractor-sessions-{HHmmss}.md
```

`--dry-run`이면 어떤 파일도 만들지 않고 결과를 대화에만 출력합니다. 그 밖에는 아티팩트를 쓰는 에이전트가 먼저 `SKILL.md` 「출력」의 명령 블록을 실행합니다. 블록의 `skill-extractor-failure`를 `skill-extractor-sessions`로 바꾸고 나머지는 그대로 둡니다. 출력된 경로에만 씁니다 (빈 파일을 Read한 뒤 Write).

## 통합

| 시스템 | 연동 방식 |
|--------|----------|
| mgr-creator | 승인된 후보 SKILL.md 생성 위임 |
| sys-memory-keeper | 채굴 결과를 project memory로 보존 |

## 한계

- **transcript 형식 의존**: CC 세션 transcript(`<slug>/<uuid>.jsonl`)의 경로나 스키마가 바뀌면 파싱을 다시 구현해야 합니다.
- **클러스터링 정확도**: 키워드 기반 클러스터링으로 의미적 동의어 처리 제한.
