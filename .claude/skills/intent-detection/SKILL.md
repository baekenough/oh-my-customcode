---
name: intent-detection
description: Automatically detect user intent and route to appropriate agent
scope: core
user-invocable: false
---

## Purpose

Automatically detect user intent and route to the appropriate agent with full transparency.

## Detection Algorithm

### 1. Input Analysis

```
User Input: "Go 코드 리뷰해줘"
            │
            ▼
┌─────────────────────────────┐
│  Tokenize & Extract         │
├─────────────────────────────┤
│  Keywords: ["Go"]           │
│  Actions: ["리뷰"]          │
│  File refs: []              │
│  Context: []                │
└─────────────────────────────┘
```

### Pipeline resume and state (before scoring)

Explicit pipeline resume and state requests are decided before the general scoring: data-engineering pipelines (Airflow, dbt, Spark, Kafka, "data pipeline", 데이터 파이프라인) are excluded first and go to the data-engineering agents, not to `skill-pipeline`; then a request to resume a `/pipeline` workflow that it names ("auto-dev" or "auto dev") or calls a pipeline invokes `skill-pipeline` with `resume [name]`, and a question about its state invokes it with `status [name]` (arguments and behaviour: the `pipeline` skill).

A bare "resume" or "재개" with no pipeline context: ask what to resume.

### 2. Pattern Matching

Match extracted tokens against agent triggers:

```yaml
# For each entry in agent-triggers.yaml. The weights are those of R015 (`weights` in that file).
# Each category counts once, however many words or files match.
match_score = 0

# Keyword match: `keywords` holds one list per language. Join all of them; upper and lower case alike
all_keywords = entry.keywords.korean + entry.keywords.english
if any(keyword in all_keywords for keyword in user_keywords):
  match_score += 40

# File pattern match
if any(matches(file, entry.file_patterns) for file in user_file_refs):
  match_score += 30

# Action match: the verb itself, or its group in `action_verbs` ("검토" → review)
if any(action in entry.supported_actions for action in user_actions):
  match_score += 20

# Context bonus
if entry == recent_agent:
  match_score += 10
```

"Go" and "golang" in one request are one keyword match, and two Go files are one file match. One word can count in two categories: "리뷰" is a keyword of `dev-lead` and an action. Every confidence in this skill comes from this calculation; there is no other start value.

### 3. Confidence Calculation

```
confidence = min(100, match_score)
```

**Language/framework precedence**: when a language agent and a framework or service agent both match (Go and Go backend, Python and FastAPI/Django, TypeScript and NestJS/Express, Java and Spring Boot), the framework or service agent wins only if the request matches a keyword or file pattern that the language agent does not list (or otherwise asks for a service of that kind); otherwise the language agent wins.

**Go service clues**: "HTTP server", "gRPC", "microservice", "gin", "echo" and "fiber" count as `be-go-backend-expert` keywords (`go_context_keywords`) only when the request names Go (go, golang, 고, 고랭) or gives Go files (`*.go`, `go.mod`) and a server or service is being built; decide that before the two Go agents are compared. So "Go gRPC server" goes to `be-go-backend-expert`; a Go CLI that is only a gRPC client, and a plain `*.go` file, go to `lang-golang-expert`; if the server or client role is unclear, ask; and "grpc server" without Go selects neither Go agent.

### 4. Decision

```
if confidence >= 90:
    auto_execute()
elif confidence >= 70:
    request_confirmation()
else:
    list_options()
```

## Detection Patterns

### Keyword Patterns

```yaml
# Korean keywords
korean:
  - "고" → go
  - "파이썬" → python
  - "러스트" → rust
  - "타입스크립트" → typescript

# Action verbs (Korean): one or two for each group of `action_verbs`, which has all of them
actions_kr:
  - "리뷰" → review
  - "확인" → review
  - "분석" → analyze
  - "생성" → create
  - "만들어" → create
  - "수정" → fix
  - "리팩토링" → refactor
  - "설명" → explain
  - "재개" → resume
  - "배포" → deploy
```

### File Pattern Matching

```yaml
patterns:
  go: ["*.go", "go.mod", "go.sum"]
  python: ["*.py", "requirements.txt", "pyproject.toml", "setup.py"]
  rust: ["*.rs", "Cargo.toml"]
  typescript: ["*.ts", "*.tsx", "tsconfig.json"]
  kotlin: ["*.kt", "*.kts", "build.gradle.kts"]
```

## Output Format

### High Confidence

```
[Intent Detected]
├── Input: "Go 코드 리뷰해줘: main.go"
├── Agent: lang-golang-expert
├── Confidence: 90%
└── Reason: "Go" keyword (40) + main.go file (30) + "리뷰" action (20)

┌─ Agent: lang-golang-expert (sw-engineer)
└─ Task: Code review
```

### Medium Confidence

