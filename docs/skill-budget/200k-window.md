# Skill Descriptions in a 200K Context Window

This page is for sessions with a 200K window: a 200K model such as Haiku 4.5, or a session with the 1M window turned off (`CLAUDE_CODE_DISABLE_1M_CONTEXT=1`). Nothing here shows a reason to change these settings in a 1M window.

## What happens

Claude Code gives the skill list a budget, by default 1% of the context window. In a 200K window, the built-in skills nearly use it up. In the measurement, all descriptions of this repository's skills were dropped and only the names remained.

The hit rate (Claude's first skill call was the expected skill) fell from 72% in a 1M window to 48% in a 200K window (measured).

## Two settings that help

Both are Claude Code settings; see the [settings reference](https://code.claude.com/docs/en/settings-reference). oh-my-customcode does not set either one. Whether to use one is your decision.

Measured in a 200K window:

| Setting | Hit rate | Input tokens | Wrong skill picked (runs) |
|---------|----------|--------------|---------------------------|
| Default | 48% (66/138) | 8,506 | 14 |
| `skillListingMaxDescChars: 60` | 62% (86/138) | 7,293 | 4 |
| `skillListingBudgetFraction: 0.04` | 70% (64/92) | about 3,400 more per session (11,932) | 1 |
| For comparison: 1M window, default | 72% (100/138) | 11,932 | 1 |

### `skillListingMaxDescChars: 60`

- **Gain**: descriptions come back. The hit rate rises from 48% to 62%, and input falls from 8,506 to 7,293 tokens (measured).
- **Cost**: each description is cut to 60 characters, and this shortens built-in skills too. In a 1M window the setting makes things worse: 72% to 60% (measured). Remove it if you go back to 1M.

### `skillListingBudgetFraction: 0.04`

- **Gain**: the hit rate rises from 48% to 70% (measured).
- **Cost**: about 3,400 more tokens per session (measured). The value `0.04` was tried with this repository's skills and the built-in skills only. With many plugins it may be too small.

## Limits of these numbers

- **The skill set has changed.** The measurements were made before v2.0.52 with 115 skills. There are now 96 (77 in a new install), so your numbers may differ.
- **More hits mean that skills are called more often.** That results get better was not shown.
- **Test conditions**: 2026-12-30, Claude Code 2.1.358, Sonnet 5.6 only, run with `claude -p`. Only the skill frontmatter was copied into a temporary project, without CLAUDE.md, rules or agents. A hook recorded the first skill call and blocked it, so no skill ran.
- **Requests**: 52, of which 46 needed a skill, with no tool other than the skill tool. The hit rates count those 46. Most rows have 138 runs (three per request); the `0.04` row has 92.
- Behavior may change with the Claude Code version and the model.
- The two settings together were not measured, and neither was `0.04` in a 1M window.

## Related

- [Skill budget research](./research.md): reducing the skill list per agent spawn (April 2026).
