# Contributing

Contributions are welcome. This repository focuses on keeping `@kviria/isovist` fast, deterministic, and free of runtime dependencies.

## Development Setup

```bash
npm install
npm run check
npm run bench
```

## Guidelines

1. **Zero runtime dependencies:** `src/` must remain pure standard TypeScript/ES2022 with no runtime `dependencies` and no Node-only imports so it runs identically in browsers, Node.js, Bun, Deno, and edge runtimes.
2. **Oracle parity:** Any algorithmic optimization in `src/kernel.ts` must continue passing all geometric property invariants and brute-force oracle parity tests in `test/kernel.test.ts` and `test/oracle.test.ts`.
3. **Strict typing & linting:** Run `npm run check` (`typecheck`, `lint`, `test`, `build`) before opening a pull request.
4. **English only:** Code, comments, documentation, and commit messages are written in English.
