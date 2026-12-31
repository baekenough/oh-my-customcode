---
name: optimize-bundle
description: Apply bundle size optimizations
scope: core
argument-hint: "[--dry-run] [--safe]"
disable-model-invocation: true
user-invocable: true
---

# Bundle Optimization Skill

Apply bundle size optimizations to reduce build output and improve performance.

## Options

```
--dry-run        Show what would be changed; no file is written, nothing is handed over
--safe           Only apply safe, reversible optimizations
```

## Workflow

```
1. Run full bundle analysis
2. Identify optimization opportunities
3. Prioritize by impact and risk
4. Hand over the change list (with --dry-run: show it and stop)
5. Rebuild after the changes are in
6. Verify improvements
7. Report before/after metrics
```

tool-optimizer does these steps but does not make the changes, because it must not modify source code: the orchestrator delegates the list from step 4 to the specialist for the project's language or framework (for example lang-typescript-expert or fe-vercel-agent), and then sends tool-optimizer back for steps 5-7.

## Optimization Levels

### Safe
- Configure code splitting
- Enable tree-shaking for ESM
- Add terser/minification
- Configure chunk optimization

### Moderate
- Replace heavy dependencies with lighter alternatives
- Add dynamic imports for routes
- Configure asset optimization

### Aggressive
- Remove unused dependencies
- Inline small modules
- Configure aggressive minification

## Output

- Applied changes list
- Before/after size comparison
- Build time comparison
- Risk assessment for each change

## Examples

These are calls of this skill in Claude Code, not shell commands:

```text
# Apply all safe optimizations
/optimize-bundle

# Preview changes without applying
/optimize-bundle --dry-run

# Only apply safe optimizations
/optimize-bundle --safe
```
