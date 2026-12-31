---
title: sec-codeql-expert
type: agent
updated: 2026-12-31
sources:
  - .claude/agents/sec-codeql-expert.md
related:
  - [[mgr-gitnerd]]
  - [[qa-engineer]]
---

# sec-codeql-expert

Security-focused code analyst using CodeQL for vulnerability detection, call graph analysis, SARIF output, CVE triage, and attack surface identification with OWASP/CWE-aligned findings.

## Overview

`sec-codeql-expert` performs static analysis using CodeQL against multi-language codebases (C/C++, JavaScript, Python, Java, Go). It prefers the CodeQL MCP server when available, falling back to the CLI (`codeql database create` → `codeql database analyze`). All findings reference CWE IDs, are assigned CVSS-informed severity levels, and include file:line locations with concrete remediation guidance. Output is SARIF-compatible for GitHub Advanced Security integration.

It does not change the sources it analyzes: fixes go into the report as guidance, and it writes only CodeQL databases, SARIF files, reports and its own memory. This is an instruction, not a technical limit, since Write, Bash and `memory` allow writing anywhere.

## Key Details

- **Model**: claude-opus-5-6
- **Domain**: devops
- **Tools**: Read, Write, Grep, Bash
- **Skills**: `cve-triage`, `adversarial-review`
- **Memory**: local (`.claude/agent-memory-local/sec-codeql-expert/`, git-untracked)
- **Effort**: high
- **Isolation**: none declared (the former `isolation: sandbox` was not a documented value)
- **Permission mode**: bypassPermissions (unattended execution, no per-call prompts)

## Report Format

```
[Finding] CWE-{id}: {title}
Severity: Critical | High | Medium | Low
Location: {file}:{line}
Remediation: {concrete fix guidance}
```

## Relationships

- **Depends on**: `cve-triage` skill, `adversarial-review` skill, CodeQL MCP server or CodeQL CLI
- **Used by**: `secretary-routing` (security audit requests), `/adversarial-review` command
- **See also**: [[qa-engineer]] (functional testing), [[mgr-gitnerd]] (CI/CD security gates), [[guides/security]] (security analysis patterns)

## Sources

- `.claude/agents/sec-codeql-expert.md` — agent definition
