---
title: Spring Boot Best Practices
type: skill
updated: 2027-01-01
sources:
  - .claude/skills/springboot-best-practices/SKILL.md
related:
  - [[be-springboot-expert]]
  - [[java-best-practices]]
  - [[guides/springboot]]
  - [[guides/kotlin]]
---

# Spring Boot Best Practices

Spring Boot 4.2 patterns for enterprise Java 25 applications (checked 2027-01-01).

## Overview

Project decisions and version facts; the project's own settings and code win where they differ, except that secrets are always externalized. Reference implementations are in the skill's `examples/` folder.

- **Always**: constructor injection (`@RequiredArgsConstructor` with `final` fields), layered architecture, DTOs, global exception handling (`@RestControllerAdvice`), externalized config, security, layer-appropriate tests.
- **Layers**: controller (`@RestController`, `@Validated`, `ResponseEntity`), service (`@Transactional`, interface plus implementation), repository (Spring Data JPA), entity, dto, config, exception.
- **Config and security**: `@ConfigurationProperties`, `application-{profile}.yml`, sensitive values from environment variables, a `SecurityFilterChain`.
- **Tests**: `@WebMvcTest` and `@DataJpaTest` with their starters, `@SpringBootTest` for integration; `@MockitoBean` for mocks, since Boot 4 has no `@MockBean`.

Used by [[be-springboot-expert]].

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[be-springboot-expert]]
- **Related skills**: [[java-best-practices]]
- **See also**: [[guides/springboot]], [[guides/kotlin]], [[guides/java]]

## Sources

- `.claude/skills/springboot-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
- Content-drift resync 2027-01-01 (v2.0.53): the skill body was shortened to decisions and version facts.
