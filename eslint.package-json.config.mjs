import packageJson from '@hughescr/oxlint-config-default/package-json';

/**
 * ESLint configuration for package.json only.
 *
 * Oxlint lints everything else (oxlint.config.ts) but cannot lint JSON, so `bun run lint` runs ESLint
 * with this config on that one file.
 */
const packageJsonConfig = [
    packageJson,
    {
        files: ['package.json'],
        rules: {
            // Without "files" npm would publish the whole repository.
            'package-json/no-redundant-files': 'off',
            // An "exports" field would block imports of other paths, which works for users today.
            'package-json/require-exports':    'off',
        },
    },
].flat();

export default packageJsonConfig;
