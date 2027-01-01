---
name: springboot-best-practices
description: Spring Boot 4.2 patterns for enterprise Java 25 applications
scope: core
user-invocable: false
---

# Spring Boot

Project decisions and version facts for Spring Boot 4.2 on Java 25 (checked 2027-01-01, https://spring.io/projects/spring-boot/). The project's own settings and existing code win where they differ, except for secrets: they are always externalized. The files named below are reference implementations in `examples/`.

**Always**: constructor injection, layered architecture, DTOs, global exception handling, externalized config, proper security, layer-appropriate tests.

- **Layers**: controller (REST), service (business logic), repository (data access), model/entity, dto, config, exception.
- **Injection**: through the constructor. Use `@RequiredArgsConstructor` with `final` fields. Avoid field injection with `@Autowired`.
- **Controllers**: `@RestController` + `@RequestMapping`. Use `@Validated` for input, `ResponseEntity` for responses, proper HTTP status codes. `controller-example.java`
- **Services**: business logic, `@Transactional` boundaries, interface + implementation pattern. `service-example.java`
- **Data access**: Spring Data JPA; `@Query` or method names for custom queries; `@Entity` with proper JPA annotations. `repository-example.java`, `entity-example.java`
- **Exceptions**: `@RestControllerAdvice` for global handling; domain-specific exceptions with proper HTTP status mapping. `exception-handler-example.java`
- **Security**: Spring Security with a `SecurityFilterChain`, proper authentication and authorization patterns. Externalize secrets. `security-config-example.java`
- **Settings**: `@ConfigurationProperties` for type-safe config (`config-properties-example.java`), profile files `application-{profile}.yml`. Externalize sensitive values, for example:

```yaml
spring:
  profiles:
    active: ${SPRING_PROFILES_ACTIVE:local}
  datasource:
    url: ${DATABASE_URL}
    username: ${DATABASE_USERNAME}
    password: ${DATABASE_PASSWORD}
```

## Tests

- `@WebMvcTest` for controllers (use the starter `spring-boot-starter-webmvc-test`; `controller-test-example.java`), `@DataJpaTest` for repositories (starter `spring-boot-starter-data-jpa-test`; `repository-test-example.java`), `@SpringBootTest` for integration.
- Mocking: `@MockitoBean` from `org.springframework.test.context.bean.override.mockito`; Boot 4 has no `@MockBean`. The slice annotations are in `org.springframework.boot.webmvc.test.autoconfigure` and `org.springframework.boot.data.jpa.test.autoconfigure`.
