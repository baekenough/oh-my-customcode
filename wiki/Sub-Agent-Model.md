# Sub-Agent Model

Each sub-agent declares a model preference for its task type. Model specification is 3-tier — see [[wiki/rules/r006]] "3-tier model specification": Tier-1 native alias (`sonnet`/`opus`/`haiku`/`fable`/`inherit` in frontmatter; the four names, not `inherit`, also in the Agent-tool `model` param), Tier-2 full model ID (frontmatter only, recommended), Tier-3 Agent-tool `model` param enum (`sonnet`\|`opus`\|`haiku`\|`fable` — exactly these 4). Across 49 agents, **frontmatter** declares 41 `claude-sonnet-5-6` and five `claude-opus-5-6` full IDs (Tier 2), plus three `haiku` aliases (Tier 1). These are configured preferences, not measured runtime model selection.

| Model (frontmatter, Tier 1 or Tier 2) | Usage | Examples |
|------------------------------|-------|---------|
| `opus` (Tier-1 alias, CC-resolved — not pinned by this project) | Complex reasoning, architecture, legacy usage | Design analysis (legacy — project agents migrated to `claude-opus-5-6`) |
| `claude-opus-5-6` | Elevated reasoning, structural verification (default Opus on most plans and providers, v2.1.354+) | mgr-sauron, sec-codeql-expert, db-alembic-expert, de-pipeline-expert, infra-aws-expert |
| `sonnet` (Tier-1 alias, CC-resolved — not pinned by this project) | General tasks, legacy usage | Legacy — project agents migrated to `claude-sonnet-5-6` |
| `claude-sonnet-5-6` | General tasks | Agent creation, code generation, most language/backend agents |
| `haiku` (Tier-1 alias) | Fast, simple operations | File search, validation, mgr-supplier/sys-naggy/tracker-checkpoint |

> `sonnet5`/`opus5`/`opus48` are not real values in any tier — CC does not interpret them; a spawn using them fails.

## Parallel Execution

Claude Code selects the appropriate model and parallelizes independent tasks (4 concurrent sub-agents by default, hard cap 5). The `:model` suffix below is the **Agent-tool `model` param** (Tier 3) — this position accepts ONLY the 4-value enum (`sonnet`\|`opus`\|`haiku`\|`fable`), not full model IDs or `sonnet5`/`opus5`:

```
/create-agent
  |-- mgr-creator:sonnet       - agent scaffolding
  +-- mgr-supplier:haiku       - dependency check

/code-review
  |-- lang-golang-expert:sonnet - Go implementation
  |-- lang-python-expert:sonnet - Python implementation
  +-- qa-engineer:sonnet        - test generation
```

---

**See also:** [[Customization]] | [[Agents]]
