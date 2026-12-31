---
name: omcustom:wiki
description: Generate and maintain a persistent codebase wiki — LLM-built interlinked markdown knowledge base (Karpathy LLM Wiki pattern)
scope: core
version: 1.0.0
user-invocable: true
argument-hint: "[ingest|query|lint] [args...]"
effort: high
---

<!-- Inspired by Andrej Karpathy's "LLM Wiki" pattern:
     https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f
     Core idea: the LLM incrementally builds and maintains a persistent wiki of
     interlinked markdown files — a compounding artifact that grows richer over time. -->

# Wiki Skill

Builds and maintains a persistent, interlinked markdown wiki for the project codebase. Each run is incremental — only pages whose sources changed are rewritten. Over time the wiki becomes the fastest path to codebase understanding for both humans and LLMs.

## Usage

```
/omcustom:wiki                          # Full wiki generation / incremental update
/omcustom:wiki ingest <path>            # Ingest a specific file or directory
/omcustom:wiki ingest .claude/agents/  # Ingest all agent definitions
/omcustom:wiki query <question>         # Query the wiki with natural language
/omcustom:wiki lint                     # Health check — orphans, broken refs, stale pages
```

## Wiki Directory Structure

The wiki lives at `wiki/` in the project root (git-tracked). Create on first run if absent.

```
wiki/
├── index.yaml                 # Structured content catalog — YAML for machine-parseable page index
├── log.jsonl                  # Append-only operation log — one JSON object per line
├── .source-hashes.json        # SHA-256 of every source at the last sync (written by Step 6)
├── architecture/              # Architecture & design pages
├── agents/                    # Agent documentation pages
├── skills/                    # Skill documentation pages
├── rules/                     # Rule analysis pages
├── guides/                    # Guide summary pages
├── workflows/                 # Workflow & process pages
└── concepts/                  # Cross-cutting concept pages
```

## Operations

### Default — Full Wiki Generation / Incremental Update

Invoked with `/omcustom:wiki` (no arguments).

**Step 1 — Know the sources**

These are the sources. Do not read them yet: the snapshot of Step 2 comes first.
- `.claude/agents/*.md` — all agent definitions
- `.claude/skills/*/SKILL.md` — all skill definitions, with the other `*.md` files in the folder of each skill
- `.claude/rules/*.md` — all rule files
- `guides/*/` — all guide directories, with every file in them: one page covers the whole folder
- `.claude/skills/pipeline/workflows/**` — workflow definitions, for the page of the `pipeline` skill
- `CLAUDE.md` — project overview, for `wiki/architecture/overview.md`

The manifest of Step 2 records these files. When one of them changes, read that file, also when it is the second document of a guide or a part of a workflow.

**Step 2 — Determine what needs updating (incremental mode)**

Compare the content of the sources, not dates (R022): `wiki/.source-hashes.json` holds the SHA-256 of every source at the last sync. Run this command before any source is read. It prints each source that is new, changed or deleted since then, and writes nothing in the project. Its last line names the snapshot: the hashes of all sources at this moment, in a temporary folder. Step 6 needs it.

```bash
(
  set -e
  manifest=wiki/.source-hashes.json
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/omcustom-wiki.XXXXXX")
  keep=
  trap '[ ! -e "$tmp/old.json" ] || rm "$tmp/old.json"
    [ -n "$keep" ] || { [ ! -e "$tmp/snapshot.json" ] || rm "$tmp/snapshot.json"; rmdir "$tmp"; }' EXIT
  bash .github/scripts/lib/source-hash.sh generate "$tmp/snapshot.json"
  if [ -e "$manifest" ]; then
    cp "$manifest" "$tmp/old.json"
  else
    echo '{}' >"$tmp/old.json" # first run: every source is new
  fi
  for name in old snapshot; do
    if ! jq -es 'length == 1 and (.[0] | type) == "object"' "$tmp/$name.json" >/dev/null; then
      echo "no valid manifest: $name" >&2
      exit 1
    fi
  done
  found=$(jq -rn --slurpfile old "$tmp/old.json" --slurpfile now "$tmp/snapshot.json" \
    '$old[0] as $o | $now[0] as $n | ($o + $n) | keys[] | select($o[.] != $n[.])
      | (if $o[.] == null then "new" elif $n[.] == null then "deleted" else "changed" end) + " " + .')
  if [ -z "$found" ]; then
    echo "no source changed"
  else
    printf '%s\n' "$found"
    keep=1
    echo "snapshot $tmp/snapshot.json"
  fi
)
```

