---
name: claude-code-bible
description: Fetch Claude Code official documentation. Use when updating local reference docs or checking official spec.
scope: core
user-invocable: true
argument-hint: "update [--force]"
---

# Claude Code Bible

Official documentation reference management for Claude Code.

## Purpose

Maintain up-to-date local copies of Claude Code official documentation.

## Commands

### /claude-code-bible update

Fetch the latest documentation from code.claude.com.

**What it does:**
- Fetches `https://code.claude.com/docs/llms.txt`
- Extracts all documentation URLs from the llms.txt content
- Saves each page as UTF-8 Markdown and adds numeric suffixes if filenames collide
- Records the update time only after saving every page in a nonempty index
- Respects a 24-hour cache (skip if fresh, unless `--force` used)

**Usage:**
```bash
# Fetch latest docs (skip if cached < 24h)
node .claude/skills/claude-code-bible/scripts/fetch-docs.cjs

# Force update even if cache is fresh
node .claude/skills/claude-code-bible/scripts/fetch-docs.cjs --force

# Custom output directory
node .claude/skills/claude-code-bible/scripts/fetch-docs.cjs --output /path/to/output
```

**Default output location:**
```
~/.claude/references/claude-code/
├── llms.txt              # Master index
├── last-updated.txt      # ISO timestamp
├── <doc-name>.md         # Individual doc pages
└── ...
```

**Exit codes:**
- `0` when all pages are saved or the cache is fresh
- `1` when any page fails, the index contains no documentation URLs, or a fatal error stops the update

## Implementation Notes

### Fetch Script (fetch-docs.cjs)

**Features:**
- Uses the built-in Node.js modules `https`, `fs`, `path` and `os`
- Follows up to 10 redirects and resolves relative locations against the current URL
- Respects server with 200ms delay between requests
- 24-hour cache to avoid unnecessary fetches
- Comprehensive error reporting

**Cache behavior:**
- Skips the update when `last-updated.txt` is less than 24 hours old unless you pass `--force`
- Writes the timestamp only after all pages in a nonempty index are saved
- Removes any previous timestamp if a page fails or the index has no URLs, even during a forced update
- One page that always fails keeps the cache from becoming fresh. The next run retries every page.

**Error handling:**
- Reports HTTP status codes and the URLs of failed pages
- Continues with the remaining pages and keeps successful downloads
- Prints the download and failure counts, lists failed pages and exits with code `1` if any page failed

## Integration with Other Skills

### update-docs
- Should update local docs first: `/claude-code-bible update`

### dev-review
- Can reference official docs for best practices

## Benefits

1. **Up-to-date**: Always have latest documentation locally
2. **Offline access**: Work with docs even without internet
3. **Learning**: Reference official patterns when creating new components

## Notes

- The fetch script is production-ready and can be used immediately
- Consider running `/claude-code-bible update` weekly to stay current
