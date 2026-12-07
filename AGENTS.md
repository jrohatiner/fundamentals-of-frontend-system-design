# AGENTS.md

## Overview

This repository contains the workshop exercises for **Fundamentals of Frontend System Design** (`1-dom`, `2-intersection-observer`, `3-mutation-observer`, `4-resize-observer`, and `5-virtualisation`).

Exercises use native browser APIs, HTML, CSS, and ES modules without a bundler or frontend framework. A minimal root Node.js toolchain provides automated linting, formatting checks, and syntax validation locally and in GitHub Actions CI.

## Prerequisites & Local Setup

- **Node.js**: Supported LTS versions (`18.x`, `20.x`, or `22.x`; `>=18.18.0`). Use Node.js `22.x` when running `npm test` or reproducing release verification locally because the headless Chrome CDP browser tests rely on the built-in global `WebSocket` client.
- **Install dependencies** from the repository root:

```bash
npm ci
```

Use `npm install` only when intentionally adding or updating dependencies in `package.json` and `package-lock.json`.

## Validation & Linting Commands

Run all validation commands from the repository root. These commands execute in strict, read-only mode (they return non-zero exit codes on violations and never modify source files):

- **Run full CI validation locally** (recommended before every commit and pull request):

  ```bash
  npm run validate
  ```

- **Run linting and JavaScript/HTML script syntax checks**:

  ```bash
  npm run lint
  ```

  Executes ESLint (`--max-warnings=0`) across `.js`, `.mjs`, and inline `<script>` blocks inside `.html` files, followed by `node --check` module syntax verification (`scripts/check-syntax.mjs`).

- **Run formatting and structural syntax checks**:

  ```bash
  npm run format:check
  ```

  Executes `prettier --check` on root configuration, workflow, script, and agent documentation files, followed by `scripts/check-format.mjs` to verify AST parseability (HTML, CSS, JS, JSON, YAML) and whitespace/line-ending hygiene (no tabs, CRLF, trailing whitespace, or conflict markers) across all repository files.

## CI Parity & Contribution Guidelines

- Pull requests targeting `main` and pushes to `main` automatically run `.github/workflows/pull-request-validation.yml` across Node.js `18.x` and `20.x`.
- Consecutive pushes to an open pull request automatically cancel superseded in-progress workflow runs.
- Preserve the zero-bundler workshop design: exercises in `begin/` and `end/` directories must continue to work directly in modern browsers using standard ES modules.
- Always verify `npm run validate` exits with code `0` and leaves `git status` clean before opening or updating a pull request.

# Contributor and Agent Guide (`AGENTS.md`)

## Repository Overview

This repository contains vanilla HTML, CSS, and ES module workshop exercises for the Frontend Masters _Fundamentals of Frontend System Design_ course. Exercises run directly in modern browsers without a bundler or frontend framework.

## Local Pre-commit Guardrails

