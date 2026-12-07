import tseslint from "typescript-eslint";

export default [
  { ignores: ["dist/**", "node_modules/**", "tmp/**"] },
  {
    files: ["src/**/*.ts", "prisma/**/*.ts", "tests/**/*.ts"],
    languageOptions: { parser: tseslint.parser },
    plugins: { "@typescript-eslint": tseslint.plugin },
    rules: {
      "no-debugger": "error",
      "no-duplicate-imports": "error",
      "no-unreachable": "error",
      "no-unsafe-finally": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }]
    }
  },
  {
    files: ["public/**/*.js"],
    rules: { "no-debugger": "error", "no-unreachable": "error", "no-unsafe-finally": "error", "no-redeclare": "error" }
  }
];
