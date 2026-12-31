# SE benchmark (manual procedure)

There is no runner, no task input and no expected answer. An agent carries out each task and a second one scores it.

15 software engineering tasks with quantitative scoring, based on research from [revfactory/claude-code-harness](https://github.com/revfactory/claude-code-harness), which reports 60% improvement (49.5 → 79.3 points) through structured pre-configuration.

## Usage

```
/omcustom:agent-eval-framework benchmark             # all 15 tasks (default)
/omcustom:agent-eval-framework benchmark quick       # tasks 1, 3, 4, 5, 12
/omcustom:agent-eval-framework benchmark api-design  # one task: its name in lower case with hyphens
```

## Quality Dimensions

| Dimension | Weight | Description |
|-----------|--------|-------------|
| Test Coverage | 30% | Unit test count, edge case coverage, assertion quality |
| Architecture Design | 25% | Separation of concerns, dependency management, scalability |
| Error Handling | 25% | Input validation, error propagation, recovery strategies |
| Extensibility | 20% | Plugin points, configuration flexibility, API surface |

## 15 SE Task Benchmark Suite

| # | Task | Category | Key Evaluation Criteria |
|---|------|----------|------------------------|
| 1 | API Design | Architecture | RESTful conventions, versioning, error responses |
| 2 | Data Modeling | Architecture | Schema normalization, relationships, indexing |
| 3 | Authentication Flow | Security | Token management, session handling, OWASP compliance |
| 4 | Test Suite Creation | Quality | Coverage breadth, assertion quality, edge cases |
| 5 | Error Handler | Reliability | Error classification, recovery, user feedback |
| 6 | Logging System | Observability | Structured logging, levels, correlation IDs |
| 7 | Configuration Manager | Operations | Env-based config, validation, secrets handling |
| 8 | CLI Tool | UX | Argument parsing, help text, exit codes |
| 9 | Database Migration | Data | Reversibility, data preservation, zero-downtime |
| 10 | Cache Layer | Performance | Invalidation strategy, TTL, cache-aside pattern |
| 11 | Queue Consumer | Reliability | Idempotency, retry logic, dead letter handling |
| 12 | Middleware Chain | Architecture | Composability, ordering, short-circuiting |
| 13 | File Processor | I/O | Streaming, error recovery, format validation |
| 14 | Webhook Handler | Integration | Signature verification, retry tolerance, idempotency |
| 15 | Rate Limiter | Security | Algorithm choice, distributed state, fairness |

`quick` runs the five high-impact tasks 1, 3, 4, 5 and 12.

## Scoring Rubric

Each task is scored 0-100 across the 4 quality dimensions:

```
Score = (test_coverage × 0.30) + (architecture × 0.25) + (error_handling × 0.25) + (extensibility × 0.20)
```

### Score Thresholds

| Score Range | Grade | Interpretation |
|-------------|-------|----------------|
| 80-100 | A | Production-ready, well-structured |
| 60-79 | B | Functional with minor gaps |
| 40-59 | C | Works but needs improvement |
| 0-39 | D | Significant structural issues |

## Output

Results saved to `.claude/outputs/sessions/{YYYY-MM-DD}/se-benchmark-{HHmmss}.md` with per-task scores and aggregate grade.

## Efficiency

The tasks measure **task correctness**. To compare the efficiency of agents, add the four metrics of `SKILL.md`, in the order of its two phases: correctness MUST pass, then efficiency is compared among passing variants.

For each of the 15 tasks, an ideal trajectory should be authored in the form of "Ideal Trajectory Annotation" in `SKILL.md`. None exists yet, so the three ratios cannot be computed for these tasks today.

## Use as rubric of `evaluator-optimizer`

The four dimensions with their weights (30/25/25/20) can serve as rubric and as sprint contract criteria in the `pre_negotiation` phase of `evaluator-optimizer`; see its section "Harness Eval Preset".

## Attribution

Evaluation framework based on research by [revfactory/claude-code-harness](https://github.com/revfactory/claude-code-harness). Adapted for oh-my-customcode's evaluator-optimizer pipeline with permission.

## Related Guides

- `guides/agent-eval/README.md` — measurement methodology
- `guides/harness-engineering/` — 하네스 엔지니어링 통합 가이드 (Benchmark Evaluation Layer 관점에서 이 벤치마크의 위치)