Commits are validated with [`pre-commit`](https://pre-commit.com/) using `.pre-commit-config.yaml`:

- **`trailing-whitespace`** (`pre-commit/pre-commit-hooks`): Removes superfluous trailing whitespace across text files.
- **`end-of-file-fixer`** (`pre-commit/pre-commit-hooks`): Ensures non-empty text files end with a single POSIX trailing newline (`\n`).
- **`prettier`** (`rbubley/mirrors-prettier`): Enforces consistent code and documentation formatting across HTML, CSS, JavaScript/ESM, Markdown, JSON, and YAML files.

### 1. Install Git Hooks

Install `pre-commit` and register the local git commit hook once per clone:

```bash
pip install pre-commit
pre-commit install
```

> **Note for sandboxed/automated agent environments:** If `pre-commit install` reports `Cowardly refusing to install hooks with core.hooksPath set` (common when global git config sets `core.hooksPath = /dev/null`), unset it first with `git config --global --unset-all core.hooksPath` before running `pre-commit install`, and always run `pre-commit run --all-files` explicitly before committing.

Alternative installation methods for `pre-commit`:

- **pipx**: `pipx install pre-commit && pre-commit install`
- **Homebrew (macOS/Linux)**: `brew install pre-commit && pre-commit install`

### 2. Run Guardrails Across All Files

Before opening or updating a pull request (and for automated agents operating in non-interactive environments), run all configured hooks across every tracked file and verify exit code `0`:

```bash
pre-commit run --all-files
```

You can also run Prettier directly across the workspace:

```bash
npx prettier --check .
```

To auto-format files with Prettier:

```bash
npx prettier --write .
```

### 3. Guidance for Missing Python or Node.js Environments

- **No Node.js installed**: `pre-commit` automatically provisions an isolated Node.js runtime via `nodeenv` the first time the `prettier` hook runs, so `pre-commit run --all-files` works even without a global `node` or `npx` installation. If you also want standalone `npx prettier` or `node --test`, install Node.js LTS (>= 18) from [nodejs.org](https://nodejs.org/) or via `nvm install --lts`.
- **No Python installed**: Install Python 3 (>= 3.9) from [python.org](https://www.python.org/downloads/) or your system package manager (`brew install python`, `apt install python3 python3-pip`) so `pre-commit` can be installed. If Python cannot be installed temporarily, run `npx prettier --check .` and verify that modified text files have no trailing whitespace and end with a single `\n` before committing.

### 4. Non-Text Assets and Unsupported File Extensions

Binary assets and plain-text files without Prettier parsers are listed in `.prettierignore` so Prettier skips them cleanly. If future exercises introduce large non-text assets, fixtures, or unsupported file extensions:

1. Add the file path or extension pattern to `.prettierignore` so both `pre-commit` and `npx prettier --check .` bypass Prettier formatting on those files.
2. If a file must also bypass `trailing-whitespace` or `end-of-file-fixer` (for example, an intentionally malformed test fixture), add a narrow `exclude:` regex pattern to the specific hook entry in `.pre-commit-config.yaml` rather than disabling hooks globally.

## Running Automated Tests

Automated test suites require **Node.js `22.x`** (the headless Chrome CDP browser tests in `utils/observer.test.mjs` and `5-virtualisation/5-6-scroll-preservation/end/virtual-list-resize.test.mjs` use Node's built-in global `WebSocket` client, and expect a local Chrome/Chromium binary).

Run the full automated test suite from the repository root:

```bash
npm test
```

Run the full pre-release verification gate locally (matching the `verify` job in `.github/workflows/release.yml`):

```bash
npm ci
npm run validate
npm test
```

To execute targeted test files directly with the built-in Node.js test runner:

```bash
node --test 5-virtualisation/5-6-scroll-preservation/end/virtual-list.test.js 5-virtualisation/5-6-scroll-preservation/end/virtual-list.test.mjs
```

# AGENTS.md

## Repository Overview

This repository contains the zero-bundler browser exercises for the **Fundamentals of Frontend System Design** workshop. Each workshop module lives in its own top-level directory (`1-dom`, `2-intersection-observer`, `3-mutation-observer`, `4-resize-observer`, `5-virtualisation`) and uses shared browser utilities and stylesheets under `styles/` and `utils/`.

## Local Packaging Commands

Before packaging local release archives, run `npm ci && npm run validate && npm test` on Node.js `22.x`.

To build deterministic, test-free offline distribution bundles matching the GitHub Actions release matrix locally (without overwriting files across modules):

```bash
RELEASE_TAG="v1.0.0"
MODULES=(
  "1-dom"
  "2-intersection-observer"
  "3-mutation-observer"
  "4-resize-observer"
  "5-virtualisation"
)

umask 022
SOURCE_DATE_EPOCH="$(git log -1 --format=%ct)"

rm -rf dist release-assets
mkdir -p release-assets

for MODULE in "${MODULES[@]}"; do
  BUNDLE_NAME="${MODULE}-${RELEASE_TAG}"
  MODULE_DIST_DIR="dist/${MODULE}"
  STAGE_DIR="${MODULE_DIST_DIR}/stage/${BUNDLE_NAME}"
  ARCHIVE_PATH="${MODULE_DIST_DIR}/${BUNDLE_NAME}.tar.gz"

  mkdir -p "$STAGE_DIR"
  cp -R -- "$MODULE" styles utils README.md LICENSE "$STAGE_DIR/"
  find "$STAGE_DIR" -type f \( -name '*.test.js' -o -name '*.test.mjs' \) -delete
  chmod -R u=rwX,go=rX "$STAGE_DIR"

  LC_ALL=C TZ=UTC tar \
    -C "${MODULE_DIST_DIR}/stage" \
    --sort=name \
    --mtime="@${SOURCE_DATE_EPOCH}" \
    --owner=0 \
    --group=0 \
    --numeric-owner \
    --pax-option=exthdr.name=%d/PaxHeaders/%f,delete=atime,delete=ctime \
    --exclude='*.test.js' \
    --exclude='*.test.mjs' \
    -cf - "$BUNDLE_NAME" | gzip -n > "$ARCHIVE_PATH"

  rm -rf -- "${MODULE_DIST_DIR}/stage"

  ARCHIVE_ENTRIES="$(tar -tzf "$ARCHIVE_PATH")"
  if grep -E '\.test\.m?js(/|$)' <<<"$ARCHIVE_ENTRIES" >&2; then
    echo "Unexpected test files found in packaged archive: $ARCHIVE_PATH" >&2
    exit 1
  fi

  cp -- "$ARCHIVE_PATH" "release-assets/${BUNDLE_NAME}.tar.gz"
done
```

> **macOS note:** macOS ships BSD `tar` by default. To reproduce identical GNU `tar` headers and SHA-256 digests locally on macOS, install GNU tar (`brew install gnu-tar`) and replace `tar` with `gtar` in the archiving loop above.

Each generated archive (`release-assets/<module>-<tag>.tar.gz`) unpacks into `<module>-<tag>/` containing the module exercises alongside `styles/`, `utils/`, `README.md`, and `LICENSE`—with all `*.test.js` and `*.test.mjs` (`node:test`) files stripped—so relative browser ES module imports and stylesheet links work offline without a bundler.

## SHA-256 Checksum & Provenance Attestation Verification

### Generate `checksums.sha256` Locally

Run from the repository root after building `release-assets/`:

```bash
(
  cd release-assets
  LC_ALL=C sha256sum -- *.tar.gz > checksums.sha256
)
```

### Verify Downloaded or Locally Built Release Assets

Verify all workshop module archives against `checksums.sha256`:

```bash
(
  cd release-assets
  sha256sum -c checksums.sha256
)
```

Verify a single downloaded module archive alongside `checksums.sha256`:

```bash
sha256sum --ignore-missing -c checksums.sha256
```

> **macOS note:** If `sha256sum` is not installed, run `shasum -a 256 -c checksums.sha256`.

Inspect archive contents before extraction (and confirm zero `*.test.js` or `*.test.mjs` entries are bundled):

```bash
tar -tzf release-assets/1-dom-v1.0.0.tar.gz
```

### Verify SLSA Build Provenance Attestations

Published GitHub Release archives (`*.tar.gz`) and `checksums.sha256` carry signed SLSA build provenance attestations generated in CI. Verify a downloaded release asset with the [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify):

```bash
gh attestation verify release-assets/1-dom-v1.0.0.tar.gz \
  --repo jrohatiner/fundamentals-of-frontend-system-design
```

Verify provenance across all five module tarballs and `checksums.sha256`:

```bash
for ASSET in release-assets/*.tar.gz release-assets/checksums.sha256; do
  gh attestation verify "$ASSET" \
    --repo jrohatiner/fundamentals-of-frontend-system-design
done
```

## Release Workflow Triggers & Security Guardrails

The automated release pipeline is defined in `.github/workflows/release.yml`:

- **Trigger:** Runs automatically only on `push` events for semantic version git tags matching `v*.*.*` (for example, `git tag v1.0.0 && git push origin v1.0.0`). Branch pushes and pull requests never trigger release asset publication.
- **Pre-Release Verification Gate (`verify`):** Runs `npm ci`, `npm run validate`, and `npm test` on Node.js `22.x` with read-only `contents: read` permissions before `package` starts. Any lint, syntax, format, or browser test failure blocks `package`, `checksums`, and `publish`.
- **Deterministic, Test-Free Packaging (`package`):** Excludes all `*.test.js` and `*.test.mjs` files, verifies zero test entries remain in `tar -tzf`, and normalizes tar sort order (`--sort=name`), commit timestamps (`--mtime`), file permissions, numeric owners (`--owner=0 --group=0 --numeric-owner`), PAX headers, and gzip headers (`gzip -n`) for reproducible SHA-256 digests.
- **Least-Privilege Permissions:** Declares `permissions: contents: read` at the top level of the workflow so `verify`, `package`, and `checksums` jobs run with read-only access. Only the final `publish` job requests `contents: write`, `attestations: write`, and `id-token: write`.
- **SLSA Build Provenance Attestations (`publish`):** Re-verifies `sha256sum -c checksums.sha256` and signs SLSA build provenance attestations for `release-assets/*.tar.gz` and `release-assets/checksums.sha256` via `actions/attest-build-provenance` before creating or uploading the GitHub Release.
- **Injection Prevention:** Inline `bash` scripts never interpolate `${{ ... }}` expressions directly; untrusted context values such as `github.ref_name` are passed through `env:` (`RELEASE_TAG`, `MODULE`, `GH_REPO`) and validated against strict semantic version patterns.
- **Artifact Isolation & Action Pinning:** Matrix builds stage into isolated `dist/<module>/` directories and upload distinct `workshop-module-<module>` artifacts using official `actions/*` steps pinned to immutable 40-character commit SHAs.
