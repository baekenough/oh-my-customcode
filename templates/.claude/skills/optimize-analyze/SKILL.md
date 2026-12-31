---
name: optimize-analyze
description: Analyze bundle size and performance metrics; --report writes a graded report with a baseline comparison
scope: core
argument-hint: "[target] [--verbose] [--report [--baseline <file>] [--format text|json|markdown]]"
user-invocable: true
---

# Bundle Analysis Skill

Analyze bundle size and performance metrics for web applications.

## Arguments

```
target           Build output path or project root (optional, auto-detects)
```

## Options

```
--verbose, -v    Show detailed analysis
--report         Write a graded report (see 「Report」)
--baseline       Only with --report: compare against a previous report
--format         Only with --report: output format (text, json, markdown)
                 Default: text
```

## Workflow

```
1. Identify build tool (webpack, vite, rollup, esbuild)
2. Locate build output
3. Analyze bundle composition
4. Calculate size metrics
5. Identify large dependencies
6. Detect unused code/exports
7. Generate analysis report
```

## Output

- Total bundle size
- Size breakdown by chunk/module
- Top dependencies by size
- Tree-shaking status
- Dead code detection
- Optimization recommendations

## Report (`--report`)

```
1. Run the full analysis above
2. Collect all metrics
3. Compare against baseline (if provided)
4. Calculate performance scores
5. Generate recommendations
6. Format report
```

Mark every number that was not measured as an estimate.

### Report Sections

| Section | Content |
|---------|---------|
| Bundle Analysis | Total size (raw and gzipped), chunk breakdown, dependency tree |
| Performance Metrics | Estimated load times, Core Web Vitals impact, build performance |
| Code Quality | Tree-shaking effectiveness, dead code percentage, duplicate code detection |
| Recommendations | High impact optimizations, quick wins, long-term improvements |
| Comparison (if baseline) | Size delta, performance delta, trend analysis |

### Report Output

- Formatted report in requested format
- Performance grade (A-F)
- Priority action items

## Examples

These are calls of this skill in Claude Code, not shell commands:

```text
# Analyze current project
/optimize-analyze

# Analyze specific output directory
/optimize-analyze ./dist

# Verbose analysis
/optimize-analyze --verbose

# Report of the current project
/optimize-analyze --report

# Compare against previous report
/optimize-analyze --report --baseline ./previous-report.json

# Markdown report
/optimize-analyze --report --format markdown
```