Only exit code 0 is a result. With any other exit code the comparison failed, for example because the script could not list or read every source, or because the manifest is damaged: report it, change no page and do not reseed.

Step 6 removes the snapshot and its folder. When Step 6 does not follow or fails, for example after a check only or when the run stops in between, the agent that ran this command removes both: `rm <snapshot>`, then `rmdir` of its folder.

| Printed | What to do |
|---------|------------|
| `new`, `changed` | Write the page of that source again. For `CLAUDE.md` that is `wiki/architecture/overview.md`, for a workflow file `wiki/skills/pipeline.md`. A guide is one line for its whole folder, also when a file in it was renamed |
| `deleted` agent, skill (`SKILL.md`), rule or guide | Check that the source really does not exist (`[ ! -e <source> ]`). Then delete its page, its entry in `index.yaml` and the links to it in other pages. Name the page in the summary and count it in `pages_deleted` |
| `deleted` other file of a skill | If the `SKILL.md` still exists: write the page of the skill again and remove the file from its `sources:`. If it is gone too, the line above covers the whole folder |

Group the lines by page first, so that each page is written or deleted once. Also write every page that does not yet exist for an existing source.

A file below a skill folder that is not `SKILL.md` belongs to the page of that skill, `wiki/skills/<skill>.md`. It needs no page of its own; the `sources:` of the skill's page may name it.

The `updated` field is information for readers; it does not decide.

If the script does not exist (projects other than the oh-my-customcode source repo), there is no manifest. Compare each source, or the folder of a skill or guide, with the last commit of its page:

1. `git log -1 --format=%H -- <page>` gives the commit. No output: the page is not committed yet, so read its source in full and write it again.
2. `git status --porcelain --untracked-files=all -- <source>` lists files that git does not track yet (`??`): treat them as `new`. `git diff` does not show them.
3. `git diff --quiet <commit> -- <source>`: 0 means the same, 1 means `changed`. Any other exit code is a failed comparison: report it and leave the page as it is.

A page whose source no longer exists is treated as `deleted`.

On first run (no `wiki/`, or no manifest although the script exists), generate all pages. The command above then prints every source as `new`, and Step 6 writes the first manifest. A manifest that exists but is damaged is no first run: the command fails.

**Step 3 — Generate wiki pages (parallel, per R009)**

All `wiki/` writes go through the `wiki-curator` agent (R010, R022): this skill decides what to write, and `wiki-curator` writes the pages, `index.yaml` and the log. Split work by category across parallel `wiki-curator` agents (R009: default 4, hard cap 5), and tell each of them that it works in parallel: it writes only the pages of its own category and skips its default `index.yaml` and `log.jsonl` updates.

| Batch | Categories |
|-------|------------|
| Batch 1 | agents/, skills/ |
| Batch 2 | rules/, guides/ |
| Batch 3 | architecture/, workflows/, concepts/ |

Each `wiki-curator`:
1. Reads its assigned source files
2. Creates or updates wiki pages following the Wiki Page Format below
3. Writes pages to the correct subdirectory
4. Leaves `index.yaml`, `log.jsonl` and other categories' pages unchanged

**Step 4 — Update index.yaml**