```
[Intent Detected]
├── Input: "fastapi app.py 봐줘"
├── Detected: be-fastapi-expert (?)
├── Confidence: 70%
└── Alternatives available

Select agent:
  1. be-fastapi-expert (70%)
  2. lang-python-expert (30%)
  3. de-spark-expert (30%)

Choice [1-3, or agent name]:
```

### Override

```
[Override Detected]
├── Input: "@lang-python-expert review api.py"
├── Agent: lang-python-expert (explicit)
└── Bypassing intent detection

┌─ Agent: lang-python-expert (sw-engineer)
└─ Task: Review api.py
```

## Integration

### With Secretary

```
Secretary uses this skill to:
1. Parse incoming user requests
2. Detect intent and select agent
3. Display reasoning
4. Handle confirmations
5. Route to selected agent
```

### With Agent Triggers

```
Load triggers from:
.claude/skills/intent-detection/patterns/agent-triggers.yaml

Each agent defines:
- keywords (language names, tech terms)
- file_patterns (extensions, config files)
- supported_actions (English action names)

The weights are the same for every entry: `weights` at the top of the file.
```

### With Skill Triggers

```
Skill triggers are defined in agent-triggers.yaml alongside agent triggers.
Each skill trigger has a `routing_rule` field that specifies which skill to invoke.

When a skill trigger matches:
1. Settle the candidate first. If the `routing_rule` says "when installed", check that
   `.claude/skills/<skill>/SKILL.md` exists. If it does not, the alternative that the rule names
   is the candidate from here on. Never show, offer or invoke the missing skill. The same goes
   for every skill in a list of alternatives.
2. Display the intent detection output with the name of the candidate
3. Act on the confidence (R015):
   - >= 90%: invoke the candidate, a skill via Skill tool instead of spawning an agent
   - 70-89%: confirm with the user and show alternatives, then invoke the candidate
   - < 70%: list the candidates for user selection

Skill triggers use the `skill-` prefix in their YAML key to distinguish
from agent triggers.
```

## Error Handling

### No Match (< 30% confidence)

**Generic task** (no identifiable domain):
```
[Intent Unclear]
├── Input: "도와줘"
├── Confidence: < 30%
└── Too generic to detect intent

How can I help? Please be more specific:
- What type of task? (review, create, fix, ...)
- What language/technology? (Go, Python, ...)
- What file or project?
```

**Specialized task with identifiable domain** (keywords/files detected but no matching agent):
```
[No Matching Agent]
├── Input: "Ruby 모듈 리뷰해줘"
├── Domain: ruby (detected from keywords)
├── Matching Agent: none
└── Action: Trigger dynamic agent creation

→ Delegating to mgr-creator with context:
  domain: ruby
  keywords: ["ruby", "모듈"]
  file_patterns: ["*.rb"]
```

### Ambiguous Match

```
[Intent Ambiguous]
├── Input: "코드 리뷰"
├── Top matches:
│   ├── skill-code-review, dev-lead: 60% each (keyword + "리뷰" action)
│   └── Language experts: 20% each ("리뷰" action only)
└── Need file context or language hint

Specify the language or provide a file path.
```

## Configuration

```yaml
intent_detection:
  enabled: true
  auto_execute_threshold: 90
  confirm_threshold: 70
  show_reasoning: true
  max_alternatives: 3
  korean_support: true
```

## Research Intent Routing

When a research/information gathering intent is detected:

### Detection Keywords

```yaml
# Korean
korean:
  - "조사" → research
  - "검색" → search
  - "리서치" → research
  - "탐색" → explore
  - "찾아" → look up
  - "알아봐" → find out
  - "자료" → gather materials
  - "정보 수집" → gather information

# English
english:
  - "research"
  - "investigate"
  - "search for"
  - "look up"
  - "gather information"
```

### Routing Logic

```
Research intent detected → act on the confidence (R015)
   - >= 90%: use Claude's WebFetch/WebSearch
   - 70-89%: confirm with the user and show alternatives, then use WebFetch/WebSearch
   - < 70%: list options
→ Orchestrator handles directly or via general-purpose agent
```

### Confidence Scoring

| Factor | Weight | Example |
|--------|--------|---------|
| Research keyword match | +40 | "조사해줘", "research" |
| Action verb match | +20 | "찾아", "investigate" |
| URL/topic present (in place of the file pattern) | +30 | specific URL or topic mentioned |
| Context (previous research) | +10 | follow-up research request |

### Output Format

```
[Intent Detected]
├── Input: "{user input}"
├── Workflow: research-workflow
├── Confidence: {percentage}%
├── Method: WebFetch/WebSearch
└── Reason: {explanation}
```

Pass `mode: "bypassPermissions"` on Agent calls for compatibility: it is required on CC < 2.1.212 (the per-call default, `acceptEdits`, overrides agent frontmatter `permissionMode`) and ignored on 2.1.212+, where subagents inherit the parent session's permission mode (agent frontmatter `permissionMode` applies only when the parent is in `default` or `dontAsk`, and never raises the mode to `bypassPermissions`). Verify the effective mode before unattended runs: see R010 "Universal bypassPermissions".
