import tseslint from 'typescript-eslint';

export default [{
	files: ['src/**/*.ts'],
	languageOptions: {
		parser: tseslint.parser,
		parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname }
	},
	plugins: { '@typescript-eslint': tseslint.plugin },
	rules: {
		'@typescript-eslint/no-unsafe-assignment': 'error',
		'@typescript-eslint/no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }]
	}
}];
