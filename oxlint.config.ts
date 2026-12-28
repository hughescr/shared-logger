import config, { bunTest, lodash, root } from '@hughescr/oxlint-config-default';
import { defineConfig } from 'oxlint';

/**
 * Oxlint configuration: \@hughescr/oxlint-config-default plus the policy of this project.
 *
 * - The syntax bans and the policy for disable comments are ast-grep rules of the shared package
 *   (sgconfig.yml), run by `bun run check:ast-grep`.
 * - package.json is still linted by ESLint (eslint.package-json.config.mjs).
 * - Rule ids of leftover ESLint plugins are aliased (`eslint-core/…`, `unicorn-js/…`, `import-x-js/…`,
 *   `n-js/…`, `jest-js/…`); a disable comment must name the alias to suppress them.
 */
export default defineConfig({
    // Root-only fields (`env`, base `settings`) do not inherit through `extends`.
    ...root,
    'extends': [config, lodash, bunTest],
    settings:  { ...root.settings, ...bunTest.settings },

    ignorePatterns: [
        'node_modules/',

        '.stryker-tmp/',
        'reports/',
        'coverage/',

        '.serena/',

        '.claude/',
    ],
    rules: {
        // This is the package that prints to the console.
        'no-console': 'off',

        // This package uses lodash, not lodash-es or native methods, so these four contradict its `lodash/…` rules.
        'no-restricted-imports':                 'off', // bans only lodash
        'lodash-es/enforce-destructuring':       'off',
        'lodash-es/suggest-native-alternatives': 'off',
        'unicorn/no-array-for-each':             'off', // also reports _.forEach()
    },
    overrides: [
        {
            files: ['eslint.package-json.config.mjs', 'oxlint.config.ts'],
            rules: {
                'import-x-js/no-extraneous-dependencies': ['error', {
                    devDependencies: ['eslint.package-json.config.mjs', 'oxlint.config.ts'],
                }],
            },
        },
    ],
});
