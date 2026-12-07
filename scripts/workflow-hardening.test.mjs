import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const WORKFLOWS_DIR = path.join(ROOT_DIR, ".github", "workflows");
const PINNED_ACTION_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+@[0-9a-f]{40}$/;

function stripInlineComment(rawValue) {
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < rawValue.length; i++) {
    const ch = rawValue[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (
      ch === "#" &&
      !inSingle &&
      !inDouble &&
      (i === 0 || /\s/.test(rawValue[i - 1]))
    ) {
      return rawValue.slice(0, i).trim();
    }
  }

  return rawValue.trim();
}

function unquoteYamlScalar(rawValue) {
  const cleaned = stripInlineComment(rawValue);
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"')) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'"))
  ) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

/**
 * Extracts top-level mapping blocks (e.g. `concurrency:`) and step entries from
 * a GitHub Actions workflow YAML string while skipping multiline scalar blocks
 * (`run: |`, `run: >`).
 */
function parseWorkflowStructure(yamlContent) {
  const lines = yamlContent.split("\n");
  const topLevelBlocks = new Map();
  const steps = [];

  let currentTopKey = null;
  let blockScalarIndent = null;
  let inStepsList = false;
  let stepsIndent = 0;
  let currentStep = null;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const lineNumber = index + 1;
    const trimmed = line.trim();

    if (trimmed === "" || trimmed.startsWith("#")) {
      continue;
    }

    const indent = line.match(/^ */)[0].length;

    if (blockScalarIndent !== null) {
      if (indent > blockScalarIndent) {
        continue;
      }
      blockScalarIndent = null;
    }

    if (indent === 0 && /^[A-Za-z0-9_-]+:/.test(trimmed)) {
      currentTopKey = trimmed.slice(0, trimmed.indexOf(":"));
      topLevelBlocks.set(currentTopKey, []);
    } else if (indent > 0 && currentTopKey) {
      topLevelBlocks.get(currentTopKey).push({ indent, trimmed, lineNumber });
    }

    if (/^steps:\s*(?:#.*)?$/.test(trimmed)) {
      if (currentStep) {
        steps.push(currentStep);
        currentStep = null;
      }
      inStepsList = true;
      stepsIndent = indent;
      continue;
    }

    if (inStepsList) {
      if (indent <= stepsIndent && !trimmed.startsWith("-")) {
        if (currentStep) {
          steps.push(currentStep);
          currentStep = null;
        }
        inStepsList = false;
      } else if (trimmed.startsWith("- ") || trimmed === "-") {
        if (
          currentStep === null ||
          indent === currentStep.itemIndent ||
          currentStep.itemIndent === undefined
        ) {
          if (currentStep) {
            steps.push(currentStep);
          }
          const afterDash = trimmed.slice(1).trim();
          currentStep = {
            itemIndent: indent,
            startLine: lineNumber,
            entries: afterDash
              ? [{ indent: indent + 2, text: afterDash, lineNumber }]
              : [],
          };
          if (/^[A-Za-z0-9_-]+:\s*[|>][+-]?\s*(?:#.*)?$/.test(afterDash)) {
            blockScalarIndent = indent + 2;
          }
          continue;
        }
      }

      if (currentStep && indent > currentStep.itemIndent) {
        currentStep.entries.push({ indent, text: trimmed, lineNumber });
      }
    }

    if (/^[A-Za-z0-9_-]+:\s*[|>][+-]?\s*(?:#.*)?$/.test(trimmed)) {
      blockScalarIndent = indent;
    }
  }

  if (currentStep) {
    steps.push(currentStep);
  }

  const parsedSteps = steps.map((step) => {
    let uses = null;
    let usesLine = step.startLine;
    let withIndent = null;
    const withProps = new Map();

    for (const entry of step.entries) {
      if (withIndent !== null && entry.indent <= withIndent) {
        withIndent = null;
      }

      const usesMatch = entry.text.match(/^uses:\s*(.+)$/);
      if (usesMatch) {
        uses = unquoteYamlScalar(usesMatch[1]);
        usesLine = entry.lineNumber;
        continue;
      }

      if (/^with:\s*(?:#.*)?$/.test(entry.text)) {
        withIndent = entry.indent;
        continue;
      }

      if (withIndent !== null && entry.indent > withIndent) {
        const kvMatch = entry.text.match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
        if (kvMatch) {
          withProps.set(kvMatch[1], unquoteYamlScalar(kvMatch[2]));
        }
      }
    }

    return {
      startLine: step.startLine,
      uses,
      usesLine,
      withProps,
    };
  });

  const concurrency = new Map();
  for (const entry of topLevelBlocks.get("concurrency") ?? []) {
    const kvMatch = entry.trimmed.match(/^([A-Za-z0-9_-]+):\s*(.+)$/);
    if (kvMatch) {
      concurrency.set(kvMatch[1], unquoteYamlScalar(kvMatch[2]));
    }
  }

  return {
    concurrency,
    steps: parsedSteps,
  };
}

function listWorkflowFiles() {
  return readdirSync(WORKFLOWS_DIR)
    .filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"))
    .sort();
}

describe("GitHub Actions workflow hardening guardrails", () => {
  const workflowFiles = listWorkflowFiles();

  it("discovers repository workflow YAML files", () => {
    assert.ok(
      workflowFiles.includes("pull-request-validation.yml"),
      "Expected pull-request-validation.yml in .github/workflows/",
    );
    assert.ok(
      workflowFiles.includes("release.yml"),
      "Expected release.yml in .github/workflows/",
    );
  });

  it("pins every action reference across .github/workflows/*.yml to a 40-character commit SHA", () => {
    let totalActionSteps = 0;

    for (const fileName of workflowFiles) {
      const content = readFileSync(path.join(WORKFLOWS_DIR, fileName), "utf8");
      const { steps } = parseWorkflowStructure(content);

      for (const step of steps) {
        if (!step.uses) {
          continue;
        }
        totalActionSteps++;
        assert.match(
          step.uses,
          PINNED_ACTION_RE,
          `${fileName}:${step.usesLine} uses unpinned action reference "${step.uses}"; expected 40-character lowercase commit SHA`,
        );
      }
    }

    assert.ok(
      totalActionSteps >= 2,
      "Expected to validate at least 2 action steps across workflow files",
    );
  });

  it("configures persist-credentials: false on every actions/checkout step across .github/workflows/*.yml", () => {
    let checkoutCount = 0;

    for (const fileName of workflowFiles) {
      const content = readFileSync(path.join(WORKFLOWS_DIR, fileName), "utf8");
      const { steps } = parseWorkflowStructure(content);

      for (const step of steps) {
        if (!step.uses?.startsWith("actions/checkout@")) {
          continue;
        }
        checkoutCount++;
        assert.equal(
          step.withProps.get("persist-credentials"),
          "false",
          `${fileName}:${step.usesLine} must set "persist-credentials: false" under "with:" for actions/checkout`,
        );
      }
    }

    assert.ok(
      checkoutCount >= 2,
      "Expected to validate actions/checkout in pull-request-validation.yml and release.yml",
    );
  });

  it("isolates push runs with github.run_id fallback and scopes cancel-in-progress to pull_request events across workflows", () => {
    let concurrencyWorkflowCount = 0;

    for (const fileName of workflowFiles) {
      const content = readFileSync(path.join(WORKFLOWS_DIR, fileName), "utf8");
      const { concurrency } = parseWorkflowStructure(content);
      if (concurrency.size === 0) {
        continue;
      }

      concurrencyWorkflowCount++;
      assert.equal(
        concurrency.get("group"),
        "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}",
        `${fileName} concurrency.group must fall back to github.run_id so main pushes do not share a cancellation group`,
      );
      assert.ok(
        !concurrency.get("group")?.includes("github.ref"),
        `${fileName} concurrency.group must not fall back to github.ref`,
      );
      assert.equal(
        concurrency.get("cancel-in-progress"),
        "${{ github.event_name == 'pull_request' }}",
        `${fileName} concurrency.cancel-in-progress must only cancel superseded pull_request runs`,
      );
    }

    assert.ok(
      concurrencyWorkflowCount >= 1,
      "Expected at least pull-request-validation.yml to define concurrency",
    );

    const prValidationPath = path.join(
      WORKFLOWS_DIR,
      "pull-request-validation.yml",
    );
    const content = readFileSync(prValidationPath, "utf8");
    const { concurrency, steps } = parseWorkflowStructure(content);

    assert.equal(
      concurrency.get("group"),
      "${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}",
    );
    assert.equal(
      concurrency.get("cancel-in-progress"),
      "${{ github.event_name == 'pull_request' }}",
    );

    const checkoutStep = steps.find((step) =>
      step.uses?.startsWith("actions/checkout@"),
    );
    assert.ok(checkoutStep, "Expected actions/checkout step");
    assert.equal(
      checkoutStep.uses,
      "actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683",
    );
    assert.equal(checkoutStep.withProps.get("persist-credentials"), "false");

    const setupNodeStep = steps.find((step) =>
      step.uses?.startsWith("actions/setup-node@"),
    );
    assert.ok(setupNodeStep, "Expected actions/setup-node step");
    assert.equal(
      setupNodeStep.uses,
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
    );
    assert.equal(setupNodeStep.withProps.get("cache"), "npm");
  });

  it("detects unhardened concurrency, mutable tags, and missing persist-credentials in fixture workflows", () => {
    const unhardenedYaml = [
      "name: Unhardened",
      "concurrency:",
      "  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.ref }}",
      "  cancel-in-progress: true",
      "jobs:",
      "  validate:",
      "    runs-on: ubuntu-latest",
      "    steps:",
      "      - name: Checkout repository",
      "        uses: actions/checkout@v4",
      "      - name: Set up Node.js",
      "        uses: actions/setup-node@v4",
    ].join("\n");

    const parsed = parseWorkflowStructure(unhardenedYaml);
    assert.notEqual(
      parsed.concurrency.get("cancel-in-progress"),
      "${{ github.event_name == 'pull_request' }}",
    );
    assert.ok(parsed.concurrency.get("group").includes("github.ref"));
    assert.doesNotMatch(parsed.steps[0].uses, PINNED_ACTION_RE);
    assert.notEqual(
      parsed.steps[0].withProps.get("persist-credentials"),
      "false",
    );
    assert.doesNotMatch(parsed.steps[1].uses, PINNED_ACTION_RE);
  });
});
