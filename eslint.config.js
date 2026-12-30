// @ts-check
// The Lounge's rules (its eslint.config.js), without the Vue parts
import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import tsparser from "@typescript-eslint/parser";
import prettierConfig from "eslint-config-prettier";
import globals from "globals";

const baseRules = {
	"block-scoped-var": "error",
	curly: ["error", "all"],
	"dot-notation": "error",
	eqeqeq: "error",
	"handle-callback-err": "error",
	"no-alert": "error",
	"no-catch-shadow": "error",
	"no-control-regex": "off",
	"no-console": "error",
	"no-duplicate-imports": "error",
	"no-else-return": "error",
	"no-implicit-globals": "error",
	"no-restricted-globals": ["error", "event", "fdescribe"],
	"no-template-curly-in-string": "error",
	"no-unsafe-negation": "error",
	"no-useless-computed-key": "error",
	"no-useless-constructor": "error",
	"no-useless-return": "error",
	"no-use-before-define": ["error", {functions: false}],
	"no-var": "error",
	"object-shorthand": ["error", "methods", {avoidExplicitReturnArrows: true}],
	"padding-line-between-statements": [
		"error",
		{blankLine: "always", prev: ["block", "block-like"], next: "*"},
		{blankLine: "always", prev: "*", next: ["block", "block-like"]},
	],
	"prefer-const": "error",
	"prefer-rest-params": "error",
	"prefer-spread": "error",
	"spaced-comment": ["error", "always"],
	strict: "off",
	yoda: "error",
};

const tsRules = {
	"no-shadow": "off",
	"@typescript-eslint/no-shadow": ["error"],
	"@typescript-eslint/no-redundant-type-constituents": "off",
	"@typescript-eslint/no-unsafe-assignment": "off",
	"@typescript-eslint/no-unsafe-call": "off",
	"@typescript-eslint/no-unsafe-member-access": "off",
	"@typescript-eslint/no-unsafe-argument": "off",
	"@typescript-eslint/no-explicit-any": "warn",
};

export default [
	{ignores: ["node_modules/**", "server.js"]},

	{
		files: ["**/*.js", "**/*.cjs"],
		languageOptions: {
			ecmaVersion: "latest",
			sourceType: "module",
			globals: {...globals.es2021, ...globals.node},
		},
		...js.configs.recommended,
		rules: {...baseRules},
	},

	// The client module runs in the browser
	{
		files: ["client.js"],
		languageOptions: {globals: {...globals.es2021, ...globals.browser}},
	},

	{
		files: ["prettier.config.cjs"],
		languageOptions: {sourceType: "commonjs"},
	},

	...tseslint.configs["flat/recommended-type-checked"].map((config) => ({
		...config,
		files: ["**/*.ts"],
	})),
	{
		files: ["**/*.ts"],
		languageOptions: {
			parser: tsparser,
			parserOptions: {
				projectService: true,
				tsconfigRootDir: import.meta.dirname,
			},
			globals: {...globals.es2021, ...globals.node},
		},
		rules: {...baseRules, ...tsRules},
	},

	prettierConfig,
];
