---
name: typescript-best-practices
description: Type-safe TypeScript patterns from industry standards
scope: core
user-invocable: false
---

# TypeScript

Project decisions: choices where TypeScript allows more than one form. The project's own settings, linters and existing code win where they differ, except for `eval` and other dynamic code evaluation: it is never used. Longer examples: `guides/typescript/`.

- **Compiler**: always enable strict mode. Type safety over convenience, explicit over implicit.
- **Annotations**: rely on inference for trivial types (primitives, literals); annotate complex expressions, return types and public APIs. Always use explicit return types for public APIs.
- **`unknown` and `any`**: prefer `unknown` and narrow it before use, avoid `any`. If `any` is needed, add a suppressing comment.
- **Object types**: prefer `interface` for object types, public API contracts and types meant to be extended. Use `type` for unions, intersections, mapped and utility types.
- **Optional values**: prefer `field?: T`, avoid `field: T | undefined`. Compare enum values explicitly, not by boolean coercion.
- **Arrays**: `T[]` for simple element types, `Array<...>` for complex ones.
- **Generics**: names are one capital letter (`T`, `K`, `V`) or descriptive (`TItem`, `TResult`); use `extends` for bounds, provide defaults when appropriate.
- **Variables**: prefer `const`, `let` when needed, never `var`. One variable per statement.
- **Functions**: named functions are function declarations, callbacks arrow functions, methods in shorthand. Prefer rest parameters, avoid `arguments`. For `this`, prefer arrow functions or an explicit parameter, avoid rebinding with `bind`, `call` or `apply`.
- **Classes**: prefer explicit `public` / `private` / `protected`, avoid `#private` fields. Prefer initializing fields where they are declared; use parameter properties in constructors, `readonly` for what is not reassigned.
- **Names**: classes, interfaces, type aliases, enums and type parameters `UpperCamelCase`; variables, parameters, functions, methods and properties `lowerCamelCase`; global constants, enum values and static readonly fields `CONSTANT_CASE`. No leading or trailing underscores. No abbreviations except universal ones (URL, ID, DNS). Acronyms are whole words: `loadHttpUrl`, not `loadHTTPURL`. Single-letter names only in scopes of up to 10 lines.
- **Control flow**: always braces on control statements; always `===` and `!==`, never `==` and `!=`. Arrays: `for...of`. Objects: `for...in` with a `hasOwnProperty` check.
- **Errors**: throw only `Error` instances, with a descriptive message. `catch (error: unknown)`, and validate before use. An empty catch requires a comment with the reason.
- **Modules**: prefer named imports, use a namespace import for large APIs, prefer relative imports inside the project. Prefer named exports, avoid default exports.
- **Never**: `eval` or other dynamic code evaluation, `with`, `const enum` (use a plain `enum`), `debugger` in production, changes to built-in prototypes, wrapper objects (`new String()`, `new Boolean()`), reliance on automatic semicolon insertion.
