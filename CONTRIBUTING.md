# Contributing to @hughescr/logger

Thank you for your interest in contributing to this project! This document provides guidelines for developers working on the codebase.

## Development Setup

This project uses [Bun](https://bun.sh) as the primary runtime and package manager. Make sure you have Bun installed before starting development.

### Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/hughescr/shared-logger.git
cd shared-logger
bun install
```

## Development Workflow

### Code Quality

Run linting and type checking:

```bash
bun lint
bun run typecheck
```

- `bun lint` runs [Oxlint](https://oxc.rs) on the code (`oxlint.config.ts`), ESLint on `package.json` only (`eslint.package-json.config.mjs`), and [ast-grep](https://ast-grep.github.io) for banned syntax and the policy for disable comments (`sgconfig.yml`). It does not check types and does not fix anything; `bun lint:fix` applies the automatic fixes.
- `bun run typecheck` checks the types of the whole project with [`tsrs`](https://github.com/oxc-project/tsrs), a Rust port of the TypeScript 7 compiler.

Stryker's TypeScript checker uses `tsrs` too (`typescriptModule` in `stryker.conf.mjs`), so this project does not install Microsoft's `typescript`. Some lint plugins list it as a peer dependency but do not load it here; `overrides` in `package.json` gives them `tsrs` under that name.

### Testing

Run the test suite:

```bash
bun test
```

The project uses Bun's own test runner (`bun:test`). Tests are located in the `test/` directory.

### Mutation Testing

This project maintains 100% mutation test coverage to ensure the test suite can detect unintended code changes.

Run mutation tests:

```bash
bun mutate
```

Or with explicit Node options:

```bash
NODE_OPTIONS=--experimental-vm-modules bun x stryker run
```

**Important:** All pull requests must maintain 100% mutation coverage. The mutation testing thresholds are:
- High: 100%
- Low: 75%

## Branching Model

This project uses [git-flow](https://nvie.com/posts/a-successful-git-branching-model/):

- `develop` - Main development branch. All feature branches should be based on and merged back to `develop`.
- `master` - Production releases only. Tagged with version numbers and published to npm.
- `feature/*` - Feature branches for new functionality
- `release/*` - Release preparation branches
- `hotfix/*` - Emergency fixes for production

### Creating a New Feature

1. Create a feature branch from `develop`:
   ```bash
   git checkout develop
   git pull
   git checkout -b feature/my-new-feature
   ```

2. Make your changes and commit them

3. Push and create a pull request to `develop`

### Releasing a New Version

Releases are automated via the `preversion` and `postversion` scripts in `package.json`:

```bash
npm version patch  # or minor, or major
```

This will:
1. Run lint, the type check and the tests, and stop before any change if one fails
2. Update version in `package.json`
3. Commit the version bump
4. Create a release branch
5. Finish the release and merge to `master`
6. Merge `master` back to `develop`

Mutation tests are not part of this. They run in CI, so check that CI has passed on `develop` first.

## Code Style

- Follow the Oxlint configuration provided
- Suppress a rule only for one line, with the rule id that Oxlint reports and a reason: `// eslint-disable-next-line <rule-id> -- <reason>`
- Use TypeScript strict mode
- Write tests for all new functionality
- Maintain 100% mutation test coverage

## TypeScript Configuration

The project uses:
- ESNext target
- Bundler module resolution
- `noEmit: true` - TypeScript is used for type checking only
- `verbatimModuleSyntax: true` - Explicit import type syntax required

## Pull Request Guidelines

1. Ensure all tests pass (`bun test`)
2. Ensure linting passes (`bun lint`)
3. Ensure the type check passes (`bun run typecheck`)
4. Ensure mutation coverage remains at 100% (`bun mutate`)
5. Update documentation if needed
6. Provide a clear description of changes in the PR

## Questions or Issues?

If you have questions or run into issues, please:
- Check existing [issues](https://github.com/hughescr/shared-logger/issues)
- Create a new issue with a detailed description
- Reach out to the maintainer: Craig Hughes (craig.npm@rungie.com)
