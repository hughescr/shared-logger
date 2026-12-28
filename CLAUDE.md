# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Tooling Expectations

- **MCP tools before terminal:** Always prefer Claude's MCP tools (e.g., `Glob`, `Grep`, `Read`) before falling back to shell commands.
- **Editing:** Use `mcp__language-server__edit_file` for TypeScript files to benefit from live diagnostics and type checking.
- **Bun-first workflow:** Invoke project scripts via `bun`/`bunx`; avoid `npm`/`npx`.
- **Watchers via tmux MCP:** Manage development watchers with the tmux MCP server (`mcp__tmux__list_workspaces`, `mcp__tmux__run_command`, `mcp__tmux__get_output`). Do not run `tsc --watch` or `bun test --watch` directly in background—use tmux windows instead.
- **Lint enforcement:** Run `bun lint` after your edits and fix issues immediately.

## Watcher Windows

- Long-lived tmux windows: `tsc-watch`, `test-watch`. Do not close them once started.
- Check for existing windows before launching new watchers using `mcp__tmux__list_workspaces`.
- Temporary windows you create must be cleaned up (Ctrl+C, exit shell).

## Common Pitfalls

- Falling back to raw shell commands when an MCP tool exists.
- Ignoring lint warnings: `bun lint` fails on them too.
- Running tests or type checkers outside the watcher workflow.
- Not checking for existing tmux windows before creating new ones.

## Development Commands

### Linting and Type Checking
```bash
bun lint
bun run typecheck
```
`bun lint` runs Oxlint on the code (`oxlint.config.ts`), ESLint on `package.json` only, and ast-grep (`sgconfig.yml`) for banned syntax and the policy for disable comments; it does not auto-fix (`bun lint:fix` does). A disable comment must use the rule id that Oxlint reports. `bun run typecheck` checks the whole project with `tsrs`.
### Testing
```bash
bun test
```
Runs the full test suite with Bun's own test runner, in a random order (`bunfig.toml`).

### Mutation Testing
```bash
bun run mutate
```
Runs Stryker mutation testing with the Bun runner and TypeScript checker.

## Architecture Overview

This is a Winston-based logging library with Express middleware integration and console interception capabilities.

### Core Components

**Logger Extension (`src/index.ts`)**:
- Extends Winston Logger with custom methods: `interceptConsole()`, `restoreConsole()`, and `morganStream`
- Single-file implementation exporting `logger`, `middleware`, and `noprefix` constant
- Uses Luxon for timestamp formatting (ISO 8601 UTC)
- Custom log levels: error(0), warn(1), info(2), noprefix(2), debug(3)

**Error Printing**:
- A log line without an error must stay as it was, in both forms; `test/errors.test.ts` pins it
- Default form: an error prints its name, code and status plus what JSON shows of it. Of its cause and of the members of an AggregateError it shows only name, code and status, because callers did not get more before
- Strict form, after `setTrustedErrorClasses()`: `entryFormat`, the format of the logger itself, reduces each entry before any transport gets it. Only what Winston turns into text before that (a bare error, a message that is not text) is reduced in `log`, `write`, `child` and the level methods
- Strict output must never hold the message, stack or fields of an error whose class is not trusted
- The exported `logger` inherits from the base logger and must stay a separate object: `level` and `defaultMeta` set on it do not affect `info()` and the other level methods today

**Express Middleware**:
- Built on Morgan with custom format string `mydev`
- Dynamically generates color formatters based on HTTP status codes (cached on format function)
- Custom tokens: `timestamp` (Luxon ISO), `route` (req.route.path), `user` (req.user._id)
- Logs to `logger.morganStream` which wraps Winston output

**Console Interception**:
- Replaces console methods (log, info, warn, error, dir) with Winston equivalents
- Automatically adds `source: 'console'` metadata
- Adds stack traces to console.error() calls
- Preserves original console methods for restoration

### Technical Details

**Runtime**: Bun (development) / Node.js >=16 (production)

**Module System**: ESM (`"type": "module"`)
- Main entry: `src/index.ts` (published as TypeScript, not transpiled)

**TypeScript Configuration**:
- Target: ESNext with bundler module resolution
- `noEmit: true` - no JavaScript output, type checking only
- `verbatimModuleSyntax: true` - explicit import type syntax required
- Strict mode enabled

**Testing Framework**:
- Uses `bun:test`, both to write and to run the tests
- Tests share one logger and one console, and run in a random order: undo every change to them in `afterEach`, not in the test, so that it also happens after a failure
- Tests in `test/module.test.ts` cover all logger methods, console interception, and Express middleware

**Mutation Testing**:
- Stryker with `@hughescr/stryker-bun-runner` and TypeScript checker, which loads `tsrs` (`typescriptModule`). Do not add `typescript` as a dependency: `overrides` in `package.json` maps that name to `tsrs` for the lint plugins that list it as a peer
- The dry run has a random order, so a mutant in code that runs once per process is credited to a random test: every test that can run such code must be able to notice it broken
- Targets: `src/*.ts`
- Coverage analysis: perTest
- Thresholds: high, low and break are all 100, so one surviving mutant fails CI

## Git Flow

Uses git-flow branching model:
- `develop` - main development branch
- `master` - production releases only
- Version bumps trigger automated release process: `preversion` runs lint, type check and tests and stops the release if one fails; `postversion` commits, tags and merges

## Package Publishing

- Published to npm as `@hughescr/logger` with public access
- Entry point: `src/index.ts` (TypeScript source, not compiled)
