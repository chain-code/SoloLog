import js from "@eslint/js";
import globals from "globals";
import pluginVue from "eslint-plugin-vue";
import tseslint from "typescript-eslint";

export default [
  {
    ignores: [
      "legacy/**",
      "src-tauri/**",
      "vendor/**",
      ".local/**",
      "**/node_modules/**",
      "**/out/**",
      "**/dist/**",
      "**/release/**",
      "安装包/**",
      "**/test-results/**",
      "**/playwright-report/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...pluginVue.configs["flat/recommended"],
  {
    files: ["**/*.vue"],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
        extraFileExtensions: [".vue"],
        sourceType: "module",
      },
    },
  },
  {
    files: ["packages/app/src/renderer/**", "packages/app/test/renderer/**"],
    languageOptions: { globals: globals.browser },
  },
  {
    files: [
      "packages/core/**",
      "packages/app/src/main/**",
      "packages/app/src/preload/**",
      "packages/app/test/main/**",
      "packages/app/e2e/**",
      "packages/app/scripts/**",
      "scripts/**",
      ".github/scripts/**",
      ".harness/release/scripts/**",
      ".harness/ai-assistant/scripts/**",
      ".agents/skills/ai-dev-setup/assets/*.mjs",
      "**/*.config.*",
    ],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: { sourceType: "commonjs", globals: globals.node },
  },
  {
    rules: {
      "vue/multi-word-component-names": "off",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
    },
  },
];
