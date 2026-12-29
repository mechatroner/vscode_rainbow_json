# Repository Instructions for Agents

## Running Tests

- **Unit tests (fast, no VS Code):** `node ./unit_tests.js -f`
- **Integration tests (runs unit tests first, then launches VS Code):**
  Use `--delay-ms=100` so visual pauses between test steps use 0.1s instead of the default 1500ms meant for human observation:
  ```bash
  node ./test/runTest.js --delay-ms=100
  ```
  (Equivalent environment variable: `RAINBOW_JSON_TEST_DELAY_MS=100`.)

## Project Conventions

- Keep the extension and test suite dependency-free (no runtime dependencies; avoid adding test framework dependencies).
- Always annotate every fully AI-generated unit test method with an `AI-GENERATED UNIT TEST` comment tag (e.g. `// AI-GENERATED UNIT TEST` in JavaScript).
- JavaScript targets `ecmaVersion: 8` (see `eslint.config.mjs`): avoid optional chaining (`?.`), nullish coalescing (`??`), and optional `catch` bindings, and always terminate statements with semicolons.
- See `DEV_README.md` for linting, packaging checks, and publishing commands.
