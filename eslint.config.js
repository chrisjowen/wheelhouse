import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';
import svelteConfig from './svelte.config.js';

export default ts.config(
	{
		ignores: [
			'build/',
			'dist/',
			'firstmate-extension/',
			'**/.svelte-kit/',
			'node_modules/',
			'.serena/',
			// The gateway type-checks with its own tsconfig (npm run check -w packages/gateway)
			'packages/gateway/',
			// Fleetyard's <fleet-comms> and <fleet-chat> elements, vendored unchanged (plugins/fleet/wheelhouse/ui/VENDORED.md)
			'plugins/fleet/wheelhouse/ui/fleet-comms.js',
			'plugins/fleet/wheelhouse/ui/fleet-chat.js'
		]
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs.recommended,
	prettier,
	...svelte.configs.prettier,
	{
		languageOptions: { globals: { ...globals.browser, ...globals.node } },
		rules: {
			// TypeScript checks undefined names itself.
			'no-undef': 'off',
			'@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
			// Wheelhouse is always served from the root path, so plain hrefs are correct.
			'svelte/no-navigation-without-resolve': 'off'
		}
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: {
			parserOptions: {
				projectService: true,
				extraFileExtensions: ['.svelte'],
				parser: ts.parser,
				svelteConfig
			}
		}
	}
);