After all category agents have finished, one `wiki-curator` regenerates `index.yaml` with the current page list and the numbers in `meta` (see [index.yaml Format](#indexyaml-format)).

**Step 5 — Append to log.jsonl**

That same `wiki-curator` appends one line (see [log.jsonl Format](#logjsonl-format)) with `operation: "full_update"`, `target: "all"`, the page counts, and `details.sources_scanned`.

**Step 6 — Reseed the manifest (last write)**

After every source that Step 2 printed was handled, that same `wiki-curator` runs the command below, if the script exists. Fill in the path that Step 2 printed; the orchestrator passes it on. Without this step, the sync check keeps reporting the updated pages as stale. Never run it before the pages are updated: it would mark old pages as current. The target is always `wiki/.source-hashes.json`, never `templates/manifest.json`. If the command fails, the old manifest stays as it is: report the error, and do not report the update as complete.

```bash
(
  set -e
  snapshot="{snapshot}"
  target=wiki/.source-hashes.json
  if [ -d "$target" ] || ! jq -es 'length == 1 and (.[0] | type) == "object" and (.[0] | length) > 0' "$snapshot" >/dev/null; then
    echo "not recorded: $target is a folder, or there is no valid snapshot at $snapshot" >&2
    exit 1
  fi
  cp "$snapshot" "$target.new"
  mv -f "$target.new" "$target"
  rm "$snapshot"
  rmdir "$(dirname "$snapshot")"
)
```

Record this snapshot, never newly made hashes: a source that changed again while its page was written would then look up to date. With the snapshot it is printed as `changed` the next time. So run the command of Step 2 once more at the end. What it prints changed during this run: update those pages in the same way with the new snapshot, or report them.

**Step 7 — Display summary**

```
[wiki] Full update complete
├── Created: N new pages
├── Updated: M pages
├── Deleted: D pages (source gone): <names>
├── Unchanged: K pages
└── Index: wiki/index.yaml
```

---

### `ingest <path>` — Targeted Ingest

Ingest one or more specific files or a directory. Useful after adding a new agent or skill.

**Step 1** — First run the command of the full update's Step 2, and keep the path of the snapshot. If it fails, stop and report it. Then read the specified path(s). If a directory, read all files within that Step 1 of the full update names.

**Step 2** — For each source file, determine which wiki pages it should affect:
- Direct page: the primary page for that entity
- Cross-reference pages: pages that link to or depend on this entity

A single source file typically affects 5–15 wiki pages (primary + all pages that reference it).

**Step 3** — Delegate to `wiki-curator` to update affected wiki pages: rewrite cross-reference sections in related pages, update the primary page with new content.

**Step 4** — Update `index.yaml` if new pages were created.

**Step 5** — Append to `log.jsonl` (via `wiki-curator`): `operation: "ingest"`, `target: "<path>"`, `pages_created`, `pages_updated`, and `details`.

**Step 6** — Reseed the manifest with that snapshot (full update, Step 6). It records all sources at once. If Step 1 printed a source that this run did not ingest, ingest that one too, or report it, leave the manifest as it is and remove the snapshot.

---

### `query <question>` — Wiki Query

Answer a natural language question using wiki content as the knowledge base.

**Step 1** — Read and parse `wiki/index.yaml` to identify the 3–7 most relevant pages for the question.

**Step 2** — Read those pages in parallel (R009).

**Step 3** — Synthesize a direct answer. Cite specific wiki pages inline: `[wiki/agents/mgr-creator.md]`.

**Step 4** — If the synthesized answer itself is a valuable insight not captured in any existing page, offer: `"This synthesis could be saved as a new wiki page. Save it? [Y/n]"`

If yes, delegate to `wiki-curator` to create the page in `wiki/concepts/`.

**Step 5** — Append to `log.jsonl` (via `wiki-curator`): `operation: "query"`, `target: "<question>"`, `pages_created`, `pages_updated`, and `details` (`pages_consulted`, `coverage`, `new_concept_page`). The query log line is a `wiki/` write like any other, with no exception. For the exact `jq` command, see the `wiki-rag` skill, "Step 6: Log Query".

---

### `lint` — Wiki Health Check

**Step 1 — Collect inventory**

- All wiki pages: glob `wiki/**/*.md` (index.yaml and log.jsonl are not pages)
- All links within wiki pages: extract `[[...]]` wikilinks and `[text](path)` markdown links
- All source files: scan `.claude/agents/`, `.claude/skills/`, `.claude/rules/`, `guides/`

**Step 2 — Run checks**

| Check | How to Detect |
|-------|---------------|
| Orphan pages | Wiki pages with zero inbound links from other wiki pages |
| Broken cross-references | `[[page-name]]` or `(path)` link targets that don't exist in `wiki/` |
| Stale pages | Source content differs from the hash in `wiki/.source-hashes.json` (full update, Step 2; remove the snapshot afterwards) |
| Missing pages | Source entities that exist in codebase but have no corresponding wiki page |
| Contradictions | Pages that make conflicting claims about the same entity (heuristic: search for conflicting status/count statements) |

**Step 3 — Report findings**

```
[wiki lint] Health check results
├── Orphan pages (N): wiki/agents/old-agent.md, ...
├── Broken refs (N): wiki/skills/foo.md → [[missing-page]]
├── Stale pages (N): wiki/rules/r007.md (source hash differs from the manifest)
├── Missing pages (N): .claude/agents/new-agent.md has no wiki page
└── Contradictions (N): wiki/architecture/overview.md vs wiki/concepts/orchestration.md
```

**Step 4 — Suggest fixes**

For each category: suggest the command to fix (e.g., `/omcustom:wiki ingest .claude/agents/new-agent.md`).

**Step 5 — Append to log.jsonl**

`wiki-curator` appends one line with `operation: "lint"`, `target`, `pages_created`, `pages_updated`, and `details` (`orphans`, `broken_refs`, `stale`, `missing`, `contradictions`, `status`: `HEALTHY` or `NEEDS ATTENTION`).

---

## Wiki Page Format

Every wiki page follows this template exactly:

```markdown
---
title: Page Title
type: architecture|agent|skill|rule|guide|workflow|concept
updated: YYYY-MM-DD
sources:
  - path/to/source1.md
  - path/to/source2.md
related:
  - [[related-page-1]]
  - [[related-page-2]]
---

# Page Title

Brief description (1-2 sentences).

## Overview

Main content — purpose, key capabilities, design intent.

## Key Details

Specifics: configuration, fields, options, constraints.

## Relationships

- **Depends on**: [[page-a]], [[page-b]]
- **Used by**: [[page-c]]
- **See also**: [[page-d]]

## Sources

- `path/to/source.md` — what was extracted from this source
```

### Wikilink Style

Use BOTH formats for cross-references so the wiki is readable in Obsidian and in standard markdown viewers:

- Wikilinks (Obsidian-compatible): `[[page-name]]`
- Standard markdown links: `[Page Name](../category/page-name.md)`

Example: `[[mgr-creator]]` and `[mgr-creator](../agents/mgr-creator.md)`

---

## index.yaml Format

```yaml
# wiki/index.yaml — Machine-parseable wiki page index
# Updated by /omcustom:wiki after every operation

meta:
  updated: "2026-04-12"
  total_pages: 244      # pages in the folders below wiki/, without the pages in wiki/ itself
  total_sources: 263    # entries of the snapshot of Step 2
  counts:               # pages in wiki/<name>/, not the number of sources
    skills: 96
    agents: 49
    rules: 23
    guides: 46

pages:
  architecture:
    - file: architecture/overview.md
      title: System Architecture Overview
      summary: Three-layer structure and compilation metaphor
    - file: architecture/orchestration.md
      title: Orchestration
      summary: Main conversation as sole orchestrator with routing skills

  agents:
    - file: agents/lang-golang-expert.md
      title: Go Language Expert
      summary: Expert Go developer for idiomatic, performant Go code
    # ... one entry per agent

  skills:
    - file: skills/wiki.md
      title: Wiki Skill
      summary: Generate and maintain persistent codebase wiki
    # ... one entry per skill

  rules:
    - file: rules/r000.md
      title: "R000: Language & Delegation Policy"
      summary: Korean I/O, English files, delegation model
    # ... one entry per rule

  guides:
    - file: guides/golang.md
      title: Go Guide
      summary: Reference documentation for Go development
    # ... one entry per guide

  workflows:
    - file: workflows/development-workflow.md
      title: Development Workflow
      summary: Intent detection to implementation pipeline

  concepts:
    - file: concepts/compilation-metaphor.md
      title: Compilation Metaphor
      summary: Core design philosophy mapping software compilation to agent system
```

All numbers in `meta` are required: `verify-wiki-sync.sh` compares `total_pages` and the four `counts` with the files, and fails in CI when one is missing or wrong.

Advantages over markdown index:
- Machine-parseable: LLMs and scripts can filter by category, search by title
- Structured: each entry has file, title, summary as discrete fields
- Queryable: `yq '.pages.agents[] | select(.title | contains("Go"))'`

---

## log.jsonl Format

The wiki log is `wiki/log.jsonl`: append-only, one JSON object per line. The table below is for new rows. Older rows may differ (for example, `target` may hold a description of the work); leave them as they are.

| Field | Type | Meaning |
|-------|------|---------|
| `timestamp` | string | ISO-8601 UTC |
| `operation` | string | `full_update`, `ingest`, `query`, `lint`, or `content_drift_resync` |
| `target` | string | `all`, a file path, or the question text |
| `pages_created` | integer | Pages created (0 if none) |
| `pages_updated` | integer | Pages updated (0 if none) |
| `pages_deleted` | integer | Optional; only when pages were removed |
| `details` | object | Operation-specific values |

### Writing entries

`wiki-curator` adds one line at the end of the file and never rewrites existing lines:

```json
{"timestamp":"2026-04-12T10:00:00Z","operation":"full_update","target":"all","pages_created":231,"pages_updated":0,"details":{"sources_scanned":203}}
```

### Querying

```bash
# Recent operations
tail -n 10 wiki/log.jsonl | jq -c '{timestamp, operation, target, pages_created}'

# Operations by type
jq -s 'group_by(.operation) | map({operation: .[0].operation, count: length})' wiki/log.jsonl

# Operations per day
jq -r '.timestamp[0:10]' wiki/log.jsonl | sort | uniq -c
```

---

## Execution Rules

| Rule | Requirement |
|------|-------------|
| R000 | Wiki page content in English; user communication in Korean |
| R009 | Parallel agents for independent category batches (default 4 concurrent, hard cap 5) |
| R010 | Orchestrator delegates ALL wiki file writes to `wiki-curator` |
| R006 | Only SKILL.md is created by this skill; wiki pages are runtime artifacts |
| Git tracking | `wiki/` directory is git-tracked (not in .gitignore) |
| Incremental | On re-runs, skip pages whose source hash hasn't changed |
| R022 | An update ends with recording the snapshot of its start in `wiki/.source-hashes.json`, after the pages |
| First run | Create `wiki/` directory structure before writing any pages |
| log.jsonl | Always append; never delete or rewrite existing log entries |

### Parallel Execution Pattern (Full Update)

```
Orchestrator
├── [1] wiki-curator: agents/ category (reads .claude/agents/*.md, writes wiki/agents/*.md)
├── [2] wiki-curator: skills/ category (reads .claude/skills/*/SKILL.md, writes wiki/skills/*.md)
├── [3] wiki-curator: rules/ category (reads .claude/rules/*.md, writes wiki/rules/*.md)
└── [4] wiki-curator: guides/ category (reads guides/*/, writes wiki/guides/*.md)
  [wait for batch 1 to complete]
├── [5] wiki-curator: architecture/ + workflows/ + concepts/ (synthesizes from all sources)
  [wait for all category agents]
└── [6] one wiki-curator: index.yaml + log.jsonl update, then record the snapshot in .source-hashes.json
```

Agents [1]-[5] write only their own pages; only [6] writes `index.yaml`, `log.jsonl` and `.source-hashes.json`.

---

## What Makes a Good Wiki Page

A wiki page is NOT a file summary — it is a synthesized knowledge article. Good pages:

- **Explain purpose and design intent**, not just what fields exist
- **Show relationships** — what depends on this, what this depends on
- **Highlight non-obvious constraints** — gotchas, ordering requirements, exceptions
- **Cross-reference liberally** — 5–10 outbound links per page is healthy
- **Stay concise** — aim for 150–300 words of body text; tables over prose where possible

---

## Tips

- The wiki is just markdown — viewable in Obsidian, VS Code, GitHub, and any markdown renderer
- `wiki/index.yaml` acts as the LLM's "search engine" at moderate scale — keep it accurate
- Over time, the wiki becomes the fastest way to understand the codebase for new contributors and LLMs alike
- Run `lint` regularly (after major structural changes) to keep the wiki healthy
- When a query answer synthesizes something genuinely new, file it as a `concepts/` page — it compounds value
- `log.jsonl` is the audit trail of how the wiki evolved

## Integration

| Rule / Skill | Integration |
|--------------|-------------|
| R009 | Parallel agents for category batches; default 4 concurrent, hard cap 5 |
| R010 | All wiki writes delegated to `wiki-curator`; orchestrator reads only |
| R000 | Wiki content in English; responses to user in Korean |
| R013 | Ecomode auto-activates when 4+ parallel agents writing pages |
| R015 | Display operation plan with page counts before execution |
| result-aggregation | Aggregate per-batch page counts for final summary |
| update-docs | Complement: update-docs syncs CLAUDE.md counts; wiki syncs knowledge content |
