---
title: Spring Boot Best Practices
type: skill
updated: 2026-12-31
sources:
  - .claude/skills/springboot-best-practices/SKILL.md
related:
  - [[be-springboot-expert]]
  - [[guides/kotlin]]
  - [[java-best-practices]]
---

# Spring Boot Best Practices

Spring Boot 4.2 patterns for enterprise Java 25 applications (checked 2026-12-31).

## Overview

Reference patterns for Spring Boot: layered architecture (controller/service/repository/model/dto/config/exception), constructor injection with `@RequiredArgsConstructor`, `@RestController` + `@RequestMapping`, `@Transactional` at service level, Spring Data JPA, `@RestControllerAdvice` for global exception handling, profile-based YAML configuration, Spring Security with `SecurityFilterChain`, and `@WebMvcTest`/`@DataJpaTest`/`@SpringBootTest` testing, with `@MockitoBean` for mocks and the `spring-boot-starter-webmvc-test` / `-data-jpa-test` starters. Used by `be-springboot-expert`.

## Key Details

- **Scope**: core
- **User-invocable**: no
- **Effort**: not specified

## Relationships

- **Used by agents**: [[be-springboot-expert]]
- **Related skills**: [[guides/kotlin]], [[java-best-practices]], [[guides/postgres]]
- **See also**: guides/springboot-best-practices/

## Sources

- `.claude/skills/springboot-best-practices/SKILL.md` — skill definition
- Content-drift resync 2026-12-31 (v2.0.52, #2148 stage 2): links to merged or removed skills point to their successors.
