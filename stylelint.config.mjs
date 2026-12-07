export default {
  extends: ["stylelint-config-standard"],
  ignoreFiles: ["node_modules/**", "coverage/**", ".cache/**", "dist/**"],
  overrides: [
    {
      files: ["**/*.html"],
      customSyntax: "postcss-html",
    },
  ],
  rules: {
    "property-disallowed-list": [
      ["grid-gap", "grid-row-gap", "grid-column-gap"],
      {
        message: (prop) =>
          `Legacy "${prop}" is disallowed; use the standard W3C CSS Box Alignment Level 3 "gap", "row-gap", or "column-gap" property instead.`,
      },
    ],
    "declaration-block-no-redundant-longhand-properties": [
      true,
      {
        ignoreShorthands: ["gap"],
      },
    ],
    "selector-class-pattern": [
      "^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:__[a-z0-9]+(?:-[a-z0-9]+)*)*(?:--[a-z0-9]+(?:-[a-z0-9]+)*)?$",
      {
        message: (selector) =>
          `Expected class selector "${selector}" to be kebab-case or BEM`,
      },
    ],
    "alpha-value-notation": null,
    "color-function-alias-notation": null,
    "color-function-notation": null,
    "rule-empty-line-before": null,
  },
};
